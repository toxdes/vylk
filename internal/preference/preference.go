// Package preference owns the user preference model, validation, and
// conflict-aware patching used by direct and synchronized updates.
package preference

import (
	"bytes"
	"encoding/json"
	jsonv2 "encoding/json/v2"
	"fmt"
	"regexp"
	"slices"
	"strings"
	"unicode"
	"unicode/utf16"
)

type Preferences struct {
	AIEnabled                 bool                        `json:"aiEnabled"`
	ReduceMotion              string                      `json:"reduceMotion,omitempty"`
	Revision                  int64                       `json:"revision,omitempty"`
	AutoSave                  bool                        `json:"autoSave"`
	StartView                 string                      `json:"startView,omitempty"`
	StartZen                  bool                        `json:"startZen"`
	HideSaveButton            bool                        `json:"hideSaveButton"`
	SaveButtonLocation        string                      `json:"saveButtonLocation,omitempty"`
	CollapseDetails           bool                        `json:"collapseDetails"` // Retired with the Details pane; older clients still send it.
	ShowTags                  bool                        `json:"showTags"`
	ViewControlsPosition      string                      `json:"viewControlsPosition,omitempty"`
	HideCursorHighlight       bool                        `json:"hideCursorHighlight"`
	HideSyntaxHighlight       bool                        `json:"hideSyntaxHighlight"`
	InteractivePreview        bool                        `json:"interactivePreview"`
	HomeHideSensitive         bool                        `json:"homeHideSensitive"`
	HomeHideContent           bool                        `json:"homeHideContent"`
	ShowAppVersion            bool                        `json:"showAppVersion"`
	ShowEncryptionStatus      bool                        `json:"showEncryptionStatus"`
	HomeDefaultLayout         string                      `json:"homeDefaultLayout,omitempty"`
	StatusDisplay             string                      `json:"statusDisplay,omitempty"`
	ImageQuality              string                      `json:"imageQuality,omitempty"`
	UnusedFiles               string                      `json:"unusedFiles,omitempty"`
	Thumbnails                bool                        `json:"thumbnails"`
	LinkPreviews              bool                        `json:"linkPreviews"`
	ContentWidth              string                      `json:"contentWidth,omitempty"`
	ZenPageWidth              string                      `json:"zenPageWidth,omitempty"`
	Theme                     string                      `json:"theme,omitempty"`
	AccentColor               string                      `json:"accentColor,omitempty"`
	FontFamily                string                      `json:"fontFamily,omitempty"`
	FontFamilyGoogle          bool                        `json:"fontFamilyGoogle"`
	FontSize                  string                      `json:"fontSize,omitempty"`
	EditorFontFamily          string                      `json:"editorFontFamily,omitempty"`
	EditorFontFamilyGoogle    bool                        `json:"editorFontFamilyGoogle"`
	EditorFontSize            string                      `json:"editorFontSize,omitempty"`
	PreviewFontFamily         string                      `json:"previewFontFamily,omitempty"`
	PreviewFontFamilyGoogle   bool                        `json:"previewFontFamilyGoogle"`
	PreviewFontSize           string                      `json:"previewFontSize,omitempty"`
	ZenFontFamily             string                      `json:"zenFontFamily,omitempty"`
	ZenFontFamilyGoogle       bool                        `json:"zenFontFamilyGoogle"`
	ZenFontSize               string                      `json:"zenFontSize,omitempty"`
	ZenWordCount              bool                        `json:"zenWordCount"`
	ZenShowTitle              bool                        `json:"zenShowTitle"`
	ZenShowControls           bool                        `json:"zenShowControls"`
	ZenInteractivePreview     bool                        `json:"zenInteractivePreview"`
	HideToolbar               bool                        `json:"hideToolbar"` // Retired with the formatting toolbar; older clients still send it.
	ShortcutPrefix            ShortcutBinding             `json:"shortcutPrefix"`
	KeyboardShortcuts         map[string]*ShortcutBinding `json:"keyboardShortcuts"`
	ShortcutConfirmationSkips map[string]bool             `json:"shortcutConfirmationSkips"`
	SyncPatch                 map[string]json.RawMessage  `json:"_sync_patch,omitempty"`
	SyncBase                  map[string]json.RawMessage  `json:"_sync_base,omitempty"`
}

type ShortcutStep struct {
	Key       string   `json:"key"`
	Modifiers []string `json:"modifiers"`
}

type ShortcutBinding struct {
	Steps []ShortcutStep `json:"steps"`
}

// What happens to files no note uses: kept, or deleted 30 days after the last note let go.
const (
	UnusedFilesKeep      = "keep"
	UnusedFilesDelete30d = "delete-30d"
)

var defaultShortcutPrefix = ShortcutBinding{Steps: []ShortcutStep{{Key: "e", Modifiers: []string{"Mod"}}}}

func Defaults() *Preferences {
	return &Preferences{
		ReduceMotion:              "system",
		AutoSave:                  true,
		StartView:                 "rich",
		ViewControlsPosition:      "top-bar",
		HideSaveButton:            true,
		InteractivePreview:        true,
		ShowEncryptionStatus:      true,
		HomeDefaultLayout:         "list",
		ImageQuality:              "compressed",
		UnusedFiles:               UnusedFilesKeep,
		Thumbnails:                true,
		SaveButtonLocation:        "panel",
		ContentWidth:              "standard",
		ZenPageWidth:              "standard",
		FontSize:                  "1rem",
		EditorFontSize:            "1rem",
		PreviewFontSize:           "1rem",
		ZenFontFamily:             "Inter",
		ZenFontFamilyGoogle:       true,
		ZenFontSize:               "1.25rem",
		ZenWordCount:              true,
		ZenShowTitle:              true,
		ZenShowControls:           true,
		ShortcutPrefix:            defaultShortcutPrefix,
		KeyboardShortcuts:         map[string]*ShortcutBinding{},
		ShortcutConfirmationSkips: map[string]bool{},
	}
}

var fieldNames = map[string]struct{}{
	"aiEnabled":    {},
	"reduceMotion": {},
	"autoSave":     {}, "startView": {}, "startZen": {}, "hideToolbar": {}, "hideSaveButton": {},
	"saveButtonLocation": {}, "collapseDetails": {}, "showTags": {}, "viewControlsPosition": {}, "hideCursorHighlight": {}, "hideSyntaxHighlight": {},
	"interactivePreview": {}, "homeHideContent": {}, "homeHideSensitive": {}, "homeDefaultLayout": {}, "showAppVersion": {}, "showEncryptionStatus": {}, "statusDisplay": {}, "contentWidth": {},
	"imageQuality": {}, "unusedFiles": {}, "thumbnails": {}, "linkPreviews": {},
	"zenPageWidth": {}, "theme": {}, "accentColor": {}, "fontFamily": {},
	"fontFamilyGoogle": {}, "fontSize": {}, "editorFontFamily": {},
	"editorFontFamilyGoogle": {}, "editorFontSize": {}, "previewFontFamily": {},
	"previewFontFamilyGoogle": {}, "previewFontSize": {}, "zenFontFamily": {},
	"zenFontFamilyGoogle": {}, "zenFontSize": {}, "zenWordCount": {},
	"zenShowTitle": {}, "zenShowControls": {}, "zenInteractivePreview": {},
	"shortcutPrefix": {}, "keyboardShortcuts": {}, "shortcutConfirmationSkips": {},
}

var shortcutCommandIDPattern = regexp.MustCompile(`^[a-z][a-z0-9.-]{0,63}$`)
var shortcutKeyPattern = regexp.MustCompile(`^[A-Za-z0-9/;]$`)

var fontSizes = map[string]struct{}{
	"0.8rem": {}, "0.9rem": {}, "1rem": {}, "1.1rem": {}, "1.25rem": {}, "1.5rem": {},
}

func validContentWidth(value string) bool {
	switch value {
	case "compact", "medium", "standard", "wide", "extra-wide", "full":
		return true
	default:
		return false
	}
}

func validViewControlsPosition(value string) bool {
	switch value {
	case "top-bar", "editor-corner", "above-editor":
		return true
	default:
		return false
	}
}

func validStartView(value string) bool {
	switch value {
	case "rich", "editor", "preview", "split", "zen":
		return true
	default:
		return false
	}
}

func validHomeLayout(value string) bool {
	return value == "list" || value == "grid" || value == "split"
}

func validImageQuality(value string) bool {
	return value == "compressed" || value == "original"
}

func validUnusedFiles(value string) bool {
	return value == UnusedFilesKeep || value == UnusedFilesDelete30d
}

func validSaveButtonLocation(value string) bool {
	return value == "panel" || value == "header"
}

func validFontSize(value string) bool {
	_, ok := fontSizes[value]
	return ok
}

func validShortcutBinding(binding *ShortcutBinding) bool {
	if binding == nil || len(binding.Steps) < 1 || len(binding.Steps) > 2 {
		return false
	}
	for i, step := range binding.Steps {
		if !shortcutKeyPattern.MatchString(step.Key) {
			return false
		}
		if i == 0 && !slices.Equal(step.Modifiers, []string{"Mod"}) && !slices.Equal(step.Modifiers, []string{"Mod", "Shift"}) {
			return false
		}
		if i == 1 && len(step.Modifiers) != 0 {
			return false
		}
	}
	return true
}

func validShortcutPrefix(binding ShortcutBinding) bool {
	return len(binding.Steps) == 1 && validShortcutBinding(&binding)
}

func validKeyboardShortcuts(value map[string]*ShortcutBinding) bool {
	if len(value) > 64 {
		return false
	}
	for id, binding := range value {
		if !shortcutCommandIDPattern.MatchString(id) || (binding != nil && !validShortcutBinding(binding)) {
			return false
		}
	}
	return true
}

func validShortcutConfirmationSkips(value map[string]bool) bool {
	if len(value) > 64 {
		return false
	}
	for id, skip := range value {
		if !shortcutCommandIDPattern.MatchString(id) || !skip {
			return false
		}
	}
	return true
}

var accentPattern = regexp.MustCompile(`^#[0-9a-fA-F]{6}$`)
var themePattern = regexp.MustCompile(`^[a-z0-9][a-z0-9_-]{0,63}$`)

func validAppearance(key, value string) bool {
	if value == "" {
		return true
	}
	switch key {
	case "theme":
		return themePattern.MatchString(value)
	case "accentColor":
		return accentPattern.MatchString(value)
	case "statusDisplay":
		return value == "normal" || value == "compact" || value == "off"
	default:
		if len(value) > 480 || strings.TrimSpace(value) != value || strings.ContainsAny(value, `"\;,`) {
			return false
		}
		units := 0
		for _, r := range value {
			if unicode.IsControl(r) {
				return false
			}
			units += utf16.RuneLen(r)
		}
		return units <= 120
	}
}

func ValidateField(key string, value json.RawMessage) error {
	if _, ok := fieldNames[key]; !ok || len(value) > 16<<10 {
		return fmt.Errorf("invalid preference field")
	}
	switch key {
	case "theme", "accentColor", "statusDisplay", "fontFamily", "editorFontFamily", "previewFontFamily", "zenFontFamily":
		var v *string
		if json.Unmarshal(value, &v) != nil || v == nil || !validAppearance(key, *v) {
			return fmt.Errorf("invalid preference value for %q", key)
		}
	case "reduceMotion":
		var v string
		if err := json.Unmarshal(value, &v); err != nil || (v != "system" && v != "always" && v != "never") {
			return fmt.Errorf("invalid preference value for %q", key)
		}
	case "startView":
		var v string
		if err := json.Unmarshal(value, &v); err != nil || !validStartView(v) {
			return fmt.Errorf("invalid preference value for %q", key)
		}
	case "viewControlsPosition":
		var v string
		if err := json.Unmarshal(value, &v); err != nil || !validViewControlsPosition(v) {
			return fmt.Errorf("invalid preference value for %q", key)
		}
	case "contentWidth", "zenPageWidth":
		var v string
		if err := json.Unmarshal(value, &v); err != nil || !validContentWidth(v) {
			return fmt.Errorf("invalid preference value for %q", key)
		}
	case "homeDefaultLayout":
		var v string
		if err := json.Unmarshal(value, &v); err != nil || !validHomeLayout(v) {
			return fmt.Errorf("invalid preference value for %q", key)
		}
	case "imageQuality":
		var v string
		if err := json.Unmarshal(value, &v); err != nil || !validImageQuality(v) {
			return fmt.Errorf("invalid preference value for %q", key)
		}
	case "unusedFiles":
		var v string
		if err := json.Unmarshal(value, &v); err != nil || !validUnusedFiles(v) {
			return fmt.Errorf("invalid preference value for %q", key)
		}
	case "saveButtonLocation":
		var v string
		if err := json.Unmarshal(value, &v); err != nil || !validSaveButtonLocation(v) {
			return fmt.Errorf("invalid preference value for %q", key)
		}
	case "fontSize", "editorFontSize", "previewFontSize", "zenFontSize":
		var v string
		if err := json.Unmarshal(value, &v); err != nil || !validFontSize(v) {
			return fmt.Errorf("invalid preference value for %q", key)
		}
	case "keyboardShortcuts":
		var v map[string]*ShortcutBinding
		if err := jsonv2.Unmarshal(value, &v, jsonv2.RejectUnknownMembers(true)); err != nil || v == nil || !validKeyboardShortcuts(v) {
			return fmt.Errorf("invalid preference value for %q", key)
		}
	case "shortcutPrefix":
		var v ShortcutBinding
		if err := jsonv2.Unmarshal(value, &v, jsonv2.RejectUnknownMembers(true)); err != nil || !validShortcutPrefix(v) {
			return fmt.Errorf("invalid preference value for %q", key)
		}
	case "shortcutConfirmationSkips":
		var v map[string]bool
		if err := json.Unmarshal(value, &v); err != nil || v == nil || !validShortcutConfirmationSkips(v) {
			return fmt.Errorf("invalid preference value for %q", key)
		}
	default:
		var v *bool
		if err := json.Unmarshal(value, &v); err != nil || v == nil {
			return fmt.Errorf("invalid preference value for %q", key)
		}
	}
	return nil
}

func Validate(p *Preferences) error {
	if p.Revision < 0 {
		return fmt.Errorf("invalid preference revision")
	}
	for key, value := range map[string]string{
		"statusDisplay": p.StatusDisplay, "theme": p.Theme, "accentColor": p.AccentColor,
		"fontFamily": p.FontFamily, "editorFontFamily": p.EditorFontFamily,
		"previewFontFamily": p.PreviewFontFamily, "zenFontFamily": p.ZenFontFamily,
	} {
		if !validAppearance(key, value) {
			return fmt.Errorf("invalid preference value for %q", key)
		}
	}
	if err := ValidatePatch(p.SyncPatch); err != nil {
		return err
	}
	if err := ValidatePatch(p.SyncBase); err != nil {
		return err
	}
	if p.ReduceMotion == "" {
		p.ReduceMotion = "system"
	}
	if p.ReduceMotion != "system" && p.ReduceMotion != "always" && p.ReduceMotion != "never" {
		return fmt.Errorf("invalid preference value for %q", "reduceMotion")
	}
	if p.StartView == "" {
		p.StartView = "rich"
	}
	if len(p.ShortcutPrefix.Steps) == 0 {
		p.ShortcutPrefix = defaultShortcutPrefix
	}
	if p.KeyboardShortcuts == nil {
		p.KeyboardShortcuts = map[string]*ShortcutBinding{}
	}
	if p.ShortcutConfirmationSkips == nil {
		p.ShortcutConfirmationSkips = map[string]bool{}
	}
	if p.ContentWidth != "" && !validContentWidth(p.ContentWidth) {
		return fmt.Errorf("invalid preference value for %q", "contentWidth")
	}
	if p.ZenPageWidth != "" && !validContentWidth(p.ZenPageWidth) {
		return fmt.Errorf("invalid preference value for %q", "zenPageWidth")
	}
	if !validStartView(p.StartView) {
		return fmt.Errorf("invalid preference value for %q", "startView")
	}
	if p.ViewControlsPosition != "" && !validViewControlsPosition(p.ViewControlsPosition) {
		return fmt.Errorf("invalid preference value for %q", "viewControlsPosition")
	}
	if p.HomeDefaultLayout != "" && !validHomeLayout(p.HomeDefaultLayout) {
		return fmt.Errorf("invalid preference value for %q", "homeDefaultLayout")
	}
	if p.SaveButtonLocation != "" && !validSaveButtonLocation(p.SaveButtonLocation) {
		return fmt.Errorf("invalid preference value for %q", "saveButtonLocation")
	}
	if p.ImageQuality != "" && !validImageQuality(p.ImageQuality) {
		return fmt.Errorf("invalid preference value for %q", "imageQuality")
	}
	if p.UnusedFiles != "" && !validUnusedFiles(p.UnusedFiles) {
		return fmt.Errorf("invalid preference value for %q", "unusedFiles")
	}
	for key, value := range map[string]string{
		"fontSize": p.FontSize, "editorFontSize": p.EditorFontSize,
		"previewFontSize": p.PreviewFontSize, "zenFontSize": p.ZenFontSize,
	} {
		if value != "" && !validFontSize(value) {
			return fmt.Errorf("invalid preference value for %q", key)
		}
	}
	if !validKeyboardShortcuts(p.KeyboardShortcuts) {
		return fmt.Errorf("invalid preference value for %q", "keyboardShortcuts")
	}
	if !validShortcutPrefix(p.ShortcutPrefix) {
		return fmt.Errorf("invalid preference value for %q", "shortcutPrefix")
	}
	if !validShortcutConfirmationSkips(p.ShortcutConfirmationSkips) {
		return fmt.Errorf("invalid preference value for %q", "shortcutConfirmationSkips")
	}
	return nil
}

func ValidatePatch(patch map[string]json.RawMessage) error {
	for key, value := range patch {
		if err := ValidateField(key, value); err != nil {
			return err
		}
	}
	return nil
}

func Fields(p *Preferences) (map[string]json.RawMessage, error) {
	encoded, err := json.Marshal(p)
	if err != nil {
		return nil, err
	}
	fields := make(map[string]json.RawMessage)
	if err := json.Unmarshal(encoded, &fields); err != nil {
		return nil, err
	}
	delete(fields, "revision")
	delete(fields, "_sync_patch")
	delete(fields, "_sync_base")
	return fields, nil
}

func patchConflicts(currentFields map[string]json.RawMessage, operation *Preferences) (bool, error) {
	for key, desired := range operation.SyncPatch {
		base, ok := operation.SyncBase[key]
		if !ok {
			return true, nil
		}
		currentValue, exists := currentFields[key]
		if !exists {
			currentValue = json.RawMessage(`""`)
		}
		if !jsonEqual(currentValue, base) && !jsonEqual(currentValue, desired) {
			return true, nil
		}
	}
	return false, nil
}

// Resolve applies a validated preferences operation to the latest stored settings.
func Resolve(current, operation *Preferences, base *int64) (*Preferences, bool, error) {
	stale := base != nil && *base != current.Revision
	if len(operation.SyncPatch) == 0 {
		return operation, stale, nil
	}
	fields, err := Fields(current)
	if err != nil {
		return nil, false, err
	}
	if stale {
		if conflict, err := patchConflicts(fields, operation); err != nil || conflict {
			return nil, conflict, err
		}
	}
	for key, value := range operation.SyncPatch {
		fields[key] = value
	}
	encoded, err := json.Marshal(fields)
	if err != nil {
		return nil, false, err
	}
	var next Preferences
	decoder := json.NewDecoder(bytes.NewReader(encoded))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&next); err != nil {
		return nil, false, err
	}
	next.Revision = current.Revision
	return &next, false, nil
}

func jsonEqual(left, right json.RawMessage) bool {
	return bytes.Equal(bytes.TrimSpace(left), bytes.TrimSpace(right))
}
