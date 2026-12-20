#!/usr/bin/env bash
# Work only with a new, private temp directory. The command prints no session or key material.
# LAB=$(mktemp -d) then export LAB. Run init, build base, serve base 0.
# In another terminal with that LAB run measure seed base. Stop the seed host.
# Serve now clones the stopped synthetic fixture for each arm. A/A uses a second copy
# built from the same sources: build replica, serve replica 1, serve base 0, then
# measure compare aa base replica 30. Stop hosts before down.
set -euo pipefail
cd "$(dirname "$0")/.."
: "${LAB:?Set LAB to an empty private temporary directory}"
lab=$(cd "$LAB" && pwd -P)
[[ "$lab" != / && "$lab" != *$'\n'* && -O "$lab" && ! -L "$LAB" ]] || exit 2
umask 077
if [[ ${1:-} == init ]]; then
  if [[ -n $(find "$lab" -mindepth 1 -maxdepth 1 -print -quit) ]]; then
    echo 'Use a new lab directory.' >&2
    exit 1
  fi
  openssl rand -hex 8 > "$lab/navigation.id"
fi
id=$(cat "$lab/navigation.id")
[[ $id =~ ^[0-9a-f]{16}$ ]] || exit 2
export LAB="$lab" COMPOSE_PROJECT_NAME="nix-navigation-$id"
export NIX_PG_PORT=25436 VERSITY_PORT=27076 NIX_PG_DB=nix
export NIX_PG_APP_PASSWORD=nix-dev-app NIX_PG_MIGRATOR_PASSWORD=nix-dev-migrator
export NIX_PG_COLLAB_PASSWORD=nix-dev-collab NIX_PG_SUPERUSER_PASSWORD=nix-dev-superuser
export VERSITY_ROOT_ACCESS_KEY=nix-dev-access VERSITY_ROOT_SECRET_KEY=nix-dev-secret-key
export NIX_OBJECT_STORE_ENDPOINT="http://127.0.0.1:$VERSITY_PORT"
export NIX_OBJECT_STORE_BUCKET=nix-worker-jobs NIX_OBJECT_STORE_REGION=us-east-1
export NIX_OBJECT_STORE_ACCESS_KEY="$VERSITY_ROOT_ACCESS_KEY" NIX_OBJECT_STORE_SECRET_KEY="$VERSITY_ROOT_SECRET_KEY"
export NIX_SITES_BUCKET=nix-sites
compose() {
  docker compose -p "$COMPOSE_PROJECT_NAME" -f deploy/compose.dev.yml -f "$lab/metrics.yml" --profile core --profile s3 "$@"
}
case ${1:-} in
  init)
    # Allow three independent pools of up to 100 connections, plus diagnostics
    # and collaboration. Keep application settings identical to the control.
    printf 'services:\n  postgres:\n    command: ["postgres", "-c", "shared_preload_libraries=pg_stat_statements", "-c", "max_connections=400"]\n' > "$lab/metrics.yml"
    compose up --wait -d
    node --experimental-strip-types scripts/ensure-dev-object-store.mts
    # The repository seed script must select this isolated project even with its own Compose file.
    [[ $(docker compose -f deploy/compose.dev.yml --profile core ps -q postgres) == "$(compose ps -q postgres)" ]]
    deploy/seed/seed.sh > "$lab/seed.log"
    dotnet build backend/src/Nix.Migrator -c Release
    NIX_MIGRATOR_CONNECTION_STRING="Host=127.0.0.1;Port=$NIX_PG_PORT;Database=nix;Username=nix_migrator;Password=$NIX_PG_MIGRATOR_PASSWORD" \
      dotnet backend/src/Nix.Migrator/bin/Release/net10.0/Nix.Migrator.dll > "$lab/migrate.log"
    deploy/seed/seed.sh >> "$lab/seed.log"
    compose exec -T postgres psql -v ON_ERROR_STOP=1 -U postgres -d nix -c 'CREATE EXTENSION IF NOT EXISTS pg_stat_statements'
    # Freeze the control client while the original build is checked out.
    [[ -f packages/api-client/dist/index.js ]]
    mkdir -p "$lab/frozen/backend/openapi" "$lab/frozen/packages/api-client"
    cp backend/openapi/nix-api.json "$lab/frozen/backend/openapi/"
    cp -R packages/api-client/dist packages/api-client/package.json "$lab/frozen/packages/api-client/"
    ln -s "$PWD/packages/api-client/node_modules" "$lab/frozen/packages/api-client/node_modules"
    openssl ecparam -name prime256v1 -genkey -noout -out "$lab/dev-key.pem"
    openssl rand -hex 32 > "$lab/service.key"
    ;;
  probe)
    dotnet build scripts/navigation-pool -c Release --artifacts-path "$lab/probe-build" --output "$lab/probe"
    ;;
  link)
    # Reuse immutable builds in a fresh host and fixture clone. An optional web build
    # exercises old and new clients across the same-origin deployment boundary.
    name=${2:?Choose an unused host label}
    api=${3:?Choose a built API}
    web=${4:-$api}
    for part in "$name" "$api" "$web"; do
      [[ $part =~ ^[a-z][a-z0-9-]{0,31}$ ]] || exit 2
    done
    [[ -f "$lab/$api/app/Nix.Api.dll" && -f "$lab/$web/web/index.html" ]] || exit 2
    out="$lab/$name"
    mkdir "$out"
    ln -s "$lab/$api/app" "$out/app"
    ln -s "$lab/$web/web" "$out/web"
    for file in commit diff.sha256 contract.json contract.sha256 packages.sha256 pet-capabilities.json sdk pg; do
      if [[ -f "$lab/$api/$file" ]]; then cp "$lab/$api/$file" "$out/$file"; fi
    done
    printf '%s\n' "$api" > "$out/api-build"
    printf '%s\n' "$web" > "$out/web-build"
    ;;
  down)
    compose down -v
    ;;
  build|serve)
    name=${2:?Choose a build label}
    [[ $name =~ ^[a-z][a-z0-9-]{0,31}$ ]] || exit 2
    out="$lab/$name"
    if [[ $1 == build ]]; then
      mkdir "$out"
      dotnet build backend/src/Nix.Api -c Release
      cp -R backend/src/Nix.Api/bin/Release/net10.0 "$out/app"
      pnpm --filter @nix/web build --outDir "$out/web"
      git rev-parse HEAD > "$out/commit"
      git ls-files -m -o --exclude-standard -z | while IFS= read -r -d '' path; do
        if [[ -f $path ]]; then shasum -a 256 "$path"; else printf 'removed %s\n' "$path"; fi
      done > "$out/source.txt"
      shasum -a 256 < "$out/source.txt" > "$out/diff.sha256"
      cp backend/openapi/nix-api.json "$out/contract.json"
      cp packages/api-client/src/generated/api.ts "$out/api.ts"
      cp packages/api-client/src/pet-capabilities.json "$out/pet-capabilities.json"
      shasum -a 256 "$out/contract.json" > "$out/contract.sha256"
      shasum -a 256 pnpm-lock.yaml > "$out/packages.sha256"
      dotnet --version > "$out/sdk"
      compose exec -T postgres postgres --version > "$out/pg"
      exit
    fi
    slot=${3:?Choose a numbered slot}
    [[ $slot =~ ^[0-9]$ ]] || exit 2
    public=$((25180+slot)) private=$((25280+slot)) collab=$((25380+slot))
    db=nix
    sourceDb=nix
    fixture=items
    if [[ -n ${NAV_SOURCE:-} ]]; then
      [[ $NAV_SOURCE =~ ^[a-z][a-z0-9-]{0,31}$ && -f "$lab/$NAV_SOURCE.ready" ]] || exit 2
      fixture=$NAV_SOURCE
      sourceDb="nav_${fixture//-/_}"
    fi
    if [[ -f "$lab/fixture.ready" ]]; then
      db="nav_${name//-/_}"
      if [[ ! -f "$out/database" ]]; then
        # Separate advisory-lock namespaces and immutable input data for each arm.
        compose exec -T postgres createdb -U postgres -T "$sourceDb" -O nix_migrator "$db"
        compose exec -T postgres psql -U postgres -v ON_ERROR_STOP=1 -d "$db" -c "REVOKE TEMPORARY ON DATABASE $db FROM PUBLIC"
        printf '%s\n' "$db" > "$out/database"
        printf '%s\n' "$fixture" > "$out/input"
      fi
      [[ ! -f "$out/input" || $(cat "$out/input") == "$fixture" ]] || exit 2
    fi
    origin="http://127.0.0.1:$public"
    internal="http://127.0.0.1:$private"
    export NIX_COLLAB_DATABASE_URL="postgresql://nix_collab:$NIX_PG_COLLAB_PASSWORD@127.0.0.1:$NIX_PG_PORT/$db"
    export NIX_COLLAB_PORT=$collab NIX_COLLAB_HOST=127.0.0.1 NIX_COLLAB_CORE_BASE_URL="$internal"
    export NIX_COLLAB_INTERNAL_SECRET="$(cat "$lab/service.key")"
    export NIX_COLLAB_OIDC_ISSUERS="$internal|$internal/public/v1/auth/jwks" NIX_COLLAB_OIDC_AUDIENCE=nix
    export ConnectionStrings__Nix="Host=127.0.0.1;Port=$NIX_PG_PORT;Database=$db;Username=nix_app;Password=$NIX_PG_APP_PASSWORD;Application Name=nav-$name"
    export Nix__InternalSecret="$NIX_COLLAB_INTERNAL_SECRET" Nix__Collaboration__BaseUrl="http://127.0.0.1:$collab"
    export Nix__ObjectStorage__Endpoint="$NIX_OBJECT_STORE_ENDPOINT" Nix__ObjectStorage__Region="$NIX_OBJECT_STORE_REGION"
    export Nix__ObjectStorage__Bucket="$NIX_OBJECT_STORE_BUCKET" Nix__ObjectStorage__PublicOrigin="$origin"
    export Nix__ObjectStorage__AccessKey="$NIX_OBJECT_STORE_ACCESS_KEY" Nix__ObjectStorage__SecretKey="$NIX_OBJECT_STORE_SECRET_KEY"
    export Nix__Web__Enabled=true Nix__Web__Root="$out/web" Nix__Web__PrivatePort=$private
    export Nix__Web__PublicLoopback=true Nix__Web__PrivateLoopback=true Nix__Web__VersityUpstream="$NIX_OBJECT_STORE_ENDPOINT"
    export Nix__Auth__Mode=local Nix__Bff__PublicOrigin="$origin" Nix__Bff__DataProtectionKeysPath="$out/keys"
    export Nix__AccessTokens__Issuer="$internal" Nix__AccessTokens__Audience=nix Nix__AccessTokens__KeyId=nix-nav-test
    export Nix__AccessTokens__SigningKeyPemFile="$lab/dev-key.pem" Nix__Sites__Enabled=false
    export ASPNETCORE_ENVIRONMENT=Production NIX_RELEASE_VERSION="lab-$id" NIX_RELEASE_COMMIT="$name"
    export Logging__LogLevel__Default=Warning
    # Only an unmeasured synthetic seeding host accepts a large volume of writes.
    if [[ $name == special || $name == boundaries ]]; then
      export Nix__RateLimits__WritesPerMinute=25000
    fi
    mkdir -p "$out/keys"
    node --experimental-strip-types apps/collab/src/index.ts > "$out/collab.log" 2>&1 &
    nodepid=$!
    if [[ ${NAV_POOL_PROBE:-} == 1 ]]; then
      [[ -f "$lab/probe/NavigationPoolProbe.dll" ]] || exit 2
      export DOTNET_STARTUP_HOOKS="$lab/probe/NavigationPoolProbe.dll" NAV_POOL_OUTPUT="$out/pool.csv"
    fi
    if [[ ${NAV_AUDIT:-} == 1 ]]; then
      # Keep paths only. Neither query strings nor request credentials are persisted.
      audit="$PWD/apps/web/scripts/navigation/log.mjs"
      (cd "$out/app" && exec env "Logging__Console__LogLevel__Microsoft.AspNetCore.Hosting.Diagnostics=Information" dotnet Nix.Api.dll) > >(node "$audit" > "$out/starts.log") 2>&1 &
    else
      (cd "$out/app" && exec dotnet Nix.Api.dll) > "$out/api.log" 2>&1 &
    fi
    corepid=$!
    trap 'kill "$nodepid" "$corepid" 2>/dev/null || true' EXIT
    trap 'exit 0' INT TERM
    printf '{"origin":"%s","api":%d,"collab":%d,"db":"%s","fixture":"%s"}\n' "$origin" "$corepid" "$nodepid" "$db" "$fixture" > "$out/host.json"
    while kill -0 "$corepid" && kill -0 "$nodepid"; do sleep 2; done
    echo "Service stopped. Check $out/api.log and $out/collab.log" >&2
    exit 1
    ;;
  measure)
    shift
    exec node --experimental-strip-types apps/web/scripts/navigation/nixctl.mjs "$@"
    ;;
  *) echo 'Expected init, probe, build, link, serve, measure or down' >&2; exit 2 ;;
esac
