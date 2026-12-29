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

// send does what a browser does with a part's URL.
func send(t *testing.T, store *S3Store, part UploadPart, body []byte) {
	t.Helper()
	request, err := http.NewRequest(http.MethodPut, part.URL, bytes.NewReader(body))
	if err != nil {
		t.Fatal(err)
	}
	response, err := store.client.Do(request)
	if err != nil {
		t.Fatal(err)
	}
	_ = response.Body.Close()
	if response.StatusCode != http.StatusOK {
		t.Fatalf("part at %d = %d", part.Start, response.StatusCode)
	}
}

func TestBrowserUploadResumesFromThePartsTheBucketHolds(t *testing.T) {
	store, fake := multipartStore(t)
	fake.pageSize = 1
	ctx := context.Background()
	data := randomBytes(t, 12<<20+5)
	size := int64(len(data))
	id, err := store.StartUpload(ctx, "big")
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
	if len(parts) != 3 || stored != 0 || parts[2].Start != 10<<20 || parts[2].End != size {
		t.Fatalf("first answer = %+v, stored %d", parts, stored)
	}
	query, _ := url.Parse(parts[0].URL)
	if got := query.Query().Get("X-Amz-SignedHeaders"); got != "content-length;host" {
		t.Fatalf("signed headers = %s: the length of a part must be fixed", got)
	}
	send(t, store, parts[0], data[:5<<20])
	send(t, store, parts[1], data[5<<20:6<<20]) // Cut short.
	send(t, store, parts[2], data[10<<20:])
	parts, stored = next()
	if len(parts) != 1 || parts[0].Start != 5<<20 || stored != 7<<20+5 {
		t.Fatalf("second answer = %+v, stored %d", parts, stored)
	}
	if len(fake.objects) != 0 {
		t.Fatal("joined an incomplete file")
	}
	send(t, store, parts[0], data[5<<20:10<<20])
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

func TestBrowserUploadReportsAnUploadTheBucketDropped(t *testing.T) {
	store, _ := multipartStore(t)
	ctx := context.Background()
	id, err := store.StartUpload(ctx, "big")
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
