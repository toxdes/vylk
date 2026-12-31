package asset

import (
	"regexp"
	"strconv"
)

// Range is the inclusive span of bytes one response carries.
type Range struct{ Start, End int64 }

func (r Range) Length() int64 { return r.End - r.Start + 1 }

var rangePattern = regexp.MustCompile(`^bytes=(\d{0,15})-(\d{0,15})$`)

// ParseRange reads a Range header against a file of size bytes. A nil range means the whole
// file: no header, or a form such as several ranges that a server may ignore. ok is false when
// the range lies past the end. Mirrors parseRange in
// internal/web/static/js/core/asset-response-policy.js; testdata/ranges.json pins both.
func ParseRange(header string, size int64) (_ *Range, ok bool) {
	match := rangePattern.FindStringSubmatch(header)
	if match == nil || match[1] == "" && match[2] == "" {
		return nil, true
	}
	first, _ := strconv.ParseInt(match[1], 10, 64)
	last, _ := strconv.ParseInt(match[2], 10, 64)
	switch {
	case match[1] == "":
		// The last bytes of the file.
		first, last = max(0, size-last), size-1
	case match[2] == "":
		last = size - 1
	case last < first:
		return nil, true
	}
	last = min(last, size-1)
	if first > last {
		return nil, false
	}
	return &Range{first, last}, true
}
