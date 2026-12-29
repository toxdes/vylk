package asset

import (
	"context"
	"errors"
	"net/http"
	"net/url"
	"strconv"
	"time"
)

// A browser that can reach the bucket sends and reads files itself, through URLs signed
// here. The server opens the upload, asks S3 which parts it holds, and joins them.

const (
	// One answer signs this many parts, so a URL is used soon after it is signed.
	directParts = 16
	// S3 checks the time when a request starts, so a slow part may finish later.
	partURLLife = time.Hour
	// A download URL is signed for a full window past the one it is handed out in.
	downloadURLSame = 30 * time.Minute
	downloadURLLife = 2 * downloadURLSame
)

// ErrUploadGone reports a multipart upload that S3 no longer has and that stored no file.
var ErrUploadGone = errors.New("s3: the upload no longer exists")

// UploadPart is a span of a file, End excluded, and the URL that takes it.
type UploadPart struct {
	URL   string `json:"url"`
	Start int64  `json:"start"`
	End   int64  `json:"end"`
}

// Origin is the scheme and host browsers reach the bucket at.
func (s *S3Store) Origin() string { return s.base.Scheme + "://" + s.base.Host }

// StartUpload opens an upload and returns its ID for ContinueUpload, with the first parts.
func (s *S3Store) StartUpload(ctx context.Context, key string, size int64) (string, []UploadPart, error) {
	id, err := s.createMultipart(ctx, key)
	if err != nil {
		return "", nil, err
	}
	missing, _, _ := s.compareParts(key, id, size, nil)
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
	missing, complete, stored := s.compareParts(key, id, size, held)
	if len(missing) > 0 {
		return missing, stored, nil
	}
	return nil, size, s.completeMultipart(ctx, key, id, complete)
}

// compareParts signs the next parts that held lacks, and lists and measures those it has. Parts
// of another size than asked for do not count.
func (s *S3Store) compareParts(key, id string, size int64, held map[int]heldPart) (missing []UploadPart, complete []completedPart, stored int64) {
	partSize := s.partSizeFor(size)
	for number, start := 1, int64(0); start < size; number, start = number+1, start+partSize {
		end := min(start+partSize, size)
		if part := held[number]; part.Size == end-start {
			complete = append(complete, completedPart{number, part.ETag})
			stored += part.Size
		} else if len(missing) < directParts {
			query := url.Values{"partNumber": {strconv.Itoa(number)}, "uploadId": {id}}
			missing = append(missing, UploadPart{s.presign(http.MethodPut, key, query, end-start, s.now(), partURLLife), start, end})
		}
	}
	return missing, complete, stored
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
	return s.presign(http.MethodGet, key, query, 0, s.now().Truncate(downloadURLSame), downloadURLLife)
}

func (s *S3Store) presign(method, key string, query url.Values, length int64, at time.Time, life time.Duration) string {
	target := s.target(key, query.Encode())
	request := &http.Request{Method: method, URL: &target, ContentLength: length}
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
