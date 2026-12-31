package server

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"

	"vylk/internal/asset"
	"vylk/internal/store"
)

type copyAnswer struct {
	ID    string `json:"id"`
	Size  int64  `json:"size"`
	State string `json:"state"`
}

// newPlainFile holds one file from before encryption, in an encrypted vault.
func newPlainFile(t *testing.T) *assetClient {
	t.Helper()
	c := newAssetClient(t, 1<<20)
	c.push(createAsset(testAssetID, 9), saveNote("note-a", 0, testAssetID))
	c.upload(0, "plaintext")
	c.encrypt()
	return c
}

func (c *assetClient) startCopy() copyAnswer {
	c.t.Helper()
	response := c.do(http.MethodPost, "/api/assets/"+testAssetID+"/copy", "", nil)
	var answer copyAnswer
	if err := json.Unmarshal(response.Body.Bytes(), &answer); err != nil || response.Code != http.StatusOK {
		c.t.Fatalf("copy = %d: %s", response.Code, response.Body.String())
	}
	return answer
}

func (c *assetClient) uploadCopy(id string, offset int, body string) *httptest.ResponseRecorder {
	c.t.Helper()
	return c.do(http.MethodPatch, "/api/assets/"+id+"/upload", body, map[string]string{"Upload-Offset": strconv.Itoa(offset)})
}

func (c *assetClient) commitCopy(id, meta string, sequence int64) *httptest.ResponseRecorder {
	c.t.Helper()
	body, _ := json.Marshal(assetCopyCommit{Copy: id, Meta: json.RawMessage(meta), Sequence: sequence})
	return c.do(http.MethodPost, "/api/assets/"+testAssetID+"/copy/commit", string(body), nil)
}

func (c *assetClient) blobs() []string {
	found, _ := filepath.Glob(filepath.Join(c.app.assets.dir, "??", "*"))
	return found
}

func wantCode(t *testing.T, name string, response *httptest.ResponseRecorder, status int, code string) {
	t.Helper()
	if response.Code != status || !strings.Contains(response.Body.String(), code) {
		t.Fatalf("%s = %d: %s", name, response.Code, response.Body.String())
	}
}

func TestAnEncryptedCopyTakesTheFilesPlace(t *testing.T) {
	c := newPlainFile(t)
	plaintext, meta := c.blobPath(), string(vaultTestEnvelope())
	started := c.startCopy()
	if started.Size != asset.SealedSize(9) || started.State != store.AssetPending || started.ID == testAssetID {
		t.Fatalf("copy = %+v", started)
	}
	sealed := strings.Repeat("s", int(started.Size))
	c.uploadCopy(started.ID, 0, sealed[:10])
	// Any device goes on with the same copy, and none sees it as a file.
	if again := c.startCopy(); again != started {
		t.Fatalf("second start = %+v", again)
	}
	if page := c.list(0); len(page.Assets) != 1 || page.Assets[0].ID != testAssetID {
		t.Fatalf("files = %+v", page.Assets)
	}
	wantCode(t, "unfinished copy", c.commitCopy(started.ID, meta, assetSequence(t, c, testAssetID)), http.StatusConflict, "asset_copy_not_ready")
	if response := c.uploadCopy(started.ID, 10, sealed[10:]); response.Code != http.StatusNoContent {
		t.Fatalf("upload = %d: %s", response.Code, response.Body.String())
	}
	if ready := c.startCopy(); ready.State != store.AssetReady || ready.ID != started.ID {
		t.Fatalf("copy after upload = %+v", ready)
	}

	sequence := assetSequence(t, c, testAssetID)
	wantCode(t, "plain details", c.commitCopy(started.ID, `{"name":"a.png"}`, sequence), http.StatusBadRequest, "invalid_encrypted_asset")
	wantCode(t, "another copy", c.commitCopy("other", meta, sequence), http.StatusConflict, "asset_copy_not_ready")
	wantCode(t, "stale details", c.commitCopy(started.ID, meta, sequence-1), http.StatusConflict, "asset_changed")
	if stored, err := os.ReadFile(plaintext); err != nil || string(stored) != "plaintext" {
		t.Fatalf("original before the commit = %q, %v", stored, err)
	}
	if response := c.commitCopy(started.ID, meta, sequence); response.Code != http.StatusNoContent {
		t.Fatalf("commit = %d: %s", response.Code, response.Body.String())
	}

	page := c.list(sequence)
	if len(page.Assets) != 1 {
		t.Fatalf("files changed by the commit = %+v", page)
	}
	row := page.Assets[0]
	if row.ID != testAssetID || row.Plain || row.Size != started.Size || len(row.Notes) != 1 {
		t.Fatalf("file after the commit = %+v", row)
	}
	if got := c.do(http.MethodGet, "/api/assets/"+testAssetID, "", nil); got.Body.String() != sealed {
		t.Fatalf("content = %q", got.Body.String())
	}
	if blobs := c.blobs(); len(blobs) != 1 || blobs[0] == plaintext {
		t.Fatalf("blobs on disk = %v", blobs)
	}
	wantCode(t, "encrypting again", c.do(http.MethodPost, "/api/assets/"+testAssetID+"/copy", "", nil), http.StatusConflict, "asset_already_encrypted")
	wantCode(t, "committing again", c.commitCopy(started.ID, meta, sequence), http.StatusConflict, "asset_already_encrypted")
}

func TestAnOriginalThatCouldNotBeDeletedIsReportedAndDeletedLater(t *testing.T) {
	c := newPlainFile(t)
	plaintext := c.blobPath()
	bucket := &bucketStore{Store: c.app.assets.store}
	c.app.assets.store = bucket
	copy := c.startCopy()
	c.uploadCopy(copy.ID, 0, strings.Repeat("s", int(copy.Size)))
	bucket.failDeletes = true
	wantCode(t, "commit", c.commitCopy(copy.ID, string(vaultTestEnvelope()), assetSequence(t, c, testAssetID)),
		http.StatusAccepted, `"original":"pending"`)
	if _, err := os.Stat(plaintext); err != nil {
		t.Fatalf("original: %v", err)
	}
	bucket.failDeletes = false
	if err := c.app.sweepAssets(context.Background(), time.Now()); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(plaintext); !os.IsNotExist(err) {
		t.Fatalf("original after the sweep: %v", err)
	}
}

func TestACopyIsOnlyMadeOfAKeptPlainFile(t *testing.T) {
	c := newPlainFile(t)
	if _, err := c.app.db.Exec("UPDATE assets SET delete_after = '2999-01-01T00:00:00Z'"); err != nil {
		t.Fatal(err)
	}
	wantCode(t, "file to be deleted", c.do(http.MethodPost, "/api/assets/"+testAssetID+"/copy", "", nil), http.StatusNotFound, "asset_not_found")
	wantCode(t, "missing file", c.do(http.MethodPost, "/api/assets/0123456789abcdef0123456789abcdef/copy", "", nil), http.StatusNotFound, "asset_not_found")
}

func TestCancellingACopyKeepsTheFile(t *testing.T) {
	c := newPlainFile(t)
	for name, sent := range map[string]int64{"unfinished": 10, "finished": asset.SealedSize(9)} {
		started := c.startCopy()
		c.uploadCopy(started.ID, 0, strings.Repeat("s", int(sent)))
		// Twice, as a client that missed the answer asks again.
		for range 2 {
			if response := c.do(http.MethodDelete, "/api/assets/"+testAssetID+"/copy", "", nil); response.Code != http.StatusNoContent {
				t.Fatalf("%s: cancel = %d: %s", name, response.Code, response.Body.String())
			}
		}
		if blobs := c.blobs(); len(blobs) != 1 || blobs[0] != c.blobPath() {
			t.Fatalf("%s: blobs on disk = %v", name, blobs)
		}
		if again := c.startCopy(); again.ID == started.ID {
			t.Fatalf("%s: cancelled copy came back", name)
		}
	}
	if row, err := store.GetAsset(c.app.db, testAssetID); err != nil || !row.Plain || row.State != store.AssetReady {
		t.Fatalf("file = %+v, %v", row, err)
	}
}

func TestSweepDropsCopiesNobodyFinishes(t *testing.T) {
	copies := func(c *assetClient) (count int) {
		if err := c.app.db.QueryRow("SELECT COUNT(*) FROM assets WHERE replaces != ''").Scan(&count); err != nil {
			t.Fatal(err)
		}
		return count
	}
	sweep := func(c *assetClient, now time.Time) {
		t.Helper()
		if err := c.app.sweepAssets(t.Context(), now); err != nil {
			t.Fatal(err)
		}
	}
	for name, sent := range map[string]int64{"unfinished": 10, "finished": asset.SealedSize(9)} {
		c := newPlainFile(t)
		c.uploadCopy(c.startCopy().ID, 0, strings.Repeat("s", int(sent)))
		sweep(c, time.Now().Add(assetAbandonAfter-time.Hour))
		if copies(c) != 1 {
			t.Fatalf("%s: copy dropped early", name)
		}
		sweep(c, time.Now().Add(assetAbandonAfter+time.Hour))
		if copies(c) != 0 || len(c.blobs()) != 1 {
			t.Fatalf("%s: copy kept, blobs %v", name, c.blobs())
		}
	}
	c := newPlainFile(t)
	c.startCopy()
	if err := store.DropAsset(c.app.db, testAssetID); err != nil {
		t.Fatal(err)
	}
	sweep(c, time.Now())
	if copies(c) != 0 {
		t.Fatal("the copy of a deleted file remains")
	}
}

func TestSweepDeletesTheOriginalAfterAnInterruptedCommit(t *testing.T) {
	c := newPlainFile(t)
	plaintext, copy := c.blobPath(), c.startCopy()
	c.uploadCopy(copy.ID, 0, strings.Repeat("s", int(copy.Size)))
	// The server stops between the commit and the delete.
	if _, err := store.CommitAssetCopy(c.app.db, testAssetID, copy.ID, vaultTestEnvelope(), assetSequence(t, c, testAssetID)); err != nil {
		t.Fatal(err)
	}
	if err := c.app.sweepAssets(t.Context(), time.Now()); err != nil {
		t.Fatal(err)
	}
	if blobs := c.blobs(); len(blobs) != 1 || blobs[0] == plaintext || blobs[0] != c.blobPath() {
		t.Fatalf("blobs on disk = %v", blobs)
	}
}

func TestACopyOutlivesTheDeviceThatStartedIt(t *testing.T) {
	c := newPlainFile(t)
	started := c.startCopy()
	for _, device := range []string{"", "device-a"} {
		c.app.abandonDeviceUploads(device)
	}
	if again := c.startCopy(); again != started {
		t.Fatalf("copy = %+v, started %+v", again, started)
	}
}
