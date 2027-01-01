# How-to guides

New to vylk? Start with [Getting started](getting-started.md).

## Write and organize

### Choose a view

| View         | Shows                              | Shortcut |
| ------------ | ---------------------------------- | -------- |
| **Rich**     | Formatted text that you edit       | `Ctrl+1` |
| **Markdown** | The Markdown text                  | `Ctrl+2` |
| **Preview**  | The formatted note                 | `Ctrl+3` |
| **Split**    | Markdown and preview, side by side | `Ctrl+4` |

Press `Ctrl+5` for **Zen**, which hides everything except the note. Press Escape to leave it.

On macOS, use `Command` in place of `Ctrl`.

### Write in the Rich view

Type `/` to add any block. Or type one of these at the start of a line, and then a space:

| Type                | Block              |
| ------------------- | ------------------ |
| `# `, `## `, `### ` | Heading 1, 2, or 3 |
| `- `                | Bulleted list      |
| `1. `               | Numbered list      |
| `[] `               | Checklist item     |
| `> `                | Quote              |
| `---`               | Divider            |
| `\|--`              | Table              |
| Three backticks     | Code block         |

- Select text to format it.
- Drag the handle to the left of a block to move it, or select it for more actions.
- If vylk formats something you want as plain text, press `Ctrl+Z`.

### Organize notes with tags

1. In a note, select **Edit note** (the pencil).
2. In **Tags**, enter tags separated by commas.
3. Select **Save**.

Select a tag above the notes list to show only its notes.

### Link to a note, a file or a web page

- In the Rich view, type `@` and part of the name of a note or file.
- For a web page, select text and press `Ctrl+K`.

### Attach files and images

Paste a file, or drop it onto the note. In the Rich view, you can also type `/` and select **Attach files…**.

Images open in an editor first, where you can crop them and choose their quality. To rename, download, or remove a file, open its **⋯** menu.

Files upload in the background. Select the status in the header to pause or cancel an upload.

### Manage files

Open **Preferences** > **Files**, and then select **Manage**. You can delete only files that no note uses.

### Sync manually on one device

Open **Preferences** > **Editor**, and set **Sync** to **Manual**. Press `Ctrl+S` to sync.

Do not clear your browser data while changes are pending. Clearing it deletes them.

### Use keyboard shortcuts

| Action             | Shortcut           |
| ------------------ | ------------------ |
| Sync now           | `Ctrl+S`           |
| Bold               | `Ctrl+B`           |
| Italic             | `Ctrl+I`           |
| Add or edit a link | `Ctrl+K`           |
| Create a note      | `Ctrl+E`, then `N` |
| Open preferences   | `Ctrl+E`, then `P` |
| Open AI Assist     | `Ctrl+E`, then `A` |

To see or change every shortcut, open **Preferences** > **Shortcuts**.

## AI Assist

### Set up AI Assist

You need an API key. A chat subscription, such as ChatGPT Plus or Claude Pro, does not include one.

1. Open **Preferences** > **AI**, and turn on **Enable AI Assist**.
2. Next to **Providers**, select **Manage** > **Add provider**.
3. Enter a name, the endpoint, a model, and your API key.
4. Select **Test**, and then **Save**.

| Service    | Endpoint                       | API keys                                                         |
| ---------- | ------------------------------ | ---------------------------------------------------------------- |
| OpenRouter | `https://openrouter.ai/api/v1` | [OpenRouter API keys](https://openrouter.ai/settings/keys)       |
| OpenAI     | `https://api.openai.com/v1`    | [OpenAI API keys](https://platform.openai.com/api-keys)          |
| Anthropic  | `https://api.anthropic.com/v1` | [Claude Console keys](https://platform.claude.com/settings/keys) |

Other services with an OpenAI-compatible API also work. To try it at no cost, use OpenRouter with the model `openrouter/free`.

### Ask the AI about a note

1. In the Rich, Markdown, or Split view, select **Open AI**.
2. Choose what the AI can read: **No note text**, **Selected text**, or **Entire note**.
3. Type your request and press Enter.
4. Select ✓ to accept a suggested change, or ✕ to reject it.

### Reuse a prompt

1. Open **Preferences** > **AI**. Next to **Agents**, select **Manage** > **Add agent**.
2. Enter a name and a prompt, and select **Save**.
3. In the AI message box, type `/`, choose the agent, and press Enter.

The text you share goes through your vylk server to the AI service, even when your notes are encrypted.

## Use other devices

### Open vylk on another device

On the same network, open `http://ADDRESS:8080`, where `ADDRESS` is the IP address of the computer that runs vylk.

Anyone on that network can read what you send. Encryption, offline use, and installing the app need HTTPS.

### Set up a server

To run vylk on a Linux server, give this to an AI agent that has access to it:

```text
Set up vylk on this server. Follow https://vylk.app/docs/llms/server-setup.md
```

You can also follow [the same steps](llms/server-setup.md) yourself. They cover Docker Compose, a system service, HTTPS with Caddy or nginx, and S3.

### Set up HTTPS

You need a domain name that points to your server. [Caddy](https://caddyserver.com) gets the certificate.

1. Install Caddy on the computer that runs vylk.
2. Put this in its `Caddyfile`:

```text
notes.example.com {
	reverse_proxy 127.0.0.1:8080
}
```

3. Start vylk with `VYLK_TRUST_PROXY=1`.
4. Block port `8080` in the firewall.

### Install vylk as an app

- Chrome or Edge on a computer: select the install icon in the address bar.
- Chrome on Android: open the menu, and then select **Add to Home screen**.
- Safari on iPhone or iPad: select **Share**, and then **Add to Home Screen**.

### Sign out a device

Open **Preferences** > **Account**, and select **Sign out** next to the device. The device keeps the notes that it already has.

If you lost it and encryption is on, also [change your password](#change-your-password).

## Encryption

### Turn on encryption

1. [Back up your notes](#back-up-your-notes).
2. Open vylk over HTTPS, or on `localhost`.
3. Open **Preferences** > **Encryption**, and select **Set up encryption**.
4. Enter your password, or choose your own first if vylk asks. Save the 24 words of your recovery key away from the server, and confirm them.
5. Select **Encrypt notes**, and keep the window open until it finishes.
6. Restart vylk, and sign in again on every device.

If setup stops, return to **Preferences** > **Encryption** and select **Resume encryption**.

### Encrypt files added before encryption

1. Open **Preferences** > **Files**, and select **Show files**.
2. Select the files, and then **Encrypt**.

### Change your password

Open **Preferences** > **Account**, and select **Change password**. With encryption on, the button is in **Encryption**, and your recovery key stays the same.

### If you forget your password

With encryption off, run this on the server, with the same `VYLK_DB` as vylk:

```sh
vylk reset-password
```

With Docker, use `docker exec -it vylk /vylk reset-password`. The server handles this password, so change it once more in vylk before you turn on encryption.

With encryption on, [sign in with your recovery key](#sign-in-with-your-recovery-key).

### Sign in with your recovery key

On the sign-in page, select **Forgot password?**, and then **Use recovery key**.

### If you lose your password and recovery key

Nobody can recover your notes. To start again with none, stop vylk, move the notes folder and every file whose name starts with `vylk.db` away, set `VYLK_PASSWORD` to a new starting password, and start vylk.

## Keep your notes safe

### Back up your notes

1. Stop vylk.
2. Copy the notes folder and every file whose name starts with `vylk.db`. If you use `VYLK_ASSET_DIR` or an S3 bucket, copy that too.
3. Start vylk.

With Docker, copy the volume:

```sh
docker stop vylk
docker run --rm -v vylk-data:/data -v "$PWD":/backup alpine tar czf /backup/vylk-backup.tar.gz -C /data .
docker start vylk
```

To restore, stop vylk, put the copies back, and start vylk. To move to another computer, put them where vylk will run.

### Resolve conflicting edits

When two devices change the same part of a note, vylk shows both versions. Pick one or edit the result, and then select **Save resolution**.

### Respond to "Notes database changed"

The address now serves a different database.

- **Switch** uses the new one. This deletes the unsynced changes on this device.
- **Keep changes** keeps them. Then start vylk with the earlier notes folder and database, and reload the page.

### Update vylk

- Ubuntu or Debian: `sudo apt update && sudo apt upgrade vylk`
- Fedora: `sudo dnf upgrade vylk`
- Arch Linux: `yay -Syu vylk-bin`
- macOS: `brew update && brew upgrade vylk`
- Docker: `docker rm -f vylk`, and then your `docker run` command with the new version
- Downloaded program: replace the file

Then restart vylk, and reload it on each device.
