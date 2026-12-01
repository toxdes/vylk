package server

import (
	"bytes"
	"compress/gzip"
	"net/http"
	"strconv"
	"strings"
	"sync"
)

// API compression covers only routes whose measured responses shrink by more than 40%
// (note lists, sync, search, preferences, AI sessions); the router wraps them one by one.
// Routes carrying secrets (vault, login) and the event stream are never wrapped, since
// compressing secrets beside attacker-influenced text can leak them through response size.

const (
	// Level 5 sits at the knee of size against CPU for these JSON bodies.
	apiGzipLevel = 5
	// Smaller bodies barely shrink and can grow once the gzip header is added.
	apiGzipMinBytes = 1024
)

var apiGzipWriters = sync.Pool{New: func() any {
	writer, _ := gzip.NewWriterLevel(nil, apiGzipLevel)
	return writer
}}

// bufferedResponse holds a handler's response so its size can decide the encoding.
type bufferedResponse struct {
	header http.Header
	status int
	body   bytes.Buffer
}

func (b *bufferedResponse) Header() http.Header { return b.header }

func (b *bufferedResponse) WriteHeader(status int) {
	if b.status == 0 {
		b.status = status
	}
}

func (b *bufferedResponse) Write(data []byte) (int, error) {
	if b.status == 0 {
		b.status = http.StatusOK
	}
	return b.body.Write(data)
}

func acceptsGzip(header string) bool {
	for _, part := range strings.Split(header, ",") {
		name, params, _ := strings.Cut(strings.TrimSpace(part), ";")
		if !strings.EqualFold(strings.TrimSpace(name), "gzip") {
			continue
		}
		return strings.ReplaceAll(strings.TrimSpace(params), " ", "") != "q=0"
	}
	return false
}

// compressJSON gzips a route's response when the client accepts gzip and the body is
// large enough to gain from it; everything else passes through unchanged.
func compressJSON(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		w.Header().Add("Vary", "Accept-Encoding")
		if !acceptsGzip(r.Header.Get("Accept-Encoding")) {
			next(w, r)
			return
		}
		buffered := &bufferedResponse{header: w.Header()}
		next(buffered, r)
		status := buffered.status
		if status == 0 {
			status = http.StatusOK
		}
		body := buffered.body.Bytes()
		if len(body) < apiGzipMinBytes || w.Header().Get("Content-Encoding") != "" {
			w.WriteHeader(status)
			_, _ = w.Write(body)
			return
		}
		var compressed bytes.Buffer
		writer := apiGzipWriters.Get().(*gzip.Writer)
		writer.Reset(&compressed)
		_, _ = writer.Write(body)
		_ = writer.Close()
		apiGzipWriters.Put(writer)
		w.Header().Set("Content-Encoding", "gzip")
		w.Header().Set("Content-Length", strconv.Itoa(compressed.Len()))
		w.WriteHeader(status)
		if r.Method != http.MethodHead {
			_, _ = w.Write(compressed.Bytes())
		}
	}
}
