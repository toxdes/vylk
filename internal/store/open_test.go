package store

import (
	"os"
	"path/filepath"
	"runtime"
	"testing"
)

func TestOtherUsersCannotReadTheDatabase(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("Windows has no file modes")
	}
	for name, before := range map[string]os.FileMode{"new": 0, "from an earlier version": 0644, "shared with a group": 0660} {
		t.Run(name, func(t *testing.T) {
			path := filepath.Join(t.TempDir(), "vylk.db")
			want := os.FileMode(0600)
			if before != 0 {
				want = before &^ 0007
				for _, file := range []string{path, path + "-wal", path + "-shm"} {
					if err := os.WriteFile(file, nil, before); err != nil {
						t.Fatal(err)
					}
					if err := os.Chmod(file, before); err != nil {
						t.Fatal(err)
					}
				}
			}
			db, err := OpenDB(path)
			if err != nil {
				t.Fatal(err)
			}
			defer db.Close()
			if err := InitDB(db, path); err != nil {
				t.Fatal(err)
			}
			for _, file := range []string{path, path + "-wal", path + "-shm"} {
				info, err := os.Stat(file)
				if err != nil {
					t.Fatal(err)
				}
				if got := info.Mode().Perm(); got != want {
					t.Errorf("%s has mode %o, want %o", filepath.Base(file), got, want)
				}
			}
		})
	}
}
