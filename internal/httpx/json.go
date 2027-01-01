// Package httpx contains the application's reusable HTTP transport helpers.
package httpx

import (
	"encoding/json"
	"encoding/json/jsontext"
	jsonv2 "encoding/json/v2"
	"errors"
	"fmt"
	"io"
	"mime"
	"net/http"
	"reflect"
	"slices"
	"strings"
)

const jsonContentType = "application/json; charset=utf-8"

// WriteJSON writes a successful JSON response.
func WriteJSON(w http.ResponseWriter, value any) {
	w.Header().Set("Content-Type", jsonContentType)
	_ = json.NewEncoder(w).Encode(value)
}

// WriteJSONList writes {"name": items, ...rest}, where rest has a field at least, encoding one item at a time and letting go of
// it, so a list of large notes is not in memory a second time as JSON.
func WriteJSONList(w http.ResponseWriter, name string, items []any, rest map[string]any) error {
	fields, err := json.Marshal(rest)
	if err != nil {
		return err
	}
	w.Header().Set("Content-Type", jsonContentType)
	if _, err := fmt.Fprintf(w, "{%q:[", name); err != nil {
		return err
	}
	encoder := json.NewEncoder(w)
	for i, item := range items {
		if i > 0 {
			if _, err := io.WriteString(w, ","); err != nil {
				return err
			}
		}
		if err := encoder.Encode(item); err != nil {
			return err
		}
		items[i] = nil
	}
	_, err = fmt.Fprintf(w, "],%s\n", fields[1:])
	return err
}

// WriteJSONStatus writes a JSON response with the supplied HTTP status.
func WriteJSONStatus(w http.ResponseWriter, status int, value any) {
	w.Header().Set("Content-Type", jsonContentType)
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(value)
}

// WriteAPIError writes the stable error envelope used by API clients.
func WriteAPIError(w http.ResponseWriter, status int, code, message string) {
	WriteJSONStatus(w, status, map[string]any{"error": message, "code": code})
}

// Older clients omit Content-Type. A declared type must describe the body.
func AcceptContentType(w http.ResponseWriter, r *http.Request, allowed ...string) bool {
	if values := r.Header.Values("Content-Type"); len(values) == 0 {
		return true
	} else if len(values) == 1 && len(values[0]) <= 256 {
		media, params, err := mime.ParseMediaType(values[0])
		charset, declared := params["charset"]
		if err == nil && slices.Contains(allowed, media) && (!declared || strings.EqualFold(charset, "utf-8")) {
			return true
		}
	}
	WriteAPIError(w, http.StatusUnsupportedMediaType, "unsupported_media_type", "unsupported content type")
	return false
}

// Stop large arrays before the decoder builds a slice of empty structs. The only
// long arrays on the wire are strings (file references). Optional pointer fields
// include null shortcut overrides and base revisions from older queues.
var requestValues = jsonv2.UnmarshalFromFunc(func(d *jsontext.Decoder, dst any) error {
	depth := d.StackDepth()
	kind, n := d.StackIndex(depth)
	if depth > 12 || kind == '{' && n >= 128 || kind == '[' && n >= 10000 {
		return errors.New("request collection too large")
	}
	if kind == '[' && n >= 100 {
		if _, ok := dst.(*string); !ok {
			return errors.New("request batch too large")
		}
	}
	if d.PeekKind() == 'n' && reflect.TypeOf(dst).Elem().Kind() != reflect.Pointer {
		// Older preference snapshots encode unset shortcut collections as null.
		path := string(d.StackPointer())
		if !strings.HasSuffix(path, "/keyboardShortcuts") && !strings.HasSuffix(path, "/shortcutConfirmationSkips") && !strings.HasSuffix(path, "/shortcutPrefix/steps") {
			return errors.New("unexpected null")
		}
	}
	return errors.ErrUnsupported
})

// DecodeJSON reads exactly one object with known, case-sensitive and unique names.
func DecodeJSON(w http.ResponseWriter, r *http.Request, value any, maxBytes int64) bool {
	// Released vault clients replace the JSON header when adding the protocol
	// header, so fetch supplies its default type for a string body.
	types := []string{"application/json"}
	if r.Header.Get("X-Vylk-Vault-Protocol") == "1" {
		types = append(types, "text/plain")
	}
	if !AcceptContentType(w, r, types...) {
		return false
	}
	if r.ContentLength > maxBytes {
		WriteAPIError(w, http.StatusRequestEntityTooLarge, "request_too_large", "request body too large")
		return false
	}
	r.Body = http.MaxBytesReader(w, r.Body, maxBytes)
	// JavaScript can cut an emoji in half. That half becomes U+FFFD, or the note it is in
	// would never sync.
	err := jsonv2.UnmarshalRead(r.Body, value, jsontext.AllowInvalidUTF8(true), jsonv2.RejectUnknownMembers(true), jsonv2.WithUnmarshalers(requestValues))
	if err == nil {
		return true
	}
	var overflow *http.MaxBytesError
	if errors.As(err, &overflow) {
		WriteAPIError(w, http.StatusRequestEntityTooLarge, "request_too_large", "request body too large")
	} else {
		WriteAPIError(w, http.StatusBadRequest, "invalid_request", "invalid request")
	}
	return false
}
