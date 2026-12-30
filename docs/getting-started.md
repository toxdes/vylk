# Getting started

Install vylk on your computer and write your first note. The vylk program stores your notes, and your browser shows the app.

## Install vylk

Follow the section for your computer. In the start command, replace `replace-with-your-password` with a starting password. Keep the quotes.

### Ubuntu or Debian

1. Add the toxdes package repository.

```sh
sudo apt update && sudo apt install -y ca-certificates curl gnupg && curl -fsSL https://packages.toxdes.com/apt/pubkey.gpg | sudo gpg --dearmor --yes -o /usr/share/keyrings/toxdes-archive-keyring.gpg && echo "deb [signed-by=/usr/share/keyrings/toxdes-archive-keyring.gpg] https://packages.toxdes.com/apt stable main" | sudo tee /etc/apt/sources.list.d/toxdes.list && sudo apt update
```

2. Install vylk.

```sh
sudo apt install vylk
```

3. Start vylk.

```sh
VYLK_PASSWORD='replace-with-your-password' vylk
```

### Fedora

1. Add the toxdes package repository.

```sh
printf '%s\n' '[toxdes]' 'name=Toxdes' 'baseurl=https://packages.toxdes.com/rpm' 'enabled=1' 'gpgcheck=1' 'repo_gpgcheck=1' 'gpgkey=https://packages.toxdes.com/rpm/pubkey.gpg' | sudo tee /etc/yum.repos.d/toxdes.repo
```

2. Install vylk.

```sh
sudo dnf install vylk
```

3. Start vylk.

```sh
VYLK_PASSWORD='replace-with-your-password' vylk
```

### Arch Linux

1. Install vylk from the AUR.

```sh
yay -S vylk-bin
```

2. Start vylk.

```sh
VYLK_PASSWORD='replace-with-your-password' vylk
```

### Other Linux systems

1. Install vylk. For an ARM processor, replace `amd64` with `arm64`.

```sh
curl -fsSL https://packages.toxdes.com/releases/vylk___VYLK_VERSION___linux_amd64.tar.gz | sudo tar xzC /
```

2. Start vylk.

```sh
VYLK_PASSWORD='replace-with-your-password' vylk
```

### macOS

1. Install vylk with [Homebrew](https://brew.sh).

```sh
brew install toxdes/tap/vylk
```

2. Start vylk.

```sh
VYLK_PASSWORD='replace-with-your-password' vylk
```

Without Homebrew, download the ZIP file for [Apple silicon](https://packages.toxdes.com/releases/vylk-__VYLK_VERSION__-macos-arm64.zip) or [Intel](https://packages.toxdes.com/releases/vylk-__VYLK_VERSION__-macos-amd64.zip). Extract it, and start vylk with `./vylk`.

### Windows

1. Download [vylk for Windows](https://packages.toxdes.com/releases/vylk_windows_amd64___VYLK_VERSION__.exe).
2. Right-click an empty area of the download folder, and select **Open in Terminal**.
3. Set your password.

```powershell
$env:VYLK_PASSWORD="replace-with-your-password"
```

4. Start vylk.

```powershell
.\vylk_windows_amd64___VYLK_VERSION__.exe
```

### Docker

```sh
docker run -d --name vylk -p 127.0.0.1:8080:8080 -e VYLK_PASSWORD='replace-with-your-password' -v vylk-data:/data toxdes/vylk:__VYLK_VERSION__
```

## Open vylk

1. Open [http://localhost:8080](http://localhost:8080). vylk opens it for you, except in Docker.
2. Enter the starting password and select **Sign in**.
3. Select **Change password**, and choose a password that only you know. The starting password stops working.

If the terminal shows `address already in use`, put `PORT=8081` before the start command, and open `http://localhost:8081`.

## Write your first note

1. Select **New note**.
2. Type `[] Bread` and press Enter. The line becomes a checklist item.
3. Type `Milk`.
4. Select **Edit note** (the pencil). Enter a title and a tag, and then select **Save**.
5. Select the **Back to notes** arrow. Your note is in the list.

vylk saves as you type.

## Stop and restart vylk

Press `Ctrl+C` in the terminal to stop vylk. For Docker, use `docker stop vylk` and `docker start vylk`.

Start vylk from the same folder every time. It keeps your notes there, in the `notes` folder and `vylk.db`.

## Next steps

- [Use vylk on your other devices](how-to.md#open-vylk-on-another-device).
- [Back up your notes](how-to.md#back-up-your-notes).
- [Turn on encryption](how-to.md#turn-on-encryption).
