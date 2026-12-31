package server

import (
	"encoding/json"
	"net/http"
	"testing"
	"time"

	"vylk/internal/store"
)

// deleteUnused turns on the deletion of unused files, which reads as long since unused, and
// runs it.
func (c *assetClient) deleteUnused() string {
	c.t.Helper()
	prefs, err := store.GetPrefs(c.app.db)
	if err != nil {
		c.t.Fatal(err)
	}
	prefs.UnusedFiles = "delete-30d"
	if err := store.SavePrefs(c.app.db, prefs, nil); err != nil {
		c.t.Fatal(err)
	}
	if err := c.app.sweepAssets(c.t.Context(), time.Now().Add(unusedFilesAfter+time.Hour)); err != nil {
		c.t.Fatal(err)
	}
	return assetState(c.t, c, testAssetID)
}

// forgetReferences makes the notes look as an older version left them.
func (c *assetClient) forgetReferences(known int) {
	c.t.Helper()
	if _, err := c.app.db.Exec(`DELETE FROM asset_refs; UPDATE vault_notes SET files_known = ?;
		UPDATE assets SET unreferenced_since = '2020-01-01T00:00:00Z'`, known); err != nil {
		c.t.Fatal(err)
	}
}

func (c *assetClient) saveEncrypted(id string, revision int64, assetIDs any) {
	c.t.Helper()
	config, err := store.GetVaultConfig(c.app.db)
	if err != nil {
		c.t.Fatal(err)
	}
	save := map[string]any{"id": id, "summary": vaultTestEnvelope(), "body": vaultTestEnvelope(),
		"epoch": config.Epoch, "base_revision": revision}
	if assetIDs != nil {
		save["asset_ids"] = assetIDs
	}
	body, _ := json.Marshal(save)
	if response := c.do(http.MethodPost, "/api/notes", string(body), nil); response.Code != http.StatusOK {
		c.t.Fatalf("save = %d: %s", response.Code, response.Body.String())
	}
}

func TestTurningOnEncryptionFirstReadsWhichFilesTheNotesLink(t *testing.T) {
	c := newAssetClient(t, 1<<20)
	c.push(createAsset(testAssetID, 1), saveNote("note-a", 0, testAssetID))
	c.upload(0, "x")
	c.forgetReferences(0)
	c.encrypt()
	if notes := c.list(0).Assets[0].Notes; len(notes) != 1 {
		t.Fatalf("notes of the file = %v, want note-a", notes)
	}
	if got := c.deleteUnused(); got != store.AssetReady {
		t.Fatalf("linked file = %s, want ready", got)
	}
}

func TestUnusedFilesStayWhileAnEncryptedNoteMayLinkThem(t *testing.T) {
	c := newAssetClient(t, 1<<20)
	c.push(createAsset(testAssetID, 1), saveNote("note-a", 0))
	c.upload(0, "x")
	c.encrypt()
	c.forgetReferences(0)
	if got := c.deleteUnused(); got != store.AssetReady {
		t.Fatalf("file that an older note may link = %s, want ready", got)
	}
	// The next save says which files the note links.
	note, err := store.GetVaultNote(c.app.db, "note-a")
	if err != nil {
		t.Fatal(err)
	}
	c.saveEncrypted("note-a", note.Revision, []string{})
	if got := c.deleteUnused(); got != "gone" {
		t.Fatalf("unused file once every note is known = %s, want deleted", got)
	}
}

func TestAnEncryptedSaveThatNamesNoFilesKeepsTheUnusedOnes(t *testing.T) {
	c := newAssetClient(t, 1<<20)
	c.push(createAsset(testAssetID, 1), saveNote("note-a", 0))
	c.upload(0, "x")
	c.encrypt()
	c.forgetReferences(1)
	c.saveEncrypted("note-b", 0, []string{})
	c.saveEncrypted("note-b", 1, nil)
	if got := c.deleteUnused(); got != store.AssetReady {
		t.Fatalf("file that note-b may link = %s, want ready", got)
	}
	c.saveEncrypted("note-b", 2, []string{testAssetID})
	c.saveEncrypted("note-b", 3, []string{})
	c.forgetReferences(1)
	if got := c.deleteUnused(); got != "gone" {
		t.Fatalf("unused file once every note is known = %s, want deleted", got)
	}
}
