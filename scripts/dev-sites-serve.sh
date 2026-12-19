#!/usr/bin/env bash
# Starts the anonymous sites server (apps/sites) for local development. A site is reachable at
# http://<slug>.sites.localhost:8400 (curl, Chrome and Firefox resolve *.localhost; if yours does
# not, use `curl --resolve <slug>.sites.localhost:8400:127.0.0.1`).
#
# Local mode reads only published files. For development S3 uses the dev keys. Production uses a read-only
# key scoped to the sites bucket.
#
# Usage: scripts/dev-sites-serve.sh
set -euo pipefail

repo_root="$(cd "$(dirname "$0")/.." && pwd)"
cd "$repo_root"

export NIX_SITES_SERVE_ADDRESS="${NIX_SITES_SERVE_ADDRESS:-:8400}"
# shellcheck source=scripts/dev-storage.sh
source "$repo_root/scripts/dev-storage.sh"
if [[ $NIX_STORAGE_PROVIDER = s3 ]]; then
  export NIX_SITES_S3_ENDPOINT="${NIX_SITES_S3_ENDPOINT:-$NIX_OBJECT_STORE_ENDPOINT}"
  export NIX_SITES_S3_REGION="${NIX_SITES_S3_REGION:-$NIX_OBJECT_STORE_REGION}"
  export NIX_SITES_S3_BUCKET="${NIX_SITES_S3_BUCKET:-nix-sites}"
  export NIX_SITES_S3_ACCESS_KEY="${NIX_SITES_S3_ACCESS_KEY:-$NIX_OBJECT_STORE_ACCESS_KEY}"
  export NIX_SITES_S3_SECRET_KEY="${NIX_SITES_S3_SECRET_KEY:-$NIX_OBJECT_STORE_SECRET_KEY}"
fi
export NIX_SITES_ALLOWED_SUFFIX="${NIX_SITES_ALLOWED_SUFFIX:-sites.localhost}"

exec pnpm --filter @nix/sites dev:serve
