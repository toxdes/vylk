package server

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"reflect"
	"regexp"
	"strings"
	"testing"

	"vylk/internal/auth"
	"vylk/internal/web"
)

type tagSettingsClient struct {
	t       *testing.T
	handler http.Handler
	token   string
	vault   bool
}

func newTagSettingsClient(t *testing.T, encrypted bool) *tagSettingsClient {
	t.Helper()
	db := testDatabase(t)
	if encrypted {
		if _, err := db.Exec(`INSERT INTO vault_config (id, mode, vault_id, kdf_salt, kdf_memory_kib, kdf_iterations,
			auth_hash, recovery_hash, wrapped_key, wrapped_recovery_key, epoch)
			VALUES (1, 'encrypted', 'vault', 'salt', 19456, 2, x'01', x'02', '{}', '{}', 3)`); err != nil {
			t.Fatal(err)
		}
	}
	sessions := auth.NewSessionStore(db)
	token, err := sessions.CreateDevice("", "Test browser")
	if err != nil {
		t.Fatal(err)
	}
	assets, err := web.New(web.DefaultName)
	if err != nil {
		t.Fatal(err)
	}
	a := &app{db: db, sessions: sessions, password: "secret"}
	return &tagSettingsClient{t: t, handler: newHandler(a, assets, 0), token: token, vault: encrypted}
}

func (c *tagSettingsClient) do(method, path, body, ifMatch string) *httptest.ResponseRecorder {
	c.t.Helper()
	request := httptest.NewRequest(method, path, strings.NewReader(body))
	request.AddCookie(&http.Cookie{Name: "session", Value: c.token})
	request.Header.Set("Content-Type", "application/json")
	if c.vault {
		request.Header.Set("X-Vylk-Vault-Protocol", "1")
	}
	switch ifMatch {
	case "":
	case "new":
		request.Header.Set("If-None-Match", "*")
	default:
		request.Header.Set("If-Match", ifMatch)
	}
	response := httptest.NewRecorder()
	c.handler.ServeHTTP(response, request)
	return response
}

func (c *tagSettingsClient) list() []map[string]any {
	c.t.Helper()
	response := c.do(http.MethodGet, "/api/tag-settings", "", "")
	if response.Code != http.StatusOK {
		c.t.Fatalf("list = %d: %s", response.Code, response.Body.String())
	}
	var body struct {
		Tags []map[string]any `json:"tags"`
	}
	if err := json.Unmarshal(response.Body.Bytes(), &body); err != nil {
		c.t.Fatal(err)
	}
	return body.Tags
}

func TestTagSettingsRoundTripInPlainVaults(t *testing.T) {
	client := newTagSettingsClient(t, false)
	created := client.do(http.MethodPut, "/api/tag-settings/tag-1", `{"name":"work","color":"blue"}`, "new")
	if created.Code != http.StatusOK || !strings.Contains(created.Body.String(), `"revision":1`) {
		t.Fatalf("create = %d: %s", created.Code, created.Body.String())
	}
	// A second create of the same id is a conflict, not a silent overwrite.
	if response := client.do(http.MethodPut, "/api/tag-settings/tag-1", `{"name":"work","color":"red"}`, "new"); response.Code != http.StatusConflict {
		t.Fatalf("duplicate create = %d", response.Code)
	}
	updated := client.do(http.MethodPut, "/api/tag-settings/tag-1", `{"name":"work","color":"green"}`, "1")
	if updated.Code != http.StatusOK || !strings.Contains(updated.Body.String(), `"revision":2`) {
		t.Fatalf("update = %d: %s", updated.Code, updated.Body.String())
	}
	tags := client.list()
	if len(tags) != 1 || tags[0]["name"] != "work" || tags[0]["color"] != "green" {
		t.Fatalf("list = %#v", tags)
	}
	if response := client.do(http.MethodDelete, "/api/tag-settings/tag-1", "", "1"); response.Code != http.StatusConflict {
		t.Fatalf("stale delete = %d", response.Code)
	}
	if response := client.do(http.MethodDelete, "/api/tag-settings/tag-1", "", "2"); response.Code != http.StatusNoContent {
		t.Fatalf("delete = %d", response.Code)
	}
	if len(client.list()) != 0 {
		t.Fatal("deleted tag setting is still listed")
	}
}

func TestTagSettingsKeepTheTagBarPosition(t *testing.T) {
	client := newTagSettingsClient(t, false)
	for _, put := range []struct{ id, body string }{
		{"tag-1", `{"name":"never","color":"blue"}`},
		{"tag-2", `{"name":"hidden","color":"blue","bar":0}`},
		{"tag-3", `{"name":"shown","color":"blue","bar":2}`},
	} {
		if response := client.do(http.MethodPut, "/api/tag-settings/"+put.id, put.body, "new"); response.Code != http.StatusOK {
			t.Fatalf("PUT %s = %d: %s", put.body, response.Code, response.Body.String())
		}
	}
	bars := map[string]any{}
	for _, tag := range client.list() {
		bars[tag["name"].(string)] = tag["bar"]
	}
	// Unarranged, hidden and shown stay distinct: absent, 0 and the position.
	if want := map[string]any{"never": nil, "hidden": 0.0, "shown": 2.0}; !reflect.DeepEqual(bars, want) {
		t.Fatalf("bars = %#v, want %#v", bars, want)
	}
}

func TestTagSettingsStoreRetiredColoursAsTheirSuccessor(t *testing.T) {
	client := newTagSettingsClient(t, false)
	// Clients running older code may still send purple.
	if response := client.do(http.MethodPut, "/api/tag-settings/tag-1", `{"name":"work","color":"purple"}`, "new"); response.Code != http.StatusOK {
		t.Fatalf("purple = %d: %s", response.Code, response.Body.String())
	}
	if response := client.do(http.MethodPut, "/api/tag-settings/tag-2", `{"name":"home","color":"crimson"}`, "new"); response.Code != http.StatusOK {
		t.Fatalf("crimson = %d: %s", response.Code, response.Body.String())
	}
	colours := map[any]any{}
	for _, tag := range client.list() {
		colours[tag["name"]] = tag["color"]
	}
	if colours["work"] != "violet" || colours["home"] != "crimson" {
		t.Fatalf("colours = %v", colours)
	}
}

// The server allow-list mirrors the client palette; a colour missing on either side
// would be rejected on save or dropped on read.
func TestTagColoursMatchClientPalette(t *testing.T) {
	source, err := os.ReadFile(filepath.Join("..", "web", "static", "js", "ui", "tag-colors.js"))
	if err != nil {
		t.Fatal(err)
	}
	block := regexp.MustCompile(`(?s)const PALETTE = \[(.*?)\];`).FindSubmatch(source)
	if block == nil {
		t.Fatal("PALETTE not found in tag-colors.js")
	}
	client := map[string]bool{}
	for _, match := range regexp.MustCompile(`id: '([a-z]+)'`).FindAllSubmatch(block[1], -1) {
		client[string(match[1])] = true
	}
	if !reflect.DeepEqual(client, tagColors) {
		t.Fatalf("client palette %v, server allow-list %v", client, tagColors)
	}
}

func TestTagSettingsRejectInvalidInput(t *testing.T) {
	client := newTagSettingsClient(t, false)
	for _, test := range []struct{ path, body string }{
		{"/api/tag-settings/tag-1", `{"name":"work","color":"magenta"}`},
		{"/api/tag-settings/tag-1", `{"name":"a,b","color":"red"}`},
		{"/api/tag-settings/tag-1", `{"name":" padded","color":"red"}`},
		{"/api/tag-settings/tag-1", `{"name":"","color":"red"}`},
		{"/api/tag-settings/tag-1", `{"name":"work","color":"red","bar":-1}`},
		{"/api/tag-settings/tag-1", `{"name":"work","color":"red","envelope":{"v":1,"nonce":"n","ciphertext":"c"}}`},
		{"/api/tag-settings/bad%20id", `{"name":"work","color":"red"}`},
	} {
		if response := client.do(http.MethodPut, test.path, test.body, ""); response.Code != http.StatusBadRequest {
			t.Errorf("PUT %s %s = %d", test.path, test.body, response.Code)
		}
	}
}

func TestEncryptedVaultsStoreOnlySealedTagSettings(t *testing.T) {
	client := newTagSettingsClient(t, true)
	if response := client.do(http.MethodPut, "/api/tag-settings/tag-1", `{"name":"work","color":"blue"}`, ""); response.Code != http.StatusBadRequest {
		t.Fatalf("plaintext in encrypted vault = %d", response.Code)
	}
	if response := client.do(http.MethodPut, "/api/tag-settings/tag-1", `{"epoch":3,"bar":1,"envelope":{"v":1,"nonce":"AAAAAAAAAAAAAAAA","ciphertext":"AAAAAAAAAAAAAAAAAAAAAAAAAAA"}}`, ""); response.Code != http.StatusBadRequest {
		t.Fatalf("plaintext bar in encrypted vault = %d", response.Code)
	}
	sealed := `{"epoch":3,"envelope":{"v":1,"nonce":"AAAAAAAAAAAAAAAA","ciphertext":"AAAAAAAAAAAAAAAAAAAAAAAAAAA"}}`
	if response := client.do(http.MethodPut, "/api/tag-settings/tag-1", strings.Replace(sealed, `"nonce":"AAAAAAAAAAAAAAAA"`, `"nonce":"n"`, 1), ""); response.Code != http.StatusBadRequest {
		t.Fatalf("envelope no browser can open = %d", response.Code)
	}
	if response := client.do(http.MethodPut, "/api/tag-settings/tag-1", strings.Replace(sealed, `"epoch":3`, `"epoch":2`, 1), ""); response.Code != http.StatusBadRequest {
		t.Fatalf("stale epoch = %d", response.Code)
	}
	if response := client.do(http.MethodPut, "/api/tag-settings/tag-1", sealed, ""); response.Code != http.StatusOK {
		t.Fatalf("sealed = %d: %s", response.Code, response.Body.String())
	}
	tags := client.list()
	if len(tags) != 1 || tags[0]["name"] != nil || tags[0]["color"] != nil || tags[0]["envelope"] == nil {
		t.Fatalf("encrypted list = %#v", tags)
	}
}
