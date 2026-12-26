package server

import (
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"vylk/internal/asset"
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

func (c *assetClient) sealFile(sealed string, digest []byte, meta string) *httptest.ResponseRecorder {
	c.t.Helper()
	return c.do(http.MethodPut, "/api/vault/migration/assets/"+testAssetID, sealed, map[string]string{
		vaultAssetMetaHeader:   meta,
		vaultAssetDigestHeader: hex.EncodeToString(digest),
	})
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

func TestTurningOnEncryptionSwapsEachFileForItsSealedCopy(t *testing.T) {
	c := newAssetClient(t, 1<<20)
	c.push(createAsset(testAssetID, 9), saveNote("note-a", 0, testAssetID))
	c.upload(0, "plaintext")
	plaintext := c.blobPath()

	if response := c.startEncryption(); response.Code != http.StatusOK {
		t.Fatalf("start = %d: %s", response.Code, response.Body.String())
	}
	if response := c.do(http.MethodDelete, "/api/assets/"+testAssetID, "", nil); response.Code != http.StatusLocked {
		t.Fatalf("delete while sealing = %d: %s", response.Code, response.Body.String())
	}
	next := c.do(http.MethodGet, "/api/vault/migration/assets/next", "", nil)
	if next.Code != http.StatusOK || !strings.Contains(next.Body.String(), `"id":"`+testAssetID+`"`) ||
		!strings.Contains(next.Body.String(), `"name":"photo.png"`) {
		t.Fatalf("files to seal = %d: %s", next.Code, next.Body.String())
	}

	sealed := strings.Repeat("s", int(asset.SealedSize(9)))
	digest := sha256.Sum256([]byte(sealed))
	meta := string(vaultTestEnvelope())
	for name, response := range map[string]*httptest.ResponseRecorder{
		"short":      c.sealFile(sealed[1:], digest[:], meta),
		"plain meta": c.sealFile(sealed, digest[:], `{"name":"photo.png"}`),
	} {
		if response.Code != http.StatusBadRequest {
			t.Fatalf("%s = %d: %s", name, response.Code, response.Body.String())
		}
	}
	wrong := sha256.Sum256([]byte("other"))
	if response := c.sealFile(sealed, wrong[:], meta); response.Code != http.StatusConflict {
		t.Fatalf("wrong digest = %d: %s", response.Code, response.Body.String())
	}

	c.stageNotes()
	commit := c.do(http.MethodPost, "/api/vault/migration/commit", "{}", nil)
	if commit.Code != http.StatusConflict || !strings.Contains(commit.Body.String(), "some files are not encrypted") {
		t.Fatalf("commit before files = %d: %s", commit.Code, commit.Body.String())
	}
	// A retry replaces the earlier sealed copy.
	for range 2 {
		if response := c.sealFile(sealed, digest[:], meta); response.Code != http.StatusOK {
			t.Fatalf("seal = %d: %s", response.Code, response.Body.String())
		}
	}
	status := c.do(http.MethodGet, "/api/vault/migration/status", "", nil)
	if !strings.Contains(status.Body.String(), `"sealed_files":1`) || !strings.Contains(status.Body.String(), `"source_files":1`) {
		t.Fatalf("status = %s", status.Body.String())
	}
	if next := c.do(http.MethodGet, "/api/vault/migration/assets/next", "", nil); strings.TrimSpace(next.Body.String()) != "[]" {
		t.Fatalf("files left = %s", next.Body.String())
	}
	if commit := c.do(http.MethodPost, "/api/vault/migration/commit", "{}", nil); commit.Code != http.StatusOK {
		t.Fatalf("commit = %d: %s", commit.Code, commit.Body.String())
	}

	row, err := store.GetAsset(c.app.db, testAssetID)
	if err != nil || row.Epoch != 1 || row.Size != asset.SealedSize(9) || string(row.Meta) != meta {
		t.Fatalf("row after commit = %+v, %v", row, err)
	}
	if stored, err := os.ReadFile(c.blobPath()); err != nil || string(stored) != sealed {
		t.Fatalf("stored blob = %q, %v", stored, err)
	}
	if _, err := os.Stat(plaintext); !os.IsNotExist(err) {
		t.Fatalf("plaintext blob remains: %v", err)
	}
	// Only the sealed copy remains: the replaced first copy went too.
	blobs, _ := filepath.Glob(filepath.Join(c.app.assets.dir, "??", "*"))
	if len(blobs) != 1 {
		t.Fatalf("blobs on disk = %v", blobs)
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
