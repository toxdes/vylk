//go:build unix

package asset

import "syscall"

func freeDiskBytes(dir string) (uint64, bool) {
	var stat syscall.Statfs_t
	if err := syscall.Statfs(dir, &stat); err != nil {
		return 0, false
	}
	// The field types differ by OS, hence the conversions.
	return uint64(stat.Bavail) * uint64(stat.Bsize), true
}
