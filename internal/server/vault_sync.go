package server

import (
	"encoding/json"
	"errors"
	"net/http"
	"os"
	"path/filepath"
	"time"

	"vylk/internal/asset"
	"vylk/internal/httpx"
	notepkg "vylk/internal/note"
	"vylk/internal/notesync"
	"vylk/internal/preference"
	"vylk/internal/store"
)

type vaultSyncOperation struct {
	ClientSequence int64                   `json:"client_sequence"`
	OpID           string                  `json:"op_id"`
	Type           string                  `json:"type"`
	NoteID         string                  `json:"note_id,omitempty"`
	BaseRevision   *int64                  `json:"base_revision,omitempty"`
	Summary        json.RawMessage         `json:"summary,omitempty"`
	Body           json.RawMessage         `json:"body,omitempty"`
	Epoch          int64                   `json:"epoch,omitempty"`
	Pinned         bool                    `json:"pinned,omitempty"`
	Prefs          *preference.Preferences `json:"prefs,omitempty"`
	AssetIDs       *[]string               `json:"asset_ids,omitempty"`
	DeleteAssets   bool                    `json:"delete_assets,omitempty"`
	Asset          *notesync.AssetCreate   `json:"asset,omitempty"`
}

type vaultSyncPushRequest struct {
	DeviceID   string               `json:"device_id"`
	Operations []vaultSyncOperation `json:"operations"`
}

func validateVaultOperation(operation vaultSyncOperation) bool {
	if !notesync.ValidSequence(operation.ClientSequence, operation.OpID, operation.BaseRevision) || operation.Epoch < 0 ||
		!notesync.ValidPayload(operation.Type, operation.NoteID, operation.Asset, operation.Prefs, operation.AssetIDs, operation.DeleteAssets, operation.Pinned) ||
		operation.Type != "note.save" && (len(operation.Body) > 0 || len(operation.Summary) > 0) {
		return false
	}
	switch operation.Type {
	case "note.save":
		return notepkg.ValidID(operation.NoteID) && operation.BaseRevision != nil &&
			operation.Epoch > 0 &&
			validVaultSummary(operation.Summary) && validVaultEnvelope(operation.Body) &&
			notesync.ValidAssetIDs(operation.AssetIDs)
	case "note.pin":
		return notepkg.ValidID(operation.NoteID) && operation.BaseRevision != nil &&
			operation.Epoch > 0
	case "note.delete":
		return notepkg.ValidID(operation.NoteID) && operation.BaseRevision != nil &&
			*operation.BaseRevision > 0 && operation.Epoch > 0
	case "asset.create":
		return operation.NoteID == notesync.AssetsNoteID && operation.Epoch > 0 &&
			notesync.ValidAssetCreate(operation.Asset) && *operation.Asset.Size >= asset.SealedSize(0) && validVaultEnvelope(operation.Asset.Meta)
	case "asset.rename":
		return operation.NoteID == notesync.AssetsNoteID && operation.Epoch > 0 &&
			notesync.ValidAssetRename(operation.Asset) && validVaultEnvelope(operation.Asset.Meta)
	case "prefs.save":
		return operation.Prefs != nil && preference.Validate(operation.Prefs) == nil
	case "noop":
		return true
	default:
		return false
	}
}

func (a *app) handleVaultSyncPush(w http.ResponseWriter, r *http.Request) {
	var request vaultSyncPushRequest
	if !httpx.DecodeJSON(w, r, &request, 8<<20) {
		return
	}
	if !notesync.ValidIdentifier(request.DeviceID) || request.Operations == nil || len(request.Operations) > 100 {
		httpx.WriteAPIError(w, http.StatusBadRequest, "invalid_sync_request", "invalid sync request")
		return
	}
	for _, operation := range request.Operations {
		if !validateVaultOperation(operation) {
			httpx.WriteAPIError(w, http.StatusBadRequest, "invalid_encrypted_operation", "invalid encrypted sync operation")
			return
		}
		if operation.Type == "asset.create" && !a.assetSizeAllowed(operation.Asset, true) {
			httpx.WriteAPIError(w, http.StatusBadRequest, assetTooLarge, errAssetTooLarge.Error())
			return
		}
	}
	a.noteMu.Lock()
	defer a.noteMu.Unlock()
	if !a.requireServerInstance(w, r) {
		return
	}
	config, err := store.GetVaultConfig(a.db)
	if err != nil || config == nil || config.Mode != store.VaultReady {
		httpx.WriteAPIError(w, http.StatusLocked, "vault_unavailable", "encrypted vault is unavailable")
		return
	}
	// Check the entire batch before touching the device sequence. A stale device
	// can rebase its unsent operations without first creating an acknowledgement.
	for _, operation := range request.Operations {
		if operation.Type != "prefs.save" && operation.Type != "noop" && operation.Epoch != config.Epoch {
			httpx.WriteJSONStatus(w, http.StatusConflict, map[string]any{
				"code": "stale_vault_epoch", "error": "refresh vault keys before syncing",
				"epoch": config.Epoch,
			})
			return
		}
	}
	if err := a.recoverVaultFileOperations(); err != nil {
		httpx.WriteAPIError(w, http.StatusServiceUnavailable, "note_file_recovery_blocked", "encrypted file recovery is pending")
		return
	}
	uploader := a.assetUploader(r)
	applyBatch(a, w, request.DeviceID, request.Operations, true,
		func(op vaultSyncOperation) operationIdentity {
			return operationIdentity{op.ClientSequence, op.OpID, op.Type}
		},
		func(op vaultSyncOperation) (syncOperationResult, error) {
			return a.applyVaultSyncOperation(request.DeviceID, op, config.Epoch, uploader)
		})
}

func (a *app) applyVaultSyncOperation(deviceID string, operation vaultSyncOperation, epoch int64, uploader assetUploader) (syncOperationResult, error) {
	result := syncOperationResult{ClientSequence: operation.ClientSequence, OpID: operation.OpID, Status: "applied"}
	var stageRelative string
	var fileOperation *vaultFileOperation
	committed := false
	defer func() {
		if stageRelative != "" && (!committed || fileOperation == nil) {
			_ = os.Remove(filepath.Join(a.notesDir, stageRelative))
		}
	}()
	if operation.Type == "note.save" {
		directory, err := a.ensureVaultGeneration(epoch)
		if err != nil {
			return result, err
		}
		stageName, err := notepkg.StageFile(directory, operation.Body)
		if err != nil {
			return result, err
		}
		stageRelative = filepath.Join(filepath.Dir(a.vaultFilename(operation.NoteID, epoch)), stageName)
	}
	tx, err := a.db.Begin()
	if err != nil {
		return result, err
	}
	defer tx.Rollback()
	appliedAt := time.Now().UTC()
	now := appliedAt.Format(time.RFC3339)
	switch operation.Type {
	case "note.save", "note.pin", "note.delete":
		current, err := store.CheckVaultRevisionTx(tx, operation.NoteID, *operation.BaseRevision)
		if errors.Is(err, store.ErrRevisionConflict) {
			result.Status, result.CurrentRevision = "conflict", current
			break
		}
		if err != nil {
			return result, err
		}
		switch operation.Type {
		case "note.save":
			filename := a.vaultFilename(operation.NoteID, epoch)
			result.Revision, err = store.UpsertVaultNoteTx(tx, operation.NoteID, string(operation.Summary), filename, epoch, now)
			if err != nil {
				return result, err
			}
			result.UpdatedAt = now
			if current == 0 && operation.Pinned {
				if err := tx.QueryRow("SELECT COALESCE(MAX(pin_order), 0) + 1 FROM vault_notes WHERE pinned = 1").Scan(&result.PinOrder); err != nil {
					return result, err
				}
				if _, err := tx.Exec("UPDATE vault_notes SET pinned = 1, pin_order = ? WHERE id = ?", result.PinOrder, operation.NoteID); err != nil {
					return result, err
				}
			}
			if err := applyNoteAssetRefs(tx, operation.Type, operation.NoteID, operation.AssetIDs, false, appliedAt); err != nil {
				return result, err
			}
			operationID, err := randID()
			if err != nil {
				return result, err
			}
			fileOperation = &vaultFileOperation{ID: operationID, Action: fileOperationReplace,
				NoteID: operation.NoteID, StageName: stageRelative, TargetName: filename,
				ExpectedHash: notepkg.ContentHash(operation.Body)}
		case "note.pin":
			var exists int
			if err := tx.QueryRow("SELECT COUNT(*) FROM vault_notes WHERE id = ?", operation.NoteID).Scan(&exists); err != nil {
				return result, err
			}
			if exists == 0 {
				result.Status, result.CurrentRevision = "conflict", current
				break
			}
			if operation.Pinned {
				if err := tx.QueryRow("SELECT COALESCE(MAX(pin_order), 0) + 1 FROM vault_notes WHERE pinned = 1").Scan(&result.PinOrder); err != nil {
					return result, err
				}
			}
			if _, err := tx.Exec("UPDATE vault_notes SET pinned = ?, pin_order = ?, revision = revision + 1 WHERE id = ?", operation.Pinned, result.PinOrder, operation.NoteID); err != nil {
				return result, err
			}
			result.Revision = current + 1
			if _, err := tx.Exec("INSERT INTO sync_changes (note_id, revision, deleted, changed_at) VALUES (?, ?, 0, ?)", operation.NoteID, result.Revision, now); err != nil {
				return result, err
			}
			if err := store.CompactSyncChangesTx(tx); err != nil {
				return result, err
			}
		case "note.delete":
			var filename string
			if err := tx.QueryRow("SELECT filename FROM vault_notes WHERE id = ?", operation.NoteID).Scan(&filename); err != nil {
				return result, err
			}
			if err := applyNoteAssetRefs(tx, operation.Type, operation.NoteID, nil, operation.DeleteAssets, appliedAt); err != nil {
				return result, err
			}
			result.Revision, err = store.DeleteVaultNoteTx(tx, operation.NoteID)
			if err != nil {
				return result, err
			}
			operationID, err := randID()
			if err != nil {
				return result, err
			}
			fileOperation = &vaultFileOperation{ID: operationID, Action: fileOperationDelete,
				NoteID: operation.NoteID, TargetName: filename}
		}
	case "asset.create":
		if err := applyAssetCreate(tx, operation.Asset, operation.OpID, epoch, uploader, now, &result); err != nil {
			return result, err
		}
	case "asset.rename":
		if err := applyAssetRename(tx, operation.Asset, epoch); err != nil {
			return result, err
		}
	case "prefs.save":
		if err := applyPreferences(tx, operation.Prefs, operation.BaseRevision, &result); err != nil {
			return result, err
		}
	}
	if fileOperation != nil {
		if err := recordVaultFileOperation(tx, *fileOperation); err != nil {
			return result, err
		}
	}
	encoded, err := json.Marshal(result)
	if err != nil {
		return result, err
	}
	if err := acknowledgeSyncOperation(tx, deviceID, operation.ClientSequence, operation.OpID, operation.Type, string(encoded), now); err != nil {
		return result, err
	}
	if _, err := tx.Exec("UPDATE sync_device_state SET last_sequence = ? WHERE device_id = ?", operation.ClientSequence, deviceID); err != nil {
		return result, err
	}
	if err := tx.Commit(); err != nil {
		return result, err
	}
	committed = true
	if fileOperation != nil {
		if err := a.completeVaultFileOperation(*fileOperation); err != nil {
			return result, err
		}
	}
	return result, nil
}
