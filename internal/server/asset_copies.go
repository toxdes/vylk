package server

import (
	"database/sql"
	"encoding/json"
	"errors"
	"log"
	"net/http"
	"time"

	"vylk/internal/asset"
	"vylk/internal/httpx"
	"vylk/internal/store"
)

// Encrypting a file that was added before encryption: the browser asks for a copy, uploads it
// like any file, reads it back to check it, and then has it take the file's place.

// handleStartAssetCopy answers with the copy to upload. Asking again returns the same one, so
// any device can go on with it.
func (a *app) handleStartAssetCopy(w http.ResponseWriter, r *http.Request) {
	row, ok := a.loadAsset(w, r)
	if !ok {
		return
	}
	id, err := asset.NewID()
	var key string
	if err == nil {
		key, err = asset.NewID()
	}
	if err != nil {
		httpx.WriteAPIError(w, http.StatusInternalServerError, "encrypt_asset_failed", "could not start encrypting the file")
		return
	}
	held, err := store.StartAssetCopy(a.db, row.ID, store.Asset{ID: id, BlobKey: key, Size: asset.SealedSize(row.Size)},
		time.Now().UTC().Format(time.RFC3339))
	if err != nil {
		writeCopyError(w, err)
		return
	}
	httpx.WriteJSON(w, map[string]any{"id": held.ID, "size": held.Size, "state": held.State})
}

func (a *app) handleDeleteAssetCopy(w http.ResponseWriter, r *http.Request) {
	if !a.requireAssets(w) {
		return
	}
	id := r.PathValue("id")
	if !asset.ValidID(id) {
		httpx.WriteAPIError(w, 400, "invalid_asset_id", "invalid file id")
		return
	}
	row, err := store.AssetCopy(a.db, id)
	if errors.Is(err, sql.ErrNoRows) {
		w.WriteHeader(http.StatusNoContent)
		return
	}
	if err != nil {
		writeCopyError(w, err)
		return
	}
	release, ok := a.assets.claim(row.ID)
	if !ok {
		httpx.WriteAPIError(w, http.StatusConflict, "upload_in_progress", "this file is still uploading")
		return
	}
	defer release()
	// Read again under the claim: its last bytes may have just arrived.
	if row, err = store.GetAsset(a.db, row.ID); err == nil {
		row, err = store.BeginAssetDelete(a.db, row.ID, row.Sequence)
	}
	if err == nil {
		err = a.finishAssetDelete(r.Context(), row)
	}
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		writeCopyError(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

type assetCopyCommit struct {
	Copy     string          `json:"copy"`
	Meta     json.RawMessage `json:"meta"`
	Sequence int64           `json:"sequence"`
}

func (a *app) handleCommitAssetCopy(w http.ResponseWriter, r *http.Request) {
	var request assetCopyCommit
	if !httpx.DecodeJSON(w, r, &request, 1<<20) {
		return
	}
	if !asset.ValidID(request.Copy) || request.Copy == r.PathValue("id") {
		writeCopyError(w, store.ErrAssetNotReady)
		return
	}
	if request.Sequence < 1 || !validAssetEnvelope(request.Meta) {
		httpx.WriteAPIError(w, http.StatusBadRequest, "invalid_encrypted_asset", "invalid encrypted file details")
		return
	}
	row, release, ok := a.claimAsset(w, r, "this file is in use")
	if !ok {
		return
	}
	defer release()
	replaced, err := store.CommitAssetCopy(a.db, row.ID, request.Copy, request.Meta, request.Sequence)
	if err != nil {
		writeCopyError(w, err)
		return
	}
	// The file is encrypted now, whatever happens here: the sweep retries a failed delete.
	if err := a.finishAssetDelete(r.Context(), replaced); err != nil {
		log.Printf("delete plaintext of %s: %v", row.ID, err)
		a.publishChange("assets")
		httpx.WriteJSONStatus(w, http.StatusAccepted, map[string]any{"original": "pending"})
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func writeCopyError(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, sql.ErrNoRows):
		httpx.WriteAPIError(w, http.StatusNotFound, "asset_not_found", "file not found")
	case errors.Is(err, store.ErrAssetNotPlain):
		httpx.WriteAPIError(w, http.StatusConflict, "asset_already_encrypted", "this file is already encrypted")
	case errors.Is(err, store.ErrAssetNotReady):
		httpx.WriteAPIError(w, http.StatusConflict, "asset_copy_not_ready", "the encrypted copy is not complete")
	case errors.Is(err, store.ErrAssetChanged):
		httpx.WriteAPIError(w, http.StatusConflict, "asset_changed", "the file changed")
	default:
		log.Printf("encrypt asset: %v", err)
		httpx.WriteAPIError(w, http.StatusInternalServerError, "encrypt_asset_failed", "could not encrypt the file")
	}
}
