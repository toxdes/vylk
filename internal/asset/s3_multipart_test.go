package asset

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/xml"
	"fmt"
	"io"
	"maps"
	"net/http"
	"slices"
	"sort"
	"strconv"
	"strings"
	"testing"
	"time"
)

type fakeUpload struct {
	key       string
	parts     map[int][]byte
	initiated time.Time
}

// multipartState is the fake service's multipart side.
type multipartState struct {
	uploads    map[string]*fakeUpload
	nextUpload int
	// noUploadID leaves the ID out of create answers; failPart answers this part number with 400,
	// and failPartTimes the next parts with 503; completeAnswers answer the next completes
	// with 200 and these bodies, finishing nothing; quietComplete finishes one with an empty
	// body; dropComplete finishes one, then hangs up; loseUploads forgets uploads before
	// they complete.
	noUploadID      bool
	failPart        int
	failPartTimes   int
	completeAnswers []string
	quietComplete   bool
	dropComplete    bool
	loseUploads     bool
	pageSize        int
}

func (f *fakeS3) multipart(w http.ResponseWriter, r *http.Request, body []byte) bool {
	query := r.URL.Query()
	id := query.Get("uploadId")
	if f.loseUploads && r.Method == http.MethodPost && id != "" {
		delete(f.uploads, id)
	}
	upload := f.uploads[id]
	noUpload := func() {
		w.WriteHeader(http.StatusNotFound)
		_, _ = io.WriteString(w, `<Error><Code>NoSuchUpload</Code><Message>The specified upload does not exist.</Message></Error>`)
	}
	switch {
	case r.Method == http.MethodPost && query.Has("uploads"):
		f.nextUpload++
		id := fmt.Sprintf("upload-%d", f.nextUpload)
		f.uploads[id] = &fakeUpload{key: r.URL.Path, parts: map[int][]byte{}, initiated: time.Now()}
		if f.noUploadID {
			id = ""
		}
		fmt.Fprintf(w, `<InitiateMultipartUploadResult><Bucket>photos</Bucket><Key>%s</Key><UploadId>%s</UploadId></InitiateMultipartUploadResult>`, r.URL.Path[1:], id)
	case r.Method == http.MethodPut && id != "":
		if upload == nil {
			noUpload()
			return true
		}
		var number int
		_, _ = fmt.Sscan(query.Get("partNumber"), &number)
		if f.failPartTimes > 0 {
			f.failPartTimes--
			w.WriteHeader(http.StatusServiceUnavailable)
			return true
		}
		if number == f.failPart {
			w.WriteHeader(http.StatusBadRequest)
			_, _ = io.WriteString(w, `<Error><Code>InvalidPart</Code><Message>bad part</Message></Error>`)
			return true
		}
		upload.parts[number] = body
		w.Header().Set("ETag", fmt.Sprintf(`"etag-%d-%d"`, number, len(body)))
	case r.Method == http.MethodPost && id != "":
		if upload == nil {
			noUpload()
			return true
		}
		if len(f.completeAnswers) > 0 {
			_, _ = io.WriteString(w, f.completeAnswers[0])
			f.completeAnswers = f.completeAnswers[1:]
			return true
		}
		var request struct {
			Parts []completedPart `xml:"Part"`
		}
		if err := xml.Unmarshal(body, &request); err != nil {
			w.WriteHeader(http.StatusBadRequest)
			return true
		}
		var object []byte
		for i, part := range request.Parts {
			data := upload.parts[part.PartNumber]
			if part.PartNumber != i+1 || part.ETag != fmt.Sprintf(`"etag-%d-%d"`, part.PartNumber, len(data)) {
				w.WriteHeader(http.StatusBadRequest)
				_, _ = io.WriteString(w, `<Error><Code>InvalidPart</Code><Message>part mismatch</Message></Error>`)
				return true
			}
			object = append(object, data...)
		}
		f.objects[upload.key] = object
		delete(f.uploads, id)
		if f.dropComplete {
			f.dropComplete = false
			connection, _, _ := w.(http.Hijacker).Hijack()
			_ = connection.Close()
			return true
		}
		if f.quietComplete {
			return true
		}
		_, _ = io.WriteString(w, `<CompleteMultipartUploadResult><ETag>"joined"</ETag></CompleteMultipartUploadResult>`)
	case r.Method == http.MethodDelete && id != "":
		if upload == nil {
			noUpload()
			return true
		}
		delete(f.uploads, id)
		w.WriteHeader(http.StatusNoContent)
	case r.Method == http.MethodGet && id != "":
		if upload == nil {
			noUpload()
			return true
		}
		f.listParts(w, upload, query.Get("part-number-marker"))
	case r.Method == http.MethodGet && query.Has("uploads"):
		f.listUploads(w, query.Get("prefix"), query.Get("upload-id-marker"))
	default:
		return false
	}
	return true
}

func (f *fakeS3) listParts(w http.ResponseWriter, upload *fakeUpload, marker string) {
	after, _ := strconv.Atoi(marker)
	numbers := slices.DeleteFunc(slices.Sorted(maps.Keys(upload.parts)), func(number int) bool { return number <= after })
	truncated := f.pageSize > 0 && len(numbers) > f.pageSize
	if truncated {
		numbers = numbers[:f.pageSize]
		after = numbers[len(numbers)-1]
	}
	fmt.Fprintf(w, `<ListPartsResult><IsTruncated>%t</IsTruncated><NextPartNumberMarker>%d</NextPartNumberMarker>`, truncated, after)
	for _, number := range numbers {
		size := len(upload.parts[number])
		fmt.Fprintf(w, `<Part><PartNumber>%d</PartNumber><ETag>"etag-%d-%d"</ETag><Size>%d</Size></Part>`, number, number, size, size)
	}
	_, _ = io.WriteString(w, `</ListPartsResult>`)
}

func (f *fakeS3) listUploads(w http.ResponseWriter, prefix, marker string) {
	ids := make([]string, 0, len(f.uploads))
	for id, upload := range f.uploads {
		if bytes.HasPrefix([]byte(upload.key[1:]), []byte(prefix)) && id > marker {
			ids = append(ids, id)
		}
	}
	sort.Strings(ids)
	truncated := f.pageSize > 0 && len(ids) > f.pageSize
	if truncated {
		ids = ids[:f.pageSize]
	}
	fmt.Fprintf(w, `<ListMultipartUploadsResult><IsTruncated>%t</IsTruncated>`, truncated)
	if truncated {
		last := ids[len(ids)-1]
		fmt.Fprintf(w, `<NextKeyMarker>%s</NextKeyMarker><NextUploadIdMarker>%s</NextUploadIdMarker>`, f.uploads[last].key[1:], last)
	}
	for _, id := range ids {
		upload := f.uploads[id]
		fmt.Fprintf(w, `<Upload><Key>%s</Key><UploadId>%s</UploadId><Initiated>%s</Initiated></Upload>`,
			upload.key[1:], id, upload.initiated.UTC().Format("2006-01-02T15:04:05.000Z"))
	}
	_, _ = io.WriteString(w, `</ListMultipartUploadsResult>`)
}

func randomBytes(t *testing.T, size int) []byte {
	t.Helper()
	data := make([]byte, size)
	if _, err := rand.Read(data); err != nil {
		t.Fatal(err)
	}
	return data
}

func multipartStore(t *testing.T) (*S3Store, *fakeS3) {
	store, fake := newFakeS3Store(t, "photos")
	store.partSize = 5 << 20
	return store, fake
}

func TestS3StoreUploadsLargeFilesInParts(t *testing.T) {
	store, fake := multipartStore(t)
	data := randomBytes(t, 12<<20+5)
	if err := store.Put(context.Background(), "big", stagedFile(t, data)); err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(fake.objects["/vylk/big"], data) {
		t.Fatalf("stored %d bytes, want the %d uploaded", len(fake.objects["/vylk/big"]), len(data))
	}
	var calls []string
	for _, request := range fake.requests {
		calls = append(calls, request.Method+" "+request.URL.RawQuery)
	}
	want := []string{"POST uploads=", "PUT partNumber=1&uploadId=upload-1", "PUT partNumber=2&uploadId=upload-1",
		"PUT partNumber=3&uploadId=upload-1", "POST uploadId=upload-1"}
	if !slices.Equal(calls, want) {
		t.Fatalf("requests %q, want %q", calls, want)
	}
	if len(fake.uploads) != 0 {
		t.Fatalf("uploads left open: %v", fake.uploads)
	}

	// A file of exactly one part's size still goes in one request.
	fake.requests = nil
	if err := store.Put(context.Background(), "one", stagedFile(t, data[:5<<20])); err != nil {
		t.Fatal(err)
	}
	if len(fake.requests) != 1 || fake.requests[0].URL.RawQuery != "" {
		t.Fatalf("a one-part file made %d requests", len(fake.requests))
	}
}

func TestS3StoreRefusesAnUploadWithoutAnID(t *testing.T) {
	store, fake := multipartStore(t)
	fake.noUploadID = true
	if err := store.Put(context.Background(), "big", stagedFile(t, randomBytes(t, 11<<20))); err == nil {
		t.Fatal("Put went on without an upload ID")
	}
	if len(fake.requests) != 1 || len(fake.objects) != 0 {
		t.Fatalf("sent %d requests and stored %d objects after create", len(fake.requests), len(fake.objects))
	}
}

func TestS3StoreAbortsAFailedMultipartUpload(t *testing.T) {
	store, fake := multipartStore(t)
	fake.failPart = 2
	err := store.Put(context.Background(), "big", stagedFile(t, randomBytes(t, 11<<20)))
	if !s3Code(err, "InvalidPart") {
		t.Fatalf("Put = %v, want InvalidPart", err)
	}
	if len(fake.uploads) != 0 || len(fake.objects) != 0 {
		t.Fatalf("left uploads %v and objects %v", fake.uploads, fake.objects)
	}
}

// The answers come from the SDK's TestErrorResponseWith200StatusCode
// (service/s3/internal/customizations/handle_200_error_test.go).
func TestS3StoreReadsCompleteAnswersLikeTheSDK(t *testing.T) {
	const (
		errorBody = `<Error>
			<Type>Sender</Type>
			<Code>InvalidGreeting</Code>
			<Message>Hi</Message>
			<AnotherSetting>setting</AnotherSetting>
			<RequestId>foo-id</RequestId>
		</Error>`
		truncatedBody = `<Error>
			<Type>Sender</Type>
			<Code>InvalidGreeting</Code>
			<Message>Hi</Message>
			<AnotherSetting>setting</AnotherSetting>
			<RequestId>foo-id`
	)
	repeat := func(body string) []string { return slices.Repeat([]string{body}, s3Attempts) }
	for name, c := range map[string]struct {
		answers []string
		quiet   bool
		want    string
	}{
		"200ErrorBody":       {answers: repeat(errorBody), want: "InvalidGreeting"},
		"200NoResponse":      {quiet: true},
		"200InvalidResponse": {answers: repeat(truncatedBody), want: "unexpected EOF"},
		"200SuccessResponse": {},
		"busy, then done":    {answers: []string{errorBody, truncatedBody}},
	} {
		t.Run(name, func(t *testing.T) {
			store, fake := multipartStore(t)
			fake.completeAnswers, fake.quietComplete = c.answers, c.quiet
			data := randomBytes(t, 11<<20)
			err := store.Put(context.Background(), "big", stagedFile(t, data))
			if c.want != "" {
				if err == nil || !strings.Contains(err.Error(), c.want) {
					t.Fatalf("Put = %v, want %s", err, c.want)
				}
				if len(fake.uploads) != 0 {
					t.Fatalf("uploads left open: %v", fake.uploads)
				}
				return
			}
			if err != nil {
				t.Fatal(err)
			}
			if !bytes.Equal(fake.objects["/vylk/big"], data) {
				t.Fatal("object missing")
			}
			completes := 0
			for _, request := range fake.requests {
				if request.Method == http.MethodPost && request.URL.Query().Has("uploadId") {
					completes++
				}
			}
			if completes != len(c.answers)+1 {
				t.Fatalf("sent %d completes for %d busy answers", completes, len(c.answers))
			}
		})
	}
}

func TestS3StoreKeepsACompleteWhoseAnswerWasLost(t *testing.T) {
	store, fake := multipartStore(t)
	fake.dropComplete = true
	data := randomBytes(t, 11<<20)
	if err := store.Put(context.Background(), "big", stagedFile(t, data)); err != nil {
		t.Fatalf("Put after a lost answer = %v", err)
	}
	if !bytes.Equal(fake.objects["/vylk/big"], data) {
		t.Fatal("object missing")
	}

	// An upload that is gone without the object is an error.
	fake.loseUploads = true
	if err := store.Put(context.Background(), "lost", stagedFile(t, data)); !s3Code(err, "NoSuchUpload") {
		t.Fatalf("Put of a lost upload = %v, want NoSuchUpload", err)
	}
}

func TestS3StoreAbortsOnlyItsOwnStaleUploads(t *testing.T) {
	store, fake := multipartStore(t)
	fake.pageSize = 1
	old := time.Now().Add(-48 * time.Hour)
	ours, _ := NewID()
	fresh, _ := NewID()
	for id, upload := range map[string]*fakeUpload{
		"a-ours-old":   {key: "/vylk/" + ours, initiated: old},
		"b-ours-new":   {key: "/vylk/" + fresh, initiated: time.Now()},
		"c-not-an-id":  {key: "/vylk/notes.txt", initiated: old},
		"d-other-app":  {key: "/" + ours, initiated: old},
		"e-ours-older": {key: "/vylk/" + fresh, initiated: old.Add(-time.Hour)},
	} {
		upload.parts = map[int][]byte{}
		fake.uploads[id] = upload
	}
	if err := store.AbortStaleUploads(context.Background(), time.Now().Add(-24*time.Hour)); err != nil {
		t.Fatal(err)
	}
	var left []string
	for id := range fake.uploads {
		left = append(left, id)
	}
	sort.Strings(left)
	if want := []string{"b-ours-new", "c-not-an-id", "d-other-app"}; !slices.Equal(left, want) {
		t.Fatalf("uploads left %v, want %v", left, want)
	}
}

func TestS3PartsStayWithinTheCount(t *testing.T) {
	store, _ := multipartStore(t)
	store.partSize = s3PartSize
	for _, size := range []int64{1 << 30, 200 << 30, MaxS3ObjectSize} {
		part := store.partSizeFor(size)
		if count := (size + part - 1) / part; count > s3MaxParts || part%(1<<20) != 0 || part < s3PartSize {
			t.Errorf("size %d: part %d makes %d parts", size, part, count)
		}
	}
	if got := store.partSizeFor(200 << 30); got != 21<<20 {
		t.Errorf("200 GiB parts = %d, want 21 MiB", got)
	}
}
