package server

import (
	"crypto/tls"
	"net/http"
	"net/http/httptest"
	"testing"

	"vylk/internal/auth"
	"vylk/internal/web"
)

func TestLogoutClearsUnknownSessionWithoutRevokingOtherDevices(t *testing.T) {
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
	handler := newHandler(&app{db: db, sessions: sessions}, assets, 0)
	for _, cookie := range []string{"", "obsolete-session"} {
		request := httptest.NewRequest(http.MethodPost, "/api/logout", nil)
		request.TLS = &tls.ConnectionState{}
		if cookie != "" {
			request.AddCookie(&http.Cookie{Name: "session", Value: cookie})
		}
		response := httptest.NewRecorder()
		handler.ServeHTTP(response, request)
		if response.Code != http.StatusNoContent {
			t.Fatalf("logout with cookie %q = %d: %s", cookie, response.Code, response.Body.String())
		}
		cookies := response.Result().Cookies()
		if response.Header().Get("Clear-Site-Data") != `"cache"` {
			t.Fatal("logout left cached files in the browser")
		}
		if len(cookies) != 1 || cookies[0].Name != "session" || cookies[0].MaxAge != -1 || !cookies[0].HttpOnly {
			t.Fatalf("logout cookies = %+v", cookies)
		}
		if !sessions.Valid(token) {
			t.Fatal("unknown session revoked another device")
		}
	}
	request := httptest.NewRequest(http.MethodPost, "/api/logout", nil)
	request.TLS = &tls.ConnectionState{}
	request.AddCookie(&http.Cookie{Name: "session", Value: token})
	response := httptest.NewRecorder()
	handler.ServeHTTP(response, request)
	if response.Code != http.StatusNoContent || sessions.Valid(token) {
		t.Fatalf("valid session logout = %d; token remains valid = %v", response.Code, sessions.Valid(token))
	}
}

func TestClearBrowserAnswersOnlyTheApp(t *testing.T) {
	assets, err := web.New(web.DefaultName)
	if err != nil {
		t.Fatal(err)
	}
	db := testDatabase(t)
	handler := newHandler(&app{db: db, sessions: auth.NewSessionStore(db)}, assets, 0)
	for header, want := range map[string]int{"": http.StatusUpgradeRequired, "1": http.StatusNoContent} {
		request := httptest.NewRequest(http.MethodPost, "/api/vault/clear-browser", nil)
		if header != "" {
			request.Header.Set("X-Vylk-Vault-Protocol", header)
		}
		response := httptest.NewRecorder()
		handler.ServeHTTP(response, request)
		if response.Code != want {
			t.Fatalf("header %q = %d, want %d", header, response.Code, want)
		}
		if cleared := response.Header().Get("Clear-Site-Data") == `"storage"`; cleared != (want == http.StatusNoContent) {
			t.Fatalf("header %q cleared the browser: %v", header, cleared)
		}
		if len(response.Result().Cookies()) != 0 {
			t.Fatal("clearing the browser changed the session")
		}
	}
}
