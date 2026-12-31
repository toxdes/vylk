# Set up a vylk server

Steps for an AI agent that sets up vylk on a Linux server for someone, with HTTPS. People can follow them too. Every setting is described in [Running a vylk server](server.md).

## Before you start

Ask the person these questions, and use their answers in the steps:

- Which address will vylk have, such as `notes.example.com`? Its DNS record must point to this server, and ports 80 and 443 must be reachable from the internet, to get a certificate.
- Docker, or a system service? Choose the one that the server already uses for other programs.
- Will attached files stay on this server, or go to an S3 bucket?

Then check the server:

- `sudo ss -ltnp` lists the programs that already use ports 80, 443, and 8080. If a proxy uses 80 and 443, add vylk to that proxy. Do not install a second one.
- If vylk already runs here, do not install it again. Follow [Update vylk](server.md#update-vylk).
- To bring notes from another computer, first follow [Move vylk to another computer](server.md#move-vylk-to-another-computer).

Follow these rules:

- Create a random starting password, as the steps show. Never ask for the password that the person chooses afterwards.
- Keep passwords and access keys in files that only their owner can read. Do not put them in commands, in a repository, or in your answers. When you [hand over](#hand-over), say where to read the starting password.
- Do not turn on encryption for the person. Its setup shows a recovery key that only they may see.
- Ask before you change a firewall, replace a proxy configuration, or delete anything.

## Option 1: Docker Compose

This runs vylk and [Caddy](https://caddyserver.com), which gets the certificate. It needs Docker with the Compose plugin, and free ports 80 and 443. If the server already has a proxy, leave out the `caddy` service, add `ports: ["127.0.0.1:8080:8080"]` to `vylk`, and continue with [Use nginx](#use-nginx) or the proxy's own instructions.

1. Create a folder and the starting password.

```sh
sudo mkdir -p /opt/vylk && sudo chown "$USER" /opt/vylk && chmod 700 /opt/vylk && cd /opt/vylk
openssl rand -hex 16 > vylk-password
```

2. Save this as `/opt/vylk/compose.yaml`.

```yaml
services:
  vylk:
    image: toxdes/vylk:__VYLK_VERSION__
    restart: unless-stopped
    environment:
      VYLK_PASSWORD_FILE: /run/secrets/vylk_password
      VYLK_TRUST_PROXY: '1'
    secrets:
      - vylk_password
    volumes:
      - vylk-data:/data

  caddy:
    image: caddy:2
    restart: unless-stopped
    ports:
      - '80:80'
      - '443:443'
      - '443:443/udp'
    volumes:
      - ./Caddyfile:/etc/caddy/Caddyfile:ro
      - caddy-data:/data
      - caddy-config:/config

secrets:
  vylk_password:
    file: ./vylk-password

volumes:
  vylk-data:
  caddy-data:
  caddy-config:
```

3. Save this as `/opt/vylk/Caddyfile`, with the person's address.

```text
notes.example.com {
	reverse_proxy vylk:8080
}
```

4. Start both, and then [check the server](#check-the-server).

```sh
docker compose up -d
docker compose logs vylk
```

vylk's own port is not published, so devices reach it only through Caddy.

Keep `vylk-password` after the person chooses their own password. vylk no longer accepts it, but the container does not start without the file.

## Option 2: A system service

1. Install vylk with the commands for the distribution in [Getting started](../getting-started.md#install-vylk), without the step that starts it. This puts the program at `/usr/bin/vylk`.
2. Create a user for vylk, and its settings with a starting password.

```sh
sudo useradd --system --home-dir /var/lib/vylk --shell /usr/sbin/nologin vylk
sudo install -m 600 /dev/null /etc/vylk.env
sudo tee /etc/vylk.env > /dev/null <<EOF
VYLK_PASSWORD=$(openssl rand -hex 16)
VYLK_DIR=/var/lib/vylk/notes
VYLK_DB=/var/lib/vylk/vylk.db
VYLK_TRUST_PROXY=1
EOF
```

3. Save this as `/etc/systemd/system/vylk.service`.

```ini
[Unit]
Description=vylk notes
Wants=network-online.target
After=network-online.target

[Service]
User=vylk
EnvironmentFile=/etc/vylk.env
ExecStart=/usr/bin/vylk --no-browser
StateDirectory=vylk
StateDirectoryMode=0700
WorkingDirectory=/var/lib/vylk
Restart=on-failure
UMask=0077
CapabilityBoundingSet=
NoNewPrivileges=true
PrivateDevices=true
PrivateTmp=true
ProtectHome=true
ProtectSystem=strict

[Install]
WantedBy=multi-user.target
```

4. vylk listens on every network interface, so close port 8080 before you start it. Devices then reach vylk only through the proxy. With `ufw`:

```sh
sudo sshd -T | grep '^port '
sudo ufw allow OpenSSH
sudo ufw allow 80,443/tcp
sudo ufw default deny incoming
sudo ufw enable
sudo ufw status
```

The first command shows the port that SSH uses. If it is not 22, use `sudo ufw allow PORT/tcp` in place of `sudo ufw allow OpenSSH`, or you lose access to the server. The other programs on the server that need a port from outside need a rule too. The list that `ufw status` shows must not allow 8080.

5. Start vylk, now and after every restart of the server.

```sh
sudo systemctl daemon-reload
sudo systemctl enable --now vylk
sleep 2
sudo journalctl -u vylk -n 20 --no-pager
```

The log shows `vylk running on :8080`. If it shows an error, see [Startup errors](server.md#startup-errors).

6. Set up HTTPS with [Caddy](#use-caddy) or [nginx](#use-nginx).

To run `vylk reset-password` for this service:

```sh
sudo -u vylk VYLK_DB=/var/lib/vylk/vylk.db vylk reset-password
```

## Use Caddy

1. Install Caddy with [its instructions](https://caddyserver.com/docs/install) for the distribution.
2. Add this to `/etc/caddy/Caddyfile`, with the person's address.

```text
notes.example.com {
	reverse_proxy 127.0.0.1:8080
}
```

3. Run `sudo systemctl reload caddy`. Caddy gets the certificate and renews it.

## Use nginx

nginx accepts at most 1 MB in a request by default. vylk sends files in pieces of up to 16 MiB, so without `client_max_body_size`, uploads and long notes fail with status 413.

1. Save this as `/etc/nginx/conf.d/vylk.conf`, with the person's address.

```nginx
server {
	listen 80;
	listen [::]:80;
	server_name notes.example.com;
	client_max_body_size 32m;

	location / {
		proxy_pass http://127.0.0.1:8080;
		proxy_http_version 1.1;
		proxy_set_header Host $host;
		proxy_set_header X-Forwarded-For $remote_addr;
		proxy_set_header X-Forwarded-Proto $scheme;
		proxy_buffering off;
		proxy_read_timeout 11m;
	}
}
```

`proxy_buffering off` passes on changes and AI answers as they arrive. An AI answer can take up to 10 minutes.

2. Check the configuration and load it.

```sh
sudo nginx -t && sudo systemctl reload nginx
```

3. Get a certificate with [Certbot](https://certbot.eff.org), which also changes this file to use HTTPS and sends `http://` visitors there.

```sh
sudo certbot --nginx -d notes.example.com
```

## Keep files in S3

Do this before the person adds files. vylk does not move files that it already has to the bucket.

1. Ask the person to create a private bucket, and an access key that can use only this bucket. On Amazon S3, attach this policy to the key's user, with the name of the bucket:

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Action": ["s3:ListBucket", "s3:ListBucketMultipartUploads"],
      "Resource": "arn:aws:s3:::BUCKET"
    },
    {
      "Effect": "Allow",
      "Action": [
        "s3:GetObject",
        "s3:PutObject",
        "s3:DeleteObject",
        "s3:ListMultipartUploadParts",
        "s3:AbortMultipartUpload"
      ],
      "Resource": "arn:aws:s3:::BUCKET/*"
    }
  ]
}
```

2. Add the settings to `/etc/vylk.env`. For Docker, put them in `/opt/vylk/s3.env`, run `chmod 600 s3.env`, and add `env_file: s3.env` to the `vylk` service. For a service other than Amazon S3, also set `VYLK_S3_ENDPOINT`. MinIO needs `VYLK_S3_FORCE_PATH_STYLE=true`.

```text
VYLK_ASSET_STORE=s3
VYLK_S3_BUCKET=BUCKET
AWS_REGION=REGION
AWS_ACCESS_KEY_ID=ID
AWS_SECRET_ACCESS_KEY=SECRET
```

Ask the person to enter the two keys in the file, so that they do not pass through you.

3. Restart vylk with `sudo systemctl restart vylk`, or `docker compose up -d`. vylk starts only if it can read, write, and delete in the bucket.
4. So that files go straight between the browser and the bucket, ask the person to add the [CORS rule](server.md#send-files-straight-to-the-bucket). Without it, files go through this server.

## Check the server

1. Run this on another computer, with the person's address. It prints JSON with `"mode":"legacy"` for a new server.

```sh
curl -fsS https://notes.example.com/api/vault/bootstrap
```

2. Check that vylk's own port is closed from another computer. This must fail:

```sh
curl -m 5 http://notes.example.com:8080/
```

3. Restart the server if the person agrees, and check that vylk starts again on its own.

## Hand over

Tell the person:

- The address, and the command that shows them the starting password on the server: `sudo cat /opt/vylk/vylk-password` or `sudo cat /etc/vylk.env`. Ask them to sign in now and select **Change password**. Until then, the starting password opens vylk.
- That encryption is off until they turn it on in **Preferences** > **Encryption**, and that the server can read their notes until then.
- Where the notes are: the Docker volume `vylk_vylk-data`, or `/var/lib/vylk`. With S3 storage, files are in the bucket.
- How to [back up](server.md#back-up-your-notes) and [update](server.md#update-vylk). Offer to schedule a daily backup to another computer.

After they have chosen their own password on a system service, remove the `VYLK_PASSWORD` line from `/etc/vylk.env`.
