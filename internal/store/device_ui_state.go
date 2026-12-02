package store

import (
	"database/sql"
	"errors"
	"time"
)

func migrateDeviceUIState(tx *sql.Tx) error {
	_, err := tx.Exec(`CREATE TABLE device_ui_state (
		device_id  TEXT PRIMARY KEY,
		state      TEXT NOT NULL,
		updated_at TEXT NOT NULL
	)`)
	return err
}

// The noteView key became noteLayout.
func migrateRenameNoteView(tx *sql.Tx) error {
	_, err := tx.Exec(`UPDATE device_ui_state
		SET state = json_remove(json_set(state, '$.noteLayout', json_extract(state, '$.noteView')), '$.noteView')
		WHERE json_extract(state, '$.noteView') IS NOT NULL`)
	return err
}

// DeviceUIState returns one device's layout state as JSON, or "{}" when it has none.
func DeviceUIState(db *sql.DB, deviceID string) (string, error) {
	var state string
	err := db.QueryRow("SELECT state FROM device_ui_state WHERE device_id = ?", deviceID).Scan(&state)
	if errors.Is(err, sql.ErrNoRows) {
		return "{}", nil
	}
	return state, err
}

func SaveDeviceUIState(db *sql.DB, deviceID, state string) error {
	_, err := db.Exec(`INSERT INTO device_ui_state (device_id, state, updated_at) VALUES (?, ?, ?)
		ON CONFLICT(device_id) DO UPDATE SET state = excluded.state, updated_at = excluded.updated_at`,
		deviceID, state, time.Now().UTC().Format(time.RFC3339))
	return err
}

func DeleteDeviceUIState(db *sql.DB, deviceID string) error {
	_, err := db.Exec("DELETE FROM device_ui_state WHERE device_id = ?", deviceID)
	return err
}
