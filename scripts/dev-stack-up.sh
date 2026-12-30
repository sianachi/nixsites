#!/usr/bin/env bash
# Bring up the whole local dev stack: infra, schema, seed data.
#
# The cold-start sequence described by the historical native docs/dev-signing-in.md
# note, as one command. Every step here is independently idempotent (seed.sh says so in its
# header comment; EF Core migrations
# no-op on an up-to-date schema; `docker compose up -d` no-ops on running
# containers), so this is safe to run before every "Full Stack" launch, not
# only on a cold machine.
#
# Usage: scripts/dev-stack-up.sh
set -euo pipefail

repo_root="$(cd "$(dirname "$0")/.." && pwd)"
cd "$repo_root"

# shellcheck source=scripts/dev-storage.sh
source "$repo_root/scripts/dev-storage.sh"
if [[ $NIX_STORAGE_PROVIDER = s3 && $NIX_OBJECT_STORE_ENDPOINT = "http://localhost:${VERSITY_PORT:-7070}" ]]; then
  docker compose -f deploy/compose.dev.yml --profile core --profile s3 up -d
  node --experimental-strip-types scripts/ensure-dev-object-store.mts
else
  docker compose -f deploy/compose.dev.yml --profile core up -d
fi
deploy/seed/seed.sh
scripts/dev-migrate.sh
scripts/fetch-embedding-model.sh   # companion retrieval's local model; full-text only without it
scripts/fetch-pdf-fonts.sh         # CJK fallback fonts for PDF exports; "?" without them
deploy/seed/seed.sh   # second pass: the schema exists now, seeds tenants and the dev@nix.localhost account

echo "dev-stack-up: sign in as dev@nix.localhost / nix-dev-password"
echo "dev-stack-up: start Core (scripts/dev-api.sh), the Node host with collaboration, the companion and the sites worker (scripts/dev-node.sh), the sites server (scripts/dev-sites-serve.sh), and web (pnpm --filter @nix/web dev)"
