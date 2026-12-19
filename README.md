# Nix (nixsites): a workspace for people and their AI agents

[![Release](https://img.shields.io/github/v/release/sianachi/nixsites?label=release)](https://github.com/sianachi/nixsites/releases/latest)
[![Licence](https://img.shields.io/github/license/sianachi/nixsites?label=licence)](LICENSE)
[![GitHub stars](https://img.shields.io/github/stars/sianachi/nixsites)](https://github.com/sianachi/nixsites)
[![CI backend](https://github.com/sianachi/nixsites/actions/workflows/ci-backend.yml/badge.svg)](https://github.com/sianachi/nixsites/actions/workflows/ci-backend.yml)
[![CI frontend](https://github.com/sianachi/nixsites/actions/workflows/ci-frontend.yml/badge.svg)](https://github.com/sianachi/nixsites/actions/workflows/ci-frontend.yml)
[![Container image](https://img.shields.io/badge/ghcr.io-sianachi%2Fnix-2496ED?logo=docker&logoColor=white)](https://github.com/sianachi/nixsites/packages)

If Nix is useful to you, [star the repository](https://github.com/sianachi/nixsites) so other people
can find it.

Nix ([nixsites](https://github.com/sianachi/nixsites)) is a free, open-source workspace you run on
your own machine or server, where people and their AI agents work together: notes, tasks, habits,
calendars, spreadsheets, files and automations in one place.

Every workspace has an AI companion that can do anything you can do and asks before it changes
anything. Your own agents reach the same workspace through `nixctl` and its MCP server, under the
same permissions. Nix syncs in real time, exports with no lock-in, and can publish any item, and
what is under it, as a static site.

**What's new in 0.8.** Nix signs people in itself, with passwords, passkeys and authenticator codes,
and the bundled Zitadel is gone (an install that used it must migrate when it upgrades). Background
jobs run inside Core, so the installer needs no message broker. Companions run on your own Claude or
OpenRouter key, each with its own model, usage and monthly limit, and you can have several. Other new
things: message threads, automations with event triggers, a calendar agenda across workspaces, a Graph view,
imports from many more formats, page setup for exports and an install without Docker.
[CHANGELOG.md](CHANGELOG.md) lists everything, including the
breaking changes.

**[Live demo and docs](https://nix.nixsites.com/).** That site is itself a Nix workspace, published
as a static site.

## Install

Read [deploy/install.sh](deploy/install.sh) before you pipe it to a shell. It needs Docker with
the Compose plugin, `curl`, `openssl`, `jq`, and at least 1 GB of memory for Docker.

```sh
curl -fsSL https://raw.githubusercontent.com/sianachi/nixsites/main/deploy/install.sh | bash
```

Open the setup link the script prints in Chrome or Firefox and create the first account. Safari does not resolve `.localhost` names: add `127.0.0.1 nix.localhost` to
`/etc/hosts` first. A public hostname, Kubernetes and backups are in [Run it for real](#run-it-for-real).

The line installs the latest release, with the copy of the installer that shipped in that release.
Releases up to 0.7.0 bundle Zitadel for sign-in: they print an administrator password where this
page says setup code, want about 8 GB of memory, and a public install also needs `auth.<host>`.
To install a commit of `main` instead, pass it as the version:

```sh
curl -fsSL https://raw.githubusercontent.com/sianachi/nixsites/main/deploy/install.sh \
  | bash -s -- --version "$(git ls-remote https://github.com/sianachi/nixsites main | cut -f1)"
```

Demo recording:

https://github.com/user-attachments/assets/45a8a3df-a709-4c86-b762-895fcc0fffa5

## What it does

- **One tree, many views.** A body (note, canvas, spreadsheet or artifact) is separate from how its
  children are shown: list, board, calendar, timeline, gallery, spreadsheet, chart, checklist, matrix,
  outline, properties, graph, form, smart list, drive, chat, habit tracker and custom views.
- **Structure you shape yourself.** Property schemas, formulas, rollups, templates and automations,
  plus a companion that builds structure on request, with every plan previewed before it runs.
- **Real-time editing.** CRDT-synced notes with presence, comments, suggestions, version history and
  password-locked subtrees and workspaces.
- **Quiet reminders and sync.** Due tasks and habits arrive as push notifications; Google and Outlook
  calendars sync both ways with a visible log, and automations can start on a date, a property change
  or new content.
- **Safe by construction.** Permissions are enforced by Postgres row-level security, and the web app,
  CLI and MCP server share one authorisation path.
- **No lock-in.** Lossless `.nix` archives, plus PDF, DOCX and Markdown export with page setup. Import
  takes Markdown, DOCX, PDF, HTML, RTF, ODT, EPUB, CSV, TSV, JSON, Jupyter notebooks, OPML, text and
  code files, and Obsidian vaults.
- **Scriptable.** `nixctl` is a JSON CLI, and `nixctl mcp` exposes the workspace to AI tools, over
  stdio or as a remote server with OAuth sign-in for hosted connectors.
- **HTTP API.** The same workspace is a REST API. Create a personal access token, exchange it at
  `POST /public/v1/auth/token`, and call `/api/v1`. Start with [the API guide](docs/site/nix-docs/markdown/api/index.md);
  the contract is [backend/openapi/nix-api.json](backend/openapi/nix-api.json).
- **Publish any item** and what is under it as a static site, or share a single note or file with a
  public link. The [live demo](https://nix.nixsites.com/) above is a published site.

The full list is in [docs/features.md](docs/features.md).

## Apps

| App | Runs on | What it does |
| --- | --- | --- |
| Web (`apps/web`) | Any modern browser | The full app, installable as a PWA with a share target |
| `nixctl` (`apps/cli`) | Any machine with Node | A JSON CLI for scripts, and `nixctl mcp` for AI tools |

## How it compares

Nix is for a workspace you run yourself: structured views, and a copy of the data you can take with you.

| | Nix | Notion | Obsidian |
| --- | --- | --- | --- |
| Where it runs | Your machine or server, with Docker, Kubernetes or plain systemd services | Notion's hosted service | A folder of Markdown on your devices. Sync is [Obsidian Sync](https://obsidian.md/sync) or your own |
| Licence | [AGPL-3.0](LICENSE), with [permissions](LICENSE-ADDITIONAL-PERMISSIONS.md) for your content and programs that use Nix | Proprietary | Proprietary. Free for personal use |
| Shape | One item tree: lists, boards, calendars, sheets, habits and the rest | Pages and databases | Notes, plus a large plugin ecosystem |
| Editing together | Real-time CRDT editing, with presence, for a small group | Real-time collaboration | Files synced between devices |
| Leaving | Lossless `.nix` archives, plus PDF, DOCX and Markdown. An Obsidian vault can be imported | Markdown, HTML and CSV export | The notes are already files |
| Tools | [`nixctl`](docs/features.md) and an MCP server. Publish a subtree as a static site | The Notion API, and Notion Sites | Plugins, and [Obsidian Publish](https://obsidian.md/publish) or your own site |

[Anytype](https://anytype.io/) and [AFFiNE](https://affine.pro/) are the other projects people try for
this. Anytype is local-first: the sync protocol is open source and a self-hosted node is
[documented](https://tech.anytype.io/how-to/self-hosting), and the apps are source-available.
AFFiNE is a self-hostable workspace of documents and a whiteboard. Nix keeps tasks, habits, journal,
files and calendar in that same tree, and adds the CLI, the MCP server and static-site
publishing above.

## Run it for real

The short path is [Install](#install). This section is what the script runs, a public hostname,
and what to back up.

A fresh Compose install runs four containers after setup. PostgreSQL holds the database, the
.NET 10 API serves the web app and runs background jobs, and the Node host runs collaboration
and Companion. The bundled Versity gateway stores files in a persistent Docker volume and speaks
S3. The .NET public listener streams signed S3 requests to Versity on the app hostname.
No cloud account is required.

For three running containers, configure external S3 or set `NIX_STORAGE_PROVIDER=local` on
first install to use filesystem volumes. Upgrades retain the saved provider. Remote MCP, the
anonymous Sites server and a managed tunnel each add one container when enabled. The local CLI
and stdio MCP work without a remote MCP service. See the
[deployment guide](deploy/README.md) for upgrades, service counts and storage migration.

Allow at least 1 GB of Docker memory to start. Give larger installations more room for concurrent
users, imports, exports and embedding work.

The same line with a public origin is a real install, using the images at `ghcr.io/sianachi/nix`:

```sh
curl -fsSL https://raw.githubusercontent.com/sianachi/nixsites/main/deploy/install.sh | bash -s -- https://nix.example.org
```

Point `nix.example.org` at the machine and leave ports 80 and 443 free. One hostname is enough:
Nix signs people in itself.

Keep `~/nix/nix.env`, `core-access-token.pem`, certificate files, the database and all Nix volumes
together. See the [offline recovery guide](deploy/backup/production.md) before your first upgrade.
The installer prints a setup link for the first administrator. Add other people from the People page in the settings: each gets a one-time link, valid
for an hour, to set a password or a passkey, and the same page issues a new link when someone is
locked out. An install that still uses the earlier bundled Zitadel must move
off it with release 0.8.1 before it upgrades (see [docs/install.md](docs/install.md#moving-off-zitadel)).

Flags, what the installer starts, upgrades, Kubernetes and image tags are in
[docs/install.md](docs/install.md).

### Without Docker

On one Ubuntu 24.04 machine, [deploy/bare/install.sh](deploy/bare/install.sh) installs Nix as
systemd services. PostgreSQL and pgvector come from `apt`. The API serves the web bundle from the
release and listens on the public origin. Read the script first because it runs as root.

```sh
curl -fsSL https://raw.githubusercontent.com/sianachi/nixsites/main/deploy/bare/install.sh \
  | sudo bash -s -- https://nix.example.org
```

The remote MCP server and sites are not part of this install. What lands
where, backup and upgrades are in
[Without Docker](docs/install.md#without-docker).

## Run it locally

You need [Docker](https://docs.docker.com/get-docker/) and [mise](https://mise.jdx.dev/).

```sh
git clone https://github.com/sianachi/nixsites.git && cd nixsites
mise install                       # Node, pnpm and .NET at the pinned versions
pnpm install --frozen-lockfile
pnpm dev                           # infrastructure, database, then every service
```

Open <http://localhost:5173> and sign in as `dev@nix.localhost` with `nix-dev-password`, an account
the dev stack seeds (`deploy/seed/seed.sh`). These are local development credentials only.

`pnpm dev` is safe to re-run. Use `bash scripts/dev.sh --help` to start only some services, or
`--skip-stack` when the Docker infrastructure is already up. If a port is taken, see `.env.example`.

Development uses the bundled Versity gateway by default. Keep its `nix-dev_versity-data`
volume with the development database. For filesystem storage on a fresh stack, run
`NIX_STORAGE_PROVIDER=local pnpm dev`. The scripts remember the choice in `deploy/.dev-storage`,
which also holds the files for the filesystem option. Keep `NIX_DEV_STATE_DIR` paired with
the right Compose project and database. If you created an empty Postgres volume by hand,
select `NIX_STORAGE_PROVIDER=s3` or `local` explicitly on first start. For an existing
database, restore the matching file store first.

Working in JetBrains Rider? `node --experimental-strip-types scripts/rider-run-configs.mts` writes
Run/Debug configurations for each service.

## Stack

ASP.NET Core 10 and Postgres 16 (row-level security, pgvector) · React 19, TypeScript, Tailwind v4 ·
Node 22 services (collaboration over WebSocket, companion, sites) · background jobs inside Core · sign-in built in (or OIDC).

```
apps/cli             nixctl and the MCP server
apps/collab          Collaboration service
apps/companion       Companion (Claude and OpenRouter)
apps/node-host       One process for collab, companion and the sites worker
apps/sites           Static site builder and server
apps/web             React app, installable as a PWA
backend/             Core API (ASP.NET) and the migrator
packages/            Shared libraries
deploy/              Compose, Kubernetes and plain-systemd installers, seed and backup scripts
```

## API

The REST API is a way to use Nix, with the web app, `nixctl`, and MCP. [The API guide](docs/site/nix-docs/markdown/api/index.md) covers tokens, the first request in curl, Python, and TypeScript, resources, errors, and limits. The browsable reference generated from the OpenAPI document is [docs/site/nix-docs/generated/reference.html](docs/site/nix-docs/generated/reference.html).

## Contributing

Start with [CONTRIBUTING.md](CONTRIBUTING.md): how to run Nix, check a change and open a pull
request. Issues labelled [good first issue](https://github.com/sianachi/nixsites/labels/good%20first%20issue)
are sized for a first change. [AGENTS.md](AGENTS.md) is the map of path-by-path rules for people and
for assistants; it links the focused guides.

Day-to-day commands are in [docs/development.md](docs/development.md). Before opening a PR, run
`./scripts/changed-path-checks.sh --working-tree` and then `./scripts/validate-changed.sh --working-tree`.
Generated OpenAPI and client code is never edited by hand.

## Licence

[AGPL-3.0-only](LICENSE), with [additional permissions](LICENSE-ADDITIONAL-PERMISSIONS.md)
for your content and programs that use Nix. Using Nix, including at work, asks nothing of
you; see [what AGPL means for you](docs/licensing.md). A commercial licence is also available.

## Star, or open an issue

If Nix is the workspace you wanted, [star the repository](https://github.com/sianachi/nixsites) so
other people can find it. A bug or an idea belongs in an
[issue](https://github.com/sianachi/nixsites/issues/new/choose).
