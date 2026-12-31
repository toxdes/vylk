package server

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"vylk/internal/asset"
	"vylk/internal/store"
)

// fakeBucket is the part of S3 that a direct upload uses.
type fakeBucket struct {
	mu      sync.Mutex
	objects map[string][]byte
	uploads map[string]map[int][]byte
	started int
	// ignoreHash takes bodies that are not the signed ones.
	ignoreHash bool
}

func (f *fakeBucket) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	body, _ := io.ReadAll(r.Body)
	if signed := r.Header.Get("X-Amz-Content-Sha256"); signed != "" && signed != hexSHA256(string(body)) && !f.ignoreHash {
		w.WriteHeader(http.StatusBadRequest)
		return
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	query := r.URL.Query()
	id := query.Get("uploadId")
	parts, open := f.uploads[id]
	notFound := func(code string) {
		w.WriteHeader(http.StatusNotFound)
		fmt.Fprintf(w, "<Error><Code>%s</Code></Error>", code)
	}
	switch {
	case query.Has("uploads") && r.Method == http.MethodPost:
		f.started++
		id = fmt.Sprintf("upload-%d", f.started)
		f.uploads[id] = map[int][]byte{}
		fmt.Fprintf(w, "<InitiateMultipartUploadResult><UploadId>%s</UploadId></InitiateMultipartUploadResult>", id)
	case id != "" && !open:
		notFound("NoSuchUpload")
	case id != "" && r.Method == http.MethodPut:
		number, _ := strconv.Atoi(query.Get("partNumber"))
		parts[number] = body
	case id != "" && r.Method == http.MethodGet:
		_, _ = io.WriteString(w, "<ListPartsResult>")
		for number, data := range parts {
			fmt.Fprintf(w, "<Part><PartNumber>%d</PartNumber><ETag>e</ETag><Size>%d</Size></Part>", number, len(data))
		}
		_, _ = io.WriteString(w, "</ListPartsResult>")
	case id != "" && r.Method == http.MethodPost:
		var object []byte
		for number := 1; number <= len(parts); number++ {
			object = append(object, parts[number]...)
		}
		f.objects[r.URL.Path] = object
		delete(f.uploads, id)
	case id != "" && r.Method == http.MethodDelete:
		delete(f.uploads, id)
		w.WriteHeader(http.StatusNoContent)
	case r.Method == http.MethodPut:
		f.objects[r.URL.Path] = body
	case r.Method == http.MethodDelete:
		delete(f.objects, r.URL.Path)
		w.WriteHeader(http.StatusNoContent)
	case r.URL.Path == "/notes":
	case f.objects[r.URL.Path] == nil:
		notFound("NoSuchKey")
	default:
		http.ServeContent(w, r, "", time.Time{}, strings.NewReader(string(f.objects[r.URL.Path])))
	}
}

func newBucketClient(t *testing.T) (*assetClient, *fakeBucket) {
	t.Helper()
	return bucketClient(t, &fakeBucket{})
}

func bucketClient(t *testing.T, fake *fakeBucket) (*assetClient, *fakeBucket) {
	t.Helper()
	fake.objects, fake.uploads = map[string][]byte{}, map[string]map[int][]byte{}
	server := httptest.NewServer(fake)
	t.Cleanup(server.Close)
	c := newAssetClient(t, 100<<20)
	var err error
	c.app.assets, err = newAssetBackend(t.TempDir(), 100<<20, &asset.S3Config{Endpoint: server.URL, Bucket: "notes",
		Region: "us-east-1", PathStyle: true, Credentials: asset.Credentials{AccessKeyID: "id", SecretAccessKey: "secret"}})
	if err != nil {
		t.Fatal(err)
	}
	// The check at startup used one.
	fake.started = 0
	return c, fake
}

// Two parts: one of 16 MiB and one of 3 bytes.
const largeSize = 16<<20 + 3

func (c *assetClient) parts() assetParts {
	c.t.Helper()
	response := c.do(http.MethodPost, "/api/assets/"+testAssetID+"/parts", "", nil)
	if response.Code != http.StatusOK {
		c.t.Fatalf("parts = %d: %s", response.Code, response.Body.String())
	}
	var answer assetParts
	if err := json.Unmarshal(response.Body.Bytes(), &answer); err != nil {
		c.t.Fatal(err)
	}
	return answer
}

func (c *assetClient) signPart(start int64, sum string) *httptest.ResponseRecorder {
	c.t.Helper()
	body, _ := json.Marshal(assetPartRequest{start, sum})
	return c.do(http.MethodPost, "/api/assets/"+testAssetID+"/parts/sign", string(body), nil)
}

func (c *assetClient) sendPart(part asset.UploadPart, content string) {
	c.t.Helper()
	content = content[part.Start:part.End]
	answer := c.signPart(part.Start, hexSHA256(content))
	var signed signedPart
	if err := json.Unmarshal(answer.Body.Bytes(), &signed); err != nil || answer.Code != http.StatusOK {
		c.t.Fatalf("sign = %d: %s", answer.Code, answer.Body.String())
	}
	request, _ := http.NewRequest(http.MethodPut, signed.URL, strings.NewReader(content))
	for name, value := range signed.Headers {
		request.Header.Set(name, value)
	}
	response, err := http.DefaultClient.Do(request)
	if err != nil || response.StatusCode != http.StatusOK {
		c.t.Fatalf("part = %+v, %v", response, err)
	}
	_ = response.Body.Close()
}

func (c *assetClient) state() string {
	c.t.Helper()
	row, err := store.GetAsset(c.app.db, testAssetID)
	if err != nil {
		c.t.Fatal(err)
	}
	return row.State
}

func TestFileGoesStraightToTheBucketAndBack(t *testing.T) {
	c, fake := newBucketClient(t)
	content := strings.Repeat("vylk", largeSize/4) + "end"
	c.push(createAsset(testAssetID, largeSize))
	answer := c.parts()
	if len(answer.Parts) != 2 || answer.Stored != 0 {
		t.Fatalf("first answer = %+v", answer)
	}
	c.sendPart(answer.Parts[0], content)
	if answer = c.parts(); len(answer.Parts) != 1 || answer.Stored != 16<<20 || c.state() != store.AssetPending {
		t.Fatalf("second answer = %+v, file %s", answer, c.state())
	}
	c.sendPart(answer.Parts[0], content)
	// A second request finds the file finished and leaves it alone.
	for range 2 {
		if answer = c.parts(); len(answer.Parts) != 0 || answer.Stored != largeSize || c.state() != store.AssetReady {
			t.Fatalf("last answer = %+v, file %s", answer, c.state())
		}
	}
	if len(fake.objects) != 1 || fake.started != 1 {
		t.Fatalf("bucket holds %d objects after %d uploads", len(fake.objects), fake.started)
	}

	plain := c.do(http.MethodGet, "/assets/"+testAssetID, "", map[string]string{"Range": "bytes=4-"})
	response := c.do(http.MethodGet, "/assets/"+testAssetID+"?direct", "", map[string]string{"Range": "bytes=4-"})
	var direct directAnswer
	if err := json.Unmarshal(response.Body.Bytes(), &direct); err != nil {
		t.Fatal(err)
	}
	if response.Header().Get(directHeader) == "" || response.Header().Get("Cache-Control") != "no-store" || direct.Status != plain.Code {
		t.Fatalf("direct answer = %+v %v", direct, response.Header())
	}
	// Reading through the URL gives what the server itself would send.
	for name, value := range direct.Headers {
		if plain.Header().Get(name) != value {
			t.Errorf("%s = %q, the server sends %q", name, value, plain.Header().Get(name))
		}
	}
	for _, name := range []string{"Content-Type", "Content-Range", "Content-Length", "Content-Security-Policy", "Accept-Ranges"} {
		if direct.Headers[name] == "" {
			t.Errorf("%s is missing", name)
		}
	}
	request, _ := http.NewRequest(http.MethodGet, direct.URL, nil)
	request.Header.Set("Range", direct.Range)
	got, err := http.DefaultClient.Do(request)
	if err != nil {
		t.Fatal(err)
	}
	defer got.Body.Close()
	if data, _ := io.ReadAll(got.Body); got.StatusCode != direct.Status || string(data) != plain.Body.String() || string(data) != content[4:] {
		t.Fatalf("read %d bytes with status %d", len(data), got.StatusCode)
	}

	c.token = "expired"
	if response := c.do(http.MethodGet, "/api/assets/"+testAssetID+"?direct", "", nil); response.Code != http.StatusUnauthorized {
		t.Fatalf("signed-out download = %d", response.Code)
	}
	if response := c.do(http.MethodPost, "/api/assets/"+testAssetID+"/parts", "", nil); response.Code != http.StatusUnauthorized {
		t.Fatalf("signed-out upload = %d", response.Code)
	}
}

func TestSmallFileGoesStraightToTheBucketToo(t *testing.T) {
	c, fake := newBucketClient(t)
	c.push(createAsset(testAssetID, 3))
	c.sendPart(c.parts().Parts[0], "abc")
	if answer := c.parts(); len(answer.Parts) != 0 || c.state() != store.AssetReady || len(fake.objects) != 1 {
		t.Fatalf("answer = %+v, file %s", answer, c.state())
	}
	if response := c.do(http.MethodGet, "/api/assets/"+testAssetID+"?direct", "", nil); response.Header().Get(directHeader) == "" {
		t.Fatalf("download = %q", response.Body.String())
	}
}

func TestEmptyFileAndServerStorageUseTheServersPath(t *testing.T) {
	bucket, _ := newBucketClient(t)
	bucket.push(createAsset(testAssetID, 0))
	local := newAssetClient(t, 100<<20)
	local.push(createAsset(testAssetID, 3))
	for _, c := range []*assetClient{bucket, local} {
		response := c.do(http.MethodPost, "/api/assets/"+testAssetID+"/parts", "", nil)
		if response.Code != http.StatusConflict || !strings.Contains(response.Body.String(), "upload_through_server") {
			t.Fatalf("parts = %d: %s", response.Code, response.Body.String())
		}
	}
	bucket.upload(0, "")
	if bucket.state() != store.AssetReady {
		t.Fatalf("empty file is %s", bucket.state())
	}
}

func TestABucketThatTakesDamagedPartsGetsFilesFromTheServer(t *testing.T) {
	c, _ := bucketClient(t, &fakeBucket{ignoreHash: true})
	c.push(createAsset(testAssetID, 3))
	wantCode(t, "parts", c.do(http.MethodPost, "/api/assets/"+testAssetID+"/parts", "", nil), http.StatusConflict, "upload_through_server")
	c.upload(0, "abc")
	if response := c.do(http.MethodGet, "/api/assets/"+testAssetID+"?direct", "", nil); response.Header().Get(directHeader) == "" {
		t.Fatalf("download = %q", response.Body.String())
	}
}

func TestOnlyAPartOfAnOpenUploadIsSigned(t *testing.T) {
	c, _ := newBucketClient(t)
	c.push(createAsset(testAssetID, largeSize))
	sum := hexSHA256("x")
	wantCode(t, "before it starts", c.signPart(0, sum), http.StatusConflict, "upload_not_started")
	c.parts()
	wantCode(t, "between parts", c.signPart(1, sum), http.StatusBadRequest, "invalid_part")
	wantCode(t, "past the end", c.signPart(32<<20, sum), http.StatusBadRequest, "invalid_part")
	for _, bad := range []string{"", sum[1:], strings.ToUpper(sum), sum + "\n"} {
		wantCode(t, "hash "+bad, c.signPart(0, bad), http.StatusBadRequest, "invalid_sha256")
	}
	if response := c.signPart(16<<20, sum); response.Code != http.StatusOK {
		t.Fatalf("last part = %d: %s", response.Code, response.Body.String())
	}
	if _, err := c.app.db.Exec("UPDATE assets SET state = 'ready'"); err != nil {
		t.Fatal(err)
	}
	wantCode(t, "a finished file", c.signPart(0, sum), http.StatusConflict, "upload_not_started")
	c.token = "expired"
	if response := c.signPart(0, sum); response.Code != http.StatusUnauthorized {
		t.Fatalf("signed out = %d", response.Code)
	}
}

func TestBrowserChecksTheBucketWithAStoredFile(t *testing.T) {
	ask := func(c *assetClient) string {
		t.Helper()
		response := c.do(http.MethodGet, "/api/assets/bucket", "", nil)
		var check bucketCheck
		if err := json.Unmarshal(response.Body.Bytes(), &check); err != nil || response.Code != http.StatusOK {
			t.Fatalf("check = %d: %s", response.Code, response.Body.String())
		}
		return check.URL
	}
	c, _ := newBucketClient(t)
	c.push(createAsset(testAssetID, 3))
	if url := ask(c); url != "" {
		t.Fatalf("URL of an unfinished file: %s", url)
	}
	c.sendPart(c.parts().Parts[0], "abc")
	c.parts()
	response, err := http.Get(ask(c))
	if err != nil {
		t.Fatal(err)
	}
	defer response.Body.Close()
	if body, _ := io.ReadAll(response.Body); string(body) != "abc" {
		t.Fatalf("read %q", body)
	}
	local := newAssetClient(t, 0)
	local.push(createAsset(testAssetID, 1))
	local.upload(0, "x")
	if url := ask(local); url != "" {
		t.Fatalf("URL without a bucket: %s", url)
	}
	c.token = "expired"
	if response := c.do(http.MethodGet, "/api/assets/bucket", "", nil); response.Code != http.StatusUnauthorized {
		t.Fatalf("signed-out check = %d", response.Code)
	}
}

func TestRoomIsAboutTheServersOwnDisk(t *testing.T) {
	c, _ := newBucketClient(t)
	for size, want := range map[string]int{
		"5":                   http.StatusNoContent,
		"1000000000000000000": http.StatusInsufficientStorage,
		"-1":                  http.StatusBadRequest,
	} {
		if response := c.do(http.MethodGet, "/api/assets/room?size="+size, "", nil); response.Code != want {
			t.Errorf("room for %s = %d: %s", size, response.Code, response.Body.String())
		}
	}
}

func TestUploadFallsBackToTheServerAndLeavesNoPartsBehind(t *testing.T) {
	c, fake := newBucketClient(t)
	content := strings.Repeat("x", largeSize)
	c.push(createAsset(testAssetID, largeSize))
	c.parts()
	c.upload(0, content[:10])
	if response := c.do(http.MethodPost, "/api/assets/"+testAssetID+"/parts", "", nil); response.Code != http.StatusConflict {
		t.Fatalf("parts while the server holds bytes = %d", response.Code)
	}
	if response := c.upload(10, content[10:]); response.Code != http.StatusNoContent {
		t.Fatalf("upload = %d: %s", response.Code, response.Body.String())
	}
	if c.state() != store.AssetReady || len(fake.objects) != 1 || len(fake.uploads) != 0 {
		t.Fatalf("file %s, %d objects, %d open uploads", c.state(), len(fake.objects), len(fake.uploads))
	}
}

func TestDirectUploadStartsAgainWhenTheBucketDroppedIt(t *testing.T) {
	c, fake := newBucketClient(t)
	c.push(createAsset(testAssetID, largeSize))
	c.parts()
	fake.uploads = map[string]map[int][]byte{}
	if answer := c.parts(); len(answer.Parts) != 2 || fake.started != 2 {
		t.Fatalf("answer = %+v after %d uploads", answer, fake.started)
	}
}

func TestDeletingAnUnfinishedDirectUploadDropsItsParts(t *testing.T) {
	c, fake := newBucketClient(t)
	c.push(createAsset(testAssetID, largeSize))
	c.sendPart(c.parts().Parts[1], strings.Repeat("x", largeSize))
	if response := c.do(http.MethodDelete, "/api/assets/"+testAssetID, "", nil); response.Code != http.StatusNoContent {
		t.Fatalf("delete = %d: %s", response.Code, response.Body.String())
	}
	if len(fake.uploads) != 0 || len(fake.objects) != 0 {
		t.Fatalf("left uploads %v and %d objects", fake.uploads, len(fake.objects))
	}
}

func TestPagesMayReachOnlyTheConfiguredBucket(t *testing.T) {
	c, _ := newBucketClient(t)
	origin := c.app.assets.bucket.Origin()
	for _, test := range []struct {
		origins []string
		want    bool
	}{{nil, false}, {c.app.assets.origins(), true}} {
		response := httptest.NewRecorder()
		securityHeaders(test.origins, http.NotFoundHandler()).ServeHTTP(response, httptest.NewRequest(http.MethodGet, "/", nil))
		connect := response.Header().Get("Content-Security-Policy")
		connect = connect[strings.Index(connect, "connect-src"):]
		if got := strings.Contains(connect[:strings.Index(connect, ";")], " "+origin); got != test.want {
			t.Errorf("origins %v: %s", test.origins, connect)
		}
	}
}
