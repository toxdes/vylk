package web

import (
	"bytes"
	"compress/gzip"
	"crypto/sha256"
	"fmt"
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
	// tags caches each embedded file's content hash, so an update sends only what changed.
	tags sync.Map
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

func unchanged(w http.ResponseWriter, r *http.Request, revision, coding string) bool {
	if revision == "" || revision == "unknown" {
		return false
	}
	tag := `W/"` + revision + "-" + coding + `"`
	w.Header().Set("ETag", tag)
	if r.Method == http.MethodGet || r.Method == http.MethodHead {
		for _, value := range strings.Split(r.Header.Get("If-None-Match"), ",") {
			value = strings.TrimSpace(value)
			if value == "*" || strings.TrimPrefix(value, "W/") == tag[2:] {
				w.WriteHeader(http.StatusNotModified)
				return true
			}
		}
	}
	return false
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
	// Choose the representation before reading or decompressing its body.
	exists := func(file string) bool { info, err := fs.Stat(s.files, file); return err == nil && !info.IsDir() }
	file, coding := name, "identity"
	switch {
	case accepts(header, "br") && exists(name+".br"):
		file, coding = name+".br", "br"
	case accepts(header, "gzip") && exists(name+".gz"):
		file, coding = name+".gz", "gzip"
	case exists(name):
		if accepts(header, "gzip") && compressible[path.Ext(name)] {
			coding = "gzip"
		}
	case exists(name + ".gz"):
		file = name + ".gz"
	default:
		http.NotFound(w, r)
		return
	}
	if unchanged(w, r, s.tag(file), coding) {
		return
	}
	data, err := fs.ReadFile(s.files, file)
	if err != nil {
		http.NotFound(w, r)
		return
	}
	if coding != "identity" {
		if file == name {
			data = s.gzipOnce(name, data)
		}
		writeEncoded(w, r, contentType, coding, data)
		return
	}
	if file != name {
		// Only a client that accepts no compression reaches this; decode for it.
		reader, err := gzip.NewReader(bytes.NewReader(data))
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
	http.ServeContent(w, r, name, zeroTime, bytes.NewReader(data))
}

func (s *staticFiles) tag(file string) string {
	if cached, ok := s.tags.Load(file); ok {
		return cached.(string)
	}
	data, err := fs.ReadFile(s.files, file)
	if err != nil {
		return ""
	}
	tag := fmt.Sprintf("%x", sha256.Sum256(data))[:16]
	s.tags.Store(file, tag)
	return tag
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
