package asset

import (
	"errors"
	"io"
	"math"
	"os"
	"runtime"
	"strings"
	"testing"
	"testing/iotest"
)

func TestStagingLeavesRoomForUploadsStillRunning(t *testing.T) {
	staging, err := NewStaging(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	// Uploads may use 10 of these.
	staging.free = func(string) (uint64, bool) { return 13, true }
	write := func(id string, body io.Reader, sent string, total int64) error {
		_, err := staging.Write(id, 0, total, body, int64(len(sent)), hashOf([]byte(sent)), nil)
		return err
	}
	body, sender := io.Pipe()
	done := make(chan error)
	go func() { done <- write("first", body, "abcd", 6) }()
	if _, err := sender.Write([]byte("abc")); err != nil {
		t.Fatal(err)
	}
	if _, err := sender.Write([]byte("d")); err != nil {
		t.Fatal(err)
	}
	if err := write("second", strings.NewReader("12345678"), "12345678", 8); !errors.Is(err, ErrDiskFull) {
		t.Fatalf("an upload that only fits alone = %v, want ErrDiskFull", err)
	}
	if err := write("second", strings.NewReader("1234"), "1234", 4); err != nil {
		t.Fatalf("an upload that fits beside the first: %v", err)
	}
	_ = sender.Close()
	if err := <-done; err != nil {
		t.Fatal(err)
	}
	// The first stopped early, so its room is free again.
	if err := write("third", strings.NewReader("1234567"), "1234567", 7); err != nil {
		t.Fatalf("an upload after the first ended: %v", err)
	}
}

func TestStagingTakesOnlyWholePiecesThatArrivedAsSent(t *testing.T) {
	staging, err := NewStaging(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	const total = PieceBytes + 10
	write := func(offset int64, body io.Reader, sent string) (int64, error) {
		return staging.Write("a", offset, total, body, int64(len(sent)), hashOf([]byte(sent)), nil)
	}
	if held, err := write(0, strings.NewReader("first"), "first"); held != 5 || err != nil {
		t.Fatalf("first piece = %d, %v", held, err)
	}
	for name, test := range map[string]struct {
		offset int64
		body   io.Reader
		sent   string
		want   error
	}{
		"damaged":           {5, strings.NewReader("sEcond"), "second", ErrDamaged},
		"cut short":         {5, strings.NewReader("sec"), "second", ErrDamaged},
		"interrupted":       {5, io.MultiReader(strings.NewReader("sec"), iotest.ErrReader(io.ErrUnexpectedEOF)), "sec", io.ErrUnexpectedEOF},
		"earlier, damaged":  {2, strings.NewReader("x"), "y", ErrDamaged},
		"over a piece":      {0, strings.NewReader(strings.Repeat("x", PieceBytes+1)), strings.Repeat("x", PieceBytes+1), ErrTooLarge},
		"over the file":     {5, strings.NewReader(strings.Repeat("x", total-4)), strings.Repeat("x", total-4), ErrTooLarge},
		"past what is held": {6, strings.NewReader("x"), "x", ErrOffsetMismatch},
	} {
		if held, err := write(test.offset, test.body, test.sent); held != 5 || !errors.Is(err, test.want) {
			t.Errorf("%s = %d, %v; want 5, %v", name, held, err, test.want)
		}
	}
	if held, err := write(3, strings.NewReader("e second"), "e second"); held != 11 || err != nil {
		t.Fatalf("piece from an earlier offset = %d, %v", held, err)
	}
	if got, _ := os.ReadFile(staging.Path("a")); string(got) != "fire second" {
		t.Fatalf("staged %q", got)
	}
	// What came after a shorter piece goes. Each read reports progress.
	reads := 0
	held, err := staging.Write("a", 4, total, strings.NewReader("!"), -1, hashOf([]byte("!")), func() { reads++ })
	if got, _ := os.ReadFile(staging.Path("a")); held != 5 || err != nil || string(got) != "fire!" || reads == 0 {
		t.Fatalf("shorter piece = %d, %v after %d reads; staged %q", held, err, reads, got)
	}
}

func TestStagingUsesAtMostFourFifthsOfTheFreeDisk(t *testing.T) {
	staging, err := NewStaging(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	staging.free = func(string) (uint64, bool) { return 100, true }
	if !staging.HasRoom(80) || staging.HasRoom(81) {
		t.Fatalf("of 100 free bytes, 80 fit: %v, 81 fit: %v", staging.HasRoom(80), staging.HasRoom(81))
	}
}

func TestAPieceIsHeldInMemoryOnce(t *testing.T) {
	staging, err := NewStaging(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	piece := strings.Repeat("x", PieceBytes)
	sum := hashOf([]byte(piece))
	var before, after runtime.MemStats
	runtime.ReadMemStats(&before)
	// The end of a request body comes after its last bytes, with a read of its own.
	if _, err := staging.Write("a", 0, PieceBytes, strings.NewReader(piece), PieceBytes, sum, nil); err != nil {
		t.Fatal(err)
	}
	runtime.ReadMemStats(&after)
	if used := after.TotalAlloc - before.TotalAlloc; used > PieceBytes+1<<20 {
		t.Fatalf("a piece of %d bytes took %d", PieceBytes, used)
	}
}

func TestRejectedPieceLeavesNoFile(t *testing.T) {
	staging, err := NewStaging(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	staging.expected.Store(math.MaxInt64)
	if staging.HasRoom(1) {
		t.Fatal("room calculation overflowed")
	}
	if _, err := staging.Write("a", 0, 1, strings.NewReader("x"), 1, hashOf([]byte("x")), nil); !errors.Is(err, ErrDiskFull) {
		t.Fatal(err)
	}
	staging.expected.Store(0)
	if _, err := staging.Write("a", 0, 1, strings.NewReader("y"), 1, hashOf([]byte("x")), nil); !errors.Is(err, ErrDamaged) {
		t.Fatal(err)
	}
	if _, err := os.Stat(staging.Path("a")); !errors.Is(err, os.ErrNotExist) {
		t.Fatal("invalid piece created a file", err)
	}
}
