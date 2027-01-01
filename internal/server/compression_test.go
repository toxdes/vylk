package server

import (
	"bytes"
	"compress/gzip"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"vylk/internal/auth"
	notepkg "vylk/internal/note"
	"vylk/internal/web"
)

func serveCompressed(t *testing.T, handler http.HandlerFunc, acceptEncoding string) *httptest.ResponseRecorder {
	t.Helper()
	request := httptest.NewRequest(http.MethodGet, "/api/notes", nil)
	if acceptEncoding != "" {
		request.Header.Set("Accept-Encoding", acceptEncoding)
	}
	response := httptest.NewRecorder()
	compressJSON(handler)(response, request)
	return response
}

func TestCompressJSONGzipsLargeResponses(t *testing.T) {
	body := `{"notes":"` + strings.Repeat("markdown text ", 200) + `"}`
	handler := func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.Header().Set("X-Custom", "kept")
		w.WriteHeader(http.StatusCreated)
		for _, chunk := range []string{body[:10], body[10:apiGzipMinBytes], body[apiGzipMinBytes:]} {
			_, _ = io.WriteString(w, chunk)
		}
	}
	head := httptest.NewRequest(http.MethodHead, "/api/notes", nil)
	head.Header.Set("Accept-Encoding", "gzip")
	rec := httptest.NewRecorder()
	compressJSON(handler)(rec, head)
	if rec.Body.Len() != 0 || rec.Code != http.StatusCreated || rec.Header().Get("Content-Encoding") != "gzip" {
		t.Fatal("invalid HEAD response")
	}
	response := serveCompressed(t, handler, "gzip, deflate, br")
	if response.Code != http.StatusCreated || response.Header().Get("Content-Encoding") != "gzip" {
		t.Fatalf("status %d, encoding %q", response.Code, response.Header().Get("Content-Encoding"))
	}
	if response.Header().Get("X-Custom") != "kept" || response.Header().Get("Vary") != "Accept-Encoding" {
		t.Fatalf("headers = %v", response.Header())
	}
	if response.Body.Len() >= len(body)/2 {
		t.Fatalf("compressed %d of %d bytes", response.Body.Len(), len(body))
	}
	reader, err := gzip.NewReader(bytes.NewReader(response.Body.Bytes()))
	if err != nil {
		t.Fatal(err)
	}
	plain, _ := io.ReadAll(reader)
	if string(plain) != body {
		t.Fatal("decompressed body differs")
	}
}

func TestCompressJSONLeavesSmallOrUnacceptedResponsesPlain(t *testing.T) {
	large := strings.Repeat("x", 4096)
	for _, test := range []struct {
		name, accept, body string
	}{
		{"small body", "gzip", `{"ok":true}`},
		{"no gzip support", "", large},
		{"gzip refused", "gzip;q=0, br", large},
		{"zero weight", "gzip; q=0.000, br", large},
	} {
		response := serveCompressed(t, func(w http.ResponseWriter, _ *http.Request) {
			_, _ = io.WriteString(w, test.body)
		}, test.accept)
		if response.Header().Get("Content-Encoding") != "" || response.Body.String() != test.body {
			t.Errorf("%s: encoding %q, body changed", test.name, response.Header().Get("Content-Encoding"))
		}
	}
}

// Wrapped routes compress; routes left unwrapped (vault, events, small lists) do not.
func TestRouterCompressesOnlyMeasuredRoutes(t *testing.T) {
	db := testDatabase(t)
	sessions := auth.NewSessionStore(db)
	token, err := sessions.CreateDevice("", "Test browser")
	if err != nil {
		t.Fatal(err)
	}
	assets, err := web.New(web.DefaultName)
	if err != nil {
		t.Fatal(err)
	}
	a := &app{db: db, notesDir: t.TempDir(), sessions: sessions, password: "secret", noteCache: notepkg.NewCache()}
	handler := newHandler(a, assets, 0)
	note := `{"title":"A note title","tags":"work","content":"` + strings.Repeat("Some markdown body text. ", 20) + `"}`
	for range 10 {
		request := httptest.NewRequest(http.MethodPost, "/api/notes", strings.NewReader(note))
		request.AddCookie(&http.Cookie{Name: "session", Value: token})
		request.Header.Set("Content-Type", "application/json")
		response := httptest.NewRecorder()
		handler.ServeHTTP(response, request)
		if response.Code != http.StatusOK {
			t.Fatalf("create note = %d: %s", response.Code, response.Body.String())
		}
	}
	for path, want := range map[string]string{"/api/notes": "gzip", "/api/vault/bootstrap": "", "/api/devices": ""} {
		request := httptest.NewRequest(http.MethodGet, path, nil)
		request.AddCookie(&http.Cookie{Name: "session", Value: token})
		request.Header.Set("Accept-Encoding", "gzip")
		response := httptest.NewRecorder()
		handler.ServeHTTP(response, request)
		if response.Code != http.StatusOK || response.Header().Get("Content-Encoding") != want {
			t.Errorf("%s: status %d, encoding %q, want %q", path, response.Code, response.Header().Get("Content-Encoding"), want)
		}
	}
}
