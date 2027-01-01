package server

import (
	"encoding/json"
	"net/http"

	"vylk/internal/httpx"
	"vylk/internal/password"
	"vylk/internal/store"
)

type vaultCredentialRequest struct {
	Kind            string          `json:"kind"`
	CurrentProof    string          `json:"current_proof"`
	CurrentRecovery bool            `json:"current_recovery"`
	NewProof        string          `json:"new_proof"`
	WrappedKey      json.RawMessage `json:"wrapped_key"`
	KDFSalt         string          `json:"kdf_salt"`
	KDFMemoryKiB    int             `json:"kdf_memory_kib"`
	KDFIterations   int             `json:"kdf_iterations"`
	SignOutOthers   *bool           `json:"sign_out_other_devices"`
	// Rewrap replaces only what the password is turned into, as today's cost is higher than
	// when it was chosen. Every device stays signed in.
	Rewrap bool `json:"rewrap"`
}

func (a *app) handleVaultCredentialChange(w http.ResponseWriter, r *http.Request) {
	if !a.allowAttempt(w, r) {
		return
	}
	var request vaultCredentialRequest
	if !httpx.DecodeJSON(w, r, &request, 32<<10) {
		return
	}
	next, validNext := decodeVaultProof(request.NewProof)
	if !validNext || !validWrappedKey(request.WrappedKey) ||
		(request.Kind != "master" && request.Kind != "recovery") ||
		(request.Kind == "recovery" && (request.KDFSalt != "" || request.KDFMemoryKiB != 0 || request.KDFIterations != 0)) ||
		(request.Rewrap && (request.Kind != "master" || request.CurrentRecovery)) {
		httpx.WriteAPIError(w, http.StatusBadRequest, "invalid_vault_credentials", "invalid vault credential change")
		return
	}
	a.noteMu.Lock()
	defer a.noteMu.Unlock()
	config, err := store.GetVaultConfig(a.db)
	if err != nil || config == nil || config.Mode != store.VaultReady {
		httpx.WriteAPIError(w, http.StatusConflict, "vault_unavailable", "encrypted vault is unavailable")
		return
	}
	expected := config.AuthHash
	if request.CurrentRecovery {
		expected = config.RecoveryHash
	}
	if !a.recordAttempt(w, r, proofMatches(request.CurrentProof, expected)) {
		return
	}
	if request.Kind == "master" {
		chosen := store.ChosenPassword{Hash: password.Hash(next), KDF: password.KDF{ID: config.VaultID, Salt: request.KDFSalt,
			MemoryKiB: request.KDFMemoryKiB, Iterations: request.KDFIterations}}
		if !validNewKDF(chosen.KDF) {
			httpx.WriteAPIError(w, http.StatusBadRequest, "invalid_vault_kdf", "invalid vault key derivation settings")
			return
		}
		if !request.Rewrap && !a.refuseStartingPassword(w, chosen) {
			return
		}
	}
	tx, err := a.db.Begin()
	if err != nil {
		httpx.WriteAPIError(w, http.StatusInternalServerError, "credential_change_failed", "could not update vault credentials")
		return
	}
	defer tx.Rollback()
	if request.Kind == "master" {
		_, err = tx.Exec(`UPDATE vault_config SET kdf_salt = ?, kdf_memory_kib = ?,
			kdf_iterations = ?, auth_hash = ?, wrapped_key = ? WHERE id = 1`,
			request.KDFSalt, request.KDFMemoryKiB, request.KDFIterations,
			password.Hash(next), string(request.WrappedKey))
	} else {
		_, err = tx.Exec(`UPDATE vault_config SET recovery_hash = ?, wrapped_recovery_key = ? WHERE id = 1`,
			password.Hash(next), string(request.WrappedKey))
	}
	if err != nil {
		httpx.WriteAPIError(w, http.StatusInternalServerError, "credential_change_failed", "could not update vault credentials")
		return
	}
	if !request.Rewrap {
		if err := a.sessions.RevokeCredentials(tx, sessionToken(r), request.SignOutOthers == nil || *request.SignOutOthers); err != nil {
			httpx.WriteAPIError(w, http.StatusInternalServerError, "credential_change_failed", "could not revoke old sessions")
			return
		}
	}
	if err := tx.Commit(); err != nil {
		httpx.WriteAPIError(w, http.StatusInternalServerError, "credential_change_failed", "could not commit vault credential change")
		return
	}
	if !request.Rewrap {
		// The client obtains a fresh session with the new proof before resuming sync.
		a.dropSessionCookie(w, r)
	}
	httpx.WriteJSON(w, map[string]any{"ok": true})
}
