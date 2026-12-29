package store

import (
	"database/sql"
	"encoding/json"
	"errors"
)

// A file from before encryption keeps its plaintext bytes until its reader encrypts it. The
// encrypted copy uploads like any file, as a row of its own that names the file it replaces,
// and takes the file's place once it is complete.

// ErrAssetNotPlain reports a file whose bytes need no encrypted copy.
var ErrAssetNotPlain = errors.New("asset is already encrypted")

// StartAssetCopy returns the encrypted copy being made of a file, creating it from fresh when
// there is none.
func StartAssetCopy(db *sql.DB, id string, fresh Asset, now string) (Asset, error) {
	tx, err := db.Begin()
	if err != nil {
		return Asset{}, err
	}
	defer tx.Rollback()
	original, err := GetAsset(tx, id)
	if err != nil {
		return Asset{}, err
	}
	if original.State != AssetReady || original.DeleteAfter != "" {
		return Asset{}, sql.ErrNoRows
	}
	if !original.Plain {
		return Asset{}, ErrAssetNotPlain
	}
	held, err := assetCopy(tx, id)
	if !errors.Is(err, sql.ErrNoRows) {
		return held, err
	}
	fresh.Replaces, fresh.Meta, fresh.Epoch = id, json.RawMessage("{}"), original.Epoch
	if err := CreateAssetTx(tx, fresh, fresh.ID, now); err != nil {
		return Asset{}, err
	}
	created, err := GetAsset(tx, fresh.ID)
	if err != nil {
		return Asset{}, err
	}
	return created, tx.Commit()
}

// AssetCopy is the encrypted copy being made of a file, or sql.ErrNoRows.
func AssetCopy(db *sql.DB, id string) (Asset, error) { return assetCopy(db, id) }

func assetCopy(q rowQuerier, id string) (Asset, error) {
	return scanAsset(q.QueryRow("SELECT "+assetColumns+" FROM assets a WHERE a.replaces = ? AND a.state IN ('pending', 'ready')", id))
}

// CommitAssetCopy puts a complete copy in the place of the file. The copy's row keeps the
// plaintext bytes and is returned to be deleted. ErrAssetChanged means the file changed after
// sequence, so meta may be out of date.
func CommitAssetCopy(db *sql.DB, id, copyID string, meta json.RawMessage, sequence int64) (Asset, error) {
	tx, err := db.Begin()
	if err != nil {
		return Asset{}, err
	}
	defer tx.Rollback()
	original, err := GetAsset(tx, id)
	if err != nil {
		return Asset{}, err
	}
	if !original.Plain {
		return Asset{}, ErrAssetNotPlain
	}
	held, err := assetCopy(tx, id)
	if err != nil {
		return Asset{}, err
	}
	if held.ID != copyID || held.State != AssetReady {
		return Asset{}, ErrAssetNotReady
	}
	if original.State != AssetReady || original.Sequence != sequence {
		return Asset{}, ErrAssetChanged
	}
	if _, err := tx.Exec("UPDATE assets SET blob_key = ?, size = ?, meta = ?, plain = 0 WHERE id = ?",
		held.BlobKey, held.Size, string(meta), id); err != nil {
		return Asset{}, err
	}
	if _, err := tx.Exec("UPDATE assets SET blob_key = ?, size = ?, state = 'deleting' WHERE id = ?",
		original.BlobKey, original.Size, held.ID); err != nil {
		return Asset{}, err
	}
	for _, changed := range []string{id, held.ID} {
		if err := touchAssetTx(tx, changed); err != nil {
			return Asset{}, err
		}
	}
	held.BlobKey, held.Size, held.State = original.BlobKey, original.Size, AssetDeleting
	return held, tx.Commit()
}

// StaleAssetCopies lists copies with no progress since before, and those whose file is gone.
func StaleAssetCopies(db *sql.DB, before string) ([]Asset, error) {
	return queryAssets(db, `a.replaces != '' AND a.state != 'deleting' AND (a.state = 'abandoned' OR a.progress_at < ?
		OR NOT EXISTS (SELECT 1 FROM assets o WHERE o.id = a.replaces AND o.plain = 1 AND o.state = 'ready'))`, before)
}
