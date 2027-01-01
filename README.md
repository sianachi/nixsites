# Nixsites

Nixsites is a self-hosted workspace for notes, tasks, calendars, and files. Edit together in real time, work with an AI companion, or publish pages as a website.

[Nixsites v1.0.0 RC3](https://github.com/sianachi/nixsites/releases/tag/v1.0.0-rc.3) · [Try the demo](https://nixsites.com/demo) · [Documentation](https://nix.nixsites.com/)

<a name="run-it-for-real"></a>

## Install

Install **Nixsites 1.0.0 RC3** with Docker Compose on [Linux or macOS](#linux-and-macos) or [Windows](#windows). Give Docker at least 1 GB of memory. If you already have Docker Compose, Bash, `curl`, `openssl` and `jq`, [skip to the installer](#run-the-rc3-installer).

**Already running Nixsites?** Back up your data and follow the [upgrade guide](docs/install.md#upgrade) with your original address and state directory.

### Linux and macOS

- **Linux** — Install [Docker Engine](https://docs.docker.com/engine/install/) with the [Compose plugin](https://docs.docker.com/compose/install/linux/). Install `curl`, `openssl` and `jq` with your package manager. On Ubuntu or Debian, run `sudo apt update && sudo apt install -y curl openssl jq`.
- **macOS** — Install and start [Docker Desktop](https://docs.docker.com/desktop/setup/install/mac-install/). If you use Homebrew, run `brew install jq` to add `jq`.

Then [run the RC3 installer](#run-the-rc3-installer) in your terminal.

### Windows

Use [Ubuntu on WSL 2](https://learn.microsoft.com/en-us/windows/wsl/install) with Docker Desktop. The installer downloads all the services you need, so you can skip the individual release files.

1. If you don’t have Ubuntu yet, open **PowerShell as Administrator** and install it.

   ```powershell
   wsl --install -d Ubuntu
   ```

   Restart Windows if prompted. Open **Ubuntu** from the Start menu and create your Linux username and password.

2. In **PowerShell**, update WSL and check that Ubuntu shows `2` in the **VERSION** column.

   ```powershell
   wsl --update
   wsl --list --verbose
   ```

   If Ubuntu shows `1`, run `wsl --set-version Ubuntu 2`.

3. Install and start [Docker Desktop for Windows](https://docs.docker.com/desktop/setup/install/windows-install/) with the **WSL 2** engine. In **Settings > Resources > WSL Integration**, enable **Ubuntu** and apply the changes. If the [integration settings](https://docs.docker.com/desktop/features/wsl/) are missing, switch Docker Desktop to Linux containers.

4. Open **Ubuntu** and install the required tools. Keep using this Ubuntu terminal for the rest of the installation.

   ```bash
   cd ~
   sudo apt update
   sudo apt install -y curl openssl jq
   ```

### Run the RC3 installer

Check that Docker is running and Compose is available. Both commands should succeed before you continue.

```bash
docker info
docker compose version
```

Download the [RC3 installer](https://github.com/sianachi/nixsites/blob/v1.0.0-rc.3/deploy/install.sh) and review it before running it.

```bash
curl -fsSL https://raw.githubusercontent.com/sianachi/nixsites/v1.0.0-rc.3/deploy/install.sh -o nixsites-rc3.sh
```

Choose **one** installation method.

**Local install** — Run this on your computer to use [http://nix.localhost](http://nix.localhost).

```bash
bash nixsites-rc3.sh --version v1.0.0-rc.3
```

If port 80 is already in use, add `http://nix.localhost:8888` to the end of the command on the first run.

**Public server** — [Point your domain at the server](docs/install.md#install-for-real) and make ports 80 and 443 available. Replace `https://nix.example.org` with your HTTPS address.

```bash
bash nixsites-rc3.sh --version v1.0.0-rc.3 https://nix.example.org
```

## Default credentials and password changes

Open the **setup link** printed by the installer in Chrome or Firefox. On Windows, open it in your Windows browser. Keep the link private. It lets you create the first administrator account with your name, email and a password of at least 10 characters. There is no default username or password.

If you lose the link before setup, open `/setup` at your Nixsites address and enter the `NIX_AUTH_SETUP_CODE` from `~/nix/nix.env`. On Windows, this file is in your Ubuntu home directory.

To change your password, go to **Settings > Security > Password**, enter your current password, enter and confirm the new one, and select **Change password**. If you’re locked out, see the [reset instructions](docs/install.md#signing-in).

<a name="run-it-locally"></a>

[Local development and contributing](CONTRIBUTING.md#run-it-locally) · [AGPL-3.0](LICENSE)
