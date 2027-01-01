package server

import (
	"bytes"
	"crypto/subtle"
	"io"
	"log"
	"net/http"
	"strconv"
	"sync"

	"vylk/internal/httpx"
	"vylk/internal/password"
	"vylk/internal/store"
)

// passwordAttempt is a password as the browser sends it: VYLK_PASSWORD as it is, and one someone
// chose only as its proof.
type passwordAttempt struct {
	Password string `json:"password"`
	Proof    string `json:"proof"`
}

func (a *app) opens(current store.SignIn, attempt passwordAttempt) bool {
	if current.Chosen == nil {
		return a.password != "" && subtle.ConstantTimeCompare([]byte(attempt.Password), []byte(a.password)) == 1
	}
	return attempt.Password == "" && proofMatches(attempt.Proof, current.Chosen.Hash)
}

func proofMatches(proof string, hash []byte) bool {
	decoded, ok := decodeVaultProof(proof)
	return ok && subtle.ConstantTimeCompare(password.Hash(decoded), hash) == 1
}

// allowAttempt refuses an address that sent too many wrong passwords. Every route that checks
// one asks it first, so that none of them can be used to guess.
func (a *app) allowAttempt(w http.ResponseWriter, r *http.Request) bool {
	retryAfter, err := a.rl.LoginRetryAfter(a.rl.RealIP(r))
	if err != nil {
		httpx.WriteAPIError(w, http.StatusInternalServerError, "login_rate_limit_failed", "could not check login rate limit")
		return false
	}
	if retryAfter > 0 {
		w.Header().Set("Retry-After", strconv.Itoa(retryAfter))
		httpx.WriteJSONStatus(w, http.StatusTooManyRequests, map[string]any{
			"error": "too many login attempts", "code": "login_rate_limited", "retry_after": retryAfter,
		})
		return false
	}
	return true
}

// recordAttempt counts the attempt, and refuses a wrong one.
func (a *app) recordAttempt(w http.ResponseWriter, r *http.Request, valid bool) bool {
	if err := a.rl.RecordLoginAttempt(a.rl.RealIP(r), valid); err != nil {
		httpx.WriteAPIError(w, http.StatusInternalServerError, "login_rate_limit_failed", "could not record login attempt")
		return false
	}
	if !valid {
		// Not 401, which would sign the device out.
		httpx.WriteAPIError(w, http.StatusForbidden, "invalid_credentials", "wrong password")
	}
	return valid
}

func passwordSettings(kdf password.KDF) map[string]any {
	return map[string]any{"id": kdf.ID, "algorithm": "argon2id13", "salt": kdf.Salt,
		"memoryKiB": kdf.MemoryKiB, "iterations": kdf.Iterations}
}

// validNewKDF holds a new password to at least today's cost.
func validNewKDF(kdf password.KDF) bool {
	_, validID := decodeVaultIdentifier(kdf.ID)
	_, validSalt := decodeVaultIdentifier(kdf.Salt)
	return validID && validSalt &&
		kdf.MemoryKiB >= password.MemoryKiB && kdf.MemoryKiB <= 256*1024 &&
		kdf.Iterations >= password.Iterations && kdf.Iterations <= 10
}

type passwordChangeRequest struct {
	CurrentPassword string `json:"current_password"`
	CurrentProof    string `json:"current_proof"`
	PasswordID      string `json:"password_id"`
	Salt            string `json:"salt"`
	MemoryKiB       int    `json:"memory_kib"`
	Iterations      int    `json:"iterations"`
	Proof           string `json:"proof"`
	SignOutOthers   *bool  `json:"sign_out_other_devices"`
}

// handlePasswordChange replaces the password while encryption is off. VYLK_PASSWORD never opens
// this database again. handleVaultCredentialChange does the same for an encrypted vault.
func (a *app) handlePasswordChange(w http.ResponseWriter, r *http.Request) {
	if !a.allowAttempt(w, r) {
		return
	}
	var request passwordChangeRequest
	if !httpx.DecodeJSON(w, r, &request, 16<<10) {
		return
	}
	kdf := password.KDF{ID: request.PasswordID, Salt: request.Salt, MemoryKiB: request.MemoryKiB, Iterations: request.Iterations}
	proof, validProof := decodeVaultProof(request.Proof)
	if !validProof || !validNewKDF(kdf) || request.CurrentProof != "" && request.CurrentPassword != "" {
		httpx.WriteAPIError(w, http.StatusBadRequest, "invalid_password_change", "invalid password change")
		return
	}
	a.noteMu.Lock()
	defer a.noteMu.Unlock()
	current, err := store.GetSignIn(a.db)
	if err != nil {
		httpx.WriteAPIError(w, http.StatusInternalServerError, "vault_status_failed", "could not read vault status")
		return
	}
	if current.Vault != nil {
		httpx.WriteAPIError(w, http.StatusConflict, "vault_changed", "encryption was turned on; reload Vylk")
		return
	}
	if !a.recordAttempt(w, r, a.opens(current, passwordAttempt{request.CurrentPassword, request.CurrentProof})) {
		return
	}
	next := store.ChosenPassword{KDF: kdf, Hash: password.Hash(proof)}
	if !a.refuseStartingPassword(w, next) {
		return
	}
	tx, err := a.db.Begin()
	if err == nil {
		defer tx.Rollback()
		err = store.SetChosenPasswordTx(tx, next)
	}
	if err == nil {
		err = a.sessions.RevokeCredentials(tx, sessionToken(r), request.SignOutOthers == nil || *request.SignOutOthers)
	}
	if err == nil {
		err = tx.Commit()
	}
	if err != nil {
		httpx.WriteAPIError(w, http.StatusInternalServerError, "password_change_failed", "could not change the password")
		return
	}
	// The browser signs in again with the new password.
	a.dropSessionCookie(w, r)
	httpx.WriteJSON(w, map[string]any{"ok": true})
}

// refuseStartingPassword refuses VYLK_PASSWORD as a new password.
func (a *app) refuseStartingPassword(w http.ResponseWriter, next store.ChosenPassword) bool {
	if a.usesStartingPassword(&next) {
		httpx.WriteAPIError(w, http.StatusBadRequest, "starting_password_reused", "choose a password other than VYLK_PASSWORD")
		return false
	}
	return true
}

// startingPassword remembers whether VYLK_PASSWORD was the password last asked about, as
// finding out takes the time a password takes to guess.
type startingPassword struct {
	mu   sync.Mutex
	hash []byte
	uses bool
}

// usesStartingPassword says whether VYLK_PASSWORD opens this server, also when someone chose it
// or encrypted notes with it. A public demo's password cannot change, so nobody is told.
func (a *app) usesStartingPassword(chosen *store.ChosenPassword) bool {
	if a.password == "" || a.disableVaultChanges {
		return false
	}
	if chosen == nil {
		return true
	}
	a.starting.mu.Lock()
	defer a.starting.mu.Unlock()
	if !bytes.Equal(a.starting.hash, chosen.Hash) {
		proof, err := chosen.Proof(a.password)
		if err != nil {
			log.Printf("check VYLK_PASSWORD: %v", err)
			return false
		}
		a.starting.uses = subtle.ConstantTimeCompare(password.Hash(proof), chosen.Hash) == 1
		a.starting.hash = chosen.Hash
	}
	return a.starting.uses
}

// handleCommonPasswords serves the passwords that a new one is checked against in the browser.
func handleCommonPasswords(w http.ResponseWriter, _ *http.Request) {
	w.Header().Set("Content-Type", "text/plain; charset=utf-8")
	_, _ = io.WriteString(w, password.Common)
}
