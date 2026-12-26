package asset

import (
	"encoding/json"
	"net/http"
	"os"
	"testing"
)

type policyFixture struct {
	Common map[string]string `json:"common"`
	Cases  []struct {
		Why      string            `json:"why"`
		Mime     string            `json:"mime"`
		Name     string            `json:"name"`
		Download bool              `json:"download"`
		Headers  map[string]string `json:"headers"`
	} `json:"cases"`
}

// The same table pins the service worker's copy of this policy.
func TestResponseHeadersMatchSharedPolicy(t *testing.T) {
	raw, err := os.ReadFile("testdata/response-policy.json")
	if err != nil {
		t.Fatal(err)
	}
	var fixture policyFixture
	if err := json.Unmarshal(raw, &fixture); err != nil {
		t.Fatal(err)
	}
	for _, tc := range fixture.Cases {
		t.Run(tc.Why, func(t *testing.T) {
			want := http.Header{}
			for key, value := range fixture.Common {
				want.Set(key, value)
			}
			for key, value := range tc.Headers {
				want.Set(key, value)
			}
			got := ResponseHeaders(tc.Mime, tc.Name, tc.Download)
			if len(got) != len(want) {
				t.Errorf("got %d headers, want %d: %v", len(got), len(want), got)
			}
			for key := range want {
				if got.Get(key) != want.Get(key) {
					t.Errorf("%s = %q, want %q", key, got.Get(key), want.Get(key))
				}
			}
		})
	}
}
