// Package linkpreview reads the title and picture that a public web page gives itself.
//
// Notes hold addresses that other people wrote, so a request must never reach the server's own
// network: every connection, redirects and pictures included, goes to a public address or fails.
package linkpreview

import (
	"context"
	"encoding/base64"
	"errors"
	"io"
	"mime"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"strings"
	"syscall"
	"time"
	"unicode"

	"vylk/internal/httpx"
)

const (
	maxAddressBytes = 2048
	maxPageBytes    = 1 << 20
	maxPictureBytes = 1 << 20
	maxRedirects    = 5
	maxConcurrent   = 4
	timeout         = 10 * time.Second
	connectTimeout  = 5 * time.Second
)

var (
	// ErrAddress means that the address is not one of a public web page.
	ErrAddress = errors.New("not a web address")
	// ErrUnavailable means that the page could not be read.
	ErrUnavailable = errors.New("page unavailable")
)

// Preview is what a page says about itself. Either field may be empty.
type Preview struct {
	Title string `json:"title"`
	// Image is a data URL, so the reader's browser never contacts the site.
	Image string `json:"image,omitempty"`
}

type Fetcher struct {
	client *http.Client
	slots  chan struct{}
}

func New() *Fetcher { return newFetcher(public) }

func newFetcher(allowed func(netip.Addr) bool) *Fetcher {
	dialer := &net.Dialer{
		Timeout: connectTimeout,
		// Runs on the resolved address of each attempt, so a name cannot resolve to one address
		// for a check and to another for the connection.
		Control: func(_, address string, _ syscall.RawConn) error {
			resolved, err := netip.ParseAddrPort(address)
			if err != nil || !allowed(resolved.Addr()) {
				return ErrAddress
			}
			return nil
		},
	}
	return &Fetcher{
		slots: make(chan struct{}, maxConcurrent),
		client: &http.Client{
			// No Proxy: a proxy would connect in the server's place, past the address check.
			Transport: &http.Transport{
				DialContext:            dialer.DialContext,
				DisableKeepAlives:      true,
				ForceAttemptHTTP2:      true,
				TLSHandshakeTimeout:    connectTimeout,
				ResponseHeaderTimeout:  connectTimeout,
				MaxResponseHeaderBytes: 64 << 10,
			},
			CheckRedirect: func(request *http.Request, via []*http.Request) error {
				if len(via) > maxRedirects || !validURL(request.URL) {
					return ErrAddress
				}
				request.Header.Del("Referer")
				return nil
			},
		},
	}
}

// Fetch reads the page at address. A page without a usable picture still has its title.
func (f *Fetcher) Fetch(ctx context.Context, address string) (Preview, error) {
	page, err := parseAddress(address)
	if err != nil {
		return Preview{}, err
	}
	ctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	select {
	case f.slots <- struct{}{}:
		defer func() { <-f.slots }()
	case <-ctx.Done():
		return Preview{}, ErrUnavailable
	}
	body, header, final, err := f.get(ctx, page, "text/html,application/xhtml+xml", maxPageBytes, true)
	if err != nil {
		return Preview{}, ErrUnavailable
	}
	mediaType, params, _ := mime.ParseMediaType(header.Get("Content-Type"))
	if mediaType != "text/html" && mediaType != "application/xhtml+xml" {
		return Preview{}, ErrUnavailable
	}
	found := readPage(decode(body, params["charset"]))
	preview := Preview{Title: found.title}
	if picture, err := final.Parse(found.picture); found.picture != "" && err == nil && validURL(picture) {
		preview.Image = f.picture(ctx, picture)
	}
	return preview, nil
}

// The picture as a data URL, or nothing. Its type comes from its bytes, not from the site.
func (f *Fetcher) picture(ctx context.Context, address *url.URL) string {
	body, _, _, err := f.get(ctx, address, "image/webp,image/png,image/jpeg,image/gif", maxPictureBytes, false)
	if err != nil {
		return ""
	}
	switch kind := http.DetectContentType(body); kind {
	case "image/jpeg", "image/png", "image/webp", "image/gif":
		return "data:" + kind + ";base64," + base64.StdEncoding.EncodeToString(body)
	default:
		return ""
	}
}

// Reads at most limit bytes. A longer body is cut short if cut is set, and an error otherwise.
func (f *Fetcher) get(ctx context.Context, address *url.URL, accept string, limit int64, cut bool) ([]byte, http.Header, *url.URL, error) {
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, address.String(), nil)
	if err != nil {
		return nil, nil, nil, err
	}
	request.Header.Set("Accept", accept)
	request.Header.Set("User-Agent", "Mozilla/5.0 (compatible; LinkPreview/1.0)")
	response, err := f.client.Do(request)
	if err != nil {
		return nil, nil, nil, err
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		return nil, nil, nil, ErrUnavailable
	}
	body, err := io.ReadAll(io.LimitReader(response.Body, limit+1))
	if err != nil {
		return nil, nil, nil, err
	}
	if int64(len(body)) > limit {
		if !cut {
			return nil, nil, nil, ErrUnavailable
		}
		body = body[:limit]
	}
	return body, response.Header, response.Request.URL, nil
}

func parseAddress(address string) (*url.URL, error) {
	if len(address) > maxAddressBytes || strings.TrimSpace(address) != address || strings.ContainsFunc(address, unicode.IsControl) {
		return nil, ErrAddress
	}
	parsed, err := url.Parse(address)
	if err != nil || !validURL(parsed) {
		return nil, ErrAddress
	}
	parsed.Fragment, parsed.RawFragment = "", ""
	return parsed, nil
}

func validURL(address *url.URL) bool {
	return (address.Scheme == "http" || address.Scheme == "https") &&
		address.Hostname() != "" && address.User == nil && httpx.ValidPort(address)
}

// Ranges that IsGlobalUnicast allows but that are not public hosts, or that carry another
// address inside them.
var reserved = []netip.Prefix{
	netip.MustParsePrefix("0.0.0.0/8"),
	netip.MustParsePrefix("100.64.0.0/10"),
	netip.MustParsePrefix("192.0.0.0/24"),
	netip.MustParsePrefix("192.0.2.0/24"),
	netip.MustParsePrefix("192.88.99.0/24"),
	netip.MustParsePrefix("198.18.0.0/15"),
	netip.MustParsePrefix("198.51.100.0/24"),
	netip.MustParsePrefix("203.0.113.0/24"),
	netip.MustParsePrefix("240.0.0.0/4"),
	netip.MustParsePrefix("2001::/23"),
	netip.MustParsePrefix("2001:db8::/32"),
	netip.MustParsePrefix("2002::/16"),
	netip.MustParsePrefix("3fff::/20"),
}

var publicIPv6 = netip.MustParsePrefix("2000::/3")

func public(address netip.Addr) bool {
	address = address.Unmap()
	if !address.IsGlobalUnicast() || address.IsPrivate() || address.Zone() != "" {
		return false
	}
	if address.Is6() && !publicIPv6.Contains(address) {
		return false
	}
	for _, prefix := range reserved {
		if prefix.Contains(address) {
			return false
		}
	}
	return true
}
