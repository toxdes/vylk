// Package httpx contains the application's reusable HTTP transport helpers.
package httpx

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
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

// DecodeJSON decodes one bounded JSON value and rejects unknown fields or trailing values.
func DecodeJSON(w http.ResponseWriter, r *http.Request, value any, maxBytes int64) bool {
	r.Body = http.MaxBytesReader(w, r.Body, maxBytes)
	decoder := json.NewDecoder(r.Body)
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(value); err != nil {
		WriteAPIError(w, http.StatusBadRequest, "invalid_request", "invalid request")
		return false
	}
	if err := decoder.Decode(&struct{}{}); !errors.Is(err, io.EOF) {
		WriteAPIError(w, http.StatusBadRequest, "invalid_request", "invalid request")
		return false
	}
	return true
}
