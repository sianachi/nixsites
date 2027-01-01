#!/usr/bin/env bash
# Run the root installer in disposable Debian filesystems, without host mounts or networking.
set -euo pipefail
cd "$(dirname "$0")/../.."
image=$(awk '/image: pgvector\/pgvector:/ {print $2; exit}' deploy/compose.prod.yml)
fixture=$(mktemp -d)
trap 'rm -rf "$fixture"' EXIT
cat > "$fixture/rehearse" <<'TEST'
set -euo pipefail
mkdir -p /run/systemd/system /etc/systemd/system /opt/nix/node/bin /opt/nix/bin /artifacts /seed/node/apps/collab /seed/core
export NIX_SOURCE_DIR=/fixture NIX_ARTIFACT_DIR=/artifacts
case $(uname -m) in x86_64) rid=linux-x64 ;; aarch64) rid=linux-arm64 ;; esac
for path in /seed/core/Nix.Api /usr/local/bin/apt-get; do
  ln -s /bin/true "$path"
done
printf '#!/bin/sh\necho libicu72\n' > /usr/local/bin/apt-cache
printf '#!/bin/sh\necho 16 main\n' > /usr/local/bin/pg_lsclusters
printf '#!/bin/sh\necho "$*" >> /tmp/units\n' > /usr/local/bin/systemctl
printf '#!/bin/sh\necho "$*" >> /tmp/probes\n' > /usr/local/bin/curl
# Record command lines (what ps would show) and what arrives over stdin or the environment.
touch /tmp/args /tmp/received && chmod 666 /tmp/args /tmp/received
printf '#!/bin/sh\necho "$0 $*" >> /tmp/args\nexec /usr/sbin/runuser "$@"\n' > /usr/local/bin/runuser
for path in /opt/nix/node/bin/node /seed/core/Nix.Migrator; do
  printf '#!/bin/sh\necho "$0 $*" >> /tmp/args\nenv | grep MIGRATOR_CONNECTION_STRING >> /tmp/received\n' > "$path"
  chmod 755 "$path"
done
cat > /usr/local/bin/psql <<'SQL'
#!/bin/sh
echo "psql $*" >> /tmp/args
case "$*" in *'-f -'*) cat >> /tmp/received ;; esac
case "$*" in
  *'CREATE DATABASE'*) touch /tmp/created ;;
  *'FROM pg_database'*) if [ -e /tmp/created ]; then echo 1; fi ;;
esac
SQL
chmod 755 /usr/local/bin/{runuser,apt-cache,pg_lsclusters,systemctl,curl,psql}
for tag in one two; do
  tar -C /seed/core -czf "/artifacts/nix-core-$tag-$rid.tar.gz" .
  tar -C /seed/node -czf "/artifacts/nix-node-$tag.tar.gz" .
  tar -czf "/artifacts/nix-web-$tag.tar.gz" --files-from /dev/null
done
run() { bash deploy/bare/install.sh --version "$1" "$origin" > /tmp/install.log; }
reject() {
  if run two 2>/tmp/error; then echo "unexpected success, expected $1" >&2; exit 1; fi
  grep -q "$1" /tmp/error || { cat /tmp/error >&2; exit 1; }
}
origin=https://nix.localhost:1443
if [[ $1 = bundled ]]; then
  ln -s /bin/true /opt/nix/bin/versitygw
  run one
  grep -qx 'NIX_STORAGE_PROVIDER=s3' /etc/nix/core.env
  grep -qx 'NIX_BUNDLED_VERSITY=true' /etc/nix/storage.env
  grep -qx 'NIX_STORAGE_PENDING=false' /etc/nix/storage.env
  grep -qx 'Nix__ObjectStorage__Endpoint=http://127.0.0.1:7070' /etc/nix/core.env
  grep -qx "Nix__ObjectStorage__PublicOrigin=$origin" /etc/nix/core.env
  grep -qx 'restart nix-api nix-node nix-objects' /tmp/units
  grep -qx 'Nix__Web__VersityUpstream=http://127.0.0.1:7070' /etc/nix/core.env
  test ! -e /etc/systemd/system/nix-ingress.service
  grep -Eq '^ROOT_SECRET_KEY=[0-9a-f]{64}$' /etc/nix/objects.env
  cmp <(sed -n 's/^ROOT_SECRET_KEY=//p' /etc/nix/objects.env) <(sed -n 's/^Nix__ObjectStorage__SecretKey=//p' /etc/nix/core.env)
  test -O /etc/nix/objects.env
  test "$(stat -c '%a' /etc/nix/objects.env)" = 600
  runuser -u nix -- touch /var/lib/nix/objects/nix-worker-jobs/retained
  sha256sum /etc/nix/{secrets.env,objects.env,storage.env} >/tmp/original
  run two
  sha256sum -c --quiet /tmp/original
  test -f /var/lib/nix/objects/nix-worker-jobs/retained
  NIX_STORAGE_PROVIDER=local reject 'migrate and verify'
  mv /var/lib/nix/objects/nix-worker-jobs /tmp/removed-bucket
  reject 'restore the original Versity'
  test ! -d /var/lib/nix/objects/nix-worker-jobs
  exit 0
fi
export NIX_STORAGE_PROVIDER=$1
no_passwords_in_arguments() {
  . /etc/nix/secrets.env
  for password in "$pg_app" "$pg_migrator" "$pg_collab"; do
    if grep -qF "$password" /tmp/args; then echo 'password on a command line' >&2; exit 1; fi
  done
  grep -qxF "\\set app_password '$pg_app'" /tmp/received
  grep -qxF "\\set migrator_password '$pg_migrator'" /tmp/received
  grep -qxF "\\set collab_password '$pg_collab'" /tmp/received
  grep -qF "NIX_MIGRATOR_CONNECTION_STRING=Host=127.0.0.1;Port=5432;Database=nix;Username=nix_migrator;Password=$pg_migrator" /tmp/received
  grep -qxF "NIX_COLLAB_MIGRATOR_CONNECTION_STRING=postgresql://nix_migrator:$pg_migrator@127.0.0.1:5432/nix" /tmp/received
}
if [[ $1 = s3 ]]; then
  export NIX_OBJECT_STORE_ENDPOINT=https://storage.example.org
  export NIX_OBJECT_STORE_PUBLIC_ORIGIN=$NIX_OBJECT_STORE_ENDPOINT NIX_OBJECT_STORE_BUCKET=files
  export NIX_OBJECT_STORE_ACCESS_KEY=fixture NIX_OBJECT_STORE_SECRET_KEY=fixture
fi
run one
no_passwords_in_arguments
grep -q "^NIX_STORAGE_PROVIDER=$1$" /etc/nix/core.env
grep -q "^Nix__Web__Root=/opt/nix/current/web$" /etc/nix/core.env
grep -qx 'restart nix-api nix-node' /tmp/units
grep -q "$origin/web-config.json" /tmp/probes
test ! -e /etc/systemd/system/nix-objects.service
test ! -e /etc/nix/objects.env
openssl x509 -in /etc/nix/origin.crt -checkhost nix.localhost -noout >/dev/null
sha256sum /etc/nix/{secrets.env,origin.crt,storage.env} > /tmp/original
unset NIX_STORAGE_PROVIDER
run two
sha256sum -c --quiet /tmp/original
if [[ $1 = s3 ]]; then
  grep -qx 'Nix__ObjectStorage__Bucket=files' /etc/nix/core.env
  test ! -e /var/lib/nix/storage
  NIX_STORAGE_PROVIDER=local reject 'migrate and verify'
  exit 0
fi
if grep -q 'ObjectStorage' /etc/nix/core.env; then exit 1; fi
mv /var/lib/nix/storage/.nix-store /tmp/original-marker
reject 'Missing or mismatched'
echo wrong > /var/lib/nix/storage/.nix-store
reject 'Missing or mismatched'
mv /tmp/original-marker /var/lib/nix/storage/.nix-store
# Simulate the pre-provider installation and its managed same-host bucket.
mv /etc/nix/storage.env /tmp/storage.env
reject 'cannot identify'
mkdir -p /etc/caddy /var/lib/nix/objects/nix-worker-jobs
touch /etc/nix/objects.env
ln -s /bin/true /opt/nix/bin/versitygw
touch /etc/systemd/system/nix-ingress.service
printf 'object_access_key=fixture\nobject_secret_key=fixture\n' >> /etc/nix/secrets.env
echo 'Written by deploy/bare/install.sh' > /etc/caddy/Caddyfile
run two
grep -qx 'NIX_STORAGE_PROVIDER=s3' /etc/nix/core.env
grep -qx 'Nix__Web__BehindProxy=false' /etc/nix/core.env
grep -qx 'disable --now caddy' /tmp/units
grep -qx 'restart nix-api nix-node nix-objects' /tmp/units
grep -qx 'Nix__Web__VersityUpstream=http://127.0.0.1:7070' /etc/nix/core.env
grep -qx 'disable --now nix-ingress' /tmp/units
TEST
for provider in bundled local s3; do
  COPYFILE_DISABLE=1 tar -cf - deploy/bare deploy/seed deploy/compose/{certificate.sh,init.sh,state.sh} -C "$fixture" rehearse |
    docker run --rm -i --network none --entrypoint bash "$image" -euc \
      'mkdir /fixture; cd /fixture; tar --warning=no-unknown-keyword -xf -; bash rehearse "$1"' bash "$provider"
done
echo 'Bare installer checks passed.'
