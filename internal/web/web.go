// Package web owns Vylk's embedded browser application and its HTTP delivery
// policy.
package web

import (
	"bytes"
	"crypto/sha256"
	"embed"
	"encoding/json"
	"fmt"
	"html"
	"io/fs"
	"net/http"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"
)

const (
	NameEnv             = "VYLK_APP_NAME"
	DefaultName         = "VYLK"
	AppNamePlaceholder  = "__VYLK_APP_NAME__"
	SiteBaseURL         = "https://vylk.app"
	DocsURL             = SiteBaseURL + "/docs/encryption.html"
	DocsURLPlaceholder  = "__VYLK_DOCS_URL__"
	MaxNameRunes        = 64
	RevisionPlaceholder = "__VYLK_APP_REVISION__"
)

//go:embed static
var embedded embed.FS

var zeroTime time.Time

// revisionFiles is the production frontend surface. Test and development-only
// files stay out of the fingerprint so they cannot trigger client updates.
var revisionFiles = []string{
	"static/index.html",
	"static/style.css",
	"static/vendor/marked.min.js",
	"static/vendor/temml.min.js",
	"static/vendor/libsodium-sumo.min.js",
	"static/vendor/bip39.min.js",
	"static/manifest.json",
	"static/favicon.ico",
	"static/icon-192.png",
	"static/icon-512.png",
	"static/icon-maskable-512.png",
	"static/sw.js",
}

// Assets is an immutable, configured view of the embedded web application.
type Assets struct {
	name     string
	revision string
	shell    []byte
	// shellGzip is the shell compressed once at startup; its placeholders are filled
	// at startup, so it cannot be precompressed at build time.
	shellGzip []byte
	static    *staticFiles
}

// New configures the app. origins lists the other servers its pages may reach: an installed
// app keeps the policy it was installed with, so a change needs a new revision.
func New(name string, origins ...string) (*Assets, error) {
	revision := Revision(name, origins...)
	shell, err := renderAppShell(name, revision)
	if err != nil {
		return nil, err
	}
	files, err := fs.Sub(embedded, "static")
	if err != nil {
		return nil, err
	}
	return &Assets{
		name:      name,
		revision:  revision,
		shell:     shell,
		shellGzip: gzipBytes(shell),
		static:    &staticFiles{files: files},
	}, nil
}

func (a *Assets) Revision() string { return a.revision }

func ConfiguredName(raw string) (string, error) {
	name := strings.TrimSpace(raw)
	if name == "" {
		return DefaultName, nil
	}
	if !utf8.ValidString(name) {
		return "", fmt.Errorf("%s must contain valid UTF-8", NameEnv)
	}
	if utf8.RuneCountInString(name) > MaxNameRunes {
		return "", fmt.Errorf("%s must be at most %d characters", NameEnv, MaxNameRunes)
	}
	for _, r := range name {
		if unicode.IsControl(r) {
			return "", fmt.Errorf("%s must not contain control characters", NameEnv)
		}
	}
	return name, nil
}

func Revision(name string, origins ...string) string {
	return revisionOf(embedded, name, origins...)
}

func revisionOf(files fs.FS, name string, origins ...string) string {
	hash := sha256.New()
	_, _ = hash.Write([]byte("app-name\x00" + name + "\x00"))
	for _, origin := range origins {
		_, _ = hash.Write([]byte("origin\x00" + origin + "\x00"))
	}
	for _, path := range revisionFiles {
		// Release builds embed text assets only as gzip and Brotli copies.
		data, err := fs.ReadFile(files, path)
		if err != nil {
			data, err = fs.ReadFile(files, path+".gz")
		}
		if err != nil {
			return "unknown"
		}
		_, _ = hash.Write([]byte(path))
		_, _ = hash.Write(data)
	}
	// WalkDir is lexically ordered. Automatically fingerprint runtime modules so
	// adding a module cannot leave the offline shell on an unchanged revision.
	err := fs.WalkDir(files, "static/js", func(path string, entry fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		script := strings.TrimSuffix(path, ".gz")
		if entry.IsDir() || !strings.HasSuffix(script, ".js") || strings.HasSuffix(script, ".test.js") {
			return nil
		}
		data, err := fs.ReadFile(files, path)
		if err != nil {
			return err
		}
		_, _ = hash.Write([]byte(path))
		_, _ = hash.Write(data)
		return nil
	})
	if err != nil {
		return "unknown"
	}
	return fmt.Sprintf("%x", hash.Sum(nil)[:8])
}

func renderAppShell(name, revision string) ([]byte, error) {
	shell, err := embedded.ReadFile("static/index.html")
	if err != nil {
		return nil, err
	}
	if !bytes.Contains(shell, []byte(AppNamePlaceholder)) {
		return nil, fmt.Errorf("static app shell is missing the app name placeholder")
	}
	shell = bytes.ReplaceAll(shell, []byte(AppNamePlaceholder), []byte(html.EscapeString(name)))
	shell = bytes.ReplaceAll(shell, []byte(RevisionPlaceholder), []byte(revision))
	return bytes.ReplaceAll(shell, []byte(DocsURLPlaceholder), []byte(DocsURL)), nil
}

func (a *Assets) serveShell(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-cache, no-transform")
	w.Header().Add("Vary", "Accept-Encoding")
	if accepts(r.Header.Get("Accept-Encoding"), "gzip") {
		if !unchanged(w, r, a.revision, "gzip") {
			writeEncoded(w, r, "text/html; charset=utf-8", "gzip", a.shellGzip)
		}
		return
	}
	if unchanged(w, r, a.revision, "identity") {
		return
	}
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	http.ServeContent(w, r, "index.html", zeroTime, bytes.NewReader(a.shell))
}

func (a *Assets) Manifest(w http.ResponseWriter, _ *http.Request) {
	manifest := struct {
		Name            string         `json:"name"`
		ShortName       string         `json:"short_name"`
		Description     string         `json:"description"`
		StartURL        string         `json:"start_url"`
		Display         string         `json:"display"`
		BackgroundColor string         `json:"background_color"`
		ThemeColor      string         `json:"theme_color"`
		Icons           []manifestIcon `json:"icons"`
	}{
		Name:            a.name,
		ShortName:       a.name,
		Description:     "A lightweight, self-hosted Markdown notes app with offline support.",
		StartURL:        "/",
		Display:         "standalone",
		BackgroundColor: "#fafafa",
		ThemeColor:      "#ae2448",
		Icons: []manifestIcon{
			{Source: "/icon-192.png", Sizes: "192x192", Type: "image/png"},
			{Source: "/icon-512.png", Sizes: "512x512", Type: "image/png"},
			{Source: "/icon-maskable-512.png", Sizes: "512x512", Type: "image/png", Purpose: "maskable"},
		},
	}
	w.Header().Set("Content-Type", "application/manifest+json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-cache, no-transform")
	_ = json.NewEncoder(w).Encode(manifest)
}

// Handler serves immutable assets and the SPA shell. isAppPath identifies
// application routes that should receive the shell instead of a static 404.
func (a *Assets) Handler(isAppPath func(string) bool) http.Handler {
	fileServer := CacheMiddleware(http.HandlerFunc(a.static.serve), isAppPath)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/" || r.URL.Path == "/index.html" || isAppPath(r.URL.Path) {
			a.serveShell(w, r)
			return
		}
		fileServer.ServeHTTP(w, r)
	})
}

func CacheMiddleware(next http.Handler, isAppPath func(string) bool) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		path := r.URL.Path
		cache := "no-cache, no-transform"
		switch path {
		case "/", "/index.html", "/sw.js", "/manifest.json", "/style.css", "/vendor/marked.min.js", "/vendor/temml.min.js":
		default:
			if !strings.HasPrefix(path, "/js/") && !isAppPath(path) {
				cache = "public, max-age=86400, no-transform"
			}
		}
		w.Header().Set("Cache-Control", cache)
		next.ServeHTTP(w, r)
	})
}

type manifestIcon struct {
	Source  string `json:"src"`
	Sizes   string `json:"sizes"`
	Type    string `json:"type"`
	Purpose string `json:"purpose,omitempty"`
}
