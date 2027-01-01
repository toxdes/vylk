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
		// A browser can take longer over it than the app waits for the answer.
		if response.Header().Get("Clear-Site-Data") != "" {
			t.Fatal("logout makes the browser clear its cache first")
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
	for _, test := range []struct{ query, header, cleared string }{
		{"", "", ""},
		{"", "1", `"storage"`},
		{"?only=cache", "", ""},
		{"?only=cache", "1", `"cache"`},
	} {
		request := httptest.NewRequest(http.MethodPost, "/api/vault/clear-browser"+test.query, nil)
		want := http.StatusUpgradeRequired
		if test.header != "" {
			request.Header.Set("X-Vylk-Vault-Protocol", test.header)
			want = http.StatusNoContent
		}
		response := httptest.NewRecorder()
		handler.ServeHTTP(response, request)
		if response.Code != want {
			t.Fatalf("%+v = %d, want %d", test, response.Code, want)
		}
		if cleared := response.Header().Get("Clear-Site-Data"); cleared != test.cleared {
			t.Fatalf("%+v cleared %s", test, cleared)
		}
		if len(response.Result().Cookies()) != 0 {
			t.Fatal("clearing the browser changed the session")
		}
	}
}
