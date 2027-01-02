package httpx

import (
	"net/url"
	"strconv"
	"strings"
)

// url.Parse accepts empty and out-of-range port numbers.
func ValidPort(u *url.URL) bool {
	if u.Port() == "" {
		return !strings.HasSuffix(u.Host, ":")
	}
	port, err := strconv.ParseUint(u.Port(), 10, 16)
	return err == nil && port > 0
}
