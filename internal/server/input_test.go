package server

import (
	"bytes"
	"encoding/json"
	"image"
	"image/jpeg"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"

	"vylk/internal/asset"
	"vylk/internal/auth"
	"vylk/internal/store"
)

func TestRouteInputCoverage(t *testing.T) {
	c := newInputClient(t)
	c.push(createAsset(testAssetID, 1))
	c.upload(0, "x")
	routes := registeredRoutes(t)
	// Even handlers with no parameters must reject ambiguous query strings.
	for _, pattern := range []string{
		"POST /api/login",
		"GET /api/vault/bootstrap",
		"POST /api/password",
		"GET /api/password/common",
		"POST /api/vault/keys",
		"POST /api/vault/clear-browser",
		"POST /api/vault/credentials",
		"POST /api/vault/setup/verify-password",
		"POST /api/vault/migration/start",
		"GET /api/vault/migration/status",
		"GET /api/vault/migration/next",
		"POST /api/vault/migration/stage",
		"GET /api/vault/migration/staged/{id}",
		"POST /api/vault/migration/verify",
		"POST /api/vault/migration/commit",
		"GET /api/vault/migration/assets/next",
		"POST /api/vault/migration/assets",
		"GET /manifest.json",
		"GET /licenses",
		"POST /api/logout",
		"GET /api/check",
		"GET /api/devices",
		"DELETE /api/devices/{id}",
		"GET /api/notes",
		"GET /api/sync",
		"GET /api/sync/notes",
		"POST /api/sync/push",
		"GET /api/events",
		"GET /api/notes/{id}",
		"POST /api/notes",
		"DELETE /api/notes/{id}",
		"GET /api/device-state",
		"PUT /api/device-state",
		"GET /api/tag-settings",
		"PUT /api/tag-settings/{id}",
		"DELETE /api/tag-settings/{id}",
		"GET /api/assets",
		"GET /api/assets/room",
		"GET /api/assets/bucket",
		"GET /api/assets/{id}/meta",
		"HEAD /api/assets/{id}/upload",
		"PATCH /api/assets/{id}/upload",
		"POST /api/assets/{id}/parts",
		"POST /api/assets/{id}/parts/sign",
		"GET /api/assets/{id}",
		"DELETE /api/assets/{id}",
		"POST /api/assets/{id}/restore",
		"POST /api/assets/{id}/copy",
		"DELETE /api/assets/{id}/copy",
		"POST /api/assets/{id}/copy/commit",
		"DELETE /api/assets/archived",
		"GET /api/assets/{id}/thumb",
		"PUT /api/assets/{id}/thumb",
		"GET /api/prefs",
		"PATCH /api/prefs",
		"POST /api/link-preview",
		"GET /api/ai/capabilities",
		"GET /api/ai/configurations",
		"POST /api/ai/configurations",
		"POST /api/ai/configurations/test",
		"PUT /api/ai/configurations/{id}",
		"DELETE /api/ai/configurations/{id}",
		"POST /api/ai/configurations/{id}/{action}",
		"GET /api/ai/agents",
		"POST /api/ai/agents",
		"PUT /api/ai/agents/{id}",
		"DELETE /api/ai/agents/{id}",
		"POST /api/ai/sessions",
		"DELETE /api/ai/sessions/{id}",
		"GET /api/ai/sessions/{id}",
		"POST /api/ai/sessions/{id}/{action}",
		"GET /assets/{id}",
		"GET /",
	} {
		if !routes[pattern] {
			t.Errorf("stale input case for %s", pattern)
		}
		delete(routes, pattern)
		id := testAssetID
		if strings.Contains(pattern, "/api/ai/") {
			id = strings.Repeat("a", 32)
		}
		target := strings.NewReplacer("{id}", id, "{action}", "plan").Replace(pattern)
		c.reject(t, target+"?limit=1&limit=2", "", "", 400, "invalid_query")
		method, _, _ := strings.Cut(pattern, " ")
		switch {
		case method == "GET" || method == "HEAD" || method == "DELETE":
			c.reject(t, target, "x", "", 413, "unexpected_body")
		case pattern == "PATCH /api/assets/{id}/upload":
			c.reject(t, target, "x", "", 400, "invalid_upload_offset")
		case pattern == "PUT /api/assets/{id}/thumb":
			c.reject(t, target, "x", "", 400, "invalid_thumbnail")
		case pattern == "POST /api/vault/migration/assets":
			// This endpoint also requires a migration in progress.
			migration := newAssetClient(t, 1<<20)
			if w := migration.startEncryption(); w.Code != 200 {
				t.Fatal(w.Body.String())
			}
			migration.reject(t, target, `{"extra":1}`, "", 400, "invalid_request")
		default:
			c.reject(t, target, `{"extra":1}`, "", 400, "invalid_request")
		}
	}
	for pattern := range routes {
		t.Errorf("missing request test for %s", pattern)
	}
}

func (c *assetClient) reject(t *testing.T, target, body, headers string, status int, code string) {
	t.Helper()
	changes := func() int64 {
		var n int64
		if err := c.app.db.QueryRow("SELECT total_changes()").Scan(&n); err != nil {
			t.Fatal(err)
		}
		return n
	}
	method, path, _ := strings.Cut(target, " ")
	r := httptest.NewRequest(method, path, strings.NewReader(body))
	r.AddCookie(&http.Cookie{Name: "session", Value: c.token})
	if c.encrypted {
		r.Header.Set("X-Vylk-Vault-Protocol", "1")
	}
	for line := range strings.SplitSeq(headers, "\n") {
		if name, value, ok := strings.Cut(line, ":"); ok {
			r.Header.Add(name, value)
		}
	}
	before := changes()
	w := httptest.NewRecorder()
	c.handler.ServeHTTP(w, r)
	var result struct{ Code string }
	if json.Unmarshal(w.Body.Bytes(), &result) != nil || w.Code != status || result.Code != code {
		t.Errorf("%.120s expected %d %s, got %d %.160s", target, status, code, w.Code, w.Body.String())
	}
	if changes() != before {
		t.Errorf("%s changed storage", target)
	}
}

func newInputClient(t *testing.T) *assetClient {
	t.Helper()
	c := newAssetClient(t, 1<<20)
	c.app.db.SetMaxOpenConns(1)
	p, err := store.GetPrefs(c.app.db)
	if err != nil {
		t.Fatal(err)
	}
	p.AIEnabled, p.LinkPreviews = true, true
	if err := store.SavePrefs(c.app.db, p, nil); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if c.app.ai != nil {
			c.app.ai.Stop()
		}
	})
	return c
}

func TestInvalidRequestInputs(t *testing.T) {
	c := newInputClient(t)
	const file = "/api/assets/" + testAssetID
	const push = `{"device_id":"d","operations":[{"op_id":"a","client_sequence":1,`
	const session = "POST /api/ai/sessions/00000000000000000000000000000000/"
	const create = push + `"type":"asset.create","note_id":"__assets__","asset":{"id":"` + testAssetID + `",`
	const config = `{"name":"x","url":"http://localhost:65536","model":"x"}`
	const envelope = `{"v":1,"nonce":"AAAAAAAAAAAAAAAA","ciphertext":"AAAAAAAAAAAAAAAAAAAAAA"}`
	for i, tc := range []struct {
		target, body, header string
		status               int
		code                 string
	}{
		{"POST /api/notes", `{"content":"a","\u0063ontent":"b"}`, "", 400, "invalid_request"},
		{"POST /api/notes", `{"content":"a","Content":"b"}`, "", 400, "invalid_request"},
		{"POST /api/notes", `{"content":null}`, "", 400, "invalid_request"},
		{"POST /api/notes", `null`, "", 400, "invalid_request"},
		{"POST /api/notes", `{}`, "Content-Type:text/html", 415, "unsupported_media_type"},
		{"POST /api/notes", `{}`, "Content-Type:application/json; charset=iso-8859-1", 415, "unsupported_media_type"},
		{"POST /api/notes", `{"id":"n","base_revision":-1}`, "", 400, "invalid_note_revision"},
		{"POST /api/notes", `{"base_revision":2}`, "", 400, "invalid_note_revision"},
		{"GET /api/notes/bad%2Fid", "", "", 400, "invalid_note_id"},
		{"DELETE /api/notes/bad!id?base_revision=2", "", "", 400, "invalid_note_id"},
		{"GET /api/notes?cursor=oops", "", "", 400, "invalid_cursor"},
		{"GET /api/notes?limit=1&cursor=YmFkAGlk", "", "", 400, "invalid_cursor"},
		{"GET /api/notes?limit=%2B1", "", "", 400, "invalid_page_limit"},
		{"GET /api/sync?since=%2B1", "", "", 400, "invalid_sync_sequence"},
		{"GET /api/sync?since=%zz", "", "", 400, "invalid_query"},
		{"GET /api/sync?limit=", "", "", 400, "invalid_page_limit"},
		{"GET /api/sync/notes?ids=" + strings.Repeat(",", 30), "", "", 400, "too_many_note_ids"},
		{"GET /api/assets?since=-1", "", "", 400, "invalid_sequence"},
		{"GET /api/assets?limit=", "", "", 400, "invalid_limit"},
		{"GET /api/assets/room?size=%2B1", "", "", 400, "invalid_size"},
		{"GET " + file + "?direct=" + strings.Repeat("x", 129), "", "", 400, "invalid_query"},
		{"GET /api/check", "x", "", 413, "unexpected_body"},
		{"POST /api/vault/clear-browser?only=no", "", "X-Vylk-Vault-Protocol:1", 400, "invalid_query"},
		{"GET /api/notes", "", "If-None-Match:bad", 400, "invalid_header"},
		{"GET " + file, "", "If-Range:bad", 400, "invalid_header"},
		{"GET " + file, "", "Range:" + strings.Repeat("x", 4097), 400, "invalid_header"},
		{"POST /api/login", `{"password":"secret","proof":"ignored"}`, "", 400, "invalid_request"},
		{"POST /api/sync/push", `{"device_id":"d","operations":[]}`, "X-Vylk-Instance-ID:a\nX-Vylk-Instance-ID:b", 400, "invalid_header"},
		{"GET /api/notes", "", "X-Vylk-Vault-Protocol:1\nX-Vylk-Vault-Protocol:1", 400, "invalid_header"},
		{"PATCH /api/prefs", `{}`, "If-Match:\"1", 400, "invalid_preferences_revision"},
		{"PATCH /api/prefs", `{}`, "If-Match:1\nIf-Match:2", 400, "invalid_header"},
		{"PATCH /api/prefs", `{"keyboardShortcuts":{"app.test":{"steps":[{"key":"a","modifiers":["Mod,Shift"]}]}}}`, "", 400, "invalid_preferences"},
		{"PATCH /api/prefs", `{"accentColor":"red"}`, "", 400, "invalid_preferences"},
		{"PATCH /api/prefs", `{"fontFamily":"a;bad"}`, "", 400, "invalid_preferences"},
		{"PATCH /api/prefs", `{"theme":"a b"}`, "", 400, "invalid_preferences"},
		{"PATCH /api/prefs", `{"statusDisplay":"bad"}`, "", 400, "invalid_preferences"},
		{"PUT /api/tag-settings/a", `{"name":"a","color":"red"}`, "If-None-Match:*\nIf-Match:1", 400, "invalid_tag_setting_revision"},
		{"PUT /api/tag-settings/a", `{"name":"a","color":"red","epoch":1}`, "", 400, "invalid_tag_setting"},
		{"POST /api/sync/push", push + `"type":"note.save","note_id":"n","base_revision":-1}]}`, "", 400, "invalid_sync_operation"},
		{"POST /api/sync/push", push + `"type":"prefs.save","prefs":{"_sync_patch":{"autoSave":"x"}}}]}`, "", 400, "invalid_sync_operation"},
		{"POST /api/sync/push", push + `"type":"prefs.save","prefs":{"_sync_base":{"bad":true}}}]}`, "", 400, "invalid_sync_operation"},
		{"POST /api/link-preview", `{"url":" https://example.com:65536/"}`, "", 400, "invalid_address"},
		{"POST /api/ai/configurations", config, "", 400, "ai_request_failed"},
		{"POST /api/ai/agents", `{"name":"ask","prompt":"a","revision":-1}`, "", 400, "invalid_ai_agent"},
		{"GET /api/ai/sessions/a?wait=1", "", "", 400, "invalid_query"},
		{"GET /api/ai/sessions/a?job=", "", "", 400, "invalid_query"},
		{"POST /api/ai/sessions/00000000000000000000000000000000/plan", `{"version":0,"agent_id":"bad!"}`, "", 400, "ai_request_failed"},
		{"GET /api/vault/migration/next?after=bad!", "", "", 400, "invalid_note_id"},
		{"GET /api/vault/migration/staged/bad!", "", "", 400, "invalid_note_id"},
		{"POST /api/vault/migration/verify", `{"id":"a","body_hash":"` + strings.Repeat("z", 64) + `"}`, "", 400, "invalid_verification"},
		{"POST /api/vault/migration/start", `{"auth_proof":"a","recovery_proof":"a"}`, "", 400, "invalid_vault_setup"},
		{"POST /api/vault/credentials", `{"kind":"master","new_proof":"` + testProof(1) + `","wrapped_key":` + envelope + `}`, "", 400, "invalid_vault_credentials"},
		{"POST /api/vault/migration/stage", `{"id":"a","revision":1,"body":` + envelope + `,"summary":{"extra":1,` + envelope[1:] + `}`, "", 400, "invalid_encrypted_note"},
		{"DELETE /api/assets/bad/copy", "", "", 400, "invalid_asset_id"},
		{"POST " + file + "/copy/commit", `{"copy":"x","sequence":1,"meta":` + envelope + `}`, "", 409, "asset_copy_not_ready"},
		{"POST " + file + "/parts/sign", `{"start":-1,"sha256":"` + strings.Repeat("a", 64) + `"}`, "", 400, "invalid_part"},
		{"PATCH " + file + "/upload", "x", "Upload-Offset:+1", 400, "invalid_upload_offset"},
		{"PATCH " + file + "/upload", "x", "Upload-Offset:1\nUpload-Offset:2", 400, "invalid_header"},
		{"PATCH " + file + "/upload", "x", "Upload-SHA256:x\nUpload-SHA256:y", 400, "invalid_header"},
		{"POST /api/logout", strings.Repeat(" ", 63) + "{}", "", 413, "request_too_large"},
		{"POST /api/logout", "{}", "Content-Type:text/plain", 415, "unsupported_media_type"},
		{"GET /%01", "", "", 400, "invalid_path"},
		{"GET /api/check?" + strings.Repeat("a", 8193), "", "", 400, "invalid_query"},
		{"GET /api/check", "", "X-Vylk-Instance-ID:abc", 400, "invalid_header"},
		{"GET /api/check", "", "X-Vylk-Vault-Protocol:-1", 400, "invalid_header"},
		{"POST /api/sync/push", `{"device_id":"d","operations":[` + strings.Repeat("{},", 100) + `{}]}`, "", 400, "invalid_request"},
		{"POST /api/sync/push", `{"device_id":"d","operations":[{"op_id":"a","client_sequence":9223372036854775807,"type":"noop"}]}`, "", 400, "invalid_sync_operation"},
		{"POST /api/sync/push", push + `"type":"noop","note_id":"bad!"}]}`, "", 400, "invalid_sync_operation"},
		{"POST /api/sync/push", push + `"type":"noop","pinned":true}]}`, "", 400, "invalid_sync_operation"},
		{"POST /api/sync/push", push + `"type":"noop","delete_assets":true}]}`, "", 400, "invalid_sync_operation"},
		{"POST /api/sync/push", create + `"meta":{"name":"x"}}}]}`, "", 400, "invalid_sync_operation"},
		{"POST /api/sync/push", create + `"size":1,"meta":{"name":"x","thumbhash":"="}}}]}`, "", 400, "invalid_sync_operation"},
		{"POST /api/sync/push", create + `"size":1,"meta":{"name":"x","size":2}}}]}`, "", 400, "invalid_sync_operation"},
		{"POST /api/sync/push", create + `"size":1,"meta":{"name":"x","mime":"invalid"}}}]}`, "", 400, "invalid_sync_operation"},
		{"POST /api/sync/push", create + `"size":1,"meta":{"name":"x","duration":1,"frame":2}}}]}`, "", 400, "invalid_sync_operation"},
		{"POST /api/sync/push", create + `"size":1,"meta":{"name":"x","former":[""]}}}]}`, "", 400, "invalid_sync_operation"},
		{"GET /api/ai/sessions/00000000000000000000000000000000", "", "", 404, "ai_request_failed"},
		{"PUT /api/ai/configurations/00000000000000000000000000000000", `{"revision":1,"name":"a","model":"m","url":"https://example.com"}`, "", 404, "ai_request_failed"},
		{"GET /api/ai/sessions/x", "", "", 400, "ai_request_failed"},
		{"PUT /api/ai/configurations/x", `{"revision":1}`, "", 400, "ai_request_failed"},
		{session + "context", `{"version":9223372036854775807,"text":"","scope":"none"}`, "", 400, "ai_request_failed"},
		{session + "plan", `{"version":-1}`, "", 400, "ai_request_failed"},
		{session + "start", `{"version":0,"prompt":"x"}`, "", 400, "invalid_request"},
		{session + "unknown", `{}`, "", 400, "ai_request_failed"},
		{session + "configuration", `{"version":0,"configuration_id":"!"}`, "", 400, "ai_request_failed"},
		{"POST /api/logout", `{"x":1}`, "", 400, "invalid_request"},
	} {
		name := strconv.Itoa(i) + " " + strings.SplitN(tc.target, "?", 2)[0] + " " + tc.code
		if !t.Run(name, func(t *testing.T) { c.reject(t, tc.target, tc.body, tc.header, tc.status, tc.code) }) {
			c = newInputClient(t)
		}
	}
}

func TestInvalidContextDoesNotStartAI(t *testing.T) {
	c := newInputClient(t)
	for _, body := range []string{`{"note_id":"n","text":null,"scope":"none"}`, `{"note_id":"n","scope":"note"}`, `{"note_id":"n","text":"x","scope":"none"}`} {
		c.reject(t, "POST /api/ai/sessions", body, "", 400, "ai_request_failed")
		if c.app.ai != nil {
			t.Fatal("invalid sharing context reached provider selection")
		}
	}
}

func TestInvalidFileInputs(t *testing.T) {
	c := newAssetClient(t, 1<<20)
	c.push(createAsset(testAssetID, 1))
	const file = "/api/assets/" + testAssetID
	if w := c.do("GET", "/api/assets?since=", "", nil); w.Code != 200 {
		t.Error("documented initial file listing", w.Body.String())
	}
	c.reject(t, "PATCH "+file+"/upload", "xx", "Upload-Offset:0\nUpload-SHA256:"+hexSHA256("xx"), 413, "upload_too_large")
	c.reject(t, "PATCH "+file+"/upload", "x", "Upload-Offset:0\nUpload-SHA256:"+hexSHA256("y"), 400, "upload_damaged")
	c.reject(t, "PATCH "+file+"/upload", "x", "Upload-Offset:0\nUpload-SHA256:"+hexSHA256("x")+"\nContent-Type:text/plain", 415, "unsupported_media_type")
	c.upload(0, "x")
	c.reject(t, "PATCH "+file+"/upload", "x", "Upload-Offset:2\nUpload-SHA256:"+hexSHA256("x"), 409, "upload_offset_mismatch")
	c.reject(t, "PATCH "+file+"/upload", "xx", "Upload-Offset:0\nUpload-SHA256:"+hexSHA256("xx"), 413, "upload_too_large")
	c.reject(t, "PUT "+file+"/thumb", jpegThumb, "Content-Type:image/png", 415, "unsupported_media_type")
	c.reject(t, "PUT "+file+"/thumb", "\xff\xd8\xffnot a jpeg", "Content-Type:image/jpeg", 400, "invalid_thumbnail")
	var large bytes.Buffer
	if err := jpeg.Encode(&large, image.NewGray(image.Rect(0, 0, 1025, 1)), nil); err != nil {
		t.Fatal(err)
	}
	c.reject(t, "PUT "+file+"/thumb", large.String(), "Content-Type:image/jpeg", 400, "invalid_thumbnail")
	if row, err := store.GetAsset(c.app.db, testAssetID); err != nil || row.Thumb {
		t.Fatal("stored invalid thumbnail", err)
	}
}

func TestMigrationInput(t *testing.T) {
	c := newInputClient(t)
	c.push(createAsset(testAssetID, 1))
	c.upload(0, "x")
	if w := c.startEncryption(); w.Code != 200 {
		t.Fatal(w.Body.String())
	}
	const target = "POST /api/vault/migration/assets"
	file := `{"id":"` + testAssetID + `","meta":` + string(vaultTestEnvelope()) + `}`
	c.reject(t, target, `{"files":[`+file+","+file+`]}`, "", 400, "invalid_encrypted_asset")
	c.reject(t, target, `{"files":[`+strings.Replace(file, testAssetID, strings.Repeat("a", 26), 1)+`]}`, "", 404, "asset_not_found")
	c.reject(t, target, `{"files":[`+strings.Replace(file, "AAAAAAAAAAAAAAAA", "AA", 1)+`]}`, "", 400, "invalid_encrypted_asset")
	if w := c.do("POST", "/api/vault/migration/assets", `{"files":[`+file+`]}`, map[string]string{"Content-Type": "text/plain;charset=UTF-8", "X-Vylk-Vault-Protocol": "1"}); w.Code != 200 {
		t.Fatal(w.Body.String())
	}
	if w := c.do("POST", "/api/vault/migration/commit", "{}", nil); w.Code != 200 {
		t.Fatal(w.Body.String())
	}
	c.signInToVault()
	const thumb = "PUT /api/assets/" + testAssetID + "/thumb"
	c.reject(t, thumb, asset.Magic, "Content-Type:application/octet-stream", 400, "invalid_thumbnail")
	c.reject(t, thumb, jpegThumb, "Content-Type:image/jpeg", 415, "unsupported_media_type")
	c.reject(t, thumb, jpegThumb, "Content-Type:application/octet-stream", 400, "invalid_thumbnail")
	c.reject(t, "POST /api/sync/push", `{"device_id":"d","operations":[{"op_id":"a","client_sequence":1,"type":"note.delete","note_id":"a","base_revision":1,"epoch":-1}]}`, "", 400, "invalid_encrypted_operation")
}

// What people write, and what browsers and proxies add, must not cost a note or the page.
func TestUnusualInputIsAccepted(t *testing.T) {
	c := newInputClient(t)
	limiter, err := auth.NewRateLimiter(c.app.db, true)
	if err != nil {
		t.Fatal(err)
	}
	c.app.rl = limiter
	save := func(id, title, content string) string {
		return `{"device_id":"` + id + `","operations":[{"op_id":"` + id + `","client_sequence":1,"type":"note.save","note_id":"` + id + `","base_revision":0,"title":"` + title + `","content":"` + content + `"}]}`
	}
	for name, tc := range map[string]struct{ method, path, body, header, value string }{
		"half an emoji":            {"POST", "/api/sync/push", save("a", `a \ud83d`, `b \ud83d`), "", ""},
		"tab in a title":           {"POST", "/api/sync/push", save("b", `a\tb`, "c"), "", ""},
		"control in a file name":   {"POST", "/api/sync/push", `{"device_id":"c","operations":[{"op_id":"c","client_sequence":1,"type":"asset.create","note_id":"__assets__","asset":{"id":"` + testAssetID + `","size":1,"meta":{"name":"Icon\r"}}}]}`, "", ""},
		"old panel size":           {"PUT", "/api/device-state", `{"noteLayout":"tiles","panelRatio":null,"aiPanelWidth":9000,"syncMode":"manual"}`, "", ""},
		"session of another app":   {"GET", "/api/check", "", "Cookie", "session=" + c.token + "; session=other"},
		"many cookies":             {"GET", "/api/check", "", "Cookie", "session=" + c.token + "; x=" + strings.Repeat("x", 20000)},
		"empty list item":          {"GET", "/api/check", "", "Accept-Encoding", "gzip, , br;q=7"},
		"two schemes":              {"GET", "/api/check", "", "X-Forwarded-Proto", "https, http"},
		"address with a port":      {"GET", "/api/check", "", "X-Forwarded-For", "203.0.113.7:4711"},
		"address nobody can parse": {"GET", "/api/check", "", "X-Forwarded-For", "unknown"},
	} {
		t.Run(name, func(t *testing.T) {
			r := httptest.NewRequest(tc.method, tc.path, strings.NewReader(tc.body))
			if tc.header != "Cookie" {
				r.AddCookie(&http.Cookie{Name: "session", Value: c.token})
			}
			if tc.header != "" {
				r.Header.Set(tc.header, tc.value)
			}
			w := httptest.NewRecorder()
			c.handler.ServeHTTP(w, r)
			if w.Code != 200 {
				t.Fatal(w.Code, w.Body.String())
			}
		})
	}
	r := httptest.NewRequest("POST", "/api/vault/clear-browser", strings.NewReader(""))
	r.ContentLength = -1 // As a proxy sends it.
	r.Header.Set("X-Vylk-Vault-Protocol", "1")
	w := httptest.NewRecorder()
	if c.handler.ServeHTTP(w, r); w.Code >= 400 {
		t.Error("empty body of unknown length", w.Code, w.Body.String())
	}
	if w := c.do("GET", "/api/notes/a", "", nil); !strings.Contains(w.Body.String(), "a \uFFFD") || !strings.Contains(w.Body.String(), "b \uFFFD") {
		t.Error("half an emoji was not replaced", w.Body.String())
	}
	if w := c.do("GET", "/api/device-state", "", nil); strings.TrimSpace(w.Body.String()) != `{"syncMode":"manual"}` {
		t.Error("layout", w.Body.String())
	}
}
