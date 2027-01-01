package server

import (
	"context"
	"errors"
	"fmt"
	"log"
	"net/http"
	"strconv"
	"strings"
	"time"

	"vylk/internal/asset"
	"vylk/internal/httpx"
	"vylk/internal/store"
)

// Files in an S3 bucket go straight between the browser and the bucket. The server decides who
// may, signs a URL for each request, and keeps the file's state. A browser that cannot reach
// the bucket sends and reads the bytes through the server instead. So does every upload when the
// bucket takes a damaged part for a good one.

// direct reports whether a file of this size can skip the server. S3 takes no empty parts.
func (b *assetBackend) direct(size int64) bool {
	return b.bucket != nil && size > 0
}

type bucketCheck struct {
	URL string `json:"url"`
}

// handleBucketCheck answers with a URL of some stored file, which a browser reads a byte of to
// find out whether it reaches the bucket. The URL is empty when no file is stored yet.
func (a *app) handleBucketCheck(w http.ResponseWriter, _ *http.Request) {
	if !a.requireAssets(w) {
		return
	}
	var check bucketCheck
	if a.assets.bucket != nil {
		key, err := store.AnyReadyAssetKey(a.db)
		if err != nil {
			httpx.WriteAPIError(w, http.StatusInternalServerError, "read_asset_failed", "could not read file")
			return
		}
		if key != "" {
			check.URL = a.assets.bucket.DownloadURL(key)
		}
	}
	httpx.WriteJSON(w, check)
}

// origins lists the servers browsers reach files at besides this one.
func (b *assetBackend) origins() []string {
	if b == nil || b.bucket == nil {
		return nil
	}
	return []string{b.bucket.Origin()}
}

type assetParts struct {
	Stored int64              `json:"stored"`
	Parts  []asset.UploadPart `json:"parts"`
}

// handleAssetParts answers with the parts the bucket still needs. The client sends them and
// asks again until none are left, and the file is ready. S3 knows which parts it holds, so an
// upload resumes after a reload or a restart.
func (a *app) handleAssetParts(w http.ResponseWriter, r *http.Request) {
	row, release, ok := a.claimAsset(w, r, "this file is already uploading")
	if !ok {
		return
	}
	defer release()
	switch row.State {
	case store.AssetReady:
		httpx.WriteJSON(w, assetParts{Stored: row.Size, Parts: []asset.UploadPart{}})
		return
	case store.AssetPending:
	default:
		httpx.WriteAPIError(w, http.StatusGone, "asset_not_pending", "this upload can no longer finish")
		return
	}
	staged, err := a.assets.staging.Offset(row.ID)
	if err != nil {
		httpx.WriteAPIError(w, http.StatusInternalServerError, "read_upload_failed", "could not read upload")
		return
	}
	if staged > 0 || !a.assets.direct(row.Size) || !a.assets.bucket.ChecksParts() {
		httpx.WriteAPIError(w, http.StatusConflict, "upload_through_server", "send this file to the server")
		return
	}
	if err := store.TouchAssetProgress(a.db, row.ID, time.Now().UTC().Format(time.RFC3339)); err != nil {
		log.Printf("record upload progress for %s: %v", row.ID, err)
	}
	// Joining the parts of a large file can outlast the client, which then asks again.
	_ = http.NewResponseController(w).SetWriteDeadline(time.Time{})
	ctx := context.WithoutCancel(r.Context())
	parts, stored, err := a.continueUpload(ctx, row)
	if err == nil && len(parts) == 0 {
		parts, err = []asset.UploadPart{}, a.finishUpload(ctx, row)
	}
	if err != nil {
		log.Printf("upload asset %s to the bucket: %v", row.ID, err)
		httpx.WriteAPIError(w, http.StatusInternalServerError, "commit_upload_failed", "could not store the file")
		return
	}
	httpx.WriteJSON(w, assetParts{Stored: stored, Parts: parts})
}

type assetPartRequest struct {
	Start  int64  `json:"start"`
	SHA256 string `json:"sha256"`
}

// signedPart says where a part goes and the headers to send with it.
type signedPart struct {
	URL     string            `json:"url"`
	Headers map[string]string `json:"headers"`
}

// handleSignAssetPart signs the URL of one part for the hash the client sends, so the bucket
// takes nothing else.
func (a *app) handleSignAssetPart(w http.ResponseWriter, r *http.Request) {
	request := assetPartRequest{Start: -1}
	if !httpx.DecodeJSON(w, r, &request, 1<<10) {
		return
	}
	if request.Start < 0 {
		httpx.WriteAPIError(w, 400, "invalid_part", "no part of this file starts there")
		return
	}
	if !validSHA256(request.SHA256) {
		httpx.WriteAPIError(w, http.StatusBadRequest, "invalid_sha256", "sha256 must be 64 lowercase hex digits")
		return
	}
	row, ok := a.loadAsset(w, r)
	if !ok {
		return
	}
	if row.State != store.AssetPending || row.UploadID == "" || a.assets.bucket == nil {
		httpx.WriteAPIError(w, http.StatusConflict, "upload_not_started", "ask for the parts of this file first")
		return
	}
	url, headers, err := a.assets.bucket.PartURL(row.BlobKey, row.UploadID, row.Size, request.Start, request.SHA256)
	if err != nil {
		httpx.WriteAPIError(w, http.StatusBadRequest, "invalid_part", "no part of this file starts there")
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	httpx.WriteJSON(w, signedPart{URL: url, Headers: headers})
}

func validSHA256(sum string) bool {
	return len(sum) == 64 && strings.Trim(sum, "0123456789abcdef") == ""
}

// continueUpload starts the bucket's upload when there is none, or when it is gone.
func (a *app) continueUpload(ctx context.Context, row store.Asset) ([]asset.UploadPart, int64, error) {
	bucket := a.assets.bucket
	if row.UploadID != "" {
		parts, stored, err := bucket.ContinueUpload(ctx, row.BlobKey, row.UploadID, row.Size)
		if !errors.Is(err, asset.ErrUploadGone) {
			return parts, stored, err
		}
	}
	id, parts, err := bucket.StartUpload(ctx, row.BlobKey, row.Size)
	if err != nil {
		return nil, 0, err
	}
	return parts, 0, store.SetAssetUploadID(a.db, row.ID, id)
}

func (a *app) abortBucketUpload(ctx context.Context, row store.Asset) error {
	if row.UploadID == "" || a.assets.bucket == nil {
		return nil
	}
	return a.assets.bucket.AbortUpload(ctx, row.BlobKey, row.UploadID)
}

// directHeader marks an answer that says where the bytes are instead of carrying them.
const directHeader = "Vylk-Direct"

// directAnswer is the response the server would have sent, with its body at URL.
type directAnswer struct {
	URL string `json:"url"`
	// Range is the Range header to read URL with, empty for the whole file.
	Range   string            `json:"range,omitempty"`
	Status  int               `json:"status"`
	Headers map[string]string `json:"headers"`
}

func (a *app) sendDirectly(w http.ResponseWriter, row store.Asset, span *asset.Range, headers http.Header) {
	answer := directAnswer{URL: a.assets.bucket.DownloadURL(row.BlobKey), Status: http.StatusOK, Headers: map[string]string{}}
	for name := range headers {
		answer.Headers[name] = headers.Get(name)
	}
	answer.Headers["Accept-Ranges"] = "bytes"
	length := row.Size
	if span != nil {
		length = span.Length()
		answer.Status = http.StatusPartialContent
		answer.Range = fmt.Sprintf("bytes=%d-%d", span.Start, span.End)
		answer.Headers["Content-Range"] = fmt.Sprintf("bytes %d-%d/%d", span.Start, span.End, row.Size)
	}
	answer.Headers["Content-Length"] = strconv.FormatInt(length, 10)
	w.Header().Set(directHeader, "1")
	w.Header().Set("Cache-Control", "no-store")
	httpx.WriteJSON(w, answer)
}
