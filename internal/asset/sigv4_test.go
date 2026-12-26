// Test vectors ported from the AWS SDK for Go v2 (aws/signer/v4/v4_test.go and
// aws/signer/internal/v4/*_test.go, v1.51.1).
// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// Licensed under the Apache License, Version 2.0; see NOTICE.

package asset

import (
	"net/http"
	"net/url"
	"strings"
	"testing"
	"time"
)

var vectorSigner = sigV4{
	credentials: Credentials{AccessKeyID: "AKID", SecretAccessKey: "SECRET", SessionToken: "SESSION"},
	region:      "us-east-1",
	service:     "dynamodb",
	escapeURI:   true,
}

func vectorRequest(body string) *http.Request {
	request, _ := http.NewRequest("POST", "https://dynamodb.us-east-1.amazonaws.com", strings.NewReader(body))
	request.URL.Opaque = "//example.org/bucket/key-._~,!@#$%^&*()"
	request.Header.Set("X-Amz-Target", "prefix.Operation")
	request.Header.Set("Content-Type", "application/x-amz-json-1.0")
	if body != "" {
		request.ContentLength = int64(len(body))
	}
	request.Header.Set("X-Amz-Meta-Other-Header", "some-value=!@#$%^&* (+)")
	request.Header.Add("X-Amz-Meta-Other-Header_With_Underscore", "some-value=!@#$%^&* (+)")
	request.Header.Add("X-amz-Meta-Other-Header_With_Underscore", "some-value=!@#$%^&* (+)")
	return request
}

func TestSigV4SignRequest(t *testing.T) {
	request := vectorRequest("{}")
	for name, value := range map[string]string{"User-Agent": "foo", "X-Amzn-Trace-Id": "bar", "Expect": "baz", "Transfer-Encoding": "qux"} {
		request.Header.Set(name, value)
	}
	const payloadHash = "44136fa355b3678a1146ad16f7e8649e94fb4fc21fe77e8310c060f61caaff8a" // SHA-256 of "{}"
	vectorSigner.sign(request, payloadHash, time.Unix(0, 0))

	want := "AWS4-HMAC-SHA256 Credential=AKID/19700101/us-east-1/dynamodb/aws4_request, SignedHeaders=content-length;content-type;host;x-amz-date;x-amz-meta-other-header;x-amz-meta-other-header_with_underscore;x-amz-security-token;x-amz-target, Signature=a518299330494908a70222cec6899f6f32f297f8595f6df1776d998936652ad9"
	if got := request.Header.Get("Authorization"); got != want {
		t.Fatalf("Authorization = %s\nwant %s", got, want)
	}
	if got := request.Header.Get("X-Amz-Date"); got != "19700101T000000Z" {
		t.Fatalf("X-Amz-Date = %s", got)
	}
}

func TestSigV4SortsQuery(t *testing.T) {
	request := vectorRequest("{}")
	request.URL.RawQuery = "Foo=z&Foo=o&Foo=m&Foo=a"
	vectorSigner.sign(request, "", time.Now())
	if got, want := request.URL.String(), "https://example.org/bucket/key-._~,!@#$%^&*()?Foo=a&Foo=m&Foo=o&Foo=z"; got != want {
		t.Fatalf("URL = %s, want %s", got, want)
	}
}

func TestSigV4SignsRequestHost(t *testing.T) {
	request := vectorRequest("{}")
	request.Host = "myhost"
	if canonical := vectorSigner.sign(request, "", time.Now()); !strings.Contains(canonical, "host:myhost") {
		t.Fatalf("canonical request has no host:myhost\n%s", canonical)
	}
}

func TestSigV4SignsContentLengthOnce(t *testing.T) {
	body := `{"description": "this is a test"}`
	request := vectorRequest(body)
	request.Header.Add("Content-Length", "33")
	canonical := vectorSigner.sign(request, "", time.Now())
	if strings.Count(canonical, "content-length:33\n") != 1 {
		t.Fatalf("content-length not signed exactly once\n%s", canonical)
	}
}

func TestSigV4CanonicalHeaders(t *testing.T) {
	request, _ := http.NewRequest("POST", "https://mockAPI.mock-region.amazonaws.com", nil)
	request.Header.Set("FooInnerSpace", "   inner      space    ")
	request.Header.Set("FooLeadingSpace", "    leading-space")
	request.Header.Add("FooMultipleSpace", "no-space")
	request.Header.Add("FooMultipleSpace", "\ttab-space")
	request.Header.Add("FooMultipleSpace", "trailing-space    ")
	request.Header.Set("FooNoSpace", "no-space")
	request.Header.Set("FooTabSpace", "\ttab-space\t")
	request.Header.Set("FooTrailingSpace", "trailing-space    ")
	request.Header.Set("FooWrappedSpace", "   wrapped-space    ")
	signer := sigV4{region: "mock-region", service: "mockAPI", escapeURI: true}
	canonical := signer.sign(request, "", time.Date(2021, 10, 20, 12, 42, 0, 0, time.UTC))

	want := strings.Join([]string{
		`POST`,
		`/`,
		``,
		`fooinnerspace:inner space`,
		`fooleadingspace:leading-space`,
		`foomultiplespace:no-space,tab-space,trailing-space`,
		`foonospace:no-space`,
		`footabspace:tab-space`,
		`footrailingspace:trailing-space`,
		`foowrappedspace:wrapped-space`,
		`host:mockAPI.mock-region.amazonaws.com`,
		`x-amz-date:20211020T124200Z`,
		``,
		`fooinnerspace;fooleadingspace;foomultiplespace;foonospace;footabspace;footrailingspace;foowrappedspace;host;x-amz-date`,
		``,
	}, "\n")
	if canonical != want {
		t.Fatalf("canonical request\n%s\nwant\n%s", canonical, want)
	}
}

func TestSigV4URIPath(t *testing.T) {
	for raw, want := range map[string]string{
		"https://localhost:9000":        "/",
		"https://localhost":             "/",
		"localhost:9000":                "/",
		"localhost:9000/abc123":         "/abc123",
		"//localhost:9000":              "/",
		"//localhost":                   "/",
		"//localhost:9000/abc123":       "/abc123",
		"//localhost/abc123":            "/abc123",
		"localhost:9000/abc123?efg=456": "/abc123",
	} {
		u, err := url.Parse(raw)
		if err != nil {
			t.Fatal(err)
		}
		if got := getURIPath(u); got != want {
			t.Errorf("getURIPath(%q) = %q, want %q", raw, got, want)
		}
	}
	u, _ := url.Parse("https://service.region.amazonaws.com")
	u.Opaque = "//example.org/bucket/key-._~,!@#$%^&*()"
	u.RawQuery = url.Values{"some-query-key": {"value"}}.Encode()
	if got, want := getURIPath(u), "/bucket/key-._~,!@#$%^&*()"; got != want {
		t.Errorf("opaque path = %q, want %q", got, want)
	}
}

func TestSigV4StripExcessSpaces(t *testing.T) {
	for value, want := range map[string]string{
		"": "", "123": "123", "1 2 3": "1 2 3", "1 2 3 ": "1 2 3", "  1 2 3": "1 2 3",
		"1  2 3": "1 2 3", "1  23": "1 23", "1  2  3": "1 2 3", "1  2  ": "1 2", " 1  2  ": "1 2",
		"12   3": "12 3", "12   3   1": "12 3 1", "12           3     1": "12 3 1",
		"12     3       1abc123": "12 3 1abc123",
	} {
		if got := stripExcessSpaces(value); got != want {
			t.Errorf("stripExcessSpaces(%q) = %q, want %q", value, got, want)
		}
	}
}

func TestSigV4IgnoredHeaders(t *testing.T) {
	request, _ := http.NewRequest("PUT", "https://bucket.s3.amazonaws.com/key", nil)
	request.Header.Set("Expect", "100-continue")
	request.Header.Set("Authorization", "stale")
	request.Header.Set("X-Amz-Content-Sha256", unsignedPayload)
	sigV4{region: "us-east-1", service: "s3"}.sign(request, unsignedPayload, time.Unix(0, 0))
	signed := request.Header.Get("Authorization")
	if strings.Contains(signed, "expect") || strings.Contains(signed, "authorization") {
		t.Fatalf("ignored header signed: %s", signed)
	}
	if !strings.Contains(signed, "x-amz-content-sha256") {
		t.Fatalf("x-amz-content-sha256 not signed: %s", signed)
	}
}
