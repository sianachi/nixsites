# Deploying Nix with Docker Compose

Docker Compose is the default build, release and operations target. Kubernetes manifests are
retained for a future explicit switch; do not run `deploy/k8s/*` during a Compose release.
Start here rather than treating a green container health check as a successful deployment.

## One-line install

The installer creates settings and keys, provisions persistent storage, runs migrations and starts
the application. The .NET 10 API serves the web app. The bundled S3 gateway handles file
transfers. Use the same installer with the original state directory for upgrades.

```sh
curl -fsSL https://raw.githubusercontent.com/sianachi/nixsites/main/deploy/install.sh | bash   # try-out at http://nix.localhost
curl -fsSL https://raw.githubusercontent.com/sianachi/nixsites/main/deploy/install.sh | bash -s -- https://nix.example.org
# or, into the current kubectl context (deploy/k8s with generic-cluster defaults):
curl -fsSL https://raw.githubusercontent.com/sianachi/nixsites/main/deploy/install.sh | bash -s -- --kubernetes https://nix.example.org
```

The header of `deploy/install.sh` lists the options. State lives in `~/nix` (`nix.env` on
Compose, `kubernetes.env` plus the cluster's secrets on Kubernetes). The rest of this guide is
for operating an install by hand, and still applies afterwards: backups, drift, rollback.

## Production baseline

A new Compose installation runs four containers once the one-shot jobs exit. The API serves
the web app and runs background jobs. The Node host runs Yjs collaboration and Companion.
PostgreSQL with pgvector holds the database. The Versity gateway stores files on the host
using S3. The .NET public listener streams requests for the configured buckets to Versity.
The release still publishes three Nix images. PostgreSQL and Versity use upstream images.

| Configuration | Running containers, including PostgreSQL |
| --- | ---: |
| Default bundled Versity | 4 |
| Remote MCP added to the default | 5 |
| Sites added to the default | 5 |
| Sites and MCP added to the default | 6 |
| Managed tunnel added to the default | 5 |
| External S3 | 3 |
| Local filesystem with HTTP or standalone HTTPS | 3 |

To verify the default, run the Compose command printed by the installer with
`ps --status running --services | LC_ALL=C sort`. Expect `nix-api`, `nix-node`, `nix-versitygw` and `postgres` once each.
External S3 and filesystem installs omit `nix-versitygw`. Repeat after restart and upgrade. Never remove volumes or orphaned state during a release.

### Public listener and HTTPS

Keep the private service listener off the public network. In production Compose, point the app's trusted TLS ingress at
`http://nix-api:8090`. For a standalone installer, use the configured HTTP or HTTPS port.
Enable WebSocket upgrades and preserve Host, request bodies, query
strings and streaming responses. The public listener strips the `/collab` prefix and forwards only
supported collaboration paths. It forwards `/mcp` and companion MCP requests only when configured.
Send published site hostnames directly to `http://nix-sites-serve:8400`. Do not send them to the app.
For a managed tunnel, add `cloudflare` to `COMPOSE_PROFILES`, supply the token and restrict direct
access to the trusted hop. Check the app hostname, legacy passkey host and every publication
hostname before cutover. Old service aliases are retained for tunnel compatibility.

The standalone installer binds HTTP and HTTPS on Kestrel. The private listener normally uses
port 8080 and moves to 8079 if the public port is 8080. Automatic HTTPS uses HTTP-01 on port 80
for public names. Keep certificate state and its password across restarts. To rehearse Kestrel HTTP-01, set `NIX_TLS_STAGING=true` in an
isolated installation with its own certificate volume.
Staging certificates are untrusted. Keep that volume separate from production.

For private hosts, trust the generated certificate or pass `--tls-cert` with a PEM chain and
`--tls-key` with its matching private key. Put the host certificate first, followed by the
intermediates in order. Rerun with a replacement pair before a manually managed certificate
expires. The installer checks that the certificate and key match before replacing the stored
pair. When Quickstart runs a same-host gateway, its workers trust the extracted public chain.
The Node worker can read only that chain. If the previous installation used a private Caddy
CA, trust the new certificate on each client or provide a chain those clients trust.
Keep `NIX_AUTH_PASSKEY_RP_ID` and the original
DNS record when moving between supported passkey hosts. Test both hostnames and the original
passkeys. The old host exposes only `/.well-known/webauthn`.

The public listener preserves the signed host, path and query when forwarding to Versity.
Versity still authenticates the request. The forwarding path sits outside Core's authentication,
transactions and response buffering.

For an upgrade, back up the installation and retain existing object, PostgreSQL and TLS volumes.
Remove any references to the old `compose.legacy.yml` override and `legacy-ingress` profile from
custom launch commands. The installers stop the retired router. Retarget custom app ingress or
tunnel routes to the public listener. Point published site hostnames at the dedicated reader
on port 8400, using the existing tunnel or host ingress. The standalone installer publishes this
reader on a loopback port. Update these routes before switching production traffic.

## Prerequisites and configuration

Use Docker Engine with Compose v2 supporting `up --wait`, Git and Python 3 on the release host;
it needs no Node, pnpm or `pdftotext`. `nixctl` and the smoke runner ship in the `release-tools`
image (`release-tools smoke [--preflight]`, `release-tools nixctl <args>`), which `deploy.sh`
runs at the release tag with the host profile file mounted read-only at
`/config/nixctl/config.json` (its folder is mounted writable only for the sign-in link). It reads `$NIXCTL_CONFIG`, defaulting to
`${XDG_CONFIG_HOME:-~/.config}/nixctl/config.json`.

Copy `deploy/compose.prod.env.example` to a private absolute path, restrict it to mode 0600,
and replace every placeholder. Never commit it or print `docker compose config` with resolved
secrets. Use `config --quiet` for validation. Preserve existing passwords, signing keys,
OIDC identity, storage credentials and data-protection keys on upgrades.

The default is `NIX_STORAGE_PROVIDER=s3` with `NIX_BUNDLED_VERSITY=true`. On a fresh install,
Quickstart generates a credential pair, creates the bucket and enables the `versity` profile. No external account is needed. Back up the `nix-versity-data`
volume with its extended attributes. For a manually provisioned installation, supply unique
credentials and keep the public S3 origin equal to the app origin. A release checks for the
existing bucket and stops if it is missing.

For filesystem storage, set `NIX_STORAGE_PROVIDER=local` on first install. The installer writes
a stable 32-character lowercase hexadecimal `NIX_STORAGE_ID` into its settings and the private and
publication volume markers. For a manually provisioned new installation, generate the ID once
with `openssl rand -hex 16` and run the Compose `maintenance` profile's `nix-api-init` job with
`-e NIX_INITIALIZE_STORAGE=true` on the empty volumes. Never repeat this option during upgrades.
The API runs as UID 1654. Its private files live at `/var/lib/nix/storage` outside the web root.
Published content lives on a separate volume. Only its `objects` subtree is mounted read-only in
the anonymous server. Temporary worker inspection data uses its own disk volume and is disposable.

Local storage accepts up to 32 simultaneous transfers. A busy host returns HTTP 429 with
`Retry-After`. A private upload that starts before its capability expires can finish within
30 minutes. Cleanup waits for that deadline, the grant lifetime and one minute of grace.
Publication writes must still have a valid grant when the transfer finishes.

For external S3 set `NIX_STORAGE_PROVIDER=s3`, `NIX_BUNDLED_VERSITY=false` and the endpoint, public
origin, region, bucket and credentials from `compose.prod.env.example`. Remove the `versity` profile and `NIX_VERSITY_UPSTREAM`. Provision the bucket separately. Use path-style access,
a browser- and worker-reachable origin and CORS for the application's origin, GET, PUT, range and
the signed upload headers. Verify conditional writes and checksums on the intended store. Browser
and worker S3 requests go straight to storage without application bearer tokens. Sites need a
dedicated publication bucket and separate read-only credentials. Keep those credentials out of
the main app's public bundle.

For Sites on bundled Versity, Quickstart creates a dedicated reader on first install or when
the old settings use the gateway's root account. For a production release, provide a distinct
`NIX_SITES_READ_ACCESS_KEY` and `NIX_SITES_READ_SECRET_KEY` in the private env file before
upgrading. Generate them once, for example with `openssl rand -hex 12` and
`openssl rand -hex 32`. Keep `NIX_SITES_BUCKET` separate from `NIX_OBJECT_STORE_BUCKET`.
The release provisions the reader and applies a policy granting only list and read access
on that publication bucket. The first upgrade adds the gateway IAM volume. Review the
infrastructure drift report and the retained data volume before approving a gateway restart.
Keep the original writer credentials private. Rotate them if they were ever exposed.

Quickstart and the release scripts use the saved S3 endpoint, bucket and credentials even if
the shell contains different values. Production release commands resolve old settings
and write the non-secret decisions to `$NIX_DEPLOY_ENV.runtime`. For manual Compose invocations
clear any exported `NIX_OBJECT_STORE_*` and `NIX_SITES_BUCKET` overrides first, then supply
`--env-file "$NIX_DEPLOY_ENV" --env-file "$NIX_DEPLOY_ENV.runtime"` if that file exists.
Check that the resolved registry, tags and optional profiles match the running installation.
When upgrading a managed bucket, restore any missing volume or bucket before retrying.

`NIX_CORE_TOKEN_SIGNING_KEY_FILE` must be an absolute host path. Supply the separate privileged
`NIX_COLLAB_MIGRATOR_CONNECTION_STRING` only for the one-shot document migration service.
It must not replace the restricted collaboration runtime connection. The Core migrator is also
separate from the runtime. The Compose manifest assumes the database and restricted roles already
exist. For a new host, provision those roles, ownership, credentials and OIDC outside this upgrade
procedure; never run development/demo seed scripts against production.

Local sign-in uses Nix accounts and the setup code. Installations using an existing OIDC provider
must retain the issuer, client ID and provider settings.

When the profile cannot sign in, `deploy.sh` prints a link before preflight: open it, sign in and
approve, and the release continues with a revocable CLI session in the profile (no token is typed
or stored). The link lasts 10 minutes and the session acts as whoever approved it, so approve as
the release-check principal described below. A stored token keeps working and is the choice for
unattended releases.

Release checks use a dedicated release-check token, never a personal working token: a revoked
personal token broke the last smoke run. The release operator owns it and records its expiry
date. Tokens narrow scopes but not workspaces, so mint it as a separate, non-administrator release-check principal
whose only membership is the dedicated `release-checks` workspace (`NIX_SMOKE_WORKSPACE`); that
confines its reach to disposable smoke items. Mint it in the web app under Settings > Access
tokens with `read` and `write` scopes only (no `admin`), named `release-check`, with a 90-day
expiry. Store it with `nixctl --profile <profile> auth login --api-url <public origin> --token
"$TOKEN"`, reading `TOKEN` from a silent prompt (`read -rs TOKEN`) so it stays out of shell history
and logs; the PAT then lives only in the mode-0600 profile on the release host. Rotate at least 14
days before expiry, and at once after any suspected exposure or operator change: mint the
replacement, log the profile in again, run `smoke.mjs --preflight`, then revoke the old token.
Core does not report a token's expiry to the token itself, so preflight cannot warn in advance;
it fails before any image pull or writer stop and names the profile when the token is revoked,
expired or unrecognised. No production profile is checked in. The default smoke runner uses
`deploy/compose/nixctl.sh`; `NIXCTL_BIN` can select an installed executable. It must act through
Core, never query application tables directly.

### Current roles and retired services

Every Go job role (import, export, plugin-events, calendar, notify) moved into Core as
background jobs; plugins were removed. The `collab` image now runs one Node process (`nix-node` in Compose and Kubernetes) that hosts
collaboration, the companion and the sites worker.
Core searches PostgreSQL directly; OpenSearch and its indexing role are retired.

[Companion calls](#companion-calls) use the existing Core, Node
and storage services. Calls require operator opt-in. The previous speech service,
transcription APIs, dictation and old browser recorder remain retired. There is no
speech profile, model installer, GPU requirement or speech image in the current release. The
`20261009200000_RetireSpeechJobs` migration cancels queued/running transcription jobs and marks
pending transcription commands processed without dropping recordings, file versions or
historical transcript rows. Its Down method does not resume cancelled work.

`deploy.sh` no longer stops those old containers; stop any still running by hand and keep their
volumes for recovery. Current diagnostics use application/Docker logs, CLI operation state and Collab metrics;
there is no central Grafana/Loki/Alloy stack or replacement alert backend in this manifest.

## Moving between local storage and S3

Changing a setting does not move files. Use a maintenance window and keep the source intact.
Nix versions use separate immutable keys. The copy includes every current key, including older
Nix file versions. Bucket version IDs and delete markers are recorded in the report and stay
on the source. Keep the bucket backup if you need that history.

1. Take a [verified backup](backup/production.md) with the matching database, keys, settings,
   PostgreSQL roles and both file stores. Record the release SHA. Check free space, including
   temporary space for the largest object. Use Python 3 and an AWS CLI with conditional
   `put-object`. Give the migration account list, version-list and read access to the bucket,
   plus put access only when copying to S3. Keep credentials in a private AWS profile.
2. Block public traffic and any separate clients that can write to the bucket. Stop the Node
   host and API, pause other writers, cleanup jobs and scheduled backups. A normal backup
   restarts the writers, so stop them again. Record `stopped_at=$(date +%s)` once they stop.
   Drain outstanding grants and active uploads for **45 minutes**. Check for changes since
   the backup and refresh the offline recovery point if needed.
3. Mount the actual volume at an absolute path on a maintenance host. Use the API owner
   (UID 1654 in containers, `nix` on bare Linux). For a new local destination, create empty
   private and publication volumes and save one `store_id=$(openssl rand -hex 16)` for both.
   For an existing store use its recorded ID. Keep reports outside the volume. Run once per
   scope with the corresponding bucket.

   Compose may already have created the private volume and an empty `objects` directory on
   the publication volume while using S3. Confirm both volumes are unused and contain no
   data or markers. From the release checkout, prepare only these destination volumes with
   the installer job. Use the existing project name and private env file. Save `store_id`
   for both copy commands and the cutover.

   ```sh
   store_id=$(openssl rand -hex 16)
   docker compose -p "$project" --env-file "$env_file" -f deploy/compose.prod.yml \
     --profile maintenance run --rm --no-deps -e NIX_VOLUMES_ONLY=true \
     -e NIX_STORAGE_PROVIDER=local -e NIX_STORAGE_ID="$store_id" \
     -e NIX_INITIALIZE_STORAGE=true nix-api-init
   ```

   This sets the owner and creates both identity markers. Omit `--initialize` from the copy
   commands after this step. For a completely empty, unmarked private volume owned by the
   API user, run

   ```sh
   umask 077
   python3 deploy/storage/migrate.py to-local --scope private --volume /mnt/private \
     --store-id "$store_id" --bucket "$private_bucket" --endpoint-url "$endpoint" \
     --stopped-at "$stopped_at" --backup-manifest /recovery/SHA256SUMS \
     --report /recovery/private.json --initialize
   ```

   Repeat with `--scope published`, the publication volume, the Sites bucket and a different
   report. If Sites have never been used and there is no Sites bucket, initialize an empty
   publication volume with the same ID and a `.nix-store` containing `<id>:published`.
   Use `--allow-empty` only after confirming a source bucket or volume really is empty.
   For the reverse direction use `to-s3` and dedicated empty buckets. Omit `--initialize`
   for existing volumes. A retry needs a new report name and rechecks all existing bytes.
   Extra keys, length or digest mismatches stop the copy. Resolve those differences offline.
4. Compare both reports with the expected keys, counts, lengths and SHA-256 digests.
   Save the old configuration separately. For Compose local mode set `NIX_STORAGE_PROVIDER=local`,
   `NIX_STORAGE_ID`, `NIX_STORAGE_PENDING=false` and `NIX_BUNDLED_VERSITY=false`. Remove
   the `versity` profile, `NIX_VERSITY_UPSTREAM`, `NIX_VERSITY_SIGNING_ORIGIN`,
   `NIX_OBJECT_STORE_*` and Sites S3 credentials.
   Preserve other opt-ins. Stop the old ingress and gateway before rebinding ports. Keep
   their volumes. Bare installations store the provider in `/etc/nix/storage.env`. For S3,
   set the provider and all endpoint, public origin, region, bucket and credential settings,
   including a read-only Sites key when enabled. Ensure the bucket origin permits the web app.
   For Kubernetes restore the prepared `nix-storage` and `nix-publication` claims on the same
   node and set the `nix-storage` ConfigMap to `provider=local`, `id=<id>` and `pending=false`.
   For S3 set `provider=s3`, `pending=false` and populate `nix-object-store` and any Sites Secret.
   Scale down unused Versity after verification. Retain the original PVC and credentials privately.
5. Start the matching release with public traffic still blocked. Use `nixctl` to read current
   and old versions, check expired or revoked access, inspect published content and compare
   checksums. If no writes have occurred, roll back by stopping the writers and restoring the
   original configuration and routes. After **any** write, including background jobs, reconcile
   changes offline or restore the database and files from one recovery point before switching
   back. Run the import and export smoke checks, reopen traffic and resume backups.

## Build and release

The CI images workflow (`.github/workflows/ci-images.yml`) publishes exactly `api`, `collab` and
`release-tools` for Linux AMD64 and ARM64 at `ghcr.io/sianachi/nix/<image>:<full commit SHA>`.
Run the database migrator in a one-off job with `--entrypoint dotnet` on the API image and
`/app/migrator/Nix.Migrator.dll` as its first argument. Account administration uses the same
entry point followed by `account` and its arguments. Keep elevated credentials in that job.
After success run the document migration with the collaboration image. The optional anonymous
Sites server uses the same image with `/repo/apps/sites` as its working directory and
`node --experimental-strip-types src/serve/index.ts` as its command. It has no database credentials,
private storage or Core secret. CLI and smoke checks run from `release-tools`.

The image planner compares each push to `main` with the previous SHA. It rebuilds images
whose inputs changed and retags unchanged images only if the previous manifest covers both
architectures. It rebuilds all three when the base revision is unavailable, on a manual run,
and when the workflow, planner or `.dockerignore` changes. The packages are public, so the host needs no registry login. Wait for that workflow
to succeed for the commit before deploying it. `release.sh` resolves every application image
the current Compose manifest needs and refuses the release up front if any is unpublished.
The host needs the matching checkout for its manifest/scripts but no `pnpm install`; smoke
tools come from the `release-tools` image.

### Backend integration tests in CI

`ci-backend.yml` splits the PostgreSQL suite into seven shards. The shard guard verifies that
every selected test runs exactly once. Pull requests skip `Category=PlanEvidence`. Pushes to
`main` and manual runs include these query-plan checks over large seeded databases.
Resolve failures before tagging a release. When changing tests, follow these conventions.

- Test classes sit in one of two serial collections, `postgres` and `postgres-secondary`. Each has its own Testcontainers Postgres and the two run in parallel. Balance by measured time when adding a class; never split a class across them.
- Most classes reset the database before every test (Respawn). A class that only reads what its seed built may use `SeedOnce` (`Harness/SeedOnce.cs`) to reset and seed once. A test there that writes rows another test reads needs the per-test reset back.
- `StructureRuleParityHttpTests` must keep a web host per test: the API rate-limits token exchange per host, so a shared host returns 429.
- New plan-evidence classes need `[Trait("Category", "PlanEvidence")]`.

### Compose release

A release is one command, `deploy/compose/release.sh <full-40-char-sha>`, run on the host from a
checkout of that SHA. Secrets and release details stay apart: the secrets file is never edited
per release, and the image tags come from the SHA argument.

Setup once. Keep one canonical secrets file at `~/nix-production/production.env` (mode 0600),
prepared as described above. Copy `deploy/compose/release.conf.example` to
`~/nix-production/release.conf` and fill in the non-secret host settings: `NIX_DEPLOY_ENV` (the
absolute path of that secrets file), `NIXCTL_PROFILE`, `NIX_SMOKE_WORKSPACE`, `NIX_BACKUP_ROOT`,
`NIX_RELEASE_LEDGER`, `NIX_RELEASE_LOCK`, `NIX_IMAGE_REGISTRY` and `NIX_OFFSITE_REQUIRED` (see
[Off-host backups](#off-host-backups)). The script sources it as
shell, so keep it operator-owned and free of secrets. `NIX_RELEASE_CONF` selects another path.

Per release, check out the SHA and run the script:

```sh
git fetch origin main
git checkout --detach <full-40-char-sha>
bash deploy/compose/release.sh <full-40-char-sha>
```

`release.sh` refuses a short or non-hex SHA, a checkout whose `HEAD` is not that SHA, or modified
tracked files, because the manifest and smoke tools must match the images. It resolves the
release image matrix through Compose and confirms every image exists in the registry
(`docker manifest inspect`) before anything else, takes the host release lock with `flock`,
prints the plan and asks for confirmation before any writer stops (`--yes` skips the prompt; a
non-interactive run without `--yes` is refused). It runs `backup.sh <sha>` and checks the result,
unless `NIX_BACKUP_REFERENCE` already names a directory that passes `backup.sh --check`, then
pushes that directory off-host with `offsite.sh push` (a failure aborts before any writer stops
while `NIX_OFFSITE_REQUIRED=1`, the default, and only warns when it is `0`). It then
exports `NIX_IMAGE_TAG` and `NIX_WEB_IMAGE_TAG` as the SHA and runs `deploy.sh`. Compose
interpolation prefers shell variables over `--env-file` values (verified with
`docker compose config --images` on Compose v2.35), so the tag placeholders in the secrets file
are ignored. Every confirmed attempt appends one tab-separated line to the ledger: UTC time,
SHA, backup directory, result (`succeeded`, `failed:backup`, `failed:offsite` or `failed:deploy`) and
`operator=$USER`.

All images take the release SHA; the printed plan shows the matrix and `release.sh` checks it.
The images are pulled before any writer stops.

To run an unpublished tree instead, build it on the host with `bash deploy/compose/build.sh HEAD`
and set `NIX_IMAGE_REGISTRY=localhost/nix` in `release.conf`; the release then checks those local
images exist rather than querying a registry. The build uses `git archive`, so uncommitted
secrets never enter a context.

Before rollout, take and verify a matched backup. The [offline recovery guide](backup/production.md)
covers the exact contents, verification, restore and rollback. `deploy.sh` requires
`NIX_BACKUP_REFERENCE` to name a verified absolute backup directory. Local backup stops writers
briefly. For external S3 set `NIX_S3_BACKUP_REFERENCE` to the matching store snapshot reference.

### Remote MCP (optional)

The `mcp` Compose profile serves the `nixctl mcp` tool contract over Streamable HTTP at
`https://<app>/mcp`, from the `release-tools` image (`nixctl mcp --listen 0.0.0.0:8500`). It holds
no credential: every request carries its own personal access token (`Authorization: Bearer
nixpat_...`), which the service exchanges with Core exactly as the CLI does, so a call runs as that
principal within that token's scopes and revoking the token stops the client on its next request. A
request without a bearer is refused before any tool server is built. To enable, add `mcp` to
`COMPOSE_PROFILES` and set `NIX_MCP_PUBLIC_URL` to the public address. Keep local stdio MCP
available with `nixctl mcp`. Check discovery and a token-authenticated request. A missing token
must return 401. With the remote service disabled the path must be unavailable.

### Companion jobs and browser retirement

`NIX_PET_RUNS_ENABLED` and `NIX_PET_RUNS_PILOT_WORKSPACE` still control durable jobs. The upgrade
stops the old worker before migration and reports affected jobs. It removes browser-site grants
and sessions, cancels pending browser jobs and flags interrupted actions for manual review.
Check receipts before any manual resubmission. Do not reactivate credentials or replay submissions
during recovery. Remove browser-only secrets from operator-managed settings after backup. Public
web searches and reads, structural view reads and canvas images remain available.

### Companion calls

**Calls start disabled.** OpenAI is available for chat independently of the call switch. A ChatGPT subscription does not provide API billing. Each user can choose OpenAI in Settings → AI → Chat and select a chat model available to their personal key. The default is GPT-6 Luna when available. Think harder uses GPT-6.2 Sol when available. The personal key is shared between OpenAI chat and personal calls. Replacing or removing it affects both. Instance keys pay for calls only.

#### Enable calls

1. Back up the database, objects, configuration and data protection keys as described in the [backup runbook](backup/production.md). Apply the forward `20261228110000_CompanionCalls` and `20261228135000_RestoreOpenAiProvider` migrations and run matching Core, web and Node images. Avoid a mixed-version deployment during calls. The second migration renames existing encrypted `openai-live` credentials to `openai` without changing their contents. The old call-key path remains an alias. Chat usage and call usage remain separate. Reversing that migration deletes OpenAI chat usage, so prefer a matched backup restore.
2. Use one Companion process. Each live session has a server connection owned by that process. Multiple non-sticky workers cannot route commands to the owner. Keep private HTTP listeners isolated. Keep the Core-to-worker channel on a trusted network and encrypt it at the network or transport layer across hosts. Never publish port 8302 or the receipt path.
3. Allow HTTPS and secure WebSockets from Companion to `api.openai.com`. Check that the browser can negotiate WebRTC with OpenAI. The authenticated app requires HTTPS or a secure local origin, same-origin microphone access and optional camera and display capture. A reverse proxy that denies those permissions also blocks the corresponding browser feature.
4. Enable **personal keys only** for an initial test. Use an authorized low-limit OpenAI project with access to [GPT-Live 1.2](https://developers.openai.com/api/docs/models/gpt-live-1.2) and [GPT-6 Luna](https://developers.openai.com/api/docs/models/gpt-6-luna). In Settings, open AI, then Calls. Save a personal key if needed and choose a one-minute call. A single eligible key is selected automatically. With two, the last explicit choice for this account on this device is used, or the caller chooses once. Failures never trigger a retry on another key. Choose Open call with the active companion, or select Call companion in a conversation. Confirm the payer and time limit, then choose Start call. Microphone permission precedes reservation. A saved key hint confirms storage only.
5. Verify two-way speech, interrupt, microphone mute, shared window, camera, a rejected action and an approved test note. Confirm stopping the visual input leaves audio working. End the call. Verify exactly one final receipt and compare duration and delegated charges to provider usage. Repeat with a closed browser, lost network, revoked key, exhausted allowance and a worker restart. A missing final receipt must leave the reservation held. Resolve discrepancies before offering shared billing.
6. With two separate test projects, explicitly select each payer in turn. Confirm that an invalid or exhausted project ends the attempt without any usage on the other one. Have two test accounts compete for one remaining shared minute and confirm only one can reserve it. Keep shared billing off until the operator has verified server termination and provider usage with the actual project, network and build.
7. Test Chrome, Firefox and Safari on desktop and supported mobile browsers on real devices. Verify microphone and speaker routing, rotation, interrupt, low bandwidth, backgrounding, lock, browser Stop and device release. Record time to first audio, interruption delay and receipt delay without storing captions, SDP, credentials or media. Allow only capabilities verified on the target device. A browser may provide a screen but omit shared sound.

#### Operator configuration

Compose reads the following variables from the private release environment. Limit the file to the release operator. Never print resolved configuration. Kubernetes uses the optional `nix-calls` ConfigMap in the `nix` namespace, plus the optional `nix-calls` Secret for `openai-key` only. Values belong on the API workload. The last column lists the equivalent suffix for direct Core environment names beginning `Nix__Pets__Calls__`.

| Compose variable | Kubernetes key | Default | Core suffix |
| --- | --- | --- | --- |
| `NIX_CALLS_ENABLED` | `enabled` | false | `Enabled` |
| `NIX_CALLS_ALLOW_SHARED` | `allow-shared` | false | `AllowShared` |
| `NIX_CALLS_SHARED_KEY_VERIFIED` | `shared-key-verified` | false | `SharedKeyVerified` |
| `NIX_CALLS_MAX_MINUTES` | `max-minutes` | 30 per call | `MaxMinutes` |
| `NIX_CALLS_USER_MINUTES` | `user-minutes` | 60 shared minutes per caller per month | `UserMinutes` |
| `NIX_CALLS_INSTANCE_MINUTES` | `instance-minutes` | 600 shared minutes per instance per month | `InstanceMinutes` |
| `NIX_CALLS_OPENAI_KEY` | `openai-key` in Secret | unset | `OpenAiKey` |

Supply the shared key through approved secret handling. Keep it out of source, logs, browser configuration and build arguments. The shared option requires all three switches, a key and positive allowances. The verification switch records operator attestation. Reset it before changing projects, providers or network topology. Reload the API environment through the normal rollout process after configuration changes. Shared access is instance-wide, so isolate pilot accounts before turning it on.

Core reserves time before contacting the provider. Shared minute limits use the UTC calendar month. Personal reservations use the existing monthly AI budget and its time zone. A single attempt requests at most 60 minutes and needs at least 15 seconds of allowance. Unused startup reservations expire after 45 seconds. The controller attempts to end a live session after 18 seconds without browser contact. It also ends on deadline, detected cost exhaustion or a failed safety check. Status, interruption, tool receipts and termination stay on the original call. No automatic redial or transfer between projects occurs.

Check current provider pricing for voice, video and delegated actions before enabling calls. Reservations are estimates. Delayed events, network loss, rounding and in-flight requests can increase the final charge. Set spending controls with the provider and compare usage receipts.

#### Privacy and failure handling

- WebRTC carries voice and the explicitly selected visual source to OpenAI. The worker discards reflected audio and restricts the browser event channel to live captions and hangup. The service sends the companion's instructions, eligible personal memories and approved tool results. Workspace requests keep the originating note scope, browser and key. Read results require approval unless the caller has opted into automatic sharing. Protected or unverified results are withheld. A visual input or protected read keeps change review on. Plans, native sheet or canvas edits and apps can open the caller’s words in an editable chat draft for separate review. A draft copied to chat remains there after a call is discarded. Sending a chat request uses that companion’s chat provider and key. Screen frames may still inform the remainder of the session after sharing stops. Nix stores no ordinary call audio or video. The integration requests `store: false`. [OpenAI data controls](https://developers.openai.com/api/docs/guides/your-data) describe provider retention, including up to 30 days of default abuse monitoring with exceptions.
- Calls end before the user chooses what to save. Summary uses editable excerpts and workspace activity without another model request. Saved summaries and transcripts are private. A new note follows its selected destination's access. Discard drops the uncommitted captions and proposed memories, preserving previous memories, usage and completed actions. A fact must match the caller's own caption. Off skips memory. Ask requires individual selection. Always offers Undo after a save.
- The worker reports terminal usage over authenticated private HTTP. Core accepts only an unexpired ticket bound to the caller and call. An unconfirmed result holds the affected allowance until reconciliation or month rollover. Check provider usage and worker availability before an operator changes an allowance. Never recreate a failed call to recover its usage.
- To disable calls, set `NIX_CALLS_ENABLED=false` and apply the updated environment to every API replica. Active browser sessions close on their next status check. If the browser has already disappeared, the worker's contact timeout applies. Verify termination in the provider project and revoke the key there if required. Keep the database migration in place. Its reverse migration removes call keys, history and usage.
- Hands-free controls act on supported Nix workspace controls only. Screen sharing does not grant desktop control. In Settings → AI → Calls, review workspace access and approval preferences. Anyone near the microphone can answer a spoken challenge. Keep manual review enabled on shared devices.

### Off-host backups

[deploy/backup/production.md](backup/production.md) is the operator guide to the whole backup
system: what each backup contains and leaves out, how it is verified, health checks, restore and
disaster recovery, credentials and troubleshooting. This section covers setup.

`deploy/compose/offsite.sh` copies verified backup directories to an encrypted restic repository
on Cloudflare R2, using the pinned restic image in a hardened container (read-only root, no
capabilities beyond reading files, private tmpfs cache, default bridge network only). It pushes
only directories that pass `backup.sh --check`, runs `restic check` after each push and prints the
snapshot id. Credentials live only in `~/nix-production/backup.env` (`NIX_BACKUP_OFFSITE_ENV`
selects another path), which reaches restic through `--env-file`; the scripts never source,
print or copy it, and refuse it unless it is owned by the operator and mode 600.

Setup once. Create the credentials file with exactly restic's variables, then initialize the
repository (`init` refuses an existing one). Keep `RESTIC_PASSWORD` in a password manager: without
it no snapshot can be restored, and it must never be regenerated.

```sh
install -m 600 /dev/null ~/nix-production/backup.env
# edit it: RESTIC_REPOSITORY=s3:https://<account>.r2.cloudflarestorage.com/<bucket>/<prefix>,
# RESTIC_PASSWORD, AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY, AWS_DEFAULT_REGION=auto
bash deploy/compose/offsite.sh init
```

Per release this is automatic: `release.sh` pushes the release backup tagged `kind=release` and
`sha=<sha>` before `deploy.sh`. Set `NIX_OFFSITE_REQUIRED=0` in `release.conf` only while the
repository is unavailable; the release then warns and continues.

Nightly, `deploy/compose/nightly.sh` holds the release lock, runs `backup.sh --nightly` (a verified
`~/nix-backups/nightly-<UTC stamp>` with the same contents), pushes it tagged `kind=nightly`, runs
`offsite.sh forget` (release snapshots keep the last 10; nightly ones keep 7 daily, 4 weekly and
6 monthly; each kind is its own group, then pruned) and deletes local `nightly-*` directories
older than 7 days. It never deletes `pre-*` directories, and `prune.sh` never deletes `nightly-*`.
A failed step is logged to the journal by name, stops the later steps and exits nonzero. Install
the systemd user timer (02:30 local, persistent, up to 10 minutes random delay) from the release
checkout. The service runs a copy of the scripts so a pruned checkout cannot break it; every
successful `release.sh` refreshes that copy, so it follows the deployed release:

```sh
install -d -m 700 ~/nix-production/backup-tools ~/.config/systemd/user
install -m 700 deploy/compose/{state,backup,offsite,nightly}.sh ~/nix-production/backup-tools/
install -m 644 deploy/compose/systemd/nix-backup-nightly.service deploy/compose/systemd/nix-backup-nightly.timer ~/.config/systemd/user/
sudo loginctl enable-linger "$USER"   # run user timers without a login session
systemctl --user daemon-reload
systemctl --user enable --now nix-backup-nightly.timer
systemctl --user start nix-backup-nightly.service   # first run now; then check the journal
journalctl --user -u nix-backup-nightly.service --since today
```

Two host prerequisites are easy to miss. The systemd user manager keeps the groups it started
with, so if the operator was added to `docker` after it started, the timer cannot reach Docker
even though SSH sessions can; `nightly.sh` says so and names the fix
(`sudo systemctl restart user@$(id -u).service`, or a reboot). And a user journal kept only in
`/run` loses each night's log at reboot; keep it on disk with
`sudo mkdir -p /var/log/journal && sudo systemd-tmpfiles --create --prefix /var/log/journal && sudo journalctl --flush`.

Every complete nightly run rewrites `~/nix-production/last-nightly-success` (override with
`NIX_NIGHTLY_MARKER` in `release.conf`). `release.sh` reads it in its plan and warns, without
stopping, when no nightly has succeeded or the last success is older than
`NIX_NIGHTLY_MAX_AGE_HOURS` (default 36), so a silently failing timer surfaces at the next release.

Backup status lives in the database. Each nightly run records a local and an off-host row in
`backup_runs` (timestamps, the local size, the restic snapshot id, and on failure a fixed phrase
with an exit code, never tool output), written through `nix_record_backup_run` as the `nix_backup`
role, which also drops runs that started more than six months before the one being recorded. That role cannot log in; the backup jobs already run as the Postgres superuser and
`SET ROLE` to it, so there is no new secret. `deploy/seed/seed.sql` creates the role (k3s runs it on
every deploy), and Compose `deploy.sh` creates it idempotently before migrating; never run
`seed.sql` on a Compose production host, because it resets role passwords. On an existing
development volume, re-run `deploy/seed/seed.sh` once. Operators read the rows in Settings, on the
Backups tab, which warns when a step has not succeeded in 26 hours. The Backups tab appears only for
principals listed in `Nix:Sites:Operators` (`Nix__Sites__Operators__0=<principal-id>`); with the list
empty nobody sees it, tenant administrators included. Only the nightly run is recorded, not the
`pre-<sha>` release backups.

Inspect with `offsite.sh snapshots`, and sample stored data periodically with
`offsite.sh check --read-data-subset=5%`. To restore, extract a snapshot into an empty directory,
verify it, then follow the same isolated restore steps as for a local backup (roles, then the dump,
into a throwaway `--network none` container)
before touching production:

```sh
bash deploy/compose/offsite.sh snapshots
bash deploy/compose/offsite.sh restore <snapshot-id> /absolute/empty/restore-dir
bash deploy/compose/backup.sh --check /absolute/empty/restore-dir/backup/<pre-sha-or-nightly-stamp>
```

`release.sh` passes `NIX_DEPLOY_ENV`, `NIXCTL_PROFILE`, `NIX_SMOKE_WORKSPACE`,
`NIX_BACKUP_REFERENCE` and the image tags to `deploy/compose/deploy.sh`. Run `deploy.sh`
directly only to recover from a failed release, with those variables exported by hand. A manual run looks like this:

```sh
export NIX_DEPLOY_ENV=/absolute/private/production.env
export NIXCTL_PROFILE=production
export NIX_SMOKE_WORKSPACE=<dedicated-workspace-uuid>
bash deploy/compose/backup.sh <release-sha>
export NIX_BACKUP_REFERENCE="$HOME/nix-backups/pre-<release-sha>"
bash deploy/compose/deploy.sh
```

OpenSearch and its indexer are retired; Core search uses PostgreSQL. Stop any old
containers by hand; the `nix-opensearch-data` volume is kept for recovery.
Remove obsolete `NIX_OPENSEARCH_*` and `NIX_SEARCH_OPENSEARCH_*` variables from the
private environment when convenient.
Kubernetes retirement also retains existing PVCs.

Grafana, Alloy, Loki and the Alloy-only Docker socket proxy are retired. Stop any old
containers by hand; their log and dashboard volumes are kept for recovery. Remove obsolete
`NIX_GRAFANA_*`, `NIX_ALLOY_*` and `NIX_LOKI_*` variables from the private environment when
convenient. Application logs remain available through `docker compose logs`; no collector or
Grafana administrator password is required. Kubernetes retirement removes collector access and
workloads while retaining logging PVCs.

The speech feature is retired. Remove `COMPOSE_PROFILES=speech` and obsolete `NIX_SPEECH_*`
and speech broker variables from the private environment when convenient. The release script
does not stop an old speech container; stop it by hand. Existing
recordings, transcription records and model volumes are retained. The Core migration cancels
unfinished transcription jobs and retires their pending outbox commands after all writers stop.
It does not prune containers or volumes.

The script validates configuration, pulls or checks the release images, checks verification
credentials and confirms the profile URL matches the deployed public origin, previews drift, stops
application writers, checks storage, runs Core, template and document migrations, then starts
the API with its bundled web app and the Node host. The broker was removed (jobs are
`worker_job` rows); the script removes its old container and the retired worker containers once.
The preview blocks recreation of PostgreSQL or Versity. The installer stops retired web and
browser services and keeps their volumes. Allow a maintenance window. The script leaves
user data and unrelated stacks alone. Schema rollback is a separate operator decision.
Any failure exits nonzero. Migration failures leave writers stopped for inspection. Once startup
has begun, a later failure may leave some services running; inspect state before resuming.

A release succeeds only after the smoke runner imports a TXT document through Core's import job,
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

### Installed web clients

The service worker keeps the application document and its startup assets together
for offline use (ADR-0053). Online clients check for a new build on startup, on
returning to a tab, on reconnect, after a failed chunk load and every five minutes
while visible. Once the new shell passes its install checks, the app saves pending
work and activates the update. Each workspace tab reloads its current URL when
visible and online, after its own pending edits sync. A tab with an unsaved draft
waits until the draft is saved or discarded.

Clients that still use the old update button switch to the verified shell on their
next navigation after installation. Existing tabs keep running until then. Changes
to the cached document and its CSP take effect when a tab loads the new shell.

`NIX_OBJECT_STORE_BUCKET` must not be `w`, `workspaces` or `launch`. The worker
answers those paths with the application shell, so capability URLs under them
would never reach the object store.

Never restore a document body backup in place under its existing `docId`.
Browsers reconcile their local copies with the live document, and a rewound
document would receive the removed content back (ADR-0053).

## Troubleshooting and rollback

Always use the same project name, env file and release manifest. Example:

```sh
docker compose -p nix --env-file "$NIX_DEPLOY_ENV" -f deploy/compose.prod.yml ps
docker compose -p nix --env-file "$NIX_DEPLOY_ENV" -f deploy/compose.prod.yml logs --since 10m nix-api nix-node
```

The API process runs import and export jobs. Redact credentials, capability queries and
document data before sharing logs. Use `nixctl` or MCP for product state. A durable job can
still retry while the service is healthy. Inspect failure codes and operation IDs.

The 2026-09-05 incident was `export_upload_failed` with a malformed HTTP/1 response containing
HTTP/2 frame bytes. The Go transfer transport inherited `h2` ALPN while disabling its HTTP/2
handler. Commit `77ef824a` aligns ALPN with HTTP/1.1; a TLS-server regression covers both upload
and download. Do not work around transfer failures by disabling TLS verification or widening
capability origins. Run the release smoke checks to exercise the current worker transport.

For an application rollback with compatible schemas, select the prior committed checkout and
restore its recorded image matrix/configuration, then use the same release checks. Never rerun an
older document migrator against a newer schema without verifying support. For incompatible schema
changes, stop writers and use the tested database/object backup recovery procedure; image rollback
alone cannot reverse a migration. Retain both releases and backups until functional checks pass.

### Drift and clean-up

Compose recreates any service whose effective configuration differs from its running container,
including configuration once supplied by an old checkout or override. Before the first `up`, the
release runs `deploy/compose/drift.sh`, which warns when the running project's
`com.docker.compose.project.config_files` label names other files, lists the services Compose
will recreate or create, and exits 3 if `postgres` or `nix-versitygw` would be recreated. It also lists retained
services absent from the current manifest; `deploy.sh` stops the explicitly retired services
without deleting their volumes. Nothing has changed at that point. Compare the effective configuration with the running
containers; set `NIX_ALLOW_INFRA_RECREATE=1` only once the restart is understood and backed up.
Run the preview on its own with the release's Compose command:

```sh
bash deploy/compose/drift.sh docker compose -p nix --env-file "$NIX_DEPLOY_ENV" -f "$PWD/deploy/compose.prod.yml"
```

`bash deploy/compose/prune.sh` lists `~/nix-release-*` checkouts and `~/nix-backups/pre-*`
backups it would delete; add `--apply` to delete them. It keeps the running release (the
`nix-api` image tag), the one before it, anything newer, any checkout a container was created
from, and backups of those releases. It deletes nothing if the running tag has no checkout, and
never touches volumes, symbolic links, `~/nix-production` or the `nightly-*` backups that
`nightly.sh` manages. Order is directory modification
time, so review the dry run first.

`nix-api` has no Compose health check: the chiseled image contains only `dotnet`, with no shell,
`wget` or `curl`. Its liveness route is `/healthz` on port 8080, reachable only on the private
network. Use `nixctl health --api-url <origin> --check-web --check-session` on the public origin.
