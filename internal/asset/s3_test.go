package asset

import (
	"bytes"
	"context"
	"crypto/md5"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"
)

type fakeS3 struct {
	mu       sync.Mutex
	objects  map[string][]byte
	requests []*http.Request
	// fail answers the next requests with these statuses before serving normally.
	fail        []int
	ignoreRange bool
	// ignoreHash takes bodies that are not the signed ones.
	ignoreHash bool
	multipartState
}

func (f *fakeS3) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	body, _ := io.ReadAll(r.Body)
	f.mu.Lock()
	defer f.mu.Unlock()
	f.requests = append(f.requests, r)
	if len(f.fail) > 0 {
		status := f.fail[0]
		f.fail = f.fail[1:]
		w.WriteHeader(status)
		_, _ = io.WriteString(w, `<Error><Code>SlowDown</Code><Message>Please reduce your request rate.</Message></Error>`)
		return
	}
	if r.Host != "photos.s3.test" {
		w.WriteHeader(http.StatusNotFound)
		_, _ = io.WriteString(w, `<?xml version="1.0"?><Error><Code>NoSuchBucket</Code><Message>The specified bucket does not exist</Message></Error>`)
		return
	}
	if signed := r.Header.Get(contentHashHeader); signed != "" && signed != hashOf(body) && !f.ignoreHash {
		w.WriteHeader(http.StatusBadRequest)
		_, _ = io.WriteString(w, `<Error><Code>XAmzContentSHA256Mismatch</Code></Error>`)
		return
	}
	if f.multipart(w, r, body) {
		return
	}
	switch r.Method {
	case http.MethodHead:
		if r.URL.Path == "/" {
			return
		}
		object, ok := f.objects[r.URL.Path]
		if !ok {
			w.WriteHeader(http.StatusNotFound)
			return
		}
		w.Header().Set("Content-Length", strconv.Itoa(len(object)))
	case http.MethodPut:
		f.objects[r.URL.Path] = body
	case http.MethodGet:
		object, ok := f.objects[r.URL.Path]
		if !ok {
			w.WriteHeader(http.StatusNotFound)
			_, _ = io.WriteString(w, `<Error><Code>NoSuchKey</Code><Message>The specified key does not exist.</Message></Error>`)
			return
		}
		var start, end int
		if _, err := fmt.Sscanf(r.Header.Get("Range"), "bytes=%d-%d", &start, &end); err == nil && !f.ignoreRange {
			w.Header().Set("Content-Length", strconv.Itoa(end+1-start))
			w.WriteHeader(http.StatusPartialContent)
			_, _ = w.Write(object[start : end+1])
			return
		}
		w.Header().Set("Content-Length", strconv.Itoa(len(object)))
		_, _ = w.Write(object)
	case http.MethodDelete:
		delete(f.objects, r.URL.Path)
		w.WriteHeader(http.StatusNoContent)
	}
}

func hashOf(data []byte) string {
	sum := sha256.Sum256(data)
	return hex.EncodeToString(sum[:])
}

// newFakeS3Store points a virtual-hosted store at a fake service listening on loopback.
func newFakeS3Store(t *testing.T, bucket string) (*S3Store, *fakeS3) {
	t.Helper()
	fake := &fakeS3{objects: map[string][]byte{}, multipartState: multipartState{uploads: map[string]*fakeUpload{}}}
	server := httptest.NewServer(fake)
	t.Cleanup(server.Close)
	store, err := NewS3Store(S3Config{
		Endpoint: "http://s3.test", Bucket: bucket, Prefix: "vylk/", Region: "us-east-1",
		Credentials: Credentials{AccessKeyID: "AKID", SecretAccessKey: "SECRET"},
	})
	if err != nil {
		t.Fatal(err)
	}
	transport := store.client.Transport.(*http.Transport)
	transport.DialContext = func(ctx context.Context, network, _ string) (net.Conn, error) {
		return (&net.Dialer{}).DialContext(ctx, network, server.Listener.Addr().String())
	}
	store.wait = func(context.Context, time.Duration) error { return nil }
	return store, fake
}

func stagedFile(t *testing.T, data []byte) string {
	t.Helper()
	path := filepath.Join(t.TempDir(), "staged")
	if err := os.WriteFile(path, data, 0o600); err != nil {
		t.Fatal(err)
	}
	return path
}

func TestS3StoreGetRange(t *testing.T) {
	store, fake := newFakeS3Store(t, "photos")
	ctx := context.Background()
	if err := store.Put(ctx, "abc", stagedFile(t, []byte("0123456789"))); err != nil {
		t.Fatal(err)
	}
	body, err := store.GetRange(ctx, "abc", Range{3, 6})
	if err != nil {
		t.Fatal(err)
	}
	got, _ := io.ReadAll(body)
	_ = body.Close()
	if string(got) != "3456" {
		t.Fatalf("range = %q", got)
	}
	if _, err := store.GetRange(ctx, "missing", Range{0, 1}); !errors.Is(err, ErrNotFound) {
		t.Fatalf("missing object = %v", err)
	}
	// A service that sends the whole object must not pass for the part asked for.
	fake.ignoreRange = true
	if _, err := store.GetRange(ctx, "abc", Range{3, 6}); err == nil {
		t.Fatal("accepted a whole object as a range")
	}
}

func TestS3StoreRoundTrip(t *testing.T) {
	store, fake := newFakeS3Store(t, "photos")
	ctx := context.Background()
	if err := store.Check(ctx); err != nil {
		t.Fatal(err)
	}
	data := bytes.Repeat([]byte("vylk"), 1<<20) // 4 MiB, above the 100-continue threshold
	staged := stagedFile(t, data)
	if err := store.Put(ctx, "abc", staged); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(staged); err != nil {
		t.Fatalf("Put removed the staged file: %v", err)
	}
	body, size, err := store.Get(ctx, "abc")
	if err != nil {
		t.Fatal(err)
	}
	got, _ := io.ReadAll(body)
	_ = body.Close()
	if size != int64(len(data)) || !bytes.Equal(got, data) {
		t.Fatalf("Get returned %d bytes (size %d), want %d", len(got), size, len(data))
	}
	if err := store.Delete(ctx, "abc"); err != nil {
		t.Fatal(err)
	}
	if _, _, err := store.Get(ctx, "abc"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("Get after Delete = %v, want ErrNotFound", err)
	}
	if len(fake.objects) != 0 {
		t.Fatalf("objects left behind: %v", fake.objects)
	}

	var put, get *http.Request
	for _, request := range fake.requests {
		switch {
		case request.Method == http.MethodPut && request.URL.Path == "/vylk/abc":
			put = request
		case request.Method == http.MethodGet && get == nil:
			get = request
		}
	}
	digest := sha256.Sum256(data)
	if got := put.Header.Get("X-Amz-Content-Sha256"); got != hex.EncodeToString(digest[:]) {
		t.Fatalf("PUT payload hash = %s", got)
	}
	sum := md5.Sum(data)
	if got := put.Header.Get("Content-MD5"); got != base64.StdEncoding.EncodeToString(sum[:]) {
		t.Fatalf("PUT Content-MD5 = %s", got)
	}
	if put.Header.Get("Expect") != "100-continue" {
		t.Fatal("large PUT did not wait for 100-continue")
	}
	if !strings.Contains(put.Header.Get("Authorization"), "Credential=AKID/") {
		t.Fatalf("PUT not signed: %q", put.Header.Get("Authorization"))
	}
	if get.Header.Get("Accept-Encoding") != "identity" {
		t.Fatalf("GET Accept-Encoding = %q, want identity", get.Header.Get("Accept-Encoding"))
	}
}

func TestS3StoreRetriesThrottlingThenGivesUp(t *testing.T) {
	store, fake := newFakeS3Store(t, "photos")
	ctx := context.Background()
	staged := stagedFile(t, []byte("retried body"))
	fake.fail = []int{http.StatusServiceUnavailable, http.StatusTooManyRequests}
	if err := store.Put(ctx, "abc", staged); err != nil {
		t.Fatalf("Put after two throttled attempts: %v", err)
	}
	if got := string(fake.objects["/vylk/abc"]); got != "retried body" {
		t.Fatalf("stored %q after retries", got)
	}

	fake.fail = []int{500, 500, 500, 500}
	err := store.Delete(ctx, "abc")
	var failure *S3Error
	if !errors.As(err, &failure) || failure.Status != 500 || failure.Code != "SlowDown" {
		t.Fatalf("Delete after %d attempts = %v, want SlowDown 500", s3Attempts, err)
	}
	if len(fake.fail) != 4-s3Attempts {
		t.Fatalf("made %d attempts, want %d", 4-len(fake.fail), s3Attempts)
	}

	fake.fail = []int{http.StatusForbidden, http.StatusForbidden}
	if err := store.Delete(ctx, "abc"); err == nil || len(fake.fail) != 1 {
		t.Fatalf("403 was retried or ignored: %v, %d left", err, len(fake.fail))
	}
}

func TestS3StoreMissingBucketIsAnError(t *testing.T) {
	store, _ := newFakeS3Store(t, "missing")
	ctx := context.Background()
	if err := store.Delete(ctx, "abc"); err == nil || !strings.Contains(err.Error(), "NoSuchBucket") {
		t.Fatalf("Delete in a missing bucket = %v, want NoSuchBucket", err)
	}
	if _, _, err := store.Get(ctx, "abc"); errors.Is(err, ErrNotFound) || err == nil {
		t.Fatalf("Get in a missing bucket = %v, want an error other than ErrNotFound", err)
	}
	if err := store.Check(ctx); err == nil {
		t.Fatal("Check passed for a missing bucket")
	}
}

func TestNewS3StoreBuildsURLs(t *testing.T) {
	for _, c := range []struct {
		config S3Config
		want   string
	}{
		{S3Config{Bucket: "notes", Region: "eu-west-1"}, "https://notes.s3.eu-west-1.amazonaws.com"},
		{S3Config{Bucket: "notes", Region: "us-east-1", Endpoint: "http://minio:9000", PathStyle: true}, "http://minio:9000/notes"},
		{S3Config{Bucket: "notes", Region: "auto", Endpoint: "https://acct.r2.example/"}, "https://notes.acct.r2.example"},
	} {
		c.config.Credentials = Credentials{AccessKeyID: "a", SecretAccessKey: "b"}
		store, err := NewS3Store(c.config)
		if err != nil {
			t.Fatal(err)
		}
		if got := store.base.String(); got != c.want {
			t.Errorf("%+v: base %s, want %s", c.config, got, c.want)
		}
	}
	for _, bad := range []S3Config{
		{Region: "us-east-1"},
		{Bucket: "notes", Region: "us-east-1", Endpoint: "minio:9000"},
		{Bucket: "notes", Region: "us-east-1", Endpoint: "http://minio:9000/sub"},
	} {
		bad.Credentials = Credentials{AccessKeyID: "a", SecretAccessKey: "b"}
		if _, err := NewS3Store(bad); err == nil {
			t.Errorf("NewS3Store(%+v) accepted", bad)
		}
	}
}

// TestS3StoreLive runs against a real service when VYLK_TEST_S3_ENDPOINT names one, such as
// MinIO in CI. The bucket must exist.
func TestS3StoreLive(t *testing.T) {
	endpoint := os.Getenv("VYLK_TEST_S3_ENDPOINT")
	if endpoint == "" {
		t.Skip("VYLK_TEST_S3_ENDPOINT is not set")
	}
	config := S3Config{
		Endpoint:  endpoint,
		Bucket:    os.Getenv("VYLK_TEST_S3_BUCKET"),
		Prefix:    "test/",
		Region:    "us-east-1",
		PathStyle: true,
		Credentials: Credentials{
			AccessKeyID:     os.Getenv("VYLK_TEST_S3_ACCESS_KEY_ID"),
			SecretAccessKey: os.Getenv("VYLK_TEST_S3_SECRET_ACCESS_KEY"),
		},
	}
	store, err := NewS3Store(config)
	if err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()
	if err := store.Check(ctx); err != nil {
		t.Fatal(err)
	}
	if !store.ChecksParts() {
		t.Fatal("the service takes damaged parts")
	}
	data := make([]byte, 3<<20+17)
	_, _ = rand.Read(data)
	key, _ := NewID()
	if err := store.Put(ctx, key, stagedFile(t, data)); err != nil {
		t.Fatal(err)
	}
	body, size, err := store.Get(ctx, key)
	if err != nil {
		t.Fatal(err)
	}
	got, _ := io.ReadAll(body)
	_ = body.Close()
	if size != int64(len(data)) || !bytes.Equal(got, data) {
		t.Fatalf("read back %d bytes (size %d), want %d", len(got), size, len(data))
	}
	if err := store.Delete(ctx, key); err != nil {
		t.Fatal(err)
	}
	if err := store.Delete(ctx, key); err != nil {
		t.Fatalf("second Delete: %v", err)
	}
	if _, _, err := store.Get(ctx, key); !errors.Is(err, ErrNotFound) {
		t.Fatalf("Get after Delete = %v, want ErrNotFound", err)
	}

	// Parts must be at least 5 MiB, except the last.
	store.partSize = 5 << 20
	large := make([]byte, 11<<20+9)
	_, _ = rand.Read(large)
	if err := store.Put(ctx, key, stagedFile(t, large)); err != nil {
		t.Fatal(err)
	}
	body, size, err = store.Get(ctx, key)
	if err != nil {
		t.Fatal(err)
	}
	got, _ = io.ReadAll(body)
	_ = body.Close()
	if size != int64(len(large)) || !bytes.Equal(got, large) {
		t.Fatalf("read back %d bytes of the multipart file (size %d), want %d", len(got), size, len(large))
	}
	if err := store.Delete(ctx, key); err != nil {
		t.Fatal(err)
	}

	// A browser's upload and download, with signed URLs and no credentials.
	direct, _ := NewID()
	id, _, err := store.StartUpload(ctx, direct, int64(len(large)))
	if err != nil {
		t.Fatal(err)
	}
	for {
		parts, stored, err := store.ContinueUpload(ctx, direct, id, int64(len(large)))
		if err != nil {
			t.Fatal(err)
		}
		if len(parts) == 0 {
			break
		}
		if stored == 0 {
			parts = parts[:2]
			// The URL takes only the part it was signed for.
			whole := large[:parts[0].End]
			damaged := bytes.Clone(whole)
			damaged[len(damaged)-1] ^= 1
			for name, test := range map[string]struct {
				body   []byte
				header string
				want   int
			}{
				"another length": {[]byte("short"), hashOf(whole), http.StatusForbidden},
				"damaged":        {damaged, hashOf(whole), http.StatusBadRequest},
				"another hash":   {damaged, hashOf(damaged), http.StatusForbidden},
			} {
				if got := sendAs(t, store, direct, id, int64(len(large)), 0, hashOf(whole), test.header, test.body); got != test.want {
					t.Fatalf("a part with %s = %d, want %d", name, got, test.want)
				}
			}
		}
		for _, part := range parts {
			send(t, store, direct, id, int64(len(large)), part.Start, large[part.Start:part.End])
		}
	}
	request, _ := http.NewRequest(http.MethodGet, store.DownloadURL(direct), nil)
	request.Header.Set("Range", "bytes=5-6000000")
	response, err := http.DefaultClient.Do(request)
	if err != nil {
		t.Fatal(err)
	}
	got, _ = io.ReadAll(response.Body)
	_ = response.Body.Close()
	if response.StatusCode != http.StatusPartialContent || !bytes.Equal(got, large[5:6000001]) {
		t.Fatalf("ranged download = %d with %d bytes", response.StatusCode, len(got))
	}
	if err := store.Delete(ctx, direct); err != nil {
		t.Fatal(err)
	}

	stale, _ := NewID()
	upload, err := store.createMultipart(ctx, stale)
	if err != nil {
		t.Fatal(err)
	}
	sendPart := func() error {
		query := url.Values{"partNumber": {"1"}, "uploadId": {upload}}.Encode()
		response, err := store.do(ctx, http.MethodPut, stale, query, &s3Body{size: 1, open: func() (io.ReadCloser, error) {
			return io.NopCloser(strings.NewReader("x")), nil
		}})
		if err == nil {
			_ = response.Body.Close()
		}
		return err
	}
	if err := store.AbortStaleUploads(ctx, time.Now().Add(-time.Hour)); err != nil {
		t.Fatal(err)
	}
	if err := sendPart(); err != nil {
		t.Fatalf("a fresh upload was aborted: %v", err)
	}
	if err := store.AbortStaleUploads(ctx, time.Now().Add(time.Hour)); err != nil {
		t.Fatal(err)
	}
	if err := sendPart(); !s3Code(err, "NoSuchUpload") {
		t.Fatalf("part for a stale upload = %v, want NoSuchUpload", err)
	}

	wrong := config
	wrong.SecretAccessKey = "not-the-secret"
	denied, _ := NewS3Store(wrong)
	var failure *S3Error
	if err := denied.Check(ctx); !errors.As(err, &failure) || failure.Status != http.StatusForbidden {
		t.Fatalf("Check with a wrong secret = %v, want 403", err)
	}
	missing := config
	missing.Bucket = "vylk-missing-bucket"
	absent, _ := NewS3Store(missing)
	if err := absent.Check(ctx); !errors.As(err, &failure) || failure.Status != http.StatusNotFound {
		t.Fatalf("Check for a missing bucket = %v, want 404", err)
	}
}
