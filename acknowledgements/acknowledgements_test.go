package acknowledgements

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestTextHoldsEveryProjectInNameOrder(t *testing.T) {
	text := Text()
	if !strings.HasPrefix(text, intro) {
		t.Fatalf("text starts %q", text[:min(len(text), 80)])
	}
	names, err := filepath.Glob("*.txt")
	if err != nil || len(names) == 0 {
		t.Fatalf("no project files: %v", err)
	}
	at := 0
	for _, name := range names {
		data, err := os.ReadFile(name)
		if err != nil {
			t.Fatal(err)
		}
		found := strings.Index(text[at:], string(data))
		if found < 0 {
			t.Fatalf("%s missing or out of order", name)
		}
		at += found + len(data)
	}
	if want := strings.Repeat("=", 72); strings.Count(text, want) != len(names) {
		t.Fatalf("want one separator per project")
	}
}
