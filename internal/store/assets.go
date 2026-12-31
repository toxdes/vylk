package store

import (
	"cmp"
	"database/sql"
	"encoding/json"
	"errors"
	"slices"
	"strings"
)

const (
	AssetPending   = "pending"
	AssetReady     = "ready"
	AssetAbandoned = "abandoned"
	AssetDeleting  = "deleting"
)

var (
	// ErrAssetExists reports an asset.create for an ID another operation already created.
	ErrAssetExists = errors.New("asset already exists")
	// ErrAssetNotReady reports a thumbnail for an asset whose bytes are not all stored.
	ErrAssetNotReady = errors.New("asset is not ready")
	// ErrAssetReferenced reports a delete of an asset that notes still use.
	ErrAssetReferenced = errors.New("asset is referenced by notes")
	// ErrAssetChanged reports a delete decided on a row that has changed since.
	ErrAssetChanged = errors.New("asset changed")
)

// Asset is one row of the asset index. Meta is opaque here: JSON in plaintext mode, an
// AES-GCM envelope in a vault.
type Asset struct {
	ID       string `json:"id"`
	BlobKey  string `json:"-"`
	ThumbKey string `json:"-"`
	UploadID string `json:"-"`
	// Replaces names the file this row is the encrypted copy of, while one is being made.
	Replaces string          `json:"-"`
	Thumb    bool            `json:"thumb,omitempty"`
	Size     int64           `json:"size"`
	Meta     json.RawMessage `json:"meta"`
	Epoch    int64           `json:"epoch,omitempty"`
	// Plain marks a file in a vault whose bytes are from before encryption was turned on.
	Plain             bool     `json:"plain,omitempty"`
	State             string   `json:"state"`
	UploaderDevice    string   `json:"uploader_device"`
	UploaderName      string   `json:"uploader_name"`
	CreatedAt         string   `json:"created_at"`
	UnreferencedSince string   `json:"unreferenced_since,omitempty"`
	DeleteAfter       string   `json:"delete_after,omitempty"`
	Notes             []string `json:"notes"`
	Sequence          int64    `json:"sequence"`
}

// AssetPage lists assets changed after a sequence. Deleted holds IDs that no longer exist.
// With More set, Sequence is the last change listed and the next page starts after it.
type AssetPage struct {
	Sequence int64    `json:"sequence"`
	Assets   []Asset  `json:"assets"`
	Deleted  []string `json:"deleted"`
	More     bool     `json:"more"`
}

const assetColumns = `a.id, a.blob_key, a.thumb_key, a.upload_id, a.replaces, a.size, a.meta, a.epoch, a.plain, a.state, a.uploader_device,
	a.uploader_name, a.created_at, COALESCE(a.unreferenced_since, ''), COALESCE(a.delete_after, ''),
	COALESCE((SELECT group_concat(note_id) FROM (SELECT note_id FROM asset_refs WHERE asset_id = a.id ORDER BY note_id)), ''),
	COALESCE((SELECT sequence FROM asset_changes WHERE asset_id = a.id), 0)`

func scanAsset(row interface{ Scan(...any) error }) (Asset, error) {
	var a Asset
	var meta, notes string
	err := row.Scan(&a.ID, &a.BlobKey, &a.ThumbKey, &a.UploadID, &a.Replaces, &a.Size, &meta, &a.Epoch, &a.Plain, &a.State, &a.UploaderDevice,
		&a.UploaderName, &a.CreatedAt, &a.UnreferencedSince, &a.DeleteAfter, &notes, &a.Sequence)
	a.Meta = json.RawMessage(meta)
	a.Thumb = a.ThumbKey != ""
	a.Notes = []string{}
	if notes != "" {
		a.Notes = strings.Split(notes, ",")
	}
	return a, err
}

func touchAssetTx(tx *sql.Tx, id string) error {
	if _, err := tx.Exec("DELETE FROM asset_changes WHERE asset_id = ?", id); err != nil {
		return err
	}
	_, err := tx.Exec("INSERT INTO asset_changes (asset_id) VALUES (?)", id)
	return err
}

func AssetSequence(q rowQuerier) (int64, error) {
	var sequence int64
	err := q.QueryRow("SELECT COALESCE(MAX(sequence), 0) FROM asset_changes").Scan(&sequence)
	return sequence, err
}

// CreateAssetTx inserts a pending asset. Replaying the same operation is a no-op. A new one for
// an abandoned upload starts it again: the device still has the same file.
func CreateAssetTx(tx *sql.Tx, a Asset, opID, now string) error {
	var existing string
	err := tx.QueryRow("SELECT op_id FROM assets WHERE id = ?", a.ID).Scan(&existing)
	if err == nil {
		if existing == opID {
			return nil
		}
		result, err := tx.Exec(`UPDATE assets SET state = 'pending', op_id = ?, uploader_device = ?, uploader_name = ?, progress_at = ?
			WHERE id = ? AND state = 'abandoned' AND replaces = '' AND size = ? AND epoch = ?`,
			opID, a.UploaderDevice, a.UploaderName, now, a.ID, a.Size, a.Epoch)
		if err != nil {
			return err
		}
		if restarted, err := result.RowsAffected(); err != nil || restarted == 0 {
			return errors.Join(err, ErrAssetExists)
		}
		return touchAssetTx(tx, a.ID)
	}
	if !errors.Is(err, sql.ErrNoRows) {
		return err
	}
	if _, err := tx.Exec(`INSERT INTO assets (id, op_id, blob_key, replaces, size, meta, epoch, state, uploader_device,
		uploader_name, created_at, progress_at, unreferenced_since)
		VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?,
			CASE WHEN EXISTS (SELECT 1 FROM asset_refs WHERE asset_id = ?) THEN NULL ELSE ? END)`,
		a.ID, opID, a.BlobKey, a.Replaces, a.Size, string(a.Meta), a.Epoch, a.UploaderDevice, a.UploaderName, now, now, a.ID, now); err != nil {
		return err
	}
	return touchAssetTx(tx, a.ID)
}

// SetAssetMetaTx replaces an asset's metadata; every device hears of the change.
func SetAssetMetaTx(tx *sql.Tx, id string, meta json.RawMessage) error {
	if _, err := tx.Exec("UPDATE assets SET meta = ? WHERE id = ?", string(meta), id); err != nil {
		return err
	}
	return touchAssetTx(tx, id)
}

func GetAsset(q rowQuerier, id string) (Asset, error) {
	return scanAsset(q.QueryRow("SELECT "+assetColumns+" FROM assets a WHERE a.id = ?", id))
}

// ListAssets lists up to limit changes after since, oldest first. Every change counts toward
// the limit, so a page stays bounded however many files were deleted. Encrypted copies in the
// making are left out.
func ListAssets(db *sql.DB, since int64, limit int) (AssetPage, error) {
	page := AssetPage{Assets: []Asset{}, Deleted: []string{}}
	tx, err := db.Begin()
	if err != nil {
		return page, err
	}
	defer tx.Rollback()
	rows, err := tx.Query(`SELECT c.asset_id, c.sequence, a.id IS NOT NULL FROM asset_changes c
		LEFT JOIN assets a ON a.id = c.asset_id WHERE c.sequence > ? ORDER BY c.sequence LIMIT ?`,
		since, limit+1)
	if err != nil {
		return page, err
	}
	for count := 0; rows.Next(); count++ {
		var id string
		var sequence int64
		var exists bool
		if err := rows.Scan(&id, &sequence, &exists); err != nil {
			rows.Close()
			return page, err
		}
		if count == limit {
			page.More = true
			break
		}
		page.Sequence = sequence
		if !exists && since > 0 {
			page.Deleted = append(page.Deleted, id)
		}
	}
	if err := rows.Close(); err != nil {
		return page, err
	}
	listed, err := queryAssets(tx, `a.replaces = '' AND a.id IN (SELECT asset_id FROM asset_changes
		WHERE sequence > ? AND sequence <= ?)`, since, page.Sequence)
	if err != nil {
		return page, err
	}
	slices.SortFunc(listed, func(a, b Asset) int { return cmp.Compare(a.Sequence, b.Sequence) })
	page.Assets = append(page.Assets, listed...)
	// The last page answers with the latest sequence, which the assets event also carries.
	if !page.More {
		if page.Sequence, err = AssetSequence(tx); err != nil {
			return page, err
		}
	}
	return page, nil
}

func NoteAssetIDsTx(tx *sql.Tx, noteID string) ([]string, error) {
	rows, err := tx.Query("SELECT asset_id FROM asset_refs WHERE note_id = ? ORDER BY asset_id", noteID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	ids := []string{}
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			return nil, err
		}
		ids = append(ids, id)
	}
	return ids, rows.Err()
}

// NoteFilesUnknownTx records a save that did not say which files the encrypted note links.
// Without any file yet, it links none.
func NoteFilesUnknownTx(tx *sql.Tx, noteID string) error {
	_, err := tx.Exec("UPDATE vault_notes SET files_known = NOT EXISTS (SELECT 1 FROM assets) WHERE id = ?", noteID)
	return err
}

func HasAssets(db *sql.DB) (bool, error) {
	var any bool
	err := db.QueryRow("SELECT EXISTS (SELECT 1 FROM assets)").Scan(&any)
	return any, err
}

// CountNotesWithUnknownFiles counts the encrypted notes whose references may be incomplete.
func CountNotesWithUnknownFiles(db *sql.DB) (int, error) {
	var count int
	err := db.QueryRow("SELECT COUNT(*) FROM vault_notes WHERE files_known = 0").Scan(&count)
	return count, err
}

// SetNoteAssetRefsTx replaces the note's references, which are complete then. A newly referenced
// asset loses any pending unused-file deletion; an asset left with no references starts counting
// as unused.
func SetNoteAssetRefsTx(tx *sql.Tx, noteID string, ids []string, now string) error {
	if _, err := tx.Exec("UPDATE vault_notes SET files_known = 1 WHERE id = ? AND files_known = 0", noteID); err != nil {
		return err
	}
	current, err := NoteAssetIDsTx(tx, noteID)
	if err != nil {
		return err
	}
	added := without(ids, current)
	removed := without(current, ids)
	if len(added)+len(removed) == 0 {
		return nil
	}
	if _, err := tx.Exec("DELETE FROM asset_refs WHERE note_id = ? AND asset_id IN (SELECT value FROM json_each(?))",
		noteID, jsonList(removed)); err != nil {
		return err
	}
	if _, err := tx.Exec("INSERT INTO asset_refs (note_id, asset_id) SELECT ?, value FROM json_each(?)",
		noteID, jsonList(added)); err != nil {
		return err
	}
	changed := jsonList(append(added, removed...))
	if _, err := tx.Exec(`UPDATE assets SET
		unreferenced_since = CASE WHEN EXISTS (SELECT 1 FROM asset_refs WHERE asset_id = assets.id)
			THEN NULL ELSE ? END,
		delete_after = CASE WHEN EXISTS (SELECT 1 FROM asset_refs WHERE asset_id = assets.id)
			THEN NULL ELSE delete_after END
		WHERE id IN (SELECT value FROM json_each(?))`, now, changed); err != nil {
		return err
	}
	// A deleted file that a note still links has no row, and nothing to announce.
	if _, err := tx.Exec(`DELETE FROM asset_changes WHERE asset_id IN
		(SELECT id FROM assets WHERE id IN (SELECT value FROM json_each(?)))`, changed); err != nil {
		return err
	}
	_, err = tx.Exec(`INSERT INTO asset_changes (asset_id)
		SELECT id FROM assets WHERE id IN (SELECT value FROM json_each(?))`, changed)
	return err
}

func releaseNoteAssetRefsTx(tx *sql.Tx, noteID, now string) error {
	return SetNoteAssetRefsTx(tx, noteID, nil, now)
}

// without returns the distinct ids that other lacks, in order.
func without(ids, other []string) []string {
	skip := make(map[string]bool, len(ids)+len(other))
	for _, id := range other {
		skip[id] = true
	}
	kept := []string{}
	for _, id := range ids {
		if !skip[id] {
			skip[id] = true
			kept = append(kept, id)
		}
	}
	return kept
}

// jsonList passes any number of IDs to a statement as one json_each argument.
func jsonList(ids []string) string {
	list, _ := json.Marshal(ids) // Strings always marshal.
	return string(list)
}

// ScheduleAssetDeletesTx marks the given assets for deletion at deleteAfter, skipping any that
// are still referenced.
func ScheduleAssetDeletesTx(tx *sql.Tx, ids []string, deleteAfter string) error {
	for _, id := range ids {
		result, err := tx.Exec(`UPDATE assets SET delete_after = ? WHERE id = ?
			AND NOT EXISTS (SELECT 1 FROM asset_refs WHERE asset_id = ?)`, deleteAfter, id, id)
		if err != nil {
			return err
		}
		if changed, err := result.RowsAffected(); err != nil {
			return err
		} else if changed > 0 {
			if err := touchAssetTx(tx, id); err != nil {
				return err
			}
		}
	}
	return nil
}

func TouchAssetProgress(db *sql.DB, id, now string) error {
	_, err := db.Exec("UPDATE assets SET progress_at = ? WHERE id = ? AND state = 'pending'", now, id)
	return err
}

// SetAssetUploadID records the bucket's upload that a browser is sending the file to.
func SetAssetUploadID(db *sql.DB, id, uploadID string) error {
	_, err := db.Exec("UPDATE assets SET upload_id = ? WHERE id = ?", uploadID, id)
	return err
}

// MarkAssetReady reports false when the asset stopped being pending, for example because it
// was deleted while its last bytes arrived.
func MarkAssetReady(db *sql.DB, id, now string) (bool, error) {
	tx, err := db.Begin()
	if err != nil {
		return false, err
	}
	defer tx.Rollback()
	result, err := tx.Exec("UPDATE assets SET state = 'ready', upload_id = '', progress_at = ? WHERE id = ? AND state IN ('pending', 'abandoned')", now, id)
	if err != nil {
		return false, err
	}
	if changed, err := result.RowsAffected(); err != nil || changed == 0 {
		return false, err
	}
	if err := touchAssetTx(tx, id); err != nil {
		return false, err
	}
	return true, tx.Commit()
}

// ScheduleAssetDelete marks an unreferenced asset for deletion at deleteAfter, keeping an
// earlier time. A referenced one returns ErrAssetReferenced with the notes that use it.
func ScheduleAssetDelete(db *sql.DB, id, deleteAfter string) (Asset, error) {
	tx, err := db.Begin()
	if err != nil {
		return Asset{}, err
	}
	defer tx.Rollback()
	a, err := GetAsset(tx, id)
	if err != nil {
		return a, err
	}
	if len(a.Notes) > 0 {
		return a, ErrAssetReferenced
	}
	if a.DeleteAfter != "" {
		return a, nil
	}
	if err := ScheduleAssetDeletesTx(tx, []string{id}, deleteAfter); err != nil {
		return a, err
	}
	return a, tx.Commit()
}

// RestoreAsset cancels a scheduled delete and restarts the asset's unused time. It reports
// false when the asset is already gone or going.
func RestoreAsset(db *sql.DB, id, now string) (bool, error) {
	tx, err := db.Begin()
	if err != nil {
		return false, err
	}
	defer tx.Rollback()
	a, err := GetAsset(tx, id)
	if errors.Is(err, sql.ErrNoRows) || (err == nil && a.State == AssetDeleting) {
		return false, nil
	}
	if err != nil || a.DeleteAfter == "" {
		return err == nil, err
	}
	if _, err := tx.Exec("UPDATE assets SET delete_after = NULL, unreferenced_since = ? WHERE id = ?", now, id); err != nil {
		return false, err
	}
	if err := touchAssetTx(tx, id); err != nil {
		return false, err
	}
	return true, tx.Commit()
}

// BeginAssetDelete moves an unreferenced asset, or an unfinished one, to deleting. A finished
// one that notes use returns ErrAssetReferenced with those notes. A row past sequence was relinked or restored
// after the caller read it, and returns ErrAssetChanged.
func BeginAssetDelete(db *sql.DB, id string, sequence int64) (Asset, error) {
	tx, err := db.Begin()
	if err != nil {
		return Asset{}, err
	}
	defer tx.Rollback()
	a, err := GetAsset(tx, id)
	if err != nil {
		return a, err
	}
	if len(a.Notes) > 0 && a.State == AssetReady {
		return a, ErrAssetReferenced
	}
	if a.Sequence != sequence {
		return a, ErrAssetChanged
	}
	if _, err := tx.Exec("UPDATE assets SET state = 'deleting' WHERE id = ?", id); err != nil {
		return a, err
	}
	if err := touchAssetTx(tx, id); err != nil {
		return a, err
	}
	a.State = AssetDeleting
	return a, tx.Commit()
}

// DueAssetDeletes lists assets whose blobs should go: deletes interrupted by a restart, and
// unreferenced assets past their delete_after time.
func DueAssetDeletes(db *sql.DB, now string) ([]Asset, error) {
	return queryAssets(db, `a.state = 'deleting'
		OR (a.delete_after IS NOT NULL AND a.delete_after <= ?
			AND NOT EXISTS (SELECT 1 FROM asset_refs WHERE asset_id = a.id))`, now)
}

func queryAssets(q interface {
	Query(string, ...any) (*sql.Rows, error)
}, where string, args ...any) ([]Asset, error) {
	rows, err := q.Query("SELECT "+assetColumns+" FROM assets a WHERE "+where, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var found []Asset
	for rows.Next() {
		a, err := scanAsset(rows)
		if err != nil {
			return nil, err
		}
		found = append(found, a)
	}
	return found, rows.Err()
}

// DropAsset removes the row once its blobs are gone. The change row stays as a tombstone.
func DropAsset(db *sql.DB, id string) error {
	tx, err := db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if _, err := tx.Exec("DELETE FROM assets WHERE id = ?", id); err != nil {
		return err
	}
	if err := touchAssetTx(tx, id); err != nil {
		return err
	}
	return tx.Commit()
}

// AnyReadyAssetKey is the blob key of some finished asset, or empty when there is none.
func AnyReadyAssetKey(q rowQuerier) (string, error) {
	var key string
	err := q.QueryRow("SELECT blob_key FROM assets WHERE state = 'ready' AND size > 0 LIMIT 1").Scan(&key)
	if errors.Is(err, sql.ErrNoRows) {
		return "", nil
	}
	return key, err
}

// UnfinishedAssets lists the uploads that are not ready, and whether each still waits for bytes.
func UnfinishedAssets(db *sql.DB) (map[string]bool, error) {
	rows, err := db.Query("SELECT id, state = 'pending' FROM assets WHERE state IN ('pending', 'abandoned')")
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	ids := map[string]bool{}
	for rows.Next() {
		var id string
		var pending bool
		if err := rows.Scan(&id, &pending); err != nil {
			return nil, err
		}
		ids[id] = pending
	}
	return ids, rows.Err()
}

// AbandonStaleUploads marks pending uploads with no bytes since before as abandoned.
func AbandonStaleUploads(db *sql.DB, before string) ([]string, error) {
	return abandonUploads(db, "progress_at < ?", before)
}

// AbandonDeviceUploads marks a signed-out device's pending uploads as abandoned: nothing
// else holds their bytes. Any device can go on with an encrypted copy, so those stay.
func AbandonDeviceUploads(db *sql.DB, device string) ([]string, error) {
	return abandonUploads(db, "replaces = '' AND uploader_device = ?", device)
}

func abandonUploads(db *sql.DB, condition string, value string) ([]string, error) {
	tx, err := db.Begin()
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	rows, err := tx.Query("SELECT id FROM assets WHERE state = 'pending' AND "+condition, value)
	if err != nil {
		return nil, err
	}
	var ids []string
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			rows.Close()
			return nil, err
		}
		ids = append(ids, id)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return nil, err
	}
	for _, id := range ids {
		if _, err := tx.Exec("UPDATE assets SET state = ? WHERE id = ?", AssetAbandoned, id); err != nil {
			return nil, err
		}
		if err := touchAssetTx(tx, id); err != nil {
			return nil, err
		}
	}
	return ids, tx.Commit()
}

// ResumeAbandonedUpload makes an abandoned upload pending again: all its bytes are here.
func ResumeAbandonedUpload(db *sql.DB, id string) error {
	tx, err := db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	result, err := tx.Exec("UPDATE assets SET state = 'pending' WHERE id = ? AND state = 'abandoned'", id)
	if err != nil {
		return err
	}
	if changed, err := result.RowsAffected(); err != nil || changed == 0 {
		return err
	}
	if err := touchAssetTx(tx, id); err != nil {
		return err
	}
	return tx.Commit()
}

// UnusedAssets lists finished or abandoned assets no note has used since before.
func UnusedAssets(db *sql.DB, before string) ([]Asset, error) {
	return queryAssets(db, "a.state IN ('ready', 'abandoned') AND a.unreferenced_since <= ?", before)
}

// SetAssetThumb points a ready asset at its thumbnail and lists the one it replaces for deletion.
// The thumbnail must be from the asset's epoch: encryption may have been turned on meanwhile.
func SetAssetThumb(db *sql.DB, id, key string, epoch int64) error {
	tx, err := db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if err := dropThumbsTx(tx, "id = ?", id); err != nil {
		return err
	}
	result, err := tx.Exec("UPDATE assets SET thumb_key = ? WHERE id = ? AND state = 'ready' AND epoch = ?", key, id, epoch)
	if err != nil {
		return err
	}
	if changed, err := result.RowsAffected(); err != nil {
		return err
	} else if changed == 0 {
		return ErrAssetNotReady
	}
	if err := touchAssetTx(tx, id); err != nil {
		return err
	}
	return tx.Commit()
}

// ClearAssetThumbs forgets every thumbnail, lists them for deletion and counts them.
func ClearAssetThumbs(db *sql.DB) (int, error) {
	tx, err := db.Begin()
	if err != nil {
		return 0, err
	}
	defer tx.Rollback()
	ids, err := blobKeys(tx, "SELECT id FROM assets WHERE thumb_key != ''")
	if err != nil {
		return 0, err
	}
	for _, id := range ids {
		if err := touchAssetTx(tx, id); err != nil {
			return 0, err
		}
	}
	if err := dropThumbsTx(tx, "TRUE"); err != nil {
		return 0, err
	}
	if _, err := tx.Exec("UPDATE assets SET thumb_key = '' WHERE thumb_key != ''"); err != nil {
		return 0, err
	}
	return len(ids), tx.Commit()
}

func dropThumbsTx(tx *sql.Tx, where string, args ...any) error {
	_, err := tx.Exec("INSERT INTO dropped_blobs (blob_key) SELECT thumb_key FROM assets WHERE thumb_key != '' AND "+where, args...)
	return err
}

// DroppedBlobs lists the blobs nothing points at that are still to be deleted.
func DroppedBlobs(db *sql.DB) ([]string, error) {
	return blobKeys(db, "SELECT blob_key FROM dropped_blobs")
}

// DropBlob lists a blob that was stored but never used for deletion.
func DropBlob(db *sql.DB, key string) error {
	_, err := db.Exec("INSERT INTO dropped_blobs (blob_key) VALUES (?)", key)
	return err
}

func ForgetDroppedBlob(db *sql.DB, key string) error {
	_, err := db.Exec("DELETE FROM dropped_blobs WHERE blob_key = ?", key)
	return err
}
