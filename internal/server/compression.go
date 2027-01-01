package server

import (
	"compress/gzip"
	"io"
	"net/http"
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

// Delay the encoding decision until the response reaches the threshold.
type gzipResponse struct {
	http.ResponseWriter
	status     int
	head       bool
	prefix     []byte
	stream     io.Writer
	compressor *gzip.Writer
}

func (w *gzipResponse) WriteHeader(status int) {
	if w.status == 0 {
		w.status = status
	}
}

func (w *gzipResponse) Write(data []byte) (int, error) {
	if w.stream != nil {
		return w.stream.Write(data)
	}
	w.WriteHeader(http.StatusOK)
	if len(w.prefix)+len(data) < apiGzipMinBytes {
		w.prefix = append(w.prefix, data...)
		return len(data), nil
	}
	if err := w.start(true); err != nil {
		return 0, err
	}
	return w.stream.Write(data)
}

func (w *gzipResponse) start(large bool) error {
	w.WriteHeader(http.StatusOK)
	w.stream = w.ResponseWriter
	if w.head {
		w.stream = io.Discard
	}
	if large && w.Header().Get("Content-Encoding") == "" {
		w.Header().Del("Content-Length")
		w.Header().Set("Content-Encoding", "gzip")
		if !w.head {
			w.compressor = apiGzipWriters.Get().(*gzip.Writer)
			w.compressor.Reset(w.ResponseWriter)
			w.stream = w.compressor
		}
	}
	w.ResponseWriter.WriteHeader(w.status)
	if len(w.prefix) == 0 {
		return nil
	}
	_, err := w.stream.Write(w.prefix)
	return err
}

func acceptsGzip(header string) bool {
	for _, part := range strings.Split(header, ",") {
		name, params, _ := strings.Cut(strings.TrimSpace(part), ";")
		if !strings.EqualFold(strings.TrimSpace(name), "gzip") {
			continue
		}
		_, quality, weighted := strings.Cut(params, "=")
		return !weighted || strings.Trim(strings.TrimSpace(quality), "0.") != ""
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
		response := &gzipResponse{ResponseWriter: w, head: r.Method == http.MethodHead}
		next(response, r)
		if response.stream == nil {
			_ = response.start(false)
		} else if writer := response.compressor; writer != nil {
			_ = writer.Close()
			writer.Reset(io.Discard)
			apiGzipWriters.Put(writer)
		}
	}
}
