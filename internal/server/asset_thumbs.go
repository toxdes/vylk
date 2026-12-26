package server

import (
	"bytes"
	"errors"
	"io"
	"log"
	"net/http"
	"os"
	"path/filepath"

	"vylk/internal/asset"
	"vylk/internal/httpx"
	"vylk/internal/store"
)

// maxThumbSize bounds a stored thumbnail: a small JPEG, sealed in a vault.
const maxThumbSize = 512 << 10

// A thumbnail lets lists show an image without downloading it. It is derived data, so any
// device with the image can make it again, and encrypting a vault drops the plaintext ones.
func (a *app) handleAssetThumbUpload(w http.ResponseWriter, r *http.Request) {
	row, ok := a.loadAsset(w, r)
	if !ok {
		return
	}
	data, err := io.ReadAll(http.MaxBytesReader(w, r.Body, maxThumbSize))
	if err != nil {
		httpx.WriteAPIError(w, http.StatusRequestEntityTooLarge, "thumbnail_too_large", "the thumbnail is too large")
		return
	}
	// Sealed thumbnails start like sealed files; plain ones must be JPEG.
	prefix := []byte("\xff\xd8\xff")
	if row.Epoch > 0 {
		prefix = []byte(asset.Magic)
	}
	if !bytes.HasPrefix(data, prefix) {
		httpx.WriteAPIError(w, http.StatusBadRequest, "invalid_thumbnail", "the thumbnail is not in the expected format")
		return
	}
	temp, err := os.CreateTemp(filepath.Join(a.assets.dir, ".staging"), "thumb-")
	if err == nil {
		_, err = temp.Write(data)
		if closeErr := temp.Close(); err == nil {
			err = closeErr
		}
		defer os.Remove(temp.Name())
	}
	key, idErr := asset.NewID()
	if err == nil {
		err = idErr
	}
	if err == nil {
		err = a.assets.store.Put(r.Context(), key, temp.Name())
	}
	if err != nil {
		httpx.WriteAPIError(w, http.StatusInternalServerError, "store_thumbnail_failed", "could not store the thumbnail")
		return
	}
	replaced, err := store.SetAssetThumb(a.db, row.ID, key)
	if err != nil {
		a.deleteBlob(key)
		if errors.Is(err, store.ErrAssetNotReady) {
			httpx.WriteAPIError(w, http.StatusConflict, "asset_not_ready", "this file has not finished uploading")
			return
		}
		httpx.WriteAPIError(w, http.StatusInternalServerError, "store_thumbnail_failed", "could not store the thumbnail")
		return
	}
	if replaced != "" {
		a.deleteBlob(replaced)
	}
	a.publishChange("assets")
	w.WriteHeader(http.StatusNoContent)
}

func (a *app) handleAssetThumbDownload(w http.ResponseWriter, r *http.Request) {
	row, ok := a.loadAsset(w, r)
	if !ok {
		return
	}
	if row.ThumbKey == "" {
		httpx.WriteAPIError(w, http.StatusNotFound, "thumbnail_not_found", "this file has no thumbnail")
		return
	}
	a.serveAsset(w, r, row, row.ThumbKey, asset.ResponseHeaders("", "thumbnail", true))
}

// dropThumbnails deletes every thumbnail before files are encrypted, as they are plaintext.
func (a *app) dropThumbnails() error {
	keys, err := store.ClearAssetThumbs(a.db)
	if err != nil {
		return err
	}
	for _, key := range keys {
		a.deleteBlob(key)
	}
	if len(keys) > 0 {
		a.publishChange("assets")
		log.Printf("removed %d plaintext thumbnails before encryption", len(keys))
	}
	return nil
}
