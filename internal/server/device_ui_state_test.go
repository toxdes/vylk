package server

import (
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"

	"vylk/internal/auth"
	notepkg "vylk/internal/note"
	"vylk/internal/web"
)

func TestDeviceStateIsKeptPerDevice(t *testing.T) {
	db, err := openDB(filepath.Join(t.TempDir(), "vylk.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if err := initDB(db); err != nil {
		t.Fatal(err)
	}
	sessions := auth.NewSessionStore(db)
	desktop, err := sessions.CreateDevice("", "Desktop")
	if err != nil {
		t.Fatal(err)
	}
	phone, err := sessions.CreateDevice("", "Phone")
	if err != nil {
		t.Fatal(err)
	}
	assets, err := web.New(web.DefaultName)
	if err != nil {
		t.Fatal(err)
	}
	handler := newHandler(&app{db: db, notesDir: t.TempDir(), sessions: sessions, password: "secret", noteCache: notepkg.NewCache()}, assets, 0)
	call := func(token, method, path, body string) string {
		t.Helper()
		request := httptest.NewRequest(method, path, strings.NewReader(body))
		request.AddCookie(&http.Cookie{Name: "session", Value: token})
		request.Header.Set("Content-Type", "application/json")
		response := httptest.NewRecorder()
		handler.ServeHTTP(response, request)
		if response.Code != http.StatusOK && response.Code != http.StatusNoContent {
			t.Fatalf("%s %s = %d: %s", method, path, response.Code, response.Body.String())
		}
		return strings.TrimSpace(response.Body.String())
	}

	if got := call(desktop, http.MethodGet, "/api/device-state", ""); got != "{}" {
		t.Fatalf("empty state = %s", got)
	}
	// Out-of-range values are dropped; valid ones are kept.
	saved := call(desktop, http.MethodPut, "/api/device-state",
		`{"noteLayout":"grid","noteSort":"title","panelRatio":0.95,"aiPanelWidth":320,"syncMode":"manual"}`)
	want := `{"noteLayout":"grid","noteSort":"title","aiPanelWidth":320,"syncMode":"manual"}`
	if saved != want || call(desktop, http.MethodGet, "/api/device-state", "") != want {
		t.Fatalf("saved = %s", saved)
	}
	if got := call(phone, http.MethodGet, "/api/device-state", ""); got != "{}" {
		t.Fatalf("other device sees %s", got)
	}
	// Clients from before the rename send noteView.
	if got := call(desktop, http.MethodPut, "/api/device-state", `{"noteView":"split"}`); got != `{"noteLayout":"split"}` {
		t.Fatalf("legacy save = %s", got)
	}

	desktopID, _ := sessions.DeviceID(desktop)
	call(phone, http.MethodDelete, "/api/devices/"+desktopID, "")
	var rows int
	if err := db.QueryRow("SELECT COUNT(*) FROM device_ui_state").Scan(&rows); err != nil || rows != 0 {
		t.Fatalf("rows after sign-out = %d, %v", rows, err)
	}
}
