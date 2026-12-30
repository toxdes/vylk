# How-to guides

If you have not used vylk before, start with [Getting started](getting-started.md).

## Write and organize

### Organize notes with tags

1. Open a note.
2. Select **Edit note** (the pencil) next to the note title.
3. In **Tags**, enter one or more tags, separated by commas. For example, enter `home, recipes`.
4. Select **Save**.

The tags appear above the notes list. Select a tag to show only the notes that have it. Select **All** to show every note.

To change the order of a note's tags, drag a tag in **Edit note**. With the keyboard, press Backspace in the tags field to select a tag, then press `Alt+Left` or `Alt+Right`. Select **Save** to keep the new order.

To show a note's tags above it, turn on **Preferences** > **Editor** > **Show tags**. Select **+** at the end of that line to edit them.

### Link to a note, a file or a web page

In **Rich** view:

1. Type `@` at the start of a line or after a space. To link in the middle of a word, type `[[` instead.
2. Type part of the name of a note or a file. With nothing typed, the list shows the notes you edited last.
3. Press Enter to use the highlighted name, or select another one. To make a new note, select **New note**. If nothing matches a name of one word, **New note** is highlighted. For a longer name, select it. To add a file from your device as a link, select **New file…**. Press Escape to keep the text as you typed it.

To give a link a text of your own, or to link to a web page:

1. Select text, or put the cursor in a link or where you want one.
2. Press `Ctrl+K` (`Cmd+K` on a Mac), or select **Link** in the toolbar that shows for a selection and for a cursor in a link.
3. In **Text**, enter the text to show.
4. In **Link**, enter a web address and press Enter. For a note or a file, enter part of its name and select it. Type `@` to list the notes you edited last.

The text of a link and the title of its note are separate: when you rename the note, the link still opens it and keeps its text. To see where a link leads, point to it, or move the cursor into it in **Rich** view; select the title or address shown to open it. On a touch screen in **Rich** view, tap a link to open, edit, copy or remove it.

To see the title and picture of a web page when you point to a link to it, turn on **Preferences** > **Editor** > **Enable link preview on hover**. Your vylk server reads the page, so the server learns its address, and the site sees a request from your server. This is off by default.

A link to a note that no longer exists has a dashed underline. To make a new note for it, point to the link, or tap it, and select **Create**. The new note's title is the text of the link.

In **Markdown** view, type `[[` and `]]` around the title of a note, such as `[[Shopping list]]`. When you next open the note, vylk shows it as a link to that note, and stores it that way when you edit the note. If several notes have that title, the text stays as it is. If no note has it, select it in the preview to make the note.

### Attach files and images

1. Open a note in a view where you can type.
2. Paste files, or drop them onto the note. In **Rich** view, you can also type `/` and select **Attach files…** to pick files.
3. If you added images, the image editor opens. For each image, you can crop it (drag a corner or an edge of the crop area), turn it, choose its **Quality**, and enter a **Caption**, which shows below the image. To leave an image out, select **Remove image**.
4. Select **Insert** or press Enter. vylk adds a link to each file at the cursor.

Other files need no dialog: GIFs, videos and audio show in the note. Files picked together are added in that order. Any other file shows as a row with its name, size and type when it is alone on its line, and as a link within text. If such a file is larger than 5 MB, vylk asks before it adds and uploads it; **Cancel** adds none of the files you picked with it. **Compressed** stores an image as WebP; **Original** keeps it as it is. **Preferences** > **Files** > **Image quality** sets which one the editor starts with.

When you add several images, select one in the row below the picture to edit it. **Quality for all images** applies to every image whose **Quality** is **Same as all**.

Every file has a menu (⋯) with its size, type and date. To open it, point to an image or video and select **File actions** (⋯) in its corner, select **File actions** in an audio player, or select any other file. On a touch screen, the button always shows. From the menu, you can:

- **Open** the file in a new tab, if the browser can show it. To open a file that shows as a row or a link without the menu, Ctrl-click it (Cmd-click on a Mac).
- **Download** the file.
- **Edit image…**, and then select **Save**. An image that was compressed cannot go back to its original quality, and a GIF cannot be edited.
- **Show as link** to show an image, video or audio file as a link in the text. To go back, open the link's menu and select **Show image**, **Show video** or **Show player**.
- **Add caption** or **Edit caption** for an image. In **Rich** view, you can also click a caption and type in it.
- **Rename** the file. Every note that uses it shows the new name. The extension stays.
- **Copy link**.
- **Remove from note**.

In **Rich** view, you can also remove an image: select it and press Backspace or Delete. To select an image, click it, or press Backspace just after it or at the start of the line below it. Typing while an image is selected starts a new paragraph after it. To move an image that is on its own line, drag it; on a touch screen, drag its block handle instead.

To play a video or audio file, select **Play**. Drag the position (for audio, the waveform), or use the arrow keys to move 5 seconds. Its name shows below it. Each file keeps its own volume until you close or reload vylk. The file loads only when you play it; until then, a video shows its length and size and, with **Thumbnails** on, one of its frames. Which formats play depends on the browser: one that the browser adding the file cannot play becomes a link, and audio longer than 20 minutes shows no waveform.

**Rich** view and the preview show the name a file has now. A link within text that has words of its own, such as `[Q4 numbers](/assets/…)`, keeps them. In **Markdown** view, a link keeps the name it was written with.

If a note links a deleted file that can still be restored, the note says so and until when. Select **Restore**, or save the note: a saved link brings the file back. Once the file is gone, the note shows its name and **(deleted)**. Select it, and then choose **Replace with a file…** or **Remove from note**.

To keep notes quick to open, vylk does not download their images on its own, except those you added on this page. Such an image shows a blurred preview, or its thumbnail with **Thumbnails** on. Select it to download and show it in full.

While files upload, the status shows how far they are, such as **Uploading 43%**. Select it to see each file, and to pause, resume or cancel its upload. An upload that failed says why; vylk tries it again on its own, or at once when you select **Try again**. A file larger than the server allows stays on your device until you cancel it. When you cancel an upload, the note keeps its link, which shows as deleted: select it, and then choose **Replace with a file…** or **Remove from note**.

You can work in other notes while files upload. If you reload or close vylk, uploads continue from where they stopped when you open it again in the same browser. An upload that makes no progress for 7 days, even a paused one, cannot be completed. Right after you add a large file, vylk needs a moment to save it on your device; if you leave during that time, the browser asks you first, because the file would not be added.

If a file never finished uploading from another device, open its menu and choose **Replace with a file…** or **Remove from note**.

To see the files a note links, select **Edit note**, and then open the attachments list below the tags. Select a file name to open it.

When you delete a note, vylk offers to delete the files that only that note uses.

### Manage files

Open **Preferences**, and then select **Files**. There you can:

- See how much space files use, the largest file the server accepts if there is a limit, and whether the server keeps files in its own storage or in S3.
- See whether files are end-to-end encrypted. If they are not, **Set up** opens the encryption settings. See [What is encrypted](encryption.md#what-is-encrypted). If some files were added before encryption was turned on, **Show files** lists them.
- Select **Manage** to search and sort files, and delete files. Select a file's **Used in** tag, or its **Unused** tag, to see the file and the notes that use it. **Rename** changes the name there too. **Open** shows images, videos, audio, PDFs and plain text in a new tab, and downloads any other file.
  - Click a column name to sort by it; click it again to reverse the order.
  - Click a row to select it. You can select only unused files: a file that a note uses, or that is still uploading, cannot be deleted. To stop an upload, cancel it. Ctrl-click (Cmd-click on a Mac) adds or removes one row, Shift-click selects the rows from the last one you picked, and the box in the header selects every unused file. With a row focused, the arrow keys move the selection, Shift with an arrow extends it, Space adds or removes the row, and Ctrl+A selects every unused file.
  - **Not encrypted** lists the files [added before encryption was turned on](#encrypt-files-added-before-encryption), when there are any. Each has an amber shield.
  - A deleted file leaves the list at once and its space frees up in 24 hours. Until then, **Undo** in the message, or a note that links the file, brings it back.
- Choose whether unused files are kept or deleted 30 days after the last note stopped using them.
- **Thumbnails** are small previews of images and videos in the list of files, in the attachments list of **Edit note**, and in notes until you download the image or play the video. They are on by default, and are made when a file is added or shown. Turn them off to store no previews of new files and to hide those that exist.
- **Persistent storage** shows whether the browser on this device keeps unsynced changes and files waiting to upload when storage is low. Each browser has its own setting. Some browsers ask you: select **Allow**. Chromium-based browsers decide on their own, and usually allow it for sites installed as an app. If the site is blocked, use the site settings of your browser.
- After a vault reset, the old vault's files cannot be opened and are deleted 30 days after the reset. Under **Files from the previous vault**, select **Delete now** to delete them earlier.

### Pin a note to the top of the list

In the notes list, select **Pin note** on the note. Pinned notes appear first. The other notes follow, with the most recently changed note first. To unpin a note, select **Unpin note**.

### Choose a view

Select a view in the view switcher. Each view is an icon; the current one is highlighted, and holding the pointer over an icon shows its name. The switcher is in the top bar. To move it to the top corner of the note, or to a row above the note, change **Preferences** > **Editor** > **Switcher position**. On a phone the views and **Zen** are in one menu, at the right of the bar at the bottom of the screen. On a touch screen, **Undo**, **Redo** and the actions of the current block are at the left of the same bar.

| View         | Shows                                        | Shortcut |
| ------------ | -------------------------------------------- | -------- |
| **Rich**     | Formatted text that you edit directly        | `Ctrl+1` |
| **Markdown** | The Markdown text only                       | `Ctrl+2` |
| **Preview**  | The formatted note only                      | `Ctrl+3` |
| **Split**    | The text and the formatted note side by side | `Ctrl+4` |

On macOS, use `Command` in place of `Ctrl`. On a phone, the menu does not show Split.

In Split, drag the bar between the two panes to change their widths. In the preview, you can select task checkboxes and drag blocks to change their order.

To choose the view that opens with each note, open **Preferences**, select **Editor**, and change **Open notes in**.

### Write without distractions in Zen

Zen hides everything around the note and shows it as one page. It works with every view.

- To turn Zen on or off, select **Zen** next to the view switcher, or press `Ctrl+5`.
- In Zen, the title, word count and view switcher sit in one row above the text. They fade while you type and come back when you move the pointer.
- To leave Zen, select **Exit Zen mode** or press Escape. The note stays in the same view.

To open every note in Zen, open **Preferences**, select **Editor**, and turn on **Start in Zen**.

### Write in the Rich view

The **Rich** view shows formatted text while the note stays Markdown. Type a prefix at the start of a line and press Space to change the line into a block. The prefix is not shown in the formatted text. A second `>` in a quote starts a quote inside it. The prefixes also work at the start of a heading, a list item, or a line in a quote or callout. A list marker typed right below a list of the same kind continues that list. Three backticks before the text of an item turn it into code, and on an empty item `---` and `|--` replace the item. List items, quotes and callouts can hold every kind of block, except that a callout or section you add to a quote or callout goes below it.

The view writes Markdown in one style. If a note uses another, such as `*` bullets, underlined headings, `$$` formulas or reference links, your first edit in **Rich** view changes it to that style. The meaning stays the same.

| Type                | Block              |
| ------------------- | ------------------ |
| `# `, `## `, `### ` | Heading 1, 2, or 3 |
| `- ` or `* `        | Bulleted list      |
| `1. `               | Numbered list      |
| `[] ` or `- [ ] `   | Checklist item     |
| `> `                | Quote              |
| `---`               | Divider            |
| `\|--`              | Table              |
| Three backticks     | Code block         |

- Press Enter to start a new paragraph, or to continue a list, quote, callout, or section. On an empty line at the end of one, Enter leaves it; in a nested list or quote it moves out one level first. In an item that has items under it, the new item is the first of those. In a code block, Enter keeps the indentation, and a third Enter at the end, or typing the closing backticks on a line of their own, leaves the block. On an empty heading, Enter makes it text. In the last row of a table, press Enter twice to leave the table.
- Press `Shift+Enter` to add a line break in the same paragraph, list item, quote, or callout.
- Press Backspace at the start of a heading, list item, quote, or code block to turn it into text. Press it again to join the text to the block above. Deleting the text of a block leaves the block. A nested list item or quote moves out one level first.
- Backspace after a table, callout, code block, formula, divider, image, or section selects that block, and Delete before one does the same. Press the key again to remove the block, or type to start a paragraph below it.
- The arrow keys move through the text you can see and skip the spacing between blocks. Where a table, callout, divider, or section starts or ends the note, Arrow Up above it or Arrow Down below it opens an empty line. You can also click the empty space there. Vylk keeps the line only if you type in it.
- Hold Shift with the arrow keys to extend the selection. A selection that reaches into a table from outside takes the whole table. Copy or cut puts both Markdown and formatted text on the clipboard. Text pasted from web pages and documents keeps its headings, lists, links, and emphasis. Text pasted into a quote, a callout or code stays in it. To paste plain text, press `Ctrl+Shift+V`.
- `Ctrl+Home` and `Ctrl+End` go to the start and end of the note. `Ctrl+Shift+Up` and `Ctrl+Shift+Down` extend the selection by a block, and `Ctrl+Shift+Home` and `Ctrl+Shift+End` extend it to the start or end of the note.
- In a list, press Tab and `Shift+Tab`, or `Ctrl+]` and `Ctrl+[`, to indent and outdent an item together with everything in it, from any of its text. An item that changes level takes the bullet or number of the list it joins. In a new item, two spaces and a marker, such as ` -`, also indent it. In a code block, Tab inserts two spaces and `Shift+Tab` removes them; with text selected, both move its lines. In a section's title, Tab moves into its body, and `Shift+Tab` in the text of its body returns to the title. In other text, Tab and `Shift+Tab` do nothing.
- Press `Ctrl+Enter` to tick or untick the current checklist item, or all selected ones.
- Press `Ctrl+K` to add a link. It uses the selected text or the word at the caret, and asks for the text where there is none.
- Text typed at the end of bold, italic, underlined, or struck-through text continues that style. Press the style's shortcut again to stop. Text typed after a link or inline code is plain.
- Point at a block to show its handle in the left gutter. It hides while you type. Drag the handle to move the block, or click it for **Move up**, **Move down**, **Duplicate** and **Delete**, and in a list **Indent** and **Outdent**. A list item moves with everything in it. On a phone the handle follows the block with the caret. The **⋯** button in the bottom bar opens the same menu; in a table, that button is **Table actions**. In a list on a phone, **Outdent** and **Indent** are next to it. Press `Alt+Shift+Up` or `Alt+Shift+Down` to move the current block or all selected blocks, or `Alt+F10` for the menu.
- Press Escape to close a menu or to deselect a block. To leave the editor with the keyboard, press Escape and then Tab. The focus moves to the view switch.
- Type `/` at the start of a line or after a space to open the block menu. Type to filter it, use the arrow keys to choose an item, and press Enter to insert it. Press Escape to keep the typed text, or Tab to remove it. The menu lists items from A to Z. The block goes below the text you typed `/` after. On an empty line or in front of text, the line becomes the block.
- Select text to open the formatting toolbar. Its first button lists the text styles: text and headings 1 to 3. The other buttons are bold, italic, strikethrough, underline, links, quotes, inline code, code blocks, lists, checklists, and dividers. The quote button puts several lines in a quote as they are, lists and headings included, and takes them out again. A format applies to all selected text, table cells included; code, formulas, and pictures stay as they are. On a touch screen the toolbar takes the place of the bar at the bottom of the screen. The link dialog takes separate text and URL fields, so a link's text can contain spaces.
- To add a collapsible section, type `/` and choose **Collapsible section**. Type the title, then press Enter to start the body. Select the triangle to collapse or expand it. In Markdown the section is `<details>` and `<summary>` HTML, with `open` when it is open; GitHub and other Markdown tools render it.
- To add a callout, type `/` and choose **Callout**, or type `> [!TIP]` and press Space. Select the icon and label at the top to switch between **Note**, **Tip**, **Important**, **Warning**, and **Caution**. The body works like a quote. In Markdown a callout is a GitHub alert, `> [!NOTE]` followed by `> ` lines; GitHub and other Markdown tools render it. An HTML comment line directly above an alert is kept as written and hidden in Preview.
- To add a table, type `/` and choose **Table**, or type `|--` or a header row such as `| Day | Plan |` and press Enter. A row typed the same way into an empty row fills its cells. Tab moves to the next cell; Tab in the last cell adds a row. Enter adds a line break inside a cell, and in an empty last row it leaves the table. The row and column menus (the ⋮ buttons) insert, delete or move them, sort, or align a column. **Table actions** at the bottom right adds rows or columns and copies or deletes the table. Press `Alt+F10` in a cell for the table menu, then choose **Row actions** or **Column actions** to reach the same commands from the keyboard; the Right and Left arrow keys open them and go back. Drag a border between columns to resize them, or drag the table's right edge to narrow the last column and the whole table. Double-click a border to make the columns even again. Preview uses the same widths. Pasting a Markdown, HTML, or tab-separated table creates a real table. In Markdown, leave a blank line between a list item or quote and a table below it; without one, the rows are text. On a phone, **Table actions** in the bottom bar adds a row below or a column to the right of the current cell, and has the row and column menus. Use the handle to the left of the table to move, duplicate or delete the table.
- To add a formula within text, type it between dollar signs, such as `$x^2$`. **Rich** view shows the formula, and its source while the caret is in it. To edit a formula, click it. The dollar signs must touch the formula and have no letter or digit right outside them, so prices such as $5 and $10 stay text. If the formula is not valid LaTeX, its source shows in red; point to it to see why.
- To add a math block, type `/` and choose **LaTeX math block**, or type `$$` on an empty line and press Enter. Enter a formula in LaTeX; it renders above the source as you type. Another `$$` on its own line ends the block. Pasting `$$…$$`, on one line or several, creates the same block. In Markdown a math block is a ` ```math ` fence, or a formula between `$$` on lines of its own; a ` ```latex ` fence stays an ordinary code block. If the formula is not valid LaTeX, the block shows the error and keeps the source editable.
- An empty line shows **Type / for commands…**. The empty first line of a section shows **Add section content…**, and an empty note shows **Start writing…**.

Shortcuts for moving blocks:

| Action              | Shortcut         |
| ------------------- | ---------------- |
| Move the block up   | `Alt+Shift+Up`   |
| Move the block down | `Alt+Shift+Down` |
| Block menu          | `Alt+F10`        |

Undo restores earlier Markdown, including the syntax used to create formatting. If **Rich** view formats something you typed that you want as plain text, such as `1986. ` or `2*3*4`, press Ctrl+Z (Cmd+Z on a Mac) right after it changes: the characters stay as you typed them. Switch to **Markdown** to see your latest edits and change the syntax directly.

### Change how vylk looks

1. Select **Preferences**.
2. Select **Appearance** to change the theme, the accent color, the interface font, and the content width.
3. Select **Home** to choose the layout of the note list and whether it shows titles only.
4. Select **Editor** to change the Markdown font, the font for Rich and Preview, whether the Markdown view and Split color Markdown syntax, and how this device syncs.
5. Select **Zen mode** to change the page width, the font Rich and Preview use in Zen, and what shows above the text.

vylk saves each change at once and applies it to all your devices. The **Sync** setting applies only to the device where you change it. To undo all changes, select **Account**, select **Restore default settings**, and then select **Restore settings**. Your notes do not change.

### Sync manually on one device

Manual sync keeps your changes on this device until you sync them. The device still receives changes from your other devices.

1. Select **Preferences**, and then select **Editor**.
2. In **Sync**, select **Manual**.
3. Select **Turn off sync**. vylk asks for this confirmation once on each device.

The header shows how many notes and files have pending changes, for example **3 pending**. To see them, select that button. To sync them, select **Sync now** or press `Ctrl+S`. Files upload only after you sync, and the header then shows their progress.

To return to automatic sync, select **Automatic** in **Sync**. vylk sends the pending changes immediately.

Do not clear your browser data while changes are pending. Clearing it deletes them.

### Use keyboard shortcuts

Some shortcuts are a key combination. Others are a sequence: press the prefix `Ctrl+E`, release it, and then press one more key.

| Action                                         | Shortcut                      |
| ---------------------------------------------- | ----------------------------- |
| Sync your changes now                          | `Ctrl+S`                      |
| Bold                                           | `Ctrl+B`                      |
| Italic                                         | `Ctrl+I`                      |
| Add or edit a link                             | `Ctrl+K`                      |
| Underline in the Rich view                     | `Ctrl+U`                      |
| Inline code in the Rich view, with a selection | `Ctrl+E`                      |
| Inline code in the Rich view                   | `Ctrl+Shift+E` or ``Ctrl+` `` |
| Strikethrough in the Rich view                 | `Ctrl+Shift+X`                |
| Create a note                                  | `Ctrl+E`, then `N`            |
| Open preferences                               | `Ctrl+E`, then `P`            |
| Edit the title                                 | `Ctrl+E`, then `T`            |
| Edit the tags                                  | `Ctrl+E`, then `G`            |
| Return to the editor                           | `Ctrl+E`, then `E`            |
| Switch between the editor and the preview      | `Ctrl+E`, then `4`            |
| Open AI Assist, when it is on                  | `Ctrl+E`, then `A`            |

On macOS, use `Command` in place of `Ctrl`.

To change a shortcut or the prefix, open **Preferences** and select **Shortcuts**.

## AI Assist

AI Assist sends text from a note to an AI service that you choose. The AI can answer questions and suggest changes. vylk changes the note only when you accept a suggestion. AI Assist is off until you turn it on.

### Set up AI Assist

You need an API key from an AI service. A chat subscription, such as ChatGPT Plus or Claude Pro, does not include an API key. The service bills API use separately.

1. Create an API key on the API keys page of the service. The table has a link for each service.
2. In vylk, open **Preferences**, select **AI**, and turn on **Enable AI Assist**.
3. Select **Add configuration**.
4. Enter a **Name**, the **Endpoint**, the **Model**, and the **API Key**. Use the endpoint from the table. For a model name, see the website of the service or [models.dev](https://models.dev/).
5. Select **Test**. When **OK** appears, select **Save**.

| Service    | Endpoint                       | API keys                                                         |
| ---------- | ------------------------------ | ---------------------------------------------------------------- |
| OpenRouter | `https://openrouter.ai/api/v1` | [OpenRouter API keys](https://openrouter.ai/settings/keys)       |
| OpenAI     | `https://api.openai.com/v1`    | [OpenAI API keys](https://platform.openai.com/api-keys)          |
| Anthropic  | `https://api.anthropic.com/v1` | [Claude Console keys](https://platform.claude.com/settings/keys) |

To try AI Assist at no cost, use OpenRouter with the model `openrouter/free`. Free models have usage limits.

Other services that support the OpenAI API format also work, including a model that runs on your own computer. The first configuration that you save after a successful test is put in use, marked **In use**. To switch, open the **More actions** menu (⋯) next to another configuration and select **Use this provider**, or choose it from the provider list in the AI panel.

### Ask the AI about a note

1. Open a note in the Markdown view, outside Zen. AI Assist is not available in the other views.
2. Select **Open AI**, or press `Ctrl+E`, then `A`. To ask about part of the note, select the text first and then select **Ask AI**.
3. Choose what the AI can read: **No note text**, **Selected text**, or **Entire note**.
4. Type your request and press `Enter`.
5. Review each suggested change. To accept a change, select its check mark. To reject it, select its cross. To decide on every change, select **Accept all** or **Reject all**. vylk saves each accepted change to the note.

The AI does not see the title, the tags, or text that you did not share. vylk sends the shared text and your messages through your vylk server to the AI service. This includes encrypted notes: vylk decrypts the shared text on your device before it sends it. The server keeps API keys in its database, so keep your backups private.

## Use other devices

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

Every device must trust the certificate. A certificate for a public domain name, such as the one that Caddy gets, is trusted by default.

### Install vylk as an app

You can add vylk to the home screen of a phone or to the app list of a computer. The address must use HTTPS, or `localhost` on the computer that runs vylk.

- In Chrome or Edge on a computer, select the install icon in the address bar.
- In Chrome on Android, open the menu, and then select **Add to Home screen** or **Install app**.
- In Safari on iPhone or iPad, select **Share**, and then select **Add to Home Screen**.

### Use vylk offline

1. Open vylk over HTTPS, or on `localhost`, on the device.
2. Sign in while the device can reach vylk.

You can now open vylk and edit notes on that device without a connection. The status shows **Offline · Retry**, even when the status display is compact or off. To try to reconnect, select it. Your changes sync when the device reconnects, and the status briefly shows **Back online**. Do not clear the browser data for vylk while the status shows **Offline** or **Saving**, or you lose those changes.

### Sign out a device

1. Open **Preferences**, and then select **Account**.
2. Find the device in **Devices**. The current device shows **This device**.
3. Select **Sign out** next to the device.
4. Select **Sign out** again to confirm.

A device that is offline signs out when it reconnects. Signing out does not delete the notes that the device already has. If you lost a device and encryption is on, also [change your password](#change-your-password).

## Encryption

### Turn on encryption

Before you start:

- [Back up your notes](#back-up-your-notes).
- Open vylk over HTTPS, or on `localhost` on the computer that runs vylk.
- Keep the setup window open until it finishes. It can take several minutes for many notes.

To turn on encryption:

1. Open **Preferences**, and then select **Encryption**.
2. Select **Set up encryption**.
3. In **Current password**, enter your vylk password, and then select **Continue**.
4. Write down the 24 words of your recovery key, or select **Download recovery key**. Keep the recovery key away from the computer that runs vylk.
5. Select **I saved my key**.
6. Enter the 24 words in order, one at a time.
7. Select **Encrypt notes**.

When setup finishes, every device is signed out. Sign in again with the same password. Then:

1. Restart vylk.
2. [Change your password](#change-your-password). Until you do, the server's `VYLK_PASSWORD` setting can unlock your notes.
3. Open vylk on each of your other devices and sign in. Each device encrypts its stored notes when you sign in.
4. If the notes have files, [encrypt them too](#encrypt-files-added-before-encryption).

For an explanation of what encryption protects, read [End-to-end encryption](encryption.md).

### Encrypt files added before encryption

Turning on encryption encrypts the names of the files that are already on the server, but not their content. To encrypt the content:

1. Open **Preferences**, and then select **Files**.
2. Select **Show files**. This button is there only while some files are not encrypted.
3. Select one or more files, and then select **Encrypt**.
4. Select **Encrypt** again to confirm.

You can also select **Encrypt** in the details of a file.

vylk downloads each file, encrypts it in your browser, and uploads it again. Every part is checked with a checksum when it is stored. The original is deleted only when the whole encrypted copy is stored, so the server needs room for both.

To see how far it is, or to pause or cancel it, select the upload status. If you cancel, the file stays as it was. If you reload or close vylk, it continues when you open vylk again in the same browser. On another device, select **Encrypt** there to continue. If nothing happens for 7 days, the unfinished copy is deleted, and encrypting starts over.

Turning on encryption deletes thumbnails. A new, encrypted one is made when a note shows the image or video.

### Resume encryption setup

If setup stopped before it finished, vylk keeps your notes readable but does not save changes to them.

1. Open **Preferences**, and then select **Encryption**.
2. Select **Resume encryption**.
3. Enter your vylk password, the password used when setup started, and the recovery key from that setup.

### Sign in with your recovery key

1. On the sign-in page, select **Forgot password?**.
2. Select **Use recovery key**.
3. Enter the 24 words in order, or paste the whole key.
4. Select **Sign in**.

vylk asks you to change your password. Select **Change password** and choose a new one.

### Change your password

1. Open **Preferences**, and then select **Encryption**.
2. Select **Change password**.
3. Select **Use password** or **Use recovery key**, and enter it.
4. Enter the new password in **New password** and **Repeat new password**.
5. To keep other devices signed in, clear **Sign out other devices**.
6. Select **Save password**.

Use the new password to sign in on every device. Your recovery key does not change.

### Replace your recovery key

Replace the recovery key if someone else might have seen it.

1. Open **Preferences**, and then select **Encryption**.
2. Select **Change recovery key**.
3. Confirm that it is you with your password or your current recovery key.
4. Write down or download the new 24 words, and then confirm them.
5. Select **Save recovery key**.

The old recovery key stops working. Your other devices are signed out.

### If you lose your password and recovery key

Nobody can decrypt your notes, and a backup does not help, because the backup is encrypted too. To use vylk again, start with an empty notes list:

1. Stop vylk.
2. Move the notes folder and the `vylk.db` file to another folder. Do not delete them if you might find your password or recovery key later.
3. Start vylk.

vylk starts with no notes and no encryption. Each device shows **Notes database changed**. Select **Switch** on each device.

## Keep your notes safe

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

The file `vylk-backup.tar.gz` is created in the current folder. If encryption is on, keep your password or recovery key separately from the backup. You need one of them to read the backup.

### Restore a backup

1. Stop vylk.
2. Move the current notes folder and `vylk.db` file to another folder.
3. Copy the notes folder and the database files from the backup to their places.
4. Start vylk.
5. Reload vylk on each device.

If the backup came from another installation, each device shows **Notes database changed**. See the next guide.

### Respond to "Notes database changed"

vylk shows this message when the address now serves a different database than the one that the device synced with. For an explanation, read [When the database changes](concepts.md#when-the-database-changes).

- Select **Keep changes** if the device has changes that you want to keep. Then restart vylk with the earlier notes folder and database, and reload the page. The changes sync to that database.
- Select **Switch** to use the new database. This deletes the notes and the unsynced changes stored on this device. Notes stored by the program are not affected. You then sign in again.

### Resolve conflicting edits

vylk shows **Resolve conflicting edits** when two devices changed the same part of a note.

1. Compare **This device** and **Other device**.
2. Select **Use this device** or **Use other device**. You can then edit the result in **Merged note to save**. To see the text that both versions started from, select **Show the common original**.
3. Select **Save resolution**.

To keep both versions, select **Keep as copy**. To decide later, select **Resolve later**. The note keeps a conflict mark until you resolve it.

### Update vylk

Updates keep your notes and settings.

- Ubuntu or Debian: run `sudo apt update && sudo apt upgrade vylk`.
- Fedora: run `sudo dnf upgrade vylk`.
- Arch Linux: run `yay -Syu vylk-bin`.
- macOS with Homebrew: run `brew update && brew upgrade vylk`.
- Downloaded program: download the new version and replace the old file.
- Docker: remove the container with `docker rm -f vylk`. Then run your `docker run` command again with the new version tag. Keep the same volume.

After you update, restart vylk, and then reload vylk on each device.

### Move vylk to another computer

1. On the old computer, [back up your notes](#back-up-your-notes).
2. On the new computer, [install vylk](getting-started.md#install-vylk).
3. Copy the notes folder and the database files to the folder where you will start vylk.
4. Start vylk with the same password.

Your devices keep their notes and sync with the new computer if they use the same address. If the address changes, sign in at the new address on each device.

## Run vylk on a server

### Read the password from a file

Use `VYLK_PASSWORD_FILE` to keep the password out of the command line and the environment, for example with Docker secrets.

```sh
printf '%s' 'replace-with-your-password' > vylk-password
chmod 600 vylk-password
docker run -d --name vylk -p 127.0.0.1:8080:8080 -v vylk-data:/data -v "$PWD/vylk-password":/run/secrets/vylk_password:ro -e VYLK_PASSWORD_FILE=/run/secrets/vylk_password toxdes/vylk:__VYLK_VERSION__
```

### Run vylk without opening a browser

On a server without a screen, start vylk with `--no-browser`, or set `VYLK_NO_BROWSER=1`.

### Run a public demo

Set `VYLK_DISABLE_VAULT_CHANGES=true`. Visitors can still sign in and change notes, but they cannot turn on encryption, change the password or recovery key, or sign out other devices. For every setting, see the [command-line reference](cli-reference.md#environment-variables).
