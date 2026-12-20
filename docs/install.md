# Install Nix

The short path is in the [README](../README.md#run-it-for-real). Read
[deploy/install.sh](../deploy/install.sh) before you run it. This page is the rest of that install:
what the script does, signing in, the flags, upgrades, [Kubernetes](#kubernetes), an install
[without Docker](#without-docker), [moving off Zitadel](#moving-off-zitadel) and image tags.

## Try it on your machine

Needs Docker with the Compose plugin, `curl`, `openssl`, `jq`, and at least 1 GB of memory for
Docker. The default stack has five running containers. PostgreSQL holds the database, the .NET 10
API serves the web app, and the Node host runs collaboration and Companion. Versity stores files
on this machine through its S3-compatible gateway. Traefik routes requests to the API and gateway.
Large imports, exports and simultaneous users need more memory and disk space.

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

The installer writes private settings in `~/nix`, initializes persistent storage, starts PostgreSQL,
runs schema and document migrations in order, then starts the application. Setup and migration
containers exit. The setup link creates the first administrator.

The public API listener serves the app and routes collaboration. Traefik handles HTTPS with
bundled Versity. The API handles it directly with either of the other storage options. Keep
port 80 available for certificate renewal on public DNS hosts. For a private hostname, supply
a certificate or trust the self-signed certificate under `~/nix/tls`. Keep port 8080 private.

### Choose storage on first install

- **Bundled S3** is the default. The installer creates the Versity credentials and bucket.
  It stores files in the `nix-versity-data` volume and serves signed requests on the app's
  hostname. No AWS account or additional hostname is needed.
- **External S3** uses three containers. Set `NIX_BUNDLED_VERSITY=false` and provide
  `NIX_OBJECT_STORE_ENDPOINT`, `NIX_OBJECT_STORE_PUBLIC_ORIGIN`, `NIX_OBJECT_STORE_REGION`,
  `NIX_OBJECT_STORE_BUCKET`, `NIX_OBJECT_STORE_ACCESS_KEY` and `NIX_OBJECT_STORE_SECRET_KEY`.
  Use a dedicated bucket, enable CORS for the app origin and check that browsers and workers
  can reach its public address.
- **Filesystem storage** also uses three containers. Set `NIX_STORAGE_PROVIDER=local` for
  the installer. The API streams files through signed URLs backed by private Docker volumes.
  A fresh local try-out can use the following command.

  ```sh
  curl -fsSL https://raw.githubusercontent.com/sianachi/nixsites/main/deploy/install.sh | NIX_STORAGE_PROVIDER=local bash
  ```

Local `nixctl` and stdio MCP are available immediately. Set `COMPOSE_PROFILES=mcp` in the installer
environment or in `nix.env` before rerunning the installer to serve remote MCP at `<origin>/mcp`.
Hosted connectors require a public HTTPS origin. Sites and managed tunnels are also optional.
See [deployment settings and counts](../deploy/README.md).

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
| `--tls-cert` / `--tls-key <file>` | PEM chain with the host certificate first, then the intermediates, and the matching private key. Cover every TLS hostname |
| `--cluster-issuer <name>` | Kubernetes: cert-manager issuer. No wildcard then, so published sites need DNS-01 |

The header of [deploy/install.sh](../deploy/install.sh) is the source for these flags, including
`--ingress-service` for a Kubernetes `.localhost` try-out.

## Upgrade

First create and verify a [matched backup](../deploy/backup/production.md). Keep the old manifests,
image tags and certificate state. Rerun the installer with the original origin, state directory and
`--version <newer release>`. It preserves the provider and existing optional services. A
same-origin Versity install keeps its bucket, with a separate ingress for signed requests.
For Sites, the Quickstart installer replaces the old shared Versity key with a read-only
publication account. Production Compose operators should set separate reader credentials as
described in the [deployment guide](../deploy/README.md#prerequisites-and-configuration).
If your devices trust a private Caddy CA, supply an existing certificate and key to the new
listener or trust the new private certificate on each device.
Changing providers requires the [offline migration](../deploy/README.md#moving-between-local-storage-and-s3).

The browser worker is retired. Review the reported jobs before repeating any uncertain external
action. The migration removes browser grants and sessions while retaining receipts. For Compose,
point custom ingress at `nix-legacy-ingress:8090` with bundled Versity or `nix-api:8090` otherwise.
Route published hosts to their separate server.

## Kubernetes

```sh
curl -fsSL https://raw.githubusercontent.com/sianachi/nixsites/main/deploy/install.sh | bash -s -- --kubernetes https://nix.example.org
```

A Kubernetes install signs in locally and deploys no identity provider; the setup link is printed at
the end and its code kept as `setup-code` in the `nix-auth` secret. Managed template sync there is off by
default: it needs a Core access token (`account service-token --name <name> --scopes read,write`,
run with the API image using `dotnet /app/migrator/Nix.Migrator.dll`) stored as key `token` in a secret you name in `TEMPLATE_BOOT_TOKEN_SECRET`.
`NIX_AUTH_MODE=oidc` is for a provider you run yourself and needs both `OIDC_ISSUER` and
`OIDC_CLIENT_ID`; nothing is deployed for it. A cluster that still has the old bundled Zitadel
is not checked for: [move it](#moving-off-zitadel) before you upgrade.

The cluster needs an ingress controller listening on the origin's port and a default StorageClass.
The installer reads the IngressClass, StorageClass and pod CIDR from the cluster (`--ingress-class`,
`--storage-class`, `--pod-cidr` override). Certificates: pass `--tls-cert`/`--tls-key` with a PEM
pair covering `<host>` and `*.<host>`, or `--cluster-issuer <name>` for cert-manager (no wildcard
then, so published sites need DNS-01), or let it make a self-signed pair for a try-out. State is
`~/nix/kubernetes.env` plus the secrets in the namespace. The manifests are in
[deploy/k8s](../deploy/k8s). With local storage use durable ReadWriteOnce volumes, one API writer
and compatible scheduling for the publication mount and backups. Retain `nix-storage` (ConfigMap),
the namespace Secrets and PVCs. An existing deployment requires its original `kubernetes.env`.
If the installer cannot read a Secret or claim, restore access before retrying.
New clusters use the in-cluster Versity gateway by default. The cluster ingress routes bucket
requests directly to it. To use filesystem storage, set `NIX_STORAGE_PROVIDER=local` before
creating Secrets. The release jobs run with elevated database roles only during setup.

## Without Docker

For one Linux machine where Nix should run as ordinary services. Read
[deploy/bare/install.sh](../deploy/bare/install.sh) before you run it. The script runs as root and installs system packages.

Use a Debian-family system with systemd on x86-64 or ARM64, a matching PostgreSQL `pgvector`
package and at least 1 GB of memory. Use a release with the plain files (`nix-core-…`, `nix-node-…`
and `nix-web-…` on its GitHub release page). Ubuntu 24.04 is the original target.

```sh
curl -fsSL https://raw.githubusercontent.com/sianachi/nixsites/main/deploy/bare/install.sh \
  | sudo bash -s -- https://nix.example.org
```

Point `nix.example.org` at the machine and leave ports 80 and 443 free for automatic HTTPS.
For an existing certificate, pass the complete PEM chain to `--tls-cert` and its private
key to `--tls-key`. Open the setup link printed by the installer.

| Location | Contents |
| --- | --- |
| `apt` | PostgreSQL, pgvector and ICU |
| `/opt/nix` | Release files, Node 22 and the gateway and router binaries when enabled |
| `/etc/nix` | Private settings, storage identity and signing keys |
| `/var/lib/nix` | Local files, TLS state, data protection keys and Companion data |
| systemd | `nix-api`, `nix-node`, PostgreSQL and, with bundled S3, `nix-objects` and `nix-ingress` |

The private API, Node and gateway sockets bind to loopback. The default Versity install keeps
objects under `/var/lib/nix/objects`. Set `NIX_STORAGE_PROVIDER=local` in the root installer's
environment for filesystem storage on a new host. Only the old installer-managed Caddy unit
is disabled. Preserve the old configuration and certificate directories for rollback.

- **Back up** `/etc/nix`, `/var/lib/nix` and the `nix` database (`pg_dump`) together. The secrets
  cannot be regenerated.
- **Upgrade** by running the same line with `--version <newer release>`. State is kept and the
  migrations run.
- **Logs:** `journalctl -u nix-api -u nix-node -f`.
- **Token for scripts:** run `/opt/nix/current/core/Nix.Migrator account service-token --name <name>`
  with `NIX_MIGRATOR_CONNECTION_STRING` set (the `nix_migrator` password is `pg_migrator` in
  `/etc/nix/secrets.env`).

For a private hostname without a supplied certificate, trust `/etc/nix/tls/origin.crt` on each
client. With no argument the installer binds `http://nix.localhost` to loopback.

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
`collab` and `release-tools`. Pushing a `vX.Y.Z` tag names
that commit's images `vX.Y.Z` and `latest`, which the installer uses by default. `--version` also
accepts a full commit SHA.

Published packages are listed on the [repository packages page](https://github.com/sianachi/nixsites/packages).

