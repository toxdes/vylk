package server

import (
	"bytes"
	"context"
	"errors"
	"image/jpeg"
	"io"
	"log"
	"net/http"
	"os"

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
	media := "image/jpeg"
	if row.Epoch > 0 {
		media = "application/octet-stream"
	}
	if !httpx.AcceptContentType(w, r, media) {
		return
	}
	data, err := io.ReadAll(http.MaxBytesReader(w, r.Body, maxThumbSize))
	if err != nil {
		httpx.WriteAPIError(w, http.StatusRequestEntityTooLarge, "thumbnail_too_large", "the thumbnail is too large")
		return
	}
	if !validThumbnail(data, row.Epoch > 0) {
		httpx.WriteAPIError(w, http.StatusBadRequest, "invalid_thumbnail", "the thumbnail is not in the expected format")
		return
	}
	temp, err := a.assets.staging.CreatePassing()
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
	if err := store.SetAssetThumb(a.db, row.ID, key, row.Epoch); err != nil {
		dropErr := store.DropBlob(a.db, key)
		if dropErr == nil {
			dropErr = a.deleteBlobs(context.WithoutCancel(r.Context()))
		}
		if dropErr != nil {
			log.Printf("delete file %s: %v", key, dropErr)
		}
		if errors.Is(err, store.ErrAssetNotReady) {
			httpx.WriteAPIError(w, http.StatusConflict, "asset_not_ready", "this file has not finished uploading")
			return
		}
		httpx.WriteAPIError(w, http.StatusInternalServerError, "store_thumbnail_failed", "could not store the thumbnail")
		return
	}
	if err := a.deleteBlobs(context.WithoutCancel(r.Context())); err != nil {
		log.Printf("delete replaced thumbnail: %v", err)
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
	cleared, err := store.ClearAssetThumbs(a.db)
	if err != nil {
		return err
	}
	if cleared > 0 {
		a.publishChange("assets")
	}
	return a.deleteBlobs(context.Background())
}

// deleteBlobs deletes the thumbnails no file points at any more. One that fails stays listed
// for the next sweep.
func (a *app) deleteBlobs(ctx context.Context) error {
	keys, err := store.DroppedBlobs(a.db)
	if err != nil {
		return err
	}
	for _, key := range keys {
		if err := a.assets.store.Delete(ctx, key); err != nil {
			return err
		}
		if err := store.ForgetDroppedBlob(a.db, key); err != nil {
			return err
		}
	}
	return nil
}

func validThumbnail(data []byte, sealed bool) bool {
	if sealed {
		return int64(len(data)) > asset.SealedSize(0) && bytes.HasPrefix(data, []byte(asset.Magic))
	}
	// Check dimensions before allocating the decoded image.
	config, err := jpeg.DecodeConfig(bytes.NewReader(data))
	if err != nil || config.Width > 1024 || config.Height > 1024 {
		return false
	}
	_, err = jpeg.Decode(bytes.NewReader(data))
	return err == nil
}
