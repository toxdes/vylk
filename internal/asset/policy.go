// Package asset stores the files attached to notes.
package asset

import (
	"fmt"
	"net/http"
	"strings"
	"unicode/utf8"
)

// Headers for every response that carries a stored file's bytes. A stored HTML or SVG file
// served from the app's origin could otherwise run script that reads the vault, so the
// sandbox applies to every type, including the ones that open inline. Mirrors
// internal/web/static/js/core/asset-response-policy.js; testdata/response-policy.json pins both.
var commonHeaders = map[string]string{
	"Content-Security-Policy":      "sandbox; default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; frame-ancestors 'none'",
	"X-Content-Type-Options":       "nosniff",
	"Cache-Control":                "private, no-store",
	"Cross-Origin-Resource-Policy": "same-origin",
	"Referrer-Policy":              "no-referrer",
}

// Types the browser shows in a tab; anything else downloads.
var inlineTypes = map[string]string{
	"image/jpeg":      "image/jpeg",
	"image/png":       "image/png",
	"image/webp":      "image/webp",
	"image/gif":       "image/gif",
	"image/avif":      "image/avif",
	"application/pdf": "application/pdf",
	"text/plain":      "text/plain; charset=utf-8",
	"video/mp4":       "video/mp4",
	"video/webm":      "video/webm",
	"video/ogg":       "video/ogg",
	"video/quicktime": "video/quicktime",
	"audio/mpeg":      "audio/mpeg",
	"audio/mp4":       "audio/mp4",
	"audio/x-m4a":     "audio/x-m4a",
	"audio/aac":       "audio/aac",
	"audio/ogg":       "audio/ogg",
	"audio/webm":      "audio/webm",
	"audio/wav":       "audio/wav",
	"audio/x-wav":     "audio/x-wav",
	"audio/flac":      "audio/flac",
	"audio/x-flac":    "audio/x-flac",
}

// The browser's own player asks for the file again, which a sandboxed tab of no origin may
// not. Script stays off, and the type is one that cannot hold any.
const mediaPolicy = "sandbox allow-same-origin; default-src 'none'; media-src 'self'; style-src 'unsafe-inline'; frame-ancestors 'none'"

const nameLimit = 255

// ResponseHeaders returns the headers for serving a stored file. download forces an
// attachment whatever the type, for routes that must never render.
func ResponseHeaders(mime, name string, download bool) http.Header {
	header := make(http.Header, len(commonHeaders)+2)
	for key, value := range commonHeaders {
		header.Set(key, value)
	}
	contentType, disposition := "application/octet-stream", "attachment"
	if inline, ok := inlineTypes[essence(mime)]; ok && !download {
		contentType, disposition = inline, "inline"
		if strings.HasPrefix(inline, "video/") || strings.HasPrefix(inline, "audio/") {
			header.Set("Content-Security-Policy", mediaPolicy)
		}
	}
	filename := safeName(name)
	header.Set("Content-Type", contentType)
	header.Set("Content-Disposition", fmt.Sprintf(`%s; filename="%s"; filename*=UTF-8''%s`,
		disposition, asciiFallback(filename), encodeExtValue(filename)))
	return header
}

func essence(mime string) string {
	value, _, _ := strings.Cut(mime, ";")
	return strings.ToLower(strings.TrimSpace(value))
}

func safeName(name string) string {
	var cleaned strings.Builder
	for _, r := range strings.ToValidUTF8(name, "\uFFFD") {
		switch {
		case r <= 0x1f || r == 0x7f:
		case r == '"' || r == '\\' || r == '/':
			cleaned.WriteByte('_')
		default:
			cleaned.WriteRune(r)
		}
	}
	result := strings.TrimSpace(cleaned.String())
	if result == "" {
		return "file"
	}
	if utf8.RuneCountInString(result) > nameLimit {
		result = string([]rune(result)[:nameLimit])
	}
	return result
}

func asciiFallback(name string) string {
	return strings.Map(func(r rune) rune {
		if r < 0x20 || r > 0x7e {
			return '_'
		}
		return r
	}, name)
}

// RFC 5987 attr-char stays literal; every other UTF-8 byte is percent-encoded.
func encodeExtValue(value string) string {
	var out strings.Builder
	for i := 0; i < len(value); i++ {
		b := value[i]
		if isAttrChar(b) {
			out.WriteByte(b)
		} else {
			fmt.Fprintf(&out, "%%%02X", b)
		}
	}
	return out.String()
}

func isAttrChar(b byte) bool {
	return b >= 'a' && b <= 'z' || b >= 'A' && b <= 'Z' || b >= '0' && b <= '9' ||
		strings.IndexByte("!#$&+-.^_`|~", b) >= 0
}
