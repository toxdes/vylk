package server

import (
	"net/http"
	"strconv"
	"strings"
	"time"
)

const artificialRTTDelayEnv = "ARTIFICIAL_RTT_DELAY_MS"

// parseArtificialRTTDelay parses the development-only server-side latency
// injection setting. A zero or invalid value disables the delay.
func parseArtificialRTTDelay(raw string) time.Duration {
	milliseconds, err := strconv.ParseInt(strings.TrimSpace(raw), 10, 64)
	if err != nil || milliseconds <= 0 {
		return 0
	}
	const maxDelay = time.Minute
	if milliseconds > int64(maxDelay/time.Millisecond) {
		return maxDelay
	}
	return time.Duration(milliseconds) * time.Millisecond
}

// artificialRTTDelayMiddleware adds one server-side delay to each request.
// SSE is intentionally excluded because /api/events is a long-lived stream.
func artificialRTTDelayMiddleware(delay time.Duration, next http.Handler) http.Handler {
	if delay <= 0 {
		return next
	}
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/api/events" {
			next.ServeHTTP(w, r)
			return
		}
		timer := time.NewTimer(delay)
		defer timer.Stop()
		select {
		case <-timer.C:
			next.ServeHTTP(w, r)
		case <-r.Context().Done():
		}
	})
}

// securityHeaders lets pages reach only this server, Google Fonts and the given origins.
func securityHeaders(origins []string, next http.Handler) http.Handler {
	connect := strings.Join(append([]string{"'self' https://fonts.googleapis.com https://fonts.gstatic.com"}, origins...), " ")
	policy := "default-src 'self'; base-uri 'none'; object-src 'none'; frame-ancestors 'none'; form-action 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' https://fonts.googleapis.com; img-src 'self' https: data: blob:; media-src 'self' blob:; connect-src " + connect + "; worker-src 'self'; manifest-src 'self'; font-src 'self' https://fonts.gstatic.com"
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("Referrer-Policy", "same-origin")
		w.Header().Set("Content-Security-Policy", policy)
		next.ServeHTTP(w, r)
	})
}
