//go:build !unix

package asset

// Free space is unknown here, so uploads stage without the disk check.
func freeDiskBytes(string) (uint64, bool) { return 0, false }
