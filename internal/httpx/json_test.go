package httpx

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"runtime"
	"strings"
	"testing"
)

func TestDecodeJSONAcceptsOneKnownValue(t *testing.T) {
	t.Parallel()

	request := httptest.NewRequest(http.MethodPost, "/", strings.NewReader(`{"name":"note"}`))
	response := httptest.NewRecorder()
	var body struct {
		Name string `json:"name"`
	}

	if !DecodeJSON(response, request, &body, 1024) {
		t.Fatalf("DecodeJSON rejected a valid request: %s", response.Body.String())
	}
	if body.Name != "note" {
		t.Fatalf("decoded name = %q, want note", body.Name)
	}
}

func TestDecodeJSONRejectsUnknownFieldsAndTrailingValues(t *testing.T) {
	t.Parallel()

	for name, input := range map[string]string{
		"unknown field":  `{"name":"note","extra":true}`,
		"trailing value": `{"name":"note"} {}`,
	} {
		t.Run(name, func(t *testing.T) {
			request := httptest.NewRequest(http.MethodPost, "/", strings.NewReader(input))
			response := httptest.NewRecorder()
			var body struct {
				Name string `json:"name"`
			}

			if DecodeJSON(response, request, &body, 1024) {
				t.Fatal("DecodeJSON accepted invalid input")
			}
			if response.Code != http.StatusBadRequest || response.Header().Get("Content-Type") != jsonContentType {
				t.Fatalf("response = (%d, %q), want JSON 400", response.Code, response.Header().Get("Content-Type"))
			}
			if response.Body.String() != "{\"code\":\"invalid_request\",\"error\":\"invalid request\"}\n" {
				t.Fatalf("body = %q", response.Body.String())
			}
		})
	}
}

func TestWriteJSONListReadsLikeOneObject(t *testing.T) {
	t.Parallel()

	for name, test := range map[string]struct {
		items []any
		rest  map[string]any
		want  string
	}{
		"empty": {nil, map[string]any{"missing": []string{}}, `{"missing":[],"notes":[]}`},
		"items": {[]any{map[string]any{"id": "a"}, 2}, map[string]any{"missing": []string{"b"}}, `{"missing":["b"],"notes":[{"id":"a"},2]}`},
	} {
		response := httptest.NewRecorder()
		if err := WriteJSONList(response, "notes", test.items, test.rest); err != nil {
			t.Fatalf("%s: %v", name, err)
		}
		var got map[string]any
		if err := json.Unmarshal(response.Body.Bytes(), &got); err != nil {
			t.Fatalf("%s: %v in %s", name, err, response.Body.String())
		}
		if text, _ := json.Marshal(got); string(text) != test.want {
			t.Errorf("%s = %s, want %s", name, text, test.want)
		}
		if response.Header().Get("Content-Type") != jsonContentType {
			t.Errorf("%s has no JSON content type", name)
		}
	}
}

func TestWriteJSONListLetsGoOfEachItem(t *testing.T) {
	const size = 1 << 20
	items := make([]any, 16)
	for i := range items {
		items[i] = strings.Repeat("x", size)
	}
	var before, after runtime.MemStats
	runtime.ReadMemStats(&before)
	if err := WriteJSONList(discardResponse{http.Header{}}, "notes", items, map[string]any{"missing": nil}); err != nil {
		t.Fatal(err)
	}
	runtime.ReadMemStats(&after)
	if used := after.TotalAlloc - before.TotalAlloc; used > uint64(len(items)*size/2) {
		t.Fatalf("%d bytes of notes took %d more to send", len(items)*size, used)
	}
	if items[0] != nil {
		t.Fatal("a sent note is still held")
	}
}

type discardResponse struct{ header http.Header }

func (d discardResponse) Header() http.Header         { return d.header }
func (d discardResponse) Write(b []byte) (int, error) { return len(b), nil }
func (d discardResponse) WriteHeader(int)             {}
