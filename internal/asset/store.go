package asset

import (
	"context"
	"crypto/rand"
	"encoding/base32"
	"errors"
	"fmt"
	"io"
	"maps"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"

	"vylk/internal/note"
)

// ErrNotFound reports a key with no stored object.
var ErrNotFound = errors.New("stored asset not found")

// Store keeps complete asset blobs. Local disk and S3-compatible services implement it.
type Store interface {
	// Put stores the complete staged file under key. It may move the file; the caller removes
	// whatever is left. The object is visible only once complete.
	Put(ctx context.Context, key, stagedPath string) error
	// Get opens the object and reports its size.
	Get(ctx context.Context, key string) (io.ReadCloser, int64, error)
	// GetRange opens an object at the start of a span, which must lie inside it. The caller
	// reads the span's length and no more.
	GetRange(ctx context.Context, key string, span Range) (io.ReadCloser, error)
	// Delete removes the object. Deleting a missing key succeeds.
	Delete(ctx context.Context, key string) error
}

// IDs are 128 random bits in lowercase base32, so they are safe as file names and object
// keys on case-insensitive filesystems.
var idPattern = regexp.MustCompile(`^[a-z2-7]{26}$`)

func ValidID(id string) bool { return idPattern.MatchString(id) }

var linkPattern = regexp.MustCompile(`assets/([a-z2-7]+)`)

// LinkedIDs returns the files a note's text links to. Like assetIDsIn in the browser, it counts
// every address, in code too: one too many only keeps a file longer.
func LinkedIDs(text string) []string {
	ids := map[string]bool{}
	for _, match := range linkPattern.FindAllStringSubmatch(text, -1) {
		if ValidID(match[1]) {
			ids[match[1]] = true
		}
	}
	return slices.Sorted(maps.Keys(ids))
}

// LocalStore keeps blobs under one directory, sharded by the key's first two characters.
type LocalStore struct{ dir string }

func NewLocalStore(dir string) (*LocalStore, error) {
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return nil, fmt.Errorf("create asset directory: %w", err)
	}
	return &LocalStore{dir: dir}, nil
}

func (s *LocalStore) path(key string) (string, error) {
	if len(key) < 2 || filepath.Base(key) != key || key[0] == '.' {
		return "", fmt.Errorf("invalid asset key %q", key)
	}
	return filepath.Join(s.dir, key[:2], key), nil
}

// Put renames the staged file into place, so staging must share the store's filesystem.
func (s *LocalStore) Put(_ context.Context, key, stagedPath string) error {
	target, err := s.path(key)
	if err != nil {
		return err
	}
	shard := filepath.Dir(target)
	if err := os.MkdirAll(shard, 0o700); err != nil {
		return err
	}
	if err := os.Rename(stagedPath, target); err != nil {
		return err
	}
	return note.SyncDirectory(shard)
}

func (s *LocalStore) Get(_ context.Context, key string) (io.ReadCloser, int64, error) {
	target, err := s.path(key)
	if err != nil {
		return nil, 0, err
	}
	file, err := os.Open(target)
	if errors.Is(err, os.ErrNotExist) {
		return nil, 0, ErrNotFound
	}
	if err != nil {
		return nil, 0, err
	}
	info, err := file.Stat()
	if err != nil {
		_ = file.Close()
		return nil, 0, err
	}
	return file, info.Size(), nil
}

func (s *LocalStore) GetRange(ctx context.Context, key string, span Range) (io.ReadCloser, error) {
	file, _, err := s.Get(ctx, key)
	if err != nil {
		return nil, err
	}
	if _, err := file.(io.Seeker).Seek(span.Start, io.SeekStart); err != nil {
		_ = file.Close()
		return nil, err
	}
	return file, nil
}

func (s *LocalStore) Delete(_ context.Context, key string) error {
	target, err := s.path(key)
	if err != nil {
		return err
	}
	return note.RemoveAndSync(filepath.Dir(target), filepath.Base(target))
}

// NewID returns a fresh random ID in the format ValidID accepts.
func NewID() (string, error) {
	var raw [16]byte
	if _, err := rand.Read(raw[:]); err != nil {
		return "", err
	}
	return strings.ToLower(base32.StdEncoding.WithPadding(base32.NoPadding).EncodeToString(raw[:])), nil
}
