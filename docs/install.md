# Install Nix

The short path is in the [README](../README.md#run-it-for-real). Read
[deploy/install.sh](../deploy/install.sh) before you run it. This page is the rest of that install:
what the script does, signing in, the flags, upgrades, [Kubernetes](#kubernetes), an install
[without Docker](#without-docker), [moving off Zitadel](#moving-off-zitadel) and image tags.

## Try it on your machine

Needs Docker with the Compose plugin, `curl`, `openssl`, `jq`, and at least 1 GB of memory for
Docker. The stack runs Postgres, an object store and four Nix services: the API (Core), the web
server, one Node service for collaboration, the companion and the sites worker, and the remote MCP
server. It idles at about 300 MB and was measured at about 600 MB with one person using it. The
script stops if a tool is missing, and warns when Docker has less than about 1 GB.

Give it more as more people use it at once. These are a guide, not measurements:

| Active people | Memory for Docker |
| --- | --- |
| 1 to 5 | 1 GB |
| up to 25 | 2 GB |
| more, or large imports and exports | 4 GB |

4 GB is also recommended for heavy AI use at any size: companions that browse the web or look at
views and canvases start a headless browser, which needs several hundred MB while it works.

```sh
curl -fsSL https://raw.githubusercontent.com/sianachi/nixsites/main/deploy/install.sh | bash
```

Then open the setup link the script prints in Chrome or Firefox. Safari does not resolve `.localhost`
names: add `127.0.0.1 nix.localhost` to `/etc/hosts` first.

## Install for real

The same line with a public origin is a real install, from the CI-built multi-architecture images
at `ghcr.io/sianachi/nix`:

```sh
curl -fsSL https://raw.githubusercontent.com/sianachi/nixsites/main/deploy/install.sh | bash -s -- https://nix.example.org
```

**Before you run it:** point `nix.example.org` at the machine and leave ports 80 and 443 free. That
is the only hostname a new install needs. The tools and the Docker memory are the same as
the try-out above.

## What it does

The installer generates every secret into `~/nix/nix.env`, starts Postgres and the object
store behind Caddy, which fetches the TLS certificates itself, runs the database migrations, starts
every service and prints a setup link for the first account.

Back up `~/nix/nix.env` together with the Docker volumes (`nix-*`). The env file holds every secret
and cannot be regenerated.

Remote MCP is always on at `<origin>/mcp`. An AI client connects with a personal access token, or a
hosted connector (Claude, ChatGPT) signs in through the browser with OAuth; hosted connectors need
the public https origin, since they cannot reach a `.localhost` try-out.

## Signing in

Nix signs people in itself. Nobody can sign up on their own; accounts come from two places.

- **The first account.** Open the setup link the installer printed and enter your email, name and a
  password. The link carries the setup code (`NIX_AUTH_SETUP_CODE` in `nix.env`); the plain
  `<origin>/setup` page asks for it. That account
  is the administrator. The page closes once an account exists.
- **Adding people.** An administrator opens People in the settings, enters an email and a name and
  gets a one-time link to send them. The link is valid for one hour and works once. The person
  opens it and chooses a password or registers a passkey. Nothing is emailed: you send the link.

The email address is the sign-in name, and it is unique across the install. Passwords are at least
10 characters. A passkey is a full sign-in on its own, and a person who has one can remove their
password. An authenticator app (a six-digit code) is asked for after the password. Ten wrong
passwords in five minutes pause that account's sign-in for five minutes.

**Reset.** An administrator issues a new link from the People page, after entering their own
password; using it signs the person out everywhere. Nobody can issue a link for themselves. If the only administrator is locked out, run this on the host and send the link it
prints:

```sh
docker compose -p nix --env-file ~/nix/nix.env -f <release>/deploy/compose.prod.yml \
  -f <release>/deploy/compose.quickstart.yml run --rm --no-deps nix-migrate \
  account reset-link --email you@example.org
```

Each person manages their own passwords, passkeys and authenticator app under Settings > Security,
and can sign out of every device there. Scripts and tools use access tokens
(`account service-token --name <name>` on the host creates one without a person's account).

## Options

| Flag | Meaning |
| --- | --- |
| `--version vX.Y.Z` | Install that release instead of the latest; the same flag upgrades a running install. A full commit SHA is also accepted |
| `--dir <path>` | State directory (default `~/nix`) |
| `--kubernetes` | Install into the current `kubectl` context (namespace `nix`) instead of Docker |
| `--ingress-class <name>` | Kubernetes: IngressClass. Default is the first one on the cluster |
| `--storage-class <name>` | Kubernetes: StorageClass. Default is the cluster default |
| `--pod-cidr <cidr>` | Kubernetes: pod network. Default is the first node's pod CIDR |
| `--tls-cert` / `--tls-key <file>` | Kubernetes: a PEM pair covering `<host>` and `*.<host>` |
| `--cluster-issuer <name>` | Kubernetes: cert-manager issuer. No wildcard then, so published sites need DNS-01 |

The header of [deploy/install.sh](../deploy/install.sh) is the source for these flags, including
`--ingress-service` for a Kubernetes `.localhost` try-out.

## Upgrade

Run the same line again with `--version <newer release>`. The env file is kept, migrations run, and
services restart on the new images. Back up `~/nix/nix.env` together with the Docker volumes
(`nix-*`); the env file holds every secret and cannot be regenerated.

## Kubernetes

```sh
curl -fsSL https://raw.githubusercontent.com/sianachi/nixsites/main/deploy/install.sh | bash -s -- --kubernetes https://nix.example.org
```

A Kubernetes install signs in locally and deploys no identity provider; the setup link is printed at
the end and its code kept as `setup-code` in the `nix-auth` secret. Managed template sync there is off by
default: it needs a Core access token (`account service-token --name <name> --scopes read,write`,
run with the migrator image) stored as key `token` in a secret you name in `TEMPLATE_BOOT_TOKEN_SECRET`.
`NIX_AUTH_MODE=oidc` is for a provider you run yourself and needs both `OIDC_ISSUER` and
`OIDC_CLIENT_ID`; nothing is deployed for it. A cluster that still has the old bundled Zitadel
running is refused until you [move it](#moving-a-cluster-install-off-zitadel).

The cluster needs an ingress controller listening on the origin's port and a default StorageClass.
The installer reads the IngressClass, StorageClass and pod CIDR from the cluster (`--ingress-class`,
`--storage-class`, `--pod-cidr` override). Certificates: pass `--tls-cert`/`--tls-key` with a PEM
pair covering `<host>` and `*.<host>`, or `--cluster-issuer <name>` for cert-manager (no wildcard
then, so published sites need DNS-01), or let it make a self-signed pair for a try-out. State is
`~/nix/kubernetes.env` plus the secrets in the namespace. The manifests are in
[deploy/k8s](../deploy/k8s).

## Without Docker

For one Linux machine where Nix should run as ordinary services. Read
[deploy/bare/install.sh](../deploy/bare/install.sh) before you run it: it runs as root, installs
packages and replaces `/etc/caddy/Caddyfile` (the old one is kept beside it as
`Caddyfile.before-nix`).

**Needs:** Ubuntu 24.04 with systemd, on x86-64 or arm64, at least 1 GB of memory, and a release
that carries the plain files (`nix-core-…`, `nix-node-…`, `nix-web-…` on its GitHub release page).
Other Debian-family systems work when their Postgres has a `pgvector` package; only Ubuntu 24.04 is
tested.

```sh
curl -fsSL https://raw.githubusercontent.com/sianachi/nixsites/main/deploy/bare/install.sh \
  | sudo bash -s -- https://nix.example.org
```

Point `nix.example.org` at the machine first and leave ports 80 and 443 free: Caddy fetches the
certificate. Then open the setup link the script prints.

What ends up on the machine:

| Where | What |
| --- | --- |
| `apt` packages | `postgresql`, its `pgvector` extension, `caddy`, ICU |
| `/opt/nix` | the release, Node 22 and the object store binary |
| `/etc/nix` | settings and every generated secret |
| `/var/lib/nix` | uploaded files, sign-in keys, companion data |
| systemd | `nix-api`, `nix-node`, `nix-objects`, and the system's `caddy` and `postgresql` |

Only Caddy listens on the network. Core, the Node service, the object store and Postgres listen on
`127.0.0.1`.

- **Back up** `/etc/nix`, `/var/lib/nix` and the `nix` database (`pg_dump`) together. The secrets
  cannot be regenerated.
- **Upgrade** by running the same line with `--version <newer release>`. State is kept and the
  migrations run.
- **Logs:** `journalctl -u nix-api -u nix-node -u nix-objects -u caddy -f`.
- **Token for scripts:** run `/opt/nix/current/core/Nix.Migrator account service-token --name <name>`
  with `NIX_MIGRATOR_CONNECTION_STRING` set (the `nix_migrator` password is `pg_migrator` in
  `/etc/nix/secrets.env`).

**An origin without public DNS.** An https origin that is an IP address or a private name gets a
certificate from Caddy's own authority. The script adds that authority to the machine's trusted
roots so Core can fetch uploaded files, and prints where the root certificate is. Browsers warn
until a device trusts that root, and passkeys do not work on an IP address. With no argument the
script installs a try-out at `http://nix.localhost`, reachable from that machine only.

**Not included:** the remote MCP server and sites. Both need the Docker or Kubernetes install.

## Moving off Zitadel

Installs made before 0.8 signed people in through a Zitadel bundled with Nix. Release 0.8.1 is the last
one that can move their accounts, passwords, authenticator apps and passkeys onto Nix's own sign-in.
If yours still uses Zitadel, upgrade to 0.8.1 first, then to this version:

1. Follow "Moving off Zitadel" in the
   [0.8.1 install guide](https://github.com/sianachi/nixsites/blob/v0.8.1/docs/install.md#moving-off-zitadel).
   For the Docker install, use the installer of that release:

   ```sh
   curl -fsSL https://raw.githubusercontent.com/sianachi/nixsites/v0.8.1/deploy/install.sh \
     | bash -s -- --version v0.8.1 --migrate-local-auth --dry-run https://nix.example.org   # report only
   curl -fsSL https://raw.githubusercontent.com/sianachi/nixsites/v0.8.1/deploy/install.sh \
     | bash -s -- --version v0.8.1 --migrate-local-auth https://nix.example.org
   ```

   A cluster or `release.sh` install deploys from a checkout of the `v0.8.1` tag.
2. Check that people can sign in, then upgrade as usual.

Until then this version's installer and `deploy/k8s/deploy.sh` stop without changing anything. Installs
that have already moved need nothing. Keep the DNS record for `auth.<host>` and the
`NIX_AUTH_PASSKEY_RP_ID` setting: browsers check migrated passkeys against that name. An install that
signs in through an identity provider you run yourself is not affected.

## Images and tags

Every commit on `main` is published as `ghcr.io/sianachi/nix/<image>:<sha>`. The images are `api`,
`migrator`, `collab`, `web`, `sites` and `release-tools`. Pushing a `vX.Y.Z` tag names
that commit's images `vX.Y.Z` and `latest`, which the installer uses by default. `--version` also
accepts a full commit SHA.

Published packages are listed on the [repository packages page](https://github.com/sianachi/nixsites/packages).

