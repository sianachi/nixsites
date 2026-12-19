#!/usr/bin/env bash
set -euo pipefail
repo_root=$(cd "$(dirname "$0")/.." && pwd)
fixture=$(mktemp -d)
trap 'rm -rf "$fixture"' EXIT
unset NIX_STORAGE_PROVIDER NIX_OBJECT_STORE_ENDPOINT Nix__ObjectStorage__Endpoint NIX_SITES_OBJECT_ORIGINS
docker() { [[ $1 = volume && $2 = ls ]]; echo "${volumes:-}"; }
select_storage() (
  NIX_DEV_STATE_DIR="$fixture/$1"
  source "$repo_root/scripts/dev-storage.sh"
  echo "$NIX_STORAGE_PROVIDER"
)
reject() {
  if select_storage "$1" >/dev/null 2>&1; then echo "Expected $1 to fail" >&2; exit 1; fi
}
test "$(select_storage fresh)" = s3
test ! -d "$fixture/fresh/.dev-storage/private"
NIX_STORAGE_PROVIDER=local reject fresh
test "$(NIX_STORAGE_PROVIDER=local select_storage filesystem)" = local
original=$(cat "$fixture/filesystem/.dev-storage/id")
volumes=nix-dev_versity-data
test "$(select_storage filesystem)" = local
test "$(cat "$fixture/filesystem/.dev-storage/id")" = "$original"
NIX_STORAGE_PROVIDER=s3 reject filesystem
test "$(select_storage legacy)" = s3
test ! -d "$fixture/legacy/.dev-storage/private"
volumes=nix-dev_nix-pg-data
reject missing
test "$(select_storage legacy)" = s3
echo wrong > "$fixture/filesystem/.dev-storage/private/.nix-store"
reject filesystem
NIX_OBJECT_STORE_ENDPOINT=https://objects.example.test
test "$(select_storage external)" = s3
echo 'Development storage selection passed.'
