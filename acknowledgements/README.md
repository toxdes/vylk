# Acknowledgements

vylk includes code from the projects in this folder. Each file names a project, its version
and license, and holds the project's own license files.

`python3 .github/scripts/acknowledgements.py` writes the files for the Go modules in the
binary and the npm packages in the browser app. CI runs it with `--check`.
Update `feather.txt`, `go.txt`, `marked.txt`, `seclists.txt` and `temml.txt` by hand
when Go's license or a copied file changes.

The app shows the same text at `/licenses`, and `vylk --licenses` prints it.
