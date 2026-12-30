# Command-line reference

vylk takes its settings from environment variables. It has no configuration file.

| Option           | Effect                                                      |
| ---------------- | ----------------------------------------------------------- |
| `--no-browser`   | Do not open a browser                                       |
| `--version`      | Print the version                                           |
| `--licenses`     | Print the licenses of the code vylk includes                |
| `reset-password` | [Set a new password](how-to.md#if-you-forget-your-password) |

## Environment variables

| Variable                        | Default                 | Description                                                                |
| ------------------------------- | ----------------------- | -------------------------------------------------------------------------- |
| `VYLK_PASSWORD`                 | None                    | Starting password. Required until you choose your own in vylk.             |
| `VYLK_PASSWORD_FILE`            | None                    | File that contains the starting password. Use it with Docker secrets.      |
| `PORT`                          | `8080`                  | Port that vylk listens on.                                                 |
| `VYLK_DIR`                      | `./notes`               | Notes folder.                                                              |
| `VYLK_DB`                       | `./vylk.db`             | Database file.                                                             |
| `VYLK_ASSET_DIR`                | `VYLK_DIR/.vylk-assets` | Folder for attached files.                                                 |
| `VYLK_ASSET_MAX_SIZE`           | 5 TiB                   | Largest file to accept, such as `500M` or `2G`.                            |
| `VYLK_ASSET_STORE`              | `local`                 | `local`, or `s3` to keep files in an [S3 bucket](#s3-storage).             |
| `VYLK_APP_NAME`                 | `VYLK`                  | Name shown in the app.                                                     |
| `VYLK_NO_BROWSER`               | None                    | `1` does not open a browser.                                               |
| `VYLK_TRUST_PROXY`              | None                    | `1` when every request comes through your reverse proxy.                   |
| `VYLK_REQUIRE_STRONG_PASSWORDS` | `false`                 | `true` refuses a weak `VYLK_PASSWORD`.                                     |
| `VYLK_DISABLE_VAULT_CHANGES`    | `false`                 | `true` blocks encryption, password, and device changes. Use it for a demo. |
| `VYLK_AI_CONCURRENCY`           | `4`                     | AI requests at the same time, from 1 to 8.                                 |
| `VYLK_AI_DEBUG`                 | None                    | `1` logs AI requests, including note text.                                 |

## S3 storage

With `VYLK_ASSET_STORE=s3`, vylk keeps files in Amazon S3, or in a compatible service such as MinIO, Cloudflare R2, or Backblaze B2.

| Variable                   | Default   | Description                               |
| -------------------------- | --------- | ----------------------------------------- |
| `VYLK_S3_BUCKET`           | None      | Bucket name. Required.                    |
| `VYLK_S3_ENDPOINT`         | Amazon S3 | URL of another service.                   |
| `VYLK_S3_PREFIX`           | None      | Prefix for every object, such as `vylk/`. |
| `VYLK_S3_FORCE_PATH_STYLE` | `false`   | `true` for MinIO.                         |
| `AWS_REGION`               | None      | Bucket region. Required for Amazon S3.    |
| `AWS_ACCESS_KEY_ID`        | None      | Access key ID. Required.                  |
| `AWS_SECRET_ACCESS_KEY`    | None      | Secret access key. Required.              |

To send files straight between your browser and the bucket, add this CORS rule to the bucket, with your own address:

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

Without the rule, files go through the vylk server.
