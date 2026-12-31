package asset

import (
	"context"
	"errors"
	"io"
	"os"
	"path/filepath"
	"testing"
)

func TestNewIDMatchesTheIDFormat(t *testing.T) {
	id, err := NewID()
	if err != nil || !ValidID(id) {
		t.Fatalf("NewID() = %q, %v", id, err)
	}
}

func TestLocalStoreRoundTripsAndRejectsUnsafeKeys(t *testing.T) {
	store, err := NewLocalStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	staged := filepath.Join(t.TempDir(), "upload.part")
	if err := os.WriteFile(staged, []byte("bytes"), 0o600); err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()
	if err := store.Put(ctx, "abcdef", staged); err != nil {
		t.Fatal(err)
	}
	body, size, err := store.Get(ctx, "abcdef")
	if err != nil {
		t.Fatal(err)
	}
	data, _ := io.ReadAll(body)
	body.Close()
	if string(data) != "bytes" || size != 5 {
		t.Fatalf("Get = %q (%d)", data, size)
	}
	if err := store.Delete(ctx, "abcdef"); err != nil {
		t.Fatal(err)
	}
	if err := store.Delete(ctx, "abcdef"); err != nil {
		t.Fatalf("deleting a missing key: %v", err)
	}
	if _, _, err := store.Get(ctx, "abcdef"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("Get after delete = %v", err)
	}
	for _, key := range []string{"", "a", "../etc", "ab/cd", ".staging"} {
		if _, _, err := store.Get(ctx, key); err == nil || errors.Is(err, ErrNotFound) {
			t.Errorf("key %q was not rejected: %v", key, err)
		}
	}
}

func TestLocalStoreGetRange(t *testing.T) {
	store, err := NewLocalStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()
	staged := filepath.Join(store.dir, "staged")
	if err := os.WriteFile(staged, []byte("0123456789"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := store.Put(ctx, "abcdef", staged); err != nil {
		t.Fatal(err)
	}
	body, err := store.GetRange(ctx, "abcdef", Range{3, 6})
	if err != nil {
		t.Fatal(err)
	}
	defer body.Close()
	if got, _ := io.ReadAll(io.LimitReader(body, 4)); string(got) != "3456" {
		t.Fatalf("range = %q", got)
	}
	if _, err := store.GetRange(ctx, "missing", Range{0, 1}); !errors.Is(err, ErrNotFound) {
		t.Fatalf("missing file = %v", err)
	}
}

// The browser reads the same addresses (asset-links.test.js).
func TestLinkedIDsReadsEveryFormOfAnAddress(t *testing.T) {
	const id = "ab3dkq7mzx2vlp5r6yfh4wncte"
	for _, address := range []string{
		"/assets/" + id, "assets/" + id + "?a=1", `\/assets\/` + id, "/assets&#47;" + id, "/assets&#x2F;" + id,
		"/assets&sol;" + id, "/assets/&#97;" + id[1:], "/%61ssets/%61" + id[1:], "/assets/./" + id,
		"/assets/x/../" + id, "/assets/%2e/" + id, "/assets/x/&period;./" + id,
		"/assets/a/b/../../" + id, "/assets/a/./../" + id, "/assets/a/b/../c/../../" + id, "/assets/a//../../" + id,
		"/assets/a%2Fb/%2e%2E/" + id, "/assets/a(b)/../" + id, "</assets/a b/.%2e/" + id + ">", "/../assets/" + id,
		`\assets\` + id, "/assets/\n" + id, "/assets/x/.\n./" + id, "/assets/x/.&#46;/" + id, "/assets/&NewLine;" + id,
	} {
		if got := LinkedIDs("![a](" + address + ")"); len(got) != 1 || got[0] != id {
			t.Errorf("LinkedIDs(%s) = %v", address, got)
		}
	}
	for _, text := range []string{
		"/assets/" + id + "x", "/assets/" + id[1:], "a " + id, `\/files\/` + id,
		"/assets/../" + id, "/assets/a/" + id, "/assets/a/b/../" + id, "/assets/a/../../" + id,
	} {
		if got := LinkedIDs(text); len(got) != 0 {
			t.Errorf("LinkedIDs(%s) = %v", text, got)
		}
	}
}
