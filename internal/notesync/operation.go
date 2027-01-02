package notesync

import (
	"encoding/base64"
	"encoding/json"
	jsonv2 "encoding/json/v2"
	"errors"
	"math"
	"mime"
	"regexp"
	"slices"
	"strings"
	"unicode"

	"vylk/internal/asset"
	"vylk/internal/note"
	"vylk/internal/preference"
)

const MaxPushBytes = 4 << 20

// AssetsNoteID is the note_id of asset operations, which belong to no note.
const AssetsNoteID = "__assets__"

// MaxNoteAssets bounds the references one note can carry.
const MaxNoteAssets = 10000

var identifierPattern = regexp.MustCompile(`^[A-Za-z0-9_-]{1,128}$`)

type PushRequest struct {
	DeviceID   string      `json:"device_id"`
	Operations []Operation `json:"operations"`
}

type Operation struct {
	ClientSequence int64                   `json:"client_sequence"`
	OpID           string                  `json:"op_id"`
	Type           string                  `json:"type"`
	NoteID         string                  `json:"note_id,omitempty"`
	BaseRevision   *int64                  `json:"base_revision,omitempty"`
	Title          string                  `json:"title,omitempty"`
	Tags           string                  `json:"tags,omitempty"`
	Content        string                  `json:"content,omitempty"`
	BaseContent    string                  `json:"base_content,omitempty"`
	Sensitive      *bool                   `json:"sensitive,omitempty"`
	Pinned         bool                    `json:"pinned,omitempty"`
	Prefs          *preference.Preferences `json:"prefs,omitempty"`
	AssetIDs       *[]string               `json:"asset_ids,omitempty"`
	DeleteAssets   bool                    `json:"delete_assets,omitempty"`
	Asset          *AssetCreate            `json:"asset,omitempty"`
}

// AssetCreate announces an asset before its bytes upload. Size counts the bytes the server
// will store; Meta is plaintext JSON or, in a vault, an encrypted envelope. An asset.rename
// carries the ID and the metadata with the new name, without a size.
type AssetCreate struct {
	ID   string          `json:"id"`
	Size *int64          `json:"size,omitempty"`
	Meta json.RawMessage `json:"meta"`
}

// MaxAssetMetaBytes bounds an asset's metadata, sealed or not.
const MaxAssetMetaBytes = 4 << 10

type OperationResult struct {
	ClientSequence  int64  `json:"client_sequence"`
	OpID            string `json:"op_id"`
	Status          string `json:"status"`
	Revision        int64  `json:"revision,omitempty"`
	CurrentRevision int64  `json:"current_revision,omitempty"`
	PinOrder        int64  `json:"pin_order,omitempty"`
	// What a save stored differently from what was sent, so its device need not download the
	// note: always its time, and its tags when they were rewritten.
	UpdatedAt string  `json:"updated_at,omitempty"`
	Tags      *string `json:"tags,omitempty"`
}

// PushResponse gives the last change before and after the batch. A device that already had
// every change up to SyncFrom has them all up to SyncTo.
type PushResponse struct {
	Acknowledged     []OperationResult `json:"acknowledged"`
	ExpectedSequence int64             `json:"expected_sequence"`
	SyncFrom         int64             `json:"sync_from"`
	SyncTo           int64             `json:"sync_to"`
}

func ValidIdentifier(value string) bool { return identifierPattern.MatchString(value) }

func ValidSequence(sequence int64, opID string, base *int64) bool {
	return sequence > 0 && sequence < math.MaxInt64 && ValidIdentifier(opID) && (base == nil || *base >= 0)
}

func ValidPayload(kind, id string, file *AssetCreate, prefs *preference.Preferences, refs *[]string, deleteAssets, pinned bool) bool {
	return (!pinned || kind == "note.pin" || kind == "note.save") &&
		(kind != "noop" && kind != "prefs.save" || id == "" || note.ValidID(id)) &&
		(file == nil || kind == "asset.create" || kind == "asset.rename") &&
		(prefs == nil || kind == "prefs.save") && (refs == nil || kind == "note.save") &&
		(!deleteAssets || kind == "note.delete")
}

func Validate(operation Operation) error {
	if !ValidSequence(operation.ClientSequence, operation.OpID, operation.BaseRevision) ||
		!ValidPayload(operation.Type, operation.NoteID, operation.Asset, operation.Prefs, operation.AssetIDs, operation.DeleteAssets, operation.Pinned) ||
		operation.Type != "note.save" && (operation.Content != "" || operation.Tags != "" || operation.Title != "" || operation.Sensitive != nil) {
		return errors.New("invalid sync operation")
	}
	switch operation.Type {
	case "note.save":
		if !note.ValidID(operation.NoteID) || operation.BaseRevision == nil || len(operation.Title) > note.MaxTitleBytes || len(operation.Tags) > note.MaxTagsBytes || !ValidAssetIDs(operation.AssetIDs) {
			return errors.New("invalid note save operation")
		}
	case "note.delete":
		if !note.ValidID(operation.NoteID) || operation.BaseRevision == nil || *operation.BaseRevision < 1 {
			return errors.New("invalid note delete operation")
		}
	case "note.pin":
		if !note.ValidID(operation.NoteID) || operation.BaseRevision == nil {
			return errors.New("invalid note pin operation")
		}
	case "asset.create":
		if operation.NoteID != AssetsNoteID || !ValidAssetCreate(operation.Asset) || !validPlainAssetMeta(operation.Asset, true) {
			return errors.New("invalid asset create operation")
		}
	case "asset.rename":
		if operation.NoteID != AssetsNoteID || !ValidAssetRename(operation.Asset) || !validPlainAssetMeta(operation.Asset, false) {
			return errors.New("invalid asset rename operation")
		}
	case "prefs.save":
		if operation.Prefs == nil || preference.Validate(operation.Prefs) != nil {
			return errors.New("invalid preferences operation")
		}
	case "noop":
	default:
		return errors.New("unknown sync operation")
	}
	return nil
}

// ValidAssetIDs accepts an absent list, which leaves a note's references unchanged.
func ValidAssetIDs(ids *[]string) bool {
	if ids == nil {
		return true
	}
	if len(*ids) > MaxNoteAssets {
		return false
	}
	for _, id := range *ids {
		if !asset.ValidID(id) {
			return false
		}
	}
	return true
}

func ValidAssetCreate(create *AssetCreate) bool {
	return validAsset(create) && create.Size != nil && *create.Size >= 0
}

func validAsset(create *AssetCreate) bool {
	return create != nil && asset.ValidID(create.ID) &&
		len(create.Meta) > 0 && len(create.Meta) <= MaxAssetMetaBytes
}

func ValidAssetRename(rename *AssetCreate) bool {
	return validAsset(rename) && (rename.Size == nil || *rename.Size == 0)
}

// ErrAssetExtension refuses a name with another extension than the file has.
var ErrAssetExtension = errors.New("a rename cannot change a file's extension")

// NameExtension is the text from a file name's last dot, unless it holds a space.
func NameExtension(name string) string {
	name = strings.TrimSpace(name)
	dot := strings.LastIndexByte(name, '.')
	if dot <= 0 || dot == len(name)-1 || strings.ContainsFunc(name[dot:], unicode.IsSpace) {
		return ""
	}
	return name[dot:]
}

// RenamedAssetMeta is the stored plaintext metadata with the name in next, which must keep the
// extension, and with the name it had among the former ones. Nothing else in next is used, so a
// rename cannot change how a file is served.
func RenamedAssetMeta(stored, next json.RawMessage) (json.RawMessage, error) {
	renamed, err := ParsePlainAssetMeta(next)
	if err != nil {
		return nil, err
	}
	current, err := ParsePlainAssetMeta(stored)
	if err != nil {
		return nil, err
	}
	if NameExtension(renamed.Name) != NameExtension(current.Name) {
		return nil, ErrAssetExtension
	}
	var meta map[string]json.RawMessage
	if err := json.Unmarshal(stored, &meta); err != nil {
		return nil, err
	}
	if meta["name"], err = json.Marshal(renamed.Name); err != nil {
		return nil, err
	}
	delete(meta, "former")
	if former := formerNames(current.Former, current.Name, renamed.Name); len(former) > 0 {
		if meta["former"], err = json.Marshal(former); err != nil {
			return nil, err
		}
	}
	return json.Marshal(meta)
}

// MaxFormerNamesBytes bounds the names a file had before, so that its metadata stays small.
const MaxFormerNamesBytes = 1 << 10

// formerNames are the names a file had before this one, first the one it came with. A link in a
// note keeps the name the file had when it was written, and only such a name follows a rename.
func formerNames(former []string, current, next string) []string {
	names := slices.DeleteFunc(append(slices.Clone(former), current), func(name string) bool {
		return name == next
	})
	size := func() (total int) {
		for _, name := range names {
			total += len(name)
		}
		return total
	}
	for len(names) > 0 && size() > MaxFormerNamesBytes {
		// The first name goes last: most links were written with it.
		drop := min(1, len(names)-1)
		names = slices.Delete(names, drop, drop+1)
	}
	return names
}

// PlainAssetMeta is the part of plaintext metadata the server reads to serve a file.
type PlainAssetMeta struct {
	Name   string   `json:"name"`
	MIME   string   `json:"mime"`
	Former []string `json:"former"`
}

func ParsePlainAssetMeta(raw json.RawMessage) (PlainAssetMeta, error) {
	var meta PlainAssetMeta
	if err := json.Unmarshal(raw, &meta); err != nil {
		return meta, err
	}
	if meta.Name == "" || len(meta.Name) > 1024 || len(meta.MIME) > 255 {
		return meta, errors.New("invalid asset metadata")
	}
	return meta, nil
}

var peaksPattern = regexp.MustCompile(`^[0-9a-z]{0,128}$`)

func validThumbHash(value string) bool {
	if value == "" {
		return true
	}
	if len(value) > 64 || strings.ContainsAny(value, "\r\n") {
		return false
	}
	var hash [48]byte
	n, err := base64.StdEncoding.Strict().Decode(hash[:], []byte(value))
	return err == nil && n >= 5
}

const maxMediaSeconds = 1e7

// validPlainAssetMeta also checks what clients use to draw a file before it loads.
func validPlainAssetMeta(file *AssetCreate, create bool) bool {
	var shown struct {
		PlainAssetMeta
		Size       *int64  `json:"size"`
		Compressed bool    `json:"compressed"`
		Width      uint32  `json:"w"`
		Height     uint32  `json:"h"`
		ThumbHash  string  `json:"thumbhash"`
		Duration   float64 `json:"duration"`
		Frame      float64 `json:"frame"`
		Peaks      string  `json:"peaks"`
	}
	if jsonv2.Unmarshal(file.Meta, &shown, jsonv2.RejectUnknownMembers(true)) != nil {
		return false
	}
	if shown.Name == "" || len(shown.Name) > 1024 || len(shown.MIME) > 255 {
		return false
	}
	if shown.Size != nil && (*shown.Size < 0 || create && *shown.Size != *file.Size) {
		return false
	}
	if shown.MIME != "" {
		media, _, err := mime.ParseMediaType(shown.MIME)
		if err != nil || !strings.Contains(media, "/") {
			return false
		}
	}
	var size int
	for _, name := range shown.Former {
		size += len(name)
		if size > MaxFormerNamesBytes || name == "" {
			return false
		}
	}
	return validThumbHash(shown.ThumbHash) && peaksPattern.MatchString(shown.Peaks) &&
		shown.Duration >= 0 && shown.Duration <= maxMediaSeconds &&
		shown.Frame >= 0 && shown.Frame <= shown.Duration
}
