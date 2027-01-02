package server

import (
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"

	"vylk/internal/store"
)

// lateBody runs a step once the server has started to read the request.
type lateBody struct {
	io.Reader
	before func()
}

func (b *lateBody) Read(p []byte) (int, error) {
	if b.before != nil {
		before := b.before
		b.before = nil
		before()
	}
	return b.Reader.Read(p)
}

func (c *assetClient) doLate(path, body string, before func()) *httptest.ResponseRecorder {
	request := httptest.NewRequest(http.MethodPut, path, &lateBody{strings.NewReader(body), before})
	request.AddCookie(&http.Cookie{Name: "session", Value: c.token})
	if strings.HasSuffix(path, "/thumb") {
		request.Header.Set("Content-Type", "image/jpeg")
	} else {
		request.Header.Set("Content-Type", "application/json")
	}
	response := httptest.NewRecorder()
	c.handler.ServeHTTP(response, request)
	return response
}

func TestPlaintextStillArrivingWhenEncryptionTurnsOnIsNotStored(t *testing.T) {
	for name, request := range map[string]struct {
		path, body string
		status     int
	}{
		"tag":       {"/api/tag-settings/tag-1", `{"name":"work","color":"blue"}`, http.StatusUpgradeRequired},
		"thumbnail": {"/api/assets/" + testAssetID + "/thumb", jpegThumb, http.StatusConflict},
	} {
		t.Run(name, func(t *testing.T) {
			c := newAssetClient(t, 1<<20)
			c.push(createAsset(testAssetID, 1), saveNote("note-a", 0, testAssetID))
			c.upload(0, "x")
			if response := c.doLate(request.path, request.body, c.encrypt); response.Code != request.status {
				t.Fatalf("late write = %d: %s", response.Code, response.Body.String())
			}
			if tags, err := store.TagSettings(c.app.db); err != nil || len(tags) != 0 {
				t.Fatalf("tags after encryption = %+v, %v", tags, err)
			}
			if blobs := c.blobs(); len(blobs) != 1 {
				t.Fatalf("stored files = %v, want only the file itself", blobs)
			}
		})
	}
}

func TestEncryptionIsNotReadyWhileReadableTextIsLeftInTheLog(t *testing.T) {
	c := newAssetClient(t, 1<<20)
	c.push(createAsset(testAssetID, 1), saveNote("note-a", 0, testAssetID))
	c.upload(0, "x")
	var number int
	var name, path string
	if err := c.app.db.QueryRow("PRAGMA database_list").Scan(&number, &name, &path); err != nil {
		t.Fatal(err)
	}
	if _, err := c.app.db.Exec("PRAGMA busy_timeout=50"); err != nil {
		t.Fatal(err)
	}
	inLog := func() bool {
		log, err := os.ReadFile(path + "-wal")
		if err != nil && !os.IsNotExist(err) {
			t.Fatal(err)
		}
		return strings.Contains(string(log), "photo.png")
	}

	other, err := openDB(path)
	if err != nil {
		t.Fatal(err)
	}
	defer other.Close()
	reader, err := other.Begin()
	if err != nil {
		t.Fatal(err)
	}
	defer reader.Rollback()
	var notes int
	if err := reader.QueryRow("SELECT COUNT(*) FROM notes").Scan(&notes); err != nil {
		t.Fatal(err)
	}

	if response := c.startEncryption(); response.Code != http.StatusOK {
		t.Fatalf("start = %d: %s", response.Code, response.Body.String())
	}
	c.stageMeta(testAssetID, string(vaultTestEnvelope()))
	c.stageNotes()
	wantCode(t, "commit", c.do(http.MethodPost, "/api/vault/migration/commit", "{}", nil),
		http.StatusInternalServerError, "vault_cleanup_pending")
	mode := func() string {
		config, err := store.GetVaultConfig(c.app.db)
		if err != nil {
			t.Fatal(err)
		}
		return config.Mode
	}
	if mode() != store.VaultCleaning || !inLog() {
		t.Fatalf("mode = %s, readable text in the log = %v", mode(), inLog())
	}

	if err := reader.Rollback(); err != nil {
		t.Fatal(err)
	}
	if err := c.app.resumeVaultCleanup(); err != nil {
		t.Fatal(err)
	}
	if mode() != store.VaultReady || inLog() {
		t.Fatalf("mode = %s, readable text in the log = %v", mode(), inLog())
	}
}
