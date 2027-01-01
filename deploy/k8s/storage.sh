#!/usr/bin/env bash
# Sourced by deploy.sh. Empty output means absent. A failed lookup must never initialize a store.
nix_resource() {
  kubectl -n nix get "$1" "$2" --ignore-not-found -o "${3:-name}"
}

nix_secret_field() {
  kubectl -n nix get secret "$1" -o "jsonpath={.data['$2']}" | base64 -d
}

nix_storage_config() {
  local installed provider endpoint origin key value writer_key writer_secret
  installed=$(nix_resource deployment nix-api)
  if [[ -n $installed ]]; then
    for key in data-postgres-0 nix-api-data-protection; do
      value=$(nix_resource pvc "$key")
      [[ -n $value ]] || { echo "Restore missing claim $key before upgrading." >&2; return 1; }
    done
  fi
  provider=$(nix_resource configmap nix-storage 'jsonpath={.data.provider}')
  if [[ -z $provider ]]; then
    value=$(nix_resource secret nix-object-store)
    if [[ -n $value ]]; then
      provider=s3
      # A pre-local release already has an S3 store, even if Versity is currently stopped.
      kubectl -n nix create configmap nix-storage --from-literal=provider=s3 >/dev/null
    else
      echo 'Missing storage configuration. Restore nix-storage or use create-secrets.sh on a fresh cluster.' >&2
      return 1
    fi
  fi
  if [[ -n ${NIX_STORAGE_PROVIDER:-} && $provider != "$NIX_STORAGE_PROVIDER" ]]; then
    echo 'A storage switch needs a verified offline migration and an updated nix-storage ConfigMap.' >&2
    return 1
  fi
  NIX_STORAGE_PROVIDER=$provider
  INITIALIZE_STORAGE=false BUNDLED_VERSITY=false OBJECT_BUCKET= SITES_BUCKET=nix-sites
  OBJECT_STORE_SECRET_VERSION= SITES_SECRET_VERSION=
  case "$provider" in
    local)
      value=$(nix_resource configmap nix-storage 'jsonpath={.data.id}')
      [[ $value =~ ^[0-9a-f]{32}$ ]] || { echo 'Restore the original nix-storage id.' >&2; return 1; }
      INITIALIZE_STORAGE=$(nix_resource configmap nix-storage 'jsonpath={.data.pending}')
      if [[ $INITIALIZE_STORAGE = true && -z $installed ]]; then
        # Keep reads separate from the condition so a kubectl error stops the rollout.
        value=$(nix_resource secret nix-object-store)
        [[ -z $value ]] || { echo 'Refusing to initialize local volumes over an existing bucket.' >&2; return 1; }
        for key in data-postgres-0 data-nix-versitygw-0; do
          value=$(nix_resource pvc "$key")
          [[ -z $value ]] || { echo "Restore the original storage settings for $key before deploying." >&2; return 1; }
        done
      elif [[ $INITIALIZE_STORAGE = false ]]; then
        for key in nix-storage nix-publication; do
          value=$(nix_resource pvc "$key")
          [[ -n $value ]] || { echo "Restore missing volume $key before upgrading." >&2; return 1; }
        done
      else
        echo 'Invalid or pending local storage on an existing installation.' >&2; return 1
      fi
      if [[ -n $installed ]]; then
        value=$(nix_resource deployment nix-api 'jsonpath={.spec.replicas}')
        [[ $value = 0 || $value = 1 ]] || { echo 'Local storage requires one API writer.' >&2; return 1; }
      fi ;;
    s3)
      for key in endpoint public-origin region bucket access-key secret-key; do
        value=$(kubectl -n nix get secret nix-object-store -o "jsonpath={.data['$key']}")
        [[ -n $value ]] || { echo "secret nix-object-store is missing $key" >&2; return 1; }
        case $key in
          access-key) writer_key=$value ;;
          secret-key) writer_secret=$value ;;
        esac
      done
      OBJECT_STORE_SECRET_VERSION=$(kubectl -n nix get secret nix-object-store -o jsonpath='{.metadata.resourceVersion}')
      [[ -n $OBJECT_STORE_SECRET_VERSION ]] || { echo 'secret nix-object-store has no resource version' >&2; return 1; }
      endpoint=$(nix_secret_field nix-object-store endpoint)
      origin=$(nix_secret_field nix-object-store public-origin)
      OBJECT_BUCKET=$(nix_secret_field nix-object-store bucket)
      if [[ $endpoint = http://nix-versitygw:7070 || $endpoint = http://nix-versitygw:7070/ ]]; then
        [[ ${origin%/} = "${PUBLIC_ORIGIN%/}" ]] || { echo 'Bundled Versity requires the app public origin.' >&2; return 1; }
        BUNDLED_VERSITY=true
        value=$(nix_resource configmap nix-storage 'jsonpath={.data.pending}')
        if [[ $value = true && -z $installed ]]; then
          INITIALIZE_STORAGE=true
        else
          value=$(nix_resource pvc data-nix-versitygw-0)
          [[ -n $value ]] || { echo 'Restore the original Versity claim before upgrading.' >&2; return 1; }
        fi
      fi
      if [[ $NIX_SITES_ENABLED = true ]]; then
        for key in bucket read-access-key read-secret-key; do
          value=$(kubectl -n nix get secret nix-sites -o "jsonpath={.data['$key']}")
          [[ -n $value ]] || { echo "secret nix-sites is missing $key" >&2; return 1; }
          if [[ ( $key = read-access-key && $value = "$writer_key" ) || ( $key = read-secret-key && $value = "$writer_secret" ) ]]; then
            echo 'Sites needs a separate read-only publication credential.' >&2
            return 1
          fi
        done
        if [[ $BUNDLED_VERSITY = true ]]; then
          value=$(nix_secret_field nix-sites read-access-key)
          [[ $value =~ ^[a-zA-Z0-9_-]{3,128}$ ]] || { echo 'Invalid managed Sites reader name.' >&2; return 1; }
        fi
        SITES_SECRET_VERSION=$(kubectl -n nix get secret nix-sites -o jsonpath='{.metadata.resourceVersion}')
        [[ -n $SITES_SECRET_VERSION ]] || { echo 'secret nix-sites has no resource version' >&2; return 1; }
        SITES_BUCKET=$(nix_secret_field nix-sites bucket)
        [[ $OBJECT_BUCKET != "$SITES_BUCKET" ]] || { echo 'Sites must use a separate bucket.' >&2; return 1; }
      fi
      for value in "$OBJECT_BUCKET" "$SITES_BUCKET"; do
        [[ $value =~ ^[a-zA-Z0-9.-]{3,63}$ ]] || { echo 'Invalid bucket name.' >&2; return 1; }
      done ;;
    *) echo 'NIX_STORAGE_PROVIDER must be local or s3' >&2; return 1 ;;
  esac
  export NIX_STORAGE_PROVIDER INITIALIZE_STORAGE OBJECT_BUCKET SITES_BUCKET OBJECT_STORE_SECRET_VERSION SITES_SECRET_VERSION
}

# Keep the templates readable and envsubst restricted to explicit names. Conditions are
# single, non-nested blocks. The disabled sections leave no secret references or mounts.
nix_manifest() {
  local flags=" $NIX_STORAGE_PROVIDER "
  if [[ $BUNDLED_VERSITY = true ]]; then
    flags+='versity '
    if [[ $NIX_SITES_ENABLED = true ]]; then flags+='versity-sites '; fi
  fi
  if [[ $NIX_STORAGE_PROVIDER = local || $BUNDLED_VERSITY = true ]]; then flags+='managed '; fi
  if [[ $NIX_SITES_ENABLED = true ]]; then flags+='sites '; fi
  if [[ -n $AUTH_PASSKEY_RP_ID && $AUTH_PASSKEY_RP_ID != "$DOMAIN" ]]; then flags+='passkeys '; fi
  awk -v flags="$flags" '
    /^# if / { if (block) exit 1; block=1; skip=!index(flags," " $3 " "); next }
    /^# end$/ { if (!block) exit 1; block=0; skip=0; next }
    !skip && /^ +# include site-reader\.sh$/ {
      indent = substr($0, 1, index($0, "#") - 1)
      while ((result = getline line < "deploy/seed/site-reader.sh") > 0) {
        print indent line
        included = 1
      }
      if (result < 0 || !included) exit 1
      next
    }
    !skip { print }
    END { if (block) exit 1 }
  ' "$1"
}
