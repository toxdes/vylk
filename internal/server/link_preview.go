package server

import (
	"errors"
	"net/http"

	"vylk/internal/httpx"
	"vylk/internal/linkpreview"
	"vylk/internal/store"
)

// handleLinkPreview reads a web page that a note links to. The address is in the body, which
// proxies and logs in front of the server do not record.
func (a *app) handleLinkPreview(fetcher *linkpreview.Fetcher) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		vault, err := store.GetVaultConfig(a.db)
		if err != nil {
			httpx.WriteAPIError(w, http.StatusInternalServerError, "link_preview_failed", "could not read preferences")
			return
		}
		prefs, err := store.GetPrefs(a.db)
		if err != nil {
			httpx.WriteAPIError(w, http.StatusInternalServerError, "link_preview_failed", "could not read preferences")
			return
		}
		// With encryption on, each device decides, and does not ask while it has them off.
		if (vault == nil || vault.Mode == store.VaultPreparing) && !prefs.LinkPreviews {
			httpx.WriteAPIError(w, http.StatusForbidden, "link_previews_disabled", "link previews are off")
			return
		}
		var input struct {
			URL string `json:"url"`
		}
		if !httpx.DecodeJSON(w, r, &input, 8<<10) {
			return
		}
		w.Header().Set("Cache-Control", "no-store")
		preview, err := fetcher.Fetch(r.Context(), input.URL)
		if errors.Is(err, linkpreview.ErrAddress) {
			httpx.WriteAPIError(w, http.StatusBadRequest, "invalid_address", "not a web address")
			return
		}
		// A page that cannot be read is an ordinary answer: it says nothing about itself.
		httpx.WriteJSON(w, preview)
	}
}
