package asset

import (
	"encoding/json"
	"os"
	"testing"
)

// The same table pins the service worker's copy of this parser.
func TestParseRangeMatchesSharedTable(t *testing.T) {
	raw, err := os.ReadFile("testdata/ranges.json")
	if err != nil {
		t.Fatal(err)
	}
	var cases []struct {
		Why    string `json:"why"`
		Header string `json:"header"`
		Size   int64  `json:"size"`
		Range  any    `json:"range"`
	}
	if err := json.Unmarshal(raw, &cases); err != nil {
		t.Fatal(err)
	}
	for _, tc := range cases {
		t.Run(tc.Why, func(t *testing.T) {
			got, ok := ParseRange(tc.Header, tc.Size)
			switch want := tc.Range.(type) {
			case []any:
				if !ok || got == nil || got.Start != int64(want[0].(float64)) || got.End != int64(want[1].(float64)) {
					t.Fatalf("ParseRange = %v, %v, want %v", got, ok, want)
				}
			default:
				if got != nil || ok != (want == nil) {
					t.Fatalf("ParseRange = %v, %v, want %v", got, ok, want)
				}
			}
		})
	}
}
