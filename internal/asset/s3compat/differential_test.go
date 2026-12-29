// Package s3compat checks Vylk's S3 signer against the AWS SDK's. It is its own module, so
// the SDK never enters Vylk's build.
package s3compat

import (
	"context"
	"fmt"
	"math/rand/v2"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/aws/aws-sdk-go-v2/aws"
	v4 "github.com/aws/aws-sdk-go-v2/aws/signer/v4"
	"github.com/aws/smithy-go/encoding/httpbinding"

	"vylk/internal/asset"
)

type requestSpec struct {
	method, scheme, host, path, rawQuery string
	headers                              [][2]string
	contentLength                        int64
	payloadHash                          string
	credentials                          asset.Credentials
	region                               string
	at                                   time.Time
}

const keyRunes = "abcXYZ019-._~ +%/!*'()&$@=;:,?#[]éü漢字😀\t"

func pick[T any](r *rand.Rand, values ...T) T { return values[r.IntN(len(values))] }

func randomText(r *rand.Rand, alphabet string, max int) string {
	runes := []rune(alphabet)
	var out strings.Builder
	for range 1 + r.IntN(max) {
		out.WriteRune(runes[r.IntN(len(runes))])
	}
	return out.String()
}

func randomSpec(r *rand.Rand) requestSpec {
	spec := requestSpec{
		method: pick(r, "GET", "PUT", "DELETE", "HEAD"),
		scheme: pick(r, "https", "http"),
		host:   pick(r, "bucket.s3.us-west-2.amazonaws.com", "minio:9000", "localhost:443", "storage.example:80", "[::1]:9000"),
		region: pick(r, "us-east-1", "eu-central-1", "auto"),
		at:     time.Unix(r.Int64N(4_000_000_000), 0),
		credentials: asset.Credentials{
			AccessKeyID:     randomText(r, "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567", 20),
			SecretAccessKey: randomText(r, "abcXYZ019+/=", 40),
		},
		payloadHash: pick(r, "UNSIGNED-PAYLOAD", "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"),
	}
	if r.IntN(2) == 0 {
		spec.credentials.SessionToken = randomText(r, "abcXYZ019+/= ", 60)
	}
	spec.path = "/" + pick(r, "", "bucket/") + randomText(r, keyRunes, 24)
	if r.IntN(3) == 0 {
		query := make([]string, 1+r.IntN(4))
		for i := range query {
			query[i] = httpbinding.EscapePath(randomText(r, keyRunes, 6), true) + "=" + httpbinding.EscapePath(randomText(r, keyRunes, 6), true)
		}
		spec.rawQuery = strings.Join(query, "&")
	}
	if spec.method == "PUT" {
		spec.contentLength = r.Int64N(6 << 30)
	}
	headers := []string{"Content-Type", "Range", "X-Amz-Meta-Name", "X-Amz-Meta-Note", "Cache-Control", "Expect", "User-Agent", "X-Amz-Content-Sha256", "Content-Length"}
	for range r.IntN(5) {
		spec.headers = append(spec.headers, [2]string{pick(r, headers...), randomText(r, "ab c\t  =+,;", 12)})
	}
	return spec
}

func (spec requestSpec) build(t *testing.T) *http.Request {
	request, err := http.NewRequest(spec.method, spec.scheme+"://"+spec.host+"/", nil)
	if err != nil {
		t.Fatal(err)
	}
	request.URL.Path = spec.path
	request.URL.RawPath = httpbinding.EscapePath(spec.path, false)
	request.URL.RawQuery = spec.rawQuery
	request.ContentLength = spec.contentLength
	for _, header := range spec.headers {
		request.Header.Add(header[0], header[1])
	}
	return request
}

func TestPresignMatchesSDK(t *testing.T) {
	random := rand.New(rand.NewPCG(3, 4))
	sdk := v4.NewSigner(func(options *v4.SignerOptions) { options.DisableURIPathEscaping = true })
	for i := range 5000 {
		spec := randomSpec(random)
		payloadHash := "UNSIGNED-PAYLOAD"
		spec.headers = nil
		if random.IntN(2) == 0 {
			payloadHash = fmt.Sprintf("%064x", random.Uint64())
			spec.headers = [][2]string{{"X-Amz-Content-Sha256", payloadHash}}
		}
		expires := time.Duration(1+random.IntN(604800)) * time.Second
		ours, theirs := spec.build(t), spec.build(t)
		asset.PresignS3Request(ours, spec.credentials, spec.region, spec.at, expires)
		query := theirs.URL.Query()
		query.Set("X-Amz-Expires", fmt.Sprint(int64(expires/time.Second)))
		theirs.URL.RawQuery = query.Encode()
		signed, _, err := sdk.PresignHTTP(context.Background(), aws.Credentials{
			AccessKeyID:     spec.credentials.AccessKeyID,
			SecretAccessKey: spec.credentials.SecretAccessKey,
			SessionToken:    spec.credentials.SessionToken,
		}, theirs, payloadHash, "s3", spec.region, spec.at)
		if err != nil {
			t.Fatal(err)
		}
		if ours.URL.String() != signed {
			t.Fatalf("case %d differs\nours   %s\ntheirs %s\nspec %s", i, ours.URL, signed, fmt.Sprintf("%+v", spec))
		}
	}
}

func TestSignerMatchesSDK(t *testing.T) {
	random := rand.New(rand.NewPCG(1, 2))
	sdk := v4.NewSigner(func(options *v4.SignerOptions) { options.DisableURIPathEscaping = true })
	for i := range 5000 {
		spec := randomSpec(random)
		ours, theirs := spec.build(t), spec.build(t)
		asset.SignS3Request(ours, spec.credentials, spec.region, spec.payloadHash, spec.at)
		err := sdk.SignHTTP(context.Background(), aws.Credentials{
			AccessKeyID:     spec.credentials.AccessKeyID,
			SecretAccessKey: spec.credentials.SecretAccessKey,
			SessionToken:    spec.credentials.SessionToken,
		}, theirs, spec.payloadHash, "s3", spec.region, spec.at)
		if err != nil {
			t.Fatal(err)
		}
		for _, name := range []string{"Authorization", "X-Amz-Date", "X-Amz-Security-Token"} {
			if ours.Header.Get(name) != theirs.Header.Get(name) {
				t.Fatalf("case %d %s differs\nours   %q\ntheirs %q\nspec %s", i, name, ours.Header.Get(name), theirs.Header.Get(name), fmt.Sprintf("%+v", spec))
			}
		}
		if ours.URL.String() != theirs.URL.String() || ours.Host != theirs.Host {
			t.Fatalf("case %d URL differs\nours   %s %s\ntheirs %s %s", i, ours.Host, ours.URL, theirs.Host, theirs.URL)
		}
	}
}
