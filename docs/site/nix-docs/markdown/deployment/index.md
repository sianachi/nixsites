# Deployment

# Deployment

Nix is designed to run on hardware you control. One command installs it on a machine with Docker, or into a Kubernetes cluster: see [Install in one line](nix://item/01a16030-a2fa-76fd-bef3-cb99a1a146d0). Both paths run the same container images, which CI builds for every commit on `main` and publishes to the GitHub Container Registry for `linux/amd64` and `linux/arm64`:

- **Docker Compose** on one machine. This is the default target, with a one-command release script that backs up, migrates and smoke-tests.
- **Kubernetes**, with Sites and remote MCP as options. The manifests default to a small k3s cluster behind Cloudflare and take a few settings for any other cluster.

Start with the architecture, then pick a path.

## How the pieces fit

```mermaid
%% diagram
flowchart TB
  Browser[Web app] --> Core[Core: web app, API and background jobs]
  CLI[nixctl] --> Core
  Agents[AI clients over MCP] --> Core
  Core --> Node[Node service: collaboration, AI pets, sites worker]
  Core --> MCP[MCP service, optional]
  Core --> PG[(PostgreSQL)]
  Node --> PG
  Node --> Core
  MCP --> Core
  Core --> Store[(File storage)]
```

- **Core** (ASP.NET Core) serves the web app, is the public entry point and is the only permission authority. It owns items, properties, views and sign-in, and it runs the background jobs: imports, exports, calendar sync, push delivery and indexing.
- **The Node service** runs collaboration, AI pets and, when Sites is enabled, the sites worker, as roles of one process. Collaboration stores document edits and history, and assembles imports and exports.
- **The MCP service** serves remote MCP at `/mcp` for AI clients. Every request carries its own token, and Core authorises each call. It is off until you turn it on.
- **PostgreSQL** holds all durable state, with row-level security, and runs full-text search.
- **The file store** holds file bytes: a bundled S3 gateway by default, or an external S3 store or filesystem volumes. Browsers reach it through short-lived signed links.
- **Sites**, when enabled, adds a separate serving process for published websites.

