package server

import (
	"bytes"
	"crypto/rand"
	"database/sql"
	"encoding/hex"
	"errors"
	"fmt"
	"log"
	"net/http"
	"os"
	"strings"
	"unicode/utf8"

	"vylk/internal/httpx"
	notepkg "vylk/internal/note"
	"vylk/internal/preference"
	"vylk/internal/store"
)

const maxNoteRequestBytes = 4 << 20 // 4 MiB

var errRevisionConflict = store.ErrRevisionConflict

func randID() (string, error) {
	b := make([]byte, 16)
	if _, err := rand.Read(b); err != nil {
		return "", err
	}
	return hex.EncodeToString(b), nil
}

func (a *app) handleListNotes(w http.ResponseWriter, r *http.Request) {
	q := requestQuery(r)
	if q.Has("cursor") && (q.Get("limit") == "" || q.Get("cursor") == "") {
		httpx.WriteAPIError(w, 400, "invalid_cursor", "invalid cursor")
		return
	}
	if q.Get("limit") != "" {
		limit, err := decimal(q.Get("limit"))
		if err != nil || limit < 1 || limit > 100 {
			httpx.WriteAPIError(w, http.StatusBadRequest, "invalid_page_limit", "invalid page limit")
			return
		}
		page, err := store.ListNotesPage(a.db, q.Get("cursor"), int(limit))
		if err != nil {
			if errors.Is(err, store.ErrInvalidCursor) {
				httpx.WriteAPIError(w, http.StatusBadRequest, "invalid_cursor", "invalid cursor")
				return
			}
			httpx.WriteAPIError(w, http.StatusInternalServerError, "list_notes_failed", "could not list notes")
			return
		}
		httpx.WriteJSON(w, page)
		return
	}
	if a.notesUnchanged(w, r, false) {
		return
	}
	notes, err := store.ListNotes(a.db)
	if err != nil {
		httpx.WriteAPIError(w, http.StatusInternalServerError, "list_notes_failed", "could not list notes")
		return
	}
	httpx.WriteJSON(w, notes)
}

// notesUnchanged answers 304 when the device's copy, named by its digest, is what the list
// would describe. Only a request that names one pays for the check.
func (a *app) notesUnchanged(w http.ResponseWriter, r *http.Request, vault bool) bool {
	known := r.Header.Get("If-None-Match")
	if known == "" {
		return false
	}
	digest, err := store.NotesDigest(a.db, vault)
	if err != nil || known != `"`+digest+`"` {
		return false
	}
	w.Header().Set("ETag", known)
	w.WriteHeader(http.StatusNotModified)
	return true
}

func (a *app) handleSyncChanges(w http.ResponseWriter, r *http.Request) {
	q := requestQuery(r)
	since, err := queryNumber(q, "since", 0)
	if err != nil {
		httpx.WriteAPIError(w, 400, "invalid_sync_sequence", "invalid sync sequence")
		return
	}
	limit, err := queryNumber(q, "limit", 100)
	if err != nil || limit < 1 || limit > 500 {
		httpx.WriteAPIError(w, 400, "invalid_page_limit", "invalid page limit")
		return
	}
	page, err := store.ListSyncChanges(a.db, since, int(limit))
	if err != nil {
		httpx.WriteAPIError(w, http.StatusInternalServerError, "list_sync_changes_failed", "could not list sync changes")
		return
	}
	page.InstanceID = a.instanceID
	httpx.WriteJSON(w, page)
}

func notePathID(w http.ResponseWriter, r *http.Request) (string, bool) {
	id := r.PathValue("id")
	if !notepkg.ValidID(id) {
		httpx.WriteAPIError(w, 400, "invalid_note_id", "invalid note id")
		return "", false
	}
	return id, true
}

func (a *app) handleGetNote(w http.ResponseWriter, r *http.Request) {
	id, ok := notePathID(w, r)
	if !ok {
		return
	}
	data, err := a.loadNoteWithContent(id)
	if err != nil {
		if !errors.Is(err, sql.ErrNoRows) {
			httpx.WriteAPIError(w, http.StatusInternalServerError, "load_note_failed", "could not load note")
			return
		}
		httpx.WriteAPIError(w, http.StatusNotFound, "note_not_found", "not found")
		return
	}
	httpx.WriteJSON(w, data)
}

type noteWithContent struct {
	note
	Content string `json:"content"`
}

func (a *app) loadNoteWithContent(id string) (noteWithContent, error) {
	a.noteMu.Lock()
	defer a.noteMu.Unlock()

	n, err := store.GetNote(a.db, id)
	if err != nil {
		return noteWithContent{}, err
	}
	return a.readNoteContent(n)
}

func (a *app) readNoteContent(n *note) (noteWithContent, error) {
	id := n.ID
	if cached, ok := a.noteCache.Get(id); ok {
		return noteWithContent{
			note:    *n,
			Content: cached,
		}, nil
	}
	path, err := notepkg.SanitizePath(a.notesDir, n.Filename)
	if err != nil {
		return noteWithContent{}, err
	}
	data, err := os.ReadFile(path)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return noteWithContent{}, sql.ErrNoRows
		}
		return noteWithContent{}, fmt.Errorf("read note file: %w", err)
	}
	if !utf8.Valid(data) || bytes.HasPrefix(data, []byte("MDN2\x01")) {
		return noteWithContent{}, fmt.Errorf("note %q is not plaintext Markdown; server-side encryption is no longer supported", id)
	}
	content := string(data)
	a.noteCache.Set(id, content)
	return noteWithContent{
		note:    *n,
		Content: content,
	}, nil
}

func (a *app) handleBulkGetNotes(w http.ResponseWriter, r *http.Request) {
	a.bulkNotes(w, r, false)
}

func (a *app) bulkNotes(w http.ResponseWriter, r *http.Request, encrypted bool) {
	ids, code := parseNoteIDs(requestQuery(r).Get("ids"))
	if code != "" {
		httpx.WriteAPIError(w, 400, code, "invalid note ids")
		return
	}
	notes, missing, err := a.readBatch(ids, encrypted)
	if err != nil {
		message := "could not load notes"
		if encrypted {
			message = "could not load encrypted notes"
		}
		httpx.WriteAPIError(w, http.StatusInternalServerError, "load_notes_failed", message)
		return
	}
	if err := httpx.WriteJSONList(w, "notes", notes, map[string]any{"missing": missing}); err != nil {
		log.Printf("send notes: %v", err)
	}
}

func (a *app) readBatch(ids []string, encrypted bool) ([]any, []string, error) {
	notes := make([]any, 0, len(ids))
	missing := make([]string, 0)
	if len(ids) == 0 {
		return notes, missing, nil
	}
	a.noteMu.Lock()
	defer a.noteMu.Unlock()
	if encrypted {
		if err := a.recoverVaultFileOperations(); err != nil {
			return nil, nil, err
		}
	}
	plain, vault, err := store.NotesByID(a.db, ids, encrypted)
	if err != nil {
		return nil, nil, err
	}
	for _, id := range ids {
		var data any
		if n, ok := plain[id]; ok {
			data, err = a.readNoteContent(&n)
		} else if n, ok := vault[id]; ok {
			data, err = a.readVaultContent(n)
		} else {
			err = sql.ErrNoRows
		}
		if errors.Is(err, sql.ErrNoRows) {
			missing = append(missing, id)
		} else if err != nil {
			return nil, nil, err
		} else {
			notes = append(notes, data)
		}
	}
	return notes, missing, nil
}

type saveRequest struct {
	ID           string `json:"id"`
	Title        string `json:"title"`
	Content      string `json:"content"`
	Tags         string `json:"tags"`
	Sensitive    *bool  `json:"sensitive,omitempty"`
	BaseRevision *int64 `json:"base_revision,omitempty"`
}

func currentNoteRevision(db *sql.DB, id string) (int64, error) {
	return store.CurrentNoteRevision(db, id)
}

func (a *app) writeNoteRevisionConflict(w http.ResponseWriter, noteID string) {
	revision, err := currentNoteRevision(a.db, noteID)
	if err != nil {
		httpx.WriteAPIError(w, http.StatusInternalServerError, "read_note_revision_failed", "could not read current note revision")
		return
	}
	httpx.WriteJSONStatus(w, http.StatusConflict, map[string]any{
		"error":            "note changed on another device",
		"code":             "note_revision_conflict",
		"note_id":          noteID,
		"current_revision": revision,
	})
}

// prepareNoteFileOperation recovers interrupted work and prevents new writes
// to a note whose prior operation still needs manual recovery. Callers must
// hold noteMu so recovery and the following mutation remain serialized.
func (a *app) prepareNoteFileOperation(w http.ResponseWriter, noteID string) bool {
	if err := a.recoverFileOperations(); err != nil {
		httpx.WriteAPIError(w, http.StatusInternalServerError, "recover_file_operations_failed", "could not recover pending file operations")
		return false
	}
	blocked, err := a.fileOperationBlocked(noteID)
	if err != nil {
		httpx.WriteAPIError(w, http.StatusInternalServerError, "inspect_file_operations_failed", "could not inspect pending file operations")
		return false
	}
	if !blocked {
		return true
	}
	httpx.WriteJSONStatus(w, http.StatusServiceUnavailable, map[string]any{
		"error":   "note file recovery requires attention",
		"code":    "note_file_recovery_blocked",
		"note_id": noteID,
	})
	return false
}

func (a *app) handleSaveNote(w http.ResponseWriter, r *http.Request) {
	var req saveRequest
	if !httpx.DecodeJSON(w, r, &req, maxNoteRequestBytes) {
		return
	}
	if len(req.Title) > notepkg.MaxTitleBytes || len(req.Tags) > notepkg.MaxTagsBytes {
		httpx.WriteAPIError(w, http.StatusBadRequest, "note_metadata_too_long", "title or tags are too long")
		return
	}

	if req.BaseRevision != nil && (*req.BaseRevision < 0 || req.ID == "" && *req.BaseRevision != 0) {
		httpx.WriteAPIError(w, 400, "invalid_note_revision", "invalid note revision")
		return
	}
	id := req.ID
	if id == "" {
		var err error
		id, err = randID()
		if err != nil {
			httpx.WriteAPIError(w, http.StatusInternalServerError, "create_note_failed", "could not create note")
			return
		}
	} else if !notepkg.ValidID(id) {
		httpx.WriteAPIError(w, http.StatusBadRequest, "invalid_note_id", "invalid note id")
		return
	} else if req.BaseRevision == nil {
		httpx.WriteJSONStatus(w, http.StatusBadRequest, map[string]any{
			"error": "base_revision is required for an existing note",
			"code":  "base_revision_required",
		})
		return
	}

	tags := notepkg.NormalizeTags(req.Tags)

	a.noteMu.Lock()
	defer a.noteMu.Unlock()
	if !a.requireLegacyWrite(w) {
		return
	}
	if !a.prepareNoteFileOperation(w, id) {
		return
	}
	n, err := a.saveNoteWithFileOperation(id, req.Title, tags, req.Content, req.BaseRevision, req.Sensitive)
	if errors.Is(err, errRevisionConflict) {
		a.writeNoteRevisionConflict(w, id)
		return
	}
	if err != nil {
		httpx.WriteAPIError(w, http.StatusInternalServerError, "save_note_failed", "write failed")
		return
	}
	a.publishChange("notes")
	httpx.WriteJSON(w, n)
}

func (a *app) handleDeleteNote(w http.ResponseWriter, r *http.Request) {
	id, ok := notePathID(w, r)
	if !ok {
		return
	}
	var expectedRevision *int64
	if q := requestQuery(r); q.Has("base_revision") {
		revision, err := decimal(q.Get("base_revision"))
		if err != nil || revision < 1 {
			httpx.WriteAPIError(w, http.StatusBadRequest, "invalid_note_revision", "invalid note revision")
			return
		}
		expectedRevision = &revision
	} else {
		httpx.WriteJSONStatus(w, http.StatusBadRequest, map[string]any{
			"error": "base_revision is required for deletion",
			"code":  "base_revision_required",
		})
		return
	}
	a.noteMu.Lock()
	defer a.noteMu.Unlock()
	if !a.requireLegacyWrite(w) {
		return
	}
	if !a.prepareNoteFileOperation(w, id) {
		return
	}
	err := a.deleteNoteWithFileOperation(id, expectedRevision)
	if errors.Is(err, errRevisionConflict) {
		a.writeNoteRevisionConflict(w, id)
		return
	}
	if err != nil {
		if !errors.Is(err, sql.ErrNoRows) {
			httpx.WriteAPIError(w, http.StatusInternalServerError, "delete_note_failed", "delete failed")
			return
		}
		httpx.WriteAPIError(w, http.StatusNotFound, "note_not_found", "not found")
		return
	}
	a.publishChange("notes")
	w.WriteHeader(http.StatusNoContent)
}

func (a *app) handleGetPrefs(w http.ResponseWriter, r *http.Request) {
	p, err := store.GetPrefs(a.db)
	if err != nil {
		httpx.WriteAPIError(w, http.StatusInternalServerError, "load_preferences_failed", "could not load preferences")
		return
	}
	httpx.WriteJSON(w, p)
}

func (a *app) handleSavePrefs(w http.ResponseWriter, r *http.Request) {
	var p prefs
	if !httpx.DecodeJSON(w, r, &p, 16<<10) {
		return
	}
	expectedRevision, err := ifMatchRevision(r)
	if err != nil {
		httpx.WriteJSONStatus(w, http.StatusBadRequest, map[string]any{
			"error": "invalid preference revision",
			"code":  "invalid_preferences_revision",
		})
		return
	}
	if err := preference.Validate(&p); err != nil {
		httpx.WriteAPIError(w, http.StatusBadRequest, "invalid_preferences", err.Error())
		return
	}
	if err := store.SavePrefs(a.db, &p, expectedRevision); errors.Is(err, errRevisionConflict) {
		current, currentErr := store.GetPrefs(a.db)
		if currentErr != nil {
			httpx.WriteAPIError(w, http.StatusInternalServerError, "load_preferences_failed", "could not load preferences")
			return
		}
		httpx.WriteJSONStatus(w, http.StatusConflict, map[string]any{
			"error":            "preferences changed on another device",
			"code":             "preferences_revision_conflict",
			"current_revision": current.Revision,
		})
		return
	} else if err != nil {
		httpx.WriteAPIError(w, http.StatusInternalServerError, "save_preferences_failed", "could not save preferences")
		return
	}
	saved, err := store.GetPrefs(a.db)
	if err != nil {
		httpx.WriteAPIError(w, http.StatusInternalServerError, "load_preferences_failed", "could not load preferences")
		return
	}
	a.publishChange("preferences")
	a.refreshAIEnabled()
	httpx.WriteJSON(w, saved)
}

func ifMatchRevision(r *http.Request) (*int64, error) {
	raw := strings.TrimSpace(r.Header.Get("If-Match"))
	if len(r.Header.Values("If-Match")) == 0 || raw == "*" {
		return nil, nil
	}
	if len(raw) >= 2 && raw[0] == '"' && raw[len(raw)-1] == '"' {
		raw = raw[1 : len(raw)-1]
	}
	revision, err := decimal(raw)
	if err != nil || revision < 1 {
		return nil, errors.New("invalid preference revision")
	}
	return &revision, nil
}

func parseNoteIDs(raw string) ([]string, string) {
	const maxBulkNotes = 25
	if raw == "" {
		return nil, ""
	}
	if strings.Count(raw, ",") >= maxBulkNotes {
		return nil, "too_many_note_ids"
	}
	var ids []string
	seen := make(map[string]bool)
	for id := range strings.SplitSeq(raw, ",") {
		if !notepkg.ValidID(id) {
			return nil, "invalid_note_id"
		}
		if !seen[id] {
			ids = append(ids, id)
			seen[id] = true
		}
	}
	return ids, ""
}
