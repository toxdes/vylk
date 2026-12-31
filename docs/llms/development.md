# Development and releases

## Build and verify

Use Go as specified in `go.mod` and Bun as specified in `package.json`.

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

UI tests run in jsdom (`test/*.behavior.test.js`), against a temporary server
when they cross the API.

The S3 tests need a bucket. Start MinIO, set `VYLK_TEST_S3_ENDPOINT`, `VYLK_TEST_S3_BUCKET`,
`VYLK_TEST_S3_ACCESS_KEY_ID`, and `VYLK_TEST_S3_SECRET_ACCESS_KEY`, and run
`go test -run TestS3StoreLive ./internal/asset/`. Without these variables, `go test` skips them.
`internal/asset/s3compat` is a separate module that compares the client with the AWS SDK. Run
`go test ./...` in that folder.

Edit SCSS in `frontend/styles`, then run `bun run build:css`. Browser crypto
bundles are regenerated with `bun run build:crypto`. Read [AGENTS.md](../../AGENTS.md)
for module ownership and engineering standards, and update the
[API reference](../api/README.md) when changing endpoints.

`acknowledgements/` holds the license of each project whose code ships in vylk. Run
`python3 .github/scripts/acknowledgements.py` after changing Go modules or the `dependencies`
in `package.json`; CI fails until the folder matches. Update `marked.txt` and `temml.txt`
by hand when you replace those vendored files.

`python3 build.py` cross-compiles release binaries. It uses Bun to minify
and precompress web assets. `go build ./cmd/vylk` embeds the plain sources
for development.

Use the [yesb](https://github.com/toxdes/yesb) version pinned in
`release.toml`. Regenerate the downloads before each release build.
The first command writes to `artifacts/`. The second copies those files
into `dist/` alongside the Linux packages and archives.

```sh
docker buildx build --target downloads --build-arg VERSION="$(cat VERSION)" \
    --output type=local,dest=artifacts .
uvx yesb@0.3.3 build
uvx yesb@0.3.3 lint
```

For signed RPMs, pass `--env "$RPM_ENV"` before both `build` and `lint`.
Set `RPM_ENV` and `APT_ENV` to the paths of the respective signing files.
Test each repository separately with `uvx yesb@0.3.3 --env "$APT_ENV" serve apt`
and `uvx yesb@0.3.3 --env "$RPM_ENV" serve rpm`. Follow the printed Docker
commands. When the repositories use different signing keys, plan and publish
each target separately with its own env file.

To build a local runtime image:

```sh
docker build --target runtime -t vylk:local -f Dockerfile.runtime .
```

The release workflow builds the runtime image from the verified Linux binaries.
Until yesb exposes the pushed digest, Buildx pushes by digest and Cosign signs
it using GitHub OIDC. The workflow verifies the tag and commit identity before
publishing the version and `latest` tags. Retry through the workflow so an
existing version is verified without signing it again.

## CI and releases

CI checks Go formatting, modules, tests, vet, Staticcheck, and a release build, plus
frontend formatting, generated CSS, linting, unit tests, acknowledgements, and
release workflow tests. It also compares the S3 client with the AWS SDK and runs it
against MinIO. Protect `main` with pull requests and the latest commit's
successful `CI / checks` status; disable direct and force pushes.

For a stable release:

1. Create `release/vX.Y.Z` from `main`, update `VERSION`, and open a PR.
   Add its change list and source link to `releases.md` before merging.
2. Squash-merge it, then tag and push `vX.Y.Z` on the resulting `main` commit.
3. The [release workflow](../../.github/workflows/release.yml) validates the version,
   creates a GitHub Release from the tagged `releases.md` entry, attaches artifacts with yesb,
   publishes packages and the signed container image, then dispatches deployment hooks.

In Actions, run Release with the default `validate` mode and leave both
rollback fields empty. This checks the selected ref's version and release
notes, builds downloads and unsigned packages, runs lint and checksum checks,
and builds both runtime images locally on the runner. It uses no release
secrets and skips uploads, signing, publishing and deployment.

Set `DOCKER_USERNAME` to the Docker ID and `DOCKER_PAT` to a read/write access
token for that account in the `ci-approval` environment. Tagged releases check
the login before publishing packages. If Docker Hub rejects the credentials,
update both secrets and rerun the failed jobs on the same tag.

To redeploy an existing stable tag, select `rollback` on `main`, enter the
tag and confirm with `ROLLBACK <tag>`. This only dispatches deployment hooks.
Normal releases reject older versions.

Store hooks in the `ci-approval` environment as
`VYLK_DEPLOY_HOOK_<DESTINATION>_URL` and map each secret to the same variable
in the deploy step of `release.yml`. Hooks must use HTTPS, accept a JSON `POST`, and return
`2xx`. Failed hooks retry five times at five-minute intervals. Receivers must
deduplicate the stable `Idempotency-Key` header / `idempotency_key` field because
timeouts and workflow reruns can resend a successful request. Each new rollback
dispatch gets a distinct key. Rerun the same workflow to retry that rollback.

The [nightly workflow](../../.github/workflows/nightly.yml) runs at 02:17
Asia/Kolkata, publishing a moving `Nightly` pre-release with Linux archives and
checksums. Set repository variable `NIGHTLY_ENABLED=false` to disable its
scheduled runs; manual runs remain available.

## Landing page

`vylk-lander` is a separate static site. Cloudflare Pages runs `./build.sh` and
publishes `dist`. The build selects the latest stable release, fetches `docs/`
from that release tag, and renders the user guides, the command-line reference,
and the API reference in the lander's styles. Generated HTML is not committed.
See the lander repository's README for version overrides and local previews.

The lander also builds a **Releases** page from [`releases.md`](../../releases.md).
Copy the release PR’s change list verbatim. For older releases without a list,
summarize the tagged changes and link to the comparison. The build reads
this history from `main` and only displays versions up to the selected stable release.
Local previews read it from the same
`VYLK_API_SOURCE` checkout as the docs. Publish the history before deploying
the updated lander.
