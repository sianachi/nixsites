#!/usr/bin/env bash
# Run on the Compose host from the release checkout. Never deletes volumes or seeds users.
set -euo pipefail
root=$(cd "$(dirname "$0")/../.." && pwd)
: "${NIX_DEPLOY_ENV:?absolute path to the private production env file}"
: "${NIXCTL_PROFILE:?authenticated nixctl profile for release verification}"
: "${NIX_SMOKE_WORKSPACE:?dedicated workspace for disposable smoke-test items}"
: "${NIX_BACKUP_REFERENCE:?absolute path to the backup directory made by deploy/compose/backup.sh}"
case "$NIX_BACKUP_REFERENCE" in /*) ;; *) echo 'NIX_BACKUP_REFERENCE must be an absolute backup directory path' >&2; exit 2;; esac
bash "$root/deploy/compose/backup.sh" --check "$NIX_BACKUP_REFERENCE"
case "$NIX_DEPLOY_ENV" in /*) ;; *) echo 'NIX_DEPLOY_ENV must be absolute' >&2; exit 2;; esac
die() { echo "deploy: $*" >&2; exit 2; }
# shellcheck source=deploy/compose/state.sh
source "$root/deploy/compose/state.sh"
nix_deployment_state "$NIX_DEPLOY_ENV" production
# The release every container reports in Settings > About; the commit is each service's image tag.
NIX_RELEASE_VERSION=$(sed -n 's/^  "version": "\(.*\)",$/\1/p' "$root/package.json")
export NIX_RELEASE_VERSION
compose=(docker compose -p "$NIX_COMPOSE_PROJECT" --env-file "$NIX_DEPLOY_ENV" -f "$root/deploy/compose.prod.yml")
# Validate without printing interpolated credentials.
"${compose[@]}" config --quiet
release_config=$("${compose[@]}" --profile maintenance config --format json | python3 -c '
import json, sys
s = json.load(sys.stdin)["services"]
if not s["nix-collab-migrate"]["environment"].get("NIX_COLLAB_MIGRATOR_CONNECTION_STRING"):
    sys.exit("Set the separate collaboration migrator connection before deployment.")
registry, sep, tag = s["nix-api"]["image"].rpartition("/api:")
if not sep:
    sys.exit("Cannot derive the release-tools image from the nix-api image.")
print(s["nix-api"]["environment"]["Nix__Bff__PublicOrigin"])
print(registry + "/release-tools:" + tag)
print(s["nix-api"]["environment"].get("Nix__Sites__Domain") or "")')
{ read -r NIX_SMOKE_ORIGIN; read -r release_tools_image; read -r sites_domain || true; } <<< "$release_config"
# Fresh installs only: NIX_BOOTSTRAP_IDENTITY=true runs nix-identity-bootstrap after the migrator,
# creating the tenant and its identity providers from the env file's NIX_BOOTSTRAP_* and NIX_OIDC_*
# values (deploy/seed/bootstrap_identity.sql). Checked here, before any writer stops.
bootstrap_identity=${NIX_BOOTSTRAP_IDENTITY:-false}
case "$bootstrap_identity" in
  true)
    "${compose[@]}" --profile bootstrap config --format json | python3 -c '
import json, sys
e = json.load(sys.stdin)["services"]["nix-identity-bootstrap"]["environment"]
missing = [k for k in ("NIX_BOOTSTRAP_TENANT_NAME", "NIX_BOOTSTRAP_OIDC_PROJECT_ID") if not (e.get(k) or "").strip()]
if missing:
    sys.exit("NIX_BOOTSTRAP_IDENTITY=true needs " + ", ".join(missing) + " in the env file.")' ;;
  false) ;;
  *) echo 'NIX_BOOTSTRAP_IDENTITY must be true or false' >&2; exit 2 ;;
esac
# Profile services roll with the release when Compose enables them. Sites can also be enabled
# by NIX_SITES_DOMAIN.
optional_services=()
active_services=$("${compose[@]}" config --services)
if [ -n "$sites_domain" ] || grep -qx nix-sites-serve <<< "$active_services"; then
  optional_services=(nix-sites-serve)
fi
for service in nix-mcp cloudflared; do
  if grep -qx "$service" <<< "$active_services"; then optional_services+=("$service"); fi
done
export NIX_SMOKE_ORIGIN
# Smoke checks run from the release-tools image at the release tag; the host needs no Node.
nixctl_config=${NIXCTL_CONFIG:-${XDG_CONFIG_HOME:-$HOME/.config}/nixctl/config.json}
case "$release_tools_image" in
  localhost/*) docker image inspect "$release_tools_image" >/dev/null ;;
  *) docker pull --quiet "$release_tools_image" >/dev/null ;;
esac
smoke() {
  docker run --rm --user "$(id -u):$(id -g)" -v "$nixctl_config:/config/nixctl/config.json:ro" \
    -e NIXCTL_PROFILE -e NIX_SMOKE_WORKSPACE -e NIX_SMOKE_ORIGIN "$release_tools_image" smoke "$@"
}
# No working sign-in for the release check: print a link to approve in a browser. The profile
# folder is mounted writable only for this, and a refused or expired link leaves preflight to
# report why.
mkdir -p "$(dirname "$nixctl_config")"
nixctl() {
  docker run --rm --user "$(id -u):$(id -g)" -v "$(dirname "$nixctl_config"):/config/nixctl" \
    "$release_tools_image" nixctl --profile "$NIXCTL_PROFILE" "$@"
}
if ! nixctl auth status >/dev/null 2>&1; then
  echo "The release check is not signed in. Open the link below and approve it (10 minutes):" >&2
  nixctl auth login --api-url "$NIX_SMOKE_ORIGIN" --no-browser >/dev/null || true
fi
[ -f "$nixctl_config" ] || { echo "nixctl profile file not found: $nixctl_config" >&2; exit 2; }
smoke --preflight
# Fetch release images before writers stop, so the maintenance window excludes the download.
# Host-built images (NIX_IMAGE_REGISTRY=localhost/nix) must already exist locally.
release_services=(nix-migrate nix-api nix-collab-migrate nix-node ${optional_services[@]+"${optional_services[@]}"})
while IFS= read -r image; do
  case "$image" in
    localhost/*) docker image inspect "$image" >/dev/null ;;
    *) docker pull --quiet "$image" >/dev/null ;;
  esac
done < <("${compose[@]}" --profile maintenance config --images "${release_services[@]}" | sort -u)
# Preview drift before anything is recreated; refuses recreating stateful infrastructure.
bash "$root/deploy/compose/drift.sh" "${compose[@]}"
# Keep the resolved legacy provider and optional service settings alongside the private
# configuration for operator Compose commands. Never rewrite the operator's secrets file.
(umask 077; nix_write_state > "$NIX_DEPLOY_ENV.runtime.next")
mv "$NIX_DEPLOY_ENV.runtime.next" "$NIX_DEPLOY_ENV.runtime"
"${compose[@]}" --profile maintenance run --rm --no-deps nix-api-init
# Stop retired services from an older manifest without removing their volumes.
for service in nix-speech-worker nix-indexer nix-opensearch grafana alloy loki docker-socket-proxy; do
  retired=$(docker ps -q --filter "label=com.docker.compose.project=$NIX_COMPOSE_PROJECT" --filter "label=com.docker.compose.service=$service")
  if [ -n "$retired" ]; then
    while IFS= read -r container; do docker stop "$container"; done <<< "$retired"
  fi
done
# Stop writers before the infrastructure `up`, and keep them stopped while document/schema
# migrations run. Failure leaves writers stopped for inspection.
"${compose[@]}" stop nix-api nix-node ${optional_services[@]+"${optional_services[@]}"}
nix_stop_retired
"${compose[@]}" up -d --wait --wait-timeout 180 postgres
if [[ $NIX_BUNDLED_VERSITY = true ]]; then
  nix_start_versity false "${compose[@]}"
fi
nix_report_retired_work "${compose[@]}"
# One-time cleanup of services an earlier release ran: the RabbitMQ broker and the five worker
# processes that now run inside Core. Containers only; volumes stay (the old nix-rabbitmq-data
# volume can be removed by hand with `docker volume rm nix-rabbitmq-data` once nothing needs a rollback).
# nix-collab, nix-companion and nix-sites-worker are now one nix-node service (the companion
# data volume carries over).
# Containers are removed by label because these services are no longer in the manifest, which
# `docker compose rm` rejects as an unknown service.
for service in rabbitmq nix-import-worker nix-export-worker nix-plugin-worker nix-calendar-worker nix-notify-worker nix-collab nix-companion nix-sites-worker; do
  old=$(docker ps -aq --filter "label=com.docker.compose.project=$NIX_COMPOSE_PROJECT" --filter "label=com.docker.compose.service=$service")
  if [ -n "$old" ]; then
    while IFS= read -r container; do docker rm -f "$container"; done <<< "$old"
  fi
done
# The BackupRuns migration grants to the nix_backup role, which migrations cannot create. Create
# it here, idempotently, with the attributes seed.sql gives it; never run deploy/seed/seed.sql on production (it resets role passwords).
"${compose[@]}" exec -T postgres psql -X -v ON_ERROR_STOP=1 -U postgres -d postgres -c "DO \$\$BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='nix_backup') THEN CREATE ROLE nix_backup NOLOGIN NOINHERIT; END IF; ALTER ROLE nix_backup NOLOGIN NOINHERIT NOBYPASSRLS NOSUPERUSER NOCREATEDB NOCREATEROLE; END\$\$"
"${compose[@]}" --profile maintenance run --rm --no-deps nix-migrate
if [ "$bootstrap_identity" = true ]; then
  "${compose[@]}" --profile bootstrap run --rm --no-deps nix-identity-bootstrap
fi
"${compose[@]}" --profile maintenance run --rm --no-deps nix-template-presets
"${compose[@]}" --profile maintenance run --rm --no-deps nix-collab-migrate
"${compose[@]}" up -d --no-deps --wait --wait-timeout 180 nix-api nix-node
if (( ${#optional_services[@]} )); then
  "${compose[@]}" up -d --no-deps --wait --wait-timeout 180 "${optional_services[@]}"
fi
nix_verify_baseline "${compose[@]}"
smoke
echo 'Compose release passed import/export verification. Complete browser checks in the runbook.'
