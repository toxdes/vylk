# vylk

[Website](https://vylk.app) · [Demo](https://demo.vylk.app) · [Documentation](https://vylk.app/docs/)

A lightweight, self-hosted Markdown notes app. One binary, your notes, all your devices.

- Write offline. Changes sync when you reconnect.
- Edit with live preview, drag-to-reorder blocks, and task checkboxes.
- Edit formatted text in the Rich view, or Markdown beside a resizable preview; Zen hides everything else around any view.
- Attach images, video, audio, and other files, stored on your server or in an S3 bucket.
- Organize with tags, pins, and links between notes.
- Make it yours with themes, fonts, shortcuts, and mobile-friendly controls.
- Optionally encrypt notes and files end to end, with a 24-word recovery key.
- Optionally use your own AI provider for answers and reviewed edits in the Markdown view.

## Run

[Install vylk](docs/getting-started.md#install-vylk), then:

```sh
VYLK_PASSWORD='your-password' vylk
```

Open `http://localhost:8080`. Notes and files live in `./notes`, and metadata in `./vylk.db`.

## Documentation

- [Getting started](docs/getting-started.md)
- [How-to guides](docs/how-to.md)
- [How vylk works](docs/concepts.md)
- [End-to-end encryption](docs/encryption.md)
- [Command-line reference](docs/cli-reference.md)
- [HTTP API](docs/api/README.md)

AI agents: start at [llms.txt](docs/llms.txt).

## Arch Linux

Build the latest tagged release with `yay -S vylk`. Use `vylk-bin` for the
prebuilt release or `vylk-git` for the latest development source.

## Develop

```sh
bun ci
go build ./cmd/vylk
go test ./...
bun run test:frontend
```

[Development and releases](docs/development.md) · [Engineering standards](AGENTS.md)

## License

[MIT](LICENSE).
