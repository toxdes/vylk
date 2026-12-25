// Package acknowledgements holds the licenses of the projects whose code ships in Vylk, one
// file per project. .github/scripts/acknowledgements.py writes them.
package acknowledgements

import (
	"embed"
	"io/fs"
	"strings"
)

//go:embed *.txt
var files embed.FS

const intro = "Vylk is MIT licensed. It includes code from the projects below, each under its own license.\n"

// Text is every project's licenses after a short introduction, in file name order.
func Text() string {
	names, err := fs.Glob(files, "*.txt")
	if err != nil {
		panic(err)
	}
	var text strings.Builder
	text.WriteString(intro)
	for _, name := range names {
		data, err := files.ReadFile(name)
		if err != nil {
			panic(err)
		}
		text.WriteString("\n" + strings.Repeat("=", 72) + "\n\n")
		text.Write(data)
	}
	return text.String()
}
