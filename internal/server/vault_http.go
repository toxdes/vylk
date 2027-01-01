package server

import (
	"encoding/base64"
	"encoding/json"
	"net/http"
	"strings"

	"vylk/internal/httpx"
	notepkg "vylk/internal/note"
	"vylk/internal/store"
)

func (a *app) handleVaultBootstrap(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	current, err := store.GetSignIn(a.db)
	if err != nil {
		httpx.WriteAPIError(w, http.StatusInternalServerError, "vault_status_failed", "could not read vault status")
		return
	}
	answer := map[string]any{"mode": "legacy", "version": version, "revision": appRevision, "instance_id": a.instanceID}
	config := current.Vault
	if config != nil {
		answer["mode"], answer["vault_id"], answer["epoch"] = config.Mode, config.VaultID, config.Epoch
		answer["kdf"] = passwordSettings(config.Password().KDF)
	}
	// Without these settings, VYLK_PASSWORD signs in.
	if current.Chosen != nil && (config == nil || config.Mode == store.VaultPreparing) {
		answer["password"] = passwordSettings(current.Chosen.KDF)
	}
	if a.disableVaultChanges {
		answer["changes_disabled"] = true
	}
	httpx.WriteJSON(w, answer)
}

// handleVaultKeys hands out the wrapped keys only for a correct password or recovery key, as
// whoever has them can guess the password without the server.
func (a *app) handleVaultKeys(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	if !a.allowAttempt(w, r) {
		return
	}
	var body struct {
		Proof         string `json:"proof"`
		RecoveryProof string `json:"recovery_proof"`
	}
	if !httpx.DecodeJSON(w, r, &body, 16<<10) {
		return
	}
	config, err := store.GetVaultConfig(a.db)
	if err != nil {
		httpx.WriteAPIError(w, http.StatusInternalServerError, "vault_status_failed", "could not read vault status")
		return
	}
	if config == nil {
		httpx.WriteAPIError(w, http.StatusConflict, "vault_not_encrypted", "vault encryption is not active")
		return
	}
	proof, hash := body.Proof, config.AuthHash
	if body.RecoveryProof != "" {
		proof, hash = body.RecoveryProof, config.RecoveryHash
	}
	if !a.recordAttempt(w, r, proofMatches(proof, hash)) {
		return
	}
	httpx.WriteJSON(w, vaultKeys(config))
}

// handleClearBrowser makes the browser delete all that it stores for this site, or only the
// files it cached. The header
// proves that the app asks: another site's page cannot send it, and would delete unsent notes.
func (a *app) handleClearBrowser(w http.ResponseWriter, r *http.Request) {
	if r.Header.Get("X-Vylk-Vault-Protocol") != "1" {
		httpx.WriteAPIError(w, http.StatusUpgradeRequired, "encrypted_client_required", "update Vylk to clear this browser")
		return
	}
	if r.URL.Query().Get("only") == "cache" {
		dropBrowserCache(w)
	} else {
		w.Header().Set("Clear-Site-Data", `"storage"`)
	}
	w.WriteHeader(http.StatusNoContent)
}

// vaultKeys is what a device needs to unlock the vault with its credential.
func vaultKeys(config *store.VaultConfig) map[string]any {
	return map[string]any{
		"vault_id": config.VaultID, "epoch": config.Epoch,
		"wrapped_key":          json.RawMessage(config.WrappedKey),
		"wrapped_recovery_key": json.RawMessage(config.WrappedRecoveryKey),
	}
}

func decodeVaultProof(value string) ([]byte, bool) {
	decoded, err := base64.RawURLEncoding.Strict().DecodeString(value)
	return decoded, err == nil && len(decoded) == 32
}

func decodeVaultIdentifier(value string) ([]byte, bool) {
	decoded, err := base64.RawURLEncoding.Strict().DecodeString(value)
	return decoded, err == nil && len(decoded) == 16
}

func validVaultEnvelope(raw json.RawMessage) bool {
	var envelope struct {
		Version    int    `json:"v"`
		Nonce      string `json:"nonce"`
		Ciphertext string `json:"ciphertext"`
	}
	if err := json.Unmarshal(raw, &envelope); err != nil || envelope.Version != 1 {
		return false
	}
	nonce, validNonce := base64URLLength(envelope.Nonce)
	ciphertext, validCiphertext := base64URLLength(envelope.Ciphertext)
	return validNonce && nonce == 12 && validCiphertext && ciphertext >= 16
}

// base64URLLength checks a value and reports its decoded length. The bytes are ciphertext the
// server has no use for, so it decodes them in pieces into one small buffer.
func base64URLLength(value string) (int, bool) {
	// The decoder would skip line breaks.
	if strings.ContainsAny(value, "\r\n") {
		return 0, false
	}
	var piece [4096]byte
	var decoded [3072]byte
	length := 0
	for len(value) > 0 {
		n := copy(piece[:], value)
		value = value[n:]
		n, err := base64.RawURLEncoding.Strict().Decode(decoded[:], piece[:n])
		if err != nil {
			return 0, false
		}
		length += n
	}
	return length, true
}

func validVaultSummary(raw json.RawMessage) bool {
	// Each legacy metadata byte can expand to six JSON escape bytes. Account
	// for base64 expansion, the authentication tag, and envelope/field overhead.
	const maxSummaryBytes = (notepkg.MaxTitleBytes+notepkg.MaxTagsBytes)*6*4/3 + 1024
	return len(raw) <= maxSummaryBytes && validVaultEnvelope(raw)
}
