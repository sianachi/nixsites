# Deploying Nix with Docker Compose

Docker Compose is the default build, release and operations target. Kubernetes manifests are
retained for a future explicit switch; do not run `deploy/k8s/*` during a Compose release.
Start here rather than treating a green container health check as a successful deployment.


## Prerequisites and configuration

Use Docker Engine with Compose v2 supporting `up --wait`, Git and Python 3 on the release host;
it needs no Node, pnpm or `pdftotext`. `nixctl` and the smoke runner ship in the `release-tools`
image (`release-tools smoke [--preflight]`, `release-tools nixctl <args>`), which `deploy.sh`
runs at the release tag with the host profile file mounted read-only at
`/config/nixctl/config.json`. It reads `$NIXCTL_CONFIG`, defaulting to
`${XDG_CONFIG_HOME:-~/.config}/nixctl/config.json`.

Copy `deploy/compose.prod.env.example` to a private absolute path, restrict it to mode 0600,
and replace every placeholder. Never commit it or print `docker compose config` with resolved
secrets. Use `config --quiet` for validation. Preserve existing passwords, signing keys,
OIDC identity, storage credentials and data-protection keys on upgrades.

For bundled Versity, set both object-store endpoint and public origin to the application's
HTTPS origin and bucket to `nix-worker-jobs`. The release creates a missing bucket using the
configured keys; it does not migrate objects from another provider. A provider migration requires
separate inventory, copy, size/hash verification, a final write freeze and a retained rollback.
The storage initializer uses AWS CLI on the private network; application transfers still use
public HTTPS so the smoke check exercises the actual edge path.

`NIX_CORE_TOKEN_SIGNING_KEY_FILE` must be an absolute host path. Supply the separate privileged
`NIX_COLLAB_MIGRATOR_CONNECTION_STRING` only for the one-shot document migration service.
It must not replace the restricted collaboration runtime connection. The Core migrator is also
separate from the runtime. The Compose manifest assumes the database and restricted roles already
exist. For a new host, provision those roles, ownership, credentials and OIDC outside this upgrade
procedure; never run development/demo seed scripts against production.

Create an operator-owned `nixctl` profile pointing at the public HTTPS origin, with access to a
dedicated smoke workspace. Authenticate through the supported `nixctl auth login` flow; keep the
PAT in its mode-0600 profile and out of shell history/logs. No production profile is checked in.
The default smoke runner uses `deploy/compose/nixctl.sh`; `NIXCTL_BIN` can select an installed
executable. It must act as the operator through Core, never query application tables directly.

## Build and release

Release images are built by CI, not on the host. On every push to `main` the CI images workflow
(`.github/workflows/ci-images.yml`) publishes `api`, `migrator`, `collab`, `worker`, `web` and
`release-tools` for linux/amd64 and linux/arm64 to
`ghcr.io/sianachi/nix/<image>:<full commit SHA>`. The packages are public, so the host needs no
registry login. Wait for that workflow to succeed for the commit before deploying it. The host
still needs the matching checkout for the Compose manifest and release scripts, but no
`pnpm install`; the smoke tools come from the `release-tools` image:

```sh
git fetch origin main
git checkout --detach origin/main
git rev-parse HEAD
```

Set `NIX_IMAGE_TAG` and `NIX_WEB_IMAGE_TAG` to that full SHA in the private env file. Normally
leave `NIX_WORKER_IMAGE_TAG` unset. For a reviewed worker-only hotfix, it may select another
immutable worker image while other services keep their existing tags; record the complete image
matrix. The release script pulls the images before stopping any writer.

To run an unpublished tree instead, build it on the host with `bash deploy/compose/build.sh HEAD`
and set `NIX_IMAGE_REGISTRY=localhost/nix`; the release then checks those local images exist
rather than pulling. The build uses `git archive`, so uncommitted secrets never enter a context.

Before rollout, take and verify a restorable Postgres backup and a consistent Versity volume
backup, plus the private configuration and signing keys. Record their locations securely and
check schema rollback compatibility. A string in the following variable records the operator's
verification; the release script does not create or validate backups itself.

```sh
export NIX_DEPLOY_ENV=/absolute/private/production.env
export NIXCTL_PROFILE=production
export NIX_SMOKE_WORKSPACE=<dedicated-workspace-uuid>
export NIX_BACKUP_REFERENCE=<verified-backup-reference>
bash deploy/compose/deploy.sh
```

The script validates configuration, pulls or checks the release images, checks verification credentials and confirms the profile URL matches the deployed public origin, brings up
infrastructure and the bucket, stops application writers, runs Core/template/document migrations,
then starts compatible services before the frontend. Expect a maintenance window. It deliberately
does not seed users, delete volumes, force an automatic schema rollback or restart unrelated stacks.
Any failure exits nonzero. Migration failures leave writers stopped for inspection. Once startup
has begun, a later failure may leave some services running; inspect state before resuming.

A release succeeds only after the smoke runner imports a TXT document through the Go worker,
publishes its editable note and retained attachment, exports `.nix`, PDF and DOCX, downloads and
checks checksums through `nixctl`, checks ZIP integrity and verifies imported text in PDF/DOCX.
It soft-deletes its temporary root on success or failure when the ID is known. Calls have a
three-minute bound. If import times out before returning an ID, inspect recent import jobs and
remove any published smoke root; do not assume a timeout implies no mutation.

Run the same checks independently after a worker/storage/edge change:

```sh
NIXCTL_PROFILE=production NIX_SMOKE_WORKSPACE=<uuid> NIX_SMOKE_ORIGIN=https://nix.example.org node deploy/compose/smoke.mjs
```

Then check sign-in, deep-link reload, two-browser live editing and persistence after reload,
image picker/drop/paste and opening/downloading an attachment in the browser. The CLI smoke test
does not prove browser CORS/CSP, accessibility, embedded sections, page breaks or image fidelity.
Inspect representative PDF/Word output when changing conversion or editor schemas.

## Troubleshooting and rollback

Always use the same project name, env file and release manifest. Example:

```sh
docker compose -p nix --env-file "$NIX_DEPLOY_ENV" -f deploy/compose.prod.yml ps
docker compose -p nix --env-file "$NIX_DEPLOY_ENV" -f deploy/compose.prod.yml logs --since 10m nix-api nix-import-worker nix-export-worker
```

Treat logs as private: redact credentials, capability queries and document data before sharing.
Use `nixctl` or MCP for product state. A healthy worker only proves process/dependency checks;
a durable job can still retry without a visible UI error. Inspect failure codes and operation IDs.

The 2026-09-05 incident was `export_upload_failed` with a malformed HTTP/1 response containing
HTTP/2 frame bytes. The Go transfer transport inherited `h2` ALPN while disabling its HTTP/2
handler. Commit `77ef824a` aligns ALPN with HTTP/1.1; a TLS-server regression covers both upload
and download. Do not work around transfer failures by disabling TLS verification or widening
capability origins. A generic curl/Python S3 check does not exercise the actual worker transport.

For an application rollback with compatible schemas, select the prior committed checkout and
restore its recorded image matrix/configuration, then use the same release checks. Never rerun an
older document migrator against a newer schema without verifying support. For incompatible schema
changes, stop writers and use the tested database/object backup recovery procedure; image rollback
alone cannot reverse a migration. Retain both releases and backups until functional checks pass.
