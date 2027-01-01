package asset

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"math"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"time"
)

var (
	// ErrOffsetMismatch reports an upload resuming past the bytes the server holds.
	ErrOffsetMismatch = errors.New("upload offset is past the staged bytes")
	// ErrTooLarge reports an upload with more bytes than it declared.
	ErrTooLarge = errors.New("upload is larger than declared")
	// ErrDamaged reports a piece that is not the one its sender hashed.
	ErrDamaged = errors.New("the piece was damaged on the way")
	// ErrDiskFull reports too little free space to stage the rest of an upload.
	ErrDiskFull = errors.New("not enough free disk space to stage the upload")
)

// PieceBytes is the most one Write takes. A piece is held in memory until its hash is checked, so
// everything staged is as it was sent.
const PieceBytes = 16 << 20

// Uploads may fill this share of the free disk; the database and notes need the rest.
const usableShare = 0.8

// Staging holds partial uploads on local disk, one file per asset, so a resumed upload
// knows exactly how many bytes the server already has.
type Staging struct {
	dir string
	// free reports the disk's free bytes; tests replace it.
	free func(dir string) (uint64, bool)
	// expected counts the bytes that running uploads have yet to write.
	expected atomic.Int64
}

func NewStaging(dir string) (*Staging, error) {
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return nil, fmt.Errorf("create upload staging directory: %w", err)
	}
	return &Staging{dir: dir, free: freeDiskBytes}, nil
}

// HasRoom reports whether another upload of size bytes fits beside those running.
func (s *Staging) HasRoom(size int64) bool {
	expected := s.expected.Load()
	return size >= 0 && size <= math.MaxInt64-expected && s.fits(expected+size)
}

func (s *Staging) fits(size int64) bool {
	free, known := s.free(s.dir)
	return !known || float64(size) <= usableShare*float64(free)
}

func (s *Staging) Path(id string) string { return filepath.Join(s.dir, id+".part") }

// Offset returns the number of staged bytes, 0 when nothing is staged.
func (s *Staging) Offset(id string) (int64, error) {
	info, err := os.Stat(s.Path(id))
	if errors.Is(err, os.ErrNotExist) {
		return 0, nil
	}
	if err != nil {
		return 0, err
	}
	return info.Size(), nil
}

// Write keeps the first offset staged bytes and appends the piece in body, whose SHA-256 in hex
// is sum, up to total bytes in all. It returns the staged size, which grows only by a whole piece
// unless the disk fails.
// A client may resume from an earlier offset than the server holds; a later one fails.
// length is the size the piece declares, or -1; it only sizes the buffer.
// progress runs after every read, so a slow piece can extend its deadlines.
func (s *Staging) Write(id string, offset, total int64, body io.Reader, length int64, sum string, progress func()) (int64, error) {
	staged, err := s.Offset(id)
	if err != nil {
		return 0, err
	}
	if offset < 0 || offset > staged || offset > total {
		return staged, ErrOffsetMismatch
	}
	// Uploads share the disk, so each leaves room for what the others still send.
	left := total - offset
	var expected int64
	for {
		held := s.expected.Load()
		if left > math.MaxInt64-held {
			return staged, ErrDiskFull
		}
		expected = held + left
		if s.expected.CompareAndSwap(held, expected) {
			break
		}
	}
	defer func() { s.expected.Add(-left) }()
	if !s.fits(expected) {
		return staged, ErrDiskFull
	}
	limit := min(left, PieceBytes)
	var piece bytes.Buffer
	if length > 0 {
		// ReadFrom doubles a buffer without MinRead bytes to spare, even just to find the end.
		piece.Grow(int(min(length, limit)) + bytes.MinRead)
	}
	if _, err := piece.ReadFrom(&progressReader{io.LimitReader(body, limit+1), progress}); err != nil {
		return staged, err
	}
	if int64(piece.Len()) > limit {
		return staged, ErrTooLarge
	}
	if got := sha256.Sum256(piece.Bytes()); hex.EncodeToString(got[:]) != sum {
		return staged, ErrDamaged
	}
	flags := os.O_RDWR
	if offset == 0 {
		flags |= os.O_CREATE
	}
	file, err := os.OpenFile(s.Path(id), flags, 0600)
	if err != nil {
		return staged, err
	}
	defer file.Close()
	if err := file.Truncate(offset); err != nil {
		return 0, err
	}
	written, err := file.WriteAt(piece.Bytes(), offset)
	if err == nil {
		err = file.Sync()
	}
	return offset + int64(written), err
}

func (s *Staging) Remove(id string) error {
	err := os.Remove(s.Path(id))
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	return err
}

// Files staged under this prefix are only on their way to the store.
const passingPrefix = "thumb-"

// CreatePassing creates a file for bytes that go to the store at once. The caller removes it;
// Sweep removes one that a crash left.
func (s *Staging) CreatePassing() (*os.File, error) { return os.CreateTemp(s.dir, passingPrefix) }

// Sweep removes staged files untouched since before, keeping the IDs in keep.
func (s *Staging) Sweep(before time.Time, keep func(id string) bool) error {
	entries, err := os.ReadDir(s.dir)
	if err != nil {
		return err
	}
	for _, entry := range entries {
		id, ok := strings.CutSuffix(entry.Name(), ".part")
		if entry.IsDir() || ok && keep(id) || !ok && !strings.HasPrefix(entry.Name(), passingPrefix) {
			continue
		}
		info, err := entry.Info()
		if err != nil || !info.ModTime().Before(before) {
			continue
		}
		if err := os.Remove(filepath.Join(s.dir, entry.Name())); err != nil && !errors.Is(err, os.ErrNotExist) {
			return err
		}
	}
	return nil
}

type progressReader struct {
	r        io.Reader
	progress func()
}

func (p *progressReader) Read(b []byte) (int, error) {
	n, err := p.r.Read(b)
	if p.progress != nil {
		p.progress()
	}
	return n, err
}
