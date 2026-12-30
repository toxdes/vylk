# Development and releases

[Engineering standards](../AGENTS.md) apply to every change. The complete detail is in [llms/development.md](llms/development.md).

## Build and test

Use the Go version in `go.mod` and the Bun version in `package.json`.

```sh
bun ci
go build ./cmd/vylk
go test ./...
go vet ./...
go tool staticcheck ./...
bun run format:check
bun run lint
bun run check:css-build
bun run test:frontend
```

After you change:

- SCSS in `frontend/styles`: run `bun run build:css`.
- Dependencies: run `python3 .github/scripts/acknowledgements.py`.
- Endpoints: update the [API reference](api/README.md).

To build a local image:

```sh
docker build --target runtime -t vylk:local -f Dockerfile.runtime .
```

## Release

1. Create `release/vX.Y.Z` from `main`. Update `VERSION` and `releases.md`, and open a PR.
2. Squash-merge it, and push the tag `vX.Y.Z` on the resulting commit.
3. The [release workflow](../.github/workflows/release.yml) publishes the packages, the image, and the website.

If a job fails, rerun it on the same tag. To go back to an earlier release, run the workflow on `main` with `rollback`.
