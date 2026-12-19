#!/usr/bin/env bash
set -euo pipefail
root=$(cd "$(dirname "$0")/../.." && pwd)
cd "$root"
fixture=$(mktemp -d)
trap 'rm -rf "$fixture"' EXIT
for script in deploy/compose/*.sh deploy/docker/*.sh deploy/k8s/*.sh deploy/bare/*.sh deploy/install*.sh \
  scripts/ci/plan-images*.sh scripts/release-artifacts.sh scripts/dev-storage*.sh; do
  bash -n "$script"
done
bash deploy/install.test.sh
node --check deploy/compose/smoke.mjs
bash deploy/compose/release.test.sh
# Validate real Compose interpolation, without printing credentials.
docker compose --env-file deploy/compose.prod.env.example -f deploy/compose.prod.yml --profile maintenance config --format json > "$fixture/compose.json"
docker compose --env-file deploy/compose.prod.env.example -f deploy/compose.prod.yml config --format json > "$fixture/default.json"
docker compose --env-file deploy/compose.prod.env.example -f deploy/compose.prod.yml --profile '*' config --format json > "$fixture/all.json"
# Use the actual configuration for each storage provider in the rollout tests below.
cp deploy/compose.prod.env.example "$fixture/bundled.env"
{ grep -vE '^(NIX_OBJECT_STORE_|NIX_STORAGE_PROVIDER=|NIX_BUNDLED_VERSITY=|NIX_VERSITY_UPSTREAM=|COMPOSE_PROFILES=)' deploy/compose.prod.env.example
  printf '%s\n' NIX_STORAGE_PROVIDER=local NIX_STORAGE_ID=0123456789abcdef0123456789abcdef
} > "$fixture/deploy.env"
docker compose --env-file "$fixture/deploy.env" -f deploy/compose.prod.yml --profile maintenance config --format json > "$fixture/filesystem.json"
docker compose --env-file "$fixture/deploy.env" -f deploy/compose.prod.yml config --services | LC_ALL=C sort > "$fixture/filesystem.services"
diff -u <(printf '%s\n' nix-api nix-node postgres) "$fixture/filesystem.services"
python3 - "$fixture/default.json" "$fixture/all.json" <<'PY'
import json,sys
basic=json.load(open(sys.argv[1]))['services']
assert set(basic)=={'nix-api','nix-node','postgres','nix-versitygw'}
api=basic['nix-api']
assert api['environment']['Nix__PetRuns__Enabled']=='false'
assert api['environment']['NIX_STORAGE_PROVIDER']=='s3'
assert api['environment']['Nix__Web__Enabled']=='true'
assert not any(v.get('target')==8080 for v in api.get('ports',[]))
assert api['environment']['Nix__ObjectStorage__Endpoint']==api['environment']['Nix__Bff__PublicOrigin']
assert api['environment']['Nix__ObjectStorage__PublicOrigin']==api['environment']['Nix__Bff__PublicOrigin']
assert api['environment']['Nix__Web__VersityUpstream']=='http://nix-versitygw:7070'
assert api['environment']['Nix__Workers__SpoolDirectory']=='/var/lib/nix/spool'
assert {'nix-storage','nix-publication','nix-tls','nix-worker-spool'} <= {v.get('source') for v in api['volumes']}
full=json.load(open(sys.argv[2]))
s=full['services']
assert {'nix-pet-browser','nix-web'}.isdisjoint(s)
assert {v['image'].split('/')[-1].split(':')[0] for v in s.values() if v['image'].startswith('ghcr.io/sianachi/nix/')}=={'api','collab','release-tools'}
assert 'http://nix-api:8080/healthz' in s['nix-node']['healthcheck']['test'][-1]
assert s['nix-migrate']['image']==api['image']
assert s['nix-migrate']['entrypoint']==['dotnet','/app/migrator/Nix.Migrator.dll']
assert s['nix-versitygw']['image'].startswith('versity/versitygw:v1.7.0@sha256:')
assert not s['nix-versitygw'].get('ports')
assert '--iam-dir' in s['nix-versitygw']['command']
assert any(v['source']=='nix-versity-iam' and v['target']=='/iam' for v in s['nix-versitygw']['volumes'])
assert 'put-bucket-policy' in s['nix-storage-init']['command'][0]
assert full['volumes']['nix-versity-data']['name']=='nix-versity-data'
sites=s['nix-sites-serve']
assert sites['image']==s['nix-node']['image']
assert sites['command'][-1]=='src/serve/index.ts' and sites['working_dir']=='/repo/apps/sites'
assert sites['read_only'] and set(sites['networks'])=={'publication'}
assert not any('INTERNAL' in key or 'DATABASE' in key for key in sites['environment'])
assert 'NIX_SITES_DEFAULT_LABEL_SUFFIX' in sites['environment']
assert len(sites['volumes'])==1
v=sites['volumes'][0]
assert v['source']=='nix-publication' and v['read_only'] and v['volume']['subpath']=='objects'
PY
# A private shared-origin certificate must reach both S3 clients without
# mounting the ingress key or the rest of its state into the Node process.
NIX_PUBLIC_HOST=nix.localhost NIX_TLS_PATH=/var/lib/nix/tls/origin.pfx docker compose \
  --env-file deploy/compose.prod.env.example -f deploy/compose.prod.yml -f deploy/compose.quickstart.yml \
  -f deploy/compose.https.yml config --format json > "$fixture/standalone.json"
python3 - "$fixture/standalone.json" <<'PY'
import json,sys
s=json.load(open(sys.argv[1]))['services']
assert {p['target'] for p in s['nix-api']['ports']}=={80,443}
assert '/var/lib/nix/tls/public' in s['nix-api']['environment']['SSL_CERT_DIR'].split(':')
node=s['nix-node']
assert node['environment']['NODE_EXTRA_CA_CERTS']=='/run/nix-trust/origin.crt'
trust,=[v for v in node['volumes'] if v['source']=='nix-tls']
assert trust['read_only'] and trust['target']=='/run/nix-trust' and trust['volume']['subpath']=='public'
PY
# The opt-in identity bootstrap reads its values from the env file (placeholders only).
{ cat deploy/compose.prod.env.example; printf '%s\n' 'NIX_BOOTSTRAP_TENANT_NAME=Example Tenant' NIX_BOOTSTRAP_OIDC_PROJECT_ID=project-id; } > "$fixture/bootstrap.env"
docker compose --env-file "$fixture/bootstrap.env" -f deploy/compose.prod.yml --profile maintenance --profile bootstrap config --format json > "$fixture/compose-bootstrap.json"
# A local-mode env file (no identity provider) renders and trusts only Core's own issuer.
{ grep -vE '^NIX_OIDC_(ISSUER|CLIENT_ID)=' deploy/compose.prod.env.example
  printf '%s\n' NIX_OIDC_ISSUER= NIX_OIDC_CLIENT_ID= NIX_AUTH_MODE=local NIX_AUTH_PASSKEY_RP_ID=auth.example.org \
    'NIX_COLLAB_OIDC_ISSUERS=https://nix.example.org|http://nix-api:8080/public/v1/auth/jwks' NIX_COLLAB_OIDC_AUDIENCE=nix; } > "$fixture/local.env"
docker compose --env-file "$fixture/local.env" -f deploy/compose.prod.yml --profile maintenance config --format json > "$fixture/compose-local.json"
python3 - "$fixture/compose-local.json" <<'PY'
import json,sys
s=json.load(open(sys.argv[1]))['services']
e=s['nix-api']['environment']
assert e['Nix__Auth__Mode']=='local' and e['Nix__Bff__Authority']=='' and e['Nix__Auth__Passkeys__RpId']=='auth.example.org'
n=s['nix-node']['environment']
assert n['NIX_COLLAB_OIDC_ISSUERS'].startswith('https://nix.example.org|') and n['NIX_COLLAB_OIDC_AUDIENCE']=='nix'
PY
python3 - "$fixture/compose.json" "$fixture/compose-bootstrap.json" "$fixture/compose-bootstrap-missing.json" <<'PY'
import json,sys
assert 'nix-identity-bootstrap' not in json.load(open(sys.argv[1]))['services']
c=json.load(open(sys.argv[2])); b=c['services']['nix-identity-bootstrap']
assert b['profiles']==['bootstrap'] and b['environment']['PGUSER']=='nix_migrator'
assert b['environment']['NIX_BOOTSTRAP_TENANT_NAME']=='Example Tenant'
assert b['environment']['NIX_BOOTSTRAP_OIDC_PROJECT_ID']=='project-id'
assert b['environment']['NIX_BOOTSTRAP_TENANT_ID']==''
# Rendered config keeps Compose's $$ escape; the container shell expands the variables.
cmd=' '.join(b['command'])
for flag in ['tenant_name="$$NIX_BOOTSTRAP_TENANT_NAME"','oidc_issuer="$$NIX_OIDC_ISSUER"','oidc_client_id="$$NIX_OIDC_CLIENT_ID"','oidc_project_id="$$NIX_BOOTSTRAP_OIDC_PROJECT_ID"','-f /seed/bootstrap_identity.sql']:
 assert flag in cmd, flag
assert any(v['target']=='/seed/bootstrap_identity.sql' and v.get('read_only') for v in b['volumes'])
b['environment']['NIX_BOOTSTRAP_TENANT_NAME']=''
json.dump(c,open(sys.argv[3],'w'))
PY
python3 - "$fixture/compose.json" <<'PY'
import json,sys
c=json.load(open(sys.argv[1])); s=c['services']
assert 'nix-indexer' not in s and 'nix-opensearch' not in s
assert 'nix-opensearch-data' not in c['volumes']
assert not any('OpenSearch' in key for key in s['nix-api']['environment'])
assert s['nix-api']['image']=='ghcr.io/sianachi/nix/api:replace-with-commit-sha'
assert s['nix-node']['image']=='ghcr.io/sianachi/nix/collab:replace-with-commit-sha'
assert {'nix-collab', 'nix-companion', 'nix-sites-worker'}.isdisjoint(s)
assert 'NIX_COLLAB_MIGRATOR_CONNECTION_STRING' not in s['nix-node']['environment']
assert s['nix-collab-migrate']['environment']['NIX_COLLAB_MIGRATOR_CONNECTION_STRING']
assert s['nix-api']['environment']['Nix__Pets__WorkerUrl'] == 'http://nix-node:8302'
assert s['nix-api']['environment']['Nix__Push__VapidPublicKey'] == 'replace-me-public-key'
assert 'NIX_PUSH_VAPID_PRIVATE_KEY' not in s['nix-api']['environment']
assert s['nix-api']['environment']['Nix__Push__VapidPrivateKey'] == 'replace-me'
assert 'nix-notify-worker' not in s
assert 'nix-calendar-worker' not in s
# The api image is chiseled: it holds only /usr/bin/dotnet (no shell, wget, curl or /dev/tcp).
api_check = s['nix-api'].get('healthcheck', {}).get('test', [])
assert not api_check or (api_check[0] == 'CMD' and api_check[1] not in ('wget', 'curl', 'sh', 'bash')), api_check
assert s['nix-node']['environment']['NIX_COMPANION_DATA_DIR'] == '/var/lib/nix-companion'
assert any(v.get('source') == 'nix-companion-data' for v in s['nix-node']['volumes'])
assert not s['nix-node'].get('ports')
assert s['nix-node']['environment']['NIX_NODE_ROLES'] == 'collab,companion'
assert 'rabbitmq' not in s
assert {'nix-import-worker', 'nix-export-worker', 'nix-plugin-worker'}.isdisjoint(s)
assert not any('codex' in name for name in s)
retired_observability = {'grafana', 'alloy', 'loki', 'docker-socket-proxy'}
assert retired_observability.isdisjoint(s)
assert {'docker-logs', 'observability', 'grafana-access'}.isdisjoint(c['networks'])
assert {'nix-loki-data', 'nix-alloy-data', 'nix-grafana-data'}.isdisjoint(c['volumes'])
assert s['nix-api']['environment']['Logging__Console__FormatterName'] == 'json'
assert s['nix-node']['healthcheck']['test'][:2] == ['CMD', 'node']
assert not any(service.get('logging', {}).get('driver') == 'none' for service in s.values())
# Sites on a shared domain: the label suffix reaches Core, serve and the edge; no wildcard is two levels deep.
assert s['nix-api']['environment']['Nix__Sites__DefaultHostLabelSuffix'] == ''
assert s['nix-api']['environment']['Nix__Sites__Cloudflare__DefaultHostnameZoneId'] == ''
assert s['nix-api']['environment']['Nix__Sites__Cloudflare__TunnelService'] == 'http://nix-sites-serve:8400'
PY
mkdir "$fixture/bin"
cat > "$fixture/bin/pdftotext" <<'PY'
#!/usr/bin/env python3
print('Nix release smoke test')
PY
cat > "$fixture/bin/nixctl" <<'PY'
#!/usr/bin/env python3
import sys,json,os,zipfile
args=sys.argv[4:]
with open(os.environ['TEST_LOG'],'a') as f: f.write(' '.join(args)+'\n')
command=args[0]
if command=='auth' and os.environ.get('FAIL_AUTH'):
 sys.stderr.write(os.environ['FAIL_AUTH']+'\n'); sys.exit(4)
elif command=='auth': print(json.dumps(dict(apiUrl=os.environ.get('TEST_API_URL','https://production.example'))))
elif command=='health':
 assert '--check-web' in args and '--check-session' in args
 if os.environ.get('FAIL_WEB'): sys.exit(1)
 print('{}')
elif command=='import':
 print(json.dumps(dict(rootItemId='smoke-root',createdCount=2,atomic=True,omissions=[],loss=[])))
elif command=='item' and '--parent' in args:
 print(json.dumps(dict(items=[dict(id='original-file',type='file')])))
elif command=='file':
 path=args[args.index('--out')+1]
 open(path,'w').write('Nix release smoke test\n\nStorage transfer and document conversion verification.\n')
 print('{}')
elif command=='export':
 assert args[args.index('--scope')+1]=='item'
 fmt=args[args.index('--format')+1]
 if os.environ.get('FAIL_EXPORT')==fmt: sys.exit(1)
 path=args[args.index('--out')+1]
 if fmt=='pdf': open(path,'wb').write(b'%PDF-1.4')
 else:
  with zipfile.ZipFile(path,'w') as z:
   z.writestr('word/document.xml' if fmt=='docx' else 'manifest.json','<doc>Nix release smoke test</doc>' if fmt=='docx' else '{}')
 print(json.dumps(dict(omissions=[],omitted=0)))
else: print('{}')
PY
chmod +x "$fixture/bin/"*
export PATH="$fixture/bin:$PATH" NIXCTL_BIN="$fixture/bin/nixctl" NIXCTL_PROFILE=test NIX_SMOKE_WORKSPACE=test NIX_SMOKE_ORIGIN=https://production.example TEST_LOG="$fixture/calls"
node deploy/compose/smoke.mjs > "$fixture/result"
if FAIL_WEB=1 node deploy/compose/smoke.mjs > "$fixture/framing" 2>&1; then
  echo 'smoke accepted an invalid public host' >&2; exit 1
fi
rg -q "nixctl health failed" "$fixture/framing"
rg -q 'item rm smoke-root --workspace test' "$TEST_LOG"
rg -q 'Public import and export smoke checks passed' "$fixture/result"
: > "$TEST_LOG"
if TEST_API_URL=https://staging.example node deploy/compose/smoke.mjs > "$fixture/mismatch" 2>&1; then
  echo 'Smoke runner accepted the wrong instance' >&2; exit 1
fi
if rg -q '^import ' "$TEST_LOG"; then echo 'Origin mismatch mutated data' >&2; exit 1; fi
: > "$TEST_LOG"
# A refused release credential fails preflight by reason, names the profile and never echoes CLI diagnostics.
for kind in revoked expired; do
  case "$kind" in
    revoked) refusal="Personal access token 'tok-private-id' was revoked at 2026-09-01T10:00:00.0000000+00:00." ;;
    expired) refusal="Personal access token 'tok-private-id' expired at 2026-09-01T10:00:00.0000000+00:00." ;;
  esac
  if FAIL_AUTH="$refusal" node deploy/compose/smoke.mjs --preflight > "$fixture/credential" 2>&1; then
    echo "Preflight accepted a $kind token" >&2; exit 1
  fi
  rg -q "nixctl profile 'test' has an? $kind access token \\($kind 2026-09-01T10:00:00" "$fixture/credential"
  rg -q 'Rotate the release-check token' "$fixture/credential"
  if rg -q 'tok-private-id' "$fixture/credential"; then echo 'Preflight echoed CLI diagnostics' >&2; exit 1; fi
done
if FAIL_AUTH='connect ECONNREFUSED' node deploy/compose/smoke.mjs --preflight > "$fixture/credential" 2>&1; then
  echo 'Preflight accepted an unreachable origin' >&2; exit 1
fi
rg -q "nixctl profile 'test' could not authenticate" "$fixture/credential"
if rg -q '^(item|import) ' "$TEST_LOG"; then echo 'Credential failure ran further commands' >&2; exit 1; fi
: > "$TEST_LOG"
if FAIL_EXPORT=pdf node deploy/compose/smoke.mjs > "$fixture/failure" 2>&1; then
  echo 'Smoke runner accepted a failed PDF export' >&2; exit 1
fi
rg -q 'item rm smoke-root --workspace test' "$TEST_LOG"
if bash deploy/k8s/deploy.sh > "$fixture/k8s" 2>&1; then
  echo 'Kubernetes ran without explicit target selection' >&2; exit 1
fi
rg -q 'Kubernetes deployment is inactive' "$fixture/k8s"
if bash deploy/docker/build-and-push.sh > "$fixture/registry" 2>&1; then
  echo 'Registry build ran without explicit target selection' >&2; exit 1
fi
rg -q 'Default deployment is Docker Compose' "$fixture/registry"
# Exercise rollout ordering and failure containment without touching Docker services.
cat > "$fixture/bin/docker" <<'PYCODE'
#!/usr/bin/env python3
import sys,os,json
args=sys.argv[1:]
with open(os.environ['DOCKER_TEST_LOG'],'a') as f: f.write(' '.join(args)+'\n')
if args[0]=='ps':
 for service in ['nix-web', 'nix-pet-browser', 'nix-legacy-ingress', 'nix-speech-worker', 'nix-indexer', 'nix-opensearch', 'grafana', 'alloy', 'loki', 'docker-socket-proxy', 'rabbitmq', 'nix-import-worker', 'nix-export-worker', 'nix-plugin-worker', 'nix-calendar-worker', 'nix-notify-worker', 'nix-collab', 'nix-companion', 'nix-sites-worker']:
  if 'label=com.docker.compose.service='+service in args and os.environ.get('RETIRED_CONTAINERS'):
   print('retired-'+service)
elif 'ps' in args and '--services' in args:
 print('nix-api\nnix-node\npostgres')
 if os.environ.get('NIX_BUNDLED_VERSITY')=='true':
  if not os.environ.get('MISSING_GATEWAY'): print('nix-versitygw')
elif 'config' in args and '--format' in args:
 c=json.load(open(os.environ['COMPOSE_TEST_CONFIG']))
 c['services']['nix-api']['environment']['Nix__Bff__PublicOrigin']='https://production.example'
 c['services']['nix-api']['environment']['Nix__Sites__Domain']=os.environ.get('SITES_DOMAIN','')
 print(json.dumps(c))
elif args[-2:]==['config','--services']:
 print('nix-api')
 if os.environ.get('NIX_BUNDLED_VERSITY')=='true': print('nix-versitygw')
 for flag, service in [('SITES_PROFILE', 'nix-sites-serve'), ('MCP_PROFILE', 'nix-mcp'), ('TUNNEL_PROFILE', 'cloudflared')]:
  if os.environ.get(flag): print(service)
elif 'config' in args and '--images' in args:
 print('localhost/nix/api:test\nghcr.io/sianachi/nix/collab:test')
elif 'run' in args and args[-1]=='nix-migrate' and os.environ.get('FAIL_MIGRATION'):
 sys.exit(1)
elif args[-2:]==['auth','status'] and os.environ.get('SIGNED_OUT'):
 sys.exit(1)
PYCODE
chmod +x "$fixture/bin/docker"
export DOCKER_TEST_LOG="$fixture/docker-calls" COMPOSE_TEST_CONFIG="$fixture/filesystem.json"
bash deploy/compose/backup.test.sh
bash deploy/compose/backup.test.sh --fixture "$fixture/backup"
export NIX_DEPLOY_ENV="$fixture/deploy.env"  NIX_BACKUP_REFERENCE="$fixture/backup"
echo '{}' > "$fixture/nixctl-config.json"
export NIXCTL_CONFIG="$fixture/nixctl-config.json"
# An unverified or free-text backup reference stops the rollout before Docker is touched.
for reference in fixture-backup "$fixture/missing-backup"; do
 if NIX_BACKUP_REFERENCE="$reference" bash deploy/compose/deploy.sh > "$fixture/deploy-no-backup" 2>&1; then
  echo "Rollout accepted backup reference $reference" >&2; exit 1
 fi
done
if [ -s "$DOCKER_TEST_LOG" ]; then echo 'Rollout touched Docker without a verified backup' >&2; exit 1; fi
# The host has no Node: deploy.sh reaches nixctl and smoke only through the release-tools image.
if rg -q '(^|[^-[:alnum:]_])node\b' deploy/compose/deploy.sh; then echo 'deploy.sh still calls node' >&2; exit 1; fi
mkdir "$fixture/nodeless"
printf '#!/bin/sh\necho "node called on the host" >&2\nexit 97\n' > "$fixture/nodeless/node"
chmod +x "$fixture/nodeless/node"
RETIRED_CONTAINERS=1 PATH="$fixture/nodeless:$PATH" bash deploy/compose/deploy.sh > "$fixture/deploy-result"
python3 - "$DOCKER_TEST_LOG" <<'PYCODE'
import sys
calls=open(sys.argv[1]).read().splitlines()
stop=next(i for i,s in enumerate(calls) if ' stop nix-api nix-node' in s)
migrate=next(i for i,s in enumerate(calls) if s.endswith('run --rm --no-deps nix-migrate'))
doc=next(i for i,s in enumerate(calls) if s.endswith('run --rm --no-deps nix-collab-migrate'))
start=next(i for i,s in enumerate(calls) if ' up ' in s and s.endswith('nix-api nix-node'))
pull=next(i for i,s in enumerate(calls) if s=='pull --quiet ghcr.io/sianachi/nix/collab:test')
assert not any(s.startswith('pull ') and 'localhost/' in s for s in calls)
assert pull < stop < migrate < doc < start
assert not any('--remove-orphans' in s or ' down ' in s for s in calls)
tools='ghcr.io/sianachi/nix/release-tools:replace-with-commit-sha'
smokes=[i for i,s in enumerate(calls) if s.startswith('run --rm ') and tools+' smoke' in s]
assert len(smokes)==2 and calls[smokes[0]].endswith(' smoke --preflight') and calls[smokes[1]].endswith(tools+' smoke')
assert calls.index('pull --quiet '+tools) < smokes[0] < stop < start < smokes[1]
infra=next(i for i,s in enumerate(calls) if ' up ' in s and s.endswith(' postgres'))
assert stop < infra < migrate
# The BackupRuns migration needs the nix_backup role; it is created idempotently before the migrator runs.
role=next(i for i,s in enumerate(calls) if 'exec -T postgres psql' in s and 'CREATE ROLE nix_backup NOLOGIN' in s and 'IF NOT EXISTS' in s and 'ALTER ROLE nix_backup NOLOGIN NOINHERIT NOBYPASSRLS NOSUPERUSER NOCREATEDB NOCREATEROLE' in s)
assert infra < role < migrate
for service in ['nix-speech-worker', 'nix-indexer', 'nix-opensearch', 'grafana', 'alloy', 'loki', 'docker-socket-proxy']:
 retired=calls.index('stop retired-'+service)
 assert retired < stop
 assert any('label=com.docker.compose.project=nix' in call and 'label=com.docker.compose.service='+service in call for call in calls)
assert len([call for call in calls if call.startswith('stop retired-')]) == 10
for service in ['nix-web','nix-pet-browser','nix-legacy-ingress']:
 assert stop < calls.index('stop retired-'+service) < migrate
assert not any('nix-storage-init' in call or 'nix-versitygw' in call for call in calls)
# Containers of the retired broker and workers are removed (never volumes) after the writers stop.
for service in ['rabbitmq', 'nix-import-worker', 'nix-export-worker', 'nix-plugin-worker', 'nix-calendar-worker', 'nix-notify-worker', 'nix-collab', 'nix-companion', 'nix-sites-worker']:
 assert stop < calls.index('rm -f retired-'+service) < migrate, service
assert not any('volume' in call or ' -v' in call for call in calls if call.startswith('rm '))
assert not any(' stop ' in call and 'nix-indexer' in call for call in calls)
assert not any(' up ' in call and 'nix-opensearch' in call for call in calls)
assert all(':/config/nixctl/config.json:ro' in calls[i] for i in smokes)
# Sites are not enabled in the example env, so the rollout leaves them alone.
assert not any(s in call.split() for call in calls for s in ('nix-sites-serve', 'nix-mcp', 'nix-pet-browser'))
PYCODE
# A bundled upgrade verifies the existing bucket before starting the API public listener.
(
  export NIX_DEPLOY_ENV="$fixture/bundled.env" COMPOSE_TEST_CONFIG="$fixture/compose.json"
  : > "$DOCKER_TEST_LOG"
  bash deploy/compose/deploy.sh > "$fixture/deploy-bundled"
  cmp deploy/compose.prod.env.example "$NIX_DEPLOY_ENV"
  grep -qx 'COMPOSE_PROFILES=versity' "$NIX_DEPLOY_ENV.runtime"
  python3 - "$DOCKER_TEST_LOG" <<'PYCODE'
import sys
calls=open(sys.argv[1]).read().splitlines()
def position(suffix):
 return next(i for i,call in enumerate(calls) if call.endswith(suffix))
stop=position(' stop nix-api nix-node')
db=position(' up -d --wait --wait-timeout 180 postgres')
gateway=position(' up -d --wait --wait-timeout 180 nix-versitygw')
bucket=position(' -e NIX_INITIALIZE_STORAGE=false nix-storage-init')
migrate=position(' run --rm --no-deps nix-migrate')
api=position(' up -d --no-deps --wait --wait-timeout 180 nix-api nix-node')
assert stop < db < gateway < bucket < migrate < api < position(' ps --status running --services') < position(' smoke')
assert not any('NIX_INITIALIZE_STORAGE=true' in call for call in calls)
PYCODE
  if MISSING_GATEWAY=1 bash deploy/compose/deploy.sh > "$fixture/missing-gateway" 2>&1; then
    echo 'Release accepted a missing gateway' >&2; exit 1
  fi
  grep -q 'Unexpected running services' "$fixture/missing-gateway"
)
# A release check that is not signed in gets a browser approval link before preflight, never a token prompt.
: > "$DOCKER_TEST_LOG"
SIGNED_OUT=1 bash deploy/compose/deploy.sh > "$fixture/deploy-signed-out" 2>&1
rg -q 'Open the link below' "$fixture/deploy-signed-out"
python3 - "$DOCKER_TEST_LOG" <<'PYCODE'
import sys
calls=open(sys.argv[1]).read().splitlines()
login=next(i for i,s in enumerate(calls) if s.endswith('auth login --api-url https://production.example --no-browser'))
assert '--token' not in calls[login] and ':ro' not in calls[login]
assert login < next(i for i,s in enumerate(calls) if s.endswith(' smoke --preflight'))
PYCODE
: > "$DOCKER_TEST_LOG"
bash deploy/compose/deploy.sh > /dev/null 2>&1
if rg -q 'auth login' "$DOCKER_TEST_LOG"; then echo 'A signed-in release check was asked to sign in again' >&2; exit 1; fi
# Enabled by profile or by domain, sites are pre-pulled, stopped with the writers and rolled with --wait.
for enable in SITES_PROFILE=1 SITES_DOMAIN=sites.example.test; do
 : > "$DOCKER_TEST_LOG"
 env "$enable" PATH="$fixture/nodeless:$PATH" bash deploy/compose/deploy.sh > "$fixture/deploy-sites"
 python3 - "$DOCKER_TEST_LOG" <<'PYCODE'
import sys
calls=open(sys.argv[1]).read().splitlines()
pull=next(s for s in calls if '--images' in s)
stop=next(s for s in calls if ' stop nix-api nix-node' in s)
roll=next(s for s in calls if ' up ' in s and s.endswith(' nix-sites-serve'))
for service in ['nix-sites-serve']:
 assert service in pull.split() and service in stop.split() and service in roll.split(), service
assert '--wait' in roll.split()
PYCODE
done
# Profile services are pulled, stopped, and rolled with the same release.
for profile in MCP_PROFILE TUNNEL_PROFILE; do
 case "$profile" in MCP_PROFILE) service=nix-mcp ;; TUNNEL_PROFILE) service=cloudflared ;; esac
: > "$DOCKER_TEST_LOG"
env "$profile=1" PATH="$fixture/nodeless:$PATH" bash deploy/compose/deploy.sh > "$fixture/deploy-$profile"
python3 - "$DOCKER_TEST_LOG" "$service" <<'PYCODE'
import sys
calls=open(sys.argv[1]).read().splitlines()
pull=next(s for s in calls if '--images' in s)
stop=next(s for s in calls if ' stop nix-api nix-node' in s)
roll=next(s for s in calls if ' up ' in s and s.endswith(' '+sys.argv[2]))
assert all(sys.argv[2] in s.split() for s in (pull, stop, roll))
assert not any('nix-sites-serve' in call.split() for call in calls)
PYCODE
done
# The drift preview must run before the first `up` can recreate a service.
python3 - "$DOCKER_TEST_LOG" <<'PYCODE'
import sys
calls=open(sys.argv[1]).read().splitlines()
drift=next(i for i,s in enumerate(calls) if s.endswith("config --hash *"))
assert drift < next(i for i,s in enumerate(calls) if ' up ' in s)
PYCODE
: > "$DOCKER_TEST_LOG"
: > "$DOCKER_TEST_LOG"
if FAIL_MIGRATION=1 PATH="$fixture/nodeless:$PATH" bash deploy/compose/deploy.sh > "$fixture/deploy-failure" 2>&1; then
 echo 'Rollout accepted a failed migration' >&2; exit 1
fi
if rg -q 'up .*nix-api nix-node' "$DOCKER_TEST_LOG"; then
 echo 'Rollout restarted writers after a failed migration' >&2; exit 1
fi
# Identity bootstrap is opt-in, runs after the migrator, and is validated before writers stop.
if rg -q 'nix-identity-bootstrap' "$DOCKER_TEST_LOG"; then echo 'Rollout bootstrapped identity without opt-in' >&2; exit 1; fi
: > "$DOCKER_TEST_LOG"
NIX_BOOTSTRAP_IDENTITY=true COMPOSE_TEST_CONFIG="$fixture/compose-bootstrap.json" PATH="$fixture/nodeless:$PATH" bash deploy/compose/deploy.sh > "$fixture/deploy-bootstrap"
python3 - "$DOCKER_TEST_LOG" <<'PYCODE'
import sys
calls=open(sys.argv[1]).read().splitlines()
check=next(i for i,s in enumerate(calls) if '--profile bootstrap config --format json' in s)
stop=next(i for i,s in enumerate(calls) if ' stop nix-api nix-node' in s)
migrate=next(i for i,s in enumerate(calls) if s.endswith('run --rm --no-deps nix-migrate'))
boot=next(i for i,s in enumerate(calls) if s.endswith('--profile bootstrap run --rm --no-deps nix-identity-bootstrap'))
presets=next(i for i,s in enumerate(calls) if s.endswith('run --rm --no-deps nix-template-presets'))
assert check < stop < migrate < boot < presets
PYCODE
for refused in missing invalid; do
 : > "$DOCKER_TEST_LOG"
 case "$refused" in
  missing) flag=true config="$fixture/compose-bootstrap-missing.json" ;;
  invalid) flag=yes config="$fixture/compose-bootstrap.json" ;;
 esac
 if NIX_BOOTSTRAP_IDENTITY="$flag" COMPOSE_TEST_CONFIG="$config" PATH="$fixture/nodeless:$PATH" bash deploy/compose/deploy.sh > "$fixture/deploy-bootstrap-$refused" 2>&1; then
  echo "Rollout accepted a $refused identity bootstrap" >&2; exit 1
 fi
 if rg -q ' stop |nix-identity-bootstrap$' "$DOCKER_TEST_LOG"; then echo "Rollout changed services before refusing a $refused identity bootstrap" >&2; exit 1; fi
done
rg -q 'needs NIX_BOOTSTRAP_TENANT_NAME' "$fixture/deploy-bootstrap-missing"
rg -q 'must be true or false' "$fixture/deploy-bootstrap-invalid"
bash deploy/compose/drift.test.sh
bash deploy/compose/prune.test.sh
bash deploy/compose/offsite.test.sh
bash deploy/compose/nightly.test.sh
echo 'Compose configuration, smoke success/failure cleanup, and default target checks passed.'
