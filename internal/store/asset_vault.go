package store

import (
	"database/sql"
	"encoding/json"
)

// Turning on encryption stages a sealed copy of every ready plaintext asset, then swaps
// them in with the notes. These helpers keep that bookkeeping out of the handlers.

// UnfinishedAssetCount counts uploads that have not finished: their plaintext bytes sit in
// staging, where the migration cannot seal them.
func UnfinishedAssetCount(q rowQuerier) (int64, error) {
	var count int64
	err := q.QueryRow("SELECT COUNT(*) FROM assets WHERE state IN ('pending', 'abandoned')").Scan(&count)
	return count, err
}

// AssetsToSeal lists ready plaintext assets after the ID `after` that have no sealed copy.
func AssetsToSeal(db *sql.DB, after string, limit int) ([]Asset, error) {
	rows, err := db.Query(`SELECT `+assetColumns+` FROM assets a
		WHERE a.state = 'ready' AND a.epoch = 0 AND a.id > ?
		AND NOT EXISTS (SELECT 1 FROM vault_staged_assets s WHERE s.id = a.id)
		ORDER BY a.id LIMIT ?`, after, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	assets := []Asset{}
	for rows.Next() {
		row, err := scanAsset(rows)
		if err != nil {
			return nil, err
		}
		assets = append(assets, row)
	}
	return assets, rows.Err()
}

// AssetSealProgress reports how many ready plaintext assets exist and how many are sealed.
func AssetSealProgress(q rowQuerier) (total, sealed int64, err error) {
	err = q.QueryRow(`SELECT
		(SELECT COUNT(*) FROM assets WHERE state = 'ready' AND epoch = 0),
		(SELECT COUNT(*) FROM vault_staged_assets s JOIN assets a ON a.id = s.id
			WHERE a.state = 'ready' AND a.epoch = 0)`).Scan(&total, &sealed)
	return total, sealed, err
}

// StageSealedAsset records the sealed copy of an asset and returns the blob key of a copy it
// replaces, which the caller deletes.
func StageSealedAsset(db *sql.DB, id, blobKey string, size int64, meta json.RawMessage, epoch int64) (string, error) {
	tx, err := db.Begin()
	if err != nil {
		return "", err
	}
	defer tx.Rollback()
	var previous, oldBlobKey string
	err = tx.QueryRow("SELECT blob_key FROM vault_staged_assets WHERE id = ?", id).Scan(&previous)
	if err != nil && err != sql.ErrNoRows {
		return "", err
	}
	if err := tx.QueryRow("SELECT blob_key FROM assets WHERE id = ? AND state = 'ready' AND epoch = 0", id).Scan(&oldBlobKey); err != nil {
		return "", err
	}
	if _, err := tx.Exec(`INSERT INTO vault_staged_assets (id, blob_key, old_blob_key, size, meta, epoch)
		VALUES (?, ?, ?, ?, ?, ?)
		ON CONFLICT(id) DO UPDATE SET blob_key = excluded.blob_key, size = excluded.size,
			meta = excluded.meta, epoch = excluded.epoch`,
		id, blobKey, oldBlobKey, size, string(meta), epoch); err != nil {
		return "", err
	}
	return previous, tx.Commit()
}

// SwapSealedAssetsTx points each staged asset at its sealed copy.
func SwapSealedAssetsTx(tx *sql.Tx) error {
	if _, err := tx.Exec(`UPDATE assets SET
		blob_key = s.blob_key, size = s.size, meta = s.meta, epoch = s.epoch
		FROM vault_staged_assets s WHERE s.id = assets.id`); err != nil {
		return err
	}
	_, err := tx.Exec(`DELETE FROM asset_changes WHERE asset_id IN (SELECT id FROM vault_staged_assets);
		INSERT INTO asset_changes (asset_id) SELECT id FROM vault_staged_assets ORDER BY id`)
	return err
}

// ReplacedAssetBlobs lists the plaintext blobs the swap left behind.
func ReplacedAssetBlobs(db *sql.DB) ([]string, error) {
	return blobKeys(db, "SELECT old_blob_key FROM vault_staged_assets")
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
	if err := tx.QueryRow("SELECT COUNT(*), COALESCE(SUM(size), 0) FROM assets").Scan(&forgotten.Files, &forgotten.Bytes); err != nil {
		return forgotten, err
	}
	keys, err := blobKeys(tx, `SELECT blob_key FROM assets UNION SELECT thumb_key FROM assets WHERE thumb_key != ''
		UNION SELECT blob_key FROM vault_staged_assets`)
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
