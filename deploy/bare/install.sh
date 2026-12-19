#!/usr/bin/env bash
# Install or upgrade on a single Debian-family Linux machine with systemd and pgvector.
# The API serves the web application. By default, Versity uses /var/lib/nix/objects.
# Set NIX_STORAGE_PROVIDER=local on first install to use /var/lib/nix/storage directly.
#
#   curl -fsSL https://raw.githubusercontent.com/sianachi/nixsites/main/deploy/bare/install.sh \
#     | sudo bash -s -- https://nix.example.org
#
# The default origin is http://nix.localhost. Public HTTPS needs DNS and ports 80 and
# 443 for certificate provisioning, or --tls-cert <chain.pem> --tls-key <key.pem>.
# A private hostname gets a self-signed certificate unless you supply one.
# The installer uses PostgreSQL with pgvector and these directories.
#   /opt/nix       the release files and Node
#   /etc/nix       settings and every generated secret: back this up
#   /var/lib/nix   uploaded files, sign-in keys and companion data: back this up with the database
#
# Re-running upgrades: state is kept, migrations run, services restart on the new release.
#   --version <tag>   release to install (default: the latest GitHub release)
# NIX_SOURCE_DIR=<checkout> uses that checkout's deploy/ files; NIX_ARTIFACT_DIR=<dir> uses release
# files already on disk (scripts/release-artifacts.sh) instead of downloading them.
#
# Not included: the remote MCP server and sites. Both need the Docker or Kubernetes install.
set -euo pipefail

repo=${NIX_REPO:-sianachi/nixsites}
versitygw_version=1.7.0
version= origin= tls_cert= tls_key=
die() { printf 'install: %s\n' "$*" >&2; exit 2; }
warn() { printf 'install: %s\n' "$*" >&2; }
say() { printf '\ninstall: %s\n' "$*"; }

while [ $# -gt 0 ]; do
  case "$1" in
    --tls-cert) tls_cert=${2:?}; shift 2 ;;
    --tls-key) tls_key=${2:?}; shift 2 ;;
    --version) version=${2:?}; shift 2 ;;
    -h|--help) echo 'usage: install.sh [--version <tag>] [--tls-cert <chain.pem> --tls-key <key.pem>] [origin]'; exit 0 ;;
    -*) die "unknown option $1" ;;
    *) [ -z "$origin" ] || die 'one origin only'; origin=$1; shift ;;
  esac
done
[ "$(id -u)" = 0 ] || die 'run as root (sudo)'
[ -d /run/systemd/system ] || die 'this machine does not run systemd'
command -v apt-get >/dev/null 2>&1 || die 'this script needs apt (Ubuntu or Debian)'
case "$(uname -m)" in
  x86_64) rid=linux-x64 node_arch=x64 gw_arch=x86_64 ;;
  aarch64|arm64) rid=linux-arm64 node_arch=arm64 gw_arch=arm64 ;;
  *) die "no release for $(uname -m)" ;;
esac

origin=${origin:-http://nix.localhost}
[[ "$origin" =~ ^(https?)://([a-z0-9.-]+)(:([0-9]+))?/?$ ]] || die "origin must be http(s)://host[:port], got $origin"
scheme=${BASH_REMATCH[1]} host=${BASH_REMATCH[2]} port=${BASH_REMATCH[4]:-}
origin="$scheme://$host${port:+:$port}"
# Core refuses a plain-http origin anywhere else: the session cookie would travel in the clear.
if [ "$scheme" = http ] && [[ "$host" != *.localhost ]]; then
  die "a plain-http origin is only allowed for a .localhost try-out; use https:// for $host"
fi

# ── Packages ───────────────────────────────────────────────────────────────────
say 'installing packages'
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y -qq --no-install-recommends ca-certificates curl openssl jq tar xz-utils postgresql >/dev/null
pg_major=$(pg_lsclusters -h | awk 'NR==1 { print $1 }')
[ -n "$pg_major" ] || die 'no Postgres cluster found after installing postgresql'
# Core is built with globalization on, so it needs ICU; the package name carries the version.
icu=$(apt-cache pkgnames libicu | grep -E '^libicu[0-9]+$' | sort -V | tail -1)
apt-get install -y -qq --no-install-recommends "postgresql-$pg_major-pgvector" "$icu" >/dev/null \
  || die "could not install postgresql-$pg_major-pgvector and $icu; Nix needs the pgvector extension and ICU"
systemctl enable --now postgresql >/dev/null 2>&1

# ── Release files ──────────────────────────────────────────────────────────────
if [ -z "$version" ]; then
  version=$(curl -fsSL "https://api.github.com/repos/$repo/releases/latest" | jq -r '.tag_name // empty')
  [ -n "$version" ] || die "no release found for $repo; pass --version"
fi
[[ $version =~ ^[a-zA-Z0-9][a-zA-Z0-9._-]*$ ]] || die 'invalid release tag'
umask 077
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
release=/opt/nix/releases/$version
mkdir -p /opt/nix/bin /opt/nix/releases /etc/nix
chmod 755 /opt/nix /opt/nix/bin /opt/nix/releases
# $1: release file name. Prints the path of a local copy.
artifact() {
  if [ -n "${NIX_ARTIFACT_DIR:-}" ]; then
    [ -f "$NIX_ARTIFACT_DIR/$1" ] || die "NIX_ARTIFACT_DIR has no $1"
    echo "$NIX_ARTIFACT_DIR/$1"
  else
    curl -fsSL -o "$work/$1" "https://github.com/$repo/releases/download/$version/$1" \
      || die "release $version has no $1 (releases before the first one with plain files cannot be installed this way)"
    echo "$work/$1"
  fi
}
if [ ! -f "$release/.ready" ]; then
  say "fetching release $version"
  if [ -d "$release" ] && [ "$(readlink /opt/nix/current || true)" = "$release" ]; then
    die 'use the installer that matches the release, or upgrade to a new version'
  fi
  rm -rf "$release"
  mkdir -p "$release/core" "$release/node" "$release/web" "$release/deploy"
  tar -xzf "$(artifact "nix-core-$version-$rid.tar.gz")" -C "$release/core"
  tar -xzf "$(artifact "nix-node-$version.tar.gz")" -C "$release/node"
  tar -xzf "$(artifact "nix-web-$version.tar.gz")" -C "$release/web"
  if [ -n "${NIX_SOURCE_DIR:-}" ]; then
    cp -R "$NIX_SOURCE_DIR/deploy/seed" "$NIX_SOURCE_DIR/deploy/compose" "$NIX_SOURCE_DIR/deploy/bare" "$release/deploy/"
  else
    curl -fsSL "https://github.com/$repo/archive/$version.tar.gz" \
      | tar -xz -C "$release/deploy" --strip-components=2 --wildcards '*/deploy/seed' '*/deploy/compose' '*/deploy/bare'
  fi
  [ -f "$release/deploy/bare/prepare.sh" ] || die 'use the installer from the requested release'
  chmod -R a+rX "$release"
  touch "$release/.ready"
fi
if [ ! -x /opt/nix/node/bin/node ]; then
  say 'fetching Node 22'
  sums=$(curl -fsSL https://nodejs.org/dist/latest-v22.x/SHASUMS256.txt)
  node_file=$(awk -v suffix="-linux-$node_arch.tar.xz" 'index($2, suffix) { print $2 }' <<<"$sums")
  curl -fsSL -o "$work/$node_file" "https://nodejs.org/dist/latest-v22.x/$node_file"
  (cd "$work" && grep " $node_file\$" <<<"$sums" | sha256sum -c --quiet -) || die "checksum mismatch for $node_file"
  mkdir -p /opt/nix/node
  tar -xJf "$work/$node_file" -C /opt/nix/node --strip-components=1
  chmod -R a+rX /opt/nix/node
fi

# ── State ──────────────────────────────────────────────────────────────────────
id nix >/dev/null 2>&1 || useradd --system --home-dir /var/lib/nix --shell /usr/sbin/nologin nix
as_postgres() { runuser -u postgres -- env PGOPTIONS=--client-min-messages=warning psql -X -q -v ON_ERROR_STOP=1 "$@"; }
database=$(as_postgres -d postgres -tAc "SELECT 1 FROM pg_database WHERE datname = 'nix'")
chgrp nix /etc/nix && chmod 750 /etc/nix
secrets=/etc/nix/secrets.env
secret() { openssl rand -hex "$1"; }
# shellcheck source=deploy/compose/state.sh
source "$release/deploy/compose/state.sh"
new_install=false
if [ ! -f "$secrets" ]; then
  [[ -z $database && ! -e /etc/nix/core.env && ! -e /etc/nix/storage.env && ! -d /var/lib/nix/objects &&
    ! -e /var/lib/nix/storage/.nix-store && ! -e /opt/nix/current ]] || die 'existing installation without secrets, restore /etc/nix first'
  new_install=true
  nix_new_storage "$origin"
  say "writing $secrets"
  # SEC1 DER for P-256: the private scalar is at offset 7, the public point the last 65 bytes.
  vapid_der=$(mktemp)
  openssl ecparam -name prime256v1 -genkey -noout | openssl ec -outform DER -out "$vapid_der" 2>/dev/null
  [ "$(wc -c < "$vapid_der" | tr -d ' ')" = 121 ] || die 'unexpected EC key encoding for the VAPID pair'
  cat > "$secrets" <<EOF
# Written by deploy/bare/install.sh. Every value is a secret for this install; back this file up.
origin=$origin
setup_code=$(secret 8)
pg_app=$(secret 24)
pg_migrator=$(secret 24)
pg_collab=$(secret 24)
internal_secret=$(secret 32)
forms_key=$(secret 32)
vapid_private=$(dd if="$vapid_der" bs=1 skip=7 count=32 2>/dev/null | openssl base64 -A | tr '+/' '-_' | tr -d '=')
vapid_public=$(tail -c 65 "$vapid_der" | openssl base64 -A | tr '+/' '-_' | tr -d '=')
initial_storage=$NIX_STORAGE_PROVIDER
initial_bundled=$NIX_BUNDLED_VERSITY
token_key_id=nix-core-$(date +%Y-%m)
EOF
  rm -f "$vapid_der"
fi
# Only this script writes the file, and every value is hex, base64url or the checked origin.
installed_origin=$origin
# shellcheck disable=SC1090
. "$secrets"
[ "$origin" = "$installed_origin" ] || die "$secrets was written for $origin; pass that origin"
key_file=/etc/nix/core-access-token.pem
if [[ $new_install = false && -e /opt/nix/current ]]; then
  [[ $database = 1 && -f $key_file && -d /var/lib/nix/data-protection ]] || die 'restore the matching database and signing keys first'
fi
[ -f "$key_file" ] || openssl ecparam -name prime256v1 -genkey -noout -out "$key_file"
chgrp nix "$key_file" && chmod 640 "$key_file"

install -d -o nix -g nix -m 700 /var/lib/nix /var/lib/nix/data-protection /var/lib/nix/companion /var/lib/nix/tls
# shellcheck source=deploy/bare/prepare.sh
source "$release/deploy/bare/prepare.sh"
core=http://127.0.0.1:8080 collab=http://127.0.0.1:8100
cat > /etc/nix/core.env <<EOF
NIX_RELEASE_VERSION=$version
ASPNETCORE_ENVIRONMENT=Production
ASPNETCORE_URLS=$core
DOTNET_gcServer=0
ConnectionStrings__Nix=Host=127.0.0.1;Port=5432;Database=nix;Username=nix_app;Password=$pg_app
Nix__InternalSecret=$internal_secret
Nix__Pets__WorkerUrl=http://127.0.0.1:8302
Nix__Collaboration__BaseUrl=$collab
NIX_STORAGE_PROVIDER=$NIX_STORAGE_PROVIDER
NIX_STORAGE_ID=$NIX_STORAGE_ID
NIX_STORAGE_PATH=/var/lib/nix/storage
Nix__Web__Enabled=true
Nix__Web__PrivateLoopback=true
Nix__Web__PublicLoopback=$loopback
Nix__Web__Root=/opt/nix/current/web
Nix__Web__BehindProxy=false
Nix__Web__CertificateDirectory=/var/lib/nix/tls
Nix__Web__CertificatePassword=$NIX_TLS_PASSWORD
Nix__Web__CertificatePath=$certificate
Nix__Web__CertificateEmail=${NIX_TLS_EMAIL:-admin@$host}
NIX_RELEASE_COMMIT=$version
Nix__PublicForms__SigningKey=$forms_key
Nix__ForwardedHeaders__KnownNetworks=127.0.0.0/8
Nix__ForwardedHeaders__ForwardLimit=1
Nix__RateLimits__WritesPerMinute=120
Nix__RateLimits__PublicFormSubmissionsPerMinute=20
Nix__RateLimits__SuggestionsPerMinute=60
Nix__Push__VapidPublicKey=$vapid_public
Nix__Push__VapidPrivateKey=$vapid_private
Nix__Push__VapidSubject=mailto:admin@$host
Nix__Workers__InstanceId=nix-api
Nix__GoWorkers__ExportEnabled=true
Nix__GoWorkers__ImportEnabled=true
Nix__Auth__Mode=local
Nix__Auth__SetupCode=$setup_code
Nix__Bff__PublicOrigin=$origin
Nix__Bff__DataProtectionKeysPath=/var/lib/nix/data-protection
Nix__AccessTokens__Issuer=$origin
Nix__AccessTokens__Audience=nix
Nix__AccessTokens__KeyId=$token_key_id
Nix__AccessTokens__SigningKeyPemFile=$key_file
Nix__AccessTokens__LifetimeMinutes=10
EOF
if [[ $NIX_STORAGE_PROVIDER = s3 ]]; then
  if [[ $NIX_BUNDLED_VERSITY = true ]]; then
    echo 'Nix__Web__VersityUpstream=http://127.0.0.1:7070' >> /etc/nix/core.env
    if [[ -n $certificate ]]; then
      echo 'SSL_CERT_FILE=/etc/nix/origin.crt' >> /etc/nix/core.env
    fi
  fi
  cat >> /etc/nix/core.env <<EOF
Nix__ObjectStorage__Endpoint=$(nix_read_setting "$storage" NIX_OBJECT_STORE_ENDPOINT)
Nix__ObjectStorage__PublicOrigin=$(nix_read_setting "$storage" NIX_OBJECT_STORE_PUBLIC_ORIGIN)
Nix__ObjectStorage__Region=$(nix_read_setting "$storage" NIX_OBJECT_STORE_REGION)
Nix__ObjectStorage__Bucket=$(nix_read_setting "$storage" NIX_OBJECT_STORE_BUCKET)
Nix__ObjectStorage__AccessKey=$(nix_read_setting "$storage" NIX_OBJECT_STORE_ACCESS_KEY)
Nix__ObjectStorage__SecretKey=$(nix_read_setting "$storage" NIX_OBJECT_STORE_SECRET_KEY)
EOF
fi
cat > /etc/nix/node.env <<EOF
NIX_RELEASE_VERSION=$version
NODE_ENV=production
NIX_NODE_ROLES=collab,companion
NIX_COLLAB_HOST=127.0.0.1
NIX_COLLAB_PORT=8100
NIX_COLLAB_DATABASE_URL=postgresql://nix_collab:$pg_collab@127.0.0.1:5432/nix
NIX_COLLAB_CORE_BASE_URL=$core
NIX_COLLAB_INTERNAL_SECRET=$internal_secret
NIX_COLLAB_OIDC_ISSUERS=$origin|$core/public/v1/auth/jwks
NIX_COLLAB_OIDC_AUDIENCE=nix
NIX_COLLAB_REAUTH_SECONDS=60
NIX_COLLAB_MAX_RESIDENT_MB=256
NIX_COLLAB_MAX_DOCS=200
NIX_COMPANION_DATA_DIR=/var/lib/nix/companion
NIX_COMPANION_INTERNAL_SECRET=$internal_secret
NIX_COMPANION_API_URL=$core
NIX_COMPANION_ADDRESS=127.0.0.1:8302
NIX_COMPANION_SERVER_TOOLS=off
NIX_COMPANION_COLLAB_URL=$collab
EOF
chmod 600 /etc/nix/*.env

# ── Database ───────────────────────────────────────────────────────────────────
say 'preparing the database'
seed=$release/deploy/seed
for service in nix-api nix-node; do
  if [ -e "/etc/systemd/system/$service.service" ]; then systemctl stop "$service"; fi
done
if [ -f /etc/caddy/Caddyfile ] && grep -q 'Written by deploy/bare/install.sh' /etc/caddy/Caddyfile; then
  systemctl disable --now caddy
fi
if [[ $NIX_BUNDLED_VERSITY = false && -f /etc/systemd/system/nix-objects.service ]]; then
  systemctl disable --now nix-objects
fi
if [[ -f /etc/systemd/system/nix-ingress.service ]]; then
  systemctl disable --now nix-ingress
fi
as_postgres -d postgres -v app_password="$pg_app" -v migrator_password="$pg_migrator" \
  -v collab_password="$pg_collab" -v db_name=nix -f "$seed/seed.sql" >/dev/null
[ "$(as_postgres -d postgres -tAc "SELECT 1 FROM pg_database WHERE datname = 'nix'")" = 1 ] \
  || as_postgres -d postgres -c 'CREATE DATABASE nix OWNER nix_migrator' >/dev/null
as_postgres -d nix -v db_name=nix -f "$seed/seed_database.sql" >/dev/null

as_postgres -d nix -f "$seed/retired_browser_jobs.sql"
say 'running migrations'
migrator_url=postgresql://nix_migrator:$pg_migrator@127.0.0.1:5432/nix
runuser -u nix -- env "NIX_MIGRATOR_CONNECTION_STRING=Host=127.0.0.1;Port=5432;Database=nix;Username=nix_migrator;Password=$pg_migrator" \
  "$release/core/Nix.Migrator"
runuser -u nix -- psql -X -v ON_ERROR_STOP=1 -f "$seed/seed_template_presets.sql" "$migrator_url" >/dev/null
(cd "$release/node/apps/collab" && runuser -u nix -- env "NIX_COLLAB_MIGRATOR_CONNECTION_STRING=$migrator_url" \
  /opt/nix/node/bin/node --experimental-strip-types src/migrate-documents.ts)

# ── Services ───────────────────────────────────────────────────────────────────
ln -sfn "$release" /opt/nix/current
# $1: unit name, $2: description, $3: env file, $4: working directory, $5: command.
unit() {
  cat > "/etc/systemd/system/$1.service" <<EOF
[Unit]
Description=$2
After=network-online.target postgresql.service
Wants=network-online.target

[Service]
User=nix
Group=nix
AmbientCapabilities=${6:-}
EnvironmentFile=/etc/nix/$3
WorkingDirectory=$4
ExecStart=$5
Restart=always
RestartSec=3
TimeoutStopSec=60
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=strict
ProtectHome=true
ReadWritePaths=/var/lib/nix

[Install]
WantedBy=multi-user.target
EOF
}
services=(nix-api nix-node)
api_cap=CAP_NET_BIND_SERVICE
if [[ $NIX_BUNDLED_VERSITY = true ]]; then
  services+=(nix-objects)
  unit nix-objects 'Nix object store' objects.env /var/lib/nix '/opt/nix/bin/versitygw --port 127.0.0.1:7070 posix /var/lib/nix/objects'
fi
unit nix-api 'Nix Core and web' core.env /opt/nix/current/core /opt/nix/current/core/Nix.Api "$api_cap"
unit nix-node 'Nix collaboration and companion' node.env /opt/nix/current/node \
  '/opt/nix/node/bin/node --experimental-strip-types apps/node-host/src/index.ts'

chmod 644 /etc/systemd/system/nix-*.service

say "starting Nix $version"
# Ensure the host can resolve its own local public origin.
if [[ "$host" == *.localhost ]] && ! getent hosts "$host" >/dev/null; then
  echo "127.0.0.1 $host" >> /etc/hosts
fi
systemctl daemon-reload
systemctl enable --quiet "${services[@]}"
systemctl restart "${services[@]}"
# $1: name, $2: URL, $3: extra curl option. Waits two minutes for it to answer.
wait_for() {
  local deadline=$((SECONDS + 120))
  local -a options=()
  if [[ -n ${3:-} ]]; then options=(--cacert "$3"); fi
  until curl -fsS "${options[@]}" -o /dev/null "$2" 2>/dev/null; do
    [ "$SECONDS" -lt "$deadline" ] || die "$1 did not start; see: journalctl -u $1 -n 50"
    sleep 2
  done
}
wait_for nix-api "$core/healthz"
wait_for nix-node "$collab/healthz"
wait_for nix-node http://127.0.0.1:8302/healthz
wait_for nix-api "$origin/web-config.json" "$tls_check"

printf '\nNix is running at %s\n\n' "$origin"
if [ "$new_install" = true ]; then
  printf '  Open this link to create the first account (it becomes the administrator):\n\n    %s/setup#code=%s\n\n' "$origin" "$setup_code"
else
  echo "  Sign in with your email and password. The setup code is setup_code in $secrets."
fi
echo '  Add people from People in the settings; they get a one-time link to set a password.'
printf '\nSettings: /etc/nix   Data: /var/lib/nix and the Postgres database "nix"\n'
echo 'Upgrade:  run this installer again with --version <newer release>'
echo 'Logs:     journalctl -u nix-api -u nix-node -f'
