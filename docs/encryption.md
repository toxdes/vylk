# End-to-end encryption

With encryption on, your browser encrypts notes and files before it sends or stores them. The server cannot read them. Encryption is optional and off by default.

To start, read [Turn on encryption](how-to.md#turn-on-encryption).

## What is encrypted

| Data                                   | Encrypted |
| -------------------------------------- | --------- |
| Note titles, tags, and text            | Yes       |
| Files, their names, and thumbnails     | Yes       |
| Copies of notes in your browser        | Yes       |
| Note IDs, dates, pins, and sizes       | No        |
| File sizes, and which notes use a file | No        |
| Preferences and signed-in devices      | No        |
| Addresses of web pages you preview     | No        |

The content of files added earlier stays readable until you [encrypt them](how-to.md#encrypt-files-added-before-encryption).

Text that you share with AI Assist goes to your AI service without end-to-end encryption.

## Your password and recovery key

Either one unlocks your notes. To sign in, the browser sends the server a proof of it, not the password or key itself.

If you lose both the encryption password and the recovery key, nobody can decrypt your notes.

Your encryption password starts as `VYLK_PASSWORD`, which the server knows. [Change it](how-to.md#change-your-password) after setup.

A new password does not re-encrypt your notes. A wrapper or vault key that someone copied earlier still works. A wrapper is a copy of the vault key, locked with your password or recovery key.

## HTTPS

Browsers allow encryption only over HTTPS or on `localhost`. An address such as `http://192.168.1.10:8080` is not a secure context. Read [Set up HTTPS](how-to.md#set-up-https).

## Security limits

Encryption does not protect against:

- A server that sends you a modified app, which can capture your password.
- Anyone who can use a browser profile where you are signed in.
- A server that replaces a note with an older version of the same note.
- Copies made before you turned encryption on, such as old backups.
