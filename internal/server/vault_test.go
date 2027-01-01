package server

import (
	"bytes"
	"crypto/subtle"
	"encoding/base64"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"vylk/internal/auth"
	"vylk/internal/event"
	notepkg "vylk/internal/note"
	"vylk/internal/password"
	"vylk/internal/store"
	"vylk/internal/web"
)

type heldVaultBody struct {
	io.Reader
	entered chan struct{}
	release chan struct{}
	once    sync.Once
}

func (b *heldVaultBody) Read(p []byte) (int, error) {
	b.once.Do(func() {
		close(b.entered)
		<-b.release
	})
	return b.Reader.Read(p)
}

func vaultTestMaxSummary(t *testing.T) json.RawMessage {
	t.Helper()
	metadata, err := json.Marshal(map[string]string{"title": strings.Repeat("\x00", notepkg.MaxTitleBytes), "tags": strings.Repeat("\x00", notepkg.MaxTagsBytes)})
	if err != nil {
		t.Fatal(err)
	}
	envelope, err := json.Marshal(map[string]any{"v": 1, "nonce": "AAAAAAAAAAAAAAAA", "ciphertext": base64.RawURLEncoding.EncodeToString(make([]byte, len(metadata)+16))})
	if err != nil {
		t.Fatal(err)
	}
	return envelope
}

func TestVaultSummaryAllowsWorstCaseLegacyMetadata(t *testing.T) {
	envelope := vaultTestMaxSummary(t)
	if !validVaultSummary(envelope) {
		t.Fatalf("valid legacy metadata rejected: %d envelope bytes", len(envelope))
	}
	oversized := append(append(json.RawMessage{}, envelope...), []byte(strings.Repeat(" ", 1024))...)
	if validVaultSummary(oversized) {
		t.Fatal("oversized summary accepted")
	}
}

func TestVaultEnvelopeAcceptsOnlyCanonicalBase64URL(t *testing.T) {
	envelope := func(nonce, ciphertext string) json.RawMessage {
		return json.RawMessage(`{"v":1,"nonce":"` + nonce + `","ciphertext":"` + ciphertext + `"}`)
	}
	const nonce = "AAAAAAAAAAAAAAAA"
	// Lengths around the 4,096-character pieces the check reads.
	for _, size := range []int{16, 17, 18, 3071, 3072, 3073, 9000} {
		data := bytes.Repeat([]byte{0xfb, 0xff, 0x01}, size)[:size]
		if value := base64.RawURLEncoding.EncodeToString(data); !validVaultEnvelope(envelope(nonce, value)) {
			t.Errorf("%d bytes rejected", size)
		}
	}
	long := strings.Repeat("A", 4096)
	for name, raw := range map[string]json.RawMessage{
		"short nonce":        envelope("AAAAAAAAAAAAAAA", long),
		"long nonce":         envelope(nonce+"AA", long),
		"short ciphertext":   envelope(nonce, "AAAAAAAAAAAAAAAAAAAA"),
		"dangling character": envelope(nonce, long+"A"),
		"trailing bits":      envelope(nonce, long+"AB"),
		"standard alphabet":  envelope(nonce, long+"++++"),
		"padding":            envelope(nonce, long+"AA=="),
		"line break":         envelope(nonce, long+`AA\nAA`),
		"other version":      json.RawMessage(`{"v":2,"nonce":"` + nonce + `","ciphertext":"` + long + `"}`),
	} {
		if validVaultEnvelope(raw) {
			t.Errorf("%s accepted", name)
		}
	}
}

func vaultTestEnvelope() json.RawMessage {
	return json.RawMessage(`{"v":1,"nonce":"AAAAAAAAAAAAAAAA","ciphertext":"AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"}`)
}

func vaultTestRequest(t *testing.T, method, path string, body any, handler http.HandlerFunc) *httptest.ResponseRecorder {
	t.Helper()
	var input strings.Reader
	if body != nil {
		encoded, err := json.Marshal(body)
		if err != nil {
			t.Fatal(err)
		}
		input = *strings.NewReader(string(encoded))
	}
	r := httptest.NewRequest(method, path, &input)
	if method == http.MethodDelete {
		r.SetPathValue("id", filepath.Base(r.URL.Path))
	}
	r.Header.Set("Content-Type", "application/json")
	w := httptest.NewRecorder()
	handler(w, r)
	return w
}

func TestDisabledVaultChangesBlockEveryMutationRoute(t *testing.T) {
	db := testDatabase(t)
	sessions := auth.NewSessionStore(db)
	token, err := sessions.CreateDevice("", "Test browser")
	if err != nil {
		t.Fatal(err)
	}
	assets, err := web.New(web.DefaultName)
	if err != nil {
		t.Fatal(err)
	}
	a := &app{db: db, sessions: sessions, password: "secret", disableVaultChanges: true}
	handler := newHandler(a, assets, 0)
	for _, path := range []string{
		"/api/password",
		"/api/vault/credentials",
		"/api/vault/migration/start",
		"/api/vault/migration/stage",
		"/api/vault/migration/verify",
		"/api/vault/migration/commit",
	} {
		t.Run(path, func(t *testing.T) {
			request := httptest.NewRequest(http.MethodPost, path, strings.NewReader(`{}`))
			request.AddCookie(&http.Cookie{Name: "session", Value: token})
			response := httptest.NewRecorder()
			handler.ServeHTTP(response, request)
			if response.Code != http.StatusForbidden || !strings.Contains(response.Body.String(), `"code":"vault_changes_disabled"`) {
				t.Fatalf("response = %d: %s", response.Code, response.Body.String())
			}
		})
	}
	for _, path := range []string{"/api/vault/bootstrap", "/api/notes", "/api/check"} {
		t.Run(path, func(t *testing.T) {
			request := httptest.NewRequest(http.MethodGet, path, nil)
			request.AddCookie(&http.Cookie{Name: "session", Value: token})
			response := httptest.NewRecorder()
			handler.ServeHTTP(response, request)
			if response.Code != http.StatusOK {
				t.Fatalf("response = %d: %s", response.Code, response.Body.String())
			}
		})
	}
}

func TestVaultMigrationCutoverRemovesActivePlaintext(t *testing.T) {
	root := t.TempDir()
	notesDir := filepath.Join(root, "notes")
	if err := os.Mkdir(notesDir, 0700); err != nil {
		t.Fatal(err)
	}
	db, err := openDB(filepath.Join(root, "vylk.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if err := initDB(db); err != nil {
		t.Fatal(err)
	}
	if err := upsertNote(db, "note-a", "Private title", "note-a.md", "secret"); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(notesDir, "note-a.md"), []byte("Private body"), 0600); err != nil {
		t.Fatal(err)
	}
	draft, err := notepkg.StageFile(notesDir, []byte("Private draft"))
	if err != nil {
		t.Fatal(err)
	}
	a := &app{db: db, notesDir: notesDir, password: "old-password", sessions: auth.NewSessionStore(db), noteCache: notepkg.NewCache()}
	a.rl, err = auth.NewRateLimiter(db, false)
	if err != nil {
		t.Fatal(err)
	}
	a.noteCache.Set("note-a", "Private body")
	tokenBeforeMigration, err := a.sessions.CreateDevice("", "Test browser")
	if err != nil {
		t.Fatal(err)
	}
	held := &heldVaultBody{Reader: strings.NewReader(`{"device_id":"held_device","operations":[{"client_sequence":1,"op_id":"held_save","type":"note.save","note_id":"unknown-note","base_revision":1,"title":"held","content":"post-cutover-plaintext"}]}`), entered: make(chan struct{}), release: make(chan struct{})}
	heldRequest := httptest.NewRequest(http.MethodPost, "/api/sync/push", held)
	heldRequest.AddCookie(&http.Cookie{Name: "session", Value: tokenBeforeMigration})
	heldResponse := httptest.NewRecorder()
	done := make(chan struct{})
	go func() {
		defer close(done)
		a.vaultRoute(a.handleSyncPush, a.handleVaultSyncPush, true)(heldResponse, heldRequest)
	}()
	select {
	case <-held.entered:
	case <-time.After(5 * time.Second):
		t.Fatal("request did not reach body decoding")
	}
	t.Cleanup(func() {
		select {
		case <-held.release:
		default:
			close(held.release)
		}
		<-done
	})
	id, proof := choosePassword(t, db)
	start := vaultMigrationStart{AuthProof: proof,
		RecoveryProof: proof, WrappedKey: vaultTestEnvelope(), WrappedRecoveryKey: vaultTestEnvelope()}
	w := vaultTestRequest(t, http.MethodPost, "/api/vault/migration/start", start, a.handleVaultMigrationStart)
	if w.Code != http.StatusOK {
		t.Fatalf("start = %d: %s", w.Code, w.Body.String())
	}
	if _, err := os.Stat(filepath.Join(notesDir, draft)); !os.IsNotExist(err) {
		t.Fatalf("staged plaintext kept: %v", err)
	}
	for _, mutation := range []struct {
		name    string
		method  string
		path    string
		body    any
		handler http.HandlerFunc
	}{
		{"save", http.MethodPost, "/api/notes", map[string]any{"title": "held", "content": "held"}, a.handleSaveNote},
		{"delete", http.MethodDelete, "/api/notes/note-a?base_revision=1", nil, a.handleDeleteNote},
		{"push", http.MethodPost, "/api/sync/push", map[string]any{"device_id": "held_device", "operations": []any{}}, a.handleSyncPush},
	} {
		t.Run("preparing_rejects_"+mutation.name, func(t *testing.T) {
			response := vaultTestRequest(t, mutation.method, mutation.path, mutation.body, mutation.handler)
			if response.Code != http.StatusLocked {
				t.Fatalf("mutation = %d: %s", response.Code, response.Body.String())
			}
		})
	}
	w = vaultTestRequest(t, http.MethodGet, "/api/vault/migration/next", nil, a.handleVaultMigrationNext)
	if w.Code != http.StatusOK || !strings.Contains(w.Body.String(), "note-a") {
		t.Fatalf("next = %d: %s", w.Code, w.Body.String())
	}
	stage := vaultStagedRequest{ID: "note-a", Revision: 1, Summary: vaultTestMaxSummary(t), Body: vaultTestEnvelope()}
	w = vaultTestRequest(t, http.MethodPost, "/api/vault/migration/stage", stage, a.handleVaultMigrationStage)
	if w.Code != http.StatusOK {
		t.Fatalf("stage = %d: %s", w.Code, w.Body.String())
	}
	w = vaultTestRequest(t, http.MethodPost, "/api/vault/migration/verify",
		map[string]any{"id": "note-a", "body_hash": notepkg.ContentHash(stage.Body)}, a.handleVaultMigrationVerify)
	if w.Code != http.StatusOK {
		t.Fatalf("verify = %d: %s", w.Code, w.Body.String())
	}
	w = vaultTestRequest(t, http.MethodPost, "/api/vault/migration/commit", map[string]any{}, a.handleVaultMigrationCommit)
	if w.Code != http.StatusOK {
		t.Fatalf("commit = %d: %s", w.Code, w.Body.String())
	}
	close(held.release)
	<-done
	if heldResponse.Code != http.StatusUpgradeRequired {
		t.Fatalf("held legacy write = %d: %s", heldResponse.Code, heldResponse.Body.String())
	}
	var heldOperations int
	if err := db.QueryRow("SELECT COUNT(*) FROM sync_operations WHERE device_id = 'held_device'").Scan(&heldOperations); err != nil || heldOperations != 0 {
		t.Fatalf("held plaintext operation persisted: %d, %v", heldOperations, err)
	}
	config, err := store.GetVaultConfig(db)
	if err != nil || config.Mode != store.VaultReady {
		t.Fatalf("vault config = %#v, %v", config, err)
	}
	if _, err := os.Stat(filepath.Join(notesDir, "note-a.md")); !os.IsNotExist(err) {
		t.Fatalf("legacy note still exists: %v", err)
	}
	if _, ok := a.noteCache.Get("note-a"); ok {
		t.Fatal("plaintext note remained in the server cache")
	}
	var legacyCount int
	if err := db.QueryRow("SELECT COUNT(*) FROM notes").Scan(&legacyCount); err != nil || legacyCount != 0 {
		t.Fatalf("legacy row count = %d, %v", legacyCount, err)
	}
	if _, err := os.Stat(config.BackupPath); config.BackupPath != "" || !os.IsNotExist(err) {
		t.Fatalf("backup path remains: %q, %v", config.BackupPath, err)
	}
	note, err := a.readVaultNote("note-a")
	if err != nil || string(note.Body) != string(stage.Body) || string(note.Summary) != string(stage.Summary) {
		t.Fatalf("encrypted note = %#v, %v", note, err)
	}
	base := int64(1)
	operation := vaultSyncOperation{ClientSequence: 1, OpID: "operation_1", Type: "note.save",
		NoteID: "note-a", BaseRevision: &base, Epoch: 1,
		Summary: vaultTestEnvelope(), Body: vaultTestEnvelope()}
	a.events = event.NewBroker()
	changes := a.events.Subscribe()
	defer a.events.Unsubscribe(changes)
	gap := operation
	gap.ClientSequence = 3
	gap.OpID = "gap_operation"
	w = vaultTestRequest(t, http.MethodPost, "/api/sync/push",
		vaultSyncPushRequest{DeviceID: "device_a", Operations: []vaultSyncOperation{operation, gap}}, a.handleVaultSyncPush)
	if w.Code != http.StatusConflict || !strings.Contains(w.Body.String(), `"status":"applied"`) {
		t.Fatalf("encrypted sync push = %d: %s", w.Code, w.Body.String())
	}
	select {
	case <-changes:
		batch := a.events.Take(changes)
		change := batch.Changes()[0]
		if change.Type != "notes" {
			t.Fatalf("unexpected change: %#v", change)
		}
	default:
		t.Fatal("partial encrypted push did not publish its committed note")
	}
	operation.ClientSequence = 2
	operation.OpID = "operation_2"
	operation.Epoch = 2
	w = vaultTestRequest(t, http.MethodPost, "/api/sync/push",
		vaultSyncPushRequest{DeviceID: "device_a", Operations: []vaultSyncOperation{operation}}, a.handleVaultSyncPush)
	if w.Code != http.StatusConflict || !strings.Contains(w.Body.String(), "stale_vault_epoch") {
		t.Fatalf("stale epoch push = %d: %s", w.Code, w.Body.String())
	}
	var lastSequence int
	if err := db.QueryRow("SELECT last_sequence FROM sync_device_state WHERE device_id = ?", "device_a").Scan(&lastSequence); err != nil || lastSequence != 1 {
		t.Fatalf("device sequence advanced on stale epoch: %d, %v", lastSequence, err)
	}
	operation.Epoch = 1
	w = vaultTestRequest(t, http.MethodPost, "/api/sync/push",
		vaultSyncPushRequest{DeviceID: "device_a", Operations: []vaultSyncOperation{operation}}, a.handleVaultSyncPush)
	if w.Code != http.StatusOK || !strings.Contains(w.Body.String(), `"status":"conflict"`) ||
		!strings.Contains(w.Body.String(), `"current_revision":2`) {
		t.Fatalf("conflicting encrypted push = %d: %s", w.Code, w.Body.String())
	}
	staged, err := filepath.Glob(filepath.Join(notesDir, ".vylk-vault", "epoch-1", notepkg.StageFilePrefix+"*"))
	if err != nil || len(staged) != 0 {
		t.Fatalf("conflicting encrypted push left staged files: %v, %v", staged, err)
	}
	note, err = a.readVaultNote("note-a")
	if err != nil || note.Revision != 2 {
		t.Fatalf("conflicting push changed note: %#v, %v", note, err)
	}
	token, err := a.sessions.CreateDevice("", "Test browser")
	if err != nil {
		t.Fatal(err)
	}
	newProof := base64.RawURLEncoding.EncodeToString([]byte(strings.Repeat("x", 32)))
	w = vaultTestRequest(t, http.MethodPost, "/api/vault/credentials",
		vaultCredentialRequest{Kind: "master", CurrentProof: proof, NewProof: newProof,
			WrappedKey: vaultTestEnvelope(), KDFSalt: id,
			KDFMemoryKiB: password.MemoryKiB, KDFIterations: password.Iterations}, a.handleVaultCredentialChange)
	if w.Code != http.StatusOK || a.sessions.Valid(token) {
		t.Fatalf("master change did not revoke old sessions: %d: %s", w.Code, w.Body.String())
	}
	config, err = store.GetVaultConfig(db)
	if err != nil || subtle.ConstantTimeCompare(config.AuthHash, password.Hash([]byte(strings.Repeat("x", 32)))) != 1 {
		t.Fatalf("master proof was not replaced: %#v, %v", config, err)
	}
	token, err = a.sessions.CreateDevice("", "Test browser")
	if err != nil {
		t.Fatal(err)
	}
	previousRecoveryHash := append([]byte(nil), config.RecoveryHash...)
	recoveryProof := base64.RawURLEncoding.EncodeToString([]byte(strings.Repeat("r", 32)))
	w = vaultTestRequest(t, http.MethodPost, "/api/vault/credentials",
		vaultCredentialRequest{Kind: "recovery", CurrentProof: proof, NewProof: recoveryProof,
			WrappedKey: vaultTestEnvelope()}, a.handleVaultCredentialChange)
	if w.Code != http.StatusForbidden || !a.sessions.Valid(token) {
		t.Fatalf("old master proof changed credentials or revoked sessions: %d: %s", w.Code, w.Body.String())
	}
	config, err = store.GetVaultConfig(db)
	if err != nil || subtle.ConstantTimeCompare(config.RecoveryHash, previousRecoveryHash) != 1 {
		t.Fatalf("failed credential update changed recovery proof: %#v, %v", config, err)
	}
	w = vaultTestRequest(t, http.MethodPost, "/api/vault/credentials",
		vaultCredentialRequest{Kind: "recovery", CurrentProof: newProof, NewProof: recoveryProof,
			WrappedKey: vaultTestEnvelope()}, a.handleVaultCredentialChange)
	if w.Code != http.StatusOK || a.sessions.Valid(token) {
		t.Fatalf("recovery change did not revoke old sessions: %d: %s", w.Code, w.Body.String())
	}
	config, err = store.GetVaultConfig(db)
	if err != nil || subtle.ConstantTimeCompare(config.RecoveryHash, password.Hash([]byte(strings.Repeat("r", 32)))) != 1 {
		t.Fatalf("recovery proof was not replaced: %#v, %v", config, err)
	}
	keys := vaultTestRequest(t, http.MethodPost, "/api/vault/keys", map[string]string{"proof": newProof}, a.handleVaultKeys)
	w = vaultTestRequest(t, http.MethodPost, "/api/login", map[string]string{"proof": newProof}, a.handleLogin)
	var login struct {
		VaultKeys json.RawMessage `json:"vault_keys"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &login); err != nil || w.Code != http.StatusOK ||
		string(login.VaultKeys) != strings.TrimSpace(keys.Body.String()) {
		t.Fatalf("sign-in did not return the wrapped keys: %d: %s", w.Code, w.Body.String())
	}
	w = vaultTestRequest(t, http.MethodPost, "/api/login", map[string]string{"proof": proof}, a.handleLogin)
	if w.Code != http.StatusUnauthorized || strings.Contains(w.Body.String(), "wrapped") {
		t.Fatalf("sign-in with an old proof = %d: %s", w.Code, w.Body.String())
	}
}

func TestVaultMigrationRejectsUnexpectedPlaintextFile(t *testing.T) {
	root := t.TempDir()
	db, err := openDB(filepath.Join(root, "vylk.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if err := initDB(db); err != nil {
		t.Fatal(err)
	}
	notesDir := filepath.Join(root, "notes")
	if err := os.Mkdir(notesDir, 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(notesDir, "orphan.md"), []byte("secret"), 0600); err != nil {
		t.Fatal(err)
	}
	a := &app{db: db, notesDir: notesDir, rl: testLimiter(t, db)}
	_, proof := choosePassword(t, db)
	w := vaultTestRequest(t, http.MethodPost, "/api/vault/migration/start",
		vaultMigrationStart{AuthProof: proof,
			RecoveryProof: proof, WrappedKey: vaultTestEnvelope(), WrappedRecoveryKey: vaultTestEnvelope()},
		a.handleVaultMigrationStart)
	if w.Code != http.StatusConflict || !strings.Contains(w.Body.String(), "unexpected_note_files") {
		t.Fatalf("start = %d: %s", w.Code, w.Body.String())
	}
}

func bytesOf(value byte, count int) []byte {
	result := make([]byte, count)
	for i := range result {
		result[i] = value
	}
	return result
}
