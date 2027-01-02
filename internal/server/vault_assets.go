package server

import (
	"database/sql"
	"errors"
	"fmt"
	"net/http"

	"vylk/internal/asset"
	"vylk/internal/httpx"
	"vylk/internal/store"
)

// Turning on encryption encrypts every file's details, its name among them. The bytes stay as
// they are, marked as not encrypted, until the reader encrypts the file (asset_copies.go).

// convertingFiles reports whether encryption setup has started. Requests that write are
// already refused then; this covers the background sweep.
func (a *app) convertingFiles() bool {
	config, err := store.GetVaultConfig(a.db)
	return err == nil && config != nil && config.Mode == store.VaultPreparing
}

func (a *app) requireConvertingFiles(w http.ResponseWriter) bool {
	if !a.requireAssets(w) {
		return false
	}
	config, err := store.GetVaultConfig(a.db)
	if err != nil || config == nil || config.Mode != store.VaultPreparing || !config.BackupReady {
		httpx.WriteAPIError(w, http.StatusConflict, "vault_migration_not_ready", "vault migration is not ready")
		return false
	}
	return true
}

func (a *app) handleVaultMigrationAssetsNext(w http.ResponseWriter, _ *http.Request) {
	if !a.requireConvertingFiles(w) {
		return
	}
	rows, err := store.AssetsWithPlainMeta(a.db, 100)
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

func (a *app) handleVaultMigrationAssetsStage(w http.ResponseWriter, r *http.Request) {
	if !a.requireConvertingFiles(w) {
		return
	}
	var request struct {
		Files []store.StagedAssetMeta `json:"files"`
	}
	if !httpx.DecodeJSON(w, r, &request, 8<<20) {
		return
	}
	if len(request.Files) == 0 {
		httpx.WriteAPIError(w, 400, "invalid_encrypted_asset", "missing encrypted file details")
		return
	}
	seen := make(map[string]bool, len(request.Files))
	for _, file := range request.Files {
		if seen[file.ID] || !asset.ValidID(file.ID) || !validAssetEnvelope(file.Meta) {
			httpx.WriteAPIError(w, http.StatusBadRequest, "invalid_encrypted_asset", "invalid encrypted file details")
			return
		}
		seen[file.ID] = true
	}
	if err := store.StageAssetMeta(a.db, request.Files); errors.Is(err, sql.ErrNoRows) {
		httpx.WriteAPIError(w, 404, "asset_not_found", "file not found")
		return
	} else if err != nil {
		httpx.WriteAPIError(w, http.StatusInternalServerError, "vault_stage_failed", "could not record the encrypted file details")
		return
	}
	httpx.WriteJSON(w, map[string]any{"ok": true})
}

// refuseUnfinishedUploads writes the refusal when an upload is still unfinished: the device
// sending it holds plaintext details that setup could not encrypt.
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

func plural(count int64, word string) string {
	if count == 1 {
		return word
	}
	return word + "s"
}
