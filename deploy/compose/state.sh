#!/usr/bin/env bash
# Resolve deployment state before Compose interpolation. Never source a secrets file.
nix_read_setting() {
  sed -n "s|^$2=||p" "$1" | tail -n 1
}

# Only fresh Compose and bare installs select defaults. Upgrades read the saved provider.
nix_new_storage() {
  local origin=$1 name
  NIX_STORAGE_PROVIDER=${NIX_STORAGE_PROVIDER:-s3}
  case "$NIX_STORAGE_PROVIDER" in
    local)
      [[ ${NIX_BUNDLED_VERSITY:-false} = false && -z ${NIX_OBJECT_STORE_ENDPOINT:-} &&
         -z ${NIX_OBJECT_STORE_PUBLIC_ORIGIN:-} && -z ${NIX_OBJECT_STORE_BUCKET:-} &&
         -z ${NIX_OBJECT_STORE_ACCESS_KEY:-} && -z ${NIX_OBJECT_STORE_SECRET_KEY:-} ]] ||
        die 'Remove S3 settings before selecting local storage.'
      NIX_BUNDLED_VERSITY=false
      return ;;
    s3) ;;
    *) die 'NIX_STORAGE_PROVIDER must be local or s3' ;;
  esac
  if [[ -z ${NIX_BUNDLED_VERSITY:-} ]]; then
    NIX_BUNDLED_VERSITY=true
    if [[ -n ${NIX_OBJECT_STORE_ENDPOINT:-} || -n ${NIX_OBJECT_STORE_PUBLIC_ORIGIN:-} ||
          -n ${NIX_OBJECT_STORE_ACCESS_KEY:-} || -n ${NIX_OBJECT_STORE_SECRET_KEY:-} ]]; then
      NIX_BUNDLED_VERSITY=false
    fi
  fi
  case "$NIX_BUNDLED_VERSITY" in
    true)
      [[ ${NIX_OBJECT_STORE_PUBLIC_ORIGIN:-$origin} = "$origin" &&
         ( ${NIX_OBJECT_STORE_ENDPOINT:-$origin} = "$origin" ||
           ${NIX_OBJECT_STORE_ENDPOINT:-} = http://nix-versitygw:7070 ||
           ${NIX_OBJECT_STORE_ENDPOINT:-} = http://127.0.0.1:7070 ) ]] ||
        die 'Bundled Versity uses the application origin. Remove the external endpoint or set NIX_BUNDLED_VERSITY=false.'
      NIX_OBJECT_STORE_BUCKET=${NIX_OBJECT_STORE_BUCKET:-nix-worker-jobs}
      [[ $NIX_OBJECT_STORE_BUCKET =~ ^[a-zA-Z0-9.-]{3,63}$ ]] || die 'Invalid Versity bucket'
      NIX_OBJECT_STORE_ACCESS_KEY=${NIX_OBJECT_STORE_ACCESS_KEY:-nix-$(secret 12)}
      NIX_OBJECT_STORE_SECRET_KEY=${NIX_OBJECT_STORE_SECRET_KEY:-$(secret 32)} ;;
    false)
      for name in NIX_OBJECT_STORE_ENDPOINT NIX_OBJECT_STORE_PUBLIC_ORIGIN NIX_OBJECT_STORE_BUCKET \
          NIX_OBJECT_STORE_ACCESS_KEY NIX_OBJECT_STORE_SECRET_KEY; do
        [[ -n ${!name:-} && ${!name} != *$'\n'* ]] || die "external S3 requires $name"
      done ;;
    *) die 'NIX_BUNDLED_VERSITY must be true or false' ;;
  esac
}

nix_select_project() {
  local saved=
  if [[ -f $1 ]]; then saved=$(nix_read_setting "$1" NIX_COMPOSE_PROJECT); fi
  if [[ -n $saved && -n ${NIX_COMPOSE_PROJECT:-} && $saved != "$NIX_COMPOSE_PROJECT" ]]; then
    die "Use NIX_COMPOSE_PROJECT=$saved for this installation."
  fi
  NIX_COMPOSE_PROJECT=${saved:-${NIX_COMPOSE_PROJECT:-nix}}
  [[ $NIX_COMPOSE_PROJECT =~ ^[a-z0-9][a-z0-9_-]*$ ]] || die 'Invalid NIX_COMPOSE_PROJECT'
  export NIX_COMPOSE_PROJECT
}

nix_add_profile() {
  case ",$COMPOSE_PROFILES," in
    *",$1,"*) ;;
    *) COMPOSE_PROFILES="${COMPOSE_PROFILES:+$COMPOSE_PROFILES,}$1" ;;
  esac
}

# Only the dedicated reader is passed to the public Sites process. Production secrets
# are operator-owned. The quickstart can replace its previous shared root credential.
nix_sites_reader() {
  local file=$1 kind=$2 writer secret bucket
  bucket=$(nix_read_setting "$file" NIX_SITES_BUCKET)
  bucket=${bucket:-nix-sites}
  [[ $bucket =~ ^[a-zA-Z0-9.-]{3,63}$ && $bucket != "$(nix_read_setting "$file" NIX_OBJECT_STORE_BUCKET)" ]] ||
    die 'Sites must use a valid separate bucket.'
  writer=$(nix_read_setting "$file" NIX_OBJECT_STORE_ACCESS_KEY)
  secret=$(nix_read_setting "$file" NIX_OBJECT_STORE_SECRET_KEY)
  NIX_SITES_READ_ACCESS_KEY=$(nix_read_setting "$file" NIX_SITES_READ_ACCESS_KEY)
  NIX_SITES_READ_SECRET_KEY=$(nix_read_setting "$file" NIX_SITES_READ_SECRET_KEY)
  if [[ $kind = quickstart && $NIX_BUNDLED_VERSITY = true &&
        ( ( -z $NIX_SITES_READ_ACCESS_KEY && -z $NIX_SITES_READ_SECRET_KEY ) ||
          ( $NIX_SITES_READ_ACCESS_KEY = "$writer" && $NIX_SITES_READ_SECRET_KEY = "$secret" ) ) ]]; then
    NIX_SITES_READ_ACCESS_KEY=nix-sites-read-$(openssl rand -hex 6)
    NIX_SITES_READ_SECRET_KEY=$(openssl rand -hex 32)
    NIX_GENERATED_SITES_READER=true
  fi
  [[ -n $NIX_SITES_READ_ACCESS_KEY && -n $NIX_SITES_READ_SECRET_KEY &&
     $NIX_SITES_READ_ACCESS_KEY != "$writer" && $NIX_SITES_READ_SECRET_KEY != "$secret" ]] ||
    die 'Set NIX_SITES_READ_ACCESS_KEY and NIX_SITES_READ_SECRET_KEY to a separate publication reader before upgrading.'
  if [[ $NIX_BUNDLED_VERSITY = true && ! $NIX_SITES_READ_ACCESS_KEY =~ ^[a-zA-Z0-9_-]{3,128}$ ]]; then
    die 'Invalid managed Sites reader name.'
  fi
}

nix_deployment_state() {
  local file=$1 kind=$2 legacy=false public origin key current profile mcp token
  if [[ $kind = production ]]; then nix_select_project "$file"; fi
  # The installer has already persisted the first-run values. Compose prioritizes
  # exported variables over --env-file, which could redirect writes on an upgrade.
  if [[ $kind != bare ]]; then
    unset NIX_OBJECT_STORE_ENDPOINT NIX_OBJECT_STORE_PUBLIC_ORIGIN NIX_OBJECT_STORE_REGION \
      NIX_OBJECT_STORE_BUCKET NIX_OBJECT_STORE_ACCESS_KEY NIX_OBJECT_STORE_SECRET_KEY NIX_SITES_BUCKET
  fi
  public=$(nix_read_setting "$file" NIX_PUBLIC_ORIGIN)
  NIX_PUBLIC_HOST=${public#*://}
  NIX_PUBLIC_HOST=${NIX_PUBLIC_HOST%%:*}
  [[ $NIX_PUBLIC_HOST =~ ^[a-zA-Z0-9.-]+$ ]] || die "Missing or invalid NIX_PUBLIC_ORIGIN in $file"
  NIX_STORAGE_PROVIDER=$(nix_read_setting "$file" NIX_STORAGE_PROVIDER)
  NIX_STORAGE_ID=$(nix_read_setting "$file" NIX_STORAGE_ID)
  NIX_BUNDLED_VERSITY=$(nix_read_setting "$file" NIX_BUNDLED_VERSITY)
  if [[ -z $NIX_STORAGE_PROVIDER ]]; then
    # A pre-local release always had a bucket. Never create an empty replacement on upgrade.
    [[ -n $(nix_read_setting "$file" NIX_OBJECT_STORE_ENDPOINT) ]] ||
      die "Unknown existing storage. Restore the original S3 settings before upgrading."
    legacy=true
    NIX_STORAGE_PROVIDER=s3
  fi
  current=$(nix_read_setting "$file" COMPOSE_PROFILES)
  COMPOSE_PROFILES=
  for profile in ${current//,/ }; do
    case "$profile" in
      pet-browser|legacy-ingress|versity) ;;
      *) nix_add_profile "$profile" ;;
    esac
  done
  # Derived routing is recomputed on every run, including after an offline migration.
  NIX_VERSITY_UPSTREAM= NIX_VERSITY_SIGNING_ORIGIN= NIX_SITES_S3_ENDPOINT=
  case $NIX_STORAGE_PROVIDER in
    local)
      [[ $NIX_STORAGE_ID =~ ^[a-f0-9]{32}$ ]] || die 'Missing original NIX_STORAGE_ID for this installation.'
      [[ -z $(nix_read_setting "$file" NIX_OBJECT_STORE_ENDPOINT) && $NIX_BUNDLED_VERSITY != true ]] ||
        die 'Complete the offline storage migration and remove S3 settings before selecting local.'
      NIX_BUNDLED_VERSITY=false ;;
    s3)
      for key in ENDPOINT PUBLIC_ORIGIN BUCKET ACCESS_KEY SECRET_KEY; do
        [[ -n $(nix_read_setting "$file" "NIX_OBJECT_STORE_$key") ]] || die "S3 needs NIX_OBJECT_STORE_$key in $file"
      done
      origin=$(nix_read_setting "$file" NIX_OBJECT_STORE_PUBLIC_ORIGIN)
      if [[ -z $NIX_BUNDLED_VERSITY ]]; then
        NIX_BUNDLED_VERSITY=false
        if [[ $legacy = true && ${origin%/} = ${public%/} ]]; then NIX_BUNDLED_VERSITY=true; fi
      fi
      case "$NIX_BUNDLED_VERSITY" in
        true)
          [[ $(nix_read_setting "$file" NIX_OBJECT_STORE_BUCKET) =~ ^[A-Za-z0-9.-]{3,63}$ ]] || die 'Invalid Versity bucket'
          [[ ${origin%/} = ${public%/} ]] || die 'Bundled Versity must use the application origin.'
          nix_add_profile versity
          NIX_SITES_S3_ENDPOINT=http://nix-versitygw:7070
          # Signed traffic uses the public origin. The fixed internal HTTP address is only for the relay and Sites reader.
          NIX_VERSITY_SIGNING_ORIGIN=$origin
          NIX_VERSITY_UPSTREAM=http://nix-versitygw:7070 ;;
        false)
          NIX_SITES_S3_ENDPOINT=$(nix_read_setting "$file" NIX_SITES_S3_ENDPOINT)
          if [[ $NIX_SITES_S3_ENDPOINT = http://nix-versitygw:7070 ]]; then NIX_SITES_S3_ENDPOINT=; fi ;;
        *) die 'NIX_BUNDLED_VERSITY must be true or false' ;;
      esac ;;
    *) die 'NIX_STORAGE_PROVIDER must be local or s3' ;;
  esac
  mcp=$(nix_read_setting "$file" NIX_MCP_PUBLIC_URL)
  if [[ -n $mcp || ,$COMPOSE_PROFILES, = *,mcp,* || $legacy:$kind = true:quickstart ]]; then
    nix_add_profile mcp
    NIX_MCP_PUBLIC_URL=${mcp:-$public/mcp}
  else
    NIX_MCP_PUBLIC_URL=
  fi
  NIX_SITES_READ_ACCESS_KEY= NIX_SITES_READ_SECRET_KEY= NIX_GENERATED_SITES_READER=false
  if [[ -n $(nix_read_setting "$file" NIX_SITES_DOMAIN) ]]; then
    nix_add_profile sites
    if [[ $NIX_STORAGE_PROVIDER = s3 ]]; then
      nix_sites_reader "$file" "$kind"
    fi
  fi
  token=$(nix_read_setting "$file" CLOUDFLARE_TUNNEL_TOKEN)
  if [[ $legacy = true && -n $token && $token != unused ]]; then nix_add_profile cloudflare; fi
  NIX_CLOUDFLARE=false
  if [[ ,$COMPOSE_PROFILES, = *,cloudflare,* ]]; then
    [[ -n $token && $token != unused ]] || die 'The cloudflare profile requires a tunnel token.'
    NIX_CLOUDFLARE=true
  fi
  export COMPOSE_PROFILES NIX_STORAGE_PROVIDER NIX_STORAGE_ID NIX_BUNDLED_VERSITY NIX_MCP_PUBLIC_URL NIX_CLOUDFLARE NIX_PUBLIC_HOST
  export NIX_VERSITY_UPSTREAM NIX_VERSITY_SIGNING_ORIGIN NIX_SITES_S3_ENDPOINT
  export NIX_SITES_READ_ACCESS_KEY NIX_SITES_READ_SECRET_KEY
}

# Check both standard profiles after all one-off jobs have exited.
nix_verify_baseline() {
  local running
  local expected=(nix-api nix-node postgres)
  if [[ -n $COMPOSE_PROFILES && $COMPOSE_PROFILES != versity ]]; then return 0; fi
  if [[ $NIX_BUNDLED_VERSITY = true ]]; then expected+=(nix-versitygw); fi
  running=$("$@" ps --status running --services | LC_ALL=C sort)
  [[ $running = "$(printf '%s\n' "${expected[@]}" | LC_ALL=C sort)" ]] || die "Unexpected running services: $running"
}

# Save only the resolved, non-credential settings. Release deployments keep the private env file intact.
nix_write_state() {
  local name
  for name in NIX_STORAGE_PROVIDER NIX_BUNDLED_VERSITY NIX_PUBLIC_HOST COMPOSE_PROFILES NIX_MCP_PUBLIC_URL NIX_CLOUDFLARE \
      NIX_VERSITY_UPSTREAM NIX_VERSITY_SIGNING_ORIGIN NIX_SITES_S3_ENDPOINT; do
    printf '%s=%s\n' "$name" "${!name:-}"
  done
}

# Use the gateway's own admin CLI. Credentials travel on stdin, outside the host
# command line. The read-only policy is applied only to the publication bucket.
nix_start_versity() {
  local initialize=$1
  shift
  "$@" up -d --wait --wait-timeout 180 nix-versitygw
  if [[ -n $NIX_SITES_READ_ACCESS_KEY ]]; then
    printf '%s\n' "$NIX_SITES_READ_ACCESS_KEY" "$NIX_SITES_READ_SECRET_KEY" |
      "$@" exec -T nix-versitygw sh -ec '
        IFS= read -r reader
        IFS= read -r secret
        [ "$reader" != "$ROOT_ACCESS_KEY" ] && [ "$secret" != "$ROOT_SECRET_KEY" ] || exit 1
        export ADMIN_ACCESS_KEY="$ROOT_ACCESS_KEY" ADMIN_SECRET_KEY="$ROOT_SECRET_KEY"
        admin() { versitygw admin --endpoint-url http://127.0.0.1:7070 "$@"; }
        users=$(admin list-users)
        action=create-user
        if printf "%s\n" "$users" | awk -v id="$reader" "\$1 == id { found=1 } END { exit !found }"; then
          action=update-user
        fi
        admin "$action" --access "$reader" --secret "$secret" --role user
      ' >/dev/null 2>&1 || die 'Could not provision the read-only publication account.'
  fi
  "$@" run --rm --no-deps -e "NIX_INITIALIZE_STORAGE=$initialize" nix-storage-init
}

nix_stop_retired() {
  local service ids id
  for service in nix-web nix-pet-browser nix-legacy-ingress; do
    ids=$(docker ps -q --filter "label=com.docker.compose.project=${NIX_COMPOSE_PROJECT:-nix}" --filter "label=com.docker.compose.service=$service")
    for id in $ids; do docker stop "$id"; done
  done
}

nix_report_retired_work() {
  "$@" exec -T postgres psql -X -v ON_ERROR_STOP=1 -U postgres -d nix < "$(dirname "${BASH_SOURCE[0]}")/../seed/retired_browser_jobs.sql"
}
