package server

import (
	"crypto/sha256"
	"crypto/subtle"
	"database/sql"
	"encoding/base64"
	"net/http"
	"strconv"
	"sync"

	"vylk/internal/ai"
	"vylk/internal/auth"
	"vylk/internal/event"
	"vylk/internal/httpx"
	notepkg "vylk/internal/note"
	"vylk/internal/store"
)

type app struct {
	aiMu                   sync.Mutex
	ai                     *ai.Manager
	aiConcurrency          int
	db                     *sql.DB
	instanceID             string
	noteMu                 sync.Mutex
	sessions               *auth.SessionStore
	password               string
	requireStrongPasswords bool
	disableVaultChanges    bool
	notesDir               string
	noteCache              *notepkg.Cache
	rl                     *auth.RateLimiter
	events                 *event.Broker
	assets                 *assetBackend
	// Closed when the server shuts down; event streams never end on their own.
	streamsClosed chan struct{}
}

func (a *app) isSecureRequest(r *http.Request) bool {
	return r.TLS != nil || (a.rl.TrustProxy() && r.Header.Get("X-Forwarded-Proto") == "https")
}

func (a *app) auth(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		c, err := r.Cookie("session")
		if err != nil {
			httpx.WriteAPIError(w, http.StatusUnauthorized, "authentication_required", "unauthorized")
			return
		}
		valid, renewed := a.sessions.ValidAndRenew(c.Value)
		if !valid {
			httpx.WriteAPIError(w, http.StatusUnauthorized, "authentication_required", "unauthorized")
			return
		}
		if renewed {
			a.setSessionCookie(w, r, c.Value)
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
	config, err := store.GetVaultConfig(a.db)
	if err != nil {
		httpx.WriteAPIError(w, http.StatusInternalServerError, "vault_status_failed", "could not read vault status")
		return
	}
	mode := "legacy"
	var epoch int64
	if config != nil {
		mode, epoch = config.Mode, config.Epoch
	}
	httpx.WriteJSON(w, map[string]any{
		"ok":          true,
		"version":     version,
		"revision":    appRevision,
		"instance_id": a.instanceID,
		"vault_mode":  mode,
		"vault_epoch": epoch,
	})
}

func (a *app) handleLogout(w http.ResponseWriter, r *http.Request) {
	c, _ := r.Cookie("session")
	if c != nil {
		a.aiMu.Lock()
		if a.ai != nil {
			a.ai.CloseOwner(ai.Owner(c.Value))
		}
		a.aiMu.Unlock()
	}
	// A replacement database cannot recognize the old session, but the browser
	// must still be able to clear its cookie. Only live sessions revoke devices.
	if c != nil && a.sessions.Valid(c.Value) {
		id, err := a.sessions.DeviceID(c.Value)
		if err != nil || a.sessions.RevokeDevice(id) != nil {
			httpx.WriteAPIError(w, http.StatusInternalServerError, "logout_failed", "could not sign out device")
			return
		}
		a.abandonDeviceUploads(id)
	}
	http.SetCookie(w, &http.Cookie{
		Name:     "session",
		Value:    "",
		Path:     "/",
		MaxAge:   -1,
		HttpOnly: true,
		Secure:   a.isSecureRequest(r),
		SameSite: http.SameSiteLaxMode,
	})
	dropBrowserCache(w)
	w.WriteHeader(http.StatusNoContent)
}

// dropBrowserCache makes the browser forget the plaintext files it kept. Browsers obey it on
// HTTPS and localhost only.
func dropBrowserCache(w http.ResponseWriter) { w.Header().Set("Clear-Site-Data", `"cache"`) }

func (a *app) handleLogin(w http.ResponseWriter, r *http.Request) {
	ip := a.rl.RealIP(r)
	retryAfter, err := a.rl.LoginRetryAfter(ip)
	if err != nil {
		httpx.WriteAPIError(w, http.StatusInternalServerError, "login_rate_limit_failed", "could not check login rate limit")
		return
	}
	if retryAfter > 0 {
		w.Header().Set("Retry-After", strconv.Itoa(retryAfter))
		httpx.WriteJSONStatus(w, http.StatusTooManyRequests, map[string]any{
			"error":       "too many login attempts",
			"code":        "login_rate_limited",
			"retry_after": retryAfter,
		})
		return
	}
	var body struct {
		Password      string `json:"password"`
		Proof         string `json:"proof"`
		RecoveryProof string `json:"recovery_proof"`
	}
	if !httpx.DecodeJSON(w, r, &body, 16<<10) {
		return
	}
	// Keep proof verification and session creation atomic with credential
	// replacement and migration cutover, which revoke all existing sessions.
	a.noteMu.Lock()
	defer a.noteMu.Unlock()
	config, err := store.GetVaultConfig(a.db)
	if err != nil {
		httpx.WriteAPIError(w, http.StatusInternalServerError, "vault_status_failed", "could not read vault status")
		return
	}
	valid := false
	if config == nil || config.Mode == store.VaultPreparing {
		valid = a.password != "" && subtle.ConstantTimeCompare([]byte(body.Password), []byte(a.password)) == 1
	} else if body.Password == "" {
		proof := body.Proof
		expected := config.AuthHash
		if body.RecoveryProof != "" {
			proof, expected = body.RecoveryProof, config.RecoveryHash
		}
		if decoded, decodeErr := base64.RawURLEncoding.Strict().DecodeString(proof); decodeErr == nil && len(decoded) == 32 {
			sum := sha256.Sum256(decoded)
			valid = subtle.ConstantTimeCompare(sum[:], expected) == 1
		}
	}
	if !valid {
		a.rl.RecordLoginAttempt(ip, false)
		httpx.WriteAPIError(w, http.StatusUnauthorized, "invalid_credentials", "wrong password")
		return
	}
	a.rl.RecordLoginAttempt(ip, true)
	token, err := a.createBrowserSession(w, r)
	if err != nil {
		httpx.WriteAPIError(w, http.StatusInternalServerError, "create_session_failed", "could not create session")
		return
	}
	a.setSessionCookie(w, r, token)
	result := map[string]any{
		"ok":          true,
		"version":     version,
		"revision":    appRevision,
		"instance_id": a.instanceID,
	}
	if config != nil && config.Mode != store.VaultPreparing {
		result["vault_keys"] = vaultKeys(config)
	}
	httpx.WriteJSON(w, result)
}
