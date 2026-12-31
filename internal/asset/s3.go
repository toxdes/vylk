package asset

import (
	"context"
	"crypto/md5"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/xml"
	"errors"
	"fmt"
	"io"
	"math/rand/v2"
	"net"
	"net/http"
	"net/url"
	"os"
	"strings"
	"time"
)

// MaxS3ObjectSize is the largest object S3 stores.
const MaxS3ObjectSize = 5 << 40

const (
	s3Attempts = 3
	// Bodies above this wait for the server's go-ahead before sending.
	s3ExpectContinueSize = 2 << 20
	// Files up to this size upload in one request; larger ones in parts of at least this
	// size, as S3 takes at most 10,000 parts.
	s3PartSize = 16 << 20
	s3MaxParts = 10_000
)

// S3Config names a bucket on AWS S3 or an S3-compatible service.
type S3Config struct {
	// Endpoint is the service URL, such as http://minio:9000. Empty means AWS in Region.
	Endpoint string
	Bucket   string
	// Prefix goes in front of every object key, such as "vylk/".
	Prefix    string
	Region    string
	PathStyle bool
	Credentials
}

// S3Store keeps blobs as objects in one bucket.
type S3Store struct {
	base        url.URL // bucket URL
	prefix      string
	credentials Credentials
	region      string
	client      *http.Client
	now         func() time.Time
	partSize    int64
	// checksParts is set by Check.
	checksParts bool
	// wait sleeps before a retry; tests replace it.
	wait func(context.Context, time.Duration) error
}

// S3Error is an error response from the service.
type S3Error struct {
	Status  int
	Code    string
	Message string
}

func (e *S3Error) Error() string {
	if e.Code == "" {
		return fmt.Sprintf("s3: HTTP %d", e.Status)
	}
	return fmt.Sprintf("s3: %s: %s", e.Code, e.Message)
}

func NewS3Store(config S3Config) (*S3Store, error) {
	if config.Bucket == "" || config.Region == "" {
		return nil, errors.New("s3: bucket and region are required")
	}
	if config.AccessKeyID == "" || config.SecretAccessKey == "" {
		return nil, errors.New("s3: access key ID and secret access key are required")
	}
	endpoint := config.Endpoint
	if endpoint == "" {
		endpoint = "https://s3." + config.Region + ".amazonaws.com"
	}
	base, err := url.Parse(endpoint)
	if err != nil || (base.Scheme != "https" && base.Scheme != "http") || base.Host == "" ||
		base.RawQuery != "" || strings.Trim(base.Path, "/") != "" {
		return nil, fmt.Errorf("s3: endpoint must be an http or https URL with no path, not %q", endpoint)
	}
	base.Path = ""
	if config.PathStyle {
		base.Path = "/" + config.Bucket
	} else {
		base.Host = config.Bucket + "." + base.Host
	}
	transport := http.DefaultTransport.(*http.Transport).Clone()
	transport.ExpectContinueTimeout = 2 * time.Second
	transport.ResponseHeaderTimeout = time.Minute
	return &S3Store{
		base:        *base,
		prefix:      config.Prefix,
		credentials: config.Credentials,
		region:      config.Region,
		client:      &http.Client{Transport: transport},
		now:         time.Now,
		partSize:    s3PartSize,
		wait: func(ctx context.Context, delay time.Duration) error {
			timer := time.NewTimer(delay)
			defer timer.Stop()
			select {
			case <-ctx.Done():
				return ctx.Err()
			case <-timer.C:
				return nil
			}
		},
	}, nil
}

// Check proves the bucket exists and takes a write and a delete, so a wrong setting fails
// at startup rather than at the first upload.
func (s *S3Store) Check(ctx context.Context) error {
	response, err := s.do(ctx, http.MethodHead, "", "", nil)
	var failure *S3Error
	if errors.As(err, &failure) && failure.Status == http.StatusNotFound {
		return fmt.Errorf("the bucket does not exist: %w", err)
	}
	if errors.As(err, &failure) && failure.Status == http.StatusForbidden {
		return fmt.Errorf("access denied; check the credentials, region and bucket policy: %w", err)
	}
	if err != nil {
		return fmt.Errorf("bucket: %w", err)
	}
	_ = response.Body.Close()
	id, err := NewID()
	if err != nil {
		return err
	}
	key := ".vylk-probe-" + id
	probe := []byte("vylk")
	if err := s.put(ctx, key, int64(len(probe)), func() (io.ReadCloser, error) {
		return io.NopCloser(strings.NewReader(string(probe))), nil
	}); err != nil {
		return fmt.Errorf("write: %w", err)
	}
	if err := s.Delete(ctx, key); err != nil {
		return fmt.Errorf("delete: %w", err)
	}
	if s.checksParts, err = s.refusesDamagedParts(ctx, key); err != nil {
		return fmt.Errorf("upload a part: %w", err)
	}
	return nil
}

// Put uploads the staged file and leaves it in place.
func (s *S3Store) Put(ctx context.Context, key, stagedPath string) error {
	info, err := os.Stat(stagedPath)
	if err != nil {
		return err
	}
	if info.Size() > s.partSize {
		return s.putMultipart(ctx, key, stagedPath, info.Size())
	}
	return s.put(ctx, key, info.Size(), func() (io.ReadCloser, error) { return os.Open(stagedPath) })
}

func (s *S3Store) put(ctx context.Context, key string, size int64, open func() (io.ReadCloser, error)) error {
	response, err := s.do(ctx, http.MethodPut, key, "", &s3Body{size: size, open: open})
	if err != nil {
		return err
	}
	return response.Body.Close()
}

func (s *S3Store) Get(ctx context.Context, key string) (io.ReadCloser, int64, error) {
	response, err := s.do(ctx, http.MethodGet, key, "", nil)
	if noSuchKey(err) {
		return nil, 0, ErrNotFound
	}
	if err != nil {
		return nil, 0, err
	}
	if response.ContentLength < 0 {
		_ = response.Body.Close()
		return nil, 0, errors.New("s3: object response has no length")
	}
	return response.Body, response.ContentLength, nil
}

func (s *S3Store) Delete(ctx context.Context, key string) error {
	// S3 answers 204 for a missing key; some compatible services answer NoSuchKey.
	response, err := s.do(ctx, http.MethodDelete, key, "", nil)
	if noSuchKey(err) {
		return nil
	}
	if err != nil {
		return err
	}
	return response.Body.Close()
}

func noSuchKey(err error) bool { return s3Code(err, "NoSuchKey") }

func s3Code(err error, code string) bool {
	var failure *S3Error
	return errors.As(err, &failure) && failure.Code == code
}

type s3Body struct {
	size int64
	open func() (io.ReadCloser, error)
}

func (s *S3Store) GetRange(ctx context.Context, key string, span Range) (io.ReadCloser, error) {
	response, err := s.doRange(ctx, http.MethodGet, key, "", nil, &span)
	if noSuchKey(err) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	if response.StatusCode != http.StatusPartialContent || response.ContentLength != span.Length() {
		_ = response.Body.Close()
		return nil, errors.New("s3: service did not send the requested range")
	}
	return response.Body, nil
}

// do sends one request, retrying throttling, server errors and network failures. Retrying is
// safe: a repeated CreateMultipartUpload leaves an unused upload that AbortStaleUploads
// removes, and CompleteMultipartUpload checks a NoSuchUpload answer. Error responses return
// an *S3Error.
func (s *S3Store) do(ctx context.Context, method, key, query string, body *s3Body) (*http.Response, error) {
	return s.doRange(ctx, method, key, query, body, nil)
}

func (s *S3Store) doRange(ctx context.Context, method, key, query string, body *s3Body, span *Range) (*http.Response, error) {
	var hashes bodyHashes
	for attempt := 1; ; attempt++ {
		response, err := s.send(ctx, method, key, query, body, span, &hashes)
		if err == nil && response.StatusCode < 300 {
			return response, nil
		}
		retry := false
		if err == nil {
			err = readS3Error(response)
			retry = response.StatusCode >= 500 || response.StatusCode == http.StatusTooManyRequests
		} else {
			var netErr net.Error
			retry = ctx.Err() == nil && (errors.As(err, &netErr) || errors.Is(err, io.ErrUnexpectedEOF))
		}
		if !retry || attempt == s3Attempts {
			return nil, err
		}
		// Full jitter on 100 ms doubling.
		delay := time.Duration(rand.Int64N(int64(100*time.Millisecond) << attempt))
		if waitErr := s.wait(ctx, delay); waitErr != nil {
			return nil, err
		}
	}
}

func (s *S3Store) send(ctx context.Context, method, key, query string, body *s3Body, span *Range, hashes *bodyHashes) (*http.Response, error) {
	target := s.target(key, query)
	request, err := http.NewRequestWithContext(ctx, method, target.String(), nil)
	if err != nil {
		return nil, err
	}
	if *hashes == (bodyHashes{}) {
		if *hashes, err = hashBody(body); err != nil {
			return nil, err
		}
	}
	if body != nil {
		reader, err := body.open()
		if err != nil {
			return nil, err
		}
		request.Body = reader
		request.ContentLength = body.size
		if body.size == 0 {
			request.Body = http.NoBody
			_ = reader.Close()
		}
		request.Header.Set("Content-MD5", hashes.md5)
		if body.size > s3ExpectContinueSize {
			request.Header.Set("Expect", "100-continue")
		}
	}
	if method == http.MethodGet {
		// Go would otherwise ask for gzip and decompress, so the length would not match.
		request.Header.Set("Accept-Encoding", "identity")
	}
	if span != nil {
		request.Header.Set("Range", fmt.Sprintf("bytes=%d-%d", span.Start, span.End))
	}
	request.Header.Set(contentHashHeader, hashes.sha256)
	SignS3Request(request, s.credentials, s.region, hashes.sha256, s.now())
	return s.client.Do(request)
}

// target is the URL of an object, or of the bucket for an empty key.
func (s *S3Store) target(key, query string) url.URL {
	target := s.base
	if key != "" {
		target.Path += "/" + s.prefix + key
		target.RawPath = escapePath(target.Path, false)
	}
	target.RawQuery = query
	return target
}

// bodyHashes let the service refuse a body that was damaged on the way. Every service documents
// Content-MD5; not all document that they check the signed SHA-256.
type bodyHashes struct{ sha256, md5 string }

func hashBody(body *s3Body) (bodyHashes, error) {
	signed, sum := sha256.New(), md5.New()
	if body != nil {
		reader, err := body.open()
		if err != nil {
			return bodyHashes{}, err
		}
		defer reader.Close()
		if _, err := io.Copy(io.MultiWriter(signed, sum), reader); err != nil {
			return bodyHashes{}, err
		}
	}
	return bodyHashes{hex.EncodeToString(signed.Sum(nil)), base64.StdEncoding.EncodeToString(sum.Sum(nil))}, nil
}

func readS3Error(response *http.Response) error {
	defer response.Body.Close()
	failure := &S3Error{Status: response.StatusCode}
	var parsed struct {
		Code    string `xml:"Code"`
		Message string `xml:"Message"`
	}
	data, _ := io.ReadAll(io.LimitReader(response.Body, 64<<10))
	if xml.Unmarshal(data, &parsed) == nil {
		failure.Code, failure.Message = parsed.Code, parsed.Message
	}
	return failure
}
