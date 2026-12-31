package asset

import "testing"

func TestParseSizeReadsBinaryUnits(t *testing.T) {
	for input, want := range map[string]int64{
		"1": 1, "512K": 512 << 10, "100MB": 100 << 20, "2 GiB": 2 << 30, "1t": 1 << 40,
	} {
		if got, err := ParseSize(input); err != nil || got != want {
			t.Errorf("ParseSize(%q) = %d, %v; want %d", input, got, err, want)
		}
	}
	for _, input := range []string{"", "0", "-1M", "lots", "1.5G", "9999999999T"} {
		if _, err := ParseSize(input); err == nil {
			t.Errorf("ParseSize(%q) accepted", input)
		}
	}
}

func TestMaxStoredSizeCountsEveryChunk(t *testing.T) {
	for plain, want := range map[int64]int64{
		0:             8 + 28,
		ChunkSize:     ChunkSize + 8 + 28,
		ChunkSize + 1: ChunkSize + 1 + 8 + 2*28,
	} {
		if got := MaxStoredSize(plain); got != want {
			t.Errorf("MaxStoredSize(%d) = %d; want %d", plain, got, want)
		}
	}
}
