# Docker Compose

# Docker Compose

The production manifest is `deploy/compose.prod.yml` in the repository. Images come from `ghcr.io/sianachi/nix/<image>:<full commit SHA>`. The packages are public, so the host needs no registry login.

`deploy/install.sh` runs this manifest for you, layered with `deploy/compose.quickstart.yml`, which puts Core's public listener on ports 80 and 443 with automatic HTTPS: see [Install in one line](nix://item/01a16030-a2fa-76fd-bef3-cb99a1a146d0). This page describes the manifest itself and running it by hand. A default install runs four containers: `postgres`, `nix-api`, `nix-node` and `nix-versitygw`.

## Services

| Service | Role |
| --- | --- |
| postgres | PostgreSQL 16 with pgvector: all durable state and search |
| nix-versitygw | S3-compatible storage for file bytes (versity profile; not needed with external S3 or filesystem storage) |
| nix-api | Core: the web app, API, permissions, sign-in and search. It is the public entry point on port 8090 and forwards collaboration, MCP and signed file requests. Background jobs (import, export, calendar sync, Web Push delivery, indexing) run inside it |
| nix-node | One Node process for collaboration (port 8100), the companion runtime (8302) and, when NIX\_SITES\_DOMAIN is set, the Sites build worker (8301) |
| nix-sites-serve | Serves published websites to anonymous readers (sites profile) |
| nix-mcp | The remote MCP service at /mcp (mcp profile) |
| cloudflared | An optional tunnel connector for public ingress (cloudflare profile) |

One-shot jobs prepare each release:

| Job | Purpose |
| --- | --- |
| nix-migrate | Core database migrations, from the api image (maintenance profile) |
| nix-template-presets | Seeds the managed templates (maintenance profile) |
| nix-api-init | Sets ownership on the key, certificate and file volumes, and marks new filesystem volumes (maintenance profile) |
| nix-storage-init | Creates the storage bucket, and the sites bucket and its read-only policy when sites are enabled (bucket-setup profile) |
| nix-collab-migrate | Document schema migrations (maintenance profile) |
| nix-identity-bootstrap | Creates the tenant and identity provider rows for a fresh install that signs in through an outside provider (bootstrap profile, opt-in) |

Every service drops all Linux capabilities, cannot gain new privileges and, where it can, runs with a read-only filesystem.

## Profiles

Compose profiles keep optional services out of a normal `up`:

| Profile | Services | How it is used |
| --- | --- | --- |
| versity | nix-versitygw | On for the default bundled file store. Leave it out for external S3 or filesystem storage |
| maintenance | nix-api-init, nix-migrate, nix-template-presets, nix-collab-migrate | Run as one-shot jobs during a release |
| bucket-setup | nix-storage-init | Run once to create the buckets |
| sites | nix-sites-serve | Add sites to COMPOSE\_PROFILES and set NIX\_SITES\_ENABLED=true and NIX\_SITES\_DOMAIN to publish websites |
| mcp | nix-mcp | Add mcp to COMPOSE\_PROFILES to serve remote MCP |
| cloudflare | cloudflared | Add cloudflare to COMPOSE\_PROFILES and set CLOUDFLARE\_TUNNEL\_TOKEN |
| bootstrap | nix-identity-bootstrap | Run by deploy/compose/deploy.sh when NIX\_BOOTSTRAP\_IDENTITY=true |

To enable Sites, set the variables above and a separate read-only storage key (`NIX_SITES_READ_ACCESS_KEY` and `NIX_SITES_READ_SECRET_KEY`), then point a wildcard hostname for `*.<sites-domain>` at `http://nix-sites-serve:8400` with the `Host` header left as sent. Do not send site hostnames to the app. `nix-node` starts its sites worker role when the domain is set. See [Sites](nix://item/01a130b0-106e-79a7-868c-435fae417b52) and [Configuration](nix://item/01a130b0-14df-721e-b23c-3f24282e0eae).

To serve remote MCP by hand, add `mcp` to `COMPOSE_PROFILES` and set `NIX_MCP_PUBLIC_URL` to `https://<your-domain>/mcp`. Core serves its OAuth routes only when both that URL and the public origin are set.

## The release scripts

`deploy/compose/` holds the scripts that operate a Compose deployment. Each has a test that runs it against a stubbed Docker.

| Script | Purpose |
| --- | --- |
| release.sh | The one-command release: checks, backup, off-site push, deploy, smoke test and a ledger entry. See Upgrades |
| deploy.sh | The deploy step on its own: validate, pull, stop writers, migrate, start in order, smoke test. It also stops the web server, browser worker and router containers of 0.8 and earlier, and keeps their volumes |
| backup.sh | A verified local backup, restored into an isolated database to prove it. See Backups |
| offsite.sh | Pushes verified backups to an encrypted restic repository on S3-compatible storage |
| nightly.sh | A nightly backup, push and retention run, with a systemd timer in deploy/compose/systemd/ |
| drift.sh | Previews which containers Compose will recreate, and stops if that includes PostgreSQL or the object store |
| prune.sh | Lists old release checkouts and backups, and deletes them only with --apply |
| build.sh | Builds local images from a commit, for the rare case you cannot use the published ones |
| restore-local.sh | Restores a verified backup of a filesystem-storage install into a new, empty project |
| certificate.sh | Prepares a private or supplied certificate for the public listener |
| smoke.mjs | The end-to-end smoke test, run through nixctl |

## Ingress

`nix-api` listens on port 8090 on the private network and answers for one public origin:

- `/api/v1/*`, `/auth/*`, the public token exchange, form, link and calendar-feed routes under `/public/v1/`, `/.well-known/webauthn` and the OAuth discovery documents itself;
- `/collab/*` by forwarding to `nix-node`;
- `/mcp` and `/mcp/pets/*` by forwarding to the MCP service, when it is on;
- `/<bucket>/*` by forwarding signed requests to the bundled object store;
- everything else with the web app.

Port 8080 is the private listener for the other services. Never publish it.

Terminate TLS in front of port 8090. To use the bundled Cloudflare Tunnel connector, which needs no open inbound port, add `cloudflare` to `COMPOSE_PROFILES`, set `NIX_CLOUDFLARE=true` and `CLOUDFLARE_TUNNEL_TOKEN`, and route the app's hostname to `http://nix-api:8090`. To use your own reverse proxy instead, add a Compose override that publishes the port on the host's loopback interface:

```yaml
# /srv/nix/compose.override.yml
services:
  nix-api:
    ports:
      - "127.0.0.1:8090:8090"
```

Pass it with a second `-f` after the main manifest. Set `NIX_TRUSTED_INGRESS` to the network your proxy connects from when that is not the Compose network, so Nix trusts the client address it forwards.

Then proxy `https://<your-domain>` to `http://127.0.0.1:8090`, passing the original `Host` header and query string and streaming request bodies. WebSocket upgrades must be allowed for `/collab/*`.

Anything that checks browsers in front of Nix, such as a bot or browser-integrity check, must let `/mcp`, `/api/v1/oauth/*` and `/.well-known/oauth-*` through. Hosted MCP clients are not browsers and would be refused.

## First start

1. **Check out the release.** Clone the repository and check out the full commit SHA you intend to run. The manifest and seed files must match the images. Wait until CI has published images for that commit.
2. **Write the environment file.** Copy `deploy/compose.prod.env.example` to a private path outside the checkout, set its mode to `0600` and replace every placeholder. See [Configuration](nix://item/01a130b0-14df-721e-b23c-3f24282e0eae).

   ```sh
   install -m 600 deploy/compose.prod.env.example /srv/nix/production.env
   openssl ecparam -name prime256v1 -genkey -noout -out /srv/nix/core-access-token.pem
   ```

   Choose how people sign in. By default Core signs them in itself: set `NIX_AUTH_SETUP_CODE` to a random value, leave `NIX_OIDC_ISSUER` and `NIX_OIDC_CLIENT_ID` empty and set `NIX_AUTH_MODE=local` and the two collaboration settings described in [Configuration](nix://item/01a130b0-14df-721e-b23c-3f24282e0eae). To use an outside OpenID Connect provider, set the issuer and client ID instead.
3. **Set up a shorthand** for the Compose command:

   ```sh
   export NIX_IMAGE_TAG=<full-commit-sha>
   dc() { docker compose -p nix --env-file /srv/nix/production.env \
     -f deploy/compose.prod.yml -f /srv/nix/compose.override.yml "$@"; }
   ```

   Leave out the override file if you use the tunnel.
4. **Start the infrastructure.**

   ```sh
   dc up -d --wait postgres nix-versitygw
   ```
5. **Create the database and roles.** Nix uses three database roles: `nix_migrator` owns the schema and runs migrations, `nix_app` is Core's runtime role, and `nix_collab` is the collaboration service's role. Neither runtime role may bypass row-level security. The repository's seed files create them with your passwords:

   ```sh
   dc exec -T postgres psql -v ON_ERROR_STOP=1 -U postgres -d postgres \
     -v migrator_password='<migrator-password>' \
     -v app_password='<app-password>' \
     -v collab_password='<collab-password>' \
     -v db_name=nix -f - < deploy/seed/seed.sql
   dc exec -T postgres psql -U postgres -d postgres -c 'CREATE DATABASE nix OWNER nix_migrator'
   dc exec -T postgres psql -v ON_ERROR_STOP=1 -U postgres -d nix \
     -v db_name=nix -f - < deploy/seed/seed_database.sql
   ```

   Use the same passwords in the connection strings in your environment file. Do not run the development or demo data seeds against a real deployment.
6. **Prepare storage and run migrations.**

   ```sh
   dc run --rm --no-deps nix-api-init
   dc run --rm --no-deps -e NIX_INITIALIZE_STORAGE=true nix-storage-init
   dc run --rm --no-deps nix-migrate
   dc run --rm --no-deps nix-template-presets
   dc run --rm --no-deps nix-collab-migrate
   ```
7. **Start everything.**

   ```sh
   dc up -d --wait
   ```
8. **Sign in.** With Nix's own sign-in, open `https://<your-domain>/setup`, enter the setup code and create the first account, which becomes the administrator. An administrator adds everyone else from the People page. With an outside provider, sign in at `https://<your-domain>`. Your first sign-in creates your personal workspace.

## Checking it works

A green health check only proves a process started. After a first start or an upgrade, check by hand:

- sign in, reload a deep link and sign out;
- edit the same note in two browsers and reload;
- upload, open and download a file;
- import a document and export a subtree as `.nix`, PDF and Word.

`nix-api` has no Compose health check, because its image contains no shell. Its liveness route is `/healthz` on port 8080 on the private network. `nix-node` checks `/healthz` on ports 8100 and 8302, and `/readyz` on 8301 when sites are on. `nixctl health --api-url https://<your-domain> --check-web --check-session` checks the app, the API and sign-in from outside.

## Things never to do

- Never run `docker compose down -v`, `docker volume prune` or `--remove-orphans` against the Nix project. The named volumes hold your data and keys.
- Never print `docker compose config` with resolved secrets. Use `docker compose config --quiet` to validate.
- Never restore an old copy of a document's body in place under its existing ID. Open browsers hold copies and would merge the removed content back. Use version history instead.

