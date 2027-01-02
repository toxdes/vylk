# The vylk app

How every part of the app behaves.

## Write and organize

### Organize notes with tags

1. Open a note.
2. Select **Edit note** (the pencil) next to the note title.
3. In **Tags**, enter one or more tags, separated by commas. For example, enter `home, recipes`.
4. Select **Save**.

The tags appear above the notes list. Select a tag to show only the notes that have it. Select **All** to show every note.

On phones, the list shows one row of tags per note. If more tags do not fit, select **+2** (or the number shown) at the end of the row to show them all.

To change the order of a note's tags, drag a tag in **Edit note**. With the keyboard, press Backspace in the tags field to select a tag, then press `Alt+Left` or `Alt+Right`. Select **Save** to keep the new order.

To rename, merge, color or delete tags, open **Manage tags** in the tag bar. The change applies to every note that has the tag. Notes that this device still has to download change when they arrive.

To show a note's tags above it, turn on **Preferences** > **Editor** > **Show tags**. Select **+** at the end of that line to edit them.

### Sensitive notes

In **Edit note**, turn on **Sensitive** and select **Save**. Home shows **Hidden for privacy** and a lock. It hides the tags and preview. Search and link suggestions omit the note. Select **Open note** to confirm, even when following a link.

Turn on **Preferences** > **Home** > **Hide sensitive notes** to hide these notes from Home. To show them again, select **Preferences** beside the hidden count and turn off **Hide sensitive notes**. Both settings apply to each device when it syncs.

Anyone signed in can open the note. Files, tags in **Manage tags** and links in other notes remain visible.

### Link to a note, a file or a web page

In **Rich** view:

1. Type `@` at the start of a line or after a space. To link in the middle of a word, type `[[` instead.
2. Type part of the name of a note or a file. With nothing typed, the list shows the notes you edited last.
3. Press Enter to use the highlighted name, or select another one. To make a new note, select **New note**. If nothing matches a name of one word, **New note** is highlighted. For a longer name, select it. The text becomes a link once the new note is stored on this device. To add a file from your device as a link, select **New file…**. Press Escape to keep the text as you typed it.

To give a link a text of your own, or to link to a web page:

1. Select text, or put the cursor in a link or where you want one.
2. Press `Ctrl+K` (`Cmd+K` on a Mac), or select **Link** in the toolbar that shows for a selection and for a cursor in a link.
3. In **Text**, enter the text to show.
4. In **Link**, enter a web address and press Enter. For a note or a file, enter part of its name and select it. Type `@` to list the notes you edited last.

The text of a link and the title of its note are separate: when you rename the note, the link still opens it and keeps its text. To see where a link leads, point to it, or move the cursor into it in **Rich** view; select the title or address shown to open it. On a touch screen in **Rich** view, tap a link to open, edit, copy or remove it.

To see the title and picture of a web page when you point to a link to it, turn on **Preferences** > **Editor** > **Enable link preview on hover**. Your vylk server reads the page, so the server learns its address, and the site sees a request from your server. This is off by default. With encryption on, each device has its own setting, which starts off.

A link to a note that no longer exists has a dashed underline. To make a new note for it, point to the link, or tap it, and select **Create**. The new note's title is the text of the link.

In **Markdown** view, type `[[` and `]]` around the title of a note, such as `[[Shopping list]]`. When you next open the note, vylk shows it as a link to that note, and stores it that way when you edit the note. If several notes have that title, the text stays as it is. If no note has it, select it in the preview to make the note. While this device still downloads your notes, these titles stay as text, and a link to a note that is not here yet has no **Create**.

### Attach files and images

1. Open a note in a view where you can type.
2. Paste files, or drop them onto the note. In **Rich** view, you can also type `/` and select **Attach files…** to pick files.
3. If you added images, the image editor opens. For each image, you can crop it (drag a corner or an edge of the crop area), turn it, choose its **Quality**, and enter a **Caption**, which shows below the image. To leave an image out, select **Remove image**.
4. Select **Insert** or press Enter. vylk adds a link to each file at the cursor.

Other files need no dialog: GIFs, videos and audio show in the note. Files picked together are added in that order. Any other file shows as a row with its name, size and type when it is alone on its line, and as a link within text. If such a file is larger than 5 MB, vylk asks before it adds and uploads it; **Cancel** adds none of the files you picked with it. **Compressed** stores an image as WebP; **Original** stores the file exactly as it is, including a motion photo's video. If you crop or turn an image, vylk makes a new file from the picture. **Preferences** > **Files** > **Image quality** sets which one the editor starts with.

When you add several images, select one in the row below the picture to edit it. **Quality for all images** applies to every image whose **Quality** is **Same as all**.

### Use a file in a note

Every file has a menu (⋯) with its size, type and date. To open it, point to an image or video and select **File actions** (⋯) in its corner, select **File actions** in an audio player, or select any other file. On a touch screen, the button always shows. From the menu, you can:

- **Open** the file in a new tab, if the browser can show it. To open a file that shows as a row or a link without the menu, Ctrl-click it (Cmd-click on a Mac).
- **Download** the file.
- **Edit image…**, and then select **Save**. An image that was compressed cannot go back to its original quality, and a GIF cannot be edited.
- **Show as link** to show an image, video or audio file as a link in the text. To go back, open the link's menu and select **Show image**, **Show video** or **Show player**.
- **Add caption** or **Edit caption** for an image. In **Rich** view, you can also click a caption and type in it.
- **Rename** the file. Every note that uses it shows the new name. The extension stays. Within text, a link follows the new name only if its text is a name the file has or had; other words stay as you wrote them.
- **Copy link**.
- **Remove from note**.

In **Rich** view, you can also remove an image: select it and press Backspace or Delete. To select an image, click it, or press Backspace just after it or at the start of the line below it. Typing while an image is selected starts a new paragraph after it. To move an image that is on its own line, drag it; on a touch screen, drag its block handle instead.

**Rich** view and the preview show the name a file has now. A link within text that has words of its own, such as `[Q4 numbers](/assets/…)`, keeps them. In **Markdown** view, a link keeps the name it was written with.

### Load images from other sites

An image with an address on another site, such as `![Map](https://example.com/map.png)`, does not load on its own, because loading it tells that site your IP address and when you open the note. Its place shows **Image from example.com**, and a line above the note counts the hidden images. Your own files always load, also from S3-compatible storage.

- Select **Load images**, or a hidden image, to load them all until you leave the note. An image that you then add from another site stays hidden.
- To load a site's images from now on, select the arrow next to **Load images**, and then **Always allow example.com**. With several sites, select one of them or all of them under **Always allow**.
- To change the list, select **Manage allowed sites…** in that menu, or **Manage** in **Preferences** > **Editor** > **Images from other sites**. To allow a site and its subdomains, add `*.example.com`. **Always load** loads images from every site.

These choices stay in this browser until you clear its data for vylk. Images load only over HTTPS.

### View images, video, and audio

To keep notes quick to open, vylk does not download their images on its own, except those you added on this page. Such an image shows a blurred preview, or its thumbnail with **Thumbnails** on. Select it to download and show it in full.

To play a video or audio file, select **Play**. Drag the position (for audio, the waveform), or use the arrow keys to move 5 seconds. Its name shows below it. Each file keeps its own volume until you close or reload vylk. Playback pauses when you leave the note or switch to a view that does not show the player. The file loads only when you play it; until then, a video shows its length and size and, with **Thumbnails** on, one of its frames. Which formats play depends on the browser: one that the browser adding the file cannot play becomes a link, and audio longer than 20 minutes shows no waveform.

### Follow uploads

While files upload, the status shows how far they are, such as **Uploading 43%**. Select it to open **Pending changes**, where you can pause, resume or cancel each upload. An upload that failed says why; vylk tries it again on its own, or at once when you select **Try again**. vylk refuses a file larger than the server allows when you add it, and keeps no copy of it. If the server refuses a file only later, for example because you added it while offline, vylk's copy stays on your device until you cancel the upload. When you cancel an upload, the note keeps its link, which shows as deleted: select it, and then choose **Replace with a file…** or **Remove from note**.

You can work in other notes while files upload. If you reload or close vylk, uploads continue from where they stopped when you open it again in the same browser. An upload that makes no progress for 7 days, even a paused one, cannot be completed. Right after you add a large file, vylk needs a moment to save it on your device; if you leave during that time, the browser asks you first, because the file would not be added.

If a file never finished uploading from another device, open its menu and choose **Replace with a file…** or **Remove from note**.

### Restore or replace a deleted file

If a note links a deleted file that can still be restored, the note says so and until when. Select **Restore**, or save the note: a saved link brings the file back. Once the file is gone, the note shows its name and **(deleted)**. Select it, and then choose **Replace with a file…** or **Remove from note**. Other links to the same file in the note stay as they are.

### Manage files

Open **Preferences**, and then select **Files**. There you can:

- See how much space files use, the largest file the server accepts if there is a limit, and whether the server keeps files in its own storage or in S3.
- See whether files are end-to-end encrypted. If they are not, **Set up** opens the encryption settings. See [What is encrypted](encryption.md#what-is-encrypted). If some files were added before encryption was turned on, **Show files** lists them.
- Select **Manage** to search and sort files, and delete files. Select a file's **Used in** tag, or its **Unused** tag, to see the file and the notes that use it. **Rename** changes the name there too. **Open** shows images, videos, audio, PDFs and plain text in a new tab, and downloads any other file.
- Choose whether unused files are kept or deleted 30 days after the last note stopped using them.
- **Thumbnails** are small previews of images and videos in the list of files, in the attachments list of **Edit note**, and in notes until you download the image or play the video. They are on by default, and are made when a file is added or shown. Turn them off to store no previews of new files and to hide those that exist.
- **Persistent storage** shows whether the browser on this device keeps unsynced changes and files waiting to upload when storage is low. Each browser has its own setting. Some browsers ask you: select **Allow**. Chromium-based browsers decide on their own, and usually allow it for sites installed as an app. If the site is blocked, use the site settings of your browser.
- After a vault reset, the old vault's files cannot be opened and are deleted 30 days after the reset. Under **Files from the previous vault**, select **Delete now** to delete them earlier.

In the list of files that **Manage** opens:

- Click a column name to sort by it; click it again to reverse the order.
- Click a row to select it. You can select only unused files: a file that a note uses, or that is still uploading, cannot be deleted. Notes with changes that are still only on this device count too. To stop an upload, cancel it. Ctrl-click (Cmd-click on a Mac) adds or removes one row, Shift-click selects the rows from the last one you picked, and the box in the header selects every unused file. With a row focused, the arrow keys move the selection, Shift with an arrow extends it, Space adds or removes the row, and Ctrl+A selects every unused file.
- **Not encrypted** lists the files [added before encryption was turned on](encryption.md#encrypt-files-added-before-encryption), when there are any. Each has an amber shield.
- A deleted file leaves the list at once and its space frees up in 24 hours. Until then, **Undo** in the message, or a note that links the file, brings it back.

To see the files a note links, select **Edit note**, and then open the attachments list below the tags. Select a file name to open it.

When you delete a note, vylk offers to delete the files that only that note uses.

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

On macOS, use `Command` in place of `Ctrl`. A phone has no room for Split: the menu does not show it, and a note that opens in Split shows the Markdown text.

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

| Type                | Block                   |
| ------------------- | ----------------------- |
| `# `, `## `, `### ` | Heading 1, 2, or 3      |
| `- ` or `* `        | Bulleted list           |
| `1. `               | Numbered list           |
| `[] ` or `- [ ] `   | Checklist item          |
| `1. [ ] `           | Numbered checklist item |
| `> `                | Quote                   |
| `---`               | Divider                 |
| `\|--`              | Table                   |
| Three backticks     | Code block              |

- Type `/` at the start of a line or after a space to open the block menu. Type to filter it, use the arrow keys to choose an item, and press Enter to insert it. Press Escape to keep the typed text, or Tab to remove it. The menu lists items from A to Z. The block goes below the text you typed `/` after. On an empty line or in front of text, the line becomes the block.
- Press Enter to start a new paragraph, or to continue a list, quote, callout, or section. On an empty line at the end of one, Enter leaves it; in a nested list or quote it moves out one level first. In an item that has items under it, the new item is the first of those. In a code block, Enter keeps the indentation, and a third Enter at the end, or typing the closing backticks on a line of their own, leaves the block. On an empty heading, Enter makes it text. In the last row of a table, press Enter twice to leave the table.
- Press `Shift+Enter` to add a line break in the same paragraph, list item, quote, or callout.
- Press Backspace at the start of a heading, list item, quote, or code block to turn it into text. Press it again to join the text to the block above. Deleting the text of a block leaves the block. A nested list item or quote moves out one level first.
- In a list, press Tab and `Shift+Tab`, or `Ctrl+]` and `Ctrl+[`, to indent and outdent an item together with everything in it, from any of its text. An item that changes level takes the bullet or number of the list it joins. In a new item, two spaces and a marker, such as ` -`, also indent it. In a code block, Tab inserts two spaces and `Shift+Tab` removes them; with text selected, both move its lines. In a section's title, Tab moves into its body, and `Shift+Tab` in the text of its body returns to the title. In other text, Tab and `Shift+Tab` do nothing.
- Press `Ctrl+Enter` to tick or untick the current checklist item, or all selected ones.
- An empty line shows **Type / for commands…**. The empty first line of a section shows **Add section content…**, and an empty note shows **Start writing…**.

Undo restores earlier Markdown, including the syntax used to create formatting. If **Rich** view formats something you typed that you want as plain text, such as `1986. ` or `2*3*4`, press Ctrl+Z (Cmd+Z on a Mac) right after it changes: the characters stay as you typed them. Switch to **Markdown** to see your latest edits and change the syntax directly.

### Select and move blocks in the Rich view

- The arrow keys move through the text you can see and skip the spacing between blocks. Where a table, callout, divider, or section starts or ends the note, Arrow Up above it or Arrow Down below it opens an empty line. You can also click the empty space there. vylk keeps the line only if you type in it.
- Hold Shift with the arrow keys to extend the selection. A selection that reaches into a table from outside takes the whole table. Copy or cut puts both Markdown and formatted text on the clipboard. Text pasted from web pages and documents keeps its headings, lists, links, and emphasis. Text whose spaces and line breaks carry its layout, such as code, keeps them: it pastes as plain text, or as a code block among other text. Other formatted text keeps the spaces that the page shows. Markdown counts on from the first number of a list, so a list whose numbers jump becomes several lists. A pasted table cell that covers several rows or columns fills the first of them and leaves the others empty. Text pasted into a quote, a callout or code stays in it. Inline code and formulas take the text without its formatting. To paste plain text, press `Ctrl+Shift+V`.
- `Ctrl+Home` and `Ctrl+End` go to the start and end of the note. `Ctrl+Shift+Up` and `Ctrl+Shift+Down` extend the selection by a block, and `Ctrl+Shift+Home` and `Ctrl+Shift+End` extend it to the start or end of the note.
- Backspace after a table, callout, code block, formula, divider, image, or section selects that block, and Delete before one does the same. Press the key again to remove the block, or type to start a paragraph below it.
- Point at a block to show its handle in the left gutter. It hides while you type. Drag the handle to move the block, or click it for **Move up**, **Move down**, **Duplicate** and **Delete**, and in a list **Indent** and **Outdent**. A list item moves with everything in it. On a phone the handle follows the block with the caret. The **⋯** button in the bottom bar opens the same menu; in a table, that button is **Table actions**. In a list on a phone, **Outdent** and **Indent** are next to it. Press `Alt+Shift+Up` or `Alt+Shift+Down` to move the current block or all selected blocks, or `Alt+F10` for the menu.
- Press Escape to close a menu or to deselect a block. To leave the editor with the keyboard, press Escape and then Tab. The focus moves to the view switch.

### Format text in the Rich view

- Select text to open the formatting toolbar. When AI Assist is on, its first button is **Use AI**. Next is the list of text styles: text and headings 1 to 3. The other buttons are bold, italic, strikethrough, underline, links, quotes, inline code, code blocks, lists, checklists, and dividers. The quote button puts several lines in a quote as they are, lists and headings included, and takes them out again. A format applies to all selected text, table cells included; code, formulas, and pictures stay as they are. On a touch screen the toolbar takes the place of the bar at the bottom of the screen. The link dialog takes separate text and URL fields, so a link's text can contain spaces.
- Press `Ctrl+K` to add a link. It uses the selected text or the word at the caret, and asks for the text where there is none.
- Text typed at the end of bold, italic, underlined, or struck-through text continues that style. Press the style's shortcut again to stop. Text typed after a link or inline code is plain.
- These HTML tags show as formatting: `<u>` underline, `<kbd>` a key, `<mark>` a highlight, `<sub>` and `<sup>` lowered and raised text. Type the opening tag, the text, and the closing tag. A tag with attributes, without its closing tag, or of another kind stays as text, as in Preview.
- HTML comments, `<!-- … -->`, show as written in a muted color, and Preview leaves them out. Edit them like other text.

### Add callouts and collapsible sections

To add a callout, type `/` and choose **Callout**, or type `> [!TIP]` and press Space. Select the icon and label at the top to switch between **Note**, **Tip**, **Important**, **Warning**, and **Caution**. The body works like a quote. In Markdown a callout is a GitHub alert, `> [!NOTE]` followed by `> ` lines; GitHub and other Markdown tools render it. An HTML comment line directly above an alert is kept as written and hidden in Preview.

To add a collapsible section, type `/` and choose **Collapsible section**. Type the title, then press Enter to start the body. Select the triangle to collapse or expand it. In Markdown the section is `<details>` and `<summary>` HTML, with `open` when it is open; GitHub and other Markdown tools render it.

### Edit tables in the Rich view

To add a table, type `/` and choose **Table**, or type `|--` or a header row such as `| Day | Plan |` and press Enter. Pasting a Markdown, HTML, or tab-separated table also creates one.

- Tab moves to the next cell. In the last cell, it adds a row.
- Enter adds a line break inside a cell. In an empty last row, it leaves the table.
- A row typed as `| Mon | Bread |` into an empty row fills its cells.
- The row and column menus (the ⋮ buttons) insert, delete or move them, sort, or align a column. **Table actions** at the bottom right adds rows or columns and copies or deletes the table.
- With the keyboard, press `Alt+F10` in a cell for the table menu, and then choose **Row actions** or **Column actions**. The Right and Left arrow keys open them and go back.
- Drag a border between columns to resize them, or drag the table's right edge to narrow the last column and the whole table. Double-click a border to make the columns even again. Preview uses the same widths.
- On a phone, **Table actions** in the bottom bar adds a row below or a column to the right of the current cell, and has the row and column menus. Use the handle to the left of the table to move, duplicate or delete the table.

In Markdown, leave a blank line between a list item or quote and a table below it. Without one, the rows are text.

### Write formulas

To add a formula within text, type it between dollar signs, such as `$x^2$`. **Rich** view shows the formula, and its source while the caret is in it. To edit a formula, click it. The dollar signs must touch the formula and have no letter or digit right outside them, so prices such as $5 and $10 stay text. If the formula is not valid LaTeX, its source shows in red; point to it to see why.

To add a math block, type `/` and choose **LaTeX math block**, or type `$$` on an empty line and press Enter. Enter a formula in LaTeX; it renders above the source as you type. Another `$$` on its own line ends the block. Pasting `$$…$$`, on one line or several, creates the same block. In Markdown a math block is a ` ```math ` fence, or a formula between `$$` on lines of its own; a ` ```latex ` fence stays an ordinary code block. If the formula is not valid LaTeX, the block shows the error and keeps the source editable.

### Change how vylk looks

1. Select **Preferences**.
2. Select **Appearance** to change the theme, the accent color, the interface font, and the content width.
3. Select **Home** to choose the list layout, show titles only or hide sensitive notes.
4. Select **Editor** to change the Markdown font, the font for Rich and Preview, whether the Markdown view and Split color Markdown syntax, and how this device syncs.
5. Select **Zen mode** to change the page width, the font Rich and Preview use in Zen, and what shows above the text.

vylk saves each change at once and applies it to all your devices. The **Sync** setting applies only to the device where you change it. To undo all changes, select **Account**, select **Restore default settings**, and then select **Restore settings**. Your notes do not change.

### Sync manually on one device

Manual sync keeps your changes on this device until you sync them. The device still receives changes from your other devices.

1. Select **Preferences**, and then select **Editor**.
2. In **Sync**, select **Manual**.
3. Select **Turn off sync**. vylk asks for this confirmation once on each device.

The setting applies to every tab of this browser at once. Changes that you made before are still sent. The names of new tags in your notes wait for the sync, too. Changes that you make under **Manage tags** to colors and the tag bar sync at once.

The header shows how many notes and files have pending changes, for example **3 pending**. To see them, select that button. To sync them, select **Sync now** in **Pending changes** or press `Ctrl+S`. Files upload only after you sync, and the header then shows their progress.

To return to automatic sync, select **Automatic** in **Sync**. vylk sends the pending changes immediately.

Do not clear your browser data while changes are pending. Clearing it deletes them.

### Use keyboard shortcuts

Some shortcuts are a key combination. Others are a sequence: press the prefix `Ctrl+E`, release it, and then press one more key.

| Action                                         | Shortcut                      |
| ---------------------------------------------- | ----------------------------- |
| Sync your changes now                          | `Ctrl+S`                      |
| Bold                                           | `Ctrl+B`                      |
| Italic                                         | `Ctrl+I`                      |
| Switch the view, or turn Zen on or off         | `Ctrl+1` to `Ctrl+5`          |
| Add or edit a link                             | `Ctrl+K`                      |
| Underline in the Rich view                     | `Ctrl+U`                      |
| Inline code in the Rich view, with a selection | `Ctrl+E`                      |
| Inline code in the Rich view                   | `Ctrl+Shift+E` or ``Ctrl+` `` |
| Strikethrough in the Rich view                 | `Ctrl+Shift+X`                |
| Create a note                                  | `Ctrl+E`, then `N`            |
| Open preferences                               | `Ctrl+E`, then `P`            |
| Rename the note                                | `Ctrl+E`, then `T`            |
| Edit the tags                                  | `Ctrl+E`, then `G`            |
| Return to the editor                           | `Ctrl+E`, then `E`            |
| Switch between the editor and the preview      | `Ctrl+E`, then `4`            |
| Open AI Assist, when it is on                  | `Ctrl+E`, then `A`            |

For the shortcut of each view, see [Choose a view](#choose-a-view). On macOS, use `Command` in place of `Ctrl`.

To change a shortcut or the prefix, open **Preferences** and select **Shortcuts**.

## Files and images

You can attach files to a note. Paste or drop a file into the note, and vylk adds a link to it at the cursor. Images open in the image editor first, where you can crop them and choose their quality. Images, videos and audio show in the note. Any other file shows as a row, or as a link within text.

The file is saved on the device first and uploads in the background. If the upload stops, it continues from where it stopped. Other devices show the file once the upload finishes. A file opens only on a signed-in device. Its address, such as `/assets/ID`, does not work for anyone else. With [S3 storage](server.md#send-files-straight-to-the-bucket), a signed-in device can get a temporary address in the bucket. That address works for up to 1 hour for anyone who has it, also after you sign out. The bucket then sends an encrypted file still encrypted.

vylk keeps each file as you added it, and changes it only to encrypt it when you ask. Editing an image saves a new file. A file that no note links is unused. Unused files stay until you delete them, or until 30 days after the last note stopped using them if you choose that in **Preferences** > **Files**. With encryption on, the server cannot read which files a note links. If a note was last saved by a version that did not tell the server, vylk deletes no unused file by itself until you edit that note.

By default, the image editor compresses images to WebP, much as a messaging app does. Browsers that cannot write WebP use JPEG, or keep an image with transparency as it is. At original quality, vylk stores the file exactly as it is, with details such as the camera and location. If you crop or turn an image, vylk makes a new file from the picture, without those details.

Opening a note downloads no files. An image shows a blurred preview, or its thumbnail, until you select it. Images that you added on the open page show in full. A video or audio file loads only when you play it, in parts, so it starts before the whole file arrives. Devices keep no copies of files for offline use, except files that still wait to upload.

After you turn on encryption, devices encrypt each file, its name, and its thumbnail before they upload them. Files added earlier get encrypted names; [encrypt their content](encryption.md#encrypt-files-added-before-encryption) yourself.

## Devices

vylk calls each browser profile a device. All tabs and windows of one browser profile are one device. Two browsers on the same computer are two devices.

When you sign in, the device stays signed in for 180 days. vylk extends that period while you use the device. To see every signed-in device, open **Preferences**, and then select **Account**. You can sign out any device from that list.

Each device also keeps a copy of your notes. Signing out does not delete this copy. Anyone who uses that browser profile can read it unless you turn on encryption.

## Saving and sync

When you type, the app saves the note on your device first. It then sends the change to the vylk program, which passes it on to your other devices. The status next to the note shows where the change is:

- **Saving** means that the change is on this device and is waiting to reach the program.
- **Saved** means that the program has the change.
- **Offline** means that the device cannot reach the program. Your changes stay on this device until it reconnects. Select **Offline** to try again.
- **Pending**, with a number such as **3 pending**, means that changes to notes or files are on this device and wait for you to sync them. It appears only with manual sync.
- **Uploading**, with a percentage, means that files are on their way to the program.

Sync is automatic by default. With manual sync, a device keeps your changes until you sync them, and still receives changes from your other devices. Manual sync applies to one device. To turn it on, read [Sync manually on one device](#sync-manually-on-one-device).

Select **Pending** or **Uploading** to see the notes and files that are waiting.

Each open app keeps a connection to the program. The program sends a signal on this connection every 25 seconds. If the app receives nothing for 70 seconds, it shows that you are offline. When the connection returns, the app downloads the changes that it missed and then sends the changes that it kept.

Do not clear your browser data while changes are waiting. Clearing it deletes those changes.

## Offline use

After you sign in once, a device can open the app and edit notes without a connection to the program. The app stores itself and your notes in the browser. New notes, edits, and deletions wait on the device and sync when the device reconnects.

The browser can store the app only when you open vylk over HTTPS or on `localhost`. On a plain `http://` address of another computer, the app needs a connection to load. To set up HTTPS, read [Set up HTTPS](server.md#set-up-https).

## Conflicting edits

Two devices can change the same note before either one syncs. For example, you edit a note on your phone while it is offline and also edit it on your laptop. When the phone reconnects, vylk compares both versions with the version that they started from.

If the devices changed different lines, vylk combines the changes. It also combines a title or tag change made on only one device. If both devices changed the same part of the note, vylk shows **Resolve conflicting edits**. To find out what to do there, read [Resolve conflicting edits](#resolve-conflicting-edits). The same happens when you edit a note in two tabs of one browser. The versions are then called **This tab** and **Other tab**.

## When the database changes

Each vylk database has its own identity. Your devices remember the identity of the database that they synced with. If you start vylk with a different database at the same address, every device notices the new identity, stops syncing, and shows **Notes database changed**.

This protects the changes that are waiting on the device. vylk does not send them to the wrong database, and it does not delete them without your choice. To find out what to do, read [Respond to "Notes database changed"](#respond-to-notes-database-changed).

An older backup of the same database has the same identity. If you restore one, devices do not show this message.

## AI Assist

AI Assist sends text from a note to an AI service that you choose. The AI can answer questions and suggest changes. vylk changes the note only when you accept a suggestion. AI Assist is off until you turn it on.

### Set up AI Assist

You need an API key from an AI service. A chat subscription, such as ChatGPT Plus or Claude Pro, does not include an API key. The service bills API use separately.

1. Create an API key on the API keys page of the service. The table has a link for each service.
2. In vylk, open **Preferences**, select **AI**, and turn on **Enable AI Assist**.
3. Next to **Providers**, select **Manage**, and then select **Add provider**.
4. Enter a **Name**, the **Endpoint**, the **Model**, and the **API Key**. Use the endpoint from the table. For a model name, see the website of the service or [models.dev](https://models.dev/).
5. Select **Test**. When **OK** appears, select **Save**.

| Service    | Endpoint                       | API keys                                                         |
| ---------- | ------------------------------ | ---------------------------------------------------------------- |
| OpenRouter | `https://openrouter.ai/api/v1` | [OpenRouter API keys](https://openrouter.ai/settings/keys)       |
| OpenAI     | `https://api.openai.com/v1`    | [OpenAI API keys](https://platform.openai.com/api-keys)          |
| Anthropic  | `https://api.anthropic.com/v1` | [Claude Console keys](https://platform.claude.com/settings/keys) |

To try AI Assist at no cost, use OpenRouter with the model `openrouter/free`. Free models have usage limits.

Other services that support the OpenAI API format also work, including a model that runs on your own computer. The first provider that you save after a successful test is put in use, marked **In use**. To switch, open the **More actions** menu (⋯) next to another provider and select **Use this provider**, or choose it from the provider list in the AI panel.

### Ask the AI about a note

1. Open a note in the Rich, Markdown, or Split view, outside Zen. AI Assist is not available in Preview or Zen. In Split, the AI panel takes the place of the preview until you close it.
2. Select **Open AI**, or press `Ctrl+E`, then `A`. To ask a question or request edits to part of the note, select the text and choose **Use AI**.
3. Choose what the AI can read: **No note text**, **Selected text**, or **Entire note**. Select the quote above the message box to review the text, the info icon (**How text is shared**) to see which provider receives it through your server, or **×** to remove it.
4. The message box starts at three lines and grows as you type. Press `Ctrl+Enter` for a new line. Select the up arrow or press `Enter` to send.
5. Review each suggested change. To accept a change, select its check mark. To reject it, select its cross. To decide on every change, select **Accept all** or **Reject all**. vylk saves each accepted change to the note.
6. To revise a change instead, write its name in your next message. The name, such as `@1`, is next to the buttons of the change: `make @1 shorter`. The revised change is `@1.1`.

You can switch between Rich, Markdown, and Split while the AI panel is open. The conversation, your message, the suggested changes, and a running request stay. Preview and Zen close the panel, and vylk asks first when that would discard a conversation.

Rich shows the changes in the formatted note: removed words are red and struck through, and added words are green. A line that changed too much for that appears twice, the old one above the new one. A change that the formatted note would not show, such as the address of a link, appears as Markdown. So does a change that adds a link or an image from another site: you see its full address, and the image does not load before you accept the change. While the AI panel is open, you cannot type in the note. After you close it, `Ctrl+Z` in Rich also undoes accepted changes.

### Save a prompt as an agent

An agent is a saved prompt with a name. Use one for instructions that you would otherwise paste each time.

1. Open **Preferences**, select **AI**, and then select **Manage** next to **Agents**.
2. Select **Add agent**. Enter a **Name** and a **Prompt**. vylk turns the name into one word of lowercase letters, numbers and hyphens, so `Daily time` becomes `daily-time`.
3. To work on whole notes, turn on **Share the entire note**. The agent then shares the note when no text is shared. It never replaces text that you chose to share.
4. Select **Save**.

To use an agent, type `/` at the start of a message and choose it, or select it under **Agents** in an empty conversation. Add more instructions after the name if you need them, such as `/daily-time only for today`, and press `Enter`. The name alone is enough. vylk does not send a message that starts with the name of an agent that does not exist. The name of an agent has the accent color at the start of your message, and anywhere in an answer.

The prompt applies to that message only. Where your message and the prompt disagree, the AI is told to follow your message. A prompt has at most 16 KiB, a name at most 32 characters, and a server holds at most 64 agents. After you delete an agent, select **Undo** in the message to bring it back. Agents are the same on all your devices. When AI Assist is off, agents are hidden and kept.

The server can read agents, also when your notes are encrypted.

The AI does not see the title, the tags, or text that you did not share. vylk sends the shared text and your messages through your vylk server to the AI service. This includes encrypted notes: vylk decrypts the shared text on your device before it sends it. The server keeps API keys in its database, so keep your backups private.

## Devices and conflicts

### Install vylk as an app

You can add vylk to the home screen of a phone or to the app list of a computer. The address must use HTTPS, or `localhost` on the computer that runs vylk.

- In Chrome or Edge on a computer, select the install icon in the address bar.
- In Chrome on Android, open the menu, and then select **Add to Home screen** or **Install app**.
- In Safari on iPhone or iPad, select **Share**, and then select **Add to Home Screen**.

### Use vylk offline

The first visit downloads the app, with a progress bar under the logo. Later visits open the copy on the device.

1. Open vylk over HTTPS, or on `localhost`, on the device.
2. Sign in while the device can reach vylk.

You can now open vylk and edit notes on that device without a connection. The status shows **Offline. Retry**, even when the status display is compact or off. To try to reconnect, select it. Your changes sync when the device reconnects, and the status briefly shows **Back online**. Do not clear the browser data for vylk while the status shows **Offline** or **Saving**, or you lose those changes.

### Sign out a device

1. Open **Preferences**, and then select **Account**.
2. Find the device in **Devices**. The current device shows **This device**.
3. Select **Sign out** next to the device.
4. Select **Sign out** again to confirm.

A device that is offline signs out when it reconnects. Signing out does not delete the notes that the device already has. If you lost a device and encryption is on, also [change your password](encryption.md#change-your-password).

### Respond to "Notes database changed"

vylk shows this message when the address now serves a different database than the one that the device synced with. For an explanation, read [When the database changes](#when-the-database-changes).

- Select **Keep changes** if the device has changes that you want to keep. Then restart vylk with the earlier notes folder and database, and reload the page. The changes sync to that database.
- Select **Switch** to use the new database. This deletes the notes and the unsynced changes stored on this device. Notes stored by the program are not affected. You then sign in again.

### Resolve conflicting edits

vylk shows **Resolve conflicting edits** when two devices changed the same part of a note.

1. Compare **This device** and **Other device**.
2. Select **Use this device** or **Use other device**. You can then edit the result in **Merged note to save**. To see the text that both versions started from, select **Show the common original**.
3. Select **Save resolution**.

To keep both versions, select **Keep as copy**. To decide later, select **Resolve later**. The note keeps a conflict mark until you resolve it.
