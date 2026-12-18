package server

import (
	"os"
	"regexp"
	"testing"
)

// The server must serve every Preferences section the client routes to, or a reload 404s.
func TestPreferencesPathsMatchClientSections(t *testing.T) {
	source, err := os.ReadFile("../web/static/js/core/routes.js")
	if err != nil {
		t.Fatal(err)
	}
	list := regexp.MustCompile(`(?s)preferenceSections = new Set\(\[(.*?)\]\)`).FindSubmatch(source)
	if list == nil {
		t.Fatal("preferenceSections not found in routes.js")
	}
	sections := regexp.MustCompile(`'([a-z-]+)'`).FindAllSubmatch(list[1], -1)
	if len(sections) == 0 {
		t.Fatal("no sections parsed from routes.js")
	}
	for _, section := range sections {
		if path := "/preferences/" + string(section[1]); !isPreferencesPath(path) {
			t.Errorf("isPreferencesPath(%q) = false", path)
		}
	}
}
