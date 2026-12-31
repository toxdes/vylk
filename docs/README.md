# vylk documentation

These files are the only source of the vylk documentation. The [website](https://vylk.app/docs/) publishes them from each release tag.

## For people

Keep these pages short: what to do, and what can go wrong.

- [Getting started](getting-started.md)
- [How-to guides](how-to.md)
- [How vylk works](concepts.md)
- [End-to-end encryption](encryption.md)
- [Command-line reference](cli-reference.md)
- [HTTP API](api/README.md)
- [Development](development.md), which the website does not publish

## For AI agents

These pages hold the complete detail. [llms.txt](llms.txt) is their index.

- [The vylk app](llms/app.md)
- [Set up a vylk server](llms/server-setup.md)
- [Running a vylk server](llms/server.md)
- [End-to-end encryption](llms/encryption.md)
- [Client protocol](api/client-protocol.md)
- [Development](llms/development.md), which the website does not publish

## Rules

- When behavior changes, update the page for AI agents in the same change. Update the page for people only if it says something about that behavior.
- Name UI elements with their exact labels, in bold.
- Link with relative `.md` links. In `llms.txt`, use full addresses.
- Write `__VYLK_VERSION__` where a release version belongs.
- Use only headings, paragraphs, flat lists, tables, fenced code, bold, inline code, and links.
- Keep the `encryption.md` file name. The app links to `/docs/encryption.html`.
