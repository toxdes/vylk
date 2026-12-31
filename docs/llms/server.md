# Running a vylk server

Everything needed to install, configure, back up, and update vylk. The install commands are in [Getting started](../getting-started.md#install-vylk). To set up a server from start to end, with HTTPS and a system service or Docker Compose, follow [Set up a vylk server](server-setup.md).

## The program and the app

The vylk program is a small web server. It stores your notes and sends them to the app. The app is the page that you open in your browser at an address such as `http://localhost:8080`.

The program and the browser can be on the same computer or on different devices. For example, vylk can run on a home server while you write on your laptop and your phone. Every device uses the same notes.

vylk has no user accounts. One password protects the whole app, and everyone who knows that password can read and change every note. vylk does not support shared notebooks or several users.

## Where your notes are stored

vylk keeps your notes in two places on the computer that runs the program:

- The notes folder holds one file for each note. The file contains the note text in Markdown. Its name is the note ID, such as `0f2e4f4b1e33db362bc94813757060bd.md`. You can open these files in any text editor.
- The database file, `vylk.db`, holds everything else. This includes note titles, tags, pins, your preferences, signed-in devices, and the history that vylk uses to sync your devices.

Attached files are in the folder `.vylk-assets` inside the notes folder, unless you choose another folder or an S3 bucket for them.

No part is complete without the others. A backup must contain all of them, copied at the same time. To find out how, read [Back up your notes](#back-up-your-notes).

By default, the notes folder and the database file are in the folder where you start vylk. To choose other locations, set `VYLK_DIR` and `VYLK_DB`. The [command-line reference](#environment-variables) lists every setting.

When you turn on encryption, the server stores titles, tags, note text, and new files only in encrypted form. For details, read [End-to-end encryption](encryption.md).

## Synopsis

```text
vylk [--no-browser]
vylk --version
vylk --licenses
vylk reset-password
```

`vylk` runs the server in the foreground until it receives `SIGINT` or `SIGTERM`. Configuration comes from environment variables. vylk has no configuration file. `reset-password` is the only subcommand. See [Reset a forgotten password](#reset-a-forgotten-password).

## Options

| Option                        | Effect                                                                                                             |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| `--no-browser`                | Do not open a browser after startup. Equivalent to `VYLK_NO_BROWSER=1`.                                            |
| `--version`, `-version`, `-v` | Print the version and exit. vylk reads no configuration and opens no files.                                        |
| `--licenses`, `-licenses`     | Print the licenses of the projects whose code vylk includes, and exit. The app shows the same text at `/licenses`. |

vylk ignores every other argument.

## Environment variables

| Variable                        | Default                 | Description                                                                                                                                                                                                                                                                                                                                      |
| ------------------------------- | ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `VYLK_PASSWORD`                 | None                    | Starting password. Required until someone chooses a password in vylk, and ignored after that. See [Password rule](#password-rule).                                                                                                                                                                                                               |
| `VYLK_PASSWORD_FILE`            | Unset                   | Path to a file that contains the starting password. When set, vylk reads the password from this file and ignores `VYLK_PASSWORD`. One trailing line break is removed.                                                                                                                                                                            |
| `PORT`                          | `8080`                  | TCP port. vylk listens on all network interfaces.                                                                                                                                                                                                                                                                                                |
| `VYLK_DIR`                      | `./notes`               | Notes folder. vylk creates it if it does not exist. A relative path is resolved against the working directory.                                                                                                                                                                                                                                   |
| `VYLK_DB`                       | `./vylk.db`             | SQLite database file. A relative path is resolved against the working directory.                                                                                                                                                                                                                                                                 |
| `VYLK_ASSET_DIR`                | `VYLK_DIR/.vylk-assets` | Folder for attached files and for uploads that have not finished. With S3 storage, only unfinished uploads stay here.                                                                                                                                                                                                                            |
| `VYLK_ASSET_MAX_SIZE`           | 5 TiB                   | Largest file the server accepts, at most 5 TiB. A number of bytes, or a number with `K`, `M`, `G`, or `T` (powers of 1024). Any other or larger value stops startup. vylk also refuses a file that needs more than 80% of the free space in `VYLK_ASSET_DIR`, unless the file goes [straight to the bucket](#send-files-straight-to-the-bucket). |
| `VYLK_ASSET_STORE`              | `local`                 | Where complete files are kept: `local` keeps them in `VYLK_ASSET_DIR`, and `s3` keeps them in an S3 bucket. Any other value stops startup. See [S3 storage](#s3-storage).                                                                                                                                                                        |
| `VYLK_APP_NAME`                 | `VYLK`                  | Name shown in the app and used for the installed app. At most 64 characters, with no control characters. Changes apply after a restart.                                                                                                                                                                                                          |
| `VYLK_NO_BROWSER`               | Unset                   | Set to `1` to skip opening a browser. Any other value has no effect.                                                                                                                                                                                                                                                                             |
| `VYLK_TRUST_PROXY`              | Unset                   | Set to `1` when a trusted reverse proxy sends every request. See [Reverse proxy headers](#reverse-proxy-headers). Any other value has no effect.                                                                                                                                                                                                 |
| `VYLK_REQUIRE_STRONG_PASSWORDS` | `false`                 | When true, vylk refuses to start while `VYLK_PASSWORD` is in use and breaks the [password rule](#password-rule). To start again, set a stronger `VYLK_PASSWORD`. Your notes stay.                                                                                                                                                                |
| `VYLK_DISABLE_VAULT_CHANGES`    | `false`                 | When true, the API rejects encryption setup, password and recovery key changes, and device sign-out. Sign-in, notes, and an existing encrypted vault keep working. vylk refuses to start with this setting while an encryption conversion is in progress.                                                                                        |
| `VYLK_AI_CONCURRENCY`           | `4`                     | Maximum AI provider requests that run at the same time on this server, including tests and checks. An integer from 1 to 8. Any other value stops startup.                                                                                                                                                                                        |
| `VYLK_AI_DEBUG`                 | Unset                   | Set to `1` to log AI provider requests and responses to standard error, up to 16 MiB. The log contains note text and prompts. Use it only to debug a provider.                                                                                                                                                                                   |
| `ARTIFICIAL_RTT_DELAY_MS`       | `0`                     | Development only. Delays each request, except the event stream, by this many milliseconds. Values above 60000 are treated as 60000.                                                                                                                                                                                                              |

`VYLK_REQUIRE_STRONG_PASSWORDS` and `VYLK_DISABLE_VAULT_CHANGES` accept `true`, `false`, `1`, `0`, and the other values that Go's `strconv.ParseBool` accepts. Any other value stops startup.

### Password rule

A new password needs at least 12 characters, 5 of them different, and at most 1024 bytes. It must not be on a list of common passwords. The app and `vylk reset-password` always apply this rule. `VYLK_REQUIRE_STRONG_PASSWORDS` applies it to `VYLK_PASSWORD`. Passwords chosen in an earlier version keep working.

`VYLK_PASSWORD` is only the starting password. As soon as someone chooses a password in vylk, `VYLK_PASSWORD` never opens that database again, whatever its value, and vylk starts without it.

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

- The last address in `X-Forwarded-For`, then `X-Real-IP`, as the client address for sign-in rate limiting. The last address is the one that your proxy added. With two proxies in a row, configure the inner one to pass the address of the client.
- `X-Forwarded-Proto: https` to mark session cookies as `Secure`.

A client that reaches vylk directly can set these headers to any value. Enable this setting only when the port is not reachable except through the proxy.

## Files

| Path                                     | Contents                                                                                                                                                                                                                                |
| ---------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `VYLK_DIR/ID.md`                         | Plaintext mode. One Markdown file for each note, named by note ID.                                                                                                                                                                      |
| `VYLK_DIR/.vylk-vault/epoch-N/ID.md.enc` | Encrypted mode. One encrypted envelope for each note, grouped by vault epoch.                                                                                                                                                           |
| `VYLK_DIR/.vylk-vault-archives/`         | Old ciphertext from a vault reset in an earlier version. Each archive is deleted 30 days after that reset. **Preferences** > **Files** can delete its files earlier.                                                                    |
| `VYLK_ASSET_DIR/`                        | Attached files and their thumbnails, one file each, named by ID. Encrypted in an encrypted vault, except files added before encryption was turned on until you encrypt them.                                                            |
| `VYLK_ASSET_DIR/.staging/`               | Uploads that have not finished. An upload is abandoned after 7 days without progress, or when the device that started it signs out. A device that still has the file starts the upload again. vylk keeps a file whose last byte it has. |
| `VYLK_DB`                                | Note metadata, preferences, sessions, devices, sync history, and encryption key wrappers.                                                                                                                                               |
| `VYLK_DB.pre-migration-vN-TIMESTAMP.db`  | Copy of the database taken before a schema migration, in the same folder as `VYLK_DB`. vylk keeps the three newest copies.                                                                                                              |

Back up `VYLK_DIR`, `VYLK_DB`, and `VYLK_ASSET_DIR` together. With S3 storage, back up the bucket as well. For the procedure, see [Back up your notes](#back-up-your-notes).

## Startup and shutdown

At startup, vylk:

1. Exits with an error if a removed server-side encryption setting is present.
2. Creates `VYLK_DIR` if necessary and opens `VYLK_DB`.
3. Applies pending database migrations, after it saves a pre-migration copy of the database.
4. Finishes interrupted file operations and encryption cleanup. If the cleanup fails, vylk starts and tries it again every 30 seconds.
5. Listens on `PORT` and prints `vylk running on :PORT (notes: DIR, db: DB)`.
6. Opens `http://127.0.0.1:PORT/` in the default browser, unless `--no-browser` or `VYLK_NO_BROWSER=1` is set. On Linux, vylk runs `xdg-open`. On macOS, it runs `open`. On Windows, it uses `rundll32`.

On `SIGINT` or `SIGTERM`, vylk prints `shutting down...` and waits up to 5 seconds for open requests to finish. Stopping vylk does not close the browser.

## Startup errors

vylk prints the error and exits with status 1.

| Message                                                                                              | Cause                                                                                                                                                            |
| ---------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `VYLK_PASSWORD environment variable is required until you choose your own password`                  | No starting password is set, and nobody has chosen a password in vylk.                                                                                           |
| `password: open PATH: no such file or directory`                                                     | `VYLK_PASSWORD_FILE` points to a file that does not exist.                                                                                                       |
| `VYLK_PASSWORD is too weak: ...`                                                                     | `VYLK_REQUIRE_STRONG_PASSWORDS` is true, nobody has chosen a password in vylk, and the password breaks the [password rule](#password-rule).                      |
| `VYLK_DISABLE_VAULT_CHANGES cannot be enabled while a vault migration is in progress`                | An encryption conversion is unfinished. Finish it, or start without this setting.                                                                                |
| `NAME is no longer supported: server-side encryption was removed; ...`                               | A removed server-side encryption setting is set. See [Server-side encryption from earlier versions](encryption.md#server-side-encryption-from-earlier-versions). |
| `notes storage: server-side encryption metadata found; ...`                                          | The notes folder contains files from removed server-side encryption.                                                                                             |
| `app name: VYLK_APP_NAME must be at most 64 characters`                                              | `VYLK_APP_NAME` is too long.                                                                                                                                     |
| `asset storage: S3 bucket NAME: the bucket does not exist: ...`                                      | `VYLK_S3_BUCKET` names no bucket at the endpoint, or the region is wrong.                                                                                        |
| `asset storage: S3 bucket NAME: access denied; check the credentials, region and bucket policy: ...` | The access key cannot read, write, and delete in the bucket.                                                                                                     |
| `VYLK_ASSET_MAX_SIZE must be at most 5T`                                                             | `VYLK_ASSET_MAX_SIZE` is larger than vylk supports.                                                                                                              |
| `VYLK_ASSET_MAX_SIZE must leave files under 5 TiB with S3 storage, ...`                              | `VYLK_ASSET_MAX_SIZE` is too large for S3 storage.                                                                                                               |
| `server: listen tcp :PORT: bind: address already in use`                                             | Another program uses the port. Set `PORT` to a free port.                                                                                                        |

## Docker image

The image `toxdes/vylk` is published for Linux on `amd64` and `arm64`. Each release has a version tag, such as `toxdes/vylk:__VYLK_VERSION__`, and the newest release is also tagged `latest`.

| Setting           | Value           |
| ----------------- | --------------- |
| Entry point       | `/vylk`         |
| Exposed port      | `8080`          |
| Volume            | `/data`         |
| `PORT`            | `8080`          |
| `VYLK_DIR`        | `/data/notes`   |
| `VYLK_DB`         | `/data/vylk.db` |
| `VYLK_NO_BROWSER` | `1`             |
| Stop signal       | `SIGTERM`       |

The image has no shell and no browser. Pass `VYLK_PASSWORD` or `VYLK_PASSWORD_FILE` with `-e` until you choose your own password. To keep your notes when you replace the container, mount the same volume at `/data`.

## Server tasks

### Open vylk on another device

Use this method for a phone, a tablet, or another computer on the same network. It works only while encryption is off. With encryption on, [set up HTTPS](#set-up-https) first.

1. Find the local IP address of the computer that runs vylk, such as `192.168.1.10`.
2. Allow incoming connections to port `8080` in that computer's firewall.
3. On the other device, open `http://192.168.1.10:8080`. Use your own address.
4. Sign in with your vylk password.

On a plain `http://` address, anyone on the network can read your password and notes as they travel. Use this method only on a network that you trust. If you run vylk in Docker with `-p 127.0.0.1:8080:8080`, other devices cannot connect. Use a reverse proxy, or change the option to `-p 8080:8080`.

### Set up HTTPS

You need HTTPS to use encryption from other devices, to install vylk as an app, and to use vylk offline on other devices. vylk does not create certificates. A reverse proxy, such as [Caddy](https://caddyserver.com), receives HTTPS connections and forwards them to vylk.

This example assumes that you have a domain name, such as `notes.example.com`, that points to your server. Caddy gets a certificate for it.

1. Install Caddy on the computer that runs vylk.
2. Put these lines in the Caddy configuration file, `Caddyfile`.

```text
notes.example.com {
	reverse_proxy 127.0.0.1:8080
}
```

3. Start vylk with `VYLK_TRUST_PROXY=1`. With this setting, vylk reads the client address and the HTTPS status from the headers that Caddy adds.
4. Block port `8080` in the firewall, so that devices connect only through Caddy.
5. Open `https://notes.example.com` on each device.

For nginx, which needs more settings, see [Use nginx](server-setup.md#use-nginx).

Every device must trust the certificate. A certificate for a public domain name, such as the one that Caddy gets, is trusted by default.

### Back up your notes

A backup must contain the notes folder and the database file from the same moment.

1. Stop vylk.
2. Copy the notes folder and the `vylk.db` file to your backup location. If the files `vylk.db-wal` and `vylk.db-shm` exist, copy them too. If you set `VYLK_ASSET_DIR`, copy that folder too. With S3 storage, copy the bucket.
3. Start vylk.

If vylk runs in Docker, copy the `vylk-data` volume:

```sh
docker stop vylk
docker run --rm -v vylk-data:/data -v "$PWD":/backup alpine tar czf /backup/vylk-backup.tar.gz -C /data .
docker start vylk
```

The file `vylk-backup.tar.gz` is created in the current folder. With the Compose file from [Set up a vylk server](server-setup.md#option-1-docker-compose), run `docker compose stop vylk` and `docker compose start vylk` instead, and use the volume `vylk_vylk-data`.

If encryption is on, keep your password or recovery key separately from the backup. You need one of them to read the backup.

### Restore a backup

1. Stop vylk.
2. Move the current notes folder and `vylk.db` file to another folder.
3. Copy the notes folder and the database files from the backup to their places.
4. Start vylk.
5. Reload vylk on each device.

If the backup came from another installation, each device shows **Notes database changed**. See the next guide.

### Update vylk

Updates keep your notes and settings.

- Ubuntu or Debian: run `sudo apt update && sudo apt upgrade vylk`.
- Fedora: run `sudo dnf upgrade vylk`.
- Arch Linux: run `yay -Syu vylk-bin`.
- macOS with Homebrew: run `brew update && brew upgrade vylk`.
- Downloaded program: download the new version and replace the old file.
- Docker: remove the container with `docker rm -f vylk`. Then run your `docker run` command again with the new version tag. Keep the same volume.
- Docker Compose: change the version tag in `compose.yaml`, and run `docker compose up -d`.

After you update, restart vylk, and then reload vylk on each device.

### Move vylk to another computer

1. On the old computer, [back up your notes](#back-up-your-notes).
2. On the new computer, [install vylk](../getting-started.md#install-vylk).
3. Copy the notes folder and the database files to the folder where you will start vylk.
4. Start vylk. If you have not chosen your own password, use the same `VYLK_PASSWORD`.

Your devices keep their notes and sync with the new computer if they use the same address. If the address changes, sign in at the new address on each device.

### Read the password from a file

Use `VYLK_PASSWORD_FILE` to keep the starting password out of the command line and the environment, for example with Docker secrets.

```sh
printf '%s' 'replace-with-your-password' > vylk-password
chmod 600 vylk-password
docker run -d --name vylk -p 127.0.0.1:8080:8080 -v vylk-data:/data -v "$PWD/vylk-password":/run/secrets/vylk_password:ro -e VYLK_PASSWORD_FILE=/run/secrets/vylk_password toxdes/vylk:__VYLK_VERSION__
```

### Reset a forgotten password

This works only while encryption is off. With encryption on, or after its setup has started, vylk refuses, because only the password or the recovery key can open the notes. [Sign in with your recovery key](encryption.md#sign-in-with-your-recovery-key) instead.

1. On the server, open a terminal as the user that runs vylk.
2. Run the command with the same `VYLK_DB` and working directory as the server. vylk can keep running.

```sh
vylk reset-password
```

With Docker, run `docker exec -it vylk /vylk reset-password`. With Docker Compose, run `docker compose exec vylk /vylk reset-password`.

3. Check the database path and the number of notes that it prints, and type `y`.
4. Type the new password twice. The terminal does not show it.

Every device is signed out, and `VYLK_PASSWORD` stops working for this database. The server process handled the new password, so change it once more in vylk before you turn on encryption. The command needs a terminal, so a script cannot run it. Whoever can run it can already read the notes on the disk.

### Run vylk without opening a browser

On a server without a screen, start vylk with `--no-browser`, or set `VYLK_NO_BROWSER=1`.

### Run a public demo

Set `VYLK_DISABLE_VAULT_CHANGES=true`. Visitors can still sign in and change notes, but they cannot turn on encryption, change the password or recovery key, or sign out other devices. For every setting, see the [command-line reference](#environment-variables).
