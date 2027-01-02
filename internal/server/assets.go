package server

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"io"
	"log"
	"maps"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"sync"
	"time"

	"vylk/internal/asset"
	"vylk/internal/httpx"
	"vylk/internal/notesync"
	"vylk/internal/store"
)

const (
	// Uploads and downloads may run for hours; each chunk of progress buys this much more time.
	assetIdleTimeout = time.Minute
	// A deleted file stays this long, so an undo, a restore or a note that links it can
	// still claim it.
	assetDeleteGrace = 24 * time.Hour
	// Partial uploads with no row waiting for them are removed after this long.
	assetStagingTTL = 24 * time.Hour
	// A pending upload with no bytes for this long can no longer finish.
	assetAbandonAfter = 7 * 24 * time.Hour
	// With the delete-30d preference, files unused for this long are deleted.
	unusedFilesAfter = 30 * 24 * time.Hour
)

type assetBackend struct {
	dir     string
	store   asset.Store
	staging *asset.Staging
	// bucket is the store when files are in S3, else nil.
	bucket  *asset.S3Store
	maxSize int64 // plaintext bytes per file, 0 when not set: see storedLimit
	uploads sync.Map
}

// newAssetBackend stages uploads under dir and keeps complete files there, or in the S3
// bucket when s3 is set. A bucket is checked now, so a wrong setting stops startup.
func newAssetBackend(dir string, maxSize int64, s3 *asset.S3Config) (*assetBackend, error) {
	var files asset.Store
	var bucket *asset.S3Store
	if s3 != nil {
		var err error
		if bucket, err = asset.NewS3Store(*s3); err != nil {
			return nil, err
		}
		ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
		defer cancel()
		if err := bucket.Check(ctx); err != nil {
			return nil, fmt.Errorf("S3 bucket %s: %w", s3.Bucket, err)
		}
		files = bucket
	} else {
		local, err := asset.NewLocalStore(dir)
		if err != nil {
			return nil, err
		}
		files = local
	}
	staging, err := asset.NewStaging(filepath.Join(dir, ".staging"))
	if err != nil {
		return nil, err
	}
	return &assetBackend{dir: dir, store: files, staging: staging, bucket: bucket, maxSize: maxSize}, nil
}

// defaultAssetDir is the asset directory's name inside the notes directory.
const defaultAssetDir = ".vylk-assets"

// isAssetDir reports whether a top-level entry of the notes directory holds asset files.
func (a *app) isAssetDir(name string) bool {
	return name == defaultAssetDir || (a.assets != nil && filepath.Join(a.notesDir, name) == a.assets.dir)
}

// storedLimit is the largest blob the server accepts: encrypted blobs carry the format's overhead.
func (b *assetBackend) storedLimit(encrypted bool) int64 {
	if b.maxSize == 0 {
		return asset.MaxS3ObjectSize
	}
	if encrypted {
		return asset.MaxStoredSize(b.maxSize)
	}
	return b.maxSize
}

// claim admits one writer per asset. The returned release must run when the writer is done.
func (b *assetBackend) claim(id string) (release func(), ok bool) {
	if _, busy := b.uploads.LoadOrStore(id, struct{}{}); busy {
		return nil, false
	}
	return func() { b.uploads.Delete(id) }, true
}

type assetUploader struct{ device, name string }

func (a *app) assetUploader(r *http.Request) assetUploader {
	if a.sessions == nil {
		return assetUploader{}
	}
	device, name, err := a.sessions.SessionDevice(sessionToken(r))
	if err != nil {
		return assetUploader{}
	}
	return assetUploader{device, name}
}

// An asset.create for a file over VYLK_ASSET_MAX_SIZE is refused with this code.
const assetTooLarge = "asset_too_large"

var errAssetTooLarge = errors.New("file is larger than this server allows")

func (a *app) assetSizeAllowed(op *notesync.AssetCreate, encrypted bool) bool {
	return a.assets != nil && *op.Size <= a.assets.storedLimit(encrypted)
}

// applyAssetCreate records a pending asset in tx. An ID taken by another operation is a conflict.
func applyAssetCreate(tx *sql.Tx, op *notesync.AssetCreate, opID string, epoch int64, uploader assetUploader, now string, result *syncOperationResult) error {
	key, err := asset.NewID()
	if err != nil {
		return err
	}
	err = store.CreateAssetTx(tx, store.Asset{ID: op.ID, BlobKey: key, Size: *op.Size, Meta: op.Meta, Epoch: epoch,
		UploaderDevice: uploader.device, UploaderName: uploader.name}, opID, now)
	if errors.Is(err, store.ErrAssetExists) {
		result.Status = "conflict"
		return nil
	}
	return err
}

// applyAssetRename gives a file another name. One that was deleted meanwhile, or whose metadata
// is from before the vault or another key, stays as it is, and so does one the name would give
// another extension. In a vault only the client can read the name to check that.
func applyAssetRename(tx *sql.Tx, op *notesync.AssetCreate, epoch int64) error {
	row, err := store.GetAsset(tx, op.ID)
	if errors.Is(err, sql.ErrNoRows) {
		return nil
	}
	if err != nil {
		return err
	}
	if row.Epoch != epoch {
		return nil
	}
	meta := op.Meta
	if epoch == 0 {
		meta, err = notesync.RenamedAssetMeta(row.Meta, op.Meta)
		if errors.Is(err, notesync.ErrAssetExtension) {
			return nil
		}
		if err != nil {
			return err
		}
	}
	return store.SetAssetMetaTx(tx, op.ID, meta)
}

// applyNoteAssetRefs updates references for an applied note.save or note.delete.
func applyNoteAssetRefs(tx *sql.Tx, opType, noteID string, ids *[]string, deleteAssets bool, now time.Time) error {
	stamp := now.Format(time.RFC3339)
	switch opType {
	case "note.save":
		if ids == nil {
			return store.NoteFilesUnknownTx(tx, noteID)
		}
		return store.SetNoteAssetRefsTx(tx, noteID, *ids, stamp)
	case "note.delete":
		if !deleteAssets {
			return nil
		}
		// Runs before the note row goes, while its references still exist.
		current, err := store.NoteAssetIDsTx(tx, noteID)
		if err != nil {
			return err
		}
		if err := store.SetNoteAssetRefsTx(tx, noteID, nil, stamp); err != nil {
			return err
		}
		return store.ScheduleAssetDeletesTx(tx, current, now.Add(assetDeleteGrace).Format(time.RFC3339))
	}
	return nil
}

func (a *app) requireAssets(w http.ResponseWriter) bool {
	if a.assets == nil {
		httpx.WriteAPIError(w, http.StatusServiceUnavailable, "assets_unavailable", "file storage is unavailable")
		return false
	}
	return true
}

// assetPageSize caps one page of the file index; a client asks again while `more` is set.
const assetPageSize = 500

type assetList struct {
	store.AssetPage
	MaxSize  int64           `json:"max_size"`
	Storage  string          `json:"storage"`
	Archived *archivedAssets `json:"archived,omitempty"`
}

func (a *app) handleListAssets(w http.ResponseWriter, r *http.Request) {
	if !a.requireAssets(w) {
		return
	}
	q := requestQuery(r)
	// The original client guide used ?since= for the first page.
	var since int64
	if raw := q.Get("since"); raw != "" {
		var err error
		since, err = decimal(raw)
		if err != nil {
			httpx.WriteAPIError(w, http.StatusBadRequest, "invalid_sequence", "invalid sequence")
			return
		}
	}
	limit, err := queryNumber(q, "limit", assetPageSize)
	if err != nil || limit < 1 || limit > assetPageSize {
		httpx.WriteAPIError(w, http.StatusBadRequest, "invalid_limit", "limit must be between 1 and "+strconv.Itoa(assetPageSize))
		return
	}
	page, err := store.ListAssets(a.db, since, int(limit))
	if err != nil {
		httpx.WriteAPIError(w, http.StatusInternalServerError, "list_assets_failed", "could not list files")
		return
	}
	list := assetList{AssetPage: page, MaxSize: a.assets.maxSize, Storage: "disk", Archived: a.archivedAssetSummary()}
	if a.assets.bucket != nil {
		list.Storage = "s3"
	}
	httpx.WriteJSON(w, list)
}

// handleAssetRoom tells a client whether the server can hold a file, before it is added. It
// answers yes or no, never how much is free. A file sent straight to a bucket needs no room.
func (a *app) handleAssetRoom(w http.ResponseWriter, r *http.Request) {
	size, err := decimal(requestQuery(r).Get("size"))
	if err != nil {
		httpx.WriteAPIError(w, http.StatusBadRequest, "invalid_size", "size must be a number of bytes")
		return
	}
	if !a.requireAssets(w) {
		return
	}
	if !a.assets.staging.HasRoom(size) {
		writeDiskFull(w)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func writeDiskFull(w http.ResponseWriter) {
	httpx.WriteAPIError(w, http.StatusInsufficientStorage, "server_disk_full", "not enough space on the server")
}

// claimAsset loads a file and admits one writer to it, until release runs. It loads the row
// again under the claim, as an upload may have just finished. It writes the error response
// itself when it returns false.
func (a *app) claimAsset(w http.ResponseWriter, r *http.Request, busy string) (row store.Asset, release func(), ok bool) {
	if row, ok = a.loadAsset(w, r); !ok {
		return row, nil, false
	}
	if release, ok = a.assets.claim(row.ID); !ok {
		httpx.WriteAPIError(w, http.StatusConflict, "upload_in_progress", busy)
		return row, nil, false
	}
	if row, ok = a.loadAsset(w, r); !ok {
		release()
	}
	return row, release, ok
}

// loadAsset writes the error response itself when it returns false.
func (a *app) loadAsset(w http.ResponseWriter, r *http.Request) (store.Asset, bool) {
	if !a.requireAssets(w) {
		return store.Asset{}, false
	}
	id := r.PathValue("id")
	if !asset.ValidID(id) {
		httpx.WriteAPIError(w, http.StatusNotFound, "asset_not_found", "file not found")
		return store.Asset{}, false
	}
	row, err := store.GetAsset(a.db, id)
	if errors.Is(err, sql.ErrNoRows) {
		httpx.WriteAPIError(w, http.StatusNotFound, "asset_not_found", "file not found")
		return row, false
	}
	if err != nil {
		httpx.WriteAPIError(w, http.StatusInternalServerError, "read_asset_failed", "could not read file")
		return row, false
	}
	return row, true
}

func (a *app) handleAssetMeta(w http.ResponseWriter, r *http.Request) {
	if row, ok := a.loadAsset(w, r); ok {
		httpx.WriteJSON(w, row)
	}
}

func (a *app) handleAssetUploadOffset(w http.ResponseWriter, r *http.Request) {
	row, ok := a.loadAsset(w, r)
	if !ok {
		return
	}
	offset := row.Size
	switch row.State {
	case store.AssetReady:
	case store.AssetPending:
		var err error
		if offset, err = a.assets.staging.Offset(row.ID); err != nil {
			httpx.WriteAPIError(w, http.StatusInternalServerError, "read_upload_failed", "could not read upload")
			return
		}
	default:
		httpx.WriteAPIError(w, http.StatusGone, "asset_not_pending", "this upload can no longer finish")
		return
	}
	writeUploadState(w, offset, row.Size)
	w.WriteHeader(http.StatusOK)
}

func writeUploadState(w http.ResponseWriter, offset, size int64) {
	w.Header().Set("Upload-Offset", strconv.FormatInt(offset, 10))
	w.Header().Set("Upload-Length", strconv.FormatInt(size, 10))
	w.Header().Set("Cache-Control", "no-store")
}

// handleAssetUpload appends one piece at Upload-Offset, if its SHA-256 is the one in
// Upload-SHA256. The request that delivers the last piece commits the blob to the store and
// marks the asset ready.
func (a *app) handleAssetUpload(w http.ResponseWriter, r *http.Request) {
	offset, err := decimal(r.Header.Get("Upload-Offset"))
	if err != nil {
		httpx.WriteAPIError(w, http.StatusBadRequest, "invalid_upload_offset", "invalid Upload-Offset")
		return
	}
	sum := r.Header.Get("Upload-SHA256")
	if !validSHA256(sum) {
		httpx.WriteAPIError(w, http.StatusBadRequest, "invalid_sha256", "Upload-SHA256 must be 64 lowercase hex digits")
		return
	}
	if !httpx.AcceptContentType(w, r, "application/offset+octet-stream", "application/octet-stream") {
		return
	}
	if r.ContentLength > asset.PieceBytes {
		httpx.WriteAPIError(w, 413, "upload_too_large", "the piece is larger than 16 MiB")
		return
	}
	row, release, ok := a.claimAsset(w, r, "this file is already uploading")
	if !ok {
		return
	}
	defer release()
	if row.State == store.AssetReady {
		writeUploadState(w, row.Size, row.Size)
		if offset > row.Size {
			httpx.WriteAPIError(w, 409, "upload_offset_mismatch", "resume from Upload-Offset")
			return
		}
		if r.ContentLength > row.Size-offset {
			httpx.WriteAPIError(w, 413, "upload_too_large", "the piece is larger than the rest of the file")
			return
		}
		w.WriteHeader(http.StatusNoContent)
		return
	}
	if row.State != store.AssetPending {
		httpx.WriteAPIError(w, http.StatusGone, "asset_not_pending", "this upload can no longer finish")
		return
	}

	controller := http.NewResponseController(w)
	extend := func() { _ = controller.SetReadDeadline(time.Now().Add(assetIdleTimeout)) }
	extend()
	staged, err := a.assets.staging.Write(row.ID, offset, row.Size, r.Body, r.ContentLength, sum, extend)
	_ = controller.SetWriteDeadline(time.Now().Add(assetIdleTimeout))
	now := time.Now().UTC().Format(time.RFC3339)
	if err == nil {
		if touchErr := store.TouchAssetProgress(a.db, row.ID, now); touchErr != nil {
			log.Printf("record upload progress for %s: %v", row.ID, touchErr)
		}
	}
	switch {
	case errors.Is(err, asset.ErrOffsetMismatch):
		writeUploadState(w, staged, row.Size)
		httpx.WriteAPIError(w, http.StatusConflict, "upload_offset_mismatch", "resume from Upload-Offset")
		return
	case errors.Is(err, asset.ErrTooLarge):
		httpx.WriteAPIError(w, http.StatusRequestEntityTooLarge, "upload_too_large", "the piece is larger than 16 MiB or than the rest of the file")
		return
	case errors.Is(err, asset.ErrDamaged):
		writeUploadState(w, staged, row.Size)
		httpx.WriteAPIError(w, http.StatusBadRequest, "upload_damaged", "the piece does not match Upload-SHA256")
		return
	case errors.Is(err, asset.ErrDiskFull):
		writeDiskFull(w)
		return
	case err != nil:
		writeUploadState(w, staged, row.Size)
		httpx.WriteAPIError(w, http.StatusBadRequest, "upload_interrupted", "the upload was interrupted")
		return
	}
	if staged < row.Size {
		writeUploadState(w, staged, row.Size)
		w.WriteHeader(http.StatusNoContent)
		return
	}
	// Moving a large file to a bucket can outlast the client, which then sees the upload
	// complete through HEAD; the move goes on without it.
	_ = controller.SetWriteDeadline(time.Time{})
	if err := a.commitAsset(context.WithoutCancel(r.Context()), row); err != nil {
		log.Printf("commit asset %s: %v", row.ID, err)
		httpx.WriteAPIError(w, http.StatusInternalServerError, "commit_upload_failed", "could not store the file")
		return
	}
	writeUploadState(w, row.Size, row.Size)
	w.WriteHeader(http.StatusNoContent)
}

func (a *app) commitAsset(ctx context.Context, row store.Asset) error {
	if err := a.assets.store.Put(ctx, row.BlobKey, a.assets.staging.Path(row.ID)); err != nil {
		return err
	}
	// The staged bytes go last: the client may have dropped its copy when they all arrived.
	if err := a.finishUpload(ctx, row); err != nil {
		return err
	}
	if err := a.assets.staging.Remove(row.ID); err != nil {
		log.Printf("remove staged upload %s: %v", row.ID, err)
	}
	// The browser may have started in the bucket and then lost its way there.
	if err := a.abortBucketUpload(ctx, row); err != nil {
		log.Printf("abort upload %s: %v", row.ID, err)
	}
	return nil
}

// finishUpload announces a file whose blob is stored.
func (a *app) finishUpload(ctx context.Context, row store.Asset) error {
	ready, err := store.MarkAssetReady(a.db, row.ID, time.Now().UTC().Format(time.RFC3339))
	if err != nil {
		return err
	}
	if !ready {
		// Deleted while its last bytes arrived; the delete already ran, so the blob is ours to drop.
		return a.assets.store.Delete(ctx, row.BlobKey)
	}
	a.publishChange("assets")
	return nil
}

// handleAssetDownload always sends bytes as a download. Opening a file inline goes through
// /assets/{id}, which applies the type allowlist.
func (a *app) handleAssetDownload(w http.ResponseWriter, r *http.Request) {
	row, ok := a.loadAsset(w, r)
	if !ok {
		return
	}
	name := row.ID
	if row.Epoch == 0 {
		if meta, err := notesync.ParsePlainAssetMeta(row.Meta); err == nil {
			name = meta.Name
		}
	}
	a.serveAsset(w, r, row, row.BlobKey, asset.ResponseHeaders("", name, true))
}

// serveAsset streams the object at key, the file or its thumbnail, once the file is ready. A
// file also answers a Range request, which players need to seek and to start before the end.
func (a *app) serveAsset(w http.ResponseWriter, r *http.Request, row store.Asset, key string, headers http.Header) {
	if row.State != store.AssetReady {
		httpx.WriteAPIError(w, http.StatusNotFound, "asset_not_ready", "this file has not finished uploading")
		return
	}
	// The object at a key never changes. A browser may keep it, but asks every time it shows
	// it, so the session is still checked.
	etag := `"` + key + `"`
	headers.Set("ETag", etag)
	headers.Set("Cache-Control", "private, no-cache")
	if r.Header.Get("If-None-Match") == etag {
		maps.Copy(w.Header(), headers)
		w.WriteHeader(http.StatusNotModified)
		return
	}
	var span *asset.Range
	if key == row.BlobKey {
		w.Header().Set("Accept-Ranges", "bytes")
		wanted := r.Header.Get("Range")
		if held := r.Header.Get("If-Range"); held != "" && held != etag {
			wanted = ""
		}
		var ok bool
		if span, ok = asset.ParseRange(wanted, row.Size); !ok {
			w.Header().Set("Content-Range", fmt.Sprintf("bytes */%d", row.Size))
			httpx.WriteAPIError(w, http.StatusRequestedRangeNotSatisfiable, "invalid_range", "the file has no such bytes")
			return
		}
	}
	if key == row.BlobKey && requestQuery(r).Has("direct") && a.assets.direct(row.Size) {
		a.sendDirectly(w, row, span, headers)
		return
	}
	var body io.ReadCloser
	var size int64
	var err error
	if span == nil {
		body, size, err = a.assets.store.Get(r.Context(), key)
	} else {
		body, err = a.assets.store.GetRange(r.Context(), key, *span)
		size = span.Length()
	}
	if err != nil {
		log.Printf("open asset %s: %v", row.ID, err)
		httpx.WriteAPIError(w, http.StatusInternalServerError, "read_asset_failed", "could not read file")
		return
	}
	defer body.Close()
	maps.Copy(w.Header(), headers)
	w.Header().Set("Content-Length", strconv.FormatInt(size, 10))
	controller := http.NewResponseController(w)
	extend := func() { _ = controller.SetWriteDeadline(time.Now().Add(assetIdleTimeout)) }
	extend()
	if span != nil {
		w.Header().Set("Content-Range", fmt.Sprintf("bytes %d-%d/%d", span.Start, span.End, row.Size))
		w.WriteHeader(http.StatusPartialContent)
	}
	if r.Method == http.MethodHead {
		return
	}
	// Go straight to the response in windows: the kernel then sends a local file itself. Every
	// window gets its own deadline, so its size sets the slowest client that is still served.
	const window = 256 << 10
	for left := size; left > 0; left -= window {
		extend()
		if _, err := io.CopyN(w, body, min(left, window)); err != nil {
			log.Printf("send asset %s: %v", row.ID, err)
			return
		}
	}
}

// handleAssetPage serves a plaintext file inline by the response policy.
// In a vault the service worker answers first; without it the app shell explains how to
// unlock.
func (a *app) handleAssetPage(shell http.Handler) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		config, err := store.GetVaultConfig(a.db)
		if err != nil || !a.validSession(r) || (config != nil && config.Mode == store.VaultReady) {
			shell.ServeHTTP(w, r)
			return
		}
		row, ok := a.loadAsset(w, r)
		if !ok {
			return
		}
		meta, err := notesync.ParsePlainAssetMeta(row.Meta)
		if err != nil {
			httpx.WriteAPIError(w, http.StatusNotFound, "asset_not_found", "file not found")
			return
		}
		a.serveAsset(w, r, row, row.BlobKey, asset.ResponseHeaders(meta.MIME, meta.Name, false))
	}
}

func (a *app) validSession(r *http.Request) bool {
	token := sessionToken(r)
	if token == "" {
		return false
	}
	valid, _ := a.sessions.ValidAndRenew(token)
	return valid
}

// handleDeleteAsset schedules a finished file's delete, so it can still be restored or
// linked again. An upload that never finished has nothing to restore and goes now, even
// while notes link it.
func (a *app) handleDeleteAsset(w http.ResponseWriter, r *http.Request) {
	row, release, ok := a.claimAsset(w, r, "this file is still uploading")
	if !ok {
		return
	}
	defer release()
	var err error
	if row.State == store.AssetReady {
		row, err = store.ScheduleAssetDelete(a.db, row.ID, time.Now().Add(assetDeleteGrace).UTC().Format(time.RFC3339))
	} else {
		row, err = store.BeginAssetDelete(a.db, row.ID, row.Sequence)
	}
	if errors.Is(err, store.ErrAssetReferenced) {
		httpx.WriteJSONStatus(w, http.StatusConflict, map[string]any{
			"code": "asset_in_use", "error": "notes still use this file", "notes": row.Notes,
		})
		return
	}
	if err != nil {
		httpx.WriteAPIError(w, http.StatusInternalServerError, "delete_asset_failed", "could not delete file")
		return
	}
	a.publishChange("assets")
	if row.State == store.AssetDeleting {
		if err := a.finishAssetDelete(r.Context(), row); err != nil {
			log.Printf("delete asset %s: %v", row.ID, err)
			httpx.WriteAPIError(w, http.StatusInternalServerError, "delete_asset_failed", "could not delete file")
			return
		}
	}
	w.WriteHeader(http.StatusNoContent)
}

func (a *app) handleRestoreAsset(w http.ResponseWriter, r *http.Request) {
	row, ok := a.loadAsset(w, r)
	if !ok {
		return
	}
	restored, err := store.RestoreAsset(a.db, row.ID, time.Now().UTC().Format(time.RFC3339))
	if err != nil {
		httpx.WriteAPIError(w, http.StatusInternalServerError, "restore_asset_failed", "could not restore file")
		return
	}
	if !restored {
		httpx.WriteAPIError(w, http.StatusNotFound, "asset_not_found", "file not found")
		return
	}
	a.publishChange("assets")
	w.WriteHeader(http.StatusNoContent)
}

// finishAssetDelete removes a deleting asset's bytes, then its row. A restart replays it.
func (a *app) finishAssetDelete(ctx context.Context, row store.Asset) error {
	for _, key := range []string{row.BlobKey, row.ThumbKey} {
		if key == "" {
			continue
		}
		if err := a.assets.store.Delete(ctx, key); err != nil {
			return err
		}
	}
	if err := a.assets.staging.Remove(row.ID); err != nil {
		return err
	}
	if err := a.abortBucketUpload(ctx, row); err != nil {
		return err
	}
	if err := store.DropAsset(a.db, row.ID); err != nil {
		return err
	}
	a.publishChange("assets")
	return nil
}

// sweepAssets retries failed commits, abandons stalled uploads, finishes interrupted and due
// deletions, drops encrypted copies nobody finishes, deletes replaced thumbnails, applies the
// unused-files preference and clears stale partial uploads, here and in an S3 bucket.
func (a *app) sweepAssets(ctx context.Context, now time.Time) error {
	stamp := func(t time.Time) string { return t.UTC().Format(time.RFC3339) }
	unfinished, err := store.UnfinishedAssets(a.db)
	if err != nil {
		return err
	}
	for id := range unfinished {
		if err := a.retryCommit(ctx, id, stamp(now)); err != nil {
			log.Printf("commit asset %s: %v", id, err)
		}
	}
	abandoned, err := store.AbandonStaleUploads(a.db, stamp(now.Add(-assetAbandonAfter)))
	if err != nil {
		return err
	}
	if len(abandoned) > 0 {
		a.publishChange("assets")
	}
	if err := a.deleteBlobs(ctx); err != nil {
		log.Printf("delete replaced thumbnails: %v", err)
	}
	due, err := store.DueAssetDeletes(a.db, stamp(now))
	if err != nil {
		return err
	}
	prefs, err := store.GetPrefs(a.db)
	if err != nil {
		return err
	}
	copies, err := store.StaleAssetCopies(a.db, stamp(now.Add(-assetAbandonAfter)))
	if err != nil {
		return err
	}
	due = append(due, copies...)
	if prefs.UnusedFiles == "delete-30d" {
		unused, err := store.UnusedAssets(a.db, stamp(now.Add(-unusedFilesAfter)))
		if err != nil {
			return err
		}
		due = append(due, unused...)
	}
	linksKnown := true
	if slices.ContainsFunc(due, func(row store.Asset) bool { return row.State != store.AssetDeleting }) {
		if err := a.addMissedAssetRefs(stamp(now)); err != nil {
			log.Printf("keep unused files: %v", err)
			linksKnown = false
		}
	}
	swept := map[string]bool{}
	for _, row := range due {
		// No note links an unfinished copy.
		if swept[row.ID] || !linksKnown && row.State != store.AssetDeleting && row.Replaces == "" {
			continue
		}
		swept[row.ID] = true
		if err := a.sweepAssetDelete(ctx, row); err != nil {
			return err
		}
	}
	if err := a.assets.staging.Sweep(now.Add(-assetStagingTTL), func(id string) bool { return unfinished[id] }); err != nil {
		return err
	}
	// A week, so even the largest file finishes moving to the bucket first.
	if bucket, ok := a.assets.store.(interface {
		AbortStaleUploads(context.Context, time.Time) error
	}); ok {
		return bucket.AbortStaleUploads(ctx, now.Add(-assetAbandonAfter))
	}
	return nil
}

// addMissedAssetRefs reads which files the readable notes link before any unused file goes, as
// a note saved by an older version, or changed on disk, can link one that its references lack.
// The server cannot read an encrypted note, so it fails while the references of one are unknown.
func (a *app) addMissedAssetRefs(now string) error {
	config, err := store.GetVaultConfig(a.db)
	if err != nil {
		return err
	}
	if config != nil && config.Mode != store.VaultPreparing {
		unknown, err := store.CountNotesWithUnknownFiles(a.db)
		if err == nil && unknown > 0 {
			err = fmt.Errorf("it is not known which files %d encrypted notes link until they are saved again", unknown)
		}
		return err
	}
	return a.eachNote(func(id string) error {
		// Held to the end, so that no save comes between the text and its references.
		a.noteMu.Lock()
		defer a.noteMu.Unlock()
		return a.addMissedNoteRefsLocked(id, now)
	})
}

// addMissedAssetRefsLocked does so while the notes are held, if there are any files.
func (a *app) addMissedAssetRefsLocked(now string) error {
	if any, err := store.HasAssets(a.db); err != nil || !any {
		return err
	}
	return a.eachNote(func(id string) error { return a.addMissedNoteRefsLocked(id, now) })
}

func (a *app) eachNote(do func(id string) error) error {
	notes, err := store.ListNotes(a.db)
	if err != nil {
		return err
	}
	for _, note := range notes {
		if err := do(note.ID); err != nil && !errors.Is(err, sql.ErrNoRows) {
			return err
		}
	}
	return nil
}

func (a *app) addMissedNoteRefsLocked(id, now string) error {
	row, err := store.GetNote(a.db, id)
	if err != nil {
		return err
	}
	saved, err := a.readNoteContent(row)
	if err != nil {
		return err
	}
	linked := asset.LinkedIDs(saved.Content)
	tx, err := a.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	known, err := store.NoteAssetIDsTx(tx, id)
	if err != nil {
		return err
	}
	if err := store.SetNoteAssetRefsTx(tx, id, append(known, linked...), now); err != nil {
		return err
	}
	return tx.Commit()
}

// abandonDeviceUploads ends a signed-out device's pending uploads, which it can no longer
// finish. One that fully arrived is committed. The check comes after the change, so a last
// piece that arrives in between is seen.
func (a *app) abandonDeviceUploads(device string) {
	// The next sweep looks again, so a slow bucket does not hold up the sign-out.
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	abandoned, err := store.AbandonDeviceUploads(a.db, device)
	if err != nil {
		log.Printf("abandon uploads from device %s: %v", device, err)
		return
	}
	for _, id := range abandoned {
		row, err := store.GetAsset(a.db, id)
		if err == nil && (a.fullyStaged(row) || a.fullyStored(ctx, row)) {
			err = store.ResumeAbandonedUpload(a.db, id)
		}
		if err != nil {
			log.Printf("keep upload %s: %v", id, err)
		}
	}
	if len(abandoned) > 0 {
		a.publishChange("assets")
	}
}

// fullyStaged says whether every byte of an upload waits here for its commit. An empty file
// has a staged file too.
func (a *app) fullyStaged(row store.Asset) bool {
	info, err := os.Stat(a.assets.staging.Path(row.ID))
	return err == nil && info.Size() >= row.Size
}

// fullyStored says whether the server stopped after it stored the file, before it recorded that.
func (a *app) fullyStored(ctx context.Context, row store.Asset) bool {
	body, size, err := a.assets.store.Get(ctx, row.BlobKey)
	if err != nil {
		return false
	}
	body.Close()
	return size == row.Size
}

// retryCommit commits an upload whose bytes all arrived but whose commit failed. The client
// has seen it complete and may have dropped its copy, so it does not stay abandoned.
func (a *app) retryCommit(ctx context.Context, id, now string) error {
	release, ok := a.assets.claim(id)
	if !ok {
		return nil
	}
	defer release()
	row, err := store.GetAsset(a.db, id)
	if err != nil {
		return err
	}
	if row.State != store.AssetPending && row.State != store.AssetAbandoned {
		return nil
	}
	if a.fullyStored(ctx, row) {
		return a.finishUpload(ctx, row)
	}
	if !a.fullyStaged(row) {
		return nil
	}
	if err := store.TouchAssetProgress(a.db, id, now); err != nil {
		return err
	}
	return a.commitAsset(ctx, row)
}

func (a *app) sweepAssetDelete(ctx context.Context, row store.Asset) error {
	release, ok := a.assets.claim(row.ID)
	if !ok {
		return nil
	}
	defer release()
	if row.State != store.AssetDeleting {
		if a.convertingFiles() {
			return nil
		}
		var err error
		row, err = store.BeginAssetDelete(a.db, row.ID, row.Sequence)
		if errors.Is(err, store.ErrAssetReferenced) || errors.Is(err, store.ErrAssetChanged) {
			return nil
		}
		if err != nil {
			return err
		}
		a.publishChange("assets")
	}
	return a.finishAssetDelete(ctx, row)
}

func (a *app) assetSweepLoop() {
	ticker := time.NewTicker(time.Hour)
	defer ticker.Stop()
	for {
		select {
		case <-a.streamsClosed:
			return
		case now := <-ticker.C:
			if err := a.sweepAssets(context.Background(), now); err != nil {
				log.Printf("sweep files: %v", err)
			}
		}
	}
}
