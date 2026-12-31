package asset

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"
)

// A browser that can reach the bucket sends and reads files itself, through URLs signed
// here. The server opens the upload, asks S3 which parts it holds, and joins them. Each part's
// URL is signed for its SHA-256, so S3 holds only parts that arrived as they were sent, each in
// its place, and the joined file needs no other check.

const (
	// One answer names this many parts.
	directParts = 16
	// S3 checks the time when a request starts, so a slow part may finish later.
	partURLLife = time.Hour
	// A download URL is signed for a full window past the one it is handed out in.
	downloadURLSame = 30 * time.Minute
	downloadURLLife = 2 * downloadURLSame
)

// ErrUploadGone reports a multipart upload that S3 no longer has and that stored no file.
var ErrUploadGone = errors.New("s3: the upload no longer exists")

// ErrNotAPart reports an offset at which no part of the file starts.
var ErrNotAPart = errors.New("s3: no part starts there")

// UploadPart is a span of a file, End excluded.
type UploadPart struct {
	Start int64 `json:"start"`
	End   int64 `json:"end"`
}

// Origin is the scheme and host browsers reach the bucket at.
func (s *S3Store) Origin() string { return s.base.Scheme + "://" + s.base.Host }

// StartUpload opens an upload and returns its ID for ContinueUpload, with the first parts.
func (s *S3Store) StartUpload(ctx context.Context, key string, size int64) (string, []UploadPart, error) {
	id, err := s.createMultipart(ctx, key)
	if err != nil {
		return "", nil, err
	}
	missing, _, _ := s.compareParts(size, nil)
	return id, missing, nil
}

// ContinueUpload returns the next parts S3 does not hold yet and the bytes it does. Once it
// holds them all, it joins them into the object and returns no parts.
func (s *S3Store) ContinueUpload(ctx context.Context, key, id string, size int64) ([]UploadPart, int64, error) {
	held, err := s.listParts(ctx, key, id)
	if s3Code(err, "NoSuchUpload") {
		// The parts were joined, but the answer or the server was lost before it was recorded.
		if s.exists(ctx, key) {
			return nil, size, nil
		}
		return nil, 0, ErrUploadGone
	}
	if err != nil {
		return nil, 0, err
	}
	missing, complete, stored := s.compareParts(size, held)
	if len(missing) > 0 {
		return missing, stored, nil
	}
	return nil, size, s.completeMultipart(ctx, key, id, complete)
}

// compareParts names the next parts that held lacks, and lists and measures those it has. Parts
// of another size than asked for do not count.
func (s *S3Store) compareParts(size int64, held map[int]heldPart) (missing []UploadPart, complete []completedPart, stored int64) {
	partSize := s.partSizeFor(size)
	for number, start := 1, int64(0); start < size; number, start = number+1, start+partSize {
		end := min(start+partSize, size)
		if part := held[number]; part.Size == end-start {
			complete = append(complete, completedPart{number, part.ETag})
			stored += part.Size
		} else if len(missing) < directParts {
			missing = append(missing, UploadPart{start, end})
		}
	}
	return missing, complete, stored
}

// PartURL takes the part that starts at start, sent with the headers in the answer. S3 refuses
// it unless its SHA-256, in hex, is sum.
func (s *S3Store) PartURL(key, id string, size, start int64, sum string) (string, map[string]string, error) {
	partSize := s.partSizeFor(size)
	if start < 0 || start >= size || start%partSize != 0 {
		return "", nil, ErrNotAPart
	}
	return s.partURL(key, id, int(start/partSize)+1, min(partSize, size-start), sum),
		map[string]string{contentHashHeader: sum}, nil
}

func (s *S3Store) partURL(key, id string, number int, length int64, sum string) string {
	query := url.Values{"partNumber": {strconv.Itoa(number)}, "uploadId": {id}}
	return s.presign(http.MethodPut, key, query, http.Header{contentHashHeader: {sum}}, length, s.now(), partURLLife)
}

// ChecksParts reports whether Check found that the bucket refuses a damaged part. If not, files
// go through the server, which checks them itself.
func (s *S3Store) ChecksParts() bool { return s.checksParts }

// refusesDamagedParts sends a part with a wrong byte and then the right one, the way a browser
// does. Some services sign a body's hash without checking it.
func (s *S3Store) refusesDamagedParts(ctx context.Context, key string) (bool, error) {
	id, err := s.createMultipart(ctx, key)
	if err != nil {
		return false, err
	}
	defer func() { _ = s.abortMultipart(ctx, key, id) }()
	sum := sha256.Sum256([]byte("vylk"))
	for _, test := range []struct {
		body  string
		taken bool
	}{{"vylK", false}, {"vylk", true}} {
		if taken, err := s.takesPart(ctx, key, id, test.body, hex.EncodeToString(sum[:])); err != nil || taken != test.taken {
			return false, err
		}
	}
	return true, nil
}

func (s *S3Store) takesPart(ctx context.Context, key, id, body, sum string) (bool, error) {
	for attempt := 1; ; attempt++ {
		request, err := http.NewRequestWithContext(ctx, http.MethodPut, s.partURL(key, id, 1, int64(len(body)), sum), strings.NewReader(body))
		if err != nil {
			return false, err
		}
		request.Header.Set(contentHashHeader, sum)
		response, err := s.client.Do(request)
		if err == nil {
			_ = response.Body.Close()
			if response.StatusCode < 500 || response.StatusCode == http.StatusNotImplemented {
				return response.StatusCode < 300, nil
			}
			err = fmt.Errorf("HTTP %d", response.StatusCode)
		}
		if attempt == s3Attempts {
			return false, err
		}
		if waitErr := s.wait(ctx, time.Second); waitErr != nil {
			return false, err
		}
	}
}

// AbortUpload drops an unfinished upload and its parts. One that is gone already is fine.
func (s *S3Store) AbortUpload(ctx context.Context, key, id string) error {
	if err := s.abortMultipart(ctx, key, id); !s3Code(err, "NoSuchUpload") {
		return err
	}
	return nil
}

// DownloadURL lets a browser read the object, whole or in ranges. The URL stays the same for a
// while, so the browser can show the object again from its cache.
func (s *S3Store) DownloadURL(key string) string {
	query := url.Values{"response-cache-control": {"private, max-age=" + strconv.Itoa(int(downloadURLSame.Seconds())) + ", immutable"}}
	return s.presign(http.MethodGet, key, query, nil, 0, s.now().Truncate(downloadURLSame), downloadURLLife)
}

func (s *S3Store) presign(method, key string, query url.Values, headers http.Header, length int64, at time.Time, life time.Duration) string {
	target := s.target(key, query.Encode())
	request := &http.Request{Method: method, URL: &target, Header: headers, ContentLength: length}
	PresignS3Request(request, s.credentials, s.region, at, life)
	return target.String()
}

type heldPart struct {
	PartNumber int    `xml:"PartNumber"`
	ETag       string `xml:"ETag"`
	Size       int64  `xml:"Size"`
}

func (s *S3Store) listParts(ctx context.Context, key, id string) (map[int]heldPart, error) {
	held := map[int]heldPart{}
	query := url.Values{"uploadId": {id}}
	for {
		var page struct {
			IsTruncated          bool       `xml:"IsTruncated"`
			NextPartNumberMarker string     `xml:"NextPartNumberMarker"`
			Parts                []heldPart `xml:"Part"`
		}
		if err := s.doXML(ctx, http.MethodGet, key, query.Encode(), nil, &page); err != nil {
			return nil, err
		}
		for _, part := range page.Parts {
			held[part.PartNumber] = part
		}
		if !page.IsTruncated {
			return held, nil
		}
		query.Set("part-number-marker", page.NextPartNumberMarker)
	}
}
