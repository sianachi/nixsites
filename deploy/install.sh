#!/usr/bin/env bash
# One line installs or upgrades Nix. With no argument it is a try-out on this machine at
# http://nix.localhost. It needs Docker with the Compose plugin, curl, openssl, jq, and at least
# 1 GB of memory for Docker (Chrome and Firefox resolve .localhost names themselves; Safari
# needs them in /etc/hosts):
#
#   curl -fsSL https://raw.githubusercontent.com/sianachi/nixsites/main/deploy/install.sh | bash
#
# For a real install the argument is the public origin, with DNS for it pointing at the machine
# (or the cluster's ingress):
#
#   curl -fsSL https://raw.githubusercontent.com/sianachi/nixsites/main/deploy/install.sh \
#     | bash -s -- https://nix.example.org
#
# Kestrel serves the app. The bundled S3 router handles HTTP and HTTPS by default.
# Set NIX_STORAGE_PROVIDER=local on a new installation for direct Kestrel ports.
# Back up the directory,
# database, file volumes, signing keys and certificate state together. The first
# visitor with the setup code creates the administrator account.
# An install that still uses the bundled Zitadel must move off it with release v0.8.1 first
# (docs/install.md, "Moving off Zitadel").
#
# --kubernetes: installs into the current kubectl context with deploy/k8s, under namespace nix.
# The ingress controller must listen on the origin's port. Certificates: --tls-cert/--tls-key
# (a PEM pair covering <host> and *.<host>), or --cluster-issuer <name> for cert-manager (no
# wildcard then: sites need DNS-01), or a self-signed pair for a try-out.
#
# Re-running upgrades: state is kept, migrations run, services restart on the new images.
#   --version <tag|sha>      release to install (default: the latest GitHub release)
#                            the release's own copy of this script does the install, so what it
#                            needs and prints is that release's, not necessarily what is written here
#   --dir <path>             state directory (default ~/nix)
#   --kubernetes             target the current kubectl context instead of Docker
#   --ingress-class <name>   kubernetes: IngressClass (default: the first one)
#   --ingress-service <ns/name>  kubernetes: the ingress controller's Service, only needed for a
#                            .localhost try-out (cluster DNS gets the names pointed at it)
#   --storage-class <name>   kubernetes: StorageClass (default: the cluster default)
#   --pod-cidr <cidr>        kubernetes: pod network (default: the first node's podCIDR)
#   --tls-cert/--tls-key <file>  PEM chain and key for standalone HTTPS or Kubernetes
#   --cluster-issuer <name>   Kubernetes cert-manager issuer, see above
# NIX_SOURCE_DIR=<checkout> uses that checkout's deploy/ instead of downloading the release.
set -euo pipefail

repo=${NIX_REPO:-sianachi/nixsites}
registry=${NIX_IMAGE_REGISTRY:-ghcr.io/sianachi/nix}
version=
dir=$HOME/nix
target=compose
origin=
ingress_class= ingress_service= storage_class= pod_cidr= tls_cert= tls_key= cluster_issuer=
usage='usage: install.sh [--version <tag|sha>] [--dir <path>] [--kubernetes ...] [origin]'
die() { printf 'install: %s\n' "$*" >&2; exit 2; }
say() { printf '\ninstall: %s\n' "$*"; }
warn() { printf 'install: warning: %s\n' "$*" >&2; }

# Names every missing tool in one message. Docker and Compose are the default target;
# --kubernetes uses kubectl and envsubst instead, and does not require Docker.
require_tools() {
  local missing=() tool list mem min_bytes mb whole frac
  for tool in curl openssl jq; do
    command -v "$tool" >/dev/null 2>&1 || missing+=("$tool")
  done
  case "$target" in
    compose)
      if ! command -v docker >/dev/null 2>&1; then
        missing+=("docker")
      elif ! docker compose version >/dev/null 2>&1; then
        missing+=("Docker Compose plugin (docker compose)")
      fi
      ;;
    kubernetes)
      command -v kubectl >/dev/null 2>&1 || missing+=("kubectl")
      command -v envsubst >/dev/null 2>&1 || missing+=("envsubst (gettext)")
      ;;
  esac
  if [ "${#missing[@]}" -gt 0 ]; then
    list=$(printf '%s, ' "${missing[@]}")
    list=${list%, }
    die "missing $list"
  fi
  [ "$target" = compose ] || return 0
  if ! mem=$(docker info --format '{{.MemTotal}}' 2>/dev/null); then
    die "cannot reach the Docker daemon. Start Docker and run this again."
  fi
  mem=${mem//[[:space:]]/}
  # Bytes. Warn below 0.75 GiB: a 1 GB Docker Desktop VM reports a little under 1 GiB.
  # The stack was measured at about 0.6 GB with one person using it.
  min_bytes=$((3 * 256 * 1024 * 1024))
  case "$mem" in
    ''|*[!0-9]*)
      warn "could not read how much memory Docker has. Nix wants at least 1 GB."
      return 0
      ;;
  esac
  if [ "$mem" -lt "$min_bytes" ]; then
    mb=$(( mem / 1024 / 1024 ))
    whole=$(( mb / 1024 ))
    frac=$(( (mb % 1024) * 10 / 1024 ))
    warn "Docker has ${whole}.${frac} GiB available. Give it at least 1 GB, or the stack can run out of memory."
  fi
}

args=("$@")
while [ $# -gt 0 ]; do
  case "$1" in
    --version) version=${2:?}; shift 2 ;;
    --dir) dir=${2:?}; shift 2 ;;
    --kubernetes) target=kubernetes; shift ;;
    --ingress-class) ingress_class=${2:?}; shift 2 ;;
    --ingress-service) ingress_service=${2:?}; shift 2 ;;
    --storage-class) storage_class=${2:?}; shift 2 ;;
    --pod-cidr) pod_cidr=${2:?}; shift 2 ;;
    --tls-cert) tls_cert=${2:?}; shift 2 ;;
    --tls-key) tls_key=${2:?}; shift 2 ;;
    --cluster-issuer) cluster_issuer=${2:?}; shift 2 ;;
    -h|--help) echo "$usage"; exit 0 ;;
    -*) die "unknown option $1" ;;
    *) [ -z "$origin" ] || die "$usage"; origin=$1; shift ;;
  esac
done
require_tools
origin=${origin:-http://nix.localhost}

# ── Origin ─────────────────────────────────────────────────────────────────────
[[ "$origin" =~ ^(https?)://([a-z0-9.-]+)(:([0-9]+))?/?$ ]] || die "origin must be http(s)://host[:port], got $origin"
scheme=${BASH_REMATCH[1]} host=${BASH_REMATCH[2]} port=${BASH_REMATCH[4]:-}
origin="$scheme://$host${port:+:$port}"
if [ "$scheme" = http ] && [[ "$host" != *.localhost && "$host" != localhost ]]; then
  die "a plain-http origin is only allowed for a .localhost try-out; use https:// for $host"
fi
[ "$host" != localhost ] || die "use http://nix.localhost: inside a container, localhost is the container itself"
# The Ingress also answers on this name, for passkeys moved off the old bundled Zitadel.
auth_host="auth.$host"
if [ "$scheme" = https ]; then
  http_port=80 https_port=${port:-443}
else
  http_port=${port:-80} https_port=443
fi
private_api_port=8080
if [[ $http_port = 8080 || $https_port = 8080 ]]; then private_api_port=8079; fi
# Web Push wants a mailto: or https: contact; an http try-out origin is neither.
vapid_subject="mailto:admin@$host"

# ── Release source ─────────────────────────────────────────────────────────────
if [ -z "$version" ]; then
  version=$(curl -fsSL "https://api.github.com/repos/$repo/releases/latest" | jq -r '.tag_name // empty')
  [ -n "$version" ] || die "no release found for $repo; pass --version"
fi
umask 077
mkdir -p "$dir"
if [ -n "${NIX_SOURCE_DIR:-}" ]; then
  src=$NIX_SOURCE_DIR/deploy
  [ -f "$src/compose.prod.yml" ] || die "NIX_SOURCE_DIR has no deploy/compose.prod.yml"
else
  src=$dir/src/$version/deploy
  if [ ! -f "$src/compose.prod.yml" ]; then
    say "downloading release $version"
    tmp=$(mktemp -d)
    curl -fsSL "https://github.com/$repo/archive/$version.tar.gz" | tar -xz -C "$tmp"
    mkdir -p "$dir/src/$version"
    mv "$tmp"/*/deploy "$src"
    rm -rf "$tmp"
  fi
  # A release is installed by the installer that shipped in it. Its Compose files and the env file
  # written below change together, and this copy (fetched from main) can be newer than the release.
  if [ -z "${NIX_INSTALL_DELEGATED:-}" ] && [ -f "$src/install.sh" ]; then
    NIX_INSTALL_DELEGATED=1 exec bash "$src/install.sh" ${args[@]+"${args[@]}"} --version "$version" </dev/null
  fi
fi

# ── State file helpers ─────────────────────────────────────────────────────────
# Never source the file: connection strings carry ';', which a shell reads as a separator.
env_get() { sed -n "s|^$1=||p" "$env_file"; }
set_env() {
  if grep -q "^$1=" "$env_file"; then
    sed -i.bak "s|^$1=.*|$1=$2|" "$env_file" && rm -f "$env_file.bak"
  else
    printf '%s=%s\n' "$1" "$2" >> "$env_file"
  fi
}
secret() { openssl rand -hex "$1"; }

# $1: the setup code (new local install), "-" (existing local install), or "oidc" (the operator's
# own identity provider).
finish() {
  printf '\nNix is running at %s\n\n' "$origin"
  case "$1" in
    oidc)
      echo "  Sign in with your identity provider." ;;
    -)
      echo "  Sign in with your email and password. The setup code is NIX_AUTH_SETUP_CODE in $env_file."
      echo "  Add people from People in the settings; they get a one-time link to set a password." ;;
    *)
      printf '  Open this link to create the first account (it becomes the administrator):\n\n    %s/setup#code=%s\n\n' "$origin" "$1"
      echo "  Add people from People in the settings; they get a one-time link to set a password." ;;
  esac
  printf '\nState: %s\nUpgrade: run this installer again with --version <newer release>\n' "$dir"
  [ "$scheme" = https ] || echo "Try-out: Chrome and Firefox resolve $host on their own; Safari needs it in /etc/hosts as 127.0.0.1."
}

# ══ Kubernetes ═════════════════════════════════════════════════════════════════
if [ "$target" = kubernetes ]; then
  env_file=$dir/kubernetes.env
  kubectl cluster-info >/dev/null 2>&1 || die 'kubectl has no working context'
  existing_api=$(kubectl -n nix get deployment nix-api --ignore-not-found -o name)
  if [[ -n $existing_api && ! -f $env_file ]]; then
    die "Existing installation. Restore $env_file before upgrading to keep the original sign-in settings."
  fi
  # A new install signs people in itself. A state file from before that has no NIX_AUTH_MODE and
  # was made with the bundled Zitadel, which this version no longer deploys or manages.
  new_install=false
  if [ ! -f "$env_file" ]; then
    new_install=true
    printf 'NIX_PUBLIC_ORIGIN=%s\nNIX_AUTH_MODE=local\nNIX_AUTH_SETUP_CODE=%s\n' "$origin" "$(secret 8)" > "$env_file"
  fi
  [ "$(env_get NIX_PUBLIC_ORIGIN)" = "$origin" ] || die "$env_file was written for $(env_get NIX_PUBLIC_ORIGIN); pass that origin or use another --dir"
  auth_mode=$(env_get NIX_AUTH_MODE)
  [ -n "$auth_mode" ] || die "this install was made with the bundled Zitadel, which this version no longer includes. Move it onto Nix's own sign-in with release v0.8.1 first (docs/install.md, \"Moving off Zitadel\"), then add NIX_AUTH_MODE=local to $env_file"
  oidc_issuer=$(env_get NIX_OIDC_ISSUER) oidc_client_id=$(env_get NIX_OIDC_CLIENT_ID)
  [ "$auth_mode" = local ] || { [ -n "$oidc_issuer" ] && [ -n "$oidc_client_id" ]; } || die "NIX_AUTH_MODE=oidc needs NIX_OIDC_ISSUER and NIX_OIDC_CLIENT_ID in $env_file"
  ingress_class=${ingress_class:-$(kubectl get ingressclass -o jsonpath='{.items[0].metadata.name}')}
  storage_class=${storage_class:-$(kubectl get storageclass -o jsonpath='{.items[?(@.metadata.annotations.storageclass\.kubernetes\.io/is-default-class=="true")].metadata.name}')}
  pod_cidr=${pod_cidr:-$(kubectl get nodes -o jsonpath='{.items[0].spec.podCIDR}')}
  [ -n "$ingress_class" ] || die 'no IngressClass found; pass --ingress-class'
  [ -n "$storage_class" ] || die 'no default StorageClass; pass --storage-class'
  [ -n "$pod_cidr" ] || die 'cannot read the pod CIDR; pass --pod-cidr'
  tls_hosts="[\"$host\", \"*.$host\"]"
  if [ -n "$cluster_issuer" ]; then
    tls_hosts="[\"$host\"]"
  fi

  db_secret=$(kubectl -n nix get secret nix-db --ignore-not-found -o name)
  if [[ -z $db_secret ]]; then
    if [ -z "$tls_cert" ]; then
      # Self-signed for a try-out, or a placeholder cert-manager replaces.
      tls_cert=$dir/tls.crt tls_key=$dir/tls.key
      [ -f "$tls_cert" ] || openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes \
        -keyout "$tls_key" -out "$tls_cert" -days 3650 -subj "/CN=$host" -addext "subjectAltName=DNS:$host,DNS:*.$host" 2>/dev/null
    fi
    say "creating secrets in namespace nix"
    DOMAIN=$host NIX_OBJECT_STORE_PUBLIC_ORIGIN=${NIX_OBJECT_STORE_PUBLIC_ORIGIN:-$origin} NIX_PUSH_VAPID_SUBJECT=$vapid_subject \
      NIX_AUTH_SETUP_CODE=$(env_get NIX_AUTH_SETUP_CODE) \
      NIX_ORIGIN_TLS_CERT_FILE=$tls_cert NIX_ORIGIN_TLS_KEY_FILE=$tls_key bash "$src/k8s/create-secrets.sh"
  fi

  provider=$(kubectl -n nix get configmap nix-storage --ignore-not-found -o jsonpath='{.data.provider}')
  if [ -z "$provider" ]; then
    kubectl -n nix get secret nix-object-store >/dev/null || die 'Restore the original storage configuration.'
    provider=s3
  fi
  if [[ -n ${NIX_STORAGE_PROVIDER:-} && $provider != "$NIX_STORAGE_PROVIDER" ]]; then
    die 'Migrate and verify the original storage before changing the provider.'
  fi
  set_env NIX_STORAGE_PROVIDER "$provider"
  ingress_namespace=${ingress_service%/*}
  if [[ -z $ingress_namespace && $ingress_class = nginx ]]; then ingress_namespace=ingress-nginx; fi

  say "deploying Nix $version"
  NIX_DEPLOY_TARGET=kubernetes REGISTRY=$registry TAG=$version DOMAIN=$host PUBLIC_ORIGIN=$origin OIDC_ISSUER=$oidc_issuer \
    NIX_STORAGE_PROVIDER=$provider NIX_AUTH_MODE=$auth_mode OIDC_CLIENT_ID=$oidc_client_id NIX_TEMPLATE_BOOT_ENABLED=false NIX_INGRESS_CLOUDFLARE_ONLY=false \
    INGRESS_NAMESPACE=${ingress_namespace:-kube-system} INGRESS_CLASS=$ingress_class STORAGE_CLASS=$storage_class STORAGE_CLASS_RETAIN=$storage_class POD_CIDR=$pod_cidr \
    INGRESS_SSL_REDIRECT=$([ "$scheme" = https ] && echo true || echo false) TLS_HOSTS=$tls_hosts bash "$src/k8s/deploy.sh"
  [ -z "$cluster_issuer" ] || kubectl -n nix annotate --overwrite ingress nix "cert-manager.io/cluster-issuer=$cluster_issuer" >/dev/null
  if [ "$auth_mode" = local ]; then
    if [ "$new_install" = true ]; then finish "$(env_get NIX_AUTH_SETUP_CODE)"; else finish -; fi
    echo "Token for scripts and template sync: run the API image with the migrator's 'account service-token --name <name>' (see docs/install.md)."
  else
    finish oidc
  fi
  echo "Logs:    kubectl -n nix logs deployment/nix-api -f"
  exit 0
fi

# ══ Docker Compose ═════════════════════════════════════════════════════════════
# shellcheck source=deploy/compose/state.sh
source "$src/compose/state.sh"
env_file=$dir/nix.env
nix_select_project "$env_file"
project=$NIX_COMPOSE_PROJECT
key_file=$dir/core-access-token.pem
new_install=false
[ -f "$env_file" ] || new_install=true
if [ "$new_install" = true ]; then
  existing_volumes=$(docker volume ls -q --filter "name=^${project}-(postgres-data|storage|versity-data|api-data-protection|publication)$")
  if [[ -n $existing_volumes || -f $dir/nix.env.previous ]]; then
    die "Existing installation detected without nix.env. Restore its configuration before continuing."
  fi
  nix_new_storage "$origin"
  storage_id=
  if [[ $NIX_STORAGE_PROVIDER = local ]]; then
    storage_id=$(secret 16)
  elif [[ $NIX_BUNDLED_VERSITY = true ]]; then
    # Signed requests keep the application host. The public listener sends bucket paths to Versity.
    NIX_OBJECT_STORE_ENDPOINT=$origin
    NIX_OBJECT_STORE_PUBLIC_ORIGIN=$origin
  fi
  [ -f "$key_file" ] || openssl ecparam -name prime256v1 -genkey -noout -out "$key_file"
  say "writing $env_file"
  pg_app=$(secret 24) pg_migrator=$(secret 24) pg_collab=$(secret 24)
  # SEC1 DER for P-256: the private scalar is at offset 7, the public point the last 65 bytes.
  vapid_der=$(mktemp)
  openssl ecparam -name prime256v1 -genkey -noout | openssl ec -outform DER -out "$vapid_der" 2>/dev/null
  [ "$(wc -c < "$vapid_der" | tr -d ' ')" = 121 ] || die 'unexpected EC key encoding for the VAPID pair'
  vapid_private=$(dd if="$vapid_der" bs=1 skip=7 count=32 2>/dev/null | openssl base64 -A | tr '+/' '-_' | tr -d '=')
  vapid_public=$(tail -c 65 "$vapid_der" | openssl base64 -A | tr '+/' '-_' | tr -d '=')
  rm -f "$vapid_der"
  cat > "$env_file" <<ENVEOF
# Written by deploy/install.sh. Every value is a secret for this install; back this file up.
NIX_PUBLIC_ORIGIN=$origin
NIX_PUBLIC_HOST=$host
NIX_HTTP_PORT=$http_port
NIX_HTTPS_PORT=$https_port
NIX_PRIVATE_API_PORT=$private_api_port
# Core signs people in itself. The setup code is only asked for on the first-run page.
NIX_AUTH_MODE=local
NIX_AUTH_SETUP_CODE=$(secret 8)
# Explicitly empty: Compose refuses an unset sign-in variable so an old OIDC install cannot drift into local mode.
NIX_OIDC_ISSUER=
NIX_OIDC_CLIENT_ID=
NIX_COLLAB_OIDC_ISSUERS=$origin|http://nix-api:$private_api_port/public/v1/auth/jwks
NIX_COLLAB_OIDC_AUDIENCE=nix
NIX_PG_SUPERUSER_PASSWORD=$(secret 24)
NIX_PG_APP_PASSWORD=$pg_app
NIX_PG_MIGRATOR_PASSWORD=$pg_migrator
NIX_PG_COLLAB_PASSWORD=$pg_collab
NIX_MIGRATOR_CONNECTION_STRING=Host=postgres;Port=5432;Database=nix;Username=nix_migrator;Password=$pg_migrator
NIX_CORE_DATABASE_URL=Host=postgres;Port=5432;Database=nix;Username=nix_app;Password=$pg_app
NIX_COLLAB_DATABASE_URL=postgresql://nix_collab:$pg_collab@postgres:5432/nix
NIX_COLLAB_MIGRATOR_CONNECTION_STRING=postgresql://nix_migrator:$pg_migrator@postgres:5432/nix
NIX_INTERNAL_SECRET=$(secret 32)
NIX_PUBLIC_FORMS_SIGNING_KEY=$(secret 32)
NIX_PUSH_VAPID_PRIVATE_KEY=$vapid_private
NIX_PUSH_VAPID_PUBLIC_KEY=$vapid_public
NIX_PUSH_VAPID_SUBJECT=$vapid_subject
NIX_STORAGE_PROVIDER=$NIX_STORAGE_PROVIDER
NIX_STORAGE_ID=$storage_id
NIX_INSTALL_PENDING=true
NIX_STORAGE_PENDING=true
NIX_COMPOSE_PROJECT=$project
NIX_COMPOSE_NETWORK_CIDR=${NIX_COMPOSE_NETWORK_CIDR:-172.30.0.0/24}
COMPOSE_PROFILES=${COMPOSE_PROFILES:-}
NIX_RELEASE_VERSION=${version#v}
NIX_TLS_PASSWORD=$(secret 32)
NIX_TLS_EMAIL=${NIX_TLS_EMAIL:-admin@$host}
NIX_CORE_TOKEN_ISSUER=$origin
NIX_CORE_TOKEN_AUDIENCE=nix
NIX_CORE_TOKEN_KEY_ID=nix-core-$(date +%Y-%m)
NIX_CORE_TOKEN_SIGNING_KEY_FILE=$key_file
ENVEOF
  # Store generated gateway keys only on first setup, alongside any explicit options.
  for name in NIX_OBJECT_STORE_ENDPOINT NIX_OBJECT_STORE_PUBLIC_ORIGIN NIX_OBJECT_STORE_REGION NIX_OBJECT_STORE_BUCKET \
    NIX_OBJECT_STORE_ACCESS_KEY NIX_OBJECT_STORE_SECRET_KEY NIX_BUNDLED_VERSITY NIX_MCP_PUBLIC_URL CLOUDFLARE_TUNNEL_TOKEN \
    NIX_PUBLIC_LINKS_ENABLED NIX_AUTH_PASSKEY_RP_ID NIX_SITES_DOMAIN NIX_SITES_ENABLED NIX_SITES_LOCAL_PORT NIX_SITES_BUCKET NIX_SITES_READ_ACCESS_KEY NIX_SITES_READ_SECRET_KEY NIX_SITES_S3_ENDPOINT; do
    if [ -n "${!name:-}" ]; then printf '%s=%s\n' "$name" "${!name}" >> "$env_file"; fi
  done
fi
[ "$(env_get NIX_PUBLIC_ORIGIN)" = "$origin" ] || die "$env_file was written for $(env_get NIX_PUBLIC_ORIGIN); pass that origin or use another --dir"

# An install made before Core could sign people in has an OIDC issuer and no NIX_AUTH_MODE. The
# master key marks the bundled Zitadel; any other oidc install uses a provider the operator runs.
auth_mode=$(env_get NIX_AUTH_MODE)
if [ -z "$auth_mode" ]; then
  if [ -n "$(env_get NIX_OIDC_ISSUER)" ]; then auth_mode=oidc; else auth_mode=local; fi
fi
if [ "$auth_mode" = oidc ] && [ -n "$(env_get NIX_ZITADEL_MASTERKEY)" ]; then
  die "this install still uses the bundled Zitadel, which this version no longer includes. Move it onto Nix's own sign-in with release v0.8.1 first (docs/install.md, \"Moving off Zitadel\"), then run this again."
fi

requested_provider=${NIX_STORAGE_PROVIDER:-}
nix_deployment_state "$env_file" quickstart
[[ -z $requested_provider || $requested_provider = "$NIX_STORAGE_PROVIDER" ]] ||
  die 'Provider differs from the existing install. Run the offline migration and verify it before changing nix.env.'
install_pending=$(env_get NIX_INSTALL_PENDING)
if [[ $install_pending != true ]]; then
  for volume in postgres-data api-data-protection; do
    docker volume inspect "$project-$volume" >/dev/null 2>&1 || die "Restore the original $volume volume before upgrading."
  done
  if [[ $NIX_BUNDLED_VERSITY = true ]]; then
    docker volume inspect "$project-versity-data" >/dev/null 2>&1 || die 'Restore the original Versity volume before upgrading.'
  fi
  if [[ $NIX_STORAGE_PROVIDER = local ]]; then
    [[ $(env_get NIX_STORAGE_PENDING) = false ]] || die 'Refusing to reinitialize an existing local store.'
  fi
fi
[ -f "$key_file" ] || die 'Restore the original core-access-token.pem before upgrading.'
if [[ $new_install = false ]]; then cp "$env_file" "$env_file.previous"; fi
set_env NIX_COMPOSE_PROJECT "$project"
if [[ $NIX_GENERATED_SITES_READER = true ]]; then
  set_env NIX_SITES_READ_ACCESS_KEY "$NIX_SITES_READ_ACCESS_KEY"
  set_env NIX_SITES_READ_SECRET_KEY "$NIX_SITES_READ_SECRET_KEY"
fi
while IFS='=' read -r name value; do set_env "$name" "$value"; done < <(nix_write_state)
if [[ -n ${NIX_COMPOSE_NETWORK_CIDR:-} ]]; then set_env NIX_COMPOSE_NETWORK_CIDR "$NIX_COMPOSE_NETWORK_CIDR"; fi
set_env NIX_IMAGE_REGISTRY "$registry"
set_env NIX_IMAGE_TAG "$version"
set_env NIX_RELEASE_VERSION "${version#v}"
sed -i.bak '/^NIX_WEB_IMAGE_TAG=/d; /^NIX_PET_BROWSER_/d; /^NIX_PETS_LOOK_VIEWS=/d; /^NIX_WEBAUTHN_CADDY=/d' "$env_file"
rm -f "$env_file.bak"

if [[ $(env_get NIX_SITES_DOMAIN) = *.localhost ]]; then
  site_port=$(env_get NIX_SITES_LOCAL_PORT)
  set_env NIX_SITES_PUBLIC_PORT "${site_port:-8400}"
  set_env NIX_SITES_PUBLIC_SCHEME http
fi
if [[ -z $(env_get NIX_BIND_ADDRESS) && $host = *.localhost ]]; then set_env NIX_BIND_ADDRESS 127.0.0.1; fi
set_env NIX_PRIVATE_API_PORT "$private_api_port"
collab_issuers=$(env_get NIX_COLLAB_OIDC_ISSUERS)
if [[ $private_api_port != 8080 && $collab_issuers == *'|http://nix-api:8080/public/v1/auth/jwks'* ]]; then
  set_env NIX_COLLAB_OIDC_ISSUERS "${collab_issuers//nix-api:8080/nix-api:$private_api_port}"
fi
export NIX_IMAGE_REGISTRY=$registry NIX_IMAGE_TAG=$version
compose=(docker compose -p "$project" --env-file "$env_file" -f "$src/compose.prod.yml" -f "$src/compose.quickstart.yml")
if [[ $scheme = https ]]; then
  compose+=(-f "$src/compose.https.yml")
fi
init_options=()
if [[ $scheme = https ]]; then
  [ -n "$(env_get NIX_TLS_PASSWORD)" ] || set_env NIX_TLS_PASSWORD "$(secret 32)"
  [ -n "$(env_get NIX_TLS_EMAIL)" ] || set_env NIX_TLS_EMAIL "admin@$host"
  # shellcheck source=deploy/compose/certificate.sh
  source "$src/compose/certificate.sh"
  NIX_TLS_PASSWORD=$(env_get NIX_TLS_PASSWORD)
  export NIX_TLS_PASSWORD
  nix_certificate "$dir" "$host" "$tls_cert" "$tls_key" "$(env_get NIX_AUTH_PASSKEY_RP_ID)"
  if [[ $NIX_TLS_MODE = manual ]]; then
    set_env NIX_TLS_PATH /var/lib/nix/tls/origin.pfx
    init_options+=(-v "$dir/tls:/bootstrap/tls:ro")
  fi
fi
"${compose[@]}" --profile maintenance config --quiet
if [[ $install_pending = true && $(env_get NIX_STORAGE_PENDING) = true ]]; then
  init_options+=(-e NIX_INITIALIZE_STORAGE=true)
fi
say "checking persistent storage"
"${compose[@]}" --profile maintenance run --rm --no-deps ${init_options[@]+"${init_options[@]}"} nix-api-init
set_env NIX_STORAGE_PENDING false

if [ "$new_install" = false ]; then
  "${compose[@]}" stop nix-node nix-api
  nix_stop_retired
fi
say "starting PostgreSQL"
"${compose[@]}" up -d --wait --wait-timeout 180 postgres
"${compose[@]}" exec -T postgres psql -X -v ON_ERROR_STOP=1 -U postgres -d postgres \
  -v app_password="$(env_get NIX_PG_APP_PASSWORD)" -v migrator_password="$(env_get NIX_PG_MIGRATOR_PASSWORD)" \
  -v collab_password="$(env_get NIX_PG_COLLAB_PASSWORD)" -v db_name=nix -f /nix-seed/seed.sql >/dev/null
if [ "$("${compose[@]}" exec -T postgres psql -X -tAc "SELECT 1 FROM pg_database WHERE datname = 'nix'" -U postgres -d postgres)" != 1 ]; then
  "${compose[@]}" exec -T postgres psql -X -v ON_ERROR_STOP=1 -U postgres -d postgres -c 'CREATE DATABASE nix OWNER nix_migrator' >/dev/null
fi
"${compose[@]}" exec -T postgres psql -X -v ON_ERROR_STOP=1 -U postgres -d nix -v db_name=nix -f /nix-seed/seed_database.sql >/dev/null
if [ "$NIX_BUNDLED_VERSITY" = true ]; then
  nix_start_versity "${install_pending:-false}" "${compose[@]}" >/dev/null
fi

say "running migrations"
nix_report_retired_work "${compose[@]}"
"${compose[@]}" --profile maintenance run --rm --no-deps nix-migrate
"${compose[@]}" --profile maintenance run --rm --no-deps nix-template-presets
"${compose[@]}" --profile maintenance run --rm --no-deps nix-collab-migrate
say "starting Nix $version"
"${compose[@]}" up -d --wait --wait-timeout 300
nix_verify_baseline "${compose[@]}"
set_env NIX_INSTALL_PENDING false
if [ "$auth_mode" = oidc ]; then
  finish oidc
elif [ "$new_install" = true ]; then
  finish "$(env_get NIX_AUTH_SETUP_CODE)"
else
  finish -
fi
echo "Logs:    ${compose[*]} logs -f"
