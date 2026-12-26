package asset

import (
	"fmt"
	"strconv"
	"strings"
)

// Encrypted blobs are an 8-byte format marker, then 1 MiB plaintext chunks, each stored with
// a 12-byte nonce and a 16-byte tag. An empty file is one empty chunk.
const (
	// Magic starts every encrypted blob.
	Magic         = "VYLKAST1"
	ChunkSize     = 1 << 20
	formatMarker  = int64(len(Magic))
	chunkOverhead = 12 + 16
)

// DefaultMaxSize is the per-file limit when VYLK_ASSET_MAX_SIZE is unset.
const DefaultMaxSize = 100 << 20

// SealedSize is the stored size of a file of plain bytes once encrypted.
func SealedSize(plain int64) int64 {
	chunks := max(1, (plain+ChunkSize-1)/ChunkSize)
	return plain + formatMarker + chunks*chunkOverhead
}

// MaxStoredSize is the largest upload a plaintext limit allows once encrypted.
func MaxStoredSize(maxPlain int64) int64 { return SealedSize(maxPlain) }

// ParseSize reads a byte count with an optional K, M, G or T suffix (powers of 1024; a
// trailing B or iB is allowed).
func ParseSize(value string) (int64, error) {
	text := strings.ToUpper(strings.TrimSpace(value))
	text = strings.TrimSuffix(strings.TrimSuffix(text, "B"), "I")
	multiplier := int64(1)
	if n := len(text); n > 0 {
		if shift := strings.IndexByte("KMGT", text[n-1]); shift >= 0 {
			multiplier = 1 << (10 * (shift + 1))
			text = strings.TrimSpace(text[:n-1])
		}
	}
	number, err := strconv.ParseInt(text, 10, 64)
	if err != nil || number < 1 || number > (1<<62)/multiplier {
		return 0, fmt.Errorf("invalid size %q", value)
	}
	return number * multiplier, nil
}
