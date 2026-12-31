package asset

import (
	"bytes"
	"context"
	"errors"
	"net/http"
	"net/url"
	"testing"
	"time"
)

// The example in "Authenticating Requests: Using Query Parameters" of the S3 API reference.
func TestPresignMatchesThePublishedExample(t *testing.T) {
	request, _ := http.NewRequest(http.MethodGet, "https://examplebucket.s3.amazonaws.com/test.txt", nil)
	PresignS3Request(request, Credentials{AccessKeyID: "AKIAIOSFODNN7EXAMPLE", SecretAccessKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY"},
		"us-east-1", time.Date(2013, 5, 24, 0, 0, 0, 0, time.UTC), 24*time.Hour)
	want := "aeeed9bbccd4d02ee5c0109b86d86835f995330da4c265957d157751f604d404"
	if got := request.URL.Query().Get("X-Amz-Signature"); got != want {
		t.Fatalf("signature = %s, want %s\n%s", got, want, request.URL)
	}
}

// send does what a browser does with a part.
func send(t *testing.T, store *S3Store, key, id string, size, start int64, body []byte) {
	t.Helper()
	if status := sendAs(t, store, key, id, size, start, hashOf(body), hashOf(body), body); status != http.StatusOK {
		t.Fatalf("part at %d = %d", start, status)
	}
}

// sendAs sends body to a URL signed for one hash, claiming another.
func sendAs(t *testing.T, store *S3Store, key, id string, size, start int64, signed, claimed string, body []byte) int {
	t.Helper()
	target, headers, err := store.PartURL(key, id, size, start, signed)
	if err != nil {
		t.Fatal(err)
	}
	request, err := http.NewRequest(http.MethodPut, target, bytes.NewReader(body))
	if err != nil {
		t.Fatal(err)
	}
	for name := range headers {
		request.Header.Set(name, claimed)
	}
	response, err := store.client.Do(request)
	if err != nil {
		t.Fatal(err)
	}
	_ = response.Body.Close()
	return response.StatusCode
}

func TestBrowserUploadResumesFromThePartsTheBucketHolds(t *testing.T) {
	store, fake := multipartStore(t)
	fake.pageSize = 1
	ctx := context.Background()
	data := randomBytes(t, 12<<20+5)
	size := int64(len(data))
	id, first, err := store.StartUpload(ctx, "big", size)
	if err != nil {
		t.Fatal(err)
	}
	next := func() ([]UploadPart, int64) {
		t.Helper()
		parts, stored, err := store.ContinueUpload(ctx, "big", id, size)
		if err != nil {
			t.Fatal(err)
		}
		return parts, stored
	}
	parts, stored := next()
	if len(first) != 3 || first[2].End != size {
		t.Fatalf("parts of a new upload = %+v", first)
	}
	if len(parts) != 3 || stored != 0 || parts[2].Start != 10<<20 || parts[2].End != size {
		t.Fatalf("first answer = %+v, stored %d", parts, stored)
	}
	target, _, err := store.PartURL("big", id, size, 0, hashOf(data[:5<<20]))
	if err != nil {
		t.Fatal(err)
	}
	query, _ := url.Parse(target)
	if got := query.Query().Get("X-Amz-SignedHeaders"); got != "content-length;host;x-amz-content-sha256" {
		t.Fatalf("signed headers = %s: the length and hash of a part must be fixed", got)
	}
	for _, start := range []int64{-5 << 20, 1, 15 << 20} {
		if _, _, err := store.PartURL("big", id, size, start, hashOf(nil)); !errors.Is(err, ErrNotAPart) {
			t.Fatalf("URL of a part at %d: %v", start, err)
		}
	}
	send(t, store, "big", id, size, 0, data[:5<<20])
	send(t, store, "big", id, size, 5<<20, data[5<<20:6<<20]) // Cut short.
	send(t, store, "big", id, size, 10<<20, data[10<<20:])
	parts, stored = next()
	if len(parts) != 1 || parts[0].Start != 5<<20 || stored != 7<<20+5 {
		t.Fatalf("second answer = %+v, stored %d", parts, stored)
	}
	if len(fake.objects) != 0 {
		t.Fatal("joined an incomplete file")
	}
	send(t, store, "big", id, size, 5<<20, data[5<<20:10<<20])
	if parts, stored = next(); len(parts) != 0 || stored != size {
		t.Fatalf("last answer = %+v, stored %d", parts, stored)
	}
	if !bytes.Equal(fake.objects["/vylk/big"], data) {
		t.Fatal("the stored file differs")
	}
	// The answer above may be lost; asking again still finds the file.
	if parts, stored = next(); len(parts) != 0 || stored != size {
		t.Fatalf("answer after the join = %+v, stored %d", parts, stored)
	}
}

func TestCheckFindsOutWhetherTheBucketRefusesDamagedParts(t *testing.T) {
	for name, test := range map[string]struct {
		setUp func(*fakeS3)
		want  bool
	}{
		"checks":          {func(*fakeS3) {}, true},
		"does not check":  {func(f *fakeS3) { f.ignoreHash = true }, false},
		"takes no parts":  {func(f *fakeS3) { f.failPart = 1 }, false},
		"busy for a time": {func(f *fakeS3) { f.failPartTimes = 2 }, true},
	} {
		store, fake := newFakeS3Store(t, "photos")
		test.setUp(fake)
		if err := store.Check(context.Background()); err != nil {
			t.Fatalf("%s: %v", name, err)
		}
		if store.ChecksParts() != test.want {
			t.Errorf("%s: ChecksParts = %v", name, !test.want)
		}
		if len(fake.uploads) != 0 || len(fake.objects) != 0 {
			t.Errorf("%s: left %d uploads and %d objects", name, len(fake.uploads), len(fake.objects))
		}
	}
	store, fake := newFakeS3Store(t, "photos")
	fake.failPartTimes = s3Attempts
	if err := store.Check(context.Background()); err == nil {
		t.Error("Check says nothing about a service that is down")
	}
}

func TestBrowserUploadReportsAnUploadTheBucketDropped(t *testing.T) {
	store, _ := multipartStore(t)
	ctx := context.Background()
	id, _, err := store.StartUpload(ctx, "big", 11<<20)
	if err != nil {
		t.Fatal(err)
	}
	for range 2 {
		if err := store.AbortUpload(ctx, "big", id); err != nil {
			t.Fatal(err)
		}
	}
	if _, _, err := store.ContinueUpload(ctx, "big", id, 11<<20); !errors.Is(err, ErrUploadGone) {
		t.Fatalf("ContinueUpload = %v, want ErrUploadGone", err)
	}
}

func TestDownloadURLStaysTheSameForAWhile(t *testing.T) {
	store, _ := multipartStore(t)
	now := time.Date(2026, 5, 1, 10, 0, 0, 0, time.UTC)
	store.now = func() time.Time { return now }
	first := store.DownloadURL("big")
	now = now.Add(29 * time.Minute)
	if store.DownloadURL("big") != first {
		t.Fatal("the browser cannot reuse what it read a moment ago")
	}
	query, _ := url.Parse(first)
	expires, _ := time.ParseDuration(query.Query().Get("X-Amz-Expires") + "s")
	if left := now.Add(-29 * time.Minute).Add(expires).Sub(now); left < 30*time.Minute {
		t.Fatalf("a URL handed out late works for %s", left)
	}
	if cache := query.Query().Get("response-cache-control"); cache != "private, max-age=1800, immutable" {
		t.Fatalf("Cache-Control = %q", cache)
	}
	now = now.Add(2 * time.Minute)
	if store.DownloadURL("big") == first {
		t.Fatal("the URL never changes")
	}
}
