package store

import (
	"database/sql"
	"encoding/json"
	"errors"
	"time"
)

// MaxTagSettings caps the rows one vault can hold.
const MaxTagSettings = 1000

// ErrTooManyTagSettings reports that a new row would exceed MaxTagSettings.
var ErrTooManyTagSettings = errors.New("too many tag settings")

// TagSetting is one tag's display settings. Plaintext vaults store the name and colour;
// encrypted vaults store only an envelope the server cannot read.
type TagSetting struct {
	ID        string          `json:"id"`
	Revision  int64           `json:"revision"`
	Name      string          `json:"name,omitempty"`
	Color     string          `json:"color,omitempty"`
	Epoch     int64           `json:"epoch,omitempty"`
	Envelope  json.RawMessage `json:"envelope,omitempty"`
	UpdatedAt string          `json:"updated_at"`
}

func migrateTagSettings(tx *sql.Tx) error {
	_, err := tx.Exec(`CREATE TABLE tag_settings (
		id         TEXT PRIMARY KEY,
		name       TEXT NOT NULL DEFAULT '',
		color      TEXT NOT NULL DEFAULT '',
		epoch      INTEGER NOT NULL DEFAULT 0,
		envelope   TEXT NOT NULL DEFAULT '',
		revision   INTEGER NOT NULL,
		updated_at TEXT NOT NULL
	)`)
	return err
}

// migrateRetirePurpleTagColor moves plaintext rows off the retired purple colour. Encrypted
// rows are sealed, so clients map purple to violet when they read them.
func migrateRetirePurpleTagColor(tx *sql.Tx) error {
	_, err := tx.Exec(`UPDATE tag_settings SET color = 'violet', revision = revision + 1, updated_at = ?
		WHERE color = 'purple'`, time.Now().UTC().Format(time.RFC3339Nano))
	return err
}

func TagSettings(db *sql.DB) ([]TagSetting, error) {
	rows, err := db.Query(`SELECT id, name, color, epoch, envelope, revision, updated_at
		FROM tag_settings ORDER BY id`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	settings := []TagSetting{}
	for rows.Next() {
		var setting TagSetting
		var envelope string
		if err := rows.Scan(&setting.ID, &setting.Name, &setting.Color, &setting.Epoch, &envelope,
			&setting.Revision, &setting.UpdatedAt); err != nil {
			return nil, err
		}
		if envelope != "" {
			setting.Envelope = json.RawMessage(envelope)
		}
		settings = append(settings, setting)
	}
	return settings, rows.Err()
}

// PutTagSetting creates or replaces a row. expectedRevision, when set, must match the
// stored revision (0 for a row that must not exist yet).
func PutTagSetting(db *sql.DB, setting TagSetting, expectedRevision *int64) (TagSetting, error) {
	tx, err := db.Begin()
	if err != nil {
		return TagSetting{}, err
	}
	defer tx.Rollback()
	var current int64
	err = tx.QueryRow("SELECT revision FROM tag_settings WHERE id = ?", setting.ID).Scan(&current)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return TagSetting{}, err
	}
	if expectedRevision != nil && *expectedRevision != current {
		return TagSetting{}, ErrRevisionConflict
	}
	if current == 0 {
		var count int
		if err := tx.QueryRow("SELECT COUNT(*) FROM tag_settings").Scan(&count); err != nil {
			return TagSetting{}, err
		}
		if count >= MaxTagSettings {
			return TagSetting{}, ErrTooManyTagSettings
		}
	}
	setting.Revision = current + 1
	setting.UpdatedAt = time.Now().UTC().Format(time.RFC3339Nano)
	if _, err := tx.Exec(`INSERT INTO tag_settings (id, name, color, epoch, envelope, revision, updated_at)
		VALUES (?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(id) DO UPDATE SET name = excluded.name, color = excluded.color, epoch = excluded.epoch,
			envelope = excluded.envelope, revision = excluded.revision, updated_at = excluded.updated_at`,
		setting.ID, setting.Name, setting.Color, setting.Epoch, string(setting.Envelope),
		setting.Revision, setting.UpdatedAt); err != nil {
		return TagSetting{}, err
	}
	return setting, tx.Commit()
}

// DeleteTagSetting removes a row; a missing row is already deleted.
func DeleteTagSetting(db *sql.DB, id string, expectedRevision *int64) error {
	tx, err := db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	var current int64
	err = tx.QueryRow("SELECT revision FROM tag_settings WHERE id = ?", id).Scan(&current)
	if errors.Is(err, sql.ErrNoRows) {
		return nil
	}
	if err != nil {
		return err
	}
	if expectedRevision != nil && *expectedRevision != current {
		return ErrRevisionConflict
	}
	if _, err := tx.Exec("DELETE FROM tag_settings WHERE id = ?", id); err != nil {
		return err
	}
	return tx.Commit()
}
