#!/usr/bin/env bash
# Restore a verified local Compose backup into a new project and state directory.
# No running stack, existing directory or volume is overwritten. Start the matching
# release separately after checking the origin, optional profiles and network.
set -euo pipefail
umask 077
die() { echo "restore: $*" >&2; exit 1; }
[[ $# = 3 ]] || die 'usage: restore-local.sh /absolute/backup /new/state-directory project-name'
backup=$1 state=$2 project=$3
[[ $state = /* && ! -e $state && ! -L $state && $state != *[[:space:]]* ]] || die 'specify an unused absolute state directory without spaces'
[[ $project =~ ^[a-z0-9][a-z0-9_-]*$ ]] || die 'invalid Compose project'
here=$(cd "$(dirname "$0")" && pwd)
bash "$here/backup.sh" --check "$backup"
[[ -f $backup/storage.kind && $(cat "$backup/storage.kind") = local ]] || die 'a local-storage backup is required'
containers=$(docker ps -aq --filter "label=com.docker.compose.project=$project")
[[ -z $containers ]] || die 'project already has containers'
volumes=(postgres-data storage publication api-data-protection tls companion-data)
existing=$(docker volume ls -q)
for volume in "${volumes[@]}"; do
  if grep -Fxq "$project-$volume" <<< "$existing"; then die "existing volume $project-$volume"; fi
done
python3 - "$backup" "$state" <<'PY'
from pathlib import Path
import sys, tarfile, re
backup=Path(sys.argv[1])
env=(backup/'env.private').read_text().splitlines()
ids=[line.split('=',1)[1] for line in env if line.startswith('NIX_STORAGE_ID=')]
if len(ids)!=1 or not re.fullmatch('[a-f0-9]{32}',ids[0]) or 'NIX_STORAGE_PROVIDER=local' not in env:
    raise SystemExit('Missing original local storage settings')
for label,scope in (('storage','private'),('publication','published')):
    with tarfile.open(backup/f'nix-{label}.tar') as archive:
        marker=archive.getmember('./.nix-store')
        if not marker.isfile() or marker.size>100 or archive.extractfile(marker).read().decode().strip()!=ids[0]+':'+scope:
            raise SystemExit('Mismatched volume identity for '+scope)
        for entry in archive:
            if entry.name.startswith('/') or '..' in entry.name.split('/') or not (entry.isfile() or entry.isdir()):
                raise SystemExit('Unexpected object in '+scope+' archive')
state=Path(sys.argv[2])
state.mkdir(mode=0o700)
if 'NIX_TLS_PATH=/var/lib/nix/tls/origin.pfx' in env:
    # The installer repacks manual certificates from the host-side PEM pair on upgrades.
    tls=state/'tls'
    tls.mkdir(mode=0o700)
    with tarfile.open(backup/'nix-tls.tar') as archive:
        for name in ('origin.crt','origin.key'):
            member=archive.getmember('./'+name)
            if not member.isfile() or not 0 < member.size <= 1024*1024:
                raise SystemExit('Unexpected manual TLS file '+name)
            with (tls/name).open('xb') as output:
                output.write(archive.extractfile(member).read())
PY
cp "$backup/core-access-token.pem" "$state/core-access-token.pem"
# Retain the original signing identity, DP ring, public origin and release tag.
grep -vE '^NIX_(CORE_TOKEN_SIGNING_KEY_FILE|COMPOSE_PROJECT|STORAGE_PENDING)=' "$backup/env.private" > "$state/nix.env"
printf 'NIX_CORE_TOKEN_SIGNING_KEY_FILE=%s/core-access-token.pem\nNIX_COMPOSE_PROJECT=%s\nNIX_STORAGE_PENDING=false\n' \
  "$state" "$project" >> "$state/nix.env"
image=$(docker compose -p "$project" --env-file "$state/nix.env" -f "$here/../compose.prod.yml" config --images postgres)
[[ $image = pgvector/pgvector:* && $image != *$'\n'* ]] || die 'unexpected Postgres image'
for volume in "${volumes[@]}"; do
  docker volume create --label "com.docker.compose.project=$project" \
    --label "com.docker.compose.volume=nix-$volume" "$project-$volume" >/dev/null
  if [[ $volume != postgres-data ]]; then
    docker run --rm -i --network none -v "$project-$volume:/data" "$image" \
      tar -C /data -xpf - < "$backup/nix-$volume.tar"
  fi
done
# The throwaway server accepts only a local connection. The saved roles replace
# the bootstrap role's password before the volume can be attached to the service.
export POSTGRES_PASSWORD
POSTGRES_PASSWORD=$(openssl rand -hex 32)
db=$(docker run -d --network none -e POSTGRES_PASSWORD \
  -e PGDATA=/var/lib/postgresql/data/pgdata -v "$project-postgres-data:/var/lib/postgresql/data" "$image")
cleanup() { docker rm -f "$db" >/dev/null; }
trap cleanup EXIT
for _ in $(seq 1 90); do
  if docker exec "$db" pg_isready -q -h 127.0.0.1 -U postgres; then break; fi
  sleep 1
done
docker exec "$db" pg_isready -q -h 127.0.0.1 -U postgres || die 'PostgreSQL did not start'
grep -vx 'CREATE ROLE postgres;' "$backup/roles.sql" |
  docker exec -i "$db" psql -X -q -v ON_ERROR_STOP=1 -U postgres -d postgres >/dev/null
docker exec "$db" createdb -U postgres -O nix_migrator nix
docker exec -i "$db" pg_restore -U postgres -d nix --exit-on-error < "$backup/nix.dump"
docker stop "$db" >/dev/null
echo "Restored $project, offline. Check $state/nix.env and start the matching release."
