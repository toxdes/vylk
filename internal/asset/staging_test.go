package asset

import (
	"errors"
	"io"
	"strings"
	"testing"
)

func TestStagingLeavesRoomForUploadsStillRunning(t *testing.T) {
	staging, err := NewStaging(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	// Uploads may use 10 of these.
	free := uint64(13)
	staging.free = func(string) (uint64, bool) { return free, true }
	write := func(id string, body io.Reader, total int64) error {
		_, err := staging.Write(id, 0, total, body, nil)
		return err
	}
	body, sender := io.Pipe()
	done := make(chan error)
	go func() { done <- write("first", body, 6) }()
	if _, err := sender.Write([]byte("abc")); err != nil {
		t.Fatal(err)
	}
	// The write above returns once its bytes are read; one more byte waits until they count.
	if _, err := sender.Write([]byte("d")); err != nil {
		t.Fatal(err)
	}
	free -= 3
	if err := write("second", strings.NewReader("12345678"), 8); !errors.Is(err, ErrDiskFull) {
		t.Fatalf("an upload that only fits alone = %v, want ErrDiskFull", err)
	}
	if err := write("second", strings.NewReader("1234"), 4); err != nil {
		t.Fatalf("an upload that fits beside the first: %v", err)
	}
	_ = sender.Close()
	if err := <-done; err != nil {
		t.Fatal(err)
	}
	// The first stopped early, so its room is free again.
	if err := write("third", strings.NewReader("1234567"), 7); err != nil {
		t.Fatalf("an upload after the first ended: %v", err)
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
