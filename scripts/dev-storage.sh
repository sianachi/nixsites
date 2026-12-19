#!/usr/bin/env bash
# Each dev process reads the same choice. Keep the previous Versity volume when present.
state="${NIX_DEV_STATE_DIR:-$repo_root/deploy}/.dev-storage"
if [[ -f $state/provider ]]; then
  provider=$(cat "$state/provider")
  if [[ -n ${NIX_STORAGE_PROVIDER:-} && $NIX_STORAGE_PROVIDER != "$provider" ]]; then
    echo "Migrate the existing $provider store first or use a different dev state directory and database." >&2
    exit 1
  fi
  NIX_STORAGE_PROVIDER=$provider
elif [[ -z ${NIX_STORAGE_PROVIDER:-} ]]; then
  if [[ -z ${NIX_OBJECT_STORE_ENDPOINT:-} && -z ${Nix__ObjectStorage__Endpoint:-} ]]; then
    volumes=$(docker volume ls --filter "label=com.docker.compose.project=${COMPOSE_PROJECT_NAME:-nix-dev}" --format '{{.Name}}')
    if grep -q '_nix-pg-data$' <<<"$volumes" && ! grep -q '_versity-data$' <<<"$volumes"; then
      echo "An existing dev database has no storage settings here. Restore .dev-storage or select NIX_STORAGE_PROVIDER explicitly for a new database." >&2
      exit 1
    fi
  fi
  NIX_STORAGE_PROVIDER=s3
fi
export NIX_STORAGE_PROVIDER
case $NIX_STORAGE_PROVIDER in
  local)
    export NIX_STORAGE_PATH="$state/private" NIX_PUBLICATION_PATH="$state/published"
    if [[ ! -f $state/provider ]]; then
      (umask 077; mkdir -p "$state")
      (set -C; umask 077; openssl rand -hex 16 > "$state/id")
      for kind in private published; do
        mkdir -m 700 "$state/$kind"
        printf '%s:%s\n' "$(cat "$state/id")" "$kind" > "$state/$kind/.nix-store"
      done
      mkdir "$NIX_PUBLICATION_PATH/objects"
    fi
    NIX_STORAGE_ID=$(cat "$state/id")
    [[ $NIX_STORAGE_ID =~ ^[a-f0-9]{32}$ ]] || { echo "Invalid local storage ID in $state" >&2; exit 1; }
    for kind in private published; do
      marker=$state/$kind/.nix-store
      [[ -f $marker && ! -L $marker && ! -L $state/$kind && $(cat "$marker") = "$NIX_STORAGE_ID:$kind" ]] ||
        { echo "Restore the matching $kind store from $state" >&2; exit 1; }
    done
    export NIX_STORAGE_ID
    export NIX_SITES_OBJECT_PATH="$NIX_PUBLICATION_PATH/objects"
    export NIX_SITES_OBJECT_ORIGINS="${NIX_WEB_ORIGIN:-http://localhost:${NIX_WEB_PORT:-5173}}"
    ;;
  s3)
    export NIX_OBJECT_STORE_ENDPOINT="${NIX_OBJECT_STORE_ENDPOINT:-${Nix__ObjectStorage__Endpoint:-http://localhost:${VERSITY_PORT:-7070}}}"
    export NIX_SITES_OBJECT_ORIGINS="${NIX_SITES_OBJECT_ORIGINS:-$NIX_OBJECT_STORE_ENDPOINT}"
    export NIX_OBJECT_STORE_REGION="${NIX_OBJECT_STORE_REGION:-us-east-1}"
    export NIX_OBJECT_STORE_BUCKET="${NIX_OBJECT_STORE_BUCKET:-nix-worker-jobs}"
    export NIX_OBJECT_STORE_ACCESS_KEY="${NIX_OBJECT_STORE_ACCESS_KEY:-${VERSITY_ROOT_ACCESS_KEY:-nix-dev-access}}"
    export NIX_OBJECT_STORE_SECRET_KEY="${NIX_OBJECT_STORE_SECRET_KEY:-${VERSITY_ROOT_SECRET_KEY:-nix-dev-secret-key}}"
    mkdir -p "$state"
    ;;
  *) echo 'NIX_STORAGE_PROVIDER must be local or s3' >&2; exit 1 ;;
esac
if [[ ! -f $state/provider ]]; then printf '%s\n' "$NIX_STORAGE_PROVIDER" > "$state/provider"; fi
