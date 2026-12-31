# How vylk works

vylk is a notes app for one person. The vylk program runs on your computer or server and stores your notes. Your browser shows the app.

One password protects everything. There are no user accounts.

## Where your notes are stored

- The notes folder holds one Markdown file for each note, and your attached files.
- `vylk.db` holds titles, tags, preferences, devices, and sync history.

You need both to [restore a backup](how-to.md#back-up-your-notes).

Each browser that you sign in on also keeps a copy of your notes. Signing out does not delete that copy. [Encryption](encryption.md) protects it.

## Saving and sync

The app saves your changes on the device first, and then sends them to the program. The status shows where they are:

| Status        | Your changes are                                 |
| ------------- | ------------------------------------------------ |
| **Saving**    | On this device, on their way to the program      |
| **Saved**     | Stored by the program                            |
| **Offline**   | On this device until it reconnects               |
| **Pending**   | On this device until you sync (manual sync only) |
| **Uploading** | Files on their way to the program                |

Do not clear your browser data before changes are saved. Clearing it deletes them.

## Offline use

Over HTTPS or on `localhost`, you can open the app and edit notes without a connection. Attached files need a connection.

## Conflicting edits

If two devices change different lines of a note, vylk combines the changes. If they change the same part, vylk [asks you](how-to.md#resolve-conflicting-edits).

## Files

vylk does not download the files in a note until you select or play them. Unused files stay until you delete them, unless you choose otherwise in **Preferences** > **Files**.
