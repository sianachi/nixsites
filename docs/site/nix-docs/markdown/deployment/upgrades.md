# Upgrades

Every commit on `main` gets a full set of images, tagged with its full 40-character commit SHA, for `linux/amd64` and `linux/arm64`. Stable releases and numbered release candidates also get the release tag and update `latest`. An install made by `deploy/install.sh` upgrades by running the installer again with `--version`: see [Install in one line](nix://item/01a16030-a2fa-76fd-bef3-cb99a1a146d0). For a deployment you run by hand, an upgrade means choosing a SHA, checking out the matching manifest and running it. See [Images and tags](nix://item/01a13137-c3f3-7efb-8afc-83357024c5b5).

## Before you start

- Wait until CI has published the images for the commit. Every image the manifest needs must exist.
- Take a verified backup while the current version is still serving. See [Backups](nix://item/01a130b0-1468-74cc-ac27-9468e85f46ff).
- Plan a short maintenance window. Writers are stopped while migrations run.

## Upgrading from RC2 to RC3

Back up PostgreSQL, object storage, configuration and data protection keys. Verify that you can restore the backup before starting. RC3 includes nine database migrations. Stop application writers, apply the migrations through `20270101100000_PersonalTableIsolation` and upgrade Core and the Node services together. Upgrade every Core instance before issuing expiring links or relying on review checks.

After a local password reset, reconnect push notifications, calendar feeds and companion peers. Review MCP integrations for confirmation requirements and changes to `add_view` and `list_items`. The [RC3 changelog](https://github.com/sianachi/nixsites/releases/tag/v1.0.0-rc.3) covers the changes.

Before reverting Core, revoke timed links and pause publishing. Rolling back after a private group ownership transfer or closure requires restoring the pre-upgrade backup, which discards subsequent changes. Rolling back collaboration migrations removes review decisions, activity, access requests and personal inbox state. A downgrade cannot recover revoked credentials.

## The release script

From a clean checkout of the target commit:

```sh
git fetch origin main
git checkout --detach <full-commit-sha>
bash deploy/compose/release.sh <full-commit-sha>
```

`deploy/compose/release.sh` reads non-secret host settings from a `release.conf` file (start from `deploy/compose/release.conf.example`), including the path to your environment file. It then:

1. refuses a short SHA, a checkout at a different commit or modified tracked files;
2. confirms every image exists in the registry;
3. takes a release lock and shows you the plan, asking for confirmation;
4. takes and verifies a backup, and pushes it off-site if configured;
5. previews which services Compose will recreate, and refuses to recreate PostgreSQL or the object store unless you allow it;
6. stops the application, runs migrations and starts the services in order;
7. runs a smoke test through `nixctl` that imports a document, exports it as `.nix`, PDF and Word, and checks the results.

Each attempt is recorded in a release ledger with its outcome.

The smoke test needs a `nixctl` profile with a dedicated access token (read and write scopes only) belonging to an account whose only membership is a disposable workspace.

## Doing it by hand

If you prefer not to use the script, the order matters:

```sh
export NIX_IMAGE_TAG=<full-commit-sha>
dc pull
dc run --rm --no-deps nix-api-init
dc stop nix-node nix-api
dc up -d --wait postgres nix-versitygw
dc run --rm --no-deps nix-storage-init
dc run --rm --no-deps nix-migrate
dc run --rm --no-deps nix-template-presets
dc run --rm --no-deps nix-collab-migrate
dc up -d --no-deps --wait nix-api nix-node
dc up -d --wait
```

`dc` is the Compose shorthand from [Docker Compose](nix://item/01a130b0-156d-7ac6-99ed-ebee0b7d7dfe). The script also creates the `nix_backup` database role if it is missing, which a migration needs, and stops the web server, browser worker and router that 0.8 and earlier ran. If a migration fails, leave the application stopped and investigate before starting anything.

## On Kubernetes

Check out the target commit and run `deploy/k8s/deploy.sh` again with the new `TAG`, then `deploy/k8s/verify.sh`. The script applies migrations as jobs named after the tag before it rolls out the new workloads, and waits for each rollout. There is no built-in backup step: make sure the night's backup has completed, or trigger the CronJob by hand, before you start. `deploy.sh` also removes the separate web server that 0.8 and earlier ran.

## Coming to 0.9 from 0.8

Read these before you upgrade. Take a verified backup first.

- **The separate web server is gone.** Core serves the web app and is the public entry point. Point your own reverse proxy or tunnel at `http://nix-api:8090` instead of `nix-web`, and point the hostnames of published sites straight at `http://nix-sites-serve:8400`. Keep port 8080 private. Remove `NIX_WEB_IMAGE_TAG` and `NIX_MCP_UPSTREAM` from the environment file, and any `compose.legacy.yml` override from your own commands.
- **Certificates.** If your devices trusted Caddy's private certificate authority, trust the new certificate on each device or supply your own chain.
- **Sites need their own read-only storage key.** Before a Compose release with Sites on, set `NIX_SITES_READ_ACCESS_KEY` and `NIX_SITES_READ_SECRET_KEY` to values that differ from the main storage key. The first release then restarts the storage gateway once, which `release.sh` refuses until you allow it with `NIX_ALLOW_INFRA_RECREATE=1`. The installer does this for you.
- **There are three images:** `api`, `collab` and `release-tools`. Custom deployments run migrations and account commands from `api`, and the sites serving process from `collab`.
- **The iOS, Android and desktop apps are gone.** Open each one and let it sync before you upgrade: edits that have not reached the server are lost once it upgrades. Use the web app in a browser afterwards.
- **Pets no longer connect to outside services or browse websites.** Saved remote MCP connections and their credentials are deleted by the upgrade, and browser jobs that were waiting are retired. Check any form submission that was interrupted before you repeat it.

## Coming from 0.7 or earlier

Upgrade to 0.8.1 first. It is the last release that cleans up the services 0.7 and earlier ran (RabbitMQ, the Go workers and the per-role containers) and the last that can move accounts off the old bundled Zitadel. Follow the [0.8.1 install guide](https://github.com/sianachi/nixsites/blob/v0.8.1/docs/install.md#moving-off-zitadel), check that people can sign in, and then upgrade to this version.

## The installed web app

From 1.0.0-rc.2, Nix checks for updates at startup, when you return to a tab or reconnect, and every five minutes while the tab is visible. Each workspace tab reloads automatically once it is online and visible, edits have synced and you have saved or discarded any unsaved drafts.

When upgrading from a version with an update button, open tabs keep running. Once the update has downloaded, the next visit to the workspace uses the new version. You can leave the cache in place.

## Rolling back

If the new version's database schema is compatible with the old one, check out the previous commit and release it again in the same way. If a migration has changed the schema incompatibly, stop the application and restore the backup taken before the upgrade. Image rollback alone cannot reverse a migration.

Keep the previous release's checkout and backup until the new version has been checked in a browser: sign in, edit in two browsers, upload and open a file, import and export.

## Cleaning up

`deploy/compose/prune.sh` lists old release checkouts and backups it would remove, keeping the running release and the one before it. Add `--apply` to delete them. It never touches volumes.

