package server

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"vylk/internal/auth"
	notepkg "vylk/internal/note"
	"vylk/internal/store"
	"vylk/internal/web"
)

func TestLinkPreviewsAreOffUntilTurnedOnAndStayOutOfTheServersNetwork(t *testing.T) {
	reached := false
	private := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		reached = true
		w.Header().Set("Content-Type", "text/html")
		_, _ = w.Write([]byte("<title>Router admin</title>"))
	}))
	defer private.Close()
	db := testDatabase(t)
	sessions := auth.NewSessionStore(db)
	device, err := sessions.CreateDevice("", "Desktop")
	if err != nil {
		t.Fatal(err)
	}
	assets, err := web.New(web.DefaultName)
	if err != nil {
		t.Fatal(err)
	}
	handler := newHandler(&app{db: db, notesDir: t.TempDir(), sessions: sessions, password: "secret", noteCache: notepkg.NewCache()}, assets, 0)
	call := func(token, method, path, body string) (int, string) {
		t.Helper()
		request := httptest.NewRequest(method, path, strings.NewReader(body))
		request.AddCookie(&http.Cookie{Name: "session", Value: token})
		request.Header.Set("Content-Type", "application/json")
		response := httptest.NewRecorder()
		handler.ServeHTTP(response, request)
		return response.Code, response.Body.String()
	}
	expect := func(token, body string, status int, code string) {
		t.Helper()
		if got, response := call(token, http.MethodPost, "/api/link-preview", body); got != status || !strings.Contains(response, `"code":"`+code+`"`) {
			t.Fatalf("%s = %d: %s", body, got, response)
		}
	}
	address := `{"url":"` + private.URL + `"}`
	expect("", address, http.StatusUnauthorized, "authentication_required")
	expect(device, address, http.StatusForbidden, "link_previews_disabled")
	prefs, err := store.GetPrefs(db)
	if err != nil {
		t.Fatal(err)
	}
	prefs.LinkPreviews = true
	if err := store.SavePrefs(db, prefs, nil); err != nil {
		t.Fatal(err)
	}
	if status, body := call(device, http.MethodPost, "/api/link-preview", address); status != http.StatusOK || strings.TrimSpace(body) != `{"title":""}` {
		t.Fatalf("private page = %d: %s", status, body)
	}
	expect(device, `{"url":"ftp://example.com/"}`, http.StatusBadRequest, "invalid_address")
	expect(device, `{"url":"https://example.com/","extra":1}`, http.StatusBadRequest, "invalid_request")
	if reached {
		t.Fatal("reached a server on its own machine")
	}
}
