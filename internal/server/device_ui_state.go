package server

import (
	"encoding/json"
	"net/http"

	"vylk/internal/httpx"
	"vylk/internal/store"
)

// deviceUIState is layout that belongs to one device rather than the account: a phone
// and a desktop want different panel sizes. It holds no note content, so it stays
// plaintext in encrypted vaults.
type deviceUIState struct {
	NoteLayout string `json:"noteLayout,omitempty"`
	// Clients from before the rename to noteLayout still send noteView.
	LegacyNoteView string   `json:"noteView,omitempty"`
	NoteSort       string   `json:"noteSort,omitempty"`
	PanelRatio     *float64 `json:"panelRatio,omitempty"`
	AIPanelWidth   *float64 `json:"aiPanelWidth,omitempty"`
	// Manual sync keeps this device's edits local until the reader syncs them.
	SyncMode string `json:"syncMode,omitempty"`
}

// Out-of-range values are dropped rather than rejected, so an older client's state
// never blocks a save.
func (s *deviceUIState) clean() {
	if s.NoteLayout == "" {
		s.NoteLayout = s.LegacyNoteView
	}
	s.LegacyNoteView = ""
	if s.NoteLayout != "list" && s.NoteLayout != "grid" && s.NoteLayout != "split" {
		s.NoteLayout = ""
	}
	if s.NoteSort != "updated" && s.NoteSort != "title" {
		s.NoteSort = ""
	}
	if s.PanelRatio != nil && (*s.PanelRatio < 0.2 || *s.PanelRatio > 0.8) {
		s.PanelRatio = nil
	}
	if s.AIPanelWidth != nil && (*s.AIPanelWidth < 240 || *s.AIPanelWidth > 640) {
		s.AIPanelWidth = nil
	}
	if s.SyncMode != "automatic" && s.SyncMode != "manual" {
		s.SyncMode = ""
	}
}

func (a *app) currentDeviceID(w http.ResponseWriter, r *http.Request) (string, bool) {
	id, err := a.sessions.DeviceID(sessionToken(r))
	if err != nil || id == "" {
		httpx.WriteAPIError(w, http.StatusInternalServerError, "device_unknown", "could not identify this device")
		return "", false
	}
	return id, true
}

func (a *app) handleGetDeviceState(w http.ResponseWriter, r *http.Request) {
	id, ok := a.currentDeviceID(w, r)
	if !ok {
		return
	}
	state, err := store.DeviceUIState(a.db, id)
	if err != nil {
		httpx.WriteAPIError(w, http.StatusInternalServerError, "device_state_unavailable", "could not load device state")
		return
	}
	w.Header().Set("Content-Type", "application/json")
	_, _ = w.Write([]byte(state))
}

func (a *app) handlePutDeviceState(w http.ResponseWriter, r *http.Request) {
	var state deviceUIState
	if !httpx.DecodeJSON(w, r, &state, 4<<10) {
		return
	}
	id, ok := a.currentDeviceID(w, r)
	if !ok {
		return
	}
	state.clean()
	encoded, _ := json.Marshal(state)
	if err := store.SaveDeviceUIState(a.db, id, string(encoded)); err != nil {
		httpx.WriteAPIError(w, http.StatusInternalServerError, "device_state_save_failed", "could not save device state")
		return
	}
	httpx.WriteJSON(w, state)
}
