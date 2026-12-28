# Nixsites

Nixsites is a self-hosted workspace for notes, tasks, calendars, and files. Edit together in real time, work with an AI companion, or publish pages as a website.

[Nixsites v1 release candidate (RC2)](https://github.com/sianachi/nixsites/releases/tag/v1.0.0-rc.2) · [Try the demo](https://nixsites.com/demo) · [Documentation](https://nix.nixsites.com/)

<a name="run-it-for-real"></a>

## Install

You need Docker with Compose, at least 1 GB of memory for Docker, and `curl`, `openssl`, and `jq`. Review the [installer](deploy/install.sh), then run:

```sh
curl -fsSL https://raw.githubusercontent.com/sianachi/nixsites/main/deploy/install.sh | bash -s -- --version v1.0.0-rc.2
```

Open the setup link printed in your terminal in Chrome or Firefox. For a public server or an existing installation, see the [domain setup](docs/install.md#install-for-real) or [upgrade guide](docs/install.md#upgrade).

## Default credentials and password changes

Fresh installs have no default username or password. Use the setup link to enter your name, email, and a password of at least 10 characters. This creates the first administrator. If you lose the link before setup, find the code under `NIX_AUTH_SETUP_CODE` in `~/nix/nix.env`.

To change your password, go to **Settings > Security > Password**, enter your current password, enter and confirm the new one, and select **Change password**. If you’re locked out, see the [reset instructions](docs/install.md#signing-in).

<a name="run-it-locally"></a>

[Local development and contributing](CONTRIBUTING.md#run-it-locally) · [AGPL-3.0](LICENSE)
