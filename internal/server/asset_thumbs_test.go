package server

import (
	"bytes"
	"context"
	"image"
	"image/jpeg"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"vylk/internal/store"
)

var jpegThumb = func() string {
	var b bytes.Buffer
	if err := jpeg.Encode(&b, image.NewGray(image.Rect(0, 0, 2, 2)), nil); err != nil {
		panic(err)
	}
	return b.String()
}()

func (c *assetClient) putThumb(body string) *httptest.ResponseRecorder {
	c.t.Helper()
	return c.do(http.MethodPut, "/api/assets/"+testAssetID+"/thumb", body, nil)
}

func (c *assetClient) thumbPath() string {
	c.t.Helper()
	row, err := store.GetAsset(c.app.db, testAssetID)
	if err != nil || row.ThumbKey == "" {
		c.t.Fatalf("no thumbnail: %v", err)
	}
	return filepath.Join(c.app.assets.dir, row.ThumbKey[:2], row.ThumbKey)
}

func TestAThumbnailIsStoredServedAndReplaced(t *testing.T) {
	c := newAssetClient(t, 1<<20)
	c.push(createAsset(testAssetID, 1))
	if response := c.putThumb(jpegThumb); response.Code != http.StatusConflict {
		t.Fatalf("thumbnail before the file finished = %d, want 409", response.Code)
	}
	c.upload(0, "x")
	if response := c.putThumb("<html>"); response.Code != http.StatusBadRequest {
		t.Fatalf("non-JPEG thumbnail = %d, want 400", response.Code)
	}
	if response := c.putThumb(jpegThumb + strings.Repeat("x", maxThumbSize)); response.Code != http.StatusRequestEntityTooLarge {
		t.Fatalf("oversized thumbnail = %d, want 413", response.Code)
	}
	since := c.list(0).Sequence
	if response := c.putThumb(jpegThumb); response.Code != http.StatusNoContent {
		t.Fatalf("thumbnail = %d: %s", response.Code, response.Body.String())
	}
	if changed := c.list(since).Assets; len(changed) != 1 || !changed[0].Thumb {
		t.Fatalf("devices were not told about the thumbnail: %+v", changed)
	}
	first := c.thumbPath()

	served := c.do(http.MethodGet, "/api/assets/"+testAssetID+"/thumb", "", nil)
	if served.Code != http.StatusOK || served.Body.String() != jpegThumb {
		t.Fatalf("thumbnail download = %d %q", served.Code, served.Body.String())
	}
	if !strings.HasPrefix(served.Header().Get("Content-Security-Policy"), "sandbox") {
		t.Fatal("the thumbnail has no file policy")
	}

	if response := c.putThumb(jpegThumb + " again"); response.Code != http.StatusNoContent {
		t.Fatalf("replacement = %d", response.Code)
	}
	if _, err := os.Stat(first); !os.IsNotExist(err) {
		t.Fatalf("replaced thumbnail kept: %v", err)
	}
	second := c.thumbPath()
	if response := c.do(http.MethodDelete, "/api/assets/"+testAssetID, "", nil); response.Code != http.StatusNoContent {
		t.Fatalf("delete = %d", response.Code)
	}
	if err := c.app.sweepAssets(context.Background(), time.Now().Add(assetDeleteGrace+time.Hour)); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(second); !os.IsNotExist(err) {
		t.Fatalf("deleting the file kept its thumbnail: %v", err)
	}
}

func TestTurningOnEncryptionDropsPlaintextThumbnails(t *testing.T) {
	c := newAssetClient(t, 1<<20)
	c.push(createAsset(testAssetID, 1))
	c.upload(0, "x")
	c.putThumb(jpegThumb)
	thumb := c.thumbPath()
	if response := c.startEncryption(); response.Code != http.StatusOK {
		t.Fatalf("start = %d: %s", response.Code, response.Body.String())
	}
	if _, err := os.Stat(thumb); !os.IsNotExist(err) {
		t.Fatalf("plaintext thumbnail kept: %v", err)
	}
	if row, _ := store.GetAsset(c.app.db, testAssetID); row.Thumb {
		t.Fatal("the file still lists a thumbnail")
	}
}

func TestAThumbnailTheStoreCouldNotDeleteIsDeletedLater(t *testing.T) {
	c := newAssetClient(t, 1<<20)
	bucket := &bucketStore{Store: c.app.assets.store}
	c.app.assets.store = bucket
	c.push(createAsset(testAssetID, 1))
	c.upload(0, "x")
	c.putThumb(jpegThumb)
	replaced := c.thumbPath()
	bucket.failDeletes = true
	if response := c.putThumb(jpegThumb + " again"); response.Code != http.StatusNoContent {
		t.Fatalf("replacement = %d", response.Code)
	}
	// Encryption does not start while a plaintext thumbnail is still stored.
	plain := c.thumbPath()
	if response := c.startEncryption(); response.Code != http.StatusInternalServerError {
		t.Fatalf("start = %d: %s", response.Code, response.Body.String())
	}
	bucket.failDeletes = false
	if err := c.app.sweepAssets(context.Background(), time.Now()); err != nil {
		t.Fatal(err)
	}
	for _, path := range []string{replaced, plain} {
		if _, err := os.Stat(path); !os.IsNotExist(err) {
			t.Fatalf("thumbnail kept: %v", err)
		}
	}
	if left, err := store.DroppedBlobs(c.app.db); err != nil || len(left) != 0 {
		t.Fatalf("still to delete: %v, %v", left, err)
	}
}
