package server

import (
	"net/http"

	"vylk/internal/httpx"
	"vylk/internal/store"
)

// Verification does not create a vault, session, or migration checkpoint.
func (a *app) handleVaultSetupPassword(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	if !a.allowAttempt(w, r) {
		return
	}
	var body struct {
		Proof string `json:"proof"`
	}
	if !httpx.DecodeJSON(w, r, &body, 16<<10) {
		return
	}
	a.noteMu.Lock()
	defer a.noteMu.Unlock()
	current, err := store.GetSignIn(a.db)
	if err != nil {
		httpx.WriteAPIError(w, http.StatusInternalServerError, "vault_status_failed", "could not read vault status")
		return
	}
	if current.Vault != nil && current.Vault.Mode != store.VaultPreparing {
		httpx.WriteAPIError(w, http.StatusConflict, "vault_setup_unavailable", "encryption is already enabled")
		return
	}
	chosen := setupPassword(current)
	if chosen == nil {
		refuseUnchosenPassword(w)
		return
	}
	if !a.recordAttempt(w, r, proofMatches(body.Proof, chosen.Hash)) {
		return
	}
	httpx.WriteJSON(w, map[string]bool{"ok": true})
}

// setupPassword is what encryption is set up with: the chosen password, or what an unfinished
// setup started with, which older versions asked for separately. VYLK_PASSWORD never is, as
// the server knows it.
func setupPassword(current store.SignIn) *store.ChosenPassword {
	if current.Vault != nil {
		return current.Vault.Password()
	}
	return current.Chosen
}

func refuseUnchosenPassword(w http.ResponseWriter) {
	httpx.WriteAPIError(w, http.StatusConflict, "password_not_chosen", "choose your own password before you encrypt your notes")
}
