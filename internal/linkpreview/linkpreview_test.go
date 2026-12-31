package linkpreview

import (
	"context"
	"encoding/base64"
	"errors"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"strings"
	"testing"
	"time"
)

var png = "\x89PNG\r\n\x1a\n" + strings.Repeat("\x00", 40)

func anywhere(netip.Addr) bool { return true }

func serve(t *testing.T, routes map[string]http.HandlerFunc) *httptest.Server {
	t.Helper()
	mux := http.NewServeMux()
	for path, handler := range routes {
		mux.HandleFunc(path, handler)
	}
	server := httptest.NewServer(mux)
	t.Cleanup(server.Close)
	return server
}

func respond(contentType, body string) http.HandlerFunc {
	return func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", contentType)
		_, _ = w.Write([]byte(body))
	}
}

func TestFetchReadsTitleAndPicture(t *testing.T) {
	var headers []http.Header
	server := serve(t, map[string]http.HandlerFunc{
		"/old": func(w http.ResponseWriter, r *http.Request) {
			http.SetCookie(w, &http.Cookie{Name: "id", Value: "1"})
			http.Redirect(w, r, "/new/page", http.StatusFound)
		},
		"/new/page": func(w http.ResponseWriter, r *http.Request) {
			headers = append(headers, r.Header)
			respond("text/html; charset=utf-8", `<title>Page</title><meta property="og:title" content="Summer timetable"><meta property="og:image" content="../cover">`)(w, r)
		},
		// The site calls it text; its bytes say otherwise.
		"/cover": func(w http.ResponseWriter, r *http.Request) {
			headers = append(headers, r.Header)
			respond("text/plain", png)(w, r)
		},
	})
	got, err := newFetcher(anywhere).Fetch(context.Background(), server.URL+"/old#part")
	if err != nil {
		t.Fatal(err)
	}
	want := Preview{Title: "Summer timetable", Image: "data:image/png;base64," + base64.StdEncoding.EncodeToString([]byte(png))}
	if got != want {
		t.Fatalf("preview = %+v", got)
	}
	// A site learns nothing about who asks, or from where.
	for _, header := range headers {
		if header.Get("Cookie") != "" || header.Get("Referer") != "" || strings.Contains(strings.ToLower(header.Get("User-Agent")), "vylk") {
			t.Fatalf("request headers = %v", header)
		}
	}
	if len(headers) != 2 {
		t.Fatalf("requests = %d", len(headers))
	}
}

func TestFetchKeepsTitleWithoutUsablePicture(t *testing.T) {
	page := func(picture string) http.HandlerFunc {
		return respond("text/html", `<title>Kept</title><meta property=og:image content="`+picture+`">`)
	}
	server := serve(t, map[string]http.HandlerFunc{
		"/svg":      page("/a.svg"),
		"/a.svg":    respond("image/png", `<svg xmlns="http://www.w3.org/2000/svg"><script/></svg>`),
		"/huge":     page("/a.png"),
		"/a.png":    respond("image/png", png+strings.Repeat("\x00", maxPictureBytes)),
		"/missing":  page("/none.png"),
		"/none.png": http.NotFound,
		"/file":     page("file:///etc/passwd"),
		"/user":     page("http://a:b@example.com/x.png"),
	})
	for _, path := range []string{"/svg", "/huge", "/missing", "/file", "/user"} {
		got, err := newFetcher(anywhere).Fetch(context.Background(), server.URL+path)
		if err != nil || got != (Preview{Title: "Kept"}) {
			t.Fatalf("%s = %+v, %v", path, got, err)
		}
	}
}

func TestFetchRejectsAddressesThatAreNotWebPages(t *testing.T) {
	for _, address := range []string{
		"", "example.com", "/note", "ftp://example.com/", "file:///etc/passwd", "javascript:alert(1)",
		"http://", "https://user:pass@example.com/", "https://example.com/" + strings.Repeat("a", maxAddressBytes),
	} {
		if _, err := newFetcher(anywhere).Fetch(context.Background(), address); !errors.Is(err, ErrAddress) {
			t.Fatalf("%.40q = %v", address, err)
		}
	}
}

func TestFetchFailsOnPagesItCannotRead(t *testing.T) {
	server := serve(t, map[string]http.HandlerFunc{
		"/gone": func(w http.ResponseWriter, _ *http.Request) {
			w.Header().Set("Content-Type", "text/html")
			w.WriteHeader(http.StatusNotFound)
			_, _ = w.Write([]byte("<title>Not found</title>"))
		},
		"/data": respond("application/json", `{"title":"<title>No</title>"}`),
		"/loop": func(w http.ResponseWriter, r *http.Request) { http.Redirect(w, r, "/loop", http.StatusFound) },
		"/out": func(w http.ResponseWriter, r *http.Request) {
			http.Redirect(w, r, "ftp://example.com/", http.StatusFound)
		},
	})
	for _, path := range []string{"/gone", "/data", "/loop", "/out"} {
		if got, err := newFetcher(anywhere).Fetch(context.Background(), server.URL+path); !errors.Is(err, ErrUnavailable) || got != (Preview{}) {
			t.Fatalf("%s = %+v, %v", path, got, err)
		}
	}
}

func TestFetchReadsTheStartOfALongPage(t *testing.T) {
	server := serve(t, map[string]http.HandlerFunc{
		"/": respond("text/html", "<title>Long</title>"+strings.Repeat("x", maxPageBytes)+`<meta property="og:title" content="Too late">`),
	})
	if got, err := newFetcher(anywhere).Fetch(context.Background(), server.URL); err != nil || got.Title != "Long" {
		t.Fatalf("preview = %+v, %v", got, err)
	}
}

// The check is on the connection, so a public page cannot lead to a private address either.
func TestFetchNeverConnectsToAPrivateAddress(t *testing.T) {
	reached := false
	private := serve(t, map[string]http.HandlerFunc{
		"/": func(w http.ResponseWriter, r *http.Request) {
			reached = true
			respond("text/html", "<title>Router admin</title>")(w, r)
		},
	})
	port := private.URL[strings.LastIndex(private.URL, ":"):]
	for _, host := range []string{"127.0.0.1", "localhost", "[::ffff:127.0.0.1]", "2130706433", "0.0.0.0"} {
		if _, err := New().Fetch(context.Background(), "http://"+host+port+"/"); !errors.Is(err, ErrUnavailable) {
			t.Fatalf("%s = %v", host, err)
		}
	}
	// The first connection is allowed, as to a public page; its redirect and picture are not.
	for _, handler := range []http.HandlerFunc{
		func(w http.ResponseWriter, r *http.Request) { http.Redirect(w, r, private.URL, http.StatusFound) },
		respond("text/html", `<title>Page</title><meta property="og:image" content="`+private.URL+`/">`),
	} {
		connections := 0
		first := func(netip.Addr) bool { connections++; return connections == 1 }
		page := serve(t, map[string]http.HandlerFunc{"/": handler})
		if got, _ := newFetcher(first).Fetch(context.Background(), page.URL); got.Image != "" || got.Title == "Router admin" {
			t.Fatalf("preview = %+v", got)
		}
		if connections != 2 {
			t.Fatalf("checked connections = %d", connections)
		}
	}
	if reached {
		t.Fatal("reached the private server")
	}
}

func TestPublicAddresses(t *testing.T) {
	for _, address := range []string{"93.184.215.14", "1.1.1.1", "2606:4700:4700::1111", "::ffff:1.1.1.1"} {
		if !public(netip.MustParseAddr(address)) {
			t.Errorf("%s is public", address)
		}
	}
	for _, address := range []string{
		"127.0.0.1", "10.1.2.3", "172.16.0.1", "192.168.1.1", "169.254.169.254", "0.0.0.0", "0.1.2.3",
		"100.64.0.1", "192.0.0.1", "192.0.2.1", "198.18.0.1", "198.51.100.1", "203.0.113.1", "224.0.0.1",
		"240.0.0.1", "255.255.255.255", "::", "::1", "::ffff:10.0.0.1", "::ffff:169.254.169.254",
		"fc00::1", "fe80::1", "fe80::1%eth0", "ff02::1", "2001::1", "2001:db8::1", "2002:7f00:1::",
		"64:ff9b::7f00:1", "64:ff9b:1::1", "3fff::1",
	} {
		if public(netip.MustParseAddr(address)) {
			t.Errorf("%s is not public", address)
		}
	}
}

func TestFetchLimitsHowManyRunAtOnce(t *testing.T) {
	release := make(chan struct{})
	arrived := make(chan struct{}, 2*maxConcurrent)
	server := serve(t, map[string]http.HandlerFunc{
		"/": func(w http.ResponseWriter, r *http.Request) {
			arrived <- struct{}{}
			<-release
			respond("text/html", "<title>Slow</title>")(w, r)
		},
	})
	fetcher := newFetcher(anywhere)
	done := make(chan error, maxConcurrent)
	for range maxConcurrent {
		go func() {
			_, err := fetcher.Fetch(context.Background(), server.URL)
			done <- err
		}()
	}
	for range maxConcurrent {
		<-arrived
	}
	ctx, cancel := context.WithTimeout(context.Background(), 50*time.Millisecond)
	defer cancel()
	if _, err := fetcher.Fetch(ctx, server.URL); !errors.Is(err, ErrUnavailable) || len(arrived) != 0 {
		t.Fatalf("one too many = %v, arrived %d", err, len(arrived))
	}
	close(release)
	for range maxConcurrent {
		if err := <-done; err != nil {
			t.Fatal(err)
		}
	}
	if _, err := fetcher.Fetch(context.Background(), server.URL); err != nil {
		t.Fatalf("after the others = %v", err)
	}
}

func TestReadPage(t *testing.T) {
	for name, test := range map[string]struct {
		source string
		want   page
	}{
		"title":           {"<TITLE lang=en>\n A &amp;  B\n</TITLE>", page{title: "A & B"}},
		"social first":    {`<title>Plain</title><meta content='It&#39;s "x"' property="og:title">`, page{title: `It's "x"`}},
		"twitter by name": {`<meta name=twitter:title content=Short><meta name="twitter:image" content="/a.png"/>`, page{"Short", "/a.png"}},
		"first wins":      {`<meta property="og:image" content="/1"><meta property="og:image" content="/2">`, page{picture: "/1"}},
		"empty skipped":   {`<meta property="og:title" content=" "><title>Real</title>`, page{title: "Real"}},
		"not in comments": {`<!-- <title>Old</title> --><title>New</title>`, page{title: "New"}},
		"not in scripts":  {`<script>var a = "<title>No</title>"</script><title>Yes</title>`, page{title: "Yes"}},
		"not from icons":  {`<svg><title>Icon</title></svg><title>Page</title>`, page{title: "Page"}},
		"bracket in text": {`<meta property="og:title" content="a > b">`, page{title: "a > b"}},
		"offsets hold":    {`<p>İİİ</p><title>İstanbul</title>`, page{title: "İstanbul"}},
		"one safe line":   {"<title>a\u202eb\u0007c\nd</title>", page{title: "abc d"}},
		"undecodable":     {"<title>a\uFFFD</title>", page{}},
		"cut short":       {`<meta property="og:title" content="never ends`, page{}},
	} {
		if got := readPage(test.source); got != test.want {
			t.Errorf("%s = %+v", name, got)
		}
	}
	if got := readPage("<title>" + strings.Repeat("é", 300) + "</title>").title; got != strings.Repeat("é", maxTitleRunes)+"…" {
		t.Errorf("long title = %q", got)
	}
}

func TestDecodeOlderEncodings(t *testing.T) {
	for source, charset := range map[string]string{
		"<title>Caf\xe9</title>":                                "ISO-8859-1",
		"<meta charset=\"windows-1252\"><title>Caf\xe9</title>": "",
		"<title>Café</title>":                                   "iso-8859-1",
	} {
		if got := readPage(decode([]byte(source), charset)).title; got != "Café" {
			t.Errorf("%q = %q", source, got)
		}
	}
	if got := readPage(decode([]byte("<title>\x83e\x83X</title>"), "shift_jis")).title; got != "" {
		t.Errorf("unknown encoding = %q", got)
	}
}

func FuzzReadPage(f *testing.F) {
	f.Add(`<meta property="og:title" content='x'><title>y</title><!-- <script>`)
	f.Fuzz(func(t *testing.T, source string) {
		if got := readPage(decode([]byte(source), "")); len([]rune(got.title)) > maxTitleRunes+1 {
			t.Fatalf("title = %q", got.title)
		}
	})
}
