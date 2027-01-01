// Package store owns Vylk's SQLite schema and persistence operations.
package store

import (
	"crypto/rand"
	"database/sql"
	"encoding/hex"
	"errors"
	"fmt"
	"log"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"

	_ "modernc.org/sqlite"
)

var ErrInvalidCursor = errors.New("invalid cursor")
var ErrRevisionConflict = errors.New("revision conflict")

const MaxMigrationBackups = 3
const maxSyncChanges = 100000

// protectDB keeps the database from other users of this computer: it holds sessions, wrapped keys
// and API keys. SQLite gives its side files the mode of the database.
func protectDB(path string) {
	if file, err := os.OpenFile(path, os.O_RDWR|os.O_CREATE, 0600); err == nil {
		file.Close()
	}
	for _, name := range []string{path, path + "-wal", path + "-shm"} {
		info, err := os.Stat(name)
		if err != nil || info.Mode().Perm()&0007 == 0 {
			continue
		}
		if err := os.Chmod(name, info.Mode().Perm()&^0007); err != nil {
			log.Printf("other users of this computer can read %s: %v", name, err)
		}
	}
}

func OpenDB(path string) (*sql.DB, error) {
	protectDB(path)
	db, err := sql.Open("sqlite", path+"?_journal_mode=WAL&_busy_timeout=5000&_synchronous=NORMAL")
	if err != nil {
		return nil, err
	}
	db.SetMaxOpenConns(1)
	db.SetMaxIdleConns(1)
	return db, nil
}

type Migration struct {
	Version int
	Up      func(*sql.Tx) error
}

var Migrations = []Migration{
	{Version: 1, Up: migrateInitialSchema},
	{Version: 2, Up: migrateTagIndex},
	{Version: 3, Up: migrateRateLimitSchema},
	{Version: 4, Up: migrateRemoveUnusedTagIndex},
	{Version: 5, Up: migrateMetadataSearch},
	{Version: 6, Up: migrateSyncSchema},
	{Version: 7, Up: migrateSessionSchema},
	{Version: 8, Up: migrateSyncOperationsSchema},
	{Version: 9, Up: migrateSyncOperationPayloadSchema},
	{Version: 10, Up: migrateFileOperationSchema},
	{Version: 11, Up: migrateClearLegacyIPBans},
	{Version: 12, Up: migrateFileOperationHashSchema},
	{Version: 13, Up: migrateFileOperationRecoverySchema},
	{Version: 14, Up: migrateSyncOperationCompactionSchema},
	{Version: 15, Up: migratePreferenceRevisionSchema},
	{Version: 16, Up: MigrateRepairSyncOperationStats},
	{Version: 17, Up: migrateNotePinningSchema},
	{Version: 18, Up: migrateInstanceMetadataSchema},
	{Version: 19, Up: migrateVaultSchema},
	{Version: 20, Up: migrateSessionDevices},
	{Version: 21, Up: migrateAI},
	{Version: 22, Up: migrateAIOutputProfile},
	{Version: 23, Up: migrateAIPlanningLimits},
	{Version: 24, Up: migrateTagSettings},
	{Version: 25, Up: migrateDeviceUIState},
	{Version: 26, Up: migrateDropMetadataSearch},
	{Version: 27, Up: migrateRetirePurpleTagColor},
	{Version: 28, Up: migrateTagBarPosition},
	{Version: 29, Up: migrateRenameNoteView},
	{Version: 30, Up: migrateNoteIndexes},
	{Version: 31, Up: migrateAssets},
	{Version: 32, Up: migrateDropSyncOperationPayloads},
	{Version: 33, Up: migrateDropUnusedRows},
	{Version: 34, Up: migrateAssetUploadID},
	{Version: 35, Up: migratePlainAssets},
	{Version: 36, Up: migrateDroppedBlobs},
	{Version: 37, Up: migrateChosenPassword},
	{Version: 38, Up: migrateDropTagIndex},
	{Version: 39, Up: migrateNoteFilesKnown},
	{Version: 40, Up: migrateSensitiveNotes},
	{Version: 41, Up: migrateAIAgents},
}

func migrateSensitiveNotes(tx *sql.Tx) error {
	_, err := tx.Exec("ALTER TABLE notes ADD COLUMN sensitive INTEGER NOT NULL DEFAULT 0")
	return err
}

// asset_changes keeps one row per asset ID, so a client can catch up from a sequence and
// learn about deletions without a tombstone table that grows. vault_staged_assets holds the
// sealed copies uploaded while encryption is being turned on.
func migrateAssets(tx *sql.Tx) error {
	_, err := tx.Exec(`CREATE TABLE assets (
			id                 TEXT PRIMARY KEY,
			op_id              TEXT NOT NULL,
			blob_key           TEXT NOT NULL,
			thumb_key          TEXT NOT NULL DEFAULT '',
			size               INTEGER NOT NULL,
			meta               TEXT NOT NULL,
			epoch              INTEGER NOT NULL,
			state              TEXT NOT NULL CHECK (state IN ('pending', 'ready', 'abandoned', 'deleting')),
			uploader_device    TEXT NOT NULL,
			uploader_name      TEXT NOT NULL,
			created_at         TEXT NOT NULL,
			progress_at        TEXT NOT NULL,
			unreferenced_since TEXT,
			delete_after       TEXT
		);
		CREATE TABLE asset_refs (
			note_id  TEXT NOT NULL,
			asset_id TEXT NOT NULL,
			PRIMARY KEY (note_id, asset_id)
		);
		CREATE INDEX idx_asset_refs_asset ON asset_refs(asset_id);
		CREATE TABLE asset_changes (
			sequence INTEGER PRIMARY KEY AUTOINCREMENT,
			asset_id TEXT NOT NULL UNIQUE
		);
		CREATE TABLE vault_staged_assets (
			id           TEXT PRIMARY KEY,
			blob_key     TEXT NOT NULL,
			old_blob_key TEXT NOT NULL,
			size         INTEGER NOT NULL,
			meta         TEXT NOT NULL,
			epoch        INTEGER NOT NULL
		);`)
	return err
}

func migrateNoteIndexes(tx *sql.Tx) error {
	_, err := tx.Exec(`CREATE INDEX idx_sync_note_revision ON sync_changes(note_id, revision);
		CREATE INDEX idx_notes_updated_id ON notes(updated_at DESC, id DESC);
		CREATE INDEX idx_vault_pinned_order ON vault_notes(pinned, pin_order);`)
	return err
}

func migrateSessionDevices(tx *sql.Tx) error {
	_, err := tx.Exec(`
		ALTER TABLE sessions ADD COLUMN device_id TEXT NOT NULL DEFAULT '';
		ALTER TABLE sessions ADD COLUMN device_name TEXT NOT NULL DEFAULT 'Unknown browser';
		ALTER TABLE sessions ADD COLUMN created_at TEXT NOT NULL DEFAULT '';
		ALTER TABLE sessions ADD COLUMN last_seen_at TEXT NOT NULL DEFAULT '';
		ALTER TABLE sessions ADD COLUMN revoked_at TEXT NOT NULL DEFAULT '';
		UPDATE sessions SET device_id = lower(hex(randomblob(16))),
			created_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now'),
			last_seen_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now');
		CREATE INDEX idx_sessions_device ON sessions(device_id);
		CREATE TABLE session_events (
			id INTEGER PRIMARY KEY,
			device_id TEXT NOT NULL,
			reason TEXT NOT NULL,
			occurred_at TEXT NOT NULL
		);
		CREATE INDEX idx_session_events_time ON session_events(occurred_at);`)
	return err
}

func migrateVaultSchema(tx *sql.Tx) error {
	objects := []struct {
		kind, name, ddl string
	}{
		{"table", "vault_config", `CREATE TABLE vault_config (
			id INTEGER PRIMARY KEY CHECK (id = 1),
			mode TEXT NOT NULL CHECK (mode IN ('preparing', 'cleaning', 'encrypted')),
			vault_id TEXT NOT NULL,
			kdf_salt TEXT NOT NULL,
			kdf_memory_kib INTEGER NOT NULL,
			kdf_iterations INTEGER NOT NULL,
			auth_hash BLOB NOT NULL,
			recovery_hash BLOB NOT NULL,
			wrapped_key TEXT NOT NULL,
			wrapped_recovery_key TEXT NOT NULL,
			epoch INTEGER NOT NULL,
			backup_path TEXT NOT NULL DEFAULT '',
			backup_ready INTEGER NOT NULL DEFAULT 0
		)`},
		{"table", "vault_notes", `CREATE TABLE vault_notes (
			id TEXT PRIMARY KEY,
			summary TEXT NOT NULL,
			filename TEXT NOT NULL,
			pinned INTEGER NOT NULL DEFAULT 0,
			pin_order INTEGER NOT NULL DEFAULT 0,
			created_at TEXT NOT NULL,
			updated_at TEXT NOT NULL,
			revision INTEGER NOT NULL,
			epoch INTEGER NOT NULL
		)`},
		{"index", "idx_vault_notes_updated", `CREATE INDEX idx_vault_notes_updated ON vault_notes(updated_at DESC, id DESC)`},
		{"table", "vault_staged_notes", `CREATE TABLE vault_staged_notes (
			id TEXT PRIMARY KEY,
			summary TEXT NOT NULL,
			filename TEXT NOT NULL,
			body_hash TEXT NOT NULL,
			source_revision INTEGER NOT NULL,
			epoch INTEGER NOT NULL,
			verified INTEGER NOT NULL DEFAULT 0
		)`},
		{"table", "vault_file_operations", `CREATE TABLE vault_file_operations (
			id TEXT PRIMARY KEY,
			action TEXT NOT NULL,
			note_id TEXT NOT NULL,
			stage_name TEXT NOT NULL,
			target_name TEXT NOT NULL,
			expected_hash TEXT NOT NULL,
			created_at TEXT NOT NULL
		)`},
	}

	// The pre-merge E2EE branch used v18 for these exact tables, while main
	// later used v18 for instance metadata. Preserve either history at v19.
	existing := 0
	for _, object := range objects {
		var actual string
		err := tx.QueryRow("SELECT sql FROM sqlite_master WHERE type = ? AND name = ?", object.kind, object.name).Scan(&actual)
		if errors.Is(err, sql.ErrNoRows) {
			continue
		}
		if err != nil {
			return err
		}
		if strings.Join(strings.Fields(actual), " ") != strings.Join(strings.Fields(object.ddl), " ") {
			return fmt.Errorf("incompatible vault schema object %s", object.name)
		}
		existing++
	}
	if existing != 0 && existing != len(objects) {
		return fmt.Errorf("incomplete vault schema: found %d of %d objects", existing, len(objects))
	}
	if existing == 0 {
		for _, object := range objects {
			if _, err := tx.Exec(object.ddl); err != nil {
				return fmt.Errorf("create %s: %w", object.name, err)
			}
		}
	}
	var metadata string
	err := tx.QueryRow("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'instance_metadata'").Scan(&metadata)
	if errors.Is(err, sql.ErrNoRows) {
		return migrateInstanceMetadataSchema(tx)
	}
	if err != nil {
		return err
	}
	var instanceID string
	if err := tx.QueryRow("SELECT instance_id FROM instance_metadata WHERE id = 1").Scan(&instanceID); err != nil {
		return fmt.Errorf("instance metadata is incomplete: %w", err)
	}
	if instanceID == "" {
		return errors.New("instance metadata is incomplete: empty instance ID")
	}
	return nil
}

func InitDB(db *sql.DB, databasePaths ...string) error {
	if _, err := db.Exec(`
		CREATE TABLE IF NOT EXISTS schema_migrations (
			version INTEGER PRIMARY KEY,
			applied_at TEXT NOT NULL
		)`); err != nil {
		return err
	}
	pending, err := PendingMigrations(db)
	if err != nil {
		return err
	}
	if len(pending) == 0 {
		return nil
	}
	if len(databasePaths) > 0 {
		backupPath, err := BackupBeforeMigration(db, databasePaths[0], pending[0].Version)
		if err != nil {
			return fmt.Errorf("backup before migration %d: %w", pending[0].Version, err)
		}
		if backupPath != "" {
			log.Printf("created pre-migration database backup: %s", backupPath)
		}
	}
	for _, migration := range pending {
		tx, err := db.Begin()
		if err != nil {
			return err
		}
		if err := migration.Up(tx); err != nil {
			tx.Rollback()
			return fmt.Errorf("migration %d: %w", migration.Version, err)
		}
		if _, err := tx.Exec("INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)", migration.Version, time.Now().UTC().Format(time.RFC3339)); err != nil {
			tx.Rollback()
			return fmt.Errorf("record migration %d: %w", migration.Version, err)
		}
		if err := tx.Commit(); err != nil {
			return fmt.Errorf("commit migration %d: %w", migration.Version, err)
		}
	}
	return nil
}

func migrateInstanceMetadataSchema(tx *sql.Tx) error {
	instanceID, err := newInstanceID()
	if err != nil {
		return err
	}
	if _, err := tx.Exec(`
		CREATE TABLE instance_metadata (
			id         INTEGER PRIMARY KEY CHECK (id = 1),
			instance_id TEXT NOT NULL
		);
		INSERT INTO instance_metadata (id, instance_id) VALUES (1, ?);`, instanceID); err != nil {
		return err
	}
	return nil
}

func newInstanceID() (string, error) {
	b := make([]byte, 16)
	if _, err := rand.Read(b); err != nil {
		return "", err
	}
	return hex.EncodeToString(b), nil
}

func InstanceID(db *sql.DB) (string, error) {
	var instanceID string
	if err := db.QueryRow("SELECT instance_id FROM instance_metadata WHERE id = 1").Scan(&instanceID); err != nil {
		return "", err
	}
	return instanceID, nil
}

func PendingMigrations(db *sql.DB) ([]Migration, error) {
	pending := make([]Migration, 0)
	for _, migration := range Migrations {
		var version int
		err := db.QueryRow("SELECT version FROM schema_migrations WHERE version = ?", migration.Version).Scan(&version)
		if err == nil {
			continue
		}
		if !errors.Is(err, sql.ErrNoRows) {
			return nil, err
		}
		pending = append(pending, migration)
	}
	return pending, nil
}

func BackupBeforeMigration(db *sql.DB, databasePath string, version int) (string, error) {
	if databasePath == "" || databasePath == ":memory:" {
		return "", nil
	}
	var userTableCount int
	if err := db.QueryRow(`SELECT count(*) FROM sqlite_master WHERE type = 'table' AND name NOT IN ('schema_migrations', 'sqlite_sequence')`).Scan(&userTableCount); err != nil {
		return "", err
	}
	if userTableCount == 0 {
		return "", nil
	}

	directory := filepath.Dir(databasePath)
	base := filepath.Base(databasePath)
	backupPath := filepath.Join(directory, fmt.Sprintf("%s.pre-migration-v%d-%s.db", base, version, time.Now().UTC().Format("20060102T150405.000000000Z")))
	info, err := os.Stat(databasePath)
	if err != nil {
		return "", err
	}
	if _, err := db.Exec("VACUUM INTO ?", backupPath); err != nil {
		return "", fmt.Errorf("create consistent backup (requires roughly %d additional bytes of disk space): %w", info.Size(), err)
	}
	if err := os.Chmod(backupPath, 0600); err != nil {
		return "", err
	}
	if err := PruneMigrationBackups(directory, base); err != nil {
		return "", err
	}
	return backupPath, nil
}

func PruneMigrationBackups(directory, base string) error {
	entries, err := os.ReadDir(directory)
	if err != nil {
		return err
	}
	prefix := base + ".pre-migration-v"
	type backupFile struct {
		name    string
		modTime time.Time
	}
	backups := make([]backupFile, 0)
	for _, entry := range entries {
		if entry.IsDir() || !strings.HasPrefix(entry.Name(), prefix) || !strings.HasSuffix(entry.Name(), ".db") {
			continue
		}
		info, err := entry.Info()
		if err != nil {
			return err
		}
		backups = append(backups, backupFile{name: entry.Name(), modTime: info.ModTime()})
	}
	sort.Slice(backups, func(i, j int) bool {
		if backups[i].modTime.Equal(backups[j].modTime) {
			return backups[i].name > backups[j].name
		}
		return backups[i].modTime.After(backups[j].modTime)
	})
	if len(backups) > MaxMigrationBackups {
		for _, backup := range backups[MaxMigrationBackups:] {
			if err := os.Remove(filepath.Join(directory, backup.name)); err != nil {
				return err
			}
		}
	}
	return nil
}

func migrateInitialSchema(tx *sql.Tx) error {
	_, err := tx.Exec(`
		CREATE TABLE IF NOT EXISTS notes (
			id        TEXT PRIMARY KEY,
			title     TEXT NOT NULL DEFAULT '',
			filename  TEXT NOT NULL UNIQUE,
			tags      TEXT NOT NULL DEFAULT '',
			created_at TEXT NOT NULL,
			updated_at TEXT NOT NULL
		);
		CREATE TABLE IF NOT EXISTS prefs (
			id    INTEGER PRIMARY KEY DEFAULT 1,
			data  TEXT NOT NULL DEFAULT '{}'
		);
		INSERT OR IGNORE INTO prefs (id, data) VALUES (1, '{"autoSave":true}');
	`)
	return err
}

func migrateNotePinningSchema(tx *sql.Tx) error {
	_, err := tx.Exec(`
		ALTER TABLE notes ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0;
		ALTER TABLE notes ADD COLUMN pin_order INTEGER NOT NULL DEFAULT 0;
		CREATE INDEX IF NOT EXISTS idx_notes_pin_order ON notes(pinned, pin_order);`)
	return err
}

func migrateTagIndex(tx *sql.Tx) error {
	if _, err := tx.Exec(`
		CREATE TABLE IF NOT EXISTS note_tags (
			note_id TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
			tag     TEXT NOT NULL,
			PRIMARY KEY (note_id, tag)
		);
		CREATE INDEX IF NOT EXISTS idx_note_tags_tag ON note_tags(tag, note_id);`); err != nil {
		return err
	}
	rows, err := tx.Query(`
		SELECT n.id, n.tags
		FROM notes n
		WHERE n.tags != ''
		  AND NOT EXISTS (SELECT 1 FROM note_tags nt WHERE nt.note_id = n.id)`)
	if err != nil {
		return err
	}
	var records []struct{ id, tags string }
	for rows.Next() {
		var record struct{ id, tags string }
		if err := rows.Scan(&record.id, &record.tags); err != nil {
			rows.Close()
			return err
		}
		records = append(records, record)
	}
	if err := rows.Close(); err != nil {
		return err
	}
	for _, record := range records {
		for _, tag := range strings.Split(record.tags, ",") {
			if tag == "" {
				continue
			}
			if _, err := tx.Exec("INSERT OR IGNORE INTO note_tags (note_id, tag) VALUES (?, ?)", record.id, tag); err != nil {
				return err
			}
		}
	}
	return nil
}

func migrateRateLimitSchema(tx *sql.Tx) error {
	_, err := tx.Exec(`
		CREATE TABLE IF NOT EXISTS ip_bans (
			ip        TEXT PRIMARY KEY,
			reason    TEXT NOT NULL,
			created_at TEXT NOT NULL
		);
		CREATE TABLE IF NOT EXISTS rate_limits (
			ip        TEXT NOT NULL,
			typ       TEXT NOT NULL,
			count     INTEGER NOT NULL DEFAULT 1,
			updated_at TEXT NOT NULL,
			PRIMARY KEY (ip, typ)
		);`)
	return err
}

// Earlier releases made both failed-login and missing-asset bans permanent.
// A stale service-worker request could therefore lock a legitimate user out.
// Rate limiting is now in-memory and temporary, so clear the legacy state.
func migrateClearLegacyIPBans(tx *sql.Tx) error {
	_, err := tx.Exec("DELETE FROM ip_bans; DELETE FROM rate_limits")
	return err
}

func migrateRemoveUnusedTagIndex(tx *sql.Tx) error {
	_, err := tx.Exec("DROP INDEX IF EXISTS idx_notes_tags")
	return err
}

// Clients search notes locally, so the server-side metadata index is no longer kept.
func migrateDropMetadataSearch(tx *sql.Tx) error {
	_, err := tx.Exec("DROP TABLE IF EXISTS note_metadata_fts")
	return err
}

func migrateMetadataSearch(tx *sql.Tx) error {
	if _, err := tx.Exec(`
		CREATE VIRTUAL TABLE IF NOT EXISTS note_metadata_fts USING fts5(
			note_id UNINDEXED,
			title,
			tags
		);`); err != nil {
		return err
	}
	rows, err := tx.Query("SELECT id, title, tags FROM notes")
	if err != nil {
		return err
	}
	type searchRecord struct{ id, title, tags string }
	var records []searchRecord
	for rows.Next() {
		var record searchRecord
		if err := rows.Scan(&record.id, &record.title, &record.tags); err != nil {
			rows.Close()
			return err
		}
		records = append(records, record)
	}
	if err := rows.Close(); err != nil {
		return err
	}
	for _, record := range records {
		if _, err := tx.Exec("INSERT INTO note_metadata_fts (note_id, title, tags) VALUES (?, ?, ?)", record.id, record.title, record.tags); err != nil {
			return err
		}
	}
	return nil
}

func migrateSyncSchema(tx *sql.Tx) error {
	if _, err := tx.Exec(`ALTER TABLE notes ADD COLUMN revision INTEGER NOT NULL DEFAULT 1`); err != nil {
		return err
	}
	if _, err := tx.Exec(`
		CREATE TABLE sync_changes (
			sequence   INTEGER PRIMARY KEY AUTOINCREMENT,
			note_id    TEXT NOT NULL,
			revision   INTEGER NOT NULL,
			deleted    INTEGER NOT NULL DEFAULT 0,
			changed_at TEXT NOT NULL
		);
		CREATE INDEX idx_sync_changes_sequence ON sync_changes(sequence);
		INSERT INTO sync_changes (note_id, revision, deleted, changed_at)
		SELECT id, revision, 0, updated_at FROM notes;`); err != nil {
		return err
	}
	return nil
}

func migrateSessionSchema(tx *sql.Tx) error {
	_, err := tx.Exec(`
		CREATE TABLE sessions (
			token_hash TEXT PRIMARY KEY,
			expires_at TEXT NOT NULL
		);
		CREATE INDEX idx_sessions_expires_at ON sessions(expires_at);`)
	return err
}

func migrateSyncOperationsSchema(tx *sql.Tx) error {
	_, err := tx.Exec(`
		CREATE TABLE sync_device_state (
			device_id     TEXT PRIMARY KEY,
			last_sequence INTEGER NOT NULL DEFAULT 0
		);
		CREATE TABLE sync_operations (
			device_id      TEXT NOT NULL,
			client_sequence INTEGER NOT NULL,
			op_id          TEXT NOT NULL,
			op_type        TEXT NOT NULL,
			result         TEXT NOT NULL,
			applied_at     TEXT NOT NULL,
			PRIMARY KEY (device_id, client_sequence),
			UNIQUE (device_id, op_id)
		);`)
	return err
}

func migrateSyncOperationPayloadSchema(tx *sql.Tx) error {
	_, err := tx.Exec("ALTER TABLE sync_operations ADD COLUMN operation TEXT NOT NULL DEFAULT '{}'")
	return err
}

func migrateFileOperationSchema(tx *sql.Tx) error {
	_, err := tx.Exec(`
		CREATE TABLE file_operations (
			id         TEXT PRIMARY KEY,
			action     TEXT NOT NULL,
			note_id    TEXT NOT NULL,
			stage_name TEXT NOT NULL DEFAULT '',
			created_at TEXT NOT NULL
		);
		CREATE INDEX idx_file_operations_created_at ON file_operations(created_at);`)
	return err
}

func migrateFileOperationHashSchema(tx *sql.Tx) error {
	_, err := tx.Exec("ALTER TABLE file_operations ADD COLUMN expected_hash TEXT NOT NULL DEFAULT ''")
	return err
}

func migrateFileOperationRecoverySchema(tx *sql.Tx) error {
	_, err := tx.Exec(`
		ALTER TABLE file_operations ADD COLUMN failure_count INTEGER NOT NULL DEFAULT 0;
		ALTER TABLE file_operations ADD COLUMN last_error TEXT NOT NULL DEFAULT '';
		ALTER TABLE file_operations ADD COLUMN quarantined INTEGER NOT NULL DEFAULT 0;`)
	return err
}

func migrateSyncOperationCompactionSchema(tx *sql.Tx) error {
	_, err := tx.Exec(`
		CREATE TABLE sync_operation_stats (
			id              INTEGER PRIMARY KEY CHECK (id = 1),
			operation_count INTEGER NOT NULL DEFAULT 0,
			payload_bytes   INTEGER NOT NULL DEFAULT 0
		);
		INSERT INTO sync_operation_stats (id, operation_count, payload_bytes)
		SELECT 1, COUNT(*), COALESCE(SUM(length(operation)), 0) FROM sync_operations;
		CREATE INDEX idx_sync_operations_applied_at ON sync_operations(applied_at, device_id, client_sequence);`)
	return err
}

func migratePreferenceRevisionSchema(tx *sql.Tx) error {
	_, err := tx.Exec(`ALTER TABLE prefs ADD COLUMN revision INTEGER NOT NULL DEFAULT 1`)
	return err
}

func MigrateRepairSyncOperationStats(tx *sql.Tx) error {
	_, err := tx.Exec(`UPDATE sync_operation_stats
		SET operation_count = (SELECT COUNT(*) FROM sync_operations),
		    payload_bytes = (SELECT COALESCE(SUM(length(operation)), 0) FROM sync_operations)
		WHERE id = 1`)
	return err
}

// Every save kept a copy of the note's text here that nothing read.
func migrateDropSyncOperationPayloads(tx *sql.Tx) error {
	_, err := tx.Exec(`
		ALTER TABLE sync_operations DROP COLUMN operation;
		ALTER TABLE sync_operation_stats DROP COLUMN payload_bytes;`)
	return err
}

// The index repeated the primary key, the bans have been unused since version 11, and
// deleting a note used to leave its tags behind.
func migrateDropUnusedRows(tx *sql.Tx) error {
	_, err := tx.Exec(`
		DROP INDEX IF EXISTS idx_sync_changes_sequence;
		DROP TABLE IF EXISTS ip_bans;
		DELETE FROM note_tags WHERE note_id NOT IN (SELECT id FROM notes);`)
	return err
}

// upload_id names the bucket's unfinished upload while a browser sends a file straight there.
func migrateAssetUploadID(tx *sql.Tx) error {
	_, err := tx.Exec(`ALTER TABLE assets ADD COLUMN upload_id TEXT NOT NULL DEFAULT ''`)
	return err
}

// migrateDroppedBlobs lists blobs to delete, so that one the store could not delete is tried again.
func migrateDroppedBlobs(tx *sql.Tx) error {
	_, err := tx.Exec("CREATE TABLE dropped_blobs (blob_key TEXT PRIMARY KEY)")
	return err
}

// migratePlainAssets marks files whose bytes are from before encryption, and ties the encrypted
// copy of one to it. Turning on encryption now stages only the files' details.
func migratePlainAssets(tx *sql.Tx) error {
	_, err := tx.Exec(`ALTER TABLE assets ADD COLUMN plain INTEGER NOT NULL DEFAULT 0;
		ALTER TABLE assets ADD COLUMN replaces TEXT NOT NULL DEFAULT '';
		DROP TABLE vault_staged_assets;
		CREATE TABLE vault_staged_assets (id TEXT PRIMARY KEY, meta TEXT NOT NULL);`)
	return err
}

// proof_hash is the hash of what the browser makes of the password, never of the password itself.
func migrateChosenPassword(tx *sql.Tx) error {
	_, err := tx.Exec(`CREATE TABLE chosen_password (
		id          INTEGER PRIMARY KEY CHECK (id = 1),
		password_id TEXT NOT NULL,
		salt        TEXT NOT NULL,
		memory_kib  INTEGER NOT NULL,
		iterations  INTEGER NOT NULL,
		proof_hash  BLOB NOT NULL)`)
	return err
}

// Nothing reads it: the browser finds notes by tag.
func migrateDropTagIndex(tx *sql.Tx) error {
	_, err := tx.Exec("DROP TABLE IF EXISTS note_tags")
	return err
}

// files_known says that an encrypted note's references are complete, which the server cannot
// check. Before the first file, no note can link one.
func migrateNoteFilesKnown(tx *sql.Tx) error {
	_, err := tx.Exec(`ALTER TABLE vault_notes ADD COLUMN files_known INTEGER NOT NULL DEFAULT 0;
		UPDATE vault_notes SET files_known = 1 WHERE NOT EXISTS (SELECT 1 FROM assets);`)
	return err
}
