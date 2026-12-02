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

// TagSetting is one tag's display settings. Plaintext vaults store the name, colour and
// bar position; encrypted vaults store only an envelope the server cannot read.
//
// Bar is the tag's place in the dashboard tag bar: nil until the bar is arranged, 0 when
// hidden, and ascending from 1 when shown.
type TagSetting struct {
	ID        string          `json:"id"`
	Revision  int64           `json:"revision"`
	Name      string          `json:"name,omitempty"`
	Color     string          `json:"color,omitempty"`
	Bar       *float64        `json:"bar,omitempty"`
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

func migrateTagBarPosition(tx *sql.Tx) error {
	_, err := tx.Exec(`ALTER TABLE tag_settings ADD COLUMN bar REAL`)
	return err
}

func TagSettings(db *sql.DB) ([]TagSetting, error) {
	rows, err := db.Query(`SELECT id, name, color, bar, epoch, envelope, revision, updated_at
		FROM tag_settings ORDER BY id`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	settings := []TagSetting{}
	for rows.Next() {
		var setting TagSetting
		var envelope string
		var bar sql.NullFloat64
		if err := rows.Scan(&setting.ID, &setting.Name, &setting.Color, &bar, &setting.Epoch, &envelope,
			&setting.Revision, &setting.UpdatedAt); err != nil {
			return nil, err
		}
		if bar.Valid {
			setting.Bar = &bar.Float64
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
	if _, err := tx.Exec(`INSERT INTO tag_settings (id, name, color, bar, epoch, envelope, revision, updated_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(id) DO UPDATE SET name = excluded.name, color = excluded.color, bar = excluded.bar,
			epoch = excluded.epoch,
			envelope = excluded.envelope, revision = excluded.revision, updated_at = excluded.updated_at`,
		setting.ID, setting.Name, setting.Color, setting.Bar, setting.Epoch, string(setting.Envelope),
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
