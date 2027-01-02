# Releases

Entries link to the release pull request or summarize changes between tags.
Dates identify PR merges or GitHub Release publication, as labelled.

<!-- prettier-ignore-start -->

## v3.1.8

Merged: 2027-01-02
Source: [Pull request #75](https://github.com/toxdes/vylk/pull/75)

1. feat(files): Attach files of any type by pasting or dropping them into a note. Pause, resume or retry uploads in **Pending changes**.
2. feat(files): With end-to-end encryption on, new attachments, file names and thumbnails are encrypted on your device. Encrypt older files from the **Not encrypted** tab in **Files**.
3. feat(files): See which notes use a file, rename it or delete unused files in **Preferences** > **Files**. Restore deleted files for up to 24 hours.
4. feat(editor): Crop, rotate and compress images, add captions, and play audio and video in a note.
5. feat(editor): Type `@` to link to a note or file by name. Point to a note link to preview it without leaving the current note.
6. feat(notes): Mark a note **Sensitive** to hide its title, tags and preview on Home and keep it out of search. Choose **Hide sensitive notes** to remove these notes from Home altogether.
7. feat(security): Choose your own password in vylk, with or without encryption. Once you choose one, the starting password stops working.
8. feat(privacy): Images from other sites stay hidden until you allow them. Load them once or choose which sites to trust on this device.
9. feat(ai): Select text and choose **Use AI** to see what you’re sharing and which provider will receive it.
10. feat(ai): Save a prompt as an agent and type `/name` to use it. The server can read saved prompts even when notes are encrypted.
11. feat(ai): Review suggested changes directly in Rich and refer to a change by name, such as `@1`, in a follow-up message. Switch between Rich, Markdown and Split without interrupting a request.
12. feat(editor): Edit nested quotes and inline formulas in Rich, start a table by typing its first row, and see highlights, keyboard keys, subscripts and superscripts as they appear in Preview.
13. fix(editor): Keep Markdown responsive on long lines and preserve code examples that contain note links.
14. fix(editor): Replace or remove just the selected copy of an image or file and keep the surrounding text intact.
15. fix(sync): Open encrypted notes already on your device without waiting for the server, and switch databases without waiting for the browser to clear its cache.
16. fix(mobile): Show tag names on phones and keep long tags from pushing the page off screen.

## v3.1.7

Merged: 2026-12-19
Source: [Pull request #57](https://github.com/toxdes/vylk/pull/57)

1. fix(editor): Prevent highlighted Markdown from overlapping text in Rich and AI review.
2. fix(editor): Show the current note and its latest edits in Markdown and Split after switching notes or views.

## v3.1.6

Merged: 2026-12-19
Source: [Pull request #56](https://github.com/toxdes/vylk/pull/56)

1. feat(editor): Give Rich its own view alongside Markdown, Preview and Split. Switch views with `Ctrl+1` to `Ctrl+4` and toggle Zen in any view with `Ctrl+5`.
2. feat(editor): Edit tables, callouts, collapsible sections and LaTeX formulas directly in Rich. Use the slash menu to insert blocks and the block handle to move or duplicate them.
3. feat(editor): Resize table columns in Rich and keep their widths in Preview.
4. feat(editor): Highlight Markdown syntax in Markdown and Split, with an option to turn it off in Editor preferences.
5. feat(ui): Add Everforest Light and Dark, Medium and Extra wide page widths, and an option to hide the encryption status.
6. fix(editor): Keep blank lines and nested lists consistent between Rich and Preview.
7. fix(ui): Keep the caret above the keyboard on phones and let the slash menu scroll without selecting an item.
8. fix(server): Serve the app when reloading `/preferences/home`.
9. perf(editor): Reuse unchanged paragraphs and table cells while typing in long notes, and release editor and preview state when leaving a note.
10. perf(sync): Skip unchanged note bodies during sync and search, and index sync revisions and the updated and pinned note lists.
11. ci(release): Build and publish tagged releases with yesb 0.3.3 and preserve other projects' packages in the shared RPM index.

## v3.1.5

Merged: 2026-12-04
Source: [Pull request #52](https://github.com/toxdes/vylk/pull/52)

1. feat(tags): Expand the tag palette to 16 colours, replace `purple` with `violet`, and let Manage tags order the dashboard tag bar and hide tags from it.
2. feat(ui): Add a Home section to Preferences with "Show titles only" and a default layout for devices without their own choice.
3. feat(ui): Show whether end-to-end encryption is on with a shield beside the sync status and a dialog that explains the state.
4. feat(ui): Refine the preview block controls, the AI provider cards and About, and optionally show the app version beside the logo.
5. fix(ui): Derive borders from each theme's text colour so they carry the same weight on every surface.
6. fix(ui): Hide note content in the split preview when titles only is on, and refresh the preview as soon as the preference changes.

## v3.1.4

Merged: 2026-12-01
Source: [Pull request #48](https://github.com/toxdes/vylk/pull/48)

1. feat(ui): Rebuild the interface on design tokens with larger type, floating labels, outlined text actions, and toast feedback.
2. feat(tags): Add tag colors and an unused-tag list as synced settings, encrypted with end-to-end encryption.
3. feat(ui): Remember each device's note view, sort order, and panel sizes.
4. feat(sync): Add a per-device Automatic/Manual sync choice with a pending-notes pill and Ctrl+S uploads.
5. perf(notes): Keep note summaries in memory and search note bodies from IndexedDB in batches, removing the server-side search index.
6. perf(build): Ship minified assets as Brotli and gzip copies, and gzip large JSON responses.
7. fix(ui): Use system font stacks, correct the checkbox stroke, and keep loading rows valid list items.
8. fix(vault): Refresh insecure signed-out tabs so a stale vault cannot be shown.
9. chore: Point website and demo links at vylk.app and update npm and Go dependencies.

## v3.1.3

Merged: 2026-11-26
Source: [Pull request #44](https://github.com/toxdes/vylk/pull/44)

1. feat(ai): Add opt-in AI Assist for notes with your own API key, read-only note tools, and reviewable edit suggestions.
2. feat(zen): Format at the caret, navigate inline Markdown with the keyboard, and edit links without losing selections.
3. ui: Unify spacing, typography, and controls, improve color contrast, and load real Google Fonts weights.
4. feat(vault): Verify the app password before generating a recovery key during encryption setup.
5. fix(server): Close live event streams during shutdown.
6. docs: Rewrite the user guides and HTTP API reference, and add AI provider key links and a free OpenRouter model.
7. ci(release): Require matching release notes before merging a version bump or dispatching deployment hooks.
8. test: Stabilize editor teardown, modal animation timing, and the vault transition on an insecure tab.

## v3.1.2

Merged: 2026-10-31
Source: [Pull request #34](https://github.com/toxdes/vylk/pull/34)

1. fix(ui): keep view/save controls on the preview pane in desktop split view; hide empty control containers
2. fix(preview): align `blockquote` text, remove trailing spacing, and refine quote borders
3. chore(release): Update Yesb and pin Debian/RPM publisher container images.
4. docs: Add release history and Arch installation instructions.
5. test: Expand split-view coverage and stabilize preview/vault checks.

## v3.1.1

Merged: 2026-10-20
Source: [Pull request #28](https://github.com/toxdes/vylk/pull/28)

1. feat(zen): inline formatting and links; hide markdown markers; add compact toolbar and link editor popups
2. fix(zen): correct mixed formatting; "Select All" + "Delete" action; caret mapping, IME input, and undo action
3. fix(editor): slower edge-drag selection scrolling; stop caret animations from running indefinitely
4. ui(zen): typography, popup spacing; keyboard/mobile accessibility
5. ui(preferences): Add `Google Fonts` hyperlink to `use google fonts` checkbox
6. ui(preview): remove the 72ch width cap and black focus outline; focus the active writing pane
 7. ui(dialogs): uniform modal entrance/exit animations, motion preferences
8. fix(sync): preserve retry back-off during cross-tab lock contention, preventing rapid retry loops and excessive CPU usage
9. ci: fix release deployment hooks for the demo and landing page; update `staticcheck` compatibility.
10. chore: remove unused code and stale tests; expand editor, sync, motion, and browser regression coverage

## v3.1.0

Merged: 2026-10-03
Source: [Pull request #23](https://github.com/toxdes/vylk/pull/23)

1. feat(e2ee): Add end-to-end encryption, recovery keys, passphrase management, and resumable vault migration.
2. feat(devices): Add device management and remembered unlocks across tabs and refreshes.
3. fix(sync): Prevent reset-induced sync loops, preserve pending edits, and safely detect database replacements.
4. fix(saving): Resolve save/acknowledgement races that caused false conflicts.
5. feat(ui): Add consistent navigation/dialog animations and configurable reduced motion.
6. feat(defaults): Default to write view with interactive preview; update Zen defaults and add Ctrl+1–4 view shortcuts.
7. fix(editor): Improve mobile controls, preview alignment, Zen scrolling, composition, and undo.
8. fix(updates): Harden service-worker reloads and dismiss obsolete update banners.
9. feat(ci): Automate tagged GitHub releases and HTTPS deployment hooks, with downgrade protection and explicit rollback.
10. docs(api): Add comprehensive OpenAPI and client-protocol documentation; refresh self-hosting guides.
11. breaking(encryption): Remove legacy server-side file encryption and its configuration.
12. test: Expand encryption, recovery, sync, and browser coverage; stabilize animation-dependent assertions.

## v3.0.4

Published: 2026-09-23
Source: [Changes since v3.0.3](https://github.com/toxdes/vylk/compare/v3.0.3...v3.0.4)

1. fix(auth): Complete the sign-out flow.
2. ui: Polish the application interface.
3. refactor: Split the frontend and backend into smaller modules.

## v3.0.3

Published: 2026-09-23
Source: [Changes since v3.0.2](https://github.com/toxdes/vylk/compare/v3.0.2...v3.0.3)

1. feat(server): Open the local server in the browser by default.
2. feat(zen): Style Markdown in the editor and preserve scroll position during navigation.
3. perf(editor): Keep editing responsive in large documents with long lines.
4. fix(preview): Improve touch controls in the interactive preview.
5. fix(sync): Keep conflict bases local.
6. fix(ui): Preserve dashboard note controls during refresh.

## v3.0.2

Published: 2026-09-18
Source: [Changes since v3.0.1](https://github.com/toxdes/vylk/compare/v3.0.1...v3.0.2)

1. feat(editor): Add Zen mode, keyboard shortcuts and an interactive preview.
2. feat(preferences): Customize the app name, content width and font sizes.
3. ui: Make Preferences responsive and refine the editor title bar actions.
4. ci: Add continuous integration and nightly builds.
5. build: Distribute macOS binaries in archives.

## v3.0.1

Published: 2026-09-16
Source: [Changes since v3.0.0](https://github.com/toxdes/vylk/compare/v3.0.0...v3.0.1)

1. feat(ui): Refine editor controls and update Vylk branding.
2. build: Add Linux packaging, cross-platform downloads and Homebrew support.
3. docs: Document Docker and landing page deployment.

<!-- prettier-ignore-end -->
