package server

import (
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"vylk/internal/auth"
	notepkg "vylk/internal/note"
	"vylk/internal/store"
)

func (c *assetClient) startEncryption() *httptest.ResponseRecorder {
	c.t.Helper()
	id := base64.RawURLEncoding.EncodeToString(make([]byte, 16))
	proof := base64.RawURLEncoding.EncodeToString(make([]byte, 32))
	body, _ := json.Marshal(vaultMigrationStart{OldPassword: "secret", VaultID: id, KDFSalt: id,
		KDFMemoryKiB: 19 * 1024, KDFIterations: 2, AuthProof: proof, RecoveryProof: proof,
		WrappedKey: vaultTestEnvelope(), WrappedRecoveryKey: vaultTestEnvelope()})
	return c.do(http.MethodPost, "/api/vault/migration/start", string(body), nil)
}

func (c *assetClient) stageMeta(id, meta string) *httptest.ResponseRecorder {
	c.t.Helper()
	return c.do(http.MethodPost, "/api/vault/migration/assets", `{"files":[{"id":"`+id+`","meta":`+meta+`}]}`, nil)
}

// signInToVault replaces the session that turning on encryption ended.
func (c *assetClient) signInToVault() {
	c.t.Helper()
	token, err := c.app.sessions.CreateDevice("", "Test browser")
	if err != nil {
		c.t.Fatal(err)
	}
	c.token, c.encrypted = token, true
}

// encrypt turns encryption on for one file, which keeps its plaintext bytes.
func (c *assetClient) encrypt() {
	c.t.Helper()
	if response := c.startEncryption(); response.Code != http.StatusOK {
		c.t.Fatalf("start = %d: %s", response.Code, response.Body.String())
	}
	if response := c.stageMeta(testAssetID, string(vaultTestEnvelope())); response.Code != http.StatusOK {
		c.t.Fatalf("stage file = %d: %s", response.Code, response.Body.String())
	}
	c.stageNotes()
	if response := c.do(http.MethodPost, "/api/vault/migration/commit", "{}", nil); response.Code != http.StatusOK {
		c.t.Fatalf("commit = %d: %s", response.Code, response.Body.String())
	}
	c.signInToVault()
}

func (c *assetClient) stageNotes() {
	c.t.Helper()
	response := c.do(http.MethodGet, "/api/vault/migration/next", "", nil)
	var notes []struct {
		ID       string `json:"id"`
		Revision int64  `json:"revision"`
	}
	if err := json.Unmarshal(response.Body.Bytes(), &notes); err != nil || len(notes) == 0 {
		c.t.Fatalf("next notes = %d: %s", response.Code, response.Body.String())
	}
	for _, note := range notes {
		stage, _ := json.Marshal(vaultStagedRequest{ID: note.ID, Revision: note.Revision,
			Summary: vaultTestMaxSummary(c.t), Body: vaultTestEnvelope()})
		if response := c.do(http.MethodPost, "/api/vault/migration/stage", string(stage), nil); response.Code != http.StatusOK {
			c.t.Fatalf("stage = %d: %s", response.Code, response.Body.String())
		}
		verify, _ := json.Marshal(map[string]any{"id": note.ID, "body_hash": notepkg.ContentHash(vaultTestEnvelope())})
		if response := c.do(http.MethodPost, "/api/vault/migration/verify", string(verify), nil); response.Code != http.StatusOK {
			c.t.Fatalf("verify = %d: %s", response.Code, response.Body.String())
		}
	}
}

func TestTurningOnEncryptionEncryptsFileDetailsAndKeepsTheBytes(t *testing.T) {
	c := newAssetClient(t, 1<<20)
	c.push(createAsset(testAssetID, 9), saveNote("note-a", 0, testAssetID))
	c.upload(0, "plaintext")
	blob, before := c.blobPath(), assetSequence(t, c, testAssetID)

	if response := c.startEncryption(); response.Code != http.StatusOK {
		t.Fatalf("start = %d: %s", response.Code, response.Body.String())
	}
	if response := c.do(http.MethodDelete, "/api/assets/"+testAssetID, "", nil); response.Code != http.StatusLocked {
		t.Fatalf("delete during setup = %d: %s", response.Code, response.Body.String())
	}
	next := c.do(http.MethodGet, "/api/vault/migration/assets/next", "", nil)
	if next.Code != http.StatusOK || !strings.Contains(next.Body.String(), `"id":"`+testAssetID+`"`) ||
		!strings.Contains(next.Body.String(), `"name":"photo.png"`) {
		t.Fatalf("files left = %d: %s", next.Code, next.Body.String())
	}
	if response := c.stageMeta(testAssetID, `{"name":"photo.png"}`); response.Code != http.StatusBadRequest {
		t.Fatalf("plain details = %d: %s", response.Code, response.Body.String())
	}
	if response := c.stageMeta("nope", string(vaultTestEnvelope())); response.Code != http.StatusBadRequest {
		t.Fatalf("bad id = %d: %s", response.Code, response.Body.String())
	}

	c.stageNotes()
	commit := c.do(http.MethodPost, "/api/vault/migration/commit", "{}", nil)
	if commit.Code != http.StatusConflict || !strings.Contains(commit.Body.String(), "some file names are not encrypted") {
		t.Fatalf("commit before files = %d: %s", commit.Code, commit.Body.String())
	}
	meta := string(vaultTestEnvelope())
	// A retry replaces what was staged.
	for _, staged := range []string{strings.Replace(meta, "A", "B", 1), meta} {
		if response := c.stageMeta(testAssetID, staged); response.Code != http.StatusOK {
			t.Fatalf("stage = %d: %s", response.Code, response.Body.String())
		}
	}
	status := c.do(http.MethodGet, "/api/vault/migration/status", "", nil)
	if !strings.Contains(status.Body.String(), `"staged_files":1`) || !strings.Contains(status.Body.String(), `"source_files":1`) {
		t.Fatalf("status = %s", status.Body.String())
	}
	if next := c.do(http.MethodGet, "/api/vault/migration/assets/next", "", nil); strings.TrimSpace(next.Body.String()) != "[]" {
		t.Fatalf("files left = %s", next.Body.String())
	}
	if commit := c.do(http.MethodPost, "/api/vault/migration/commit", "{}", nil); commit.Code != http.StatusOK {
		t.Fatalf("commit = %d: %s", commit.Code, commit.Body.String())
	}

	c.signInToVault()
	page := c.list(before)
	if len(page.Assets) != 1 {
		t.Fatalf("files changed by encryption = %+v", page)
	}
	row := page.Assets[0]
	if row.Epoch != 1 || !row.Plain || row.Size != 9 || string(row.Meta) != meta || c.blobPath() != blob {
		t.Fatalf("file after commit = %+v", row)
	}
	if stored, err := os.ReadFile(blob); err != nil || string(stored) != "plaintext" {
		t.Fatalf("stored blob = %q, %v", stored, err)
	}
	var staged int
	if err := c.app.db.QueryRow("SELECT COUNT(*) FROM vault_staged_assets").Scan(&staged); err != nil || staged != 0 {
		t.Fatalf("staged rows = %d, %v", staged, err)
	}
}

func TestEncryptionWaitsForUnfinishedUploads(t *testing.T) {
	c := newAssetClient(t, 1<<20)
	c.push(createAsset(testAssetID, 9))
	c.upload(0, "plain")
	response := c.startEncryption()
	if response.Code != http.StatusConflict || !strings.Contains(response.Body.String(), "Finish or remove 1 upload first.") {
		t.Fatalf("start with an upload = %d: %s", response.Code, response.Body.String())
	}
	if config, err := store.GetVaultConfig(c.app.db); err != nil || config != nil {
		t.Fatalf("vault config = %+v, %v", config, err)
	}
	c.upload(5, "text")
	if response := c.startEncryption(); response.Code != http.StatusOK {
		t.Fatalf("start after the upload = %d: %s", response.Code, response.Body.String())
	}
}

func TestSweepLeavesFilesAloneWhileEncryptionIsTurnedOn(t *testing.T) {
	c := newAssetClient(t, 1<<20)
	c.push(createAsset(testAssetID, 1))
	c.upload(0, "x")
	if _, err := c.app.db.Exec("UPDATE assets SET delete_after = '2000-01-01T00:00:00Z'"); err != nil {
		t.Fatal(err)
	}
	if response := c.startEncryption(); response.Code != http.StatusOK {
		t.Fatalf("start = %d: %s", response.Code, response.Body.String())
	}
	if err := c.app.sweepAssets(t.Context(), time.Now()); err != nil {
		t.Fatal(err)
	}
	if row, err := store.GetAsset(c.app.db, testAssetID); err != nil || row.State != store.AssetReady {
		t.Fatalf("row = %+v, %v", row, err)
	}
}

// resetVaultWithFile stores one file in an encrypted vault, then resets the vault.
func resetVaultWithFile(t *testing.T) (*assetClient, string) {
	t.Helper()
	c := newAssetClient(t, 1<<20)
	c.push(createAsset(testAssetID, 1), saveNote("note-a", 0, testAssetID))
	c.upload(0, "x")
	blob := c.blobPath()
	id := base64.RawURLEncoding.EncodeToString(bytesOf(1, 16))
	proof := base64.RawURLEncoding.EncodeToString(bytesOf(4, 32))
	if _, err := c.app.db.Exec(`INSERT INTO vault_config
		(id, mode, vault_id, kdf_salt, kdf_memory_kib, kdf_iterations, auth_hash, recovery_hash,
		wrapped_key, wrapped_recovery_key, epoch) VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`,
		store.VaultReady, id, id, 19*1024, 2, vaultProofHash([]byte("old")),
		vaultProofHash([]byte("old-recovery")), string(vaultTestEnvelope()), string(vaultTestEnvelope())); err != nil {
		t.Fatal(err)
	}
	limiter, err := auth.NewRateLimiter(c.app.db, false)
	if err != nil {
		t.Fatal(err)
	}
	c.app.rl = limiter
	request := vaultResetRequest{Password: "secret", VaultID: base64.RawURLEncoding.EncodeToString(bytesOf(2, 16)),
		KDFSalt: id, KDFMemoryKiB: 19 * 1024, KDFIterations: 2, AuthProof: proof, RecoveryProof: proof,
		WrappedKey: vaultTestEnvelope(), WrappedRecoveryKey: vaultTestEnvelope()}
	if w := vaultTestRequest(t, http.MethodPost, "/api/vault/reset", request, c.app.handleVaultReset); w.Code != http.StatusOK {
		t.Fatalf("reset = %d: %s", w.Code, w.Body.String())
	}
	return c, blob
}

func TestResettingTheVaultKeepsItsFilesUntilTheArchiveExpires(t *testing.T) {
	c, blob := resetVaultWithFile(t)
	for _, table := range []string{"assets", "asset_refs", "asset_changes"} {
		var count int
		if err := c.app.db.QueryRow("SELECT COUNT(*) FROM " + table).Scan(&count); err != nil || count != 0 {
			t.Fatalf("%s rows = %d, %v", table, count, err)
		}
	}
	if err := c.app.cleanupVaultArchives(time.Now()); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(blob); err != nil {
		t.Fatalf("archived blob gone early: %v", err)
	}
	if err := c.app.cleanupVaultArchives(time.Now().Add(vaultArchiveRetention + time.Hour)); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(blob); !os.IsNotExist(err) {
		t.Fatalf("blob kept after the archive expired: %v", err)
	}
	if archives, _ := filepath.Glob(filepath.Join(c.app.notesDir, ".vylk-vault-archives", "archive-*")); len(archives) != 0 {
		t.Fatalf("archives = %v", archives)
	}
}

func TestStorageListsTheOldVaultsFilesAndDeletesThemEarly(t *testing.T) {
	c, blob := resetVaultWithFile(t)
	archived := func() *archivedAssets {
		var list struct {
			Archived *archivedAssets `json:"archived"`
		}
		w := vaultTestRequest(t, http.MethodGet, "/api/assets", nil, c.app.handleListAssets)
		if err := json.Unmarshal(w.Body.Bytes(), &list); err != nil {
			t.Fatal(err)
		}
		return list.Archived
	}
	got := archived()
	if got == nil || got.Files != 1 || got.Bytes != 1 {
		t.Fatalf("archived = %+v", got)
	}
	expires, err := time.Parse(time.RFC3339, got.ExpiresAt)
	if err != nil || time.Until(expires) < vaultArchiveRetention-time.Hour {
		t.Fatalf("expires_at = %q", got.ExpiresAt)
	}

	if w := vaultTestRequest(t, http.MethodDelete, "/api/assets/archived", nil, c.app.handleDeleteArchivedAssets); w.Code != http.StatusNoContent {
		t.Fatalf("delete = %d: %s", w.Code, w.Body.String())
	}
	if _, err := os.Stat(blob); !os.IsNotExist(err) {
		t.Fatalf("blob kept: %v", err)
	}
	if got := archived(); got != nil {
		t.Fatalf("archived after delete = %+v", got)
	}
	// The old notes stay archived until it expires.
	if archives, _ := filepath.Glob(filepath.Join(c.app.notesDir, ".vylk-vault-archives", "archive-*", "vault.db")); len(archives) != 1 {
		t.Fatalf("archives = %v", archives)
	}
}
