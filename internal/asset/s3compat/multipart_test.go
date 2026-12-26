package s3compat

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/xml"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"reflect"
	"sync"
	"testing"
	"time"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/service/s3"
	"github.com/aws/aws-sdk-go-v2/service/s3/types"

	"vylk/internal/asset"
)

type recorded struct {
	method, path  string
	query         url.Values
	contentLength int64
	body          []byte
}

// recorder answers multipart requests the way S3 does and records them.
type recorder struct {
	mu       sync.Mutex
	requests []recorded
	key      string
}

func (r *recorder) ServeHTTP(w http.ResponseWriter, request *http.Request) {
	body, _ := io.ReadAll(request.Body)
	query := request.URL.Query()
	query.Del("x-id") // The SDK names its operation in the query; S3 ignores it.
	r.mu.Lock()
	r.requests = append(r.requests, recorded{request.Method, request.URL.EscapedPath(), query, request.ContentLength, body})
	r.mu.Unlock()
	switch {
	case request.Method == http.MethodPost && query.Has("uploads"):
		fmt.Fprintf(w, `<InitiateMultipartUploadResult><Bucket>vylk</Bucket><Key>%s</Key><UploadId>upload-1</UploadId></InitiateMultipartUploadResult>`, r.key)
	case request.Method == http.MethodPut:
		w.Header().Set("ETag", fmt.Sprintf(`"etag-%s"`, query.Get("partNumber")))
	case request.Method == http.MethodPost:
		fmt.Fprintf(w, `<CompleteMultipartUploadResult><Bucket>vylk</Bucket><Key>%s</Key><ETag>"joined-2"</ETag></CompleteMultipartUploadResult>`, r.key)
	case request.Method == http.MethodGet:
		fmt.Fprintf(w, `<ListMultipartUploadsResult><Bucket>vylk</Bucket><IsTruncated>false</IsTruncated><Upload><Key>%s</Key><UploadId>upload-1</UploadId><Initiated>2020-01-01T00:00:00.000Z</Initiated></Upload></ListMultipartUploadsResult>`, r.key)
	case request.Method == http.MethodDelete:
		w.WriteHeader(http.StatusNoContent)
	}
}

func (r *recorder) take() []recorded {
	r.mu.Lock()
	defer r.mu.Unlock()
	requests := r.requests
	r.requests = nil
	return requests
}

type completeBody struct {
	XMLName xml.Name
	Parts   []struct {
		PartNumber int    `xml:"PartNumber"`
		ETag       string `xml:"ETag"`
	} `xml:"Part"`
}

// TestMultipartRequestsMatchSDK uploads one file with Vylk's store and with the SDK, then
// compares the requests: method, path, query, length and body.
func TestMultipartRequestsMatchSDK(t *testing.T) {
	id, err := asset.NewID()
	if err != nil {
		t.Fatal(err)
	}
	fake := &recorder{key: "test/" + id}
	server := httptest.NewServer(fake)
	defer server.Close()

	// Two parts at the default part size.
	data := make([]byte, 17<<20+3)
	if _, err := rand.Read(data); err != nil {
		t.Fatal(err)
	}
	staged := filepath.Join(t.TempDir(), "staged")
	if err := os.WriteFile(staged, data, 0o600); err != nil {
		t.Fatal(err)
	}
	credentials := asset.Credentials{AccessKeyID: "AKIDEXAMPLE", SecretAccessKey: "secret"}
	store, err := asset.NewS3Store(asset.S3Config{Endpoint: server.URL, Bucket: "vylk", Prefix: "test/",
		Region: "us-east-1", PathStyle: true, Credentials: credentials})
	if err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()
	if err := store.Put(ctx, id, staged); err != nil {
		t.Fatal(err)
	}
	if err := store.AbortStaleUploads(ctx, time.Now()); err != nil {
		t.Fatal(err)
	}
	ours := fake.take()

	sdk := s3.New(s3.Options{
		Region:       "us-east-1",
		BaseEndpoint: aws.String(server.URL),
		UsePathStyle: true,
		Retryer:      aws.NopRetryer{},
		Credentials: aws.CredentialsProviderFunc(func(context.Context) (aws.Credentials, error) {
			return aws.Credentials{AccessKeyID: credentials.AccessKeyID, SecretAccessKey: credentials.SecretAccessKey}, nil
		}),
		RequestChecksumCalculation: aws.RequestChecksumCalculationWhenRequired,
	})
	bucket, key := aws.String("vylk"), aws.String(fake.key)
	created, err := sdk.CreateMultipartUpload(ctx, &s3.CreateMultipartUploadInput{Bucket: bucket, Key: key})
	if err != nil {
		t.Fatal(err)
	}
	var parts []types.CompletedPart
	for number, offset := int32(1), 0; offset < len(data); number, offset = number+1, offset+16<<20 {
		chunk := data[offset:min(offset+16<<20, len(data))]
		uploaded, err := sdk.UploadPart(ctx, &s3.UploadPartInput{Bucket: bucket, Key: key, UploadId: created.UploadId,
			PartNumber: aws.Int32(number), Body: bytes.NewReader(chunk), ContentLength: aws.Int64(int64(len(chunk)))})
		if err != nil {
			t.Fatal(err)
		}
		parts = append(parts, types.CompletedPart{PartNumber: aws.Int32(number), ETag: uploaded.ETag})
	}
	if _, err := sdk.CompleteMultipartUpload(ctx, &s3.CompleteMultipartUploadInput{Bucket: bucket, Key: key,
		UploadId: created.UploadId, MultipartUpload: &types.CompletedMultipartUpload{Parts: parts}}); err != nil {
		t.Fatal(err)
	}
	listed, err := sdk.ListMultipartUploads(ctx, &s3.ListMultipartUploadsInput{Bucket: bucket})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := sdk.AbortMultipartUpload(ctx, &s3.AbortMultipartUploadInput{Bucket: bucket,
		Key: listed.Uploads[0].Key, UploadId: listed.Uploads[0].UploadId}); err != nil {
		t.Fatal(err)
	}
	theirs := fake.take()

	if len(ours) != len(theirs) {
		t.Fatalf("Vylk sent %d requests, the SDK %d", len(ours), len(theirs))
	}
	for i := range ours {
		a, b := ours[i], theirs[i]
		label := fmt.Sprintf("request %d (%s %v)", i+1, b.method, b.query)
		if a.method != b.method || a.path != b.path || !reflect.DeepEqual(a.query, b.query) {
			t.Errorf("%s differs\nours   %s %s %v\ntheirs %s %s %v", label, a.method, a.path, a.query, b.method, b.path, b.query)
		}
		if a.method == http.MethodPost && a.query.Has("uploadId") {
			var oursBody, theirsBody completeBody
			if err := xml.Unmarshal(a.body, &oursBody); err != nil {
				t.Fatalf("%s: %v", label, err)
			}
			if err := xml.Unmarshal(b.body, &theirsBody); err != nil {
				t.Fatalf("%s: %v", label, err)
			}
			if !reflect.DeepEqual(oursBody, theirsBody) {
				t.Errorf("%s body differs\nours   %s\ntheirs %s", label, a.body, b.body)
			}
			continue
		}
		if a.contentLength != b.contentLength || !bytes.Equal(a.body, b.body) {
			t.Errorf("%s body differs: ours %d bytes, theirs %d", label, len(a.body), len(b.body))
		}
	}
}
