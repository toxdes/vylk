package auth

import (
	"net/http/httptest"
	"testing"
)

func TestTheAddressTheTrustedProxyAddsCounts(t *testing.T) {
	for name, test := range map[string]struct {
		trust  bool
		values []string
		want   string
	}{
		"one address":               {true, []string{"203.0.113.7"}, "203.0.113.7"},
		"an address the client set": {true, []string{"198.51.100.1, 203.0.113.7"}, "203.0.113.7"},
		"in a header of its own":    {true, []string{"198.51.100.1", "203.0.113.7"}, "203.0.113.7"},
		"with a port":               {true, []string{"203.0.113.7:4711"}, "203.0.113.7"},
		"IPv6 with a port":          {true, []string{"[2001:db8::7]:4711"}, "2001:db8::7"},
		"no address":                {true, []string{"unknown"}, "192.0.2.1"},
		"without a trusted proxy":   {false, []string{"198.51.100.1"}, "192.0.2.1"},
	} {
		t.Run(name, func(t *testing.T) {
			limiter, err := NewRateLimiter(nil, test.trust)
			if err != nil {
				t.Fatal(err)
			}
			request := httptest.NewRequest("POST", "/api/login", nil)
			for _, value := range test.values {
				request.Header.Add("X-Forwarded-For", value)
			}
			if len(test.values) > 0 {
				request.Header.Set("X-Real-IP", "198.51.100.9") // Passed on from the client.
			}
			if got := limiter.RealIP(request); got != test.want {
				t.Fatalf("address = %q, want %q", got, test.want)
			}
		})
	}
}
