package store

import (
	"path/filepath"
	"strings"
	"testing"
)

func TestInitDBAdoptsPreMergeVaultSchema(t *testing.T) {
	db, err := OpenDB(filepath.Join(t.TempDir(), "vylk.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if err := InitDB(db); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(`INSERT INTO vault_config
		(id, mode, vault_id, kdf_salt, kdf_memory_kib, kdf_iterations,
		auth_hash, recovery_hash, wrapped_key, wrapped_recovery_key, epoch)
		VALUES (1, 'encrypted', 'old-vault', 'salt', 19456, 2,
		x'0102', x'0304', 'wrapped', 'recovery', 1)`); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(`INSERT INTO vault_notes
		(id, summary, filename, created_at, updated_at, revision, epoch)
		VALUES ('old-note', 'encrypted summary', '.vylk-vault/epoch-1/old-note.md.enc',
		'2026-01-01', '2026-01-01', 3, 1)`); err != nil {
		t.Fatal(err)
	}
	// Before the branch was rebased, v18 owned the vault schema, not instance metadata.
	if _, err := db.Exec(`DROP TABLE instance_metadata; ALTER TABLE vault_notes DROP COLUMN files_known;
		DELETE FROM schema_migrations WHERE version IN (19, 39)`); err != nil {
		t.Fatal(err)
	}
	if err := InitDB(db); err != nil {
		t.Fatalf("upgrade pre-merge v18 database: %v", err)
	}
	if id, err := InstanceID(db); err != nil || id == "" {
		t.Fatalf("instance ID = %q, %v", id, err)
	}
	config, err := GetVaultConfig(db)
	if err != nil || config == nil || config.VaultID != "old-vault" || config.Mode != VaultReady {
		t.Fatalf("vault configuration changed: %#v, %v", config, err)
	}
	var summary string
	var revision int
	if err := db.QueryRow("SELECT summary, revision FROM vault_notes WHERE id = 'old-note'").Scan(&summary, &revision); err != nil {
		t.Fatal(err)
	}
	if summary != "encrypted summary" || revision != 3 {
		t.Fatalf("vault note changed: summary %q, revision %d", summary, revision)
	}
	if err := InitDB(db); err != nil {
		t.Fatalf("repeat initialization: %v", err)
	}
}

func TestInitDBRejectsIncompletePreMergeVaultSchema(t *testing.T) {
	db, err := OpenDB(filepath.Join(t.TempDir(), "vylk.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if err := InitDB(db); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(`DROP TABLE vault_staged_notes; ALTER TABLE vault_notes DROP COLUMN files_known;
		DELETE FROM schema_migrations WHERE version IN (19, 39)`); err != nil {
		t.Fatal(err)
	}
	if err := InitDB(db); err == nil || !strings.Contains(err.Error(), "incomplete vault schema") {
		t.Fatalf("incomplete schema migration error = %v", err)
	}
	var migrated int
	if err := db.QueryRow("SELECT count(*) FROM schema_migrations WHERE version = 19").Scan(&migrated); err != nil || migrated != 0 {
		t.Fatalf("v19 recorded despite incomplete schema: %d, %v", migrated, err)
	}
}

func TestInitDBRejectsIncompatiblePreMergeVaultSchema(t *testing.T) {
	db, err := OpenDB(filepath.Join(t.TempDir(), "vylk.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if err := InitDB(db); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(`DROP TABLE vault_file_operations;
		CREATE TABLE vault_file_operations (id TEXT PRIMARY KEY);
		DELETE FROM schema_migrations WHERE version = 19`); err != nil {
		t.Fatal(err)
	}
	if err := InitDB(db); err == nil || !strings.Contains(err.Error(), "incompatible vault schema") {
		t.Fatalf("incompatible schema migration error = %v", err)
	}
}

func TestMigrationRetiresPurpleTagColor(t *testing.T) {
	db, err := OpenDB(filepath.Join(t.TempDir(), "vylk.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if err := InitDB(db); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(`INSERT INTO tag_settings (id, name, color, revision, updated_at) VALUES
		('a', 'old', 'purple', 4, '2026-01-01'), ('b', 'kept', 'teal', 2, '2026-01-01');
		DELETE FROM schema_migrations WHERE version = 27`); err != nil {
		t.Fatal(err)
	}
	if err := InitDB(db); err != nil {
		t.Fatal(err)
	}
	settings, err := TagSettings(db)
	if err != nil {
		t.Fatal(err)
	}
	got := map[string]string{}
	revisions := map[string]int64{}
	for _, setting := range settings {
		got[setting.ID] = setting.Color
		revisions[setting.ID] = setting.Revision
	}
	// The revision moves so clients holding the old row see it changed.
	if got["a"] != "violet" || revisions["a"] != 5 || got["b"] != "teal" || revisions["b"] != 2 {
		t.Fatalf("colours = %v, revisions = %v", got, revisions)
	}
}

func TestMigrationDropsSyncOperationPayloads(t *testing.T) {
	db, err := OpenDB(filepath.Join(t.TempDir(), "vylk.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if err := InitDB(db); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(`ALTER TABLE sync_operations ADD COLUMN operation TEXT NOT NULL DEFAULT '{}';
		ALTER TABLE sync_operation_stats ADD COLUMN payload_bytes INTEGER NOT NULL DEFAULT 0;
		INSERT INTO sync_operations (device_id, client_sequence, op_id, op_type, result, operation, applied_at)
		VALUES ('device', 1, 'op', 'note.save', '{"status":"applied"}', 'the note text', '2026-01-01');
		DELETE FROM schema_migrations WHERE version = 32`); err != nil {
		t.Fatal(err)
	}
	if err := InitDB(db); err != nil {
		t.Fatal(err)
	}
	var result string
	if err := db.QueryRow("SELECT result FROM sync_operations WHERE op_id = 'op'").Scan(&result); err != nil || result != `{"status":"applied"}` {
		t.Fatalf("acknowledgement = %q, %v", result, err)
	}
	if _, err := db.Exec("SELECT operation FROM sync_operations"); err == nil {
		t.Fatal("payload column kept")
	}
}

func TestMigrationDropsTagIndex(t *testing.T) {
	db, err := OpenDB(filepath.Join(t.TempDir(), "vylk.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if err := InitDB(db); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(`INSERT INTO notes (id, title, filename, tags, created_at, updated_at)
		VALUES ('kept', 'Kept', 'kept.md', 'work', '2026-01-01', '2026-01-01');
		CREATE TABLE note_tags (note_id TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
			tag TEXT NOT NULL, PRIMARY KEY (note_id, tag));
		INSERT INTO note_tags (note_id, tag) VALUES ('kept', 'work');
		DELETE FROM schema_migrations WHERE version = 38`); err != nil {
		t.Fatal(err)
	}
	if err := InitDB(db); err != nil {
		t.Fatal(err)
	}
	var tags string
	if err := db.QueryRow("SELECT tags FROM notes WHERE id = 'kept'").Scan(&tags); err != nil || tags != "work" {
		t.Fatalf("tags = %q, %v; want work", tags, err)
	}
	if _, err := db.Exec("SELECT 1 FROM note_tags"); err == nil {
		t.Fatal("tag index kept")
	}
}

func TestMigrationRenamesNoteView(t *testing.T) {
	db, err := OpenDB(filepath.Join(t.TempDir(), "vylk.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if err := InitDB(db); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(`INSERT INTO device_ui_state (device_id, state, updated_at) VALUES
		('a', '{"noteView":"grid","noteSort":"title"}', '2026-01-01'), ('b', '{"noteSort":"title"}', '2026-01-01');
		DELETE FROM schema_migrations WHERE version = 29`); err != nil {
		t.Fatal(err)
	}
	if err := InitDB(db); err != nil {
		t.Fatal(err)
	}
	for id, want := range map[string]string{"a": `{"noteSort":"title","noteLayout":"grid"}`, "b": `{"noteSort":"title"}`} {
		if got, err := DeviceUIState(db, id); err != nil || got != want {
			t.Fatalf("%s = %s, %v; want %s", id, got, err, want)
		}
	}
}

func TestMigrationDoesNotKnowTheFilesOfEncryptedNotes(t *testing.T) {
	for _, files := range []bool{false, true} {
		db, err := OpenDB(filepath.Join(t.TempDir(), "vylk.db"))
		if err != nil {
			t.Fatal(err)
		}
		defer db.Close()
		if err := InitDB(db); err != nil {
			t.Fatal(err)
		}
		if _, err := db.Exec(`ALTER TABLE vault_notes DROP COLUMN files_known;
			INSERT INTO vault_notes (id, summary, filename, created_at, updated_at, revision, epoch)
				VALUES ('a', '{}', 'a.json', '2026-01-01', '2026-01-01', 1, 1);
			DELETE FROM schema_migrations WHERE version = 39`); err != nil {
			t.Fatal(err)
		}
		want := 0
		if files {
			want = 1
			tx, err := db.Begin()
			if err != nil {
				t.Fatal(err)
			}
			if err := CreateAssetTx(tx, Asset{ID: "ab3dkq7mzx2vlp5r6yfh4wncte", BlobKey: "key", Size: 1, Meta: []byte("{}")}, "op", "2026-01-01"); err != nil {
				t.Fatal(err)
			}
			if err := tx.Commit(); err != nil {
				t.Fatal(err)
			}
		}
		if err := InitDB(db); err != nil {
			t.Fatal(err)
		}
		if got, err := CountNotesWithUnknownFiles(db); err != nil || got != want {
			t.Fatalf("with files %v: %d notes with unknown files, %v; want %d", files, got, err, want)
		}
	}
}
