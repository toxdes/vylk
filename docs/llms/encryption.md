# End-to-end encryption

End-to-end encryption (E2EE) is optional and off by default. When it is on, the browser encrypts note titles, tags, note text, files, and pending offline edits before it sends or stores them. The vylk server stores only ciphertext and wrapped keys. It cannot read your notes or files, except in the cases that [Security limits](#security-limits) describes. If you use AI Assist, the text you share with it goes through the server to your AI provider without end-to-end encryption.

## What is encrypted

| Data                                            | Encrypted |
| ----------------------------------------------- | --------- |
| Note titles, tags and the **Sensitive** setting | Yes       |
| Note text                                       | Yes       |
| Attached files, their names, and thumbnails     | Yes*      |
| File sizes and which notes link each file       | No        |
| Notes and pending edits stored in the browser   | Yes       |
| Note IDs, revisions, and timestamps             | No        |
| Pin state                                       | No        |
| Preferences                                     | No        |
| Addresses of web pages you preview              | No        |
| Note sizes, sync timing, and traffic patterns   | No        |
| Signed-in devices and session records           | No        |

\* Files added before encryption was turned on get encrypted names, but their content stays readable by the server until you [encrypt them](#encrypt-files-added-before-encryption). vylk marks each of these files.

The server cannot search encrypted notes or filter them by tag. Unlocked devices decrypt notes and do this work locally. They also resolve conflicting edits locally.

## Keys and credentials

The vault key is a random 256-bit key that the browser generates during setup. It encrypts every note and file with AES-256-GCM. The server stores two encrypted copies of the vault key, each called a wrapper:

- The password wrapper is encrypted with a key that the browser derives from your password with Argon2id.
- The recovery wrapper is encrypted with a key that the browser derives from your recovery key.

The recovery key is 24 words generated from 32 random bytes. Either credential unlocks the vault. To sign in, the browser derives a proof from the credential and sends the proof, not the credential. The server stores a hash of each proof.

The password that signs you in also unlocks your notes. There is no separate password for encryption. The browser turns a password that you choose in vylk into a proof, so the server never sees it, with or without encryption. Two passwords are different, because the server process handles them:

- `VYLK_PASSWORD`. Setup starts only after you choose another password, and vylk refuses the value that `VYLK_PASSWORD` has at that time. It cannot recognize an earlier value.
- A password set with `vylk reset-password`. vylk advises you to change it in the app before setup, but does not check that you did. If you encrypt your notes with it, whoever controlled the server when you set it can derive the vault key.

Passwords use Argon2id with 64 MiB of memory and 3 passes. Earlier versions used 19 MiB and 2 passes. When you sign in with such a password, the browser makes a new password wrapper at today's cost. You stay signed in on every device, and copies of the older wrapper stay easier to guess against.

The server limits wrong passwords for sign-in, password changes, and access to the wrapped keys together. A signed-in session gets the wrapped keys only with a correct proof.

Changing the password or the recovery key replaces the matching wrapper. The vault key stays the same, so nothing is encrypted again. A wrapper or vault key that someone copied earlier still works after the change. For example, someone who knows your old password and has a copy of the database from before the change can still derive the vault key from that copy.

The [client protocol](../api/client-protocol.md#encryption-wire-format) specifies the key derivation parameters, HKDF labels, envelope format, and authenticated data.

## Secure context requirement

Browsers expose the Web Crypto API only in a secure context. vylk can set up, unlock, or use an encrypted vault only on these addresses:

- An `https://` address with a certificate that the device trusts.
- `http://localhost` or another loopback address, on the computer that runs vylk.

A plain `http://` address on a local network, such as `http://192.168.1.10:8080`, is not a secure context. On such an address, the sign-in page of an encrypted instance shows that encryption requires HTTPS, and signed-in pages return to sign-in. A trusted network does not change this rule. vylk does not serve HTTPS itself. Use a reverse proxy, as described in [Set up HTTPS](server.md#set-up-https).

## Converting existing notes

Setup converts your existing notes in place. The browser that runs setup does this work:

1. You choose your own password, if you still use `VYLK_PASSWORD`. Otherwise, the server verifies your password.
2. The browser generates the vault key and the recovery key. You confirm all 24 recovery words.
3. The browser encrypts each note, uploads it, downloads the result, and verifies it against the original.
4. The browser encrypts the name and other details of each file. It does not download or change the files themselves.
5. After every note is verified, the server switches to encrypted storage. It deletes the plaintext note files, the thumbnails, the plaintext indexes, and the stored sync operations, which contain note text. It also signs out every device.

During conversion, the server rejects note changes. If setup stops, open **Preferences**, select **Encryption**, and resume it with the same password and recovery key. There is no way to cancel a conversion that has started.

Other devices keep plaintext copies of notes in browser storage until you unlock vylk on them. Each device converts its own copy, and any files it has not uploaded yet, when you unlock it.

## Encrypting existing files

You choose when to encrypt the files that were on the server before setup. For each file, the browser does this work:

1. It downloads the file in parts of about 16 MiB, encrypts each part, and uploads it to a separate encrypted copy.
2. It sends the SHA-256 checksum of each encrypted part. The server, or the S3 bucket, refuses a part that does not match, and the browser sends that part again.
3. When every part is stored, the server puts the encrypted copy in the place of the original, and deletes the original. If the original cannot be deleted then, vylk tells you, and the server tries again every hour.

The original stays until the last step, so the server needs room for both.

If files are in an S3 bucket with versioning, or in a backup, older versions of a file stay readable there.

## Devices and remembered keys

After you sign in on a device, the browser keeps the vault key so that tabs, refreshes, and later visits do not ask for your password. The key is encrypted in an entry of the browser's cache storage, and the non-extractable key that opens it is in the browser's database. Anyone who uses that browser profile can read the notes cached on it.

When you open vylk, it shows the notes on the device at once and checks the session with the server afterwards. If the session was revoked, vylk locks the notes and deletes the key.

Signing out of a device deletes both the key and its cache entry. A browser can leave what a database held on the disk after deleting it, but that part does not open the vault without the deleted cache entry. The device also keeps the salt and the wrappers, with which someone who has the device can try to guess the password. Encrypted pending edits stay on the device, and they sync after the next unlock.

A device that kept notes before encryption, or a key that an older version stored, can still have them on its disk. vylk therefore clears all that the browser stores for it, once, and downloads the notes again. This happens when you open vylk with encryption on and all of these are true:

- The server answers.
- No change, file, or conflict waits on the device.
- No other vylk tab is open.

Settings of the device stay. If the key came from an older version, the device asks for your password once. The clearing uses `Clear-Site-Data`, which browsers follow as well as they can. If the browser reports that it kept a database, vylk tries again a day later. So still encrypt the disk of a device that others can take.

Signing out another device revokes its sessions on the server. An offline device learns this when it reconnects. Revocation cannot delete the notes or keys that the device already holds.

## Losing access

If you lose both your password and the recovery key, nobody can decrypt your notes from the server or its backups, including the server operator. A device that is still signed in can open them, and so can anyone who has a copy of either credential. Backups from before setup are plaintext.

vylk cannot reset an encrypted vault. [Start again with an empty notes list](#if-you-lose-your-password-and-recovery-key) on the server.

## Security limits

Encryption protects your notes from a server that stores them but does not change the app. It does not protect against these threats:

- A server that runs modified code can send the browser a modified app. That app can capture your password or recovery key when you unlock, or use a remembered key on your next visit.
- If you turned encryption on in an earlier version and never changed your password, an operator who knows `VYLK_PASSWORD` can derive the vault key. vylk then shows **Choose your own password** above your notes. The same is true for a password set with `vylk reset-password` that you kept when you turned encryption on; vylk shows no notice for it.
- `VYLK_AI_DEBUG=1` writes the text you share with AI Assist to the server log.
- The server can replace a note with an older valid ciphertext of the same note. vylk does not detect this rollback. It does refuse the title and tags of one version with the text of another, except for notes last saved by an earlier vylk, which kept no checksum of the text.
- The server can present a file that was added before encryption as still not encrypted, even after you encrypted it. vylk then marks the file as not encrypted.
- The server can read the names and prompts of your AI agents.
- The server sees when you use AI Assist, for which note, and which device uploads each file. It also sees how many tags have settings, and when they change.
- When you open a PDF or another file in a new tab, the browser can keep its name in the browsing history.

Copies made before setup stay plaintext. These copies include:

- Old backups and filesystem snapshots.
- The pre-migration database copies that vylk keeps next to the database.
- Browser data on devices where vylk has not cleared it since setup. See [Devices and remembered keys](#devices-and-remembered-keys).
- Disk blocks that the operating system has freed.

After setup, restart vylk. A restart clears plaintext note content that the old server process still holds in memory. Then review where your old backups are stored.

## Server-side encryption from earlier versions

Earlier versions of vylk could encrypt note files on the server. That feature has been removed. If any of the settings `VYLK_ENCRYPTION_PASSWORD`, `VYLK_ENCRYPTION_KEY`, `VYLK_ENCRYPTION_PASSWORD_FILE`, `VYLK_ENCRYPTION_KEY_FILE`, or `VYLK_MIGRATE_ENCRYPTION` is set, vylk refuses to start. It also refuses to start if it recognizes files in the notes folder that this feature encrypted. Removing the settings does not decrypt those files. Before you upgrade, export those notes as plaintext with the earlier version. Then you can turn on end-to-end encryption in the new version.

## Encryption

### Turn on encryption

Before you start:

- [Back up your notes](server.md#back-up-your-notes).
- Open vylk over HTTPS, or on `localhost` on the computer that runs vylk.
- Keep the setup window open until it finishes. It can take several minutes for many notes.

To turn on encryption:

1. Open **Preferences**, and then select **Encryption**.
2. Select **Set up encryption**.
3. If you still use `VYLK_PASSWORD`, choose your own password, and then select **Save and continue**. Otherwise, enter your password in **Current password**, and then select **Continue**.
4. Write down the 24 words of your recovery key, or select **Download recovery key**. Keep the recovery key away from the computer that runs vylk.
5. Select **I saved my key**.
6. Enter the 24 words in order, one at a time.
7. Select **Encrypt notes**.

When setup finishes, every device is signed out. Sign in again with the same password. Then:

1. Restart vylk.
2. Open vylk on each of your other devices and sign in. Each device encrypts its stored notes when you sign in.
3. If the notes have files, [encrypt them too](#encrypt-files-added-before-encryption).

For an explanation of what encryption protects, read [End-to-end encryption](#what-is-encrypted).

### Encrypt files added before encryption

Turning on encryption encrypts the names of the files that are already on the server, but not their content. To encrypt the content:

1. Open **Preferences**, and then select **Files**.
2. Select **Show files**. This button is there only while some files are not encrypted.
3. Select one or more files, and then select **Encrypt**.
4. Select **Encrypt** again to confirm.

You can also select **Encrypt** in the details of a file.

vylk downloads each file, encrypts it in your browser, and uploads it again. Every part is checked with a checksum when it is stored. The original is deleted only when the whole encrypted copy is stored, so the server needs room for both.

To see how far it is, or to pause or cancel it, select the upload status. If you cancel, the file stays as it was. If you reload or close vylk, it continues when you open vylk again in the same browser. On another device, select **Encrypt** there to continue. If nothing happens for 7 days, the unfinished copy is deleted, and encrypting starts over.

Turning on encryption deletes thumbnails. With **Thumbnails** on, vylk makes a new, encrypted one when you open the image or play the video in a note.

### Resume encryption setup

If setup stopped before it finished, vylk keeps your notes readable but does not save changes to them.

1. Open **Preferences**, and then select **Encryption**.
2. Select **Resume encryption**.
3. Enter your password and the recovery key from that setup. If an earlier version started the setup, **Password used when setup started** asks for the password from then.

### Sign in with your recovery key

1. On the sign-in page, select **Forgot password?**.
2. Select **Use recovery key**.
3. Enter the 24 words in order, or paste the whole key.
4. Select **Sign in**.

vylk asks you to change your password. Select **Change password** and choose a new one.

### Change your password

While encryption is off, open **Preferences** > **Account**, and select **Change password**. If you forgot the password, [reset it on the server](server.md#reset-a-forgotten-password).

With encryption on:

1. Open **Preferences**, and then select **Encryption**.
2. Select **Change password**.
3. Select **Use password** or **Use recovery key**, and enter it.
4. Enter the new password in **New password** and **Repeat new password**.
5. To keep other devices signed in, clear **Sign out other devices**.
6. Select **Save password**.

Use the new password to sign in on every device. Your recovery key does not change. A new password must follow the [password rule](server.md#password-rule).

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
2. Move the notes folder and every file whose name starts with `vylk.db` to another folder. Do not delete them if you might find your password or recovery key later.
3. Set `VYLK_PASSWORD`, or the file that `VYLK_PASSWORD_FILE` names, to a new starting password. A database without a chosen password does not start without one.
4. Start vylk, and choose your own password.

vylk starts with no notes and no encryption. Each device shows **Notes database changed**. Select **Switch** on each device.
