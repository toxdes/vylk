package server

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"

	"vylk/internal/asset"
	"vylk/internal/auth"
	notepkg "vylk/internal/note"
	"vylk/internal/store"
	"vylk/internal/web"
)

const testAssetID = "ab3dkq7mzx2vlp5r6yfh4wncte"

type assetClient struct {
	t         *testing.T
	app       *app
	handler   http.Handler
	token     string
	sequence  int64
	encrypted bool
}

func newAssetClient(t *testing.T, maxSize int64) *assetClient {
	t.Helper()
	db := testDatabase(t)
	sessions := auth.NewSessionStore(db)
	token, err := sessions.CreateDevice("", "Test browser")
	if err != nil {
		t.Fatal(err)
	}
	shell, err := web.New(web.DefaultName)
	if err != nil {
		t.Fatal(err)
	}
	notesDir := t.TempDir()
	backend, err := newAssetBackend(filepath.Join(notesDir, defaultAssetDir), maxSize, nil)
	if err != nil {
		t.Fatal(err)
	}
	a := &app{db: db, sessions: sessions, password: "secret", rl: testLimiter(t, db), notesDir: notesDir, noteCache: notepkg.NewCache(), assets: backend}
	return &assetClient{t: t, app: a, handler: newHandler(a, shell, 0), token: token}
}

func (c *assetClient) do(method, path string, body string, headers map[string]string) *httptest.ResponseRecorder {
	c.t.Helper()
	request := httptest.NewRequest(method, path, strings.NewReader(body))
	request.AddCookie(&http.Cookie{Name: "session", Value: c.token})
	if c.encrypted {
		request.Header.Set("X-Vylk-Vault-Protocol", "1")
	}
	if headers["Upload-Offset"] != "" {
		request.Header.Set("Upload-SHA256", hexSHA256(body))
	}
	for name, value := range headers {
		request.Header.Set(name, value)
	}
	response := httptest.NewRecorder()
	c.handler.ServeHTTP(response, request)
	return response
}

// device is the ID of the signed-in device.
func (c *assetClient) device() string {
	c.t.Helper()
	id, err := c.app.sessions.DeviceID(c.token)
	if err != nil {
		c.t.Fatal(err)
	}
	return id
}

// push sends operations in order and returns each acknowledgement's status.
func (c *assetClient) push(operations ...map[string]any) []string {
	c.t.Helper()
	for _, operation := range operations {
		c.sequence++
		operation["client_sequence"] = c.sequence
		operation["op_id"] = fmt.Sprintf("op-%d", c.sequence)
	}
	body, _ := json.Marshal(map[string]any{"device_id": "device_test", "operations": operations})
	response := c.do(http.MethodPost, "/api/sync/push", string(body), nil)
	if response.Code != http.StatusOK {
		c.t.Fatalf("push = %d: %s", response.Code, response.Body.String())
	}
	var result struct {
		Acknowledged []struct{ Status string } `json:"acknowledged"`
	}
	if err := json.Unmarshal(response.Body.Bytes(), &result); err != nil {
		c.t.Fatal(err)
	}
	statuses := []string{}
	for _, ack := range result.Acknowledged {
		statuses = append(statuses, ack.Status)
	}
	return statuses
}

func createAsset(id string, size int) map[string]any {
	return map[string]any{"type": "asset.create", "note_id": "__assets__",
		"asset": map[string]any{"id": id, "size": size, "meta": map[string]any{"name": "photo.png", "mime": "image/png"}}}
}

func saveNote(id string, revision int64, assetIDs ...string) map[string]any {
	content := "body"
	for _, asset := range assetIDs {
		content += fmt.Sprintf("\n[file](/assets/%s)", asset)
	}
	return map[string]any{"type": "note.save", "note_id": id, "base_revision": revision,
		"title": "Note", "content": content}
}

func hexSHA256(body string) string {
	sum := sha256.Sum256([]byte(body))
	return hex.EncodeToString(sum[:])
}

func (c *assetClient) upload(offset int, body string) *httptest.ResponseRecorder {
	c.t.Helper()
	return c.do(http.MethodPatch, "/api/assets/"+testAssetID+"/upload", body,
		map[string]string{"Upload-Offset": strconv.Itoa(offset), "Content-Type": "application/offset+octet-stream"})
}

func (c *assetClient) offset() string {
	c.t.Helper()
	response := c.do(http.MethodHead, "/api/assets/"+testAssetID+"/upload", "", nil)
	if response.Code != http.StatusOK {
		c.t.Fatalf("offset = %d: %s", response.Code, response.Body.String())
	}
	return response.Header().Get("Upload-Offset")
}

func (c *assetClient) list(since int64) store.AssetPage {
	c.t.Helper()
	response := c.do(http.MethodGet, "/api/assets?since="+strconv.FormatInt(since, 10), "", nil)
	if response.Code != http.StatusOK {
		c.t.Fatalf("list = %d: %s", response.Code, response.Body.String())
	}
	var page store.AssetPage
	if err := json.Unmarshal(response.Body.Bytes(), &page); err != nil {
		c.t.Fatal(err)
	}
	return page
}

func (c *assetClient) blobPath() string {
	c.t.Helper()
	row, err := store.GetAsset(c.app.db, testAssetID)
	if err != nil {
		c.t.Fatal(err)
	}
	return filepath.Join(c.app.assets.dir, row.BlobKey[:2], row.BlobKey)
}

func TestAssetUploadResumesAndServesOnlyOnceComplete(t *testing.T) {
	c := newAssetClient(t, 1<<20)
	if statuses := c.push(createAsset(testAssetID, 10), saveNote("note-a", 0, testAssetID)); strings.Join(statuses, ",") != "applied,applied" {
		t.Fatalf("statuses = %v", statuses)
	}
	if got := c.offset(); got != "0" {
		t.Fatalf("fresh offset = %s", got)
	}
	if response := c.do(http.MethodGet, "/assets/"+testAssetID, "", nil); response.Code != http.StatusNotFound {
		t.Fatalf("pending file served with %d", response.Code)
	}
	if response := c.upload(0, "01234"); response.Code != http.StatusNoContent || response.Header().Get("Upload-Offset") != "5" {
		t.Fatalf("first chunk = %d offset %s", response.Code, response.Header().Get("Upload-Offset"))
	}
	if got := c.offset(); got != "5" {
		t.Fatalf("resumed offset = %s", got)
	}
	// A client that lost its acknowledgement may resend from an earlier offset.
	if response := c.upload(3, "3456789"); response.Code != http.StatusNoContent || response.Header().Get("Upload-Offset") != "10" {
		t.Fatalf("final chunk = %d: %s", response.Code, response.Body.String())
	}

	page := c.list(0)
	if len(page.Assets) != 1 || page.Assets[0].State != store.AssetReady || page.Assets[0].UploaderName != "Test browser" ||
		strings.Join(page.Assets[0].Notes, ",") != "note-a" {
		t.Fatalf("listed = %+v", page.Assets)
	}
	download := c.do(http.MethodGet, "/api/assets/"+testAssetID, "", nil)
	if download.Code != http.StatusOK || download.Body.String() != "0123456789" ||
		download.Header().Get("Content-Type") != "application/octet-stream" ||
		!strings.HasPrefix(download.Header().Get("Content-Disposition"), "attachment;") {
		t.Fatalf("download = %d %q %v", download.Code, download.Body.String(), download.Header())
	}
	inline := c.do(http.MethodGet, "/assets/"+testAssetID, "", nil)
	if inline.Code != http.StatusOK || inline.Body.String() != "0123456789" || inline.Header().Get("Content-Type") != "image/png" ||
		!strings.HasPrefix(inline.Header().Get("Content-Security-Policy"), "sandbox;") {
		t.Fatalf("inline = %d %v", inline.Code, inline.Header())
	}
}

func TestAssetPageServesTheAppShellWithoutASession(t *testing.T) {
	c := newAssetClient(t, 1<<20)
	c.push(createAsset(testAssetID, 1))
	c.upload(0, "x")
	c.token = "expired"
	response := c.do(http.MethodGet, "/assets/"+testAssetID, "", nil)
	if response.Code != http.StatusOK || response.Body.String() == "x" || !strings.Contains(response.Header().Get("Content-Type"), "text/html") {
		t.Fatalf("signed-out request = %d %q", response.Code, response.Header().Get("Content-Type"))
	}
}

func TestAssetCreateRejectsFilesOverTheLimit(t *testing.T) {
	c := newAssetClient(t, 10)
	body, _ := json.Marshal(map[string]any{"device_id": "device_test", "operations": []map[string]any{
		{"client_sequence": 1, "op_id": "op-1", "type": "asset.create", "note_id": "__assets__",
			"asset": map[string]any{"id": testAssetID, "size": 11, "meta": map[string]any{"name": "big.bin"}}}}})
	response := c.do(http.MethodPost, "/api/sync/push", string(body), nil)
	if response.Code != http.StatusBadRequest || !strings.Contains(response.Body.String(), `"permanent":true`) || !strings.Contains(response.Body.String(), `"code":"asset_too_large"`) {
		t.Fatalf("oversized create = %d: %s", response.Code, response.Body.String())
	}
	if statuses := c.push(createAsset(testAssetID, 10)); statuses[0] != "applied" {
		t.Fatalf("create at the limit = %v", statuses)
	}
}

func TestAssetCreateConflictsWhenAnotherOperationOwnsTheID(t *testing.T) {
	c := newAssetClient(t, 1<<20)
	c.push(createAsset(testAssetID, 4))
	if statuses := c.push(createAsset(testAssetID, 4)); statuses[0] != "conflict" {
		t.Fatalf("reused ID = %v", statuses)
	}
}

func TestAssetUploadRefusesBadOffsetsAndExtraBytes(t *testing.T) {
	c := newAssetClient(t, 1<<20)
	c.push(createAsset(testAssetID, 4))
	ahead := c.upload(2, "ab")
	if ahead.Code != http.StatusConflict || ahead.Header().Get("Upload-Offset") != "0" {
		t.Fatalf("offset past staged bytes = %d offset %s", ahead.Code, ahead.Header().Get("Upload-Offset"))
	}
	c.upload(0, "ab")
	if response := c.upload(2, "cdef"); response.Code != http.StatusRequestEntityTooLarge {
		t.Fatalf("extra bytes = %d", response.Code)
	}
	path := "/api/assets/" + testAssetID + "/upload"
	for sum, code := range map[string]string{hexSHA256("cD"): "upload_damaged", "": "invalid_sha256", strings.Repeat("G", 64): "invalid_sha256"} {
		response := c.do(http.MethodPatch, path, "cd", map[string]string{"Upload-Offset": "2", "Upload-SHA256": sum})
		wantCode(t, "a piece sent as "+sum, response, http.StatusBadRequest, code)
	}
	if got := c.offset(); got != "2" {
		t.Fatalf("offset after refused bytes = %s", got)
	}
}

func TestAnUnfinishedUploadCanBeCancelledWhileANoteLinksToIt(t *testing.T) {
	c := newAssetClient(t, 1<<20)
	c.push(createAsset(testAssetID, 3), saveNote("note-a", 0, testAssetID))
	c.upload(0, "ab")
	since := c.list(0).Sequence
	if response := c.do(http.MethodDelete, "/api/assets/"+testAssetID, "", nil); response.Code != http.StatusNoContent {
		t.Fatalf("cancel = %d: %s", response.Code, response.Body.String())
	}
	if page := c.list(since); strings.Join(page.Deleted, ",") != testAssetID {
		t.Fatalf("after the cancel = %+v", page)
	}
	if staged, err := c.app.assets.staging.Offset(testAssetID); err != nil || staged != 0 {
		t.Fatalf("%d bytes left behind, %v", staged, err)
	}
	// The note keeps its link, and saves as before.
	c.push(saveNote("note-a", 1, testAssetID))
}

func TestDeleteAssetIsRefusedWhileANoteLinksToIt(t *testing.T) {
	c := newAssetClient(t, 1<<20)
	c.push(createAsset(testAssetID, 1), saveNote("note-a", 0, testAssetID))
	c.upload(0, "x")
	blob := c.blobPath()
	since := c.list(0).Sequence

	refused := c.do(http.MethodDelete, "/api/assets/"+testAssetID, "", nil)
	if refused.Code != http.StatusConflict || !strings.Contains(refused.Body.String(), `"notes":["note-a"]`) {
		t.Fatalf("delete in use = %d: %s", refused.Code, refused.Body.String())
	}
	if _, err := store.BeginAssetDelete(c.app.db, testAssetID, since); !errors.Is(err, store.ErrAssetReferenced) {
		t.Fatalf("delete in use at once = %v", err)
	}
	c.push(saveNote("note-a", 1))
	if response := c.do(http.MethodDelete, "/api/assets/"+testAssetID, "", nil); response.Code != http.StatusNoContent {
		t.Fatalf("delete unused = %d: %s", response.Code, response.Body.String())
	}
	// Deleted files stay for the grace period, and a repeated delete does not extend it.
	scheduled := c.list(since).Assets
	if len(scheduled) != 1 || scheduled[0].DeleteAfter == "" {
		t.Fatalf("scheduled delete = %+v", scheduled)
	}
	if err := c.app.sweepAssets(context.Background(), time.Now().Add(assetDeleteGrace-time.Hour)); err != nil {
		t.Fatal(err)
	}
	if served := c.do(http.MethodGet, "/assets/"+testAssetID, "", nil); served.Body.String() != "x" {
		t.Fatalf("file gone inside the grace period: %d", served.Code)
	}
	if _, err := c.app.db.Exec("UPDATE assets SET delete_after = '2020-01-01T00:00:00Z'"); err != nil {
		t.Fatal(err)
	}
	if response := c.do(http.MethodDelete, "/api/assets/"+testAssetID, "", nil); response.Code != http.StatusNoContent {
		t.Fatalf("second delete = %d", response.Code)
	}
	if err := c.app.sweepAssets(context.Background(), time.Now()); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(blob); !os.IsNotExist(err) {
		t.Fatalf("blob still on disk: %v", err)
	}
	if page := c.list(since); len(page.Assets) != 0 || strings.Join(page.Deleted, ",") != testAssetID {
		t.Fatalf("changes after delete = %+v", page)
	}
}

func TestNoteDeletedWithItsFilesFreesThemAfterTheGracePeriod(t *testing.T) {
	c := newAssetClient(t, 1<<20)
	other := "cd3dkq7mzx2vlp5r6yfh4wncte"
	c.push(createAsset(testAssetID, 1), createAsset(other, 1),
		saveNote("note-a", 0, testAssetID, other), saveNote("note-b", 0, other))
	c.upload(0, "x")
	blob := c.blobPath()
	c.push(map[string]any{"type": "note.delete", "note_id": "note-a", "base_revision": 1, "delete_assets": true})

	now := time.Now()
	if err := c.app.sweepAssets(context.Background(), now); err != nil {
		t.Fatal(err)
	}
	if _, err := store.GetAsset(c.app.db, testAssetID); err != nil {
		t.Fatalf("file deleted inside the grace period: %v", err)
	}
	if err := c.app.sweepAssets(context.Background(), now.Add(assetDeleteGrace+time.Hour)); err != nil {
		t.Fatal(err)
	}
	if _, err := store.GetAsset(c.app.db, testAssetID); err == nil {
		t.Fatal("file kept after the grace period")
	}
	if _, err := os.Stat(blob); !os.IsNotExist(err) {
		t.Fatalf("blob still on disk: %v", err)
	}
	if _, err := store.GetAsset(c.app.db, other); err != nil {
		t.Fatalf("file another note uses was deleted: %v", err)
	}
}

func TestLinkingAFileAgainCancelsItsScheduledDelete(t *testing.T) {
	c := newAssetClient(t, 1<<20)
	c.push(createAsset(testAssetID, 1), saveNote("note-a", 0, testAssetID))
	c.push(map[string]any{"type": "note.delete", "note_id": "note-a", "base_revision": 1, "delete_assets": true})
	c.push(saveNote("note-b", 0, testAssetID))
	c.push(saveNote("note-b", 1))
	if err := c.app.sweepAssets(context.Background(), time.Now().Add(assetDeleteGrace+time.Hour)); err != nil {
		t.Fatal(err)
	}
	if _, err := store.GetAsset(c.app.db, testAssetID); err != nil {
		t.Fatalf("relinked file was deleted: %v", err)
	}
}

func assetSequence(t *testing.T, c *assetClient, id string) int64 {
	t.Helper()
	row, err := store.GetAsset(c.app.db, id)
	if err != nil {
		t.Fatal(err)
	}
	return row.Sequence
}

func TestADeletedFileComesBackWhenRestoredOrLinked(t *testing.T) {
	restore := func(c *assetClient) {
		if response := c.do(http.MethodPost, "/api/assets/"+testAssetID+"/restore", "", nil); response.Code != http.StatusNoContent {
			c.t.Fatalf("restore = %d: %s", response.Code, response.Body.String())
		}
	}
	link := func(c *assetClient) { c.push(saveNote("note-a", 0, testAssetID)) }
	for name, claim := range map[string]func(*assetClient){"restored": restore, "linked": link} {
		t.Run(name, func(t *testing.T) {
			c := newAssetClient(t, 1<<20)
			c.push(createAsset(testAssetID, 1))
			c.upload(0, "x")
			if _, err := c.app.db.Exec("UPDATE assets SET unreferenced_since = '2020-01-01T00:00:00Z'"); err != nil {
				t.Fatal(err)
			}
			c.do(http.MethodDelete, "/api/assets/"+testAssetID, "", nil)
			claim(c)
			row, err := store.GetAsset(c.app.db, testAssetID)
			if err != nil || row.DeleteAfter != "" || strings.HasPrefix(row.UnreferencedSince, "2020") {
				t.Fatalf("claimed file = %+v, %v", row, err)
			}
			if err := c.app.sweepAssets(context.Background(), time.Now().Add(assetDeleteGrace+time.Hour)); err != nil {
				t.Fatal(err)
			}
			if served := c.do(http.MethodGet, "/assets/"+testAssetID, "", nil); served.Body.String() != "x" {
				t.Fatalf("claimed file was deleted: %d", served.Code)
			}
		})
	}
}

func TestAFileBeingDeletedCannotBeRestored(t *testing.T) {
	c := newAssetClient(t, 1<<20)
	c.push(createAsset(testAssetID, 1))
	restore := func() int {
		return c.do(http.MethodPost, "/api/assets/"+testAssetID+"/restore", "", nil).Code
	}
	if _, err := store.BeginAssetDelete(c.app.db, testAssetID, assetSequence(t, c, testAssetID)); err != nil {
		t.Fatal(err)
	}
	if got := restore(); got != http.StatusNotFound {
		t.Fatalf("restore while deleting = %d", got)
	}
	if err := store.DropAsset(c.app.db, testAssetID); err != nil {
		t.Fatal(err)
	}
	if got := restore(); got != http.StatusNotFound {
		t.Fatalf("restore once gone = %d", got)
	}
}

func TestSweepKeepsAFileRestoredAfterItWasListed(t *testing.T) {
	c := newAssetClient(t, 1<<20)
	c.push(createAsset(testAssetID, 1))
	c.upload(0, "x")
	c.do(http.MethodDelete, "/api/assets/"+testAssetID, "", nil)
	listed, err := store.GetAsset(c.app.db, testAssetID)
	if err != nil {
		t.Fatal(err)
	}
	c.do(http.MethodPost, "/api/assets/"+testAssetID+"/restore", "", nil)
	if err := c.app.sweepAssetDelete(context.Background(), listed); err != nil {
		t.Fatal(err)
	}
	if served := c.do(http.MethodGet, "/assets/"+testAssetID, "", nil); served.Body.String() != "x" {
		t.Fatalf("restored file was deleted: %d", served.Code)
	}
}

func TestDeletingAnUnfinishedUploadIsImmediate(t *testing.T) {
	c := newAssetClient(t, 1<<20)
	c.push(createAsset(testAssetID, 4))
	c.upload(0, "ab")
	if response := c.do(http.MethodDelete, "/api/assets/"+testAssetID, "", nil); response.Code != http.StatusNoContent {
		t.Fatalf("delete = %d: %s", response.Code, response.Body.String())
	}
	if _, err := store.GetAsset(c.app.db, testAssetID); err == nil {
		t.Fatal("unfinished upload kept")
	}
}

func TestSweepFinishesADeleteInterruptedByARestart(t *testing.T) {
	c := newAssetClient(t, 1<<20)
	c.push(createAsset(testAssetID, 1))
	c.upload(0, "x")
	blob := c.blobPath()
	if _, err := c.app.db.Exec("UPDATE assets SET state = 'deleting' WHERE id = ?", testAssetID); err != nil {
		t.Fatal(err)
	}
	if err := c.app.sweepAssets(context.Background(), time.Now()); err != nil {
		t.Fatal(err)
	}
	if _, err := store.GetAsset(c.app.db, testAssetID); err == nil {
		t.Fatal("interrupted delete left the row")
	}
	if _, err := os.Stat(blob); !os.IsNotExist(err) {
		t.Fatalf("interrupted delete left the blob: %v", err)
	}
}

func TestSweepKeepsPartialUploadsThatAreStillPending(t *testing.T) {
	c := newAssetClient(t, 1<<20)
	c.push(createAsset(testAssetID, 4))
	c.upload(0, "ab")
	orphan, err := asset.NewID()
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(c.app.assets.staging.Path(orphan), []byte("zz"), 0o600); err != nil {
		t.Fatal(err)
	}
	passing, err := c.app.assets.staging.CreatePassing()
	if err != nil {
		t.Fatal(err)
	}
	_ = passing.Close()
	if err := c.app.sweepAssets(context.Background(), time.Now()); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(passing.Name()); err != nil {
		t.Fatalf("a thumbnail on its way to the store was swept: %v", err)
	}
	if err := c.app.sweepAssets(context.Background(), time.Now().Add(assetStagingTTL+time.Hour)); err != nil {
		t.Fatal(err)
	}
	if got := c.offset(); got != "2" {
		t.Fatalf("pending upload lost its bytes: offset %s", got)
	}
	if _, err := os.Stat(c.app.assets.staging.Path(orphan)); !os.IsNotExist(err) {
		t.Fatalf("orphaned partial upload kept: %v", err)
	}
	if _, err := os.Stat(passing.Name()); !os.IsNotExist(err) {
		t.Fatalf("a thumbnail left by a crash was kept: %v", err)
	}
}

type bucketStore struct {
	asset.Store
	abortedBefore []time.Time
	failPuts      int
	failDeletes   bool
	onPut         func()
}

func (b *bucketStore) Delete(ctx context.Context, key string) error {
	if b.failDeletes {
		return errors.New("bucket unavailable")
	}
	return b.Store.Delete(ctx, key)
}

func (b *bucketStore) Put(ctx context.Context, key, stagedPath string) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	if b.failPuts > 0 {
		b.failPuts--
		return errors.New("bucket unavailable")
	}
	if b.onPut != nil {
		b.onPut()
	}
	return b.Store.Put(ctx, key, stagedPath)
}

func (b *bucketStore) AbortStaleUploads(_ context.Context, before time.Time) error {
	b.abortedBefore = append(b.abortedBefore, before)
	return nil
}

func TestUploadCommitsAfterTheClientLeaves(t *testing.T) {
	c := newAssetClient(t, 1<<20)
	c.app.assets.store = &bucketStore{Store: c.app.assets.store}
	c.push(createAsset(testAssetID, 2))
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	request := httptest.NewRequestWithContext(ctx, http.MethodPatch, "/api/assets/"+testAssetID+"/upload", strings.NewReader("ab"))
	request.AddCookie(&http.Cookie{Name: "session", Value: c.token})
	request.Header.Set("Upload-Offset", "0")
	request.Header.Set("Upload-SHA256", hexSHA256("ab"))
	request.Header.Set("Content-Type", "application/offset+octet-stream")
	c.handler.ServeHTTP(httptest.NewRecorder(), request)
	if row, err := store.GetAsset(c.app.db, testAssetID); err != nil || row.State != store.AssetReady {
		t.Fatalf("asset after the client left = %+v, %v; want ready", row, err)
	}
}

func TestSweepRetriesACommitThatFailed(t *testing.T) {
	c := newAssetClient(t, 1<<20)
	c.app.assets.store = &bucketStore{Store: c.app.assets.store, failPuts: 1}
	c.push(createAsset(testAssetID, 2))
	if response := c.upload(0, "ab"); response.Code != http.StatusInternalServerError {
		t.Fatalf("upload with the bucket down = %d", response.Code)
	}
	// The client reads this as done and drops its copy.
	if got := c.offset(); got != "2" {
		t.Fatalf("offset after a failed commit = %s, want 2", got)
	}
	if err := c.app.sweepAssets(context.Background(), time.Now()); err != nil {
		t.Fatal(err)
	}
	if row, err := store.GetAsset(c.app.db, testAssetID); err != nil || row.State != store.AssetReady {
		t.Fatalf("asset after the sweep = %+v, %v; want ready", row, err)
	}
	if _, err := os.Stat(c.blobPath()); err != nil {
		t.Fatalf("blob missing after the sweep: %v", err)
	}
}

func TestAFullyReceivedFileIsNeverAbandoned(t *testing.T) {
	c := newAssetClient(t, 1<<20)
	bucket := &bucketStore{Store: c.app.assets.store, failPuts: 100}
	c.app.assets.store = bucket
	c.push(createAsset(testAssetID, 2))
	c.upload(0, "ab")
	later := time.Now().Add(assetAbandonAfter + time.Hour)
	if err := c.app.sweepAssets(t.Context(), later); err != nil {
		t.Fatal(err)
	}
	if got := assetState(t, c, testAssetID); got != store.AssetPending {
		t.Fatalf("state after a week without the bucket = %s, want pending", got)
	}
	bucket.failPuts = 0
	if err := c.app.sweepAssets(t.Context(), later.Add(time.Hour)); err != nil {
		t.Fatal(err)
	}
	if got := assetState(t, c, testAssetID); got != store.AssetReady {
		t.Fatalf("state once the bucket is back = %s, want ready", got)
	}
}

func TestSweepRecordsAFileStoredBeforeAStop(t *testing.T) {
	for stored, want := range map[string]string{"ab": store.AssetReady, "a": store.AssetPending} {
		c := newAssetClient(t, 1<<20)
		c.push(createAsset(testAssetID, 2))
		if err := os.MkdirAll(filepath.Dir(c.blobPath()), 0o700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(c.blobPath(), []byte(stored), 0o600); err != nil {
			t.Fatal(err)
		}
		if err := c.app.sweepAssets(t.Context(), time.Now()); err != nil {
			t.Fatal(err)
		}
		if got := assetState(t, c, testAssetID); got != want {
			t.Fatalf("state with %d of 2 bytes stored = %s, want %s", len(stored), got, want)
		}
	}
}

func TestAnEmptyFileIsReadyOnlyAfterItsUpload(t *testing.T) {
	for _, sent := range []bool{true, false} {
		c := newAssetClient(t, 1<<20)
		c.push(createAsset(testAssetID, 0))
		want := store.AssetAbandoned
		if sent {
			want = store.AssetReady
			if response := c.upload(0, ""); response.Code != http.StatusNoContent {
				t.Fatalf("empty upload = %d: %s", response.Code, response.Body.String())
			}
		}
		if err := c.app.sweepAssets(t.Context(), time.Now().Add(assetAbandonAfter+time.Hour)); err != nil {
			t.Fatal(err)
		}
		if got := assetState(t, c, testAssetID); got != want {
			t.Fatalf("state after a week, sent %v = %s, want %s", sent, got, want)
		}
	}
}

func TestTheServerReadsWhichFilesAReadableNoteLinks(t *testing.T) {
	c := newAssetClient(t, 1<<20)
	c.push(createAsset(testAssetID, 1))
	revision := int64(0)
	sync := func(content string, ids any) {
		t.Helper()
		save := saveNote("note-a", revision)
		save["content"] = content
		if ids != nil {
			save["asset_ids"] = ids
		}
		if got := c.push(save); got[0] != "applied" {
			t.Fatalf("save = %v", got)
		}
	}
	direct := func(content string, _ any) {
		t.Helper()
		body, _ := json.Marshal(map[string]any{"id": "note-a", "title": "Note", "content": content, "base_revision": revision})
		if response := c.do(http.MethodPost, "/api/notes", string(body), nil); response.Code != http.StatusOK {
			t.Fatalf("direct save = %d: %s", response.Code, response.Body.String())
		}
	}
	for _, step := range []struct {
		save    func(string, any)
		content string
		ids     any
		linked  bool
	}{
		{sync, "![a](/assets/" + testAssetID + ")", nil, true},
		{sync, "none", []string{testAssetID}, false},
		{sync, "[a](assets/" + testAssetID + ")", []string{}, true},
		{sync, "/assets/" + testAssetID + "x", nil, false},
		{direct, "`/assets/" + testAssetID + "`", nil, true},
		{direct, "none", nil, false},
		{direct, `![a](\/assets\/` + testAssetID + ")", nil, true},
	} {
		step.save(step.content, step.ids)
		revision++
		if notes := c.list(0).Assets[0].Notes; (len(notes) == 1) != step.linked {
			t.Fatalf("notes of the file after %q = %v", step.content, notes)
		}
	}
}

func TestSweepAbortsBucketUploadsUnfinishedForAWeek(t *testing.T) {
	c := newAssetClient(t, 1<<20)
	bucket := &bucketStore{Store: c.app.assets.store}
	c.app.assets.store = bucket
	now := time.Now()
	if err := c.app.sweepAssets(context.Background(), now); err != nil {
		t.Fatal(err)
	}
	if want := []time.Time{now.Add(-7 * 24 * time.Hour)}; !slices.EqualFunc(bucket.abortedBefore, want, time.Time.Equal) {
		t.Fatalf("aborted uploads started before %v, want %v", bucket.abortedBefore, want)
	}
}

func TestLegacyNoteCheckIgnoresTheAssetDirectory(t *testing.T) {
	c := newAssetClient(t, 1<<20)
	if err := c.app.checkLegacyNoteFiles(); err != nil {
		t.Fatalf("asset directory blocked the encryption check: %v", err)
	}
}

func TestLoadRuntimeConfigReadsAssetSettings(t *testing.T) {
	load := func(values map[string]string) (runtimeConfig, error) {
		values["VYLK_PASSWORD"] = "secret"
		getenv := func(key string) string { return values[key] }
		return loadRuntimeConfig(nil, getenv, func(name string) (string, error) { return getenv(name), nil })
	}
	config, err := load(map[string]string{})
	if err != nil || config.AssetMaxSize != 0 || config.AssetDir != "" {
		t.Fatalf("defaults = %+v, %v", config, err)
	}
	config, err = load(map[string]string{"VYLK_ASSET_MAX_SIZE": "2G", "VYLK_ASSET_DIR": "/srv/files"})
	if err != nil || config.AssetMaxSize != 2<<30 || config.AssetDir != "/srv/files" {
		t.Fatalf("configured = %+v, %v", config, err)
	}
	if config, err = load(map[string]string{"VYLK_ASSET_MAX_SIZE": "5T"}); err != nil || config.AssetMaxSize != 5<<40 {
		t.Fatalf("the largest size = %+v, %v", config, err)
	}
	for _, bad := range []map[string]string{{"VYLK_ASSET_MAX_SIZE": "lots"}, {"VYLK_ASSET_MAX_SIZE": "6T"}, {"VYLK_ASSET_MAX_SIZE": "5121G"}, {"VYLK_ASSET_STORE": "ftp"}} {
		if _, err := load(bad); err == nil {
			t.Fatalf("accepted %v", bad)
		}
	}
}

func TestFileListSaysWhereFilesAreKept(t *testing.T) {
	c := newAssetClient(t, 1<<20)
	storage := func() string {
		t.Helper()
		var got struct{ Storage string }
		response := c.do(http.MethodGet, "/api/assets", "", nil)
		if err := json.Unmarshal(response.Body.Bytes(), &got); err != nil {
			t.Fatal(err)
		}
		return got.Storage
	}
	if got := storage(); got != "disk" {
		t.Fatalf("local disk = %q", got)
	}
	c, _ = newBucketClient(t)
	if got := storage(); got != "s3" {
		t.Fatalf("S3 = %q", got)
	}
}

func TestLoadRuntimeConfigReadsS3Settings(t *testing.T) {
	s3 := func(extra map[string]string) map[string]string {
		values := map[string]string{
			"VYLK_ASSET_STORE": "s3", "VYLK_S3_BUCKET": "notes", "AWS_REGION": "eu-west-1",
			"AWS_ACCESS_KEY_ID": "AKID", "AWS_SECRET_ACCESS_KEY": "SECRET", "VYLK_PASSWORD": "secret",
		}
		for key, value := range extra {
			values[key] = value
		}
		return values
	}
	load := func(values map[string]string) (runtimeConfig, error) {
		getenv := func(key string) string { return values[key] }
		// Secrets come through the *_FILE-aware reader, never getenv.
		return loadRuntimeConfig(nil, getenv, func(name string) (string, error) { return getenv("FILE:" + name), nil })
	}
	values := s3(map[string]string{"AWS_SECRET_ACCESS_KEY": "", "FILE:AWS_SECRET_ACCESS_KEY": "SECRET", "FILE:AWS_SESSION_TOKEN": "TOKEN", "FILE:VYLK_PASSWORD": "secret", "VYLK_S3_PREFIX": "vylk/"})
	config, err := load(values)
	want := asset.S3Config{Bucket: "notes", Prefix: "vylk/", Region: "eu-west-1",
		Credentials: asset.Credentials{AccessKeyID: "AKID", SecretAccessKey: "SECRET", SessionToken: "TOKEN"}}
	if err != nil || config.AssetS3 == nil || *config.AssetS3 != want {
		t.Fatalf("S3 config = %+v, %v", config.AssetS3, err)
	}
	values = s3(map[string]string{"FILE:AWS_SECRET_ACCESS_KEY": "SECRET", "FILE:VYLK_PASSWORD": "secret",
		"AWS_REGION": "", "VYLK_S3_ENDPOINT": "http://minio:9000", "VYLK_S3_FORCE_PATH_STYLE": "true"})
	if config, err = load(values); err != nil || config.AssetS3.Region != "us-east-1" || !config.AssetS3.PathStyle {
		t.Fatalf("compatible-service config = %+v, %v", config.AssetS3, err)
	}
	for name, extra := range map[string]map[string]string{
		"no bucket":      {"VYLK_S3_BUCKET": ""},
		"no AWS region":  {"AWS_REGION": ""},
		"no secret":      {"FILE:AWS_SECRET_ACCESS_KEY": ""},
		"bad path style": {"VYLK_S3_FORCE_PATH_STYLE": "maybe"},
		"bad endpoint":   {"VYLK_S3_ENDPOINT": "minio:9000"},
		"over 5 TiB":     {"VYLK_ASSET_MAX_SIZE": "5T"},
	} {
		values := s3(map[string]string{"FILE:AWS_SECRET_ACCESS_KEY": "SECRET", "FILE:VYLK_PASSWORD": "secret"})
		for key, value := range extra {
			values[key] = value
		}
		if _, err := load(values); err == nil {
			t.Errorf("%s: accepted", name)
		}
	}
	values = s3(map[string]string{"FILE:AWS_SECRET_ACCESS_KEY": "SECRET", "FILE:VYLK_PASSWORD": "secret", "VYLK_ASSET_MAX_SIZE": "4T"})
	if _, err := load(values); err != nil {
		t.Fatalf("4T with S3: %v", err)
	}
}

func TestAssetListReportsADeleteThatFinishesAfterTheClientSynced(t *testing.T) {
	c := newAssetClient(t, 1<<20)
	c.push(createAsset(testAssetID, 1))
	if _, err := store.BeginAssetDelete(c.app.db, testAssetID, assetSequence(t, c, testAssetID)); err != nil {
		t.Fatal(err)
	}
	since := c.list(0).Sequence
	if err := store.DropAsset(c.app.db, testAssetID); err != nil {
		t.Fatal(err)
	}
	if page := c.list(since); strings.Join(page.Deleted, ",") != testAssetID {
		t.Fatalf("changes after the row went = %+v", page)
	}
}

func TestEncryptedAssetCreateNeedsSealedMetaAndAllowsTheFormatOverhead(t *testing.T) {
	c := newAssetClient(t, 10)
	if _, err := c.app.db.Exec(`INSERT INTO vault_config (id, mode, vault_id, kdf_salt, kdf_memory_kib, kdf_iterations,
		auth_hash, recovery_hash, wrapped_key, wrapped_recovery_key, epoch)
		VALUES (1, 'encrypted', 'vault', 'salt', 19456, 2, x'01', x'02', '{}', '{}', 3)`); err != nil {
		t.Fatal(err)
	}
	envelope := map[string]any{"v": 1, "nonce": "AAAAAAAAAAAAAAAA", "ciphertext": "AAAAAAAAAAAAAAAAAAAAAA"}
	push := func(size int64, meta any) *httptest.ResponseRecorder {
		body, _ := json.Marshal(map[string]any{"device_id": "device_test", "operations": []map[string]any{{
			"client_sequence": 1, "op_id": "op-1", "type": "asset.create", "note_id": "__assets__", "epoch": 3,
			"asset": map[string]any{"id": testAssetID, "size": size, "meta": meta}}}})
		return c.do(http.MethodPost, "/api/sync/push", string(body), map[string]string{"X-Vylk-Vault-Protocol": "1"})
	}
	if response := push(10, map[string]any{"name": "plain.txt"}); response.Code != http.StatusBadRequest {
		t.Fatalf("plaintext meta in a vault = %d: %s", response.Code, response.Body.String())
	}
	if response := push(asset.MaxStoredSize(10)+1, envelope); response.Code != http.StatusBadRequest {
		t.Fatalf("blob over the limit = %d: %s", response.Code, response.Body.String())
	}
	if response := push(asset.MaxStoredSize(10), envelope); response.Code != http.StatusOK || !strings.Contains(response.Body.String(), `"status":"applied"`) {
		t.Fatalf("sealed create = %d: %s", response.Code, response.Body.String())
	}
	row, err := store.GetAsset(c.app.db, testAssetID)
	if err != nil || row.Epoch != 3 {
		t.Fatalf("stored row = %+v, %v", row, err)
	}
	rename := func(sequence int, meta any) *httptest.ResponseRecorder {
		body, _ := json.Marshal(map[string]any{"device_id": "device_test", "operations": []map[string]any{{
			"client_sequence": sequence, "op_id": "op-" + strconv.Itoa(sequence), "type": "asset.rename", "note_id": "__assets__",
			"epoch": 3, "asset": map[string]any{"id": testAssetID, "meta": meta}}}})
		return c.do(http.MethodPost, "/api/sync/push", string(body), map[string]string{"X-Vylk-Vault-Protocol": "1"})
	}
	if response := rename(2, map[string]any{"name": "plain.txt"}); response.Code != http.StatusBadRequest {
		t.Fatalf("plaintext name in a vault = %d: %s", response.Code, response.Body.String())
	}
	if response := rename(2, map[string]any{"v": 1, "nonce": "BBBBBBBBBBBBBBBB", "ciphertext": "AAAAAAAAAAAAAAAAAAAAAA"}); response.Code != http.StatusOK {
		t.Fatalf("sealed rename = %d: %s", response.Code, response.Body.String())
	}
	if row, err = store.GetAsset(c.app.db, testAssetID); err != nil || !strings.Contains(string(row.Meta), "BBBB") || row.Epoch != 3 {
		t.Fatalf("renamed row = %+v, %v", row, err)
	}

	// A file from before the vault can't be read with its key, so it can't take its metadata.
	if _, err := c.app.db.Exec("UPDATE assets SET epoch = 0 WHERE id = ?", testAssetID); err != nil {
		t.Fatal(err)
	}
	rename(3, map[string]any{"v": 1, "nonce": "CCCCCCCCCCCCCCCC", "ciphertext": "AAAAAAAAAAAAAAAAAAAAAA"})
	if row, err = store.GetAsset(c.app.db, testAssetID); err != nil || !strings.Contains(string(row.Meta), "BBBB") {
		t.Fatalf("row of another epoch = %+v, %v", row, err)
	}
}

func renameAsset(id string, meta map[string]any) map[string]any {
	return map[string]any{"type": "asset.rename", "note_id": "__assets__",
		"asset": map[string]any{"id": id, "meta": meta}}
}

func TestAnAssetRenameChangesOnlyTheNameAndReachesOtherDevices(t *testing.T) {
	c := newAssetClient(t, 1<<20)
	c.push(createAsset(testAssetID, 4))
	c.upload(0, "abcd")
	since := c.list(0).Sequence
	// What a file is stays as it was uploaded: a new type could make the server show it.
	if got := c.push(renameAsset(testAssetID, map[string]any{"name": "Harbour.png", "mime": "text/html", "w": 9})); got[0] != "applied" {
		t.Fatalf("rename = %v", got)
	}
	changed := c.list(since).Assets
	if len(changed) != 1 {
		t.Fatalf("devices were not told: %+v", changed)
	}
	var meta map[string]any
	if err := json.Unmarshal(changed[0].Meta, &meta); err != nil {
		t.Fatal(err)
	}
	if want := map[string]any{"name": "Harbour.png", "mime": "image/png", "former": []any{"photo.png"}}; !reflect.DeepEqual(meta, want) {
		t.Fatalf("meta = %v, want %v", meta, want)
	}
	disposition := c.do(http.MethodGet, "/assets/"+testAssetID, "", nil).Header().Get("Content-Disposition")
	if !strings.Contains(disposition, "Harbour.png") {
		t.Fatalf("served as %q", disposition)
	}
	// A file deleted on another device meanwhile must not stop the sync.
	if got := c.push(renameAsset(strings.Repeat("b", 26), map[string]any{"name": "x"})); got[0] != "applied" {
		t.Fatalf("rename of an unknown file = %v", got)
	}
}

func TestAnAssetRenameKeepsTheExtension(t *testing.T) {
	c := newAssetClient(t, 1<<20)
	c.push(createAsset(testAssetID, 4))
	since := c.list(0).Sequence
	for _, name := range []string{"harbour.html", "harbour", "harbour.png.exe", "harbour.PNG", "harbour.png "} {
		c.push(renameAsset(testAssetID, map[string]any{"name": name}))
		for _, row := range c.list(since).Assets {
			var meta struct{ Name string }
			if err := json.Unmarshal(row.Meta, &meta); err != nil {
				t.Fatal(err)
			}
			if filepath.Ext(strings.TrimSpace(meta.Name)) != ".png" {
				t.Errorf("renamed to %q", meta.Name)
			}
		}
	}
}

func TestAnAssetRenameNeedsAName(t *testing.T) {
	for name, meta := range map[string]map[string]any{
		"no name":  {"mime": "image/png"},
		"empty":    {"name": ""},
		"too long": {"name": strings.Repeat("a", 1025)},
	} {
		body, _ := json.Marshal(map[string]any{"device_id": "device_test", "operations": []map[string]any{{
			"client_sequence": 1, "op_id": "op-1", "type": "asset.rename", "note_id": "__assets__",
			"asset": map[string]any{"id": testAssetID, "meta": meta}}}})
		c := newAssetClient(t, 1<<20)
		if response := c.do(http.MethodPost, "/api/sync/push", string(body), nil); response.Code != http.StatusBadRequest {
			t.Errorf("%s = %d: %s", name, response.Code, response.Body.String())
		}
	}
}

func assetState(t *testing.T, c *assetClient, id string) string {
	t.Helper()
	row, err := store.GetAsset(c.app.db, id)
	if errors.Is(err, sql.ErrNoRows) {
		return "gone"
	}
	if err != nil {
		t.Fatal(err)
	}
	return row.State
}

func TestAStalledUploadIsAbandonedAfterAWeek(t *testing.T) {
	c := newAssetClient(t, 1<<20)
	c.push(createAsset(testAssetID, 4))
	c.upload(0, "ab")
	if err := c.app.sweepAssets(context.Background(), time.Now().Add(6*24*time.Hour)); err != nil {
		t.Fatal(err)
	}
	if got := c.offset(); got != "2" {
		t.Fatalf("upload resumable after 6 days: offset %s", got)
	}
	since := c.list(0).Sequence
	if err := c.app.sweepAssets(context.Background(), time.Now().Add(assetAbandonAfter+time.Hour)); err != nil {
		t.Fatal(err)
	}
	if got := assetState(t, c, testAssetID); got != store.AssetAbandoned {
		t.Fatalf("state after a week = %s, want abandoned", got)
	}
	if changed := c.list(since).Assets; len(changed) != 1 || changed[0].State != store.AssetAbandoned {
		t.Fatalf("devices were not told: %+v", changed)
	}
	if response := c.do(http.MethodHead, "/api/assets/"+testAssetID+"/upload", "", nil); response.Code != http.StatusGone {
		t.Fatalf("resuming an abandoned upload = %d, want 410", response.Code)
	}
}

func TestSigningOutADeviceAbandonsItsUploads(t *testing.T) {
	c := newAssetClient(t, 1<<20)
	c.push(createAsset(testAssetID, 4))
	other, err := c.app.sessions.CreateDevice("", "Phone")
	if err != nil {
		t.Fatal(err)
	}
	signedIn := c.token
	device, err := c.app.sessions.DeviceID(signedIn)
	if err != nil {
		t.Fatal(err)
	}
	c.token = other
	if response := c.do(http.MethodDelete, "/api/devices/"+device, "", nil); response.Code != http.StatusNoContent {
		t.Fatalf("sign out device = %d: %s", response.Code, response.Body.String())
	}
	if got := assetState(t, c, testAssetID); got != store.AssetAbandoned {
		t.Fatalf("after device sign-out: %s, want abandoned", got)
	}

	// Logging out abandons the device's own uploads too.
	if c.app.rl, err = auth.NewRateLimiter(c.app.db, false); err != nil {
		t.Fatal(err)
	}
	second := "cd3dkq7mzx2vlp5r6yfh4wncte"
	c.push(createAsset(second, 4))
	if response := c.do(http.MethodPost, "/api/logout", "", nil); response.Code != http.StatusNoContent {
		t.Fatalf("logout = %d", response.Code)
	}
	if got := assetState(t, c, second); got != store.AssetAbandoned {
		t.Fatalf("after logout: %s, want abandoned", got)
	}
}

func TestSigningOutKeepsAFileThatFullyArrived(t *testing.T) {
	c := newAssetClient(t, 1<<20)
	bucket := &bucketStore{Store: c.app.assets.store, failPuts: 1}
	c.app.assets.store = bucket
	second := "cd3dkq7mzx2vlp5r6yfh4wncte"
	c.push(createAsset(testAssetID, 2), createAsset(second, 2))
	c.upload(0, "ab")
	device, err := c.app.sessions.DeviceID(c.token)
	if err != nil {
		t.Fatal(err)
	}
	// A sign-out can also come while the file moves to the bucket.
	bucket.onPut = func() {
		if _, err := store.AbandonDeviceUploads(c.app.db, device); err != nil {
			t.Error(err)
		}
	}
	c.app.abandonDeviceUploads(device)
	if got := assetState(t, c, second); got != store.AssetAbandoned {
		t.Fatalf("a file that never arrived = %s, want abandoned", got)
	}
	if got := assetState(t, c, testAssetID); got != store.AssetPending {
		t.Fatalf("a file whose bytes all arrived = %s, want pending", got)
	}
	if err := c.app.sweepAssets(t.Context(), time.Now()); err != nil {
		t.Fatal(err)
	}
	if got := assetState(t, c, testAssetID); got != store.AssetReady {
		t.Fatalf("state after the next sweep = %s, want ready", got)
	}
}

// movedStore stops the server after a file moved to the store, before the database hears of it.
type movedStore struct{ asset.Store }

func (s movedStore) Put(ctx context.Context, key, stagedPath string) error {
	return errors.Join(s.Store.Put(ctx, key, stagedPath), errors.New("stopped after the move"))
}

func TestSigningOutKeepsAFileThatMovedToTheStore(t *testing.T) {
	for _, crash := range []bool{false, true} {
		c := newAssetClient(t, 1<<20)
		second := "cd3dkq7mzx2vlp5r6yfh4wncte"
		c.push(createAsset(testAssetID, 2), createAsset(second, 2))
		files := c.app.assets.store
		c.app.assets.store = movedStore{files}
		if response := c.upload(0, "ab"); response.Code != http.StatusInternalServerError {
			t.Fatalf("upload = %d", response.Code)
		}
		c.app.assets.store = files
		var err error
		device, want := c.device(), store.AssetPending
		if crash {
			// The server stopped again, before it could keep the upload.
			want = store.AssetAbandoned
			_, err = store.AbandonDeviceUploads(c.app.db, device)
		} else {
			c.app.abandonDeviceUploads(device)
		}
		if got := assetState(t, c, testAssetID); err != nil || got != want {
			t.Fatalf("after the sign-out = %s, %v; want %s", got, err, want)
		}
		if err := c.app.sweepAssets(t.Context(), time.Now()); err != nil {
			t.Fatal(err)
		}
		if got := assetState(t, c, testAssetID); got != store.AssetReady {
			t.Fatalf("after the next sweep = %s, want ready", got)
		}
		if got := c.do(http.MethodGet, "/api/assets/"+testAssetID, "", nil).Body.String(); got != "ab" {
			t.Fatalf("file = %q", got)
		}
		if got := assetState(t, c, second); got != store.AssetAbandoned {
			t.Fatalf("a file that never arrived = %s, want abandoned", got)
		}
	}
}

func TestTheDeviceWithTheFileStartsAnAbandonedUploadAgain(t *testing.T) {
	c := newAssetClient(t, 1<<20)
	c.push(createAsset(testAssetID, 4))
	c.upload(0, "ab")
	c.app.abandonDeviceUploads(c.device())
	if got := assetState(t, c, testAssetID); got != store.AssetAbandoned {
		t.Fatalf("after the sign-out = %s", got)
	}
	// Another file cannot take the ID.
	if got := c.push(createAsset(testAssetID, 5)); got[0] != "conflict" {
		t.Fatalf("create of another size = %v", got)
	}
	if got := c.push(createAsset(testAssetID, 4)); got[0] != "applied" {
		t.Fatalf("create of the same file = %v", got)
	}
	if got := c.offset(); got != "2" {
		t.Fatalf("offset = %s, want 2", got)
	}
	c.upload(2, "cd")
	if got := c.do(http.MethodGet, "/api/assets/"+testAssetID, "", nil).Body.String(); got != "abcd" {
		t.Fatalf("file = %q", got)
	}
	// Neither a finished file nor a deleted one starts again.
	if got := c.push(createAsset(testAssetID, 4)); got[0] != "conflict" {
		t.Fatalf("create of a finished file = %v", got)
	}
}

func TestCleanupKeepsAFileThatASavedNoteLinks(t *testing.T) {
	c := newAssetClient(t, 1<<20)
	unused := "cd3dkq7mzx2vlp5r6yfh4wncte"
	save := saveNote("note-a", 0)
	save["content"] = "[file](/assets/a/b/../../" + testAssetID + ")"
	c.push(createAsset(testAssetID, 1), createAsset(unused, 1), save)
	for _, id := range []string{testAssetID, unused} {
		c.do(http.MethodPatch, "/api/assets/"+id+"/upload", "x",
			map[string]string{"Upload-Offset": "0", "Content-Type": "application/offset+octet-stream"})
	}
	if notes := c.list(0).Assets[0].Notes; len(notes) != 1 {
		t.Fatalf("notes = %v", notes)
	}
	// As a version that could not read the address saved it.
	old := time.Now().Add(-unusedFilesAfter - time.Hour).UTC().Format(time.RFC3339)
	if _, err := c.app.db.Exec("DELETE FROM asset_refs; UPDATE assets SET unreferenced_since = ?", old); err != nil {
		t.Fatal(err)
	}
	prefs, err := store.GetPrefs(c.app.db)
	if err != nil {
		t.Fatal(err)
	}
	prefs.UnusedFiles = "delete-30d"
	if err := store.SavePrefs(c.app.db, prefs, nil); err != nil {
		t.Fatal(err)
	}
	if err := c.app.sweepAssets(t.Context(), time.Now()); err != nil {
		t.Fatal(err)
	}
	for id, want := range map[string]string{testAssetID: store.AssetReady, unused: "gone"} {
		if got := assetState(t, c, id); got != want {
			t.Errorf("%s = %s, want %s", id, got, want)
		}
	}
	if notes := c.list(0).Assets[0].Notes; len(notes) != 1 || notes[0] != "note-a" {
		t.Fatalf("notes after the sweep = %v", notes)
	}
}

func TestCleanupWaitsWhileANoteCannotBeRead(t *testing.T) {
	c := newAssetClient(t, 1<<20)
	c.push(createAsset(testAssetID, 1), saveNote("note-a", 0))
	c.upload(0, "x")
	if response := c.do(http.MethodDelete, "/api/assets/"+testAssetID, "", nil); response.Code != http.StatusNoContent {
		t.Fatalf("delete = %d", response.Code)
	}
	path := filepath.Join(c.app.notesDir, "note-a.md")
	text, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	later := time.Now().Add(assetDeleteGrace + time.Hour)
	for _, step := range []struct {
		content []byte
		want    string
	}{{[]byte{0xff}, store.AssetReady}, {text, "gone"}} {
		if err := os.WriteFile(path, step.content, 0o600); err != nil {
			t.Fatal(err)
		}
		c.app.noteCache.Clear()
		if err := c.app.sweepAssets(t.Context(), later); err != nil {
			t.Fatal(err)
		}
		if got := assetState(t, c, testAssetID); got != step.want {
			t.Fatalf("state = %s, want %s", got, step.want)
		}
	}
}

func TestTheUnusedFilesPreferenceDeletesFilesUnusedForThirtyDays(t *testing.T) {
	c := newAssetClient(t, 1<<20)
	used, unused, dropped := testAssetID, "cd3dkq7mzx2vlp5r6yfh4wncte", "ef3dkq7mzx2vlp5r6yfh4wncte"
	c.push(createAsset(used, 1), createAsset(unused, 1), createAsset(dropped, 1), saveNote("keep", 0, used), saveNote("gone", 0, dropped))
	for _, id := range []string{used, unused, dropped} {
		c.do(http.MethodPatch, "/api/assets/"+id+"/upload", "x",
			map[string]string{"Upload-Offset": "0", "Content-Type": "application/offset+octet-stream"})
	}
	later := time.Now().Add(unusedFilesAfter + time.Hour)
	if err := c.app.sweepAssets(context.Background(), later); err != nil {
		t.Fatal(err)
	}
	if got := assetState(t, c, unused); got != store.AssetReady {
		t.Fatalf("kept by default: %s", got)
	}

	prefs, err := store.GetPrefs(c.app.db)
	if err != nil {
		t.Fatal(err)
	}
	prefs.UnusedFiles = "delete-30d"
	if err := store.SavePrefs(c.app.db, prefs, nil); err != nil {
		t.Fatal(err)
	}
	if err := c.app.sweepAssets(context.Background(), time.Now().Add(unusedFilesAfter-time.Hour)); err != nil {
		t.Fatal(err)
	}
	if got := assetState(t, c, unused); got != store.AssetReady {
		t.Fatalf("deleted before 30 days: %s", got)
	}
	// Deleting a note with its files schedules a delete the policy also finds.
	c.push(map[string]any{"type": "note.delete", "note_id": "gone", "base_revision": 1, "delete_assets": true})
	if err := c.app.sweepAssets(context.Background(), later); err != nil {
		t.Fatal(err)
	}
	for id, want := range map[string]string{used: store.AssetReady, unused: "gone", dropped: "gone"} {
		if got := assetState(t, c, id); got != want {
			t.Errorf("%s: %s, want %s", id, got, want)
		}
	}
}

func TestANoteCanLinkAFileTwiceAndAFileTheServerLacks(t *testing.T) {
	c := newAssetClient(t, 1<<20)
	missing := "cd3dkq7mzx2vlp5r6yfh4wncte"
	c.push(createAsset(testAssetID, 1))
	c.push(saveNote("note-a", 0, missing, testAssetID, testAssetID))
	listed := c.list(1)
	if len(listed.Assets) != 1 || !slices.Equal(listed.Assets[0].Notes, []string{"note-a"}) {
		t.Fatalf("listed %+v", listed.Assets)
	}
	// It may still arrive from the device that added it, so it is not announced as deleted.
	if len(listed.Deleted) != 0 {
		t.Fatalf("deleted %v", listed.Deleted)
	}
}

func TestAssetListComesInPagesThatCountDeletedFiles(t *testing.T) {
	c := newAssetClient(t, 1<<20)
	ids := []string{"aaaaaaaaaaaaaaaaaaaaaaaaaa", "bbbbbbbbbbbbbbbbbbbbbbbbbb", "cccccccccccccccccccccccccc"}
	for _, id := range ids {
		c.push(createAsset(id, 1))
	}
	// Changes are listed oldest first, whatever order the files were added in.
	c.push(saveNote("note-a", 0, ids[0]))
	order := []string{}
	for _, row := range c.list(0).Assets {
		order = append(order, row.ID)
	}
	if want := []string{ids[1], ids[2], ids[0]}; !slices.Equal(order, want) {
		t.Fatalf("listed %v, want %v", order, want)
	}
	c.push(saveNote("note-a", 1))
	since := c.list(0).Sequence
	for _, id := range ids[:2] {
		if _, err := store.BeginAssetDelete(c.app.db, id, assetSequence(t, c, id)); err != nil {
			t.Fatal(err)
		}
		if err := store.DropAsset(c.app.db, id); err != nil {
			t.Fatal(err)
		}
	}
	c.push(createAsset("dddddddddddddddddddddddddd", 1))
	page := func(since int64, limit string) store.AssetPage {
		t.Helper()
		response := c.do(http.MethodGet, "/api/assets?since="+strconv.FormatInt(since, 10)+"&limit="+limit, "", nil)
		if response.Code != http.StatusOK {
			t.Fatalf("list = %d: %s", response.Code, response.Body.String())
		}
		var page store.AssetPage
		if err := json.Unmarshal(response.Body.Bytes(), &page); err != nil {
			t.Fatal(err)
		}
		return page
	}
	first := page(since, "2")
	if !first.More || strings.Join(first.Deleted, ",") != strings.Join(ids[:2], ",") || len(first.Assets) != 0 {
		t.Fatalf("first page = %+v", first)
	}
	last := page(first.Sequence, "2")
	if last.More || len(last.Assets) != 1 || last.Assets[0].ID != "dddddddddddddddddddddddddd" || last.Sequence <= first.Sequence {
		t.Fatalf("last page = %+v", last)
	}
	if again := page(last.Sequence, "2"); again.More || len(again.Assets)+len(again.Deleted) != 0 || again.Sequence != last.Sequence {
		t.Fatalf("caught up = %+v", again)
	}
	for _, limit := range []string{"0", "501", "x"} {
		if response := c.do(http.MethodGet, "/api/assets?limit="+limit, "", nil); response.Code != http.StatusBadRequest {
			t.Fatalf("limit %s = %d", limit, response.Code)
		}
	}
}

func TestAssetRangesLetPlayersSeek(t *testing.T) {
	c := newAssetClient(t, 1<<20)
	c.push(createAsset(testAssetID, 10))
	c.upload(0, "0123456789")
	for _, path := range []string{"/assets/", "/api/assets/"} {
		for _, tc := range []struct {
			header, body, contentRange string
			code                       int
		}{
			{"", "0123456789", "", http.StatusOK},
			{"bytes=3-6", "3456", "bytes 3-6/10", http.StatusPartialContent},
			{"bytes=7-", "789", "bytes 7-9/10", http.StatusPartialContent},
		} {
			response := c.do(http.MethodGet, path+testAssetID, "", map[string]string{"Range": tc.header})
			if response.Code != tc.code || response.Body.String() != tc.body ||
				response.Header().Get("Content-Range") != tc.contentRange ||
				response.Header().Get("Content-Length") != strconv.Itoa(len(tc.body)) ||
				response.Header().Get("Accept-Ranges") != "bytes" {
				t.Errorf("%s %q = %d %q %v", path, tc.header, response.Code, response.Body.String(), response.Header())
			}
		}
		response := c.do(http.MethodGet, path+testAssetID, "", map[string]string{"Range": "bytes=10-"})
		if response.Code != http.StatusRequestedRangeNotSatisfiable || response.Header().Get("Content-Range") != "bytes */10" {
			t.Errorf("%s past the end = %d %v", path, response.Code, response.Header())
		}
	}
}

func TestAKeptFileIsCheckedInsteadOfSentAgain(t *testing.T) {
	c := newAssetClient(t, 1<<20)
	c.push(createAsset(testAssetID, 10))
	c.upload(0, "0123456789")
	path := "/assets/" + testAssetID
	first := c.do(http.MethodGet, path, "", nil)
	etag := first.Header().Get("ETag")
	if etag == "" || first.Header().Get("Cache-Control") != "private, no-cache" {
		t.Fatalf("headers = %v", first.Header())
	}
	again := c.do(http.MethodGet, path, "", map[string]string{"If-None-Match": etag})
	if again.Code != http.StatusNotModified || again.Body.Len() != 0 || again.Header().Get("ETag") != etag ||
		!strings.Contains(again.Header().Get("Content-Security-Policy"), "sandbox") {
		t.Fatalf("kept file = %d %q %v", again.Code, again.Body, again.Header())
	}
	for held, want := range map[string]string{etag: "345", `"other"`: "0123456789"} {
		part := c.do(http.MethodGet, path, "", map[string]string{"Range": "bytes=3-5", "If-Range": held})
		if part.Body.String() != want {
			t.Errorf("range of %s = %q, want %q", held, part.Body, want)
		}
	}
	// Signed out, the kept copy is worth nothing.
	c.token = "gone"
	if signedOut := c.do(http.MethodGet, "/api"+path, "", map[string]string{"If-None-Match": etag}); signedOut.Code != http.StatusUnauthorized {
		t.Fatalf("signed out = %d", signedOut.Code)
	}
}

func TestAFileLongerThanOneWindowArrivesWhole(t *testing.T) {
	c := newAssetClient(t, 1<<20)
	content := strings.Repeat("0123456789abcde\n", 40_000)
	c.push(createAsset(testAssetID, len(content)))
	c.upload(0, content)
	server := httptest.NewServer(c.handler)
	defer server.Close()
	for span, want := range map[string]string{"": content, "bytes=5-600004": content[5:600_005]} {
		request, _ := http.NewRequest(http.MethodGet, server.URL+"/api/assets/"+testAssetID, nil)
		request.AddCookie(&http.Cookie{Name: "session", Value: c.token})
		request.Header.Set("Range", span)
		response, err := http.DefaultClient.Do(request)
		if err != nil {
			t.Fatal(err)
		}
		got, err := io.ReadAll(response.Body)
		response.Body.Close()
		if err != nil || string(got) != want {
			t.Errorf("%q sent %d bytes, %v; want %d", span, len(got), err, len(want))
		}
	}
}

func TestAssetCreateChecksWhatClientsDraw(t *testing.T) {
	for _, tc := range []struct {
		meta string
		ok   bool
	}{
		{`{"name":"a.webm","mime":"video/webm","w":960,"h":540,"duration":40.01,"frame":12.5,"thumbhash":"3OcRJYB4d3h/iIeHeEh3eIhw+j2w"}`, true},
		{`{"name":"a.ogg","mime":"audio/ogg","duration":30,"peaks":"09azz"}`, true},
		{`{"name":"a","w":-1}`, false},
		{`{"name":"a","w":"960"}`, false},
		{`{"name":"a","duration":-1}`, false},
		{`{"name":"a","duration":1e9}`, false},
		{`{"name":"a","duration":5,"frame":6}`, false},
		{`{"name":"a","peaks":"<b>"}`, false},
		{`{"name":"a","thumbhash":"url(x)"}`, false},
	} {
		c := newAssetClient(t, 1<<20)
		body, _ := json.Marshal(map[string]any{"device_id": "device_test", "operations": []map[string]any{
			{"client_sequence": 1, "op_id": "op-1", "type": "asset.create", "note_id": "__assets__",
				"asset": map[string]any{"id": testAssetID, "size": 1, "meta": json.RawMessage(tc.meta)}}}})
		response := c.do(http.MethodPost, "/api/sync/push", string(body), nil)
		if (response.Code == http.StatusOK) != tc.ok {
			t.Errorf("%s = %d: %s", tc.meta, response.Code, response.Body.String())
		}
	}
}

func TestWithoutALimitAnySizeIsAccepted(t *testing.T) {
	c := newAssetClient(t, 0)
	c.push(createAsset(testAssetID, 1<<40))
	if row, err := store.GetAsset(c.app.db, testAssetID); err != nil || row.Size != 1<<40 {
		t.Fatalf("file = %+v, %v", row, err)
	}
}
