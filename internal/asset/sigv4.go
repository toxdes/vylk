// Portions of this file are ported from the AWS SDK for Go v2 (aws/signer/v4 and
// aws/signer/internal/v4, v1.51.1) and smithy-go (encoding/httpbinding).
// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// Licensed under the Apache License, Version 2.0; see NOTICE.

package asset

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"net/http"
	"net/url"
	"sort"
	"strconv"
	"strings"
	"time"
)

const (
	signingAlgorithm = "AWS4-HMAC-SHA256"
	amzDateFormat    = "20060102T150405Z"
	unsignedPayload  = "UNSIGNED-PAYLOAD"
	// S3 refuses a body whose SHA-256, in hex, is not the one in this signed header.
	contentHashHeader = "X-Amz-Content-Sha256"
)

// Credentials sign requests to an S3-compatible service.
type Credentials struct {
	AccessKeyID     string
	SecretAccessKey string
	SessionToken    string
}

// sigV4 signs requests with AWS Signature Version 4.
type sigV4 struct {
	credentials Credentials
	region      string
	service     string
	// escapeURI escapes the path again for signing. S3 signs the path as sent.
	escapeURI bool
}

// signedHeaderExcluded lists headers left out of the signature, as proxies may change them.
var signedHeaderExcluded = map[string]bool{
	"Authorization":     true,
	"User-Agent":        true,
	"X-Amzn-Trace-Id":   true,
	"Expect":            true,
	"Transfer-Encoding": true,
}

// SignS3Request signs an S3 request in its headers, with the path signed as sent.
func SignS3Request(r *http.Request, credentials Credentials, region, payloadHash string, at time.Time) {
	sigV4{credentials: credentials, region: region, service: "s3"}.sign(r, payloadHash, at)
}

// PresignS3Request signs an S3 request in its URL, for a client without credentials. A request
// with an X-Amz-Content-Sha256 header must be sent with it, and with the body it names.
func PresignS3Request(r *http.Request, credentials Credentials, region string, at time.Time, expires time.Duration) {
	payloadHash := r.Header.Get(contentHashHeader)
	if payloadHash == "" {
		payloadHash = unsignedPayload
	}
	sigV4{credentials: credentials, region: region, service: "s3"}.presign(r, payloadHash, at, expires)
}

// sign sets X-Amz-Date, X-Amz-Security-Token and Authorization, and returns the canonical
// request it signed.
func (s sigV4) sign(r *http.Request, payloadHash string, at time.Time) string {
	at = at.UTC()
	amzDate := at.Format(amzDateFormat)
	r.Header["X-Amz-Date"] = []string{amzDate}
	if s.credentials.SessionToken != "" {
		r.Header["X-Amz-Security-Token"] = []string{s.credentials.SessionToken}
	}
	sanitizeHostForHeader(r)
	host := r.URL.Host
	if r.Host != "" {
		host = r.Host
	}
	signedHeaders, canonicalHeaders := canonicalHeaders(host, r.Header, r.ContentLength)
	r.URL.RawQuery = encodeQuery(r.URL.Query())
	uri := getURIPath(r.URL)
	if s.escapeURI {
		uri = escapePath(uri, false)
	}
	canonical := strings.Join([]string{
		r.Method, uri, r.URL.RawQuery, canonicalHeaders, signedHeaders, payloadHash,
	}, "\n")

	r.Header["Authorization"] = []string{fmt.Sprintf("%s Credential=%s/%s, SignedHeaders=%s, Signature=%s",
		signingAlgorithm, s.credentials.AccessKeyID, s.scope(at), signedHeaders, s.signature(canonical, at))}
	return canonical
}

// presign moves the signature into r's query, so whoever holds the URL can send this one
// request until it expires. It covers the method, path, query, headers and body length.
func (s sigV4) presign(r *http.Request, payloadHash string, at time.Time, expires time.Duration) {
	at = at.UTC()
	sanitizeHostForHeader(r)
	host := r.URL.Host
	if r.Host != "" {
		host = r.Host
	}
	signedHeaders, canonicalHeaders := canonicalHeaders(host, r.Header, r.ContentLength)
	query := r.URL.Query()
	query.Set("X-Amz-Algorithm", signingAlgorithm)
	query.Set("X-Amz-Credential", s.credentials.AccessKeyID+"/"+s.scope(at))
	query.Set("X-Amz-Date", at.Format(amzDateFormat))
	query.Set("X-Amz-Expires", strconv.FormatInt(int64(expires/time.Second), 10))
	query.Set("X-Amz-SignedHeaders", signedHeaders)
	if s.credentials.SessionToken != "" {
		query.Set("X-Amz-Security-Token", s.credentials.SessionToken)
	}
	r.URL.RawQuery = encodeQuery(query)
	canonical := strings.Join([]string{
		r.Method, getURIPath(r.URL), r.URL.RawQuery, canonicalHeaders, signedHeaders, payloadHash,
	}, "\n")
	r.URL.RawQuery += "&X-Amz-Signature=" + s.signature(canonical, at)
}

func (s sigV4) scope(at time.Time) string {
	return strings.Join([]string{at.Format("20060102"), s.region, s.service, "aws4_request"}, "/")
}

func (s sigV4) signature(canonical string, at time.Time) string {
	digest := sha256.Sum256([]byte(canonical))
	toSign := strings.Join([]string{signingAlgorithm, at.Format(amzDateFormat), s.scope(at), hex.EncodeToString(digest[:])}, "\n")
	key := hmacSHA256([]byte("AWS4"+s.credentials.SecretAccessKey), []byte(at.Format("20060102")))
	for _, part := range []string{s.region, s.service, "aws4_request"} {
		key = hmacSHA256(key, []byte(part))
	}
	return hex.EncodeToString(hmacSHA256(key, []byte(toSign)))
}

func hmacSHA256(key, data []byte) []byte {
	mac := hmac.New(sha256.New, key)
	mac.Write(data)
	return mac.Sum(nil)
}

func canonicalHeaders(host string, header http.Header, length int64) (signedHeaders, canonical string) {
	signed := http.Header{"host": {host}}
	names := []string{"host"}
	if length > 0 {
		names = append(names, "content-length")
		signed["content-length"] = []string{strconv.FormatInt(length, 10)}
	}
	for name, values := range header {
		if signedHeaderExcluded[name] || strings.EqualFold(name, "content-length") {
			continue
		}
		lower := strings.ToLower(name)
		if _, seen := signed[lower]; seen {
			signed[lower] = append(signed[lower], values...)
			continue
		}
		names = append(names, lower)
		signed[lower] = values
	}
	sort.Strings(names)

	var out strings.Builder
	for _, name := range names {
		out.WriteString(name)
		out.WriteByte(':')
		if name == "host" {
			out.WriteString(stripExcessSpaces(host))
		} else {
			for i, value := range signed[name] {
				if i > 0 {
					out.WriteByte(',')
				}
				out.WriteString(strings.TrimSpace(stripExcessSpaces(value)))
			}
		}
		out.WriteByte('\n')
	}
	return strings.Join(names, ";"), out.String()
}

// stripExcessSpaces trims spaces at both ends and folds runs of inner spaces into one.
func stripExcessSpaces(value string) string {
	value = strings.Trim(value, " ")
	if !strings.Contains(value, "  ") {
		return value
	}
	var out strings.Builder
	space := false
	for i := 0; i < len(value); i++ {
		if value[i] == ' ' {
			if space {
				continue
			}
			space = true
		} else {
			space = false
		}
		out.WriteByte(value[i])
	}
	return out.String()
}

func getURIPath(u *url.URL) string {
	path := u.EscapedPath()
	if u.Opaque != "" {
		path = ""
		opaque := strings.TrimPrefix(strings.SplitN(u.Opaque, "?", 2)[0], "//")
		if i := strings.Index(opaque, "/"); i >= 0 {
			path = opaque[i:]
		}
	}
	if path == "" {
		return "/"
	}
	return path
}

func encodeQuery(query url.Values) string {
	type param struct{ key, value string }
	params := make([]param, 0, len(query))
	for key, values := range query {
		encoded := encodeQueryComponent(key)
		for _, value := range values {
			params = append(params, param{encoded, encodeQueryComponent(value)})
		}
	}
	sort.Slice(params, func(i, j int) bool {
		if params[i].key != params[j].key {
			return params[i].key < params[j].key
		}
		return params[i].value < params[j].value
	})
	parts := make([]string, len(params))
	for i, p := range params {
		parts[i] = p.key + "=" + p.value
	}
	return strings.Join(parts, "&")
}

func encodeQueryComponent(value string) string {
	return strings.ReplaceAll(url.QueryEscape(value), "+", "%20")
}

// escapePath percent-encodes every byte except unreserved characters, and slashes unless
// encodeSep is set.
func escapePath(path string, encodeSep bool) string {
	var out strings.Builder
	for i := 0; i < len(path); i++ {
		c := path[i]
		if isUnreserved(c) || (c == '/' && !encodeSep) {
			out.WriteByte(c)
		} else {
			fmt.Fprintf(&out, "%%%02X", c)
		}
	}
	return out.String()
}

func isUnreserved(c byte) bool {
	return 'A' <= c && c <= 'Z' || 'a' <= c && c <= 'z' || '0' <= c && c <= '9' ||
		c == '-' || c == '.' || c == '_' || c == '~'
}

// sanitizeHostForHeader drops a default port, which clients leave out of the Host header.
func sanitizeHostForHeader(r *http.Request) {
	host := r.URL.Host
	if r.Host != "" {
		host = r.Host
	}
	port := portOnly(host)
	if port == "" {
		return
	}
	scheme := strings.ToLower(r.URL.Scheme)
	if scheme == "http" && port == "80" || scheme == "https" && port == "443" {
		r.Host = stripPort(host)
	}
}

func stripPort(host string) string {
	colon := strings.IndexByte(host, ':')
	if colon == -1 {
		return host
	}
	if i := strings.IndexByte(host, ']'); i != -1 {
		return strings.TrimPrefix(host[:i], "[")
	}
	return host[:colon]
}

func portOnly(host string) string {
	colon := strings.IndexByte(host, ':')
	if colon == -1 {
		return ""
	}
	if i := strings.Index(host, "]:"); i != -1 {
		return host[i+len("]:"):]
	}
	if strings.Contains(host, "]") {
		return ""
	}
	return host[colon+1:]
}
