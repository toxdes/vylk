package server

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"vylk/internal/asset"
	"vylk/internal/httpx"
	notepkg "vylk/internal/note"
	"vylk/internal/store"
)

// A vault reset keeps the old vault's files, which nothing can open any more, until its
// archive expires. Preferences lists them so they can be deleted sooner.

const archivedFilesName = "assets.json"

type vaultArchive struct {
	path    string
	created time.Time
}

type archivedAssets struct {
	Files     int    `json:"files"`
	Bytes     int64  `json:"bytes"`
	ExpiresAt string `json:"expires_at"`
}

func (a *app) vaultArchives() ([]vaultArchive, error) {
	root := filepath.Join(a.notesDir, ".vylk-vault-archives")
	info, err := os.Lstat(root)
	if errors.Is(err, os.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	if !info.IsDir() || info.Mode()&os.ModeSymlink != 0 {
		return nil, errors.New("vault archive directory is invalid")
	}
	entries, err := os.ReadDir(root)
	if err != nil {
		return nil, err
	}
	var archives []vaultArchive
	for _, entry := range entries {
		// ReadDir reports a symlink as not a directory.
		if !entry.IsDir() || !strings.HasPrefix(entry.Name(), "archive-") {
			continue
		}
		parts := strings.SplitN(strings.TrimPrefix(entry.Name(), "archive-"), "-", 2)
		if len(parts) != 2 {
			continue
		}
		created, err := strconv.ParseInt(parts[0], 10, 64)
		if err != nil {
			continue
		}
		archives = append(archives, vaultArchive{filepath.Join(root, entry.Name()), time.Unix(created, 0)})
	}
	return archives, nil
}

func writeArchivedFiles(archive string, files store.ForgottenAssets) error {
	if len(files.Keys) == 0 {
		return nil
	}
	data, err := json.Marshal(files)
	if err != nil {
		return err
	}
	return notepkg.WriteFile(filepath.Join(archive, archivedFilesName), data)
}

func readArchivedFiles(archive string) (store.ForgottenAssets, error) {
	var files store.ForgottenAssets
	data, err := os.ReadFile(filepath.Join(archive, archivedFilesName))
	if err != nil {
		return files, err
	}
	if err := json.Unmarshal(data, &files); err != nil {
		return files, fmt.Errorf("read files of vault archive: %w", err)
	}
	return files, nil
}

// deleteArchivedFiles removes the blobs an archive kept, then its list of them. The list
// stays until every blob is gone, so a failure is retried.
func (a *app) deleteArchivedFiles(archive string) error {
	files, err := readArchivedFiles(archive)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	if a.assets == nil {
		return errors.New("file storage is unavailable")
	}
	for _, key := range files.Keys {
		if !asset.ValidID(key) {
			return errors.New("invalid file key in vault archive")
		}
		if err := a.assets.store.Delete(context.Background(), key); err != nil {
			return err
		}
	}
	return os.Remove(filepath.Join(archive, archivedFilesName))
}

// archivedAssetSummary totals the files every archive still keeps, or nil when none do.
func (a *app) archivedAssetSummary() *archivedAssets {
	archives, err := a.vaultArchives()
	if err != nil {
		return nil
	}
	var summary archivedAssets
	var expires time.Time
	for _, archive := range archives {
		files, err := readArchivedFiles(archive.path)
		if err != nil || files.Files == 0 {
			continue
		}
		summary.Files += files.Files
		summary.Bytes += files.Bytes
		if at := archive.created.Add(vaultArchiveRetention); at.After(expires) {
			expires = at
		}
	}
	if summary.Files == 0 {
		return nil
	}
	summary.ExpiresAt = expires.UTC().Format(time.RFC3339)
	return &summary
}

// handleDeleteArchivedAssets deletes the old vaults' files now. Their notes stay archived.
func (a *app) handleDeleteArchivedAssets(w http.ResponseWriter, r *http.Request) {
	if !a.requireAssets(w) {
		return
	}
	a.noteMu.Lock()
	defer a.noteMu.Unlock()
	archives, err := a.vaultArchives()
	if err == nil {
		for _, archive := range archives {
			if err = a.deleteArchivedFiles(archive.path); err != nil {
				break
			}
		}
	}
	if err != nil {
		httpx.WriteAPIError(w, http.StatusInternalServerError, "delete_archived_files_failed", "could not delete the old files")
		return
	}
	a.publishChange("assets")
	w.WriteHeader(http.StatusNoContent)
}
