#!/usr/bin/env bash
# Prerequisite checks in deploy/install.sh. Stubs stand in for Docker and the other tools,
# so this does not start a stack or talk to the network.
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)
cd "$root"
bash_bin=$(command -v bash)
bash -n deploy/install.sh

fixture=$(mktemp -d)
trap 'rm -rf "$fixture"' EXIT
empty=$fixture/empty
bin=$fixture/bin
src=$fixture/src
state=$fixture/state
called=$fixture/called
mkdir -p "$empty" "$bin" "$src"

stub() {
  printf '%s\n' "$2" > "$bin/$1"
  chmod +x "$bin/$1"
}

# Present on PATH, but any real invocation is a failure we can see.
stub curl '#!/bin/sh
printf curl >> "'"$called"'"
exit 1'
stub openssl '#!/bin/sh
exit 0'
stub jq '#!/bin/sh
exit 0'

assert_ok() {
  if [ "$code" -ne 0 ]; then
    printf 'expected success, got %s\n%s\n' "$code" "$out" >&2
    exit 1
  fi
}
assert_fail() {
  if [ "$code" -eq 0 ]; then
    printf 'expected failure\n%s\n' "$out" >&2
    exit 1
  fi
}
assert_has() {
  if ! printf '%s\n' "$out" | grep -F -q -- "$1"; then
    printf 'expected to find: %s\n%s\n' "$1" "$out" >&2
    exit 1
  fi
}
assert_lacks() {
  if printf '%s\n' "$out" | grep -F -q -- "$1"; then
    printf 'did not expect: %s\n%s\n' "$1" "$out" >&2
    exit 1
  fi
}

run() {
  set +e
  out=$(env -u NIX_SOURCE_DIR PATH="$1" "$bash_bin" deploy/install.sh "${@:2}" 2>&1)
  code=$?
  set -e
}

# Flags still win, and help does not need the tools.
run "$empty" --help
assert_ok
assert_has 'usage: install.sh'

run "$empty" --not-a-flag
assert_fail
assert_has 'unknown option --not-a-flag'
assert_lacks 'missing'

run "$empty" --version
assert_fail
assert_lacks 'missing'

# Every missing tool is named, and nothing is created yet.
rm -rf "$state"
run "$empty" --dir "$state"
assert_fail
assert_has 'missing curl, openssl, jq, docker'
assert_lacks 'downloading release'
[ ! -e "$state" ]

# Compose is its own missing piece once the docker binary is there.
stub docker '#!/bin/sh
exit 1'
run "$bin" --dir "$state"
assert_fail
assert_has 'missing Docker Compose plugin (docker compose)'
assert_lacks 'cannot reach the Docker daemon'
[ ! -e "$state" ]

# Daemon down fails before the state directory or a download.
stub docker '#!/bin/sh
if [ "$1" = compose ] && [ "$2" = version ]; then exit 0; fi
exit 1'
: > "$called"
run "$bin" --dir "$state" --version v0.0.0
assert_fail
assert_has 'cannot reach the Docker daemon'
assert_lacks 'GiB available'
[ ! -s "$called" ]
[ ! -e "$state" ]

# Under about 0.75 GiB, warn and carry on. The empty source dir is what stops the run.
docker_mem() {
  stub docker "#!/bin/sh
if [ \"\$1\" = compose ] && [ \"\$2\" = version ]; then exit 0; fi
if [ \"\$1\" = info ]; then printf '%s\\n' '$1'; exit 0; fi
exit 1"
}
run_mem() {
  : > "$called"
  rm -rf "$state"
  set +e
  out=$(env PATH="$bin:/usr/bin:/bin" NIX_SOURCE_DIR="$src" "$bash_bin" deploy/install.sh --dir "$state" --version v0.0.0 2>&1)
  code=$?
  set -e
}
docker_mem 536870912
run_mem
assert_fail
assert_has 'Docker has 0.5 GiB available. Give it at least 1 GB, or the stack can run out of memory.'
assert_has 'NIX_SOURCE_DIR has no deploy/compose.prod.yml'
assert_lacks 'missing'
[ ! -s "$called" ]
[ -d "$state" ]

# 0.75 GiB is the floor (a 1 GB Docker Desktop VM reports a little less). One byte under warns.
docker_mem 805306367
run_mem
assert_fail
assert_has 'GiB available'

docker_mem 805306368
run_mem
assert_fail
assert_lacks 'GiB available'
assert_has 'NIX_SOURCE_DIR has no deploy/compose.prod.yml'

docker_mem 17179869184
run_mem
assert_fail
assert_lacks 'warning:'

docker_mem 'not-a-number'
run_mem
assert_fail
assert_has 'could not read how much memory Docker has'
assert_has 'NIX_SOURCE_DIR has no deploy/compose.prod.yml'

# Kubernetes keeps its own tools and does not ask for Docker or its memory.
rm -f "$bin/docker"
run "$bin" --kubernetes --version v0.0.0 --dir "$state" https://nix.example.org
assert_fail
assert_has 'missing kubectl, envsubst (gettext)'
assert_lacks 'docker'
assert_lacks 'GiB'

stub kubectl '#!/bin/sh
exit 0'
stub envsubst '#!/bin/sh
exit 0'
: > "$called"
rm -rf "$state"
set +e
out=$(env PATH="$bin:/usr/bin:/bin" NIX_SOURCE_DIR="$src" "$bash_bin" deploy/install.sh \
  --kubernetes --ingress-class demo --storage-class demo --pod-cidr 10.0.0.0/16 \
  --version v0.0.0 --dir "$state" https://nix.example.org 2>&1)
code=$?
set -e
assert_fail
assert_has 'NIX_SOURCE_DIR has no deploy/compose.prod.yml'
assert_lacks 'missing'
assert_lacks 'unknown option'
assert_lacks 'GiB'
[ ! -s "$called" ]

# ── Sign-in modes ──────────────────────────────────────────────────────────────
# A recording Docker stands in for the daemon; real openssl and jq generate the keys.
dlog=$fixture/docker.log
real=$fixture/real
mkdir -p "$real"
cat > "$real/docker" <<STUB
#!/bin/sh
printf '%s\n' "\$*" >> "$dlog"
case "\$*" in
  *"-f -") cat > "$fixture/seed-stdin" ;;
  *"-e READ_SECRET_KEY nix-storage-init -es")
    printf '%s' "\$READ_SECRET_KEY" > "$fixture/reader-env"
    cat > "$fixture/reader-stdin" ;;
esac
case "\$*" in
  "info --format"*) echo 17179869184 ;;
  "volume inspect "*-versity-data) [ "\${MISSING_BUCKET:-0}" != 1 ] || exit 1 ;;
  *"SELECT 1 FROM pg_database"*) echo 1 ;;
  *"ps --status running --services"*)
    printf 'postgres\nnix-api\nnix-node\n'
    if [ "\${NIX_BUNDLED_VERSITY:-}" = true ]; then
      if [ "\${MISSING_GATEWAY:-}" != 1 ]; then echo nix-versitygw; fi
    fi ;;
esac
exit 0
STUB
chmod +x "$real/docker"
stub curl '#!/bin/sh
exit 1'
rm -f "$bin/openssl" "$bin/jq" "$bin/kubectl" "$bin/envsubst"
run_install() {
  : > "$dlog"
  set +e
  out=$(env PATH="$real:$bin:/usr/bin:/bin:/opt/homebrew/bin:/usr/local/bin" NIX_SOURCE_DIR="$root" "$bash_bin" deploy/install.sh \
    --dir "$sdir" --version v0.0.0 "$@" 2>&1)
  code=$?
  set -e
}
assert_log_has() { grep -F -q -- "$1" "$dlog" || { printf 'expected in docker calls: %s\n%s\n' "$1" "$(cat "$dlog")" >&2; exit 1; }; }
assert_log_lacks() { ! grep -F -q -- "$1" "$dlog" || { printf 'unexpected in docker calls: %s\n' "$1" >&2; exit 1; }; }
env_val() { sed -n "s|^$1=||p" "$sdir/nix.env"; }

# A missing state file or a failed lookup must not turn a Kubernetes upgrade into first setup.
stub kubectl '#!/bin/sh
case "$*" in
  cluster-info) exit 0 ;;
  *"get deployment nix-api"*)
    if [ "$KUBE_TEST" = installed ]; then echo deployment.apps/nix-api; fi
    exit 0 ;;
  *"get secret nix-db"*) echo "database lookup failed" >&2; exit 1 ;;
  *) echo "unexpected cluster change" >&2; exit 1 ;;
esac'
stub envsubst '#!/bin/sh
exit 1'
sdir=$fixture/missing-cluster-state
KUBE_TEST=installed run_install --kubernetes https://nix.example.org
assert_fail
assert_has 'Existing installation. Restore'
[ ! -e "$sdir/kubernetes.env" ]
KUBE_TEST=unreadable run_install --kubernetes --ingress-class demo --storage-class demo --pod-cidr 10.0.0.0/16 https://nix.example.org
assert_fail
assert_has 'database lookup failed'
assert_lacks 'creating secrets'
assert_lacks 'unexpected cluster change'

# A fresh install provisions the gateway once and preserves its credentials on upgrade.
sdir=$fixture/bundled
run_install http://nix.localhost
assert_ok
[ "$(env_val NIX_STORAGE_PROVIDER)" = s3 ]
[ "$(env_val NIX_BUNDLED_VERSITY)" = true ]
[ "$(env_val COMPOSE_PROFILES)" = versity ]
[ "$(env_val NIX_OBJECT_STORE_ENDPOINT)" = http://nix.localhost ]
[ "$(env_val NIX_OBJECT_STORE_PUBLIC_ORIGIN)" = http://nix.localhost ]
[ "$(env_val NIX_OBJECT_STORE_BUCKET)" = nix-worker-jobs ]
gateway_key=$(env_val NIX_OBJECT_STORE_ACCESS_KEY)
gateway_secret=$(env_val NIX_OBJECT_STORE_SECRET_KEY)
[[ $gateway_key = nix-* && $gateway_secret =~ ^[a-f0-9]{64}$ ]]
assert_lacks "$gateway_secret"
assert_log_lacks "$gateway_secret"
assert_log_lacks 'compose.legacy.yml'
assert_log_has 'NIX_INITIALIZE_STORAGE=true nix-storage-init'
assert_log_has 'ps --status running --services'
run_install http://nix.localhost
assert_ok
[ "$(env_val NIX_OBJECT_STORE_ACCESS_KEY)" = "$gateway_key" ]
[ "$(env_val NIX_OBJECT_STORE_SECRET_KEY)" = "$gateway_secret" ]
assert_log_has 'NIX_INITIALIZE_STORAGE=false nix-storage-init'
MISSING_GATEWAY=1 run_install http://nix.localhost
assert_fail
assert_has 'Unexpected running services'
NIX_STORAGE_PROVIDER=local run_install http://nix.localhost
assert_fail
assert_has 'Provider differs'
assert_log_lacks 'stop nix-node'

# External buckets never start a second gateway or generate replacement credentials.
(
  sdir=$fixture/external
  export NIX_OBJECT_STORE_ENDPOINT=https://objects.example.org
  NIX_OBJECT_STORE_PUBLIC_ORIGIN=$NIX_OBJECT_STORE_ENDPOINT NIX_OBJECT_STORE_BUCKET=assets \
    NIX_OBJECT_STORE_ACCESS_KEY=external NIX_OBJECT_STORE_SECRET_KEY=outside run_install https://nix.example.org
  assert_ok
  [ "$(env_val NIX_STORAGE_PROVIDER)" = s3 ]
  [ "$(env_val NIX_BUNDLED_VERSITY)" = false ]
  [ "$(env_val NIX_OBJECT_STORE_SECRET_KEY)" = outside ]
  [ -z "$(env_val COMPOSE_PROFILES)" ]
  assert_log_lacks nix-versitygw
  assert_log_lacks nix-storage-init
  unset NIX_OBJECT_STORE_ENDPOINT
  run_install https://nix.example.org
  assert_ok
  [ "$(env_val NIX_OBJECT_STORE_SECRET_KEY)" = outside ]
  assert_log_lacks nix-versitygw
  sdir=$fixture/partial
  NIX_OBJECT_STORE_ENDPOINT=https://objects.example.org run_install https://nix.example.org
  assert_fail
  assert_has 'external S3 requires'
  test ! -e "$sdir/nix.env"
  NIX_BUNDLED_VERSITY=true NIX_OBJECT_STORE_ENDPOINT=https://objects.example.org run_install https://nix.example.org
  assert_fail
  assert_has 'Bundled Versity'
  test ! -e "$sdir/nix.env"
  NIX_STORAGE_PROVIDER=local NIX_OBJECT_STORE_PUBLIC_ORIGIN=https://objects.example.org run_install https://nix.example.org
  assert_fail
  assert_has 'Remove S3 settings'
  test ! -e "$sdir/nix.env"
)

# Local storage remains an explicit three-container choice. Browser sign-in is local with either provider.
sdir=$fixture/new
NIX_STORAGE_PROVIDER=local run_install http://nix.localhost
assert_ok
[ "$(env_val NIX_AUTH_MODE)" = local ]
grep -q '^NIX_OIDC_ISSUER=$' "$sdir/nix.env"
grep -q '^NIX_OIDC_CLIENT_ID=$' "$sdir/nix.env"
case "$(env_val NIX_AUTH_SETUP_CODE)" in [0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f]*) ;; *) echo 'no setup code' >&2; exit 1 ;; esac
[ "$(env_val NIX_COLLAB_OIDC_AUDIENCE)" = nix ]
[ "$(env_val NIX_COLLAB_OIDC_ISSUERS)" = 'http://nix.localhost|http://nix-api:8080/public/v1/auth/jwks' ]
# The printed Logs command reads only the env file, so the image tags must be in it.
[ "$(env_val NIX_IMAGE_TAG)" = v0.0.0 ]
[ "$(env_val NIX_STORAGE_PROVIDER)" = local ]
[[ $(env_val NIX_STORAGE_ID) =~ ^[0-9a-f]{32}$ ]]
[ -z "$(env_val NIX_OBJECT_STORE_SECRET_KEY)" ]
[ -z "$(env_val COMPOSE_PROFILES)" ]
assert_log_lacks nix-versitygw
assert_log_lacks nix-storage-init
assert_log_has 'ps --status running --services'
assert_log_has 'NIX_INITIALIZE_STORAGE=true'
initial_id=$(env_val NIX_STORAGE_ID)
! grep -q -i -E 'OIDC_ISSUER|OIDC_CLIENT|AUTH_HOST|ADMIN_PASSWORD' "$sdir/nix.env"
assert_log_lacks nix-identity-bootstrap
assert_has 'http://nix.localhost/setup'
assert_has "$(env_val NIX_AUTH_SETUP_CODE)"
grep -q '^NIX_OIDC_ISSUER=$' "$sdir/nix.env"
grep -q '^NIX_OIDC_CLIENT_ID=$' "$sdir/nix.env"
assert_lacks 'auth.nix.localhost'

# The psql input keeps quotes and backslashes literal and refuses broken assignments.
(
  source deploy/compose/state.sh
  nix_seed_passwords "a'b\\c" fixture fixture > "$fixture/quoted-seed"
  grep -qxF "\\set app_password 'a\\'b\\\\c'" "$fixture/quoted-seed"
  for invalid in '' $'a\nb' $'a\rb'; do
    if nix_seed_passwords fixture "$invalid" fixture >/dev/null 2>"$fixture/seed-error"; then exit 1; fi
    grep -qxF 'A nonempty, single-line migrator database password is required.' "$fixture/seed-error"
  done
)
# Database passwords reach psql over stdin, never as arguments.
for name in app migrator collab; do
  password=$(env_val "NIX_PG_$(echo "$name" | tr a-z A-Z)_PASSWORD")
  assert_log_lacks "$password"
  grep -qxF "\\set ${name}_password '$password'" "$fixture/seed-stdin"
done

# Running it again upgrades and does not print the code a second time.
run_install http://nix.localhost
assert_ok
assert_lacks "$(env_val NIX_AUTH_SETUP_CODE)"
assert_has 'NIX_AUTH_SETUP_CODE'
[ "$(env_val NIX_STORAGE_ID)" = "$initial_id" ]
assert_log_lacks 'NIX_INITIALIZE_STORAGE=true'
assert_log_has 'stop nix-node nix-api'
assert_log_has 'com.docker.compose.service=nix-pet-browser'

# An outside provider the operator runs (an issuer) keeps working.
sdir=$fixture/own
mkdir -p "$sdir"
touch "$sdir/core-access-token.pem"
cat > "$sdir/nix.env" <<ENV
NIX_PUBLIC_ORIGIN=https://nix.example.org
NIX_PUBLIC_HOST=nix.example.org
NIX_OBJECT_STORE_ENDPOINT=https://nix.example.org
NIX_OBJECT_STORE_PUBLIC_ORIGIN=https://nix.example.org
NIX_OBJECT_STORE_ACCESS_KEY=key
NIX_OBJECT_STORE_SECRET_KEY=kept
NIX_OBJECT_STORE_BUCKET=nix-worker-jobs
COMPOSE_PROFILES=pet-browser
NIX_AUTH_MODE=oidc
NIX_OIDC_ISSUER=https://sso.example.org
NIX_OIDC_CLIENT_ID=abc
NIX_PG_APP_PASSWORD=a
NIX_PG_MIGRATOR_PASSWORD=b
NIX_PG_COLLAB_PASSWORD=c
ENV
run_install https://nix.example.org
assert_ok
assert_has 'Sign in with your identity provider'
assert_log_lacks nix-identity-bootstrap
[ "$(env_val NIX_STORAGE_PROVIDER)" = s3 ]
[ "$(env_val NIX_OBJECT_STORE_SECRET_KEY)" = kept ]
[ "$(env_val COMPOSE_PROFILES)" = versity,mcp ]
assert_log_has 'nix-storage-init'
assert_log_lacks 'compose.legacy.yml'
assert_log_has 'NIX_INITIALIZE_STORAGE=false'
MISSING_BUCKET=1 run_install https://nix.example.org
assert_fail
assert_has 'Restore the original Versity volume'
assert_log_lacks 'stop nix-node'

assert_log_lacks 'NIX_INITIALIZE_STORAGE=true'

(
  sdir=$fixture/managed
  NIX_SITES_DOMAIN=sites.localhost run_install http://nix.localhost
  assert_ok
  [ "$(env_val NIX_OBJECT_STORE_ENDPOINT)" = http://nix.localhost ]
  [ "$(env_val NIX_OBJECT_STORE_PUBLIC_ORIGIN)" = http://nix.localhost ]
  [ "$(env_val NIX_SITES_S3_ENDPOINT)" = http://nix-versitygw:7070 ]
  [ -n "$(env_val NIX_SITES_READ_SECRET_KEY)" ]
  [ "$(env_val NIX_SITES_READ_ACCESS_KEY)" != "$(env_val NIX_OBJECT_STORE_ACCESS_KEY)" ]
)

# The public listener can keep the former private port on a standalone install.
(
  sdir=$fixture/public-8080
  run_install http://nix.localhost:8080
  assert_ok
  [ "$(env_val NIX_HTTP_PORT)" = 8080 ]
  [ "$(env_val NIX_PRIVATE_API_PORT)" = 8079 ]
  [ "$(env_val NIX_COLLAB_OIDC_ISSUERS)" = 'http://nix.localhost:8080|http://nix-api:8079/public/v1/auth/jwks' ]
  if docker compose version >/dev/null 2>&1; then
    docker compose -p t --env-file "$sdir/nix.env" -f deploy/compose.prod.yml -f deploy/compose.quickstart.yml config --format json |
      jq -e '.services["nix-api"] as $api
        | ($api.ports | map(.target)) == [8080]
        and $api.environment.Nix__Web__PrivatePort == "8079"
        and .services["nix-node"].environment.NIX_COLLAB_CORE_BASE_URL == "http://nix-api:8079"' >/dev/null
  fi
)

# A failed manual certificate replacement must preserve the working pair and PFX.
(
  sdir=$fixture/managed-tls
  run_install https://nix.localhost
  assert_ok
  cp -R "$sdir/tls" "$fixture/original-tls"
  openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes \
    -keyout "$fixture/replacement.key" -out "$fixture/replacement.crt" -days 1 \
    -subj /CN=nix.localhost -addext subjectAltName=DNS:nix.localhost 2>/dev/null
  run_install --tls-cert "$fixture/replacement.crt" --tls-key "$fixture/original-tls/origin.key" https://nix.localhost
  assert_fail
  assert_log_lacks 'stop nix-node'
  diff -qr "$fixture/original-tls" "$sdir/tls"
  cat "$fixture/replacement.crt" "$fixture/replacement.key" > "$fixture/bundle.pem"
  run_install --tls-cert "$fixture/bundle.pem" --tls-key "$fixture/replacement.key" https://nix.localhost
  assert_ok
  assert_log_has 'stop nix-node nix-api'
  cmp "$fixture/replacement.crt" "$sdir/tls/origin.crt"
  cmp "$fixture/replacement.key" "$sdir/tls/origin.key"
)

# A legacy quickstart can have the gateway's root account in the publication settings.
cat >> "$sdir/nix.env" <<ENV
NIX_SITES_ENABLED=true
NIX_SITES_DOMAIN=sites.example.org
NIX_SITES_READ_ACCESS_KEY=key
NIX_SITES_READ_SECRET_KEY=kept
ENV
run_install https://nix.example.org
assert_ok
reader=$(env_val NIX_SITES_READ_ACCESS_KEY)
reader_secret=$(env_val NIX_SITES_READ_SECRET_KEY)
[[ $reader = nix-sites-read-* && $reader_secret =~ ^[a-f0-9]{64}$ ]]
[[ $(env_val NIX_OBJECT_STORE_SECRET_KEY) = kept ]]
assert_log_has '-e READ_SECRET_KEY nix-storage-init -es'
[[ $(<"$fixture/reader-env") = "$reader_secret" ]]
cmp "$fixture/reader-stdin" deploy/seed/site-reader.sh
assert_log_lacks "$reader_secret"
assert_lacks "$reader_secret"
# A rotation must set the same restricted role as first boot and keep secrets out of curl arguments.
(
  bin=$fixture/reader-bin
  mkdir "$bin"
  stub curl '#!/bin/sh
set -eu
case "$*" in *"$READ_SECRET_KEY"*|*"$AWS_SECRET_ACCESS_KEY"*) exit 1 ;; esac
case "$*" in
  *update-user*) cat > "$REQUESTS/update"; printf "%s" "$UPDATE_STATUS" ;;
  *create-user*) cat > "$REQUESTS/create"; printf 201 ;;
  *) exit 1 ;;
esac'
  export PATH="$bin:$PATH" REQUESTS="$bin"
  export AWS_ACCESS_KEY_ID=storage-root AWS_SECRET_ACCESS_KEY=root-fixture
  export READ_ACCESS_KEY=site-reader READ_SECRET_KEY='reader&fixture'
  UPDATE_STATUS=200 sh deploy/seed/site-reader.sh
  test ! -e "$bin/create"
  grep -qF '<Role>user</Role>' "$bin/update"
  grep -qF '<Secret>reader&amp;fixture</Secret>' "$bin/update"
  UPDATE_STATUS=404 sh deploy/seed/site-reader.sh
  grep -qF '<Role>user</Role>' "$bin/create"
  grep -qF '<Secret>reader&amp;fixture</Secret>' "$bin/create"
)
run_install https://nix.example.org
assert_ok
[[ $(env_val NIX_SITES_READ_ACCESS_KEY) = "$reader" && $(env_val NIX_SITES_READ_SECRET_KEY) = "$reader_secret" ]]
(
  source deploy/compose/state.sh
  die() { echo "$*" >&2; exit 1; }
  sed 's/^NIX_SITES_READ_ACCESS_KEY=.*/NIX_SITES_READ_ACCESS_KEY=key/' "$sdir/nix.env" > "$fixture/unsafe"
  if (nix_deployment_state "$fixture/unsafe" production) 2>/dev/null; then exit 1; fi
  if (nix_deployment_state "$fixture/unsafe" quickstart) 2>/dev/null; then exit 1; fi
)
echo 'NIX_SITES_BUCKET=nix-worker-jobs' >> "$sdir/nix.env"
run_install https://nix.example.org
assert_fail
assert_has 'separate bucket'
assert_log_lacks 'stop nix-node'

sdir=$fixture/ambiguous
mkdir -p "$sdir"
printf 'NIX_PUBLIC_ORIGIN=https://nix.example.org\nNIX_AUTH_MODE=local\n' > "$sdir/nix.env"
run_install https://nix.example.org
assert_fail
assert_has 'Unknown existing storage'
assert_log_lacks 'stop nix-node'

# Compose gives exported variables priority over --env-file. Always use the saved store.
(
  source deploy/compose/state.sh
  die() { echo "$*" >&2; exit 1; }
  for kind in quickstart production; do
    export NIX_OBJECT_STORE_ENDPOINT=https://other.example.org NIX_OBJECT_STORE_PUBLIC_ORIGIN=https://other.example.org
    export NIX_OBJECT_STORE_REGION=wrong NIX_OBJECT_STORE_BUCKET=other NIX_OBJECT_STORE_ACCESS_KEY=other NIX_OBJECT_STORE_SECRET_KEY=other
    export NIX_SITES_BUCKET=other-sites
    nix_deployment_state "$fixture/bundled/nix.env" "$kind"
    [[ $NIX_STORAGE_PROVIDER = s3 && $NIX_BUNDLED_VERSITY = true ]]
    if env | grep -Eq '^(NIX_OBJECT_STORE_[A-Z_]+|NIX_SITES_BUCKET)='; then exit 1; fi
  done
)

# Switching a verified copy back to local must remove stale managed routing.
(
  source deploy/compose/state.sh
  die() { echo "$*" >&2; exit 1; }
  NIX_VERSITY_UPSTREAM=http://nix-versitygw:7070 NIX_SITES_S3_ENDPOINT=http://nix-versitygw:7070
  cp "$fixture/new/nix.env" "$fixture/switched"
  printf '%s\n' 'COMPOSE_PROFILES=mcp,versity,legacy-ingress' >> "$fixture/switched"
  printf '%s\n' 'NIX_COMPOSE_PROJECT=recovered' >> "$fixture/switched"
  unset NIX_COMPOSE_PROJECT
  nix_select_project "$fixture/switched"
  [[ $NIX_COMPOSE_PROJECT = recovered ]]
  if (NIX_COMPOSE_PROJECT=other nix_select_project "$fixture/switched") 2>/dev/null; then exit 1; fi
  nix_deployment_state "$fixture/switched" quickstart
  nix_write_state > "$fixture/derived"
  grep -qx 'COMPOSE_PROFILES=mcp' "$fixture/derived"
  for key in NIX_VERSITY_UPSTREAM NIX_VERSITY_SIGNING_ORIGIN NIX_SITES_S3_ENDPOINT; do
    grep -qx "$key=" "$fixture/derived"
  done
)

# The compose files parse in both shapes, with the env files install.sh writes.
if docker compose version >/dev/null 2>&1; then
  for shape in local oidc; do
    envf=$fixture/shape.env
    if [ "$shape" = local ]; then cp "$fixture/new/nix.env" "$envf"; else cp "$fixture/own/nix.env" "$envf"; fi
    files=(-f deploy/compose.prod.yml -f deploy/compose.quickstart.yml)
    NIX_IMAGE_TAG=x NIX_CORE_TOKEN_ISSUER=https://nix.example.org NIX_CORE_TOKEN_AUDIENCE=nix NIX_CORE_TOKEN_KEY_ID=k \
      NIX_CORE_TOKEN_SIGNING_KEY_FILE=/dev/null NIX_OBJECT_STORE_ENDPOINT=http://a NIX_OBJECT_STORE_PUBLIC_ORIGIN=http://a \
      NIX_OBJECT_STORE_BUCKET=a NIX_OBJECT_STORE_ACCESS_KEY=a NIX_OBJECT_STORE_SECRET_KEY=a NIX_PUBLIC_FORMS_SIGNING_KEY=a \
      NIX_INTERNAL_SECRET=a NIX_PG_SUPERUSER_PASSWORD=a NIX_PG_APP_PASSWORD=a NIX_PG_MIGRATOR_PASSWORD=a NIX_MIGRATOR_CONNECTION_STRING=a \
      NIX_CORE_DATABASE_URL=a NIX_COLLAB_DATABASE_URL=a NIX_COLLAB_MIGRATOR_CONNECTION_STRING=a CLOUDFLARE_TUNNEL_TOKEN=u \
      docker compose -p t --env-file "$envf" "${files[@]}" --profile bootstrap config --quiet
  done
  docker compose -p t --env-file "$fixture/bundled/nix.env" "${files[@]}" config --format json |
    jq -e '(.services | keys) == ["nix-api","nix-node","nix-versitygw","postgres"]
      and .services["nix-api"].environment.NIX_STORAGE_PROVIDER == "s3"
      and .services["nix-api"].environment.Nix__Web__BehindProxy == "false"
      and .services["nix-api"].environment.Nix__ObjectStorage__SecretKey == .services["nix-versitygw"].environment.ROOT_SECRET_KEY
      and .services["nix-api"].environment.Nix__Web__VersityUpstream == "http://nix-versitygw:7070"
      and (.services["nix-api"].ports | map(.target)) == [80]
      and (.services["nix-versitygw"].ports | length) == 0' >/dev/null
  docker compose -p t --env-file "$fixture/new/nix.env" "${files[@]}" config --format json > "$fixture/rendered.json"
  jq -e '(.services | keys) == ["nix-api","nix-node","postgres"]
    and .services["nix-api"].environment.NIX_STORAGE_PROVIDER == "local"
    and .services["nix-api"].environment.Nix__Web__BehindProxy == "false"
    and .services["nix-api"].environment.Nix__Web__McpUpstream == ""
    and .services["nix-api"].environment.Nix__Bff__PublicOrigin == "http://nix.localhost"
    and (.services["nix-api"].ports | all(.target != 8080))' "$fixture/rendered.json" >/dev/null
  NIX_MCP_PUBLIC_URL=http://nix.localhost/mcp docker compose -p t --profile mcp --env-file "$fixture/new/nix.env" "${files[@]}" config --format json |
    jq -e '.services["nix-mcp"].command == ["nixctl","mcp","--listen","0.0.0.0:8500"]
      and .services["nix-api"].environment.Nix__Web__McpUpstream == "http://nix-mcp:8500"' >/dev/null
fi

# A downloaded release is installed by its own copy of the installer, with the resolved version.
docker_mem 2147483648
rm -rf "$state"
mkdir -p "$state/src/v9.9.9/deploy"
: > "$state/src/v9.9.9/deploy/compose.prod.yml"
printf '%s\n' 'echo "release installer: $* delegated=$NIX_INSTALL_DELEGATED"' > "$state/src/v9.9.9/deploy/install.sh"
: > "$called"
run "$bin:/usr/bin:/bin" --dir "$state" --version v9.9.9 https://nix.example.org
assert_ok
assert_has "release installer: --dir $state --version v9.9.9 https://nix.example.org --version v9.9.9 delegated=1"
[ ! -s "$called" ]


echo 'install checks passed.'
