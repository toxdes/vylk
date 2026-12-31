package store

import (
	"database/sql"
	"encoding/json"
)

// Turning on encryption stages every file's details, encrypted, then swaps them in with the
// notes. The bytes stay as they are, and the rows are marked plain.

// UnfinishedAssetCount counts uploads that have not finished.
func UnfinishedAssetCount(q rowQuerier) (int64, error) {
	var count int64
	err := q.QueryRow("SELECT COUNT(*) FROM assets WHERE state IN ('pending', 'abandoned')").Scan(&count)
	return count, err
}

const plainMeta = "a.epoch = 0 AND NOT EXISTS (SELECT 1 FROM vault_staged_assets s WHERE s.id = a.id)"

// AssetsWithPlainMeta lists files whose details are not staged yet.
func AssetsWithPlainMeta(db *sql.DB, limit int) ([]Asset, error) {
	return queryAssets(db, plainMeta+" ORDER BY a.id LIMIT ?", limit)
}

// AssetMetaProgress reports how many files there are, and how many have their details staged.
func AssetMetaProgress(q rowQuerier) (total, staged int64, err error) {
	err = q.QueryRow("SELECT COUNT(*), COALESCE(SUM(NOT ("+plainMeta+")), 0) FROM assets a WHERE a.epoch = 0").Scan(&total, &staged)
	return total, staged, err
}

// StagedAssetMeta is a file's details, encrypted.
type StagedAssetMeta struct {
	ID   string          `json:"id"`
	Meta json.RawMessage `json:"meta"`
}

// StageAssetMeta keeps encrypted details until SwapAssetMetaTx; staging again replaces them.
func StageAssetMeta(db *sql.DB, files []StagedAssetMeta) error {
	tx, err := db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	for _, file := range files {
		if _, err := tx.Exec(`INSERT INTO vault_staged_assets (id, meta) VALUES (?, ?)
			ON CONFLICT(id) DO UPDATE SET meta = excluded.meta`, file.ID, string(file.Meta)); err != nil {
			return err
		}
	}
	return tx.Commit()
}

// SwapAssetMetaTx gives each file its encrypted details and marks its bytes as plain.
func SwapAssetMetaTx(tx *sql.Tx, epoch int64) error {
	_, err := tx.Exec(`UPDATE assets SET meta = s.meta, epoch = ?, plain = 1
			FROM vault_staged_assets s WHERE s.id = assets.id AND assets.epoch = 0;
		DELETE FROM asset_changes WHERE asset_id IN (SELECT id FROM vault_staged_assets);
		INSERT INTO asset_changes (asset_id) SELECT id FROM vault_staged_assets ORDER BY id;
		DELETE FROM vault_staged_assets`, epoch)
	return err
}

// ForgottenAssets are the blobs a new vault no longer lists, and the files they held.
type ForgottenAssets struct {
	Keys  []string `json:"keys"`
	Files int      `json:"files"`
	Bytes int64    `json:"bytes"`
}

// ForgetAssetsTx empties the asset tables for a new vault and returns every blob key they
// named, so the caller can delete the blobs once nothing may restore them.
func ForgetAssetsTx(tx *sql.Tx) (ForgottenAssets, error) {
	var forgotten ForgottenAssets
	if err := tx.QueryRow("SELECT COUNT(*), COALESCE(SUM(size), 0) FROM assets WHERE replaces = ''").Scan(&forgotten.Files, &forgotten.Bytes); err != nil {
		return forgotten, err
	}
	keys, err := blobKeys(tx, `SELECT blob_key FROM assets UNION SELECT thumb_key FROM assets WHERE thumb_key != ''`)
	if err != nil {
		return forgotten, err
	}
	forgotten.Keys = keys
	for _, table := range []string{"assets", "asset_refs", "asset_changes", "vault_staged_assets"} {
		if _, err := tx.Exec("DELETE FROM " + table); err != nil {
			return forgotten, err
		}
	}
	return forgotten, nil
}

func blobKeys(q interface {
	Query(string, ...any) (*sql.Rows, error)
}, query string) ([]string, error) {
	rows, err := q.Query(query)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	keys := []string{}
	for rows.Next() {
		var key string
		if err := rows.Scan(&key); err != nil {
			return nil, err
		}
		keys = append(keys, key)
	}
	return keys, rows.Err()
}
