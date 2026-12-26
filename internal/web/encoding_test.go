package web

import (
	"bytes"
	"compress/gzip"
	"io"
	"net/http"
	"net/http/httptest"
	"testing"
	"testing/fstest"
)

func gzipped(t *testing.T, plain string) []byte {
	t.Helper()
	return gzipBytes([]byte(plain))
}

func gunzip(t *testing.T, data []byte) string {
	t.Helper()
	reader, err := gzip.NewReader(bytes.NewReader(data))
	if err != nil {
		t.Fatal(err)
	}
	plain, err := io.ReadAll(reader)
	if err != nil {
		t.Fatal(err)
	}
	return string(plain)
}

func fetch(t *testing.T, files fstest.MapFS, method, path, acceptEncoding string) *httptest.ResponseRecorder {
	t.Helper()
	static := &staticFiles{files: files}
	request := httptest.NewRequest(method, path, nil)
	if acceptEncoding != "" {
		request.Header.Set("Accept-Encoding", acceptEncoding)
	}
	response := httptest.NewRecorder()
	static.serve(response, request)
	return response
}

// Release builds embed only .br and .gz copies; the response picks the best one the client takes.
func TestReleaseAssetsServePrecompressedCopies(t *testing.T) {
	files := fstest.MapFS{
		"app.js.br": &fstest.MapFile{Data: []byte("brotli bytes")},
		"app.js.gz": &fstest.MapFile{Data: gzipped(t, "console.log(1)")},
	}
	cases := []struct {
		accept, encoding, body string
	}{
		{"gzip, deflate, br", "br", "brotli bytes"},
		{"gzip, deflate", "gzip", ""},
		{"br;q=0, gzip", "gzip", ""},
		{"", "", "console.log(1)"},
	}
	for _, test := range cases {
		response := fetch(t, files, http.MethodGet, "/app.js", test.accept)
		if response.Code != http.StatusOK || response.Header().Get("Content-Encoding") != test.encoding {
			t.Fatalf("Accept-Encoding %q: status %d encoding %q", test.accept, response.Code, response.Header().Get("Content-Encoding"))
		}
		if got := response.Header().Get("Content-Type"); got != "text/javascript; charset=utf-8" {
			t.Fatalf("Accept-Encoding %q: content type %q", test.accept, got)
		}
		if response.Header().Get("Vary") != "Accept-Encoding" {
			t.Fatalf("Accept-Encoding %q: missing Vary", test.accept)
		}
		body := response.Body.String()
		if test.encoding == "gzip" {
			body = gunzip(t, response.Body.Bytes())
			test.body = "console.log(1)"
		}
		if body != test.body {
			t.Fatalf("Accept-Encoding %q: body %q", test.accept, body)
		}
	}
}

// Development builds embed plain sources; each is gzipped once, not per request.
func TestPlainAssetsAreGzippedOnce(t *testing.T) {
	static := &staticFiles{files: fstest.MapFS{"style.css": &fstest.MapFile{Data: []byte("body{}")}}}
	var first []byte
	for range 2 {
		request := httptest.NewRequest(http.MethodGet, "/style.css", nil)
		request.Header.Set("Accept-Encoding", "gzip")
		response := httptest.NewRecorder()
		static.serve(response, request)
		if response.Header().Get("Content-Encoding") != "gzip" || gunzip(t, response.Body.Bytes()) != "body{}" {
			t.Fatalf("plain asset not gzipped: %q", response.Header().Get("Content-Encoding"))
		}
		if first == nil {
			first = response.Body.Bytes()
		} else if !bytes.Equal(first, response.Body.Bytes()) {
			t.Fatal("second response was not the cached gzip")
		}
	}
	if _, ok := static.gzipped.Load("style.css"); !ok {
		t.Fatal("gzip result was not cached")
	}
	response := fetch(t, fstest.MapFS{"icon.png": &fstest.MapFile{Data: []byte("png")}}, http.MethodGet, "/icon.png", "gzip")
	if response.Header().Get("Content-Encoding") != "" || response.Body.String() != "png" {
		t.Fatal("binary image was recompressed")
	}
}

func TestCompressedCopiesAreNotAddressable(t *testing.T) {
	files := fstest.MapFS{"app.js.gz": &fstest.MapFile{Data: gzipped(t, "x")}}
	if response := fetch(t, files, http.MethodGet, "/app.js.gz", "gzip"); response.Code != http.StatusNotFound {
		t.Fatalf("direct .gz request = %d", response.Code)
	}
	if response := fetch(t, files, http.MethodGet, "/missing.js", "gzip"); response.Code != http.StatusNotFound {
		t.Fatalf("missing asset = %d", response.Code)
	}
}

func TestHeadSendsHeadersOnly(t *testing.T) {
	files := fstest.MapFS{"app.js.gz": &fstest.MapFile{Data: gzipped(t, "x")}}
	response := fetch(t, files, http.MethodHead, "/app.js", "gzip")
	if response.Code != http.StatusOK || response.Body.Len() != 0 || response.Header().Get("Content-Length") == "" {
		t.Fatalf("HEAD = %d, body %d, length %q", response.Code, response.Body.Len(), response.Header().Get("Content-Length"))
	}
}

func TestShellIsGzippedForClientsThatAcceptIt(t *testing.T) {
	assets, err := New(DefaultName)
	if err != nil {
		t.Fatal(err)
	}
	handler := assets.Handler(func(string) bool { return false })
	for _, accept := range []string{"gzip", ""} {
		request := httptest.NewRequest(http.MethodGet, "/", nil)
		if accept != "" {
			request.Header.Set("Accept-Encoding", accept)
		}
		// The service worker's header no longer opts out of compression.
		request.Header.Set("X-Vylk-Shell", "1")
		response := httptest.NewRecorder()
		handler.ServeHTTP(response, request)
		body := response.Body.Bytes()
		if accept == "gzip" {
			if response.Header().Get("Content-Encoding") != "gzip" {
				t.Fatal("shell was not gzipped")
			}
			body = []byte(gunzip(t, body))
		}
		if !bytes.Equal(body, assets.shell) {
			t.Fatalf("Accept-Encoding %q: shell body differs", accept)
		}
	}
}

func TestAcceptEncoding(t *testing.T) {
	cases := []struct {
		header, coding string
		want           bool
	}{
		{"gzip, deflate, br", "br", true},
		{"gzip, deflate", "br", false},
		{"br;q=0", "br", false},
		{"BR ; q=0.5", "br", true},
		{"*", "gzip", true},
		{"", "gzip", false},
	}
	for _, test := range cases {
		if got := accepts(test.header, test.coding); got != test.want {
			t.Errorf("accepts(%q, %q) = %v", test.header, test.coding, got)
		}
	}
}

func TestAssetRevalidation(t *testing.T) {
	static := &staticFiles{files: fstest.MapFS{"app.js": &fstest.MapFile{Data: []byte("app")}}}
	for _, method := range []string{"GET", "HEAD"} {
		r := httptest.NewRequest(method, "/app.js", nil)
		r.Header.Set("Accept-Encoding", "gzip")
		w := httptest.NewRecorder()
		static.serve(w, r)
		tag := w.Header().Get("ETag")
		if tag == "" {
			t.Fatal("missing validator")
		}
		r.Header.Set("If-None-Match", tag)
		w = httptest.NewRecorder()
		static.serve(w, r)
		if w.Code != 304 || w.Body.Len() != 0 || w.Header().Get("Vary") != "Accept-Encoding" {
			t.Fatal(w)
		}
		r.Header.Del("Accept-Encoding")
		w = httptest.NewRecorder()
		static.serve(w, r)
		if w.Code != 200 || w.Header().Get("ETag") == tag {
			t.Fatal("reused validator across encodings")
		}
	}
}

// An update sends again only the files it changed.
func TestValidatorsFollowEachFile(t *testing.T) {
	tags := func(app string) (string, string) {
		files := fstest.MapFS{"app.js": &fstest.MapFile{Data: []byte(app)}, "lib.js": &fstest.MapFile{Data: []byte("lib")}}
		return fetch(t, files, http.MethodGet, "/app.js", "").Header().Get("ETag"), fetch(t, files, http.MethodGet, "/lib.js", "").Header().Get("ETag")
	}
	oldApp, oldLib := tags("one")
	newApp, newLib := tags("two")
	if oldApp == newApp || oldLib != newLib || oldApp == oldLib {
		t.Fatalf("app %s -> %s, lib %s -> %s", oldApp, newApp, oldLib, newLib)
	}
}
