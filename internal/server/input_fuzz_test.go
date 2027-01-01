package server

import (
	"encoding/base64"
	"math"
	"strconv"
	"strings"
	"testing"

	"vylk/internal/asset"
	notepkg "vylk/internal/note"
	"vylk/internal/store"
)

func FuzzNoteCursor(f *testing.F) {
	for _, value := range []string{"", "AA", "bad!", store.EncodeNoteCursor(notepkg.Note{ID: "note_1", UpdatedAt: "2026-01-01T00:00:00Z"})} {
		f.Add(value)
	}
	f.Fuzz(func(t *testing.T, value string) {
		stamp, id, err := store.DecodeNoteCursor(value)
		if err == nil && (!notepkg.ValidID(id) || store.EncodeNoteCursor(notepkg.Note{ID: id, UpdatedAt: stamp}) != value) {
			t.Fatal("invalid cursor round trip")
		}
	})
}

func FuzzNoteIDs(f *testing.F) {
	for _, s := range []string{"", "a,a,b", "a,,b", "%2F", "../", strings.Repeat("a,", 25)} {
		f.Add(s)
	}
	f.Fuzz(func(t *testing.T, s string) {
		ids, code := parseNoteIDs(s)
		if code != "" {
			return
		}
		if len(ids) > 25 {
			t.Fatal("unbounded ids")
		}
		seen := map[string]bool{}
		for _, id := range ids {
			if !notepkg.ValidID(id) || seen[id] {
				t.Fatal("invalid id")
			}
			seen[id] = true
		}
	})
}

func FuzzAssetRange(f *testing.F) {
	for _, s := range []string{"bytes=1-2", "bytes=1-", "bytes=-3", "bytes=0-0,2-3", "bytes=0-999999999999999"} {
		f.Add(s, int64(5))
	}
	f.Fuzz(func(t *testing.T, s string, size int64) {
		if size < 0 {
			return
		}
		span, ok := asset.ParseRange(s, size)
		if span != nil && (!ok || span.Start < 0 || span.End >= size || span.Length() <= 0) {
			t.Fatal("invalid byte range")
		}
	})
}

func FuzzUploadHeaders(f *testing.F) {
	for _, s := range []string{"0", "-1", "+2", "9223372036854775808", strconv.FormatInt(math.MaxInt64, 10)} {
		f.Add(s, strings.Repeat("f", 64))
	}
	f.Fuzz(func(t *testing.T, s, sum string) {
		n, err := decimal(s)
		if err == nil && (n < 0 || len(s) > 19 || strings.Trim(s, "0123456789") != "") {
			t.Fatal("invalid offset")
		}
		if validSHA256(sum) && (len(sum) != 64 || strings.Trim(sum, "abcdef0123456789") != "") {
			t.Fatal("invalid hash")
		}
	})
}

func FuzzVaultEnvelope(f *testing.F) {
	f.Add([]byte(vaultTestEnvelope()))
	f.Add([]byte(`{"v":1,"v":2}`))
	f.Add([]byte(`null`))
	f.Fuzz(func(t *testing.T, b []byte) {
		if validWrappedKey(b) && !validVaultEnvelope(b) {
			t.Fatal("invalid wrapper")
		}
		if n, ok := base64URLLength(string(b)); ok {
			data, err := base64.RawURLEncoding.Strict().DecodeString(string(b))
			if err != nil || len(data) != n {
				t.Fatal("invalid encoded length")
			}
		}
	})
}
