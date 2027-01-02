package server

import (
	"bufio"
	"errors"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"unicode"
	"unicode/utf8"

	"vylk/internal/httpx"
)

func decimal(raw string) (int64, error) {
	if len(raw) == 0 || len(raw) > 19 || raw[0] < '0' || raw[0] > '9' {
		return 0, strconv.ErrSyntax
	}
	return strconv.ParseInt(raw, 10, 64)
}

func queryNumber(q url.Values, name string, fallback int64) (int64, error) {
	if !q.Has(name) {
		return fallback, nil
	}
	return decimal(q.Get(name))
}

func parseQuery(raw string) (url.Values, bool) {
	if raw == "" {
		return nil, true
	}
	if len(raw) > 8192 || strings.Count(raw, "&") >= 32 {
		return nil, false
	}
	q, err := url.ParseQuery(raw)
	if err != nil {
		return nil, false
	}
	if len(q.Get("direct")) > 128 {
		return nil, false
	}
	for name, values := range q {
		if name == "" || len(name) > 128 || !utf8.ValidString(name) || strings.ContainsFunc(name, unicode.IsControl) ||
			len(values) != 1 || !utf8.ValidString(values[0]) || strings.ContainsFunc(values[0], unicode.IsControl) {
			return nil, false
		}
	}
	return q, true
}

func requestQuery(r *http.Request) url.Values {
	if r.Form != nil || r.URL.RawQuery == "" {
		return r.Form
	}
	return r.URL.Query()
}

var (
	entityTag  = regexp.MustCompile(`^(?:W/)?"[!#-~\x80-\xff]*"$`)
	entityTags = regexp.MustCompile(`^(?:\*|(?:W/)?"[!#-~\x80-\xff]*"(?:[ \t]*,[ \t]*(?:W/)?"[!#-~\x80-\xff]*")*)$`)
)

// Cookies, proxy headers and Accept-Encoding come from other programs, and a request refused
// here gets no page at all. Their readers ignore what they cannot use instead.
func validHeaders(h http.Header) bool {
	for _, name := range []string{"Content-Type", "If-Match", "If-None-Match", "If-Range", "Range", "Upload-Offset", "Upload-SHA256", "X-Vylk-Instance-ID", "X-Vylk-Vault-Protocol", "User-Agent"} {
		if values := h.Values(name); len(values) > 1 || len(values) == 1 && len(values[0]) > 4096 {
			return false
		}
	}
	if s := h.Values("If-None-Match"); len(s) > 0 && !entityTags.MatchString(s[0]) {
		return false
	}
	if s := h.Get("If-Range"); len(h.Values("If-Range")) > 0 && !entityTag.MatchString(s) {
		if _, err := http.ParseTime(s); err != nil {
			return false
		}
	}
	if s := h.Get("X-Vylk-Instance-ID"); s != "" && !validHexID(s) {
		return false
	}
	if s := h.Get("X-Vylk-Vault-Protocol"); s != "" {
		if _, err := decimal(s); err != nil {
			return false
		}
	}
	return true
}

func validHexID(id string) bool {
	return len(id) == 32 && strings.Trim(id, "0123456789abcdefABCDEF") == ""
}

func validateInput(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if len(r.URL.Path) > 2048 || !utf8.ValidString(r.URL.Path) || strings.ContainsFunc(r.URL.Path, unicode.IsControl) {
			httpx.WriteAPIError(w, 400, "invalid_path", "invalid request path")
			return
		}
		var ok bool
		r.Form, ok = parseQuery(r.URL.RawQuery)
		if !ok {
			httpx.WriteAPIError(w, 400, "invalid_query", "invalid query parameters")
			return
		}
		if !validHeaders(r.Header) {
			httpx.WriteAPIError(w, 400, "invalid_header", "invalid request header")
			return
		}
		if r.Method == http.MethodGet || r.Method == http.MethodHead || r.Method == http.MethodDelete {
			if r.ContentLength > 0 || r.ContentLength < 0 && !emptyBody(r) {
				httpx.WriteAPIError(w, 413, "unexpected_body", "request body not allowed")
				return
			}
		}
		next.ServeHTTP(w, r)
	})
}

func emptyBody(r *http.Request) bool {
	var b [1]byte
	_, err := io.ReadFull(r.Body, b[:])
	return errors.Is(err, io.EOF)
}

// The app sends an empty object for some POST actions.
func emptyPost(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if r.ContentLength != 0 {
			// A proxy can send no body without saying so.
			body := bufio.NewReader(r.Body)
			if _, err := body.Peek(1); !errors.Is(err, io.EOF) {
				r.Body = struct {
					io.Reader
					io.Closer
				}{body, r.Body}
				if !httpx.DecodeJSON(w, r, &struct{}{}, 64) {
					return
				}
			}
		}
		next(w, r)
	}
}
