package notesync

import (
	"encoding/json"
	"strconv"
	"strings"
	"testing"
)

func TestARenameKeepsTheNamesAFileHadUpToASize(t *testing.T) {
	meta := json.RawMessage(`{"name":"first.pdf","mime":"application/pdf","w":3}`)
	rename := func(name string) PlainAssetMeta {
		t.Helper()
		next, err := json.Marshal(map[string]any{"name": name, "former": []string{"forged.pdf"}})
		if err != nil {
			t.Fatal(err)
		}
		if meta, err = RenamedAssetMeta(meta, next); err != nil {
			t.Fatal(err)
		}
		parsed, err := ParsePlainAssetMeta(meta)
		if err != nil {
			t.Fatal(err)
		}
		return parsed
	}
	if got := rename("second.pdf").Former; len(got) != 1 || got[0] != "first.pdf" {
		t.Fatalf("former names = %q", got)
	}
	// Its first name again is not a former one.
	if got := rename("first.pdf").Former; len(got) != 1 || got[0] != "second.pdf" {
		t.Fatalf("former names = %q", got)
	}
	var got PlainAssetMeta
	for round := range 50 {
		got = rename(strings.Repeat("é", 50) + strconv.Itoa(round) + ".pdf")
	}
	size := 0
	for _, name := range got.Former {
		size += len(name)
	}
	if size > MaxFormerNamesBytes || len(got.Former) < 5 {
		t.Fatalf("%d former names of %d bytes", len(got.Former), size)
	}
	if last := got.Former[len(got.Former)-1]; !strings.HasSuffix(last, "é48.pdf") {
		t.Fatalf("last former name = %q", last)
	}
	if !strings.Contains(string(meta), `"w":3`) {
		t.Fatalf("metadata = %s", meta)
	}
}
