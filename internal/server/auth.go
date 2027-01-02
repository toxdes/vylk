package server

import (
	"database/sql"
	"net/http"
	"sync"

	"vylk/internal/ai"
	"vylk/internal/auth"
	"vylk/internal/event"
	"vylk/internal/httpx"
	notepkg "vylk/internal/note"
	"vylk/internal/store"
)

type app struct {
	aiMu                sync.Mutex
	ai                  *ai.Manager
	aiConcurrency       int
	db                  *sql.DB
	instanceID          string
	noteMu              sync.Mutex
	sessions            *auth.SessionStore
	password            string // VYLK_PASSWORD, which opens the server until someone chooses their own.
	starting            startingPassword
	disableVaultChanges bool
	notesDir            string
	noteCache           *notepkg.Cache
	rl                  *auth.RateLimiter
	events              *event.Broker
	assets              *assetBackend
	// Closed when the server shuts down; event streams never end on their own.
	streamsClosed chan struct{}
}

func (a *app) isSecureRequest(r *http.Request) bool {
	return r.TLS != nil || (a.rl.TrustProxy() && r.Header.Get("X-Forwarded-Proto") == "https")
}

func (a *app) auth(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		token := sessionToken(r)
		if token == "" {
			httpx.WriteAPIError(w, http.StatusUnauthorized, "authentication_required", "unauthorized")
			return
		}
		valid, renewed := a.sessions.ValidAndRenew(token)
		if !valid {
			httpx.WriteAPIError(w, http.StatusUnauthorized, "authentication_required", "unauthorized")
			return
		}
		if renewed {
			a.setSessionCookie(w, r, token)
		}
		next(w, r)
	}
}

func (a *app) setSessionCookie(w http.ResponseWriter, r *http.Request, token string) {
	http.SetCookie(w, &http.Cookie{
		Name:     "session",
		Value:    token,
		Path:     "/",
		HttpOnly: true,
		Secure:   a.isSecureRequest(r),
		SameSite: http.SameSiteLaxMode,
		MaxAge:   int(auth.SessionLifetime.Seconds()),
	})
}

func (a *app) handleCheck(w http.ResponseWriter, r *http.Request) {
	current, err := store.GetSignIn(a.db)
	if err != nil {
		httpx.WriteAPIError(w, http.StatusInternalServerError, "vault_status_failed", "could not read vault status")
		return
	}
	mode := "legacy"
	var epoch int64
	if current.Vault != nil {
		mode, epoch = current.Vault.Mode, current.Vault.Epoch
	}
	httpx.WriteJSON(w, map[string]any{
		"ok":                true,
		"version":           version,
		"revision":          appRevision,
		"instance_id":       a.instanceID,
		"vault_mode":        mode,
		"vault_epoch":       epoch,
		"starting_password": a.usesStartingPassword(current.Chosen),
	})
}

func (a *app) handleLogout(w http.ResponseWriter, r *http.Request) {
	token := sessionToken(r)
	if token != "" {
		a.aiMu.Lock()
		if a.ai != nil {
			a.ai.CloseOwner(ai.Owner(token))
		}
		a.aiMu.Unlock()
	}
	// A replacement database cannot recognize the old session, but the browser
	// must still be able to clear its cookie. Only live sessions revoke devices.
	if token != "" && a.sessions.Valid(token) {
		id, err := a.sessions.DeviceID(token)
		if err != nil || a.sessions.RevokeDevice(id) != nil {
			httpx.WriteAPIError(w, http.StatusInternalServerError, "logout_failed", "could not sign out device")
			return
		}
		a.abandonDeviceUploads(id)
	}
	a.dropSessionCookie(w, r)
	w.WriteHeader(http.StatusNoContent)
}

func (a *app) dropSessionCookie(w http.ResponseWriter, r *http.Request) {
	http.SetCookie(w, &http.Cookie{Name: "session", Path: "/", MaxAge: -1,
		HttpOnly: true, Secure: a.isSecureRequest(r), SameSite: http.SameSiteLaxMode})
}

// dropBrowserCache makes the browser forget the plaintext files it kept. Browsers obey it on
// HTTPS and localhost only. Chromium hands over the answer once it has gone through its whole
// cache, which can take many seconds, so nothing should wait for that.
func dropBrowserCache(w http.ResponseWriter) { w.Header().Set("Clear-Site-Data", `"cache"`) }

func (a *app) handleLogin(w http.ResponseWriter, r *http.Request) {
	if !a.allowAttempt(w, r) {
		return
	}
	var body struct {
		passwordAttempt
		RecoveryProof string `json:"recovery_proof"`
	}
	if !httpx.DecodeJSON(w, r, &body, 16<<10) {
		return
	}
	if body.Password != "" && (body.Proof != "" || body.RecoveryProof != "") || body.Proof != "" && body.RecoveryProof != "" {
		httpx.WriteAPIError(w, 400, "invalid_request", "choose one sign-in method")
		return
	}
	// Keep proof verification and session creation atomic with credential
	// replacement and migration cutover, which revoke all existing sessions.
	a.noteMu.Lock()
	defer a.noteMu.Unlock()
	current, err := store.GetSignIn(a.db)
	if err != nil {
		httpx.WriteAPIError(w, http.StatusInternalServerError, "vault_status_failed", "could not read vault status")
		return
	}
	encrypted := current.Vault != nil && current.Vault.Mode != store.VaultPreparing
	valid := false
	if encrypted && body.RecoveryProof != "" {
		valid = proofMatches(body.RecoveryProof, current.Vault.RecoveryHash)
	} else {
		valid = a.opens(current, body.passwordAttempt)
	}
	if !valid {
		a.rl.RecordLoginAttempt(a.rl.RealIP(r), false)
		httpx.WriteAPIError(w, http.StatusUnauthorized, "invalid_credentials", "wrong password")
		return
	}
	a.rl.RecordLoginAttempt(a.rl.RealIP(r), true)
	token, err := a.createBrowserSession(w, r)
	if err != nil {
		httpx.WriteAPIError(w, http.StatusInternalServerError, "create_session_failed", "could not create session")
		return
	}
	a.setSessionCookie(w, r, token)
	result := map[string]any{
		"ok":                true,
		"version":           version,
		"revision":          appRevision,
		"instance_id":       a.instanceID,
		"starting_password": a.usesStartingPassword(current.Chosen),
	}
	if encrypted {
		result["vault_keys"] = vaultKeys(current.Vault)
	}
	httpx.WriteJSON(w, result)
}
