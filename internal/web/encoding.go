package web

import (
	"bytes"
	"compress/gzip"
	"io"
	"io/fs"
	"mime"
	"net/http"
	"path"
	"strconv"
	"strings"
	"sync"
)

// Release builds embed each text asset only as name.br and name.gz (see
// frontend/build-assets.js); development builds embed plain sources. Either way the
// server never compresses per request: precompressed bytes are sent as they are, and a
// plain source is gzipped once and cached.

// compressible lists the extensions worth gzipping when only a plain file is embedded.
var compressible = map[string]bool{
	".js": true, ".css": true, ".json": true, ".svg": true, ".txt": true, ".ico": true,
	".html": true, ".webmanifest": true,
}

type staticFiles struct {
	files fs.FS
	// gzipped caches plain files compressed on first request (development builds).
	gzipped sync.Map
}

// accepts reports whether an Accept-Encoding header allows the coding (q=0 refuses it).
func accepts(header, coding string) bool {
	for _, part := range strings.Split(header, ",") {
		name, params, _ := strings.Cut(strings.TrimSpace(part), ";")
		if !strings.EqualFold(strings.TrimSpace(name), coding) && strings.TrimSpace(name) != "*" {
			continue
		}
		key, value, found := strings.Cut(strings.TrimSpace(params), "=")
		if found && strings.TrimSpace(key) == "q" {
			if q, err := strconv.ParseFloat(strings.TrimSpace(value), 64); err == nil && q == 0 {
				return false
			}
		}
		return true
	}
	return false
}

func (s *staticFiles) read(name string) ([]byte, bool) {
	data, err := fs.ReadFile(s.files, name)
	return data, err == nil
}

// serve writes the best representation of name for the request, or 404.
func (s *staticFiles) serve(w http.ResponseWriter, r *http.Request) {
	name := strings.TrimPrefix(path.Clean("/"+r.URL.Path), "/")
	if name == "" || strings.HasSuffix(name, ".br") || strings.HasSuffix(name, ".gz") {
		http.NotFound(w, r)
		return
	}
	header := r.Header.Get("Accept-Encoding")
	w.Header().Add("Vary", "Accept-Encoding")
	contentType := mime.TypeByExtension(path.Ext(name))
	if accepts(header, "br") {
		if data, ok := s.read(name + ".br"); ok {
			writeEncoded(w, r, contentType, "br", data)
			return
		}
	}
	compressed, hasGzip := s.read(name + ".gz")
	if hasGzip && accepts(header, "gzip") {
		writeEncoded(w, r, contentType, "gzip", compressed)
		return
	}
	if plain, ok := s.read(name); ok {
		if accepts(header, "gzip") && compressible[path.Ext(name)] {
			writeEncoded(w, r, contentType, "gzip", s.gzipOnce(name, plain))
			return
		}
		http.ServeContent(w, r, name, zeroTime, bytes.NewReader(plain))
		return
	}
	if hasGzip {
		// Only a client that accepts no compression reaches this; decode for it.
		reader, err := gzip.NewReader(bytes.NewReader(compressed))
		if err == nil {
			plain, err := io.ReadAll(reader)
			if err == nil {
				http.ServeContent(w, r, name, zeroTime, bytes.NewReader(plain))
				return
			}
		}
		http.Error(w, "asset unavailable", http.StatusInternalServerError)
		return
	}
	http.NotFound(w, r)
}

func (s *staticFiles) gzipOnce(name string, plain []byte) []byte {
	if cached, ok := s.gzipped.Load(name); ok {
		return cached.([]byte)
	}
	compressed := gzipBytes(plain)
	s.gzipped.Store(name, compressed)
	return compressed
}

func gzipBytes(plain []byte) []byte {
	var buffer bytes.Buffer
	writer, _ := gzip.NewWriterLevel(&buffer, gzip.BestCompression)
	_, _ = writer.Write(plain)
	_ = writer.Close()
	return buffer.Bytes()
}

// writeEncoded sends precompressed bytes whole; byte ranges are ignored, which HTTP allows.
func writeEncoded(w http.ResponseWriter, r *http.Request, contentType, coding string, data []byte) {
	if contentType != "" {
		w.Header().Set("Content-Type", contentType)
	}
	w.Header().Set("Content-Encoding", coding)
	w.Header().Set("Content-Length", strconv.Itoa(len(data)))
	w.WriteHeader(http.StatusOK)
	if r.Method != http.MethodHead {
		_, _ = w.Write(data)
	}
}
