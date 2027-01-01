package server

import (
	"bytes"
	"database/sql"
	"encoding/base64"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"

	"vylk/internal/auth"
	"vylk/internal/password"
	"vylk/internal/store"
)

func testLimiter(t *testing.T, db *sql.DB) *auth.RateLimiter {
	t.Helper()
	limiter, err := auth.NewRateLimiter(db, false)
	if err != nil {
		t.Fatal(err)
	}
	return limiter
}

func testProof(value byte) string {
	return base64.RawURLEncoding.EncodeToString(bytesOf(value, 32))
}

func testKDF() password.KDF {
	id := base64.RawURLEncoding.EncodeToString(make([]byte, 16))
	return password.KDF{ID: id, Salt: id, MemoryKiB: password.MemoryKiB, Iterations: password.Iterations}
}

// choosePassword replaces VYLK_PASSWORD, and returns the new password's ID and proof.
func choosePassword(t *testing.T, db *sql.DB) (id, proof string) {
	t.Helper()
	tx, err := db.Begin()
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback()
	kdf := testKDF()
	if err := store.SetChosenPasswordTx(tx, store.ChosenPassword{KDF: kdf, Hash: password.Hash(bytesOf(1, 32))}); err != nil {
		t.Fatal(err)
	}
	if err := tx.Commit(); err != nil {
		t.Fatal(err)
	}
	return kdf.ID, testProof(1)
}

type passwordClient struct {
	*testing.T
	app *app
}

func newPasswordClient(t *testing.T) passwordClient {
	db := testDatabase(t)
	return passwordClient{t, &app{db: db, password: "starting", sessions: auth.NewSessionStore(db), rl: testLimiter(t, db)}}
}

func (c passwordClient) post(handler http.HandlerFunc, token string, body any) *httptest.ResponseRecorder {
	c.Helper()
	return vaultTestRequest(c.T, http.MethodPost, "/", body, func(w http.ResponseWriter, r *http.Request) {
		r.AddCookie(&http.Cookie{Name: "session", Value: token})
		handler(w, r)
	})
}

func (c passwordClient) login(body map[string]string) *httptest.ResponseRecorder {
	c.Helper()
	return c.post(c.app.handleLogin, "", body)
}

func (c passwordClient) session() string {
	c.Helper()
	token, err := c.app.sessions.CreateDevice("", "Test browser")
	if err != nil {
		c.Fatal(err)
	}
	return token
}

func passwordChange(proof string) passwordChangeRequest {
	kdf := testKDF()
	return passwordChangeRequest{PasswordID: kdf.ID, Salt: kdf.Salt, MemoryKiB: kdf.MemoryKiB, Iterations: kdf.Iterations, Proof: proof}
}

func TestAChosenPasswordReplacesTheStartingOne(t *testing.T) {
	c := newPasswordClient(t)
	first := c.login(map[string]string{"password": "starting"})
	if first.Code != http.StatusOK || !strings.Contains(first.Body.String(), `"starting_password":true`) {
		t.Fatalf("first sign-in = %d: %s", first.Code, first.Body.String())
	}
	current, other := c.session(), c.session()
	change := passwordChange(testProof(5))
	change.CurrentPassword = "wrong"
	if w := c.post(c.app.handlePasswordChange, current, change); w.Code != http.StatusForbidden || !c.app.sessions.Valid(other) {
		t.Fatalf("change with a wrong password = %d: %s", w.Code, w.Body.String())
	}
	change.CurrentPassword = "starting"
	if w := c.post(c.app.handlePasswordChange, current, change); w.Code != http.StatusOK {
		t.Fatalf("change = %d: %s", w.Code, w.Body.String())
	}
	if c.app.sessions.Valid(current) || c.app.sessions.Valid(other) {
		t.Fatal("old sessions still work")
	}
	// Also after a restart with another VYLK_PASSWORD.
	for _, starting := range []string{"starting", "another"} {
		c.app.password = starting
		if w := c.login(map[string]string{"password": starting}); w.Code != http.StatusUnauthorized {
			t.Fatalf("VYLK_PASSWORD still signs in: %d", w.Code)
		}
	}
	signedIn := c.login(map[string]string{"proof": testProof(5)})
	if signedIn.Code != http.StatusOK || !strings.Contains(signedIn.Body.String(), `"starting_password":false`) {
		t.Fatalf("sign-in = %d: %s", signedIn.Code, signedIn.Body.String())
	}

	// The next change needs the chosen password, and can leave other devices signed in.
	other = c.session()
	keep := false
	change = passwordChange(testProof(6))
	change.CurrentPassword, change.SignOutOthers = "starting", &keep
	if w := c.post(c.app.handlePasswordChange, c.session(), change); w.Code != http.StatusForbidden {
		t.Fatalf("change with VYLK_PASSWORD = %d", w.Code)
	}
	change.CurrentPassword, change.CurrentProof = "", testProof(5)
	if w := c.post(c.app.handlePasswordChange, c.session(), change); w.Code != http.StatusOK || !c.app.sessions.Valid(other) {
		t.Fatalf("second change = %d: %s", w.Code, w.Body.String())
	}
}

func TestBootstrapTellsHowTheChosenPasswordSignsIn(t *testing.T) {
	c := newPasswordClient(t)
	bootstrap := func() map[string]any {
		var answer map[string]any
		w := vaultTestRequest(t, http.MethodGet, "/", nil, c.app.handleVaultBootstrap)
		if err := json.Unmarshal(w.Body.Bytes(), &answer); err != nil {
			t.Fatal(err)
		}
		return answer
	}
	if answer := bootstrap(); answer["password"] != nil {
		t.Fatalf("settings of a password nobody chose: %v", answer)
	}
	id, _ := choosePassword(t, c.app.db)
	settings, _ := bootstrap()["password"].(map[string]any)
	if settings["id"] != id || settings["salt"] != id || settings["memoryKiB"] != float64(password.MemoryKiB) || settings["iterations"] != float64(password.Iterations) {
		t.Fatalf("settings = %v", settings)
	}
}

func TestPasswordChangeRefusesVylkPasswordAndCheapSettings(t *testing.T) {
	c := newPasswordClient(t)
	again, err := testKDF().Proof("starting")
	if err != nil {
		t.Fatal(err)
	}
	reused := passwordChange(base64.RawURLEncoding.EncodeToString(again))
	cheap := passwordChange(testProof(5))
	cheap.MemoryKiB = 19 * 1024
	quick := passwordChange(testProof(5))
	quick.Iterations = 2
	short := passwordChange("AAAA")
	for name, change := range map[string]passwordChangeRequest{
		"starting_password_reused": reused, "invalid_password_change memory": cheap,
		"invalid_password_change passes": quick, "invalid_password_change proof": short,
	} {
		change.CurrentPassword = "starting"
		code, _, _ := strings.Cut(name, " ")
		w := c.post(c.app.handlePasswordChange, c.session(), change)
		if w.Code != http.StatusBadRequest || !strings.Contains(w.Body.String(), code) {
			t.Errorf("%s = %d: %s", name, w.Code, w.Body.String())
		}
	}
	if current, err := store.GetSignIn(c.app.db); err != nil || current.Chosen != nil {
		t.Fatalf("a refused change was kept: %+v, %v", current, err)
	}
}

func encryptTestVault(t *testing.T, db *sql.DB, mode string, memoryKiB, iterations int, hash []byte) {
	t.Helper()
	id := testKDF().ID
	if _, err := db.Exec(`INSERT INTO vault_config (id, mode, vault_id, kdf_salt, kdf_memory_kib, kdf_iterations,
		auth_hash, recovery_hash, wrapped_key, wrapped_recovery_key, epoch) VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`,
		mode, id, id, memoryKiB, iterations, hash, password.Hash(bytesOf(2, 32)), vaultTestEnvelope(), vaultTestEnvelope()); err != nil {
		t.Fatal(err)
	}
}

func TestEveryRouteThatChecksAPasswordLimitsAttempts(t *testing.T) {
	for name, route := range map[string]struct {
		handler func(*app) http.HandlerFunc
		body    any
		mode    string
	}{
		"login":  {func(a *app) http.HandlerFunc { return a.handleLogin }, map[string]string{"proof": testProof(9)}, ""},
		"change": {func(a *app) http.HandlerFunc { return a.handlePasswordChange }, passwordChange(testProof(5)), ""},
		"setup": {func(a *app) http.HandlerFunc { return a.handleVaultSetupPassword },
			map[string]string{"proof": testProof(9)}, ""},
		"start": {func(a *app) http.HandlerFunc { return a.handleVaultMigrationStart },
			vaultMigrationStart{AuthProof: testProof(9)}, store.VaultPreparing},
		"keys": {func(a *app) http.HandlerFunc { return a.handleVaultKeys },
			map[string]string{"proof": testProof(9)}, store.VaultReady},
		"recovery key": {func(a *app) http.HandlerFunc { return a.handleVaultKeys },
			map[string]string{"recovery_proof": testProof(9)}, store.VaultReady},
		"credentials": {func(a *app) http.HandlerFunc { return a.handleVaultCredentialChange },
			vaultCredentialRequest{Kind: "recovery", CurrentProof: testProof(9), NewProof: testProof(5), WrappedKey: vaultTestEnvelope()}, store.VaultReady},
	} {
		t.Run(name, func(t *testing.T) {
			c := newPasswordClient(t)
			choosePassword(t, c.app.db)
			if route.mode != "" {
				encryptTestVault(t, c.app.db, route.mode, password.MemoryKiB, password.Iterations, password.Hash(bytesOf(1, 32)))
			}
			for attempt := range 20 {
				w := c.post(route.handler(c.app), "", route.body)
				if w.Code == http.StatusTooManyRequests {
					if attempt == 0 || w.Header().Get("Retry-After") == "" {
						t.Fatalf("attempt %d: %v", attempt, w.Header())
					}
					return
				}
				if w.Code != http.StatusForbidden && w.Code != http.StatusUnauthorized || strings.Contains(w.Body.String(), "wrapped") {
					t.Fatalf("wrong password = %d: %s", w.Code, w.Body.String())
				}
			}
			t.Fatal("wrong passwords are never refused")
		})
	}
}

func TestWrappedKeysNeedThePasswordOrTheRecoveryKey(t *testing.T) {
	c := newPasswordClient(t)
	encryptTestVault(t, c.app.db, store.VaultReady, password.MemoryKiB, password.Iterations, password.Hash(bytesOf(1, 32)))
	for _, body := range []map[string]string{{}, {"proof": testProof(2)}, {"recovery_proof": testProof(1)}} {
		if w := c.post(c.app.handleVaultKeys, "", body); w.Code != http.StatusForbidden {
			t.Errorf("keys for %v = %d", body, w.Code)
		}
	}
	for _, body := range []map[string]string{{"proof": testProof(1)}, {"recovery_proof": testProof(2)}} {
		if w := c.post(c.app.handleVaultKeys, "", body); w.Code != http.StatusOK || !strings.Contains(w.Body.String(), `"wrapped_key"`) {
			t.Errorf("keys for %v = %d: %s", body, w.Code, w.Body.String())
		}
	}
}

func TestEncryptionStartsOnlyWithAChosenPassword(t *testing.T) {
	c := newPasswordClient(t)
	c.app.notesDir = t.TempDir()
	start := vaultMigrationStart{AuthProof: testProof(1), RecoveryProof: testProof(2),
		WrappedKey: vaultTestEnvelope(), WrappedRecoveryKey: vaultTestEnvelope()}
	attempt := func(want int, code string) {
		t.Helper()
		w := c.post(c.app.handleVaultMigrationStart, "", start)
		if w.Code != want || !strings.Contains(w.Body.String(), code) {
			t.Fatalf("start = %d: %s", w.Code, w.Body.String())
		}
	}
	attempt(http.StatusConflict, "password_not_chosen")
	choosePassword(t, c.app.db)
	start.AuthProof = testProof(3)
	attempt(http.StatusForbidden, "invalid_credentials")
	start.AuthProof = testProof(1)
	attempt(http.StatusOK, `"ok":true`)
	config, err := store.GetVaultConfig(c.app.db)
	if err != nil || config.Password().KDF != testKDF() || !bytes.Equal(config.AuthHash, password.Hash(bytesOf(1, 32))) {
		t.Fatalf("vault = %+v, %v", config, err)
	}
	// Another device's new keys must not be taken for the ones in use.
	attempt(http.StatusConflict, "vault_setup_already_started")
	start.WrappedKey = nil
	attempt(http.StatusBadRequest, "invalid_vault_setup")
	start.WrappedRecoveryKey = nil
	start.RecoveryProof = ""
	attempt(http.StatusOK, `"ok":true`)
}

// Older versions set encryption up with a second password while VYLK_PASSWORD still signed in.
func TestSetupStartedByAnOlderVersionResumesWithItsOwnPassword(t *testing.T) {
	c := newPasswordClient(t)
	encryptTestVault(t, c.app.db, store.VaultPreparing, 19*1024, 2, password.Hash(bytesOf(4, 32)))
	if _, err := c.app.db.Exec("UPDATE vault_config SET backup_ready = 1"); err != nil {
		t.Fatal(err)
	}
	if w := c.login(map[string]string{"password": "starting"}); w.Code != http.StatusOK {
		t.Fatalf("sign-in = %d", w.Code)
	}
	for _, handler := range []http.HandlerFunc{c.app.handleVaultSetupPassword, c.app.handleVaultKeys} {
		if w := c.post(handler, "", map[string]string{"proof": testProof(4)}); w.Code != http.StatusOK {
			t.Fatalf("check = %d: %s", w.Code, w.Body.String())
		}
	}
	if w := c.post(c.app.handleVaultMigrationStart, "", vaultMigrationStart{AuthProof: testProof(4)}); w.Code != http.StatusOK {
		t.Fatalf("resume = %d: %s", w.Code, w.Body.String())
	}
}

func TestRewrapRaisesTheCostAndKeepsDevicesSignedIn(t *testing.T) {
	c := newPasswordClient(t)
	encryptTestVault(t, c.app.db, store.VaultReady, 19*1024, 2, password.Hash(bytesOf(1, 32)))
	token := c.session()
	kdf := testKDF()
	request := vaultCredentialRequest{Kind: "master", CurrentProof: testProof(1), NewProof: testProof(6),
		WrappedKey: vaultTestEnvelope(), KDFSalt: kdf.Salt, KDFMemoryKiB: kdf.MemoryKiB, KDFIterations: kdf.Iterations, Rewrap: true}
	if w := c.post(c.app.handleVaultCredentialChange, token, request); w.Code != http.StatusOK || len(w.Result().Cookies()) != 0 || !c.app.sessions.Valid(token) {
		t.Fatalf("rewrap = %d: %s", w.Code, w.Body.String())
	}
	if config, err := store.GetVaultConfig(c.app.db); err != nil || config.Password().KDF != kdf {
		t.Fatalf("vault = %+v, %v", config, err)
	}
	// The recovery key can only choose another password, which signs devices out.
	request.CurrentProof, request.CurrentRecovery = testProof(2), true
	if w := c.post(c.app.handleVaultCredentialChange, token, request); w.Code != http.StatusBadRequest {
		t.Fatalf("rewrap with the recovery key = %d", w.Code)
	}
}

func TestAnEncryptedVaultKeepsVylkPasswordOnlyWhenRewrapped(t *testing.T) {
	c := newPasswordClient(t)
	encryptTestVault(t, c.app.db, store.VaultReady, 19*1024, 2, password.Hash(bytesOf(1, 32)))
	kdf := testKDF()
	starting, err := kdf.Proof("starting")
	if err != nil {
		t.Fatal(err)
	}
	request := vaultCredentialRequest{Kind: "master", CurrentProof: testProof(1), NewProof: base64.RawURLEncoding.EncodeToString(starting),
		WrappedKey: vaultTestEnvelope(), KDFSalt: kdf.Salt, KDFMemoryKiB: kdf.MemoryKiB, KDFIterations: kdf.Iterations}
	w := c.post(c.app.handleVaultCredentialChange, c.session(), request)
	if w.Code != http.StatusBadRequest || !strings.Contains(w.Body.String(), "starting_password_reused") {
		t.Fatalf("choosing VYLK_PASSWORD = %d: %s", w.Code, w.Body.String())
	}
	request.Rewrap = true
	if w := c.post(c.app.handleVaultCredentialChange, c.session(), request); w.Code != http.StatusOK {
		t.Fatalf("rewrapping it = %d: %s", w.Code, w.Body.String())
	}
	change := passwordChange(testProof(5))
	change.CurrentProof = request.NewProof
	if w := c.post(c.app.handlePasswordChange, c.session(), change); w.Code != http.StatusConflict {
		t.Fatalf("changing it as if encryption were off = %d: %s", w.Code, w.Body.String())
	}
}

func TestADemoNeverAsksForAnotherPassword(t *testing.T) {
	c := newPasswordClient(t)
	c.app.disableVaultChanges = true
	if w := c.login(map[string]string{"password": "starting"}); !strings.Contains(w.Body.String(), `"starting_password":false`) {
		t.Fatalf("sign-in = %s", w.Body.String())
	}
}

func TestAnEncryptedVaultStillOpenedByVylkPasswordIsReported(t *testing.T) {
	c := newPasswordClient(t)
	kdf := testKDF()
	kdf.MemoryKiB, kdf.Iterations = 19*1024, 2
	proof, err := kdf.Proof("starting")
	if err != nil {
		t.Fatal(err)
	}
	encryptTestVault(t, c.app.db, store.VaultReady, kdf.MemoryKiB, kdf.Iterations, password.Hash(proof))
	check := vaultTestRequest(t, http.MethodGet, "/", nil, c.app.handleCheck)
	if !strings.Contains(check.Body.String(), `"starting_password":true`) {
		t.Fatalf("check = %s", check.Body.String())
	}
}

func resetTestDatabase(t *testing.T) (path string, db *sql.DB) {
	t.Helper()
	path = filepath.Join(t.TempDir(), "vylk.db")
	db, err := openDB(path)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close() })
	if err := initDB(db); err != nil {
		t.Fatal(err)
	}
	return path, db
}

func runReset(path, answer string, typed ...string) (string, error) {
	var out bytes.Buffer
	err := resetPassword(path, strings.NewReader(answer), &out, func() (string, error) {
		if len(typed) == 0 {
			return "", errors.New("asked for another password")
		}
		next := typed[0]
		typed = typed[1:]
		return next, nil
	})
	return out.String(), err
}

func TestResetPasswordSetsANewOneAndSignsOutEveryDevice(t *testing.T) {
	path, db := resetTestDatabase(t)
	if err := upsertNote(db, "note-a", "Title", "note-a.md", ""); err != nil {
		t.Fatal(err)
	}
	c := passwordClient{t, &app{db: db, password: "starting", sessions: auth.NewSessionStore(db), rl: testLimiter(t, db)}}
	token := c.session()
	const chosen = "purple otter lamp"
	for name, attempt := range map[string]func() (string, error){
		"declined":   func() (string, error) { return runReset(path, "\n", chosen, chosen) },
		"no answer":  func() (string, error) { return runReset(path, "", chosen, chosen) },
		"too short":  func() (string, error) { return runReset(path, "y\n", "short", "short") },
		"too common": func() (string, error) { return runReset(path, "y\n", "passwordpassword", "passwordpassword") },
		"mistyped":   func() (string, error) { return runReset(path, "y\n", chosen, chosen+"s") },
	} {
		if out, err := attempt(); err == nil {
			t.Errorf("%s: accepted: %s", name, out)
		}
	}
	if current, err := store.GetSignIn(db); err != nil || current.Chosen != nil || !c.app.sessions.Valid(token) {
		t.Fatalf("a refused reset changed something: %+v, %v", current, err)
	}
	out, err := runReset(path, "y\n", chosen, chosen)
	if err != nil || !strings.Contains(out, "Database: "+path) || !strings.Contains(out, "Notes: 1\n") {
		t.Fatalf("reset = %v: %s", err, out)
	}
	if !strings.Contains(out, "before you turn on encryption, change it once more in Vylk") {
		t.Fatalf("no advice for encryption: %s", out)
	}
	if strings.Contains(out, chosen) {
		t.Fatalf("the password was shown: %s", out)
	}
	if c.app.sessions.Valid(token) {
		t.Fatal("a device stayed signed in")
	}
	current, err := store.GetSignIn(db)
	if err != nil {
		t.Fatal(err)
	}
	proof, err := current.Chosen.Proof(chosen)
	if err != nil {
		t.Fatal(err)
	}
	if w := c.login(map[string]string{"proof": base64.RawURLEncoding.EncodeToString(proof)}); w.Code != http.StatusOK {
		t.Fatalf("sign-in with the new password = %d", w.Code)
	}
	if w := c.login(map[string]string{"password": "starting"}); w.Code != http.StatusUnauthorized {
		t.Fatalf("sign-in with VYLK_PASSWORD = %d", w.Code)
	}
}

func TestResetPasswordRefusesEncryptedNotes(t *testing.T) {
	for mode, advice := range map[string]string{
		store.VaultPreparing: "finish the setup", store.VaultCleaning: "recovery key", store.VaultReady: "recovery key",
	} {
		path, db := resetTestDatabase(t)
		encryptTestVault(t, db, mode, password.MemoryKiB, password.Iterations, password.Hash(bytesOf(1, 32)))
		if out, err := runReset(path, "y\n", "purple otter lamp", "purple otter lamp"); err == nil || !strings.Contains(err.Error(), advice) || out != "" {
			t.Errorf("%s: reset = %v: %s", mode, err, out)
		}
		config, err := store.GetVaultConfig(db)
		if err != nil || !bytes.Equal(config.AuthHash, password.Hash(bytesOf(1, 32))) {
			t.Errorf("%s: the password changed: %v", mode, err)
		}
	}
}

func TestResetPasswordNeverCreatesADatabase(t *testing.T) {
	directory := t.TempDir()
	path := filepath.Join(directory, "vylk.db")
	if _, err := runReset(path, "y\n", "purple otter lamp", "purple otter lamp"); err == nil || !strings.Contains(err.Error(), path) || !strings.Contains(err.Error(), "VYLK_DB") {
		t.Fatalf("reset without a database = %v", err)
	}
	if files, _ := filepath.Glob(filepath.Join(directory, "*")); len(files) != 0 {
		t.Fatalf("created %v", files)
	}
	other, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := other.Exec("CREATE TABLE other (id INTEGER)"); err != nil {
		t.Fatal(err)
	}
	other.Close()
	if _, err := runReset(path, "y\n", "purple otter lamp", "purple otter lamp"); err == nil || !strings.Contains(err.Error(), "not a Vylk database") {
		t.Fatalf("reset of another program's database = %v", err)
	}
}
