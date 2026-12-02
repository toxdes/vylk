package server

import (
	"encoding/json"
	"errors"
	"math"
	"net/http"
	"strings"
	"unicode"
	"unicode/utf8"

	"vylk/internal/httpx"
	notepkg "vylk/internal/note"
	"vylk/internal/store"
)

// Tag settings hold per-tag display choices (colour) and tags no note uses yet. Encrypted
// vaults keep both inside a client-sealed envelope, so the server never sees tag names.

const (
	maxTagSettingBytes  = 8 << 10
	maxTagNameBytes     = 256
	maxTagEnvelopeBytes = 4 << 10
)

// tagColors mirrors the client palette (internal/web/static/js/ui/tag-colors.js).
var tagColors = map[string]bool{
	"red": true, "orange": true, "brown": true, "amber": true, "yellow": true, "lime": true,
	"green": true, "teal": true, "cyan": true, "blue": true, "indigo": true, "violet": true,
	"plum": true, "pink": true, "crimson": true, "gray": true,
}

// retiredTagColors maps palette colours that were removed to their successor. Clients
// running older code may still send them; migration 27 rewrote the stored ones.
var retiredTagColors = map[string]string{"purple": "violet"}

type tagSettingRequest struct {
	Name     string          `json:"name"`
	Color    string          `json:"color"`
	Bar      *float64        `json:"bar"`
	Epoch    int64           `json:"epoch"`
	Envelope json.RawMessage `json:"envelope"`
}

func validTagName(name string) bool {
	if name == "" || len(name) > maxTagNameBytes || !utf8.ValidString(name) || strings.Contains(name, ",") ||
		strings.TrimSpace(name) != name {
		return false
	}
	for _, r := range name {
		if unicode.IsControl(r) {
			return false
		}
	}
	return true
}

func validBarPosition(bar float64) bool {
	return bar >= 0 && !math.IsInf(bar, 1)
}

// validEnvelope checks the shape of an AES-GCM envelope without reading its contents.
func validEnvelope(raw json.RawMessage) bool {
	if len(raw) == 0 || len(raw) > maxTagEnvelopeBytes {
		return false
	}
	var envelope struct {
		V          int    `json:"v"`
		Nonce      string `json:"nonce"`
		Ciphertext string `json:"ciphertext"`
	}
	return json.Unmarshal(raw, &envelope) == nil && envelope.V > 0 && envelope.Nonce != "" && envelope.Ciphertext != ""
}

// tagRevision reads the expected revision: If-Match for an existing row, or
// If-None-Match: * for a create that must not overwrite one (revision 0).
func tagRevision(r *http.Request) (*int64, error) {
	if strings.TrimSpace(r.Header.Get("If-None-Match")) == "*" {
		zero := int64(0)
		return &zero, nil
	}
	return ifMatchRevision(r)
}

func (a *app) handleListTagSettings(w http.ResponseWriter, _ *http.Request) {
	settings, err := store.TagSettings(a.db)
	if err != nil {
		httpx.WriteAPIError(w, http.StatusInternalServerError, "list_tag_settings_failed", "could not load tag settings")
		return
	}
	httpx.WriteJSON(w, map[string]any{"tags": settings})
}

func (a *app) handlePutPlainTagSetting(w http.ResponseWriter, r *http.Request) {
	a.putTagSetting(w, r, func(request tagSettingRequest) (store.TagSetting, bool) {
		if successor, ok := retiredTagColors[request.Color]; ok {
			request.Color = successor
		}
		if len(request.Envelope) > 0 || !validTagName(request.Name) || !tagColors[request.Color] ||
			(request.Bar != nil && !validBarPosition(*request.Bar)) {
			return store.TagSetting{}, false
		}
		return store.TagSetting{Name: request.Name, Color: request.Color, Bar: request.Bar}, true
	})
}

func (a *app) handlePutVaultTagSetting(w http.ResponseWriter, r *http.Request) {
	config, err := store.GetVaultConfig(a.db)
	if err != nil || config == nil {
		httpx.WriteAPIError(w, http.StatusInternalServerError, "vault_status_failed", "could not read vault status")
		return
	}
	a.putTagSetting(w, r, func(request tagSettingRequest) (store.TagSetting, bool) {
		// Plaintext names or colours must never reach an encrypted vault.
		if request.Name != "" || request.Color != "" || request.Bar != nil || request.Epoch != config.Epoch || !validEnvelope(request.Envelope) {
			return store.TagSetting{}, false
		}
		return store.TagSetting{Epoch: request.Epoch, Envelope: request.Envelope}, true
	})
}

func (a *app) putTagSetting(w http.ResponseWriter, r *http.Request, build func(tagSettingRequest) (store.TagSetting, bool)) {
	id := r.PathValue("id")
	if !notepkg.ValidID(id) {
		httpx.WriteAPIError(w, http.StatusBadRequest, "invalid_tag_setting_id", "invalid tag setting id")
		return
	}
	expected, err := tagRevision(r)
	if err != nil {
		httpx.WriteAPIError(w, http.StatusBadRequest, "invalid_tag_setting_revision", "invalid tag setting revision")
		return
	}
	var request tagSettingRequest
	if !httpx.DecodeJSON(w, r, &request, maxTagSettingBytes) {
		return
	}
	setting, ok := build(request)
	if !ok {
		httpx.WriteAPIError(w, http.StatusBadRequest, "invalid_tag_setting", "invalid tag setting")
		return
	}
	setting.ID = id
	saved, err := store.PutTagSetting(a.db, setting, expected)
	switch {
	case errors.Is(err, store.ErrRevisionConflict):
		httpx.WriteAPIError(w, http.StatusConflict, "tag_setting_revision_conflict", "tag setting changed on another device")
		return
	case errors.Is(err, store.ErrTooManyTagSettings):
		httpx.WriteAPIError(w, http.StatusUnprocessableEntity, "too_many_tag_settings", "too many tags")
		return
	case err != nil:
		httpx.WriteAPIError(w, http.StatusInternalServerError, "save_tag_setting_failed", "could not save tag setting")
		return
	}
	a.publishChange("tag_settings")
	httpx.WriteJSON(w, saved)
}

func (a *app) handleDeleteTagSetting(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	if !notepkg.ValidID(id) {
		httpx.WriteAPIError(w, http.StatusBadRequest, "invalid_tag_setting_id", "invalid tag setting id")
		return
	}
	expected, err := tagRevision(r)
	if err != nil {
		httpx.WriteAPIError(w, http.StatusBadRequest, "invalid_tag_setting_revision", "invalid tag setting revision")
		return
	}
	if err := store.DeleteTagSetting(a.db, id, expected); errors.Is(err, store.ErrRevisionConflict) {
		httpx.WriteAPIError(w, http.StatusConflict, "tag_setting_revision_conflict", "tag setting changed on another device")
		return
	} else if err != nil {
		httpx.WriteAPIError(w, http.StatusInternalServerError, "delete_tag_setting_failed", "could not delete tag setting")
		return
	}
	a.publishChange("tag_settings")
	w.WriteHeader(http.StatusNoContent)
}
