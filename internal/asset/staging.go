package asset

import (
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"time"
)

var (
	// ErrOffsetMismatch reports an upload resuming past the bytes the server holds.
	ErrOffsetMismatch = errors.New("upload offset is past the staged bytes")
	// ErrTooLarge reports an upload with more bytes than it declared.
	ErrTooLarge = errors.New("upload is larger than declared")
	// ErrDiskFull reports too little free space to stage the rest of an upload.
	ErrDiskFull = errors.New("not enough free disk space to stage the upload")
)

// stagingReserve keeps this much disk free for the database and notes.
const stagingReserve = 256 << 20

// Staging holds partial uploads on local disk, one file per asset, so a resumed upload
// knows exactly how many bytes the server already has.
type Staging struct{ dir string }

func NewStaging(dir string) (*Staging, error) {
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return nil, fmt.Errorf("create upload staging directory: %w", err)
	}
	return &Staging{dir: dir}, nil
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

// Write keeps the first offset staged bytes and appends body, up to total bytes in all.
// A client may resume from an earlier offset than the server holds; a later one fails.
// progress runs after every chunk written, so a long upload can extend its deadlines.
func (s *Staging) Write(id string, offset, total int64, body io.Reader, progress func()) (int64, error) {
	file, err := os.OpenFile(s.Path(id), os.O_RDWR|os.O_CREATE, 0o600)
	if err != nil {
		return 0, err
	}
	defer file.Close()
	info, err := file.Stat()
	if err != nil {
		return 0, err
	}
	if offset < 0 || offset > info.Size() || offset > total {
		return info.Size(), ErrOffsetMismatch
	}
	if free, known := freeDiskBytes(s.dir); known && free < uint64(total-offset)+stagingReserve {
		return offset, ErrDiskFull
	}
	if err := file.Truncate(offset); err != nil {
		return 0, err
	}
	if _, err := file.Seek(offset, io.SeekStart); err != nil {
		return 0, err
	}
	written, copyErr := io.CopyBuffer(&progressWriter{file, progress}, io.LimitReader(body, total-offset+1), make([]byte, 256<<10))
	size := offset + written
	if size > total {
		if err := file.Truncate(offset); err != nil {
			return 0, err
		}
		return offset, ErrTooLarge
	}
	if err := file.Sync(); err != nil {
		return 0, err
	}
	return size, copyErr
}

func (s *Staging) Remove(id string) error {
	err := os.Remove(s.Path(id))
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	return err
}

// Sweep removes staged files untouched since before, keeping the IDs in keep.
func (s *Staging) Sweep(before time.Time, keep func(id string) bool) error {
	entries, err := os.ReadDir(s.dir)
	if err != nil {
		return err
	}
	for _, entry := range entries {
		id, ok := strings.CutSuffix(entry.Name(), ".part")
		if !ok || entry.IsDir() || keep(id) {
			continue
		}
		info, err := entry.Info()
		if err != nil || !info.ModTime().Before(before) {
			continue
		}
		if err := s.Remove(id); err != nil {
			return err
		}
	}
	return nil
}

type progressWriter struct {
	w        io.Writer
	progress func()
}

func (p *progressWriter) Write(b []byte) (int, error) {
	n, err := p.w.Write(b)
	if p.progress != nil {
		p.progress()
	}
	return n, err
}
