package preference

import (
	"encoding/json"
	"testing"
)

func TestWritingDefaults(t *testing.T) {
	p := Defaults()
	if p.StartView != "rich" || p.StartZen || !p.InteractivePreview || !p.HideSaveButton {
		t.Fatalf("unexpected editor defaults: %+v", p)
	}
	if p.ZenFontFamily != "Inter" || !p.ZenFontFamilyGoogle || p.ZenFontSize != "1.25rem" || !p.ZenWordCount || !p.ZenShowTitle || !p.ZenShowControls {
		t.Fatalf("unexpected Zen defaults: %+v", p)
	}
	if !p.ShowEncryptionStatus {
		t.Fatal("the encryption status is hidden by default")
	}
	if len(p.ShortcutPrefix.Steps) != 1 || p.ShortcutPrefix.Steps[0].Key != "e" || len(p.ShortcutPrefix.Steps[0].Modifiers) != 1 || p.ShortcutPrefix.Steps[0].Modifiers[0] != "Mod" {
		t.Fatalf("unexpected shortcut prefix: %+v", p.ShortcutPrefix)
	}
	if err := Validate(p); err != nil {
		t.Fatal(err)
	}
}

func TestSavedChoicesOverrideDefaults(t *testing.T) {
	p := Defaults()
	err := json.Unmarshal([]byte(`{"startView":"split","interactivePreview":false,"hideSaveButton":false,"zenFontFamily":"system-monospace","zenFontFamilyGoogle":false,"zenFontSize":"1rem","zenWordCount":false,"zenShowTitle":false,"zenShowControls":false,"shortcutPrefix":{"steps":[{"key":"/","modifiers":["Mod"]}]}}`), p)
	if err != nil {
		t.Fatal(err)
	}
	if err := Validate(p); err != nil {
		t.Fatal(err)
	}
	if p.StartView != "split" || p.InteractivePreview || p.HideSaveButton || p.ZenFontFamily != "system-monospace" || p.ZenFontFamilyGoogle || p.ZenFontSize != "1rem" || p.ZenWordCount || p.ZenShowTitle || p.ZenShowControls || p.ShortcutPrefix.Steps[0].Key != "/" {
		t.Fatalf("saved choices were overwritten: %+v", p)
	}
}

func TestReduceMotion(t *testing.T) {
	for _, value := range []string{"system", "always", "never"} {
		p := Defaults()
		p.ReduceMotion = value
		if err := Validate(p); err != nil {
			t.Fatalf("%s: %v", value, err)
		}
		if err := ValidateField("reduceMotion", json.RawMessage(`"`+value+`"`)); err != nil {
			t.Fatalf("%s: %v", value, err)
		}
	}
	p := Defaults()
	p.ReduceMotion = "invalid"
	if Validate(p) == nil || ValidateField("reduceMotion", json.RawMessage(`"invalid"`)) == nil {
		t.Fatal("invalid motion choice accepted")
	}
}

func TestContentWidths(t *testing.T) {
	for _, width := range []string{"compact", "medium", "standard", "wide", "extra-wide", "full"} {
		value, _ := json.Marshal(width)
		for _, key := range []string{"contentWidth", "zenPageWidth"} {
			if err := ValidateField(key, value); err != nil {
				t.Errorf("%s %q: %v", key, width, err)
			}
		}
	}
	if err := ValidateField("contentWidth", json.RawMessage(`"enormous"`)); err == nil {
		t.Error("an unknown width was accepted")
	}
}

func TestViewControlsPositions(t *testing.T) {
	if Defaults().ViewControlsPosition != "top-bar" || Defaults().ShowTags {
		t.Fatalf("unexpected note chrome defaults: %+v", Defaults())
	}
	for _, position := range []string{"top-bar", "editor-corner", "above-editor"} {
		p := Defaults()
		p.ViewControlsPosition = position
		if err := Validate(p); err != nil {
			t.Fatalf("%s: %v", position, err)
		}
		if err := ValidateField("viewControlsPosition", json.RawMessage(`"`+position+`"`)); err != nil {
			t.Fatalf("%s: %v", position, err)
		}
	}
	p := Defaults()
	p.ViewControlsPosition = "footer"
	if Validate(p) == nil || ValidateField("viewControlsPosition", json.RawMessage(`"footer"`)) == nil {
		t.Fatal("an unknown position was accepted")
	}
	if err := ValidateField("collapseDetails", json.RawMessage(`true`)); err != nil {
		t.Fatalf("older clients still send collapseDetails: %v", err)
	}
}

func TestEveryFieldSyncs(t *testing.T) {
	fields, err := Fields(Defaults())
	if err != nil {
		t.Fatal(err)
	}
	for key, value := range fields {
		if err := ValidateField(key, value); err != nil {
			t.Errorf("%s: %v", key, err)
		}
	}
}

func TestStorageChoices(t *testing.T) {
	for key, values := range map[string][]string{
		"imageQuality": {"compressed", "original"},
		"unusedFiles":  {UnusedFilesKeep, UnusedFilesDelete30d},
	} {
		for _, value := range values {
			raw, _ := json.Marshal(value)
			if err := ValidateField(key, raw); err != nil {
				t.Errorf("%s %q: %v", key, value, err)
			}
		}
		if err := ValidateField(key, json.RawMessage(`"sometimes"`)); err == nil {
			t.Errorf("%s accepted an unknown value", key)
		}
	}
	defaults := Defaults()
	if defaults.ImageQuality != "compressed" || defaults.UnusedFiles != UnusedFilesKeep || !defaults.Thumbnails {
		t.Errorf("storage defaults = %q, %q, %t", defaults.ImageQuality, defaults.UnusedFiles, defaults.Thumbnails)
	}
}
