package server

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"time"

	"vylk/internal/asset"
	"vylk/internal/httpx"
	"vylk/internal/store"
)

// Turning on encryption seals every file in the browser. Each sealed copy arrives here,
// is checked against the digest the browser computed, and replaces the plaintext file when
// the notes switch over.
const (
	vaultAssetMetaHeader   = "Vylk-Asset-Meta"
	vaultAssetDigestHeader = "Vylk-Content-Sha256"
)

// sealingFiles reports whether encryption setup has started. Requests that write are
// already refused then; this covers the background sweep.
func (a *app) sealingFiles() bool {
	config, err := store.GetVaultConfig(a.db)
	return err == nil && config != nil && config.Mode == store.VaultPreparing
}

func (a *app) sealingConfig(w http.ResponseWriter) (*store.VaultConfig, bool) {
	if !a.requireAssets(w) {
		return nil, false
	}
	config, err := store.GetVaultConfig(a.db)
	if err != nil || config == nil || config.Mode != store.VaultPreparing || !config.BackupReady {
		httpx.WriteAPIError(w, http.StatusConflict, "vault_migration_not_ready", "vault migration is not ready")
		return nil, false
	}
	return config, true
}

func (a *app) handleVaultMigrationAssetsNext(w http.ResponseWriter, r *http.Request) {
	if _, ok := a.sealingConfig(w); !ok {
		return
	}
	rows, err := store.AssetsToSeal(a.db, r.URL.Query().Get("after"), 100)
	if err != nil {
		httpx.WriteAPIError(w, http.StatusInternalServerError, "vault_migration_list_failed", "could not list remaining files")
		return
	}
	items := make([]map[string]any, 0, len(rows))
	for _, row := range rows {
		items = append(items, map[string]any{"id": row.ID, "size": row.Size, "meta": row.Meta})
	}
	httpx.WriteJSON(w, items)
}

func (a *app) handleVaultMigrationAssetStage(w http.ResponseWriter, r *http.Request) {
	config, ok := a.sealingConfig(w)
	if !ok {
		return
	}
	row, ok := a.loadAsset(w, r)
	if !ok {
		return
	}
	if row.State != store.AssetReady {
		httpx.WriteAPIError(w, http.StatusConflict, "asset_not_ready", "this file has not finished uploading")
		return
	}
	meta := json.RawMessage(r.Header.Get(vaultAssetMetaHeader))
	digest, err := hex.DecodeString(r.Header.Get(vaultAssetDigestHeader))
	sealed := asset.SealedSize(row.Size)
	if !validVaultEnvelope(meta) || err != nil || len(digest) != sha256.Size {
		httpx.WriteAPIError(w, http.StatusBadRequest, "invalid_encrypted_asset", "invalid encrypted file")
		return
	}
	release, ok := a.assets.claim(row.ID)
	if !ok {
		httpx.WriteAPIError(w, http.StatusConflict, "upload_in_progress", "this file is already uploading")
		return
	}
	defer release()

	// A copy cut off earlier starts over.
	if err := a.assets.sealing.Remove(row.ID); err != nil {
		httpx.WriteAPIError(w, http.StatusInternalServerError, "vault_stage_failed", "could not prepare the encrypted file")
		return
	}
	controller := http.NewResponseController(w)
	extend := func() { _ = controller.SetReadDeadline(time.Now().Add(assetIdleTimeout)) }
	extend()
	hash := sha256.New()
	written, err := a.assets.sealing.Write(row.ID, 0, sealed, io.TeeReader(r.Body, hash), extend)
	_ = controller.SetWriteDeadline(time.Now().Add(assetIdleTimeout))
	defer func() { _ = a.assets.sealing.Remove(row.ID) }()
	switch {
	case errors.Is(err, asset.ErrDiskFull):
		httpx.WriteAPIError(w, http.StatusInsufficientStorage, "server_disk_full", "the server is out of disk space")
		return
	case err != nil || written != sealed:
		httpx.WriteAPIError(w, http.StatusBadRequest, "upload_interrupted", "the upload was interrupted")
		return
	case !hmac.Equal(hash.Sum(nil), digest):
		httpx.WriteAPIError(w, http.StatusConflict, "vault_asset_digest_mismatch", "the encrypted file changed on its way")
		return
	}
	key, err := asset.NewID()
	if err == nil {
		err = a.assets.store.Put(r.Context(), key, a.assets.sealing.Path(row.ID))
	}
	if err != nil {
		httpx.WriteAPIError(w, http.StatusInternalServerError, "vault_stage_failed", "could not store the encrypted file")
		return
	}
	if err := a.assets.sealing.Remove(row.ID); err != nil {
		log.Printf("remove sealed copy %s: %v", row.ID, err)
	}
	replaced, err := store.StageSealedAsset(a.db, row.ID, key, sealed, meta, config.Epoch)
	if err != nil {
		a.deleteBlob(key)
		httpx.WriteAPIError(w, http.StatusConflict, "vault_stage_failed", "could not record the encrypted file")
		return
	}
	if replaced != "" {
		a.deleteBlob(replaced)
	}
	httpx.WriteJSON(w, map[string]any{"ok": true})
}

// deleteBlob removes an object nothing points at; a failure only leaves an orphan.
func (a *app) deleteBlob(key string) {
	if err := a.assets.store.Delete(context.Background(), key); err != nil {
		log.Printf("delete file %s: %v", key, err)
	}
}

// refuseUnfinishedUploads writes the refusal when an upload is still unfinished: its
// plaintext bytes sit in staging, where they can't be sealed.
func (a *app) refuseUnfinishedUploads(w http.ResponseWriter) bool {
	count, err := store.UnfinishedAssetCount(a.db)
	if err != nil {
		httpx.WriteAPIError(w, http.StatusInternalServerError, "vault_status_failed", "could not check uploads")
		return false
	}
	if count > 0 {
		httpx.WriteJSONStatus(w, http.StatusConflict, map[string]any{
			"code": "uploads_unfinished", "count": count,
			"error": fmt.Sprintf("Finish or remove %d %s first.", count, plural(count, "upload")),
		})
		return false
	}
	return true
}

// removePlaintextFiles deletes the plaintext copies the switch-over replaced. A restart
// repeats it, and deleting a missing object succeeds.
func (a *app) removePlaintextFiles() error {
	if a.assets == nil {
		return nil
	}
	keys, err := store.ReplacedAssetBlobs(a.db)
	if err != nil {
		return err
	}
	for _, key := range keys {
		if err := a.assets.store.Delete(context.Background(), key); err != nil {
			return err
		}
	}
	return a.assets.sealing.Sweep(time.Now(), func(string) bool { return false })
}

func plural(count int64, word string) string {
	if count == 1 {
		return word
	}
	return word + "s"
}
