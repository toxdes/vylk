# Command-line reference

## Synopsis

```text
vylk [--no-browser]
vylk --version
vylk --licenses
```

`vylk` runs the server in the foreground until it receives `SIGINT` or `SIGTERM`. Configuration comes from environment variables. vylk has no configuration file and no subcommands.

## Options

| Option                        | Effect                                                                                                             |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| `--no-browser`                | Do not open a browser after startup. Equivalent to `VYLK_NO_BROWSER=1`.                                            |
| `--version`, `-version`, `-v` | Print the version and exit. vylk reads no configuration and opens no files.                                        |
| `--licenses`, `-licenses`     | Print the licenses of the projects whose code vylk includes, and exit. The app shows the same text at `/licenses`. |

vylk ignores every other argument.

## Environment variables

| Variable                        | Default                 | Description                                                                                                                                                                                                                                                            |
| ------------------------------- | ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `VYLK_PASSWORD`                 | None                    | Password for sign-in and for encryption setup. Required until the vault is encrypted. After encryption, it authorizes only `POST /api/vault/reset`.                                                                                                                    |
| `VYLK_PASSWORD_FILE`            | Unset                   | Path to a file that contains the password. When set, vylk reads the password from this file and ignores `VYLK_PASSWORD`. One trailing line break is removed.                                                                                                           |
| `PORT`                          | `8080`                  | TCP port. vylk listens on all network interfaces.                                                                                                                                                                                                                      |
| `VYLK_DIR`                      | `./notes`               | Notes folder. vylk creates it if it does not exist. A relative path is resolved against the working directory.                                                                                                                                                         |
| `VYLK_DB`                       | `./vylk.db`             | SQLite database file. A relative path is resolved against the working directory.                                                                                                                                                                                       |
| `VYLK_ASSET_DIR`                | `VYLK_DIR/.vylk-assets` | Folder for attached files and for uploads that have not finished. With S3 storage, only unfinished uploads stay here.                                                                                                                                                  |
| `VYLK_ASSET_MAX_SIZE`           | No limit                | Largest file the server accepts. A number of bytes, or a number with `K`, `M`, `G`, or `T` (powers of 1024). Any other value stops startup. With or without a limit, vylk refuses a file that needs more than 80% of the free space in `VYLK_ASSET_DIR`.               |
| `VYLK_ASSET_STORE`              | `local`                 | Where complete files are kept: `local` keeps them in `VYLK_ASSET_DIR`, and `s3` keeps them in an S3 bucket. See [S3 storage](#s3-storage).                                                                                                                             |
| `VYLK_APP_NAME`                 | `VYLK`                  | Name shown in the app and used for the installed app. At most 64 characters, with no control characters. Changes apply after a restart.                                                                                                                                |
| `VYLK_NO_BROWSER`               | Unset                   | Set to `1` to skip opening a browser. Any other value has no effect.                                                                                                                                                                                                   |
| `VYLK_TRUST_PROXY`              | Unset                   | Set to `1` when a trusted reverse proxy sends every request. See [Reverse proxy headers](#reverse-proxy-headers). Any other value has no effect.                                                                                                                       |
| `VYLK_REQUIRE_STRONG_PASSWORDS` | `false`                 | When true, vylk refuses to start with a weak `VYLK_PASSWORD`, and browsers reject weak encryption passwords.                                                                                                                                                           |
| `VYLK_DISABLE_VAULT_CHANGES`    | `false`                 | When true, the API rejects encryption setup, password and recovery key changes, vault reset, and device sign-out. Sign-in, notes, and an existing encrypted vault keep working. vylk refuses to start with this setting while an encryption conversion is in progress. |
| `VYLK_AI_CONCURRENCY`           | `4`                     | Maximum AI provider requests that run at the same time on this server, including tests and checks. An integer from 1 to 8. Any other value stops startup.                                                                                                              |
| `VYLK_AI_DEBUG`                 | Unset                   | Set to `1` to log AI provider requests and responses to standard error, up to 16 MiB. The log contains note text and prompts. Use it only to debug a provider.                                                                                                         |
| `ARTIFICIAL_RTT_DELAY_MS`       | `0`                     | Development only. Delays each request, except the event stream, by this many milliseconds. Values above 60000 are treated as 60000.                                                                                                                                    |

`VYLK_REQUIRE_STRONG_PASSWORDS` and `VYLK_DISABLE_VAULT_CHANGES` accept `true`, `false`, `1`, `0`, and the other values that Go's `strconv.ParseBool` accepts. Any other value stops startup.

A password is strong when it has at least 8 characters, a capital letter from A to Z, and an ASCII punctuation symbol such as `!`, `#` or `~`. A space does not count as a symbol.

Variables whose description says so also accept `NAME_FILE`, the path to a file that holds the value. One trailing line break is removed.

### S3 storage

With `VYLK_ASSET_STORE=s3`, vylk keeps complete files in a bucket of Amazon S3 or of a service that offers the same API, such as MinIO, Cloudflare R2, or Backblaze B2. At startup, vylk checks that it can read the bucket, write an object, and delete it.

| Variable                   | Default              | Description                                                                                                                       |
| -------------------------- | -------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `VYLK_S3_BUCKET`           | None                 | Bucket name. Required.                                                                                                            |
| `VYLK_S3_ENDPOINT`         | Amazon S3            | Service URL, such as `https://ACCOUNT.r2.cloudflarestorage.com`. An `http` or `https` URL with no path.                           |
| `VYLK_S3_PREFIX`           | None                 | Prefix for every object key, such as `vylk/`, to share a bucket with other data.                                                  |
| `VYLK_S3_FORCE_PATH_STYLE` | `false`              | When true, vylk puts the bucket in the URL path instead of the host name. MinIO usually needs it.                                 |
| `AWS_REGION`               | `AWS_DEFAULT_REGION` | Bucket region. Required for Amazon S3. With `VYLK_S3_ENDPOINT` set, the default is `us-east-1`, which most other services accept. |
| `AWS_ACCESS_KEY_ID`        | None                 | Access key ID. Required.                                                                                                          |
| `AWS_SECRET_ACCESS_KEY`    | None                 | Secret access key. Required. Accepts `AWS_SECRET_ACCESS_KEY_FILE`.                                                                |
| `AWS_SESSION_TOKEN`        | None                 | Session token for temporary credentials. Accepts `AWS_SESSION_TOKEN_FILE`.                                                        |

Each stored file must be under 5 TiB, the largest object S3 stores. In an encrypted vault, each stored file is larger than the original by 8 bytes plus 28 bytes for each MiB.

vylk uploads large files in parts, and aborts uploads that did not finish within 7 days. On Amazon S3, the access key needs `s3:GetObject`, `s3:PutObject`, `s3:DeleteObject`, `s3:ListMultipartUploadParts`, `s3:AbortMultipartUpload`, `s3:ListBucket`, and `s3:ListBucketMultipartUploads`.

#### Send files straight to the bucket

Files can go straight between the browser and the bucket, so they use no disk space or bandwidth on the vylk server. This needs:

- A bucket address that your devices can reach. If you open vylk over HTTPS, the address must be HTTPS too.
- A CORS rule on the bucket, which lets the page read and send files there. vylk does not change your bucket, so add the rule yourself.

vylk finds out on its own whether this works, and marks files sent this way **Direct** in the list of uploads. When it does not, or when the bucket does not check the checksum of what it receives, files go through the server, and need free space in `VYLK_ASSET_DIR` until they are in the bucket. Thumbnails always go through the server.

Use this rule, with the address where you open vylk:

```json
[
  {
    "AllowedOrigins": ["https://notes.example.com"],
    "AllowedMethods": ["GET", "PUT"],
    "AllowedHeaders": ["range", "x-amz-content-sha256"],
    "MaxAgeSeconds": 3600
  }
]
```

- **Amazon S3**: open the bucket, select **Permissions**, and then edit **Cross-origin resource sharing (CORS)**.
- **Cloudflare R2**: open the bucket, select **Settings**, and then **Add CORS policy** under **CORS Policy**. Paste the rule in the **JSON** tab.
- **Backblaze B2** and other services with the S3 CORS API: save the rule as `cors.json` in the form `{"CORSRules": [...]}`, and then run `aws s3api put-bucket-cors --endpoint-url ENDPOINT --bucket BUCKET --cors-configuration file://cors.json`. This replaces the rules that the bucket has.
- **MinIO**: every address is allowed by default. To allow only yours, set `MINIO_API_CORS_ALLOW_ORIGIN` on the MinIO server.

The bucket stays private. For each request, vylk checks that you are signed in, and then signs a URL for one file. The URL works for up to 1 hour; until then, anyone who has the URL can use it. In an encrypted vault, files that you add are encrypted before they leave the browser.

### Reverse proxy headers

With `VYLK_TRUST_PROXY=1`, vylk uses these request headers:

- `X-Forwarded-For`, then `X-Real-IP`, as the client address for sign-in rate limiting.
- `X-Forwarded-Proto: https` to mark session cookies as `Secure`.

A client that reaches vylk directly can set these headers to any value. Enable this setting only when the port is not reachable except through the proxy.

## Files

| Path                                     | Contents                                                                                                                                                                     |
| ---------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `VYLK_DIR/ID.md`                         | Plaintext mode. One Markdown file for each note, named by note ID.                                                                                                           |
| `VYLK_DIR/.vylk-vault/epoch-N/ID.md.enc` | Encrypted mode. One encrypted envelope for each note, grouped by vault epoch.                                                                                                |
| `VYLK_DIR/.vylk-vault-archives/`         | Old ciphertext from a vault reset. Each archive is deleted 30 days after the reset. **Preferences** > **Files** can delete its files earlier.                                |
| `VYLK_ASSET_DIR/`                        | Attached files and their thumbnails, one file each, named by ID. Encrypted in an encrypted vault, except files added before encryption was turned on until you encrypt them. |
| `VYLK_ASSET_DIR/.staging/`               | Uploads that have not finished. An upload is abandoned after 7 days without progress, or when the device that started it signs out.                                          |
| `VYLK_DB`                                | Note metadata, preferences, sessions, devices, sync history, and encryption key wrappers.                                                                                    |
| `VYLK_DB.pre-migration-vN-TIMESTAMP.db`  | Copy of the database taken before a schema migration, in the same folder as `VYLK_DB`. vylk keeps the three newest copies.                                                   |

Back up `VYLK_DIR`, `VYLK_DB`, and `VYLK_ASSET_DIR` together. With S3 storage, back up the bucket as well. For the procedure, see [Back up your notes](how-to.md#back-up-your-notes).

## Startup and shutdown

At startup, vylk:

1. Exits with an error if a removed server-side encryption setting is present.
2. Creates `VYLK_DIR` if necessary and opens `VYLK_DB`.
3. Applies pending database migrations, after it saves a pre-migration copy of the database.
4. Finishes interrupted file operations and encryption cleanup.
5. Listens on `PORT` and prints `vylk running on :PORT (notes: DIR, db: DB)`.
6. Opens `http://127.0.0.1:PORT/` in the default browser, unless `--no-browser` or `VYLK_NO_BROWSER=1` is set. On Linux, vylk runs `xdg-open`. On macOS, it runs `open`. On Windows, it uses `rundll32`.

On `SIGINT` or `SIGTERM`, vylk prints `shutting down...` and waits up to 5 seconds for open requests to finish. Stopping vylk does not close the browser.

## Startup errors

vylk prints the error and exits with status 1.

| Message                                                                                              | Cause                                                                                                                                                            |
| ---------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `VYLK_PASSWORD environment variable is required until the vault is encrypted`                        | No password is set, and the vault is not encrypted.                                                                                                              |
| `password: open PATH: no such file or directory`                                                     | `VYLK_PASSWORD_FILE` points to a file that does not exist.                                                                                                       |
| `VYLK_PASSWORD must be strong when VYLK_REQUIRE_STRONG_PASSWORDS is enabled`                         | `VYLK_REQUIRE_STRONG_PASSWORDS` is true, and the password is not strong.                                                                                         |
| `VYLK_DISABLE_VAULT_CHANGES cannot be enabled while a vault migration is in progress`                | An encryption conversion is unfinished. Finish it, or start without this setting.                                                                                |
| `NAME is no longer supported: server-side encryption was removed; ...`                               | A removed server-side encryption setting is set. See [Server-side encryption from earlier versions](encryption.md#server-side-encryption-from-earlier-versions). |
| `notes storage: server-side encryption metadata found; ...`                                          | The notes folder contains files from removed server-side encryption.                                                                                             |
| `app name: VYLK_APP_NAME must be at most 64 characters`                                              | `VYLK_APP_NAME` is too long.                                                                                                                                     |
| `asset storage: S3 bucket NAME: the bucket does not exist: ...`                                      | `VYLK_S3_BUCKET` names no bucket at the endpoint, or the region is wrong.                                                                                        |
| `asset storage: S3 bucket NAME: access denied; check the credentials, region and bucket policy: ...` | The access key cannot read, write, and delete in the bucket.                                                                                                     |
| `VYLK_ASSET_MAX_SIZE must leave files under 5 TiB with S3 storage, ...`                              | `VYLK_ASSET_MAX_SIZE` is too large for S3 storage.                                                                                                               |
| `server: listen tcp :PORT: bind: address already in use`                                             | Another program uses the port. Set `PORT` to a free port.                                                                                                        |

## Docker image

The image `toxdes/vylk` is published for Linux on `amd64` and `arm64`. Each release has a version tag, such as `toxdes/vylk:__VYLK_VERSION__`, and the newest release is also tagged `latest`.

| Setting      | Value           |
| ------------ | --------------- |
| Entry point  | `/vylk`         |
| Exposed port | `8080`          |
| Volume       | `/data`         |
| `PORT`       | `8080`          |
| `VYLK_DIR`   | `/data/notes`   |
| `VYLK_DB`    | `/data/vylk.db` |
| Stop signal  | `SIGTERM`       |

The image has no shell and no browser. Pass `VYLK_PASSWORD` or `VYLK_PASSWORD_FILE` with `-e`. To keep your notes when you replace the container, mount the same volume at `/data`.
