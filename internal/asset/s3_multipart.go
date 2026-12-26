package asset

import (
	"bytes"
	"context"
	"encoding/xml"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"strconv"
	"strings"
	"time"
)

// Files above the part size upload as an S3 multipart upload: create, one request per part,
// complete. A failure aborts the upload, as S3 keeps and bills unfinished parts.

type completedPart struct {
	PartNumber int    `xml:"PartNumber"`
	ETag       string `xml:"ETag"`
}

type completeMultipartUpload struct {
	XMLName xml.Name        `xml:"http://s3.amazonaws.com/doc/2006-03-01/ CompleteMultipartUpload"`
	Parts   []completedPart `xml:"Part"`
}

// partSizeFor keeps a file within S3's part count.
func (s *S3Store) partSizeFor(size int64) int64 {
	part := s.partSize
	if least := (size + s3MaxParts - 1) / s3MaxParts; least > part {
		part = (least + 1<<20 - 1) &^ (1<<20 - 1)
	}
	return part
}

func (s *S3Store) putMultipart(ctx context.Context, key, path string, size int64) error {
	id, err := s.createMultipart(ctx, key)
	if err != nil {
		return err
	}
	parts, err := s.uploadParts(ctx, key, id, path, size)
	if err == nil {
		err = s.completeMultipart(ctx, key, id, parts)
	}
	if err != nil {
		// A failed abort leaves the upload to AbortStaleUploads.
		abortCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 30*time.Second)
		defer cancel()
		_ = s.abortMultipart(abortCtx, key, id)
	}
	return err
}

func (s *S3Store) createMultipart(ctx context.Context, key string) (string, error) {
	var result struct {
		UploadID string `xml:"UploadId"`
	}
	if err := s.doXML(ctx, http.MethodPost, key, "uploads", nil, &result); err != nil {
		return "", err
	}
	if result.UploadID == "" {
		return "", errors.New("s3: CreateMultipartUpload returned no upload ID")
	}
	return result.UploadID, nil
}

func (s *S3Store) uploadParts(ctx context.Context, key, id, path string, size int64) ([]completedPart, error) {
	partSize := s.partSizeFor(size)
	var parts []completedPart
	for number, offset := 1, int64(0); offset < size; number, offset = number+1, offset+partSize {
		length := min(partSize, size-offset)
		body := &s3Body{size: length, open: func() (io.ReadCloser, error) {
			file, err := os.Open(path)
			if err != nil {
				return nil, err
			}
			return struct {
				io.Reader
				io.Closer
			}{io.NewSectionReader(file, offset, length), file}, nil
		}}
		query := url.Values{"partNumber": {strconv.Itoa(number)}, "uploadId": {id}}.Encode()
		response, err := s.do(ctx, http.MethodPut, key, query, body)
		if err != nil {
			return nil, fmt.Errorf("part %d: %w", number, err)
		}
		_ = response.Body.Close()
		parts = append(parts, completedPart{number, response.Header.Get("ETag")})
	}
	return parts, nil
}

// completeMultipart treats NoSuchUpload as done when the object is there: an earlier attempt,
// maybe a retry inside do, finished but its answer was lost. Keys are never reused.
func (s *S3Store) completeMultipart(ctx context.Context, key, id string, parts []completedPart) error {
	payload, err := xml.Marshal(completeMultipartUpload{Parts: parts})
	if err != nil {
		return err
	}
	query := url.Values{"uploadId": {id}}.Encode()
	var lastErr error
	for attempt := 1; attempt <= s3Attempts; attempt++ {
		err := s.doXML(ctx, http.MethodPost, key, query, payload, nil)
		if err == nil {
			return nil
		}
		if s3Code(err, "NoSuchUpload") && s.exists(ctx, key) {
			return nil
		}
		// S3 can answer 200 with an error body, or cut one short, while it joins the parts;
		// do retries the rest.
		var failure *S3Error
		if !errors.Is(err, errUnreadableAnswer) && (!errors.As(err, &failure) || failure.Status != http.StatusOK) {
			return err
		}
		lastErr = err
		if waitErr := s.wait(ctx, time.Duration(attempt)*time.Second); waitErr != nil {
			return err
		}
	}
	return lastErr
}

func (s *S3Store) abortMultipart(ctx context.Context, key, id string) error {
	response, err := s.do(ctx, http.MethodDelete, key, url.Values{"uploadId": {id}}.Encode(), nil)
	if err != nil {
		return err
	}
	return response.Body.Close()
}

func (s *S3Store) exists(ctx context.Context, key string) bool {
	response, err := s.do(ctx, http.MethodHead, key, "", nil)
	if err == nil {
		_ = response.Body.Close()
	}
	return err == nil
}

// AbortStaleUploads aborts this store's multipart uploads started before `before`, which a
// crash or a failed abort left. Uploads of other keys in a shared bucket are left alone.
func (s *S3Store) AbortStaleUploads(ctx context.Context, before time.Time) error {
	// The whole bucket, since MinIO matches a prefix only against whole keys.
	query := url.Values{"uploads": {""}}
	for {
		var page struct {
			IsTruncated        bool   `xml:"IsTruncated"`
			NextKeyMarker      string `xml:"NextKeyMarker"`
			NextUploadIDMarker string `xml:"NextUploadIdMarker"`
			Uploads            []struct {
				Key       string    `xml:"Key"`
				UploadID  string    `xml:"UploadId"`
				Initiated time.Time `xml:"Initiated"`
			} `xml:"Upload"`
		}
		if err := s.doXML(ctx, http.MethodGet, "", query.Encode(), nil, &page); err != nil {
			return err
		}
		for _, upload := range page.Uploads {
			key, ours := strings.CutPrefix(upload.Key, s.prefix)
			if !ours || !ValidID(key) || !upload.Initiated.Before(before) {
				continue
			}
			if err := s.abortMultipart(ctx, key, upload.UploadID); err != nil {
				return err
			}
		}
		if !page.IsTruncated {
			return nil
		}
		query.Set("key-marker", page.NextKeyMarker)
		query.Set("upload-id-marker", page.NextUploadIDMarker)
	}
}

var errUnreadableAnswer = errors.New("s3: unreadable answer")

// doXML sends a request with an optional XML body and decodes the XML answer into out.
// An <Error> answer with a 2xx status is an error too, and so is one cut short.
func (s *S3Store) doXML(ctx context.Context, method, key, query string, payload []byte, out any) error {
	var body *s3Body
	if payload != nil {
		body = &s3Body{size: int64(len(payload)), open: func() (io.ReadCloser, error) {
			return io.NopCloser(bytes.NewReader(payload)), nil
		}}
	}
	response, err := s.do(ctx, method, key, query, body)
	if err != nil {
		return err
	}
	defer response.Body.Close()
	data, err := io.ReadAll(io.LimitReader(response.Body, 16<<20))
	if err != nil {
		return err
	}
	if len(bytes.TrimSpace(data)) == 0 && out == nil {
		return nil
	}
	var root struct {
		XMLName xml.Name
		Code    string `xml:"Code"`
		Message string `xml:"Message"`
	}
	if err := xml.Unmarshal(data, &root); err != nil {
		return fmt.Errorf("%w: %w", errUnreadableAnswer, err)
	}
	if root.XMLName.Local == "Error" {
		return &S3Error{Status: response.StatusCode, Code: root.Code, Message: root.Message}
	}
	if out == nil {
		return nil
	}
	return xml.Unmarshal(data, out)
}
