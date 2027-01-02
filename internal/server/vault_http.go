package server

import (
	"encoding/base64"
	"encoding/json"
	jsonv2 "encoding/json/v2"
	"net/http"
	"strings"

	"vylk/internal/httpx"
	notepkg "vylk/internal/note"
	"vylk/internal/notesync"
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
	if body.Proof != "" && body.RecoveryProof != "" {
		httpx.WriteAPIError(w, 400, "invalid_request", "choose one proof")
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
	q := requestQuery(r)
	if q.Has("only") && q.Get("only") != "cache" {
		httpx.WriteAPIError(w, 400, "invalid_query", "invalid browser clearing option")
		return
	}
	if q.Has("only") {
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
	if len(value) != 43 {
		return nil, false
	}
	decoded, err := base64.RawURLEncoding.Strict().DecodeString(value)
	return decoded, err == nil && len(decoded) == 32
}

func decodeVaultIdentifier(value string) ([]byte, bool) {
	if len(value) != 22 {
		return nil, false
	}
	decoded, err := base64.RawURLEncoding.Strict().DecodeString(value)
	return decoded, err == nil && len(decoded) == 16
}

func validVaultEnvelope(raw json.RawMessage) bool { return vaultCiphertextLength(raw, true) >= 16 }

func validAssetEnvelope(raw json.RawMessage) bool {
	return len(raw) <= notesync.MaxAssetMetaBytes && validVaultEnvelope(raw)
}

func validWrappedKey(raw json.RawMessage) bool {
	// A wrapped 32-byte key carries a 16-byte authentication tag.
	return len(raw) <= 1024 && vaultCiphertextLength(raw, true) == 48
}

func vaultCiphertextLength(raw json.RawMessage, strict bool) int {
	var envelope struct {
		Version    int    `json:"v"`
		Nonce      string `json:"nonce"`
		Ciphertext string `json:"ciphertext"`
	}
	// Earlier releases ignored extra members in already stored envelopes.
	var err error
	if strict {
		err = jsonv2.Unmarshal(raw, &envelope, jsonv2.RejectUnknownMembers(true))
	} else {
		err = json.Unmarshal(raw, &envelope)
	}
	if err != nil || envelope.Version != 1 {
		return -1
	}
	nonce, validNonce := base64URLLength(envelope.Nonce)
	ciphertext, validCiphertext := base64URLLength(envelope.Ciphertext)
	if !validNonce || nonce != 12 || !validCiphertext {
		return -1
	}
	return ciphertext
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

// Each legacy metadata byte can expand to six JSON escape bytes. Account
// for base64 expansion, the authentication tag, and envelope/field overhead.
const maxSummaryBytes = (notepkg.MaxTitleBytes+notepkg.MaxTagsBytes)*6*4/3 + 1024

func validVaultSummary(raw json.RawMessage) bool {
	return len(raw) <= maxSummaryBytes && validVaultEnvelope(raw)
}
