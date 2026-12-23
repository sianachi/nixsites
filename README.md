# Nix

Nix is a self-hosted workspace for notes, tasks, calendars, and files. Edit together in real time,
connect an AI companion, or publish your pages as a website.

**[Try the demo](https://nixsites.com/demo)** · [Documentation](https://nix.nixsites.com/) · [Features](docs/features.md)

The demo needs no account. Edits stay in your tab and AI replies are scripted.

## Install

You need Docker with Compose and at least 1 GB of memory, plus `curl`, `openssl`, and `jq`.

1. Review the [installer](deploy/install.sh) and run this command.

   ```sh
   curl -fsSL https://raw.githubusercontent.com/sianachi/nixsites/main/deploy/install.sh | bash
   ```

2. Open the setup link from your terminal in Chrome or Firefox.
3. Create your first administrator account.

<a name="run-it-for-real"></a>

For a public server, follow the [domain setup guide](docs/install.md#install-for-real).
See also [Kubernetes](docs/install.md#kubernetes) and [Ubuntu without Docker](docs/install.md#without-docker).

**Upgrading?** [Back up your data](deploy/backup/production.md) and read the [upgrade guide](docs/install.md#upgrade).
If you use bundled Zitadel, [migrate through 0.8.1 first](docs/install.md#moving-off-zitadel).

<a name="run-it-locally"></a>

[Local development](CONTRIBUTING.md#run-it-locally) · [API](docs/site/nix-docs/markdown/api/index.md) · [Contributing](CONTRIBUTING.md) · [AGPL-3.0](LICENSE)
