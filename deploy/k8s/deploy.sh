#!/usr/bin/env bash
# Applies a Nix release to k3s, in the order that keeps a bad step from reaching users:
# database -> object store -> seed -> migrations -> identity bootstrap (opt-in) -> preset reconciliation ->
# workloads -> ingress -> worker -> managed templates.
#
# Run deploy/k8s/create-secrets.sh once per cluster before the first run of this script.
# Run deploy/docker/build-and-push.sh first each time, with the same REGISTRY and TAG.
#
#   REGISTRY=ghcr.io/you/nix TAG=$(git rev-parse HEAD) \
#   OIDC_CLIENT_ID=your-client-id DOMAIN=nix.example.com \
#   deploy/k8s/deploy.sh
#
# SITES_FOREIGN_LABEL_SUFFIX (default -home) is the label suffix a second deployment sharing the
# sites domain owns (<slug>-home.$DOMAIN); slugs ending with it are refused here. Set it empty when
# no other deployment shares the domain.
#
# DOMAIN is the app's apex and also the sites domain: sites are served at <slug>.$DOMAIN. Nix signs
# people in itself (NIX_AUTH_MODE=local, the default for a new install). NIX_AUTH_MODE=oidc uses an
# OpenID Connect provider you run yourself and needs both OIDC_ISSUER and OIDC_CLIENT_ID; this script
# deploys and manages no identity provider.
#
# Managed templates need a workspace, an identity-provider project and a service-account key that a first install
# does not have yet. Set NIX_TEMPLATE_BOOT_ENABLED=false until they exist; the step is then skipped
# and everything else, the Ingress included, is applied. TEMPLATE_BOOT_* is required otherwise.
#
# NIX_BACKUP_OFFSITE (default false): true requires the nix-backup-offsite secret
# (create-secrets.sh --backup-offsite-only) and makes the nightly backup Job fail without it.
# The Job pushes off the node whenever that secret exists, whatever this flag says.
#
# Identity bootstrap (opt-in): a fresh install has no tenant or identity_provider row, so nobody can
# sign in. Once OIDC_CLIENT_ID is the real application id, deploy once with NIX_BOOTSTRAP_IDENTITY=true,
# NIX_BOOTSTRAP_TENANT_NAME and NIX_BOOTSTRAP_OIDC_PROJECT_ID (the identity provider's project id,
# the audience of machine tokens); NIX_BOOTSTRAP_TENANT_ID is optional. After migrations it runs
# deploy/seed/bootstrap_identity.sql in the postgres pod against OIDC_ISSUER/OIDC_CLIENT_ID. Idempotent.
# Local mode never needs it: Core's first-run setup creates the tenant when none exists.
#
# This version does not deploy Zitadel. A cluster whose old nix-zitadel Deployment still has replicas
# is refused: move it onto Core's own sign-in with release v0.8.1 first (docs/install.md). Passkeys moved
# that way need NIX_AUTH_PASSKEY_RP_ID, the host they were registered for, and its DNS record.
# Managed templates in local mode need TEMPLATE_BOOT_TOKEN_SECRET: a secret whose key "token" holds
# the output of `account service-token --name <name> --scopes read,write`.
#
# NIX_SITES_REQUIRE_OPERATOR_APPROVAL (default true) holds a site's first publish for an operator.
#
# NIX_PUBLIC_LINKS_ENABLED (default false) lets people share notes and files at /links/<token>.
# NIX_MCP_ENABLED (default off on a new installation) serves remote MCP at /mcp (deploy/k8s/mcp.yaml); false removes it
# and Core stops advertising the endpoint.
#
# POD_CIDR defaults to k3s's stock Flannel range (10.42.0.0/16) - confirm yours with:
#   kubectl -n kube-system get configmap -o yaml | grep -i cluster-cidr
set -euo pipefail
if [ "${NIX_DEPLOY_TARGET:-compose}" != kubernetes ]; then
  echo 'Kubernetes deployment is inactive. Use deploy/compose/deploy.sh.' >&2
  echo 'An explicit NIX_DEPLOY_TARGET=kubernetes is required to return to this target.' >&2
  exit 2
fi
cd "$(dirname "$0")/../.."
source deploy/k8s/template-boot-config.sh
source deploy/k8s/storage.sh

: "${REGISTRY:?set REGISTRY, matching what build-and-push.sh pushed to}"
: "${TAG:?set TAG, matching what build-and-push.sh pushed}"
: "${DOMAIN:?set DOMAIN, e.g. nix.example.com}"
export PUBLIC_ORIGIN="${PUBLIC_ORIGIN:-https://$DOMAIN}"
# One sign-in mode per install. local: Core signs people in itself and no identity provider is
# deployed. oidc: an outside provider you run. Unset means oidc when
# OIDC_CLIENT_ID is given, so existing deploys do not change; with neither set, local is the
# default only for a namespace that has no Nix install yet.
installed_api=$(nix_resource deployment nix-api)
if [ -z "${NIX_AUTH_MODE:-}" ] && [ -z "${OIDC_CLIENT_ID:-}" ] && [ -n "$installed_api" ]; then
  echo "Nix is already installed here. Set NIX_AUTH_MODE=oidc with OIDC_ISSUER and OIDC_CLIENT_ID for your own identity provider, or NIX_AUTH_MODE=local to switch on purpose." >&2
  exit 1
fi
AUTH_MODE="${NIX_AUTH_MODE:-$([ -n "${OIDC_CLIENT_ID:-}" ] && echo oidc || echo local)}"
case "$AUTH_MODE" in
  oidc)
    : "${OIDC_ISSUER:?set OIDC_ISSUER: NIX_AUTH_MODE=oidc needs a provider you run, none is deployed here}"
    : "${OIDC_CLIENT_ID:?set OIDC_CLIENT_ID}"
    COLLAB_OIDC_ISSUERS="$OIDC_ISSUER,$PUBLIC_ORIGIN|http://nix-api:8080/public/v1/auth/jwks"
    COLLAB_OIDC_AUDIENCE="$OIDC_CLIENT_ID,nix"
    ;;
  local)
    OIDC_ISSUER="" OIDC_CLIENT_ID=""
    COLLAB_OIDC_ISSUERS="$PUBLIC_ORIGIN|http://nix-api:8080/public/v1/auth/jwks"
    COLLAB_OIDC_AUDIENCE=nix
    ;;
  *) echo "NIX_AUTH_MODE must be local or oidc" >&2; exit 1 ;;
esac
AUTH_PASSKEY_RP_ID="${NIX_AUTH_PASSKEY_RP_ID:-}"
export AUTH_MODE AUTH_PASSKEY_RP_ID COLLAB_OIDC_ISSUERS COLLAB_OIDC_AUDIENCE
NIX_TEMPLATE_BOOT_ENABLED="${NIX_TEMPLATE_BOOT_ENABLED:-true}"
case "$NIX_TEMPLATE_BOOT_ENABLED" in
  true) require_template_boot_config || exit 1 ;;
  false) ;;
  *) echo "NIX_TEMPLATE_BOOT_ENABLED must be true or false" >&2; exit 1 ;;
esac
# The absence of an explicit setting preserves a running integration on upgrade.
if [[ -z ${NIX_MCP_ENABLED:-} ]]; then
  active=$(nix_resource deployment nix-mcp)
  NIX_MCP_ENABLED=${active:+true}
fi
case "${NIX_MCP_ENABLED:-false}" in
  true) export MCP_PUBLIC_URL="$PUBLIC_ORIGIN/mcp" MCP_UPSTREAM=http://nix-mcp:8500 ;;
  false) export MCP_PUBLIC_URL= MCP_UPSTREAM= ;;
  *) echo "NIX_MCP_ENABLED must be true or false" >&2; exit 1 ;;
esac
if [[ -z ${NIX_SITES_ENABLED:-} ]]; then
  active=$(nix_resource deployment nix-sites-serve)
  NIX_SITES_ENABLED=${active:+true}
fi
export NIX_SITES_ENABLED=${NIX_SITES_ENABLED:-false}
case $NIX_SITES_ENABLED in
  true) export NODE_ROLES=collab,companion,sites-worker ;;
  false) export NODE_ROLES=collab,companion ;;
  *) echo 'NIX_SITES_ENABLED must be true or false' >&2; exit 1 ;;
esac
export NIX_PET_RUNS_ENABLED="${NIX_PET_RUNS_ENABLED:-false}"
export NIX_PET_RUNS_PILOT_WORKSPACE="${NIX_PET_RUNS_PILOT_WORKSPACE:-}"
if [ -n "$NIX_PET_RUNS_PILOT_WORKSPACE" ] && \
    ! [[ "$NIX_PET_RUNS_PILOT_WORKSPACE" =~ ^[[:xdigit:]]{8}-[[:xdigit:]]{4}-[[:xdigit:]]{4}-[[:xdigit:]]{4}-[[:xdigit:]]{12}$ ]]; then
  echo "NIX_PET_RUNS_PILOT_WORKSPACE must be a workspace UUID" >&2
  exit 1
fi
case "$NIX_PET_RUNS_ENABLED" in
  true)
    : "${NIX_PET_RUNS_PILOT_WORKSPACE:?set NIX_PET_RUNS_PILOT_WORKSPACE when enabling pet jobs}"
    ;;
  false) ;;
  *) echo "NIX_PET_RUNS_ENABLED must be true or false" >&2; exit 1 ;;
esac
NIX_BOOTSTRAP_IDENTITY="${NIX_BOOTSTRAP_IDENTITY:-false}"
case "$NIX_BOOTSTRAP_IDENTITY" in
  true)
    : "${NIX_BOOTSTRAP_TENANT_NAME:?set NIX_BOOTSTRAP_TENANT_NAME when NIX_BOOTSTRAP_IDENTITY=true}"
    : "${NIX_BOOTSTRAP_OIDC_PROJECT_ID:?set NIX_BOOTSTRAP_OIDC_PROJECT_ID when NIX_BOOTSTRAP_IDENTITY=true}"
    ;;
  false) ;;
  *) echo "NIX_BOOTSTRAP_IDENTITY must be true or false" >&2; exit 1 ;;
esac
SITES_REQUIRE_OPERATOR_APPROVAL="${NIX_SITES_REQUIRE_OPERATOR_APPROVAL:-true}"
case "$SITES_REQUIRE_OPERATOR_APPROVAL" in
  true | false) ;;
  *) echo "NIX_SITES_REQUIRE_OPERATOR_APPROVAL must be true or false" >&2; exit 1 ;;
esac
PUBLIC_LINKS_ENABLED="${NIX_PUBLIC_LINKS_ENABLED:-false}"
case "$PUBLIC_LINKS_ENABLED" in
  true | false) ;;
  *) echo "NIX_PUBLIC_LINKS_ENABLED must be true or false" >&2; exit 1 ;;
esac
BACKUP_OFFSITE="${NIX_BACKUP_OFFSITE:-false}"
case "$BACKUP_OFFSITE" in
  true | false) ;;
  *) echo "NIX_BACKUP_OFFSITE must be true or false" >&2; exit 1 ;;
esac
export POD_CIDR="${POD_CIDR:-10.42.0.0/16}"
# Generic clusters (deploy/install.sh --kubernetes) override the k3s and Cloudflare defaults below.
export INGRESS_NAMESPACE="${INGRESS_NAMESPACE:-kube-system}"
export INGRESS_CLASS="${INGRESS_CLASS:-traefik}"
export STORAGE_CLASS="${STORAGE_CLASS:-local-path}"
export STORAGE_CLASS_RETAIN="${STORAGE_CLASS_RETAIN:-local-path-retain}"
export INGRESS_SSL_REDIRECT="${INGRESS_SSL_REDIRECT:-true}"
export TLS_HOSTS="${TLS_HOSTS:-[\"$DOMAIN\", \"*.$DOMAIN\"]}"
# true: only Cloudflare's edge may reach the Ingress and the visitor comes from CF-Connecting-IP.
# false: any ingress controller; the visitor is the X-Forwarded-For it sets.
export NIX_INGRESS_CLOUDFLARE_ONLY="${NIX_INGRESS_CLOUDFLARE_ONLY:-true}"
case "$NIX_INGRESS_CLOUDFLARE_ONLY" in
  true) export INGRESS_MIDDLEWARES=nix-cloudflare-only@kubernetescrd CLIENT_IP_HEADER=CF-Connecting-IP ;;
  false) export INGRESS_MIDDLEWARES= CLIENT_IP_HEADER=X-Forwarded-For ;;
  *) echo "NIX_INGRESS_CLOUDFLARE_ONLY must be true or false" >&2; exit 1 ;;
esac
# The web app's public front door (packages/web-foundation/src/lib/web-config.ts): a landing page for anonymous
# visitors at / and a /demo over sample data in the browser. Both off unless the install asks.
export NIX_WEB_LANDING="${NIX_WEB_LANDING:-false}" NIX_WEB_DEMO="${NIX_WEB_DEMO:-false}"
case "$NIX_WEB_LANDING:$NIX_WEB_DEMO" in
  true:true | true:false | false:true | false:false) ;;
  *) echo "NIX_WEB_LANDING and NIX_WEB_DEMO must be true or false" >&2; exit 1 ;;
esac
# The release every pod reports in Settings > About: this checkout's version, and TAG as its commit.
# install.sh keeps only deploy/, so there is no package.json there and the version stays empty.
NIX_RELEASE_VERSION="$(sed -n 's/^  "version": "\(.*\)",$/\1/p' package.json 2>/dev/null || true)"
export NIX_RELEASE_VERSION
SITES_FOREIGN_LABEL_SUFFIX="${SITES_FOREIGN_LABEL_SUFFIX--home}"
export REGISTRY TAG OIDC_ISSUER OIDC_CLIENT_ID DOMAIN SITES_REQUIRE_OPERATOR_APPROVAL SITES_FOREIGN_LABEL_SUFFIX BACKUP_OFFSITE PUBLIC_LINKS_ENABLED

render() { nix_manifest "$1" | envsubst '${NIX_STORAGE_PROVIDER} ${INITIALIZE_STORAGE} ${NIX_SITES_ENABLED} ${NODE_ROLES} ${MCP_UPSTREAM} ${OBJECT_BUCKET} ${SITES_BUCKET} ${NIX_INGRESS_CLOUDFLARE_ONLY} ${INGRESS_NAMESPACE} ${REGISTRY} ${TAG} ${OIDC_ISSUER} ${OIDC_CLIENT_ID} ${DOMAIN} ${SITES_FOREIGN_LABEL_SUFFIX} ${POD_CIDR} ${SITES_REQUIRE_OPERATOR_APPROVAL} ${PUBLIC_LINKS_ENABLED} ${BACKUP_OFFSITE} ${OBJECT_STORE_SECRET_VERSION} ${SITES_SECRET_VERSION} ${TEMPLATE_BOOT_WORKSPACE_ID} ${TEMPLATE_BOOT_OIDC_AUDIENCE} ${TEMPLATE_BOOT_OIDC_SCOPE} ${TEMPLATE_BOOT_PVC} ${TEMPLATE_BOOT_CREDENTIAL_SECRET} ${TEMPLATE_BOOT_CREDENTIAL_KEY} ${TEMPLATE_BOOT_SERVICE_KEY_FILE} ${TEMPLATE_BOOT_ACCESS_TOKEN_FILE} ${INGRESS_CLASS} ${INGRESS_MIDDLEWARES} ${STORAGE_CLASS} ${STORAGE_CLASS_RETAIN} ${INGRESS_SSL_REDIRECT} ${PUBLIC_ORIGIN} ${MCP_PUBLIC_URL} ${TLS_HOSTS} ${CLIENT_IP_HEADER} ${NIX_WEB_LANDING} ${NIX_WEB_DEMO} ${NIX_RELEASE_VERSION} ${AUTH_MODE} ${AUTH_PASSKEY_RP_ID} ${COLLAB_OIDC_ISSUERS} ${COLLAB_OIDC_AUDIENCE} ${NIX_PET_RUNS_ENABLED} ${NIX_PET_RUNS_PILOT_WORKSPACE}'; }

# The old bundled Zitadel is not managed here. Leaving it running beside a deploy that does not use it
# would keep the old sign-in reachable.
zitadel_replicas=$(nix_resource deployment nix-zitadel 'jsonpath={.spec.replicas}')
if [ -n "$zitadel_replicas" ] && [ "$zitadel_replicas" != 0 ]; then
  echo "The old nix-zitadel Deployment is still running and this version no longer deploys or manages Zitadel: migrate first with release v0.8.1 (docs/install.md, \"Moving off Zitadel\")." >&2
  exit 1
fi

if ! kubectl -n nix get secret nix-db >/dev/null 2>&1; then
  echo "secret nix-db not found in namespace nix - run deploy/k8s/create-secrets.sh first" >&2
  exit 1
fi
if ! kubectl -n nix get secret nix-auth >/dev/null 2>&1; then
  echo "secret nix-auth not found in namespace nix - run deploy/k8s/create-secrets.sh first" >&2
  exit 1
fi
if ! kubectl -n nix get secret nix-tls >/dev/null 2>&1; then
  echo 'secret nix-tls not found in namespace nix - run deploy/k8s/create-secrets.sh --tls-only' >&2
  exit 1
fi
nix_storage_config
if [ "$BACKUP_OFFSITE" = true ]; then
  for offsite_key in RESTIC_REPOSITORY RESTIC_PASSWORD AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY AWS_DEFAULT_REGION; do
    offsite_value="$(kubectl -n nix get secret nix-backup-offsite -o "jsonpath={.data['$offsite_key']}" 2>/dev/null || true)"
    if [ -z "$offsite_value" ]; then
      echo "NIX_BACKUP_OFFSITE=true but secret nix-backup-offsite is missing or lacks $offsite_key - run deploy/k8s/create-secrets.sh --backup-offsite-only" >&2
      exit 1
    fi
  done
fi
# Check volume identity before stopping any old writers. A missing claim never authorizes creation.
if [[ $NIX_STORAGE_PROVIDER = local ]]; then
  kubectl -n nix create configmap nix-volume-init --from-file=init.sh=deploy/compose/init.sh \
    --dry-run=client -o yaml | kubectl apply -f -
  kubectl -n nix delete "job/nix-volumes-$TAG" --ignore-not-found
  render deploy/k8s/local-storage.yaml | kubectl apply -f -
  kubectl -n nix wait --for=condition=complete "job/nix-volumes-$TAG" --timeout=180s
  if [[ $INITIALIZE_STORAGE = true ]]; then
    kubectl -n nix patch configmap nix-storage --type merge -p '{"data":{"pending":"false"}}'
  fi
fi
render deploy/k8s/companion-storage.yaml | kubectl apply -f -

# Retire workloads explicitly; leave all PersistentVolumeClaims intact.
kubectl -n nix delete deployment/nix-indexer --ignore-not-found
# The per-role Go workers, then nix-collab, nix-worker and nix-sites-worker, became one nix-node
# Deployment (deploy/k8s/node.yaml).
kubectl -n nix delete deployment/nix-import-worker deployment/nix-export-worker deployment/nix-plugin-worker \
  deployment/nix-calendar-worker deployment/nix-notify-worker \
  service/nix-import-worker service/nix-export-worker service/nix-plugin-worker \
  service/nix-calendar-worker service/nix-notify-worker \
  networkpolicy/go-workers-egress networkpolicy/plugin-worker-egress \
  networkpolicy/calendar-worker-egress networkpolicy/notify-worker-egress \
  deployment/nix-collab deployment/nix-worker deployment/nix-sites-worker \
  service/nix-collab service/nix-worker service/nix-sites-worker \
  networkpolicy/worker-egress networkpolicy/sites-worker-egress --ignore-not-found
retired_search=$(kubectl -n nix get statefulset nix-opensearch --ignore-not-found -o name)
if [ -n "$retired_search" ]; then
  kubectl -n nix patch statefulset nix-opensearch --type=merge \
    -p '{"spec":{"persistentVolumeClaimRetentionPolicy":{"whenDeleted":"Retain","whenScaled":"Retain"}}}'
fi
kubectl -n nix delete statefulset/nix-opensearch --ignore-not-found
kubectl -n nix delete service/nix-indexer service/nix-opensearch networkpolicy/opensearch-ingress --ignore-not-found

# Retire the log stack without deleting Loki or Grafana storage.
retired_loki=$(kubectl -n nix get statefulset nix-loki --ignore-not-found -o name)
if [ -n "$retired_loki" ]; then
  kubectl -n nix patch statefulset nix-loki --type=merge \
    -p '{"spec":{"persistentVolumeClaimRetentionPolicy":{"whenDeleted":"Retain","whenScaled":"Retain"}}}'
fi
kubectl -n nix delete deployment/nix-alloy deployment/nix-grafana --ignore-not-found
kubectl -n nix delete statefulset/nix-loki --ignore-not-found
# RabbitMQ is gone (jobs are worker_job rows leased by Core). Its PersistentVolumeClaim is kept on
# purpose: delete it by hand once nothing needs a rollback to the broker release.
kubectl -n nix delete statefulset/nix-rabbitmq service/nix-rabbitmq networkpolicy/rabbitmq-ingress \
  configmap/nix-rabbitmq-config secret/nix-rabbitmq --ignore-not-found
kubectl -n nix delete service/nix-loki service/nix-grafana --ignore-not-found
kubectl -n nix delete serviceaccount/nix-alloy role/nix-alloy rolebinding/nix-alloy \
  configmap/nix-loki-config configmap/nix-alloy-config configmap/nix-grafana-provisioning \
  secret/nix-observability --ignore-not-found

echo "== Postgres =="
render deploy/k8s/postgres.yaml | kubectl apply -f -
kubectl -n nix rollout status statefulset/postgres --timeout=180s

if [[ $BUNDLED_VERSITY = true ]]; then
  echo "== Bundled Versity =="
  render deploy/k8s/objectstore.yaml | kubectl apply -f -
  kubectl -n nix rollout status statefulset/nix-versitygw --timeout=180s
  kubectl -n nix delete "job/nix-storage-init-$TAG" --ignore-not-found
  render deploy/k8s/job-storage-init.yaml | kubectl apply -f -
  kubectl -n nix wait --for=condition=complete "job/nix-storage-init-$TAG" --timeout=180s
  if [[ $INITIALIZE_STORAGE = true ]]; then
    kubectl -n nix patch configmap nix-storage --type merge -p '{"data":{"pending":"false"}}'
  fi
fi

echo "== Seed =="
# A Job's pod template is immutable; the seed is idempotent, so re-create it rather than apply over it.
kubectl -n nix delete job/nix-db-seed --ignore-not-found
kubectl apply -f deploy/k8s/job-seed.yaml
kubectl -n nix wait --for=condition=complete job/nix-db-seed --timeout=180s

# The old deployment must stop admitting work before pending browser requests are retired.
for writer in nix-node nix-api; do
  existing=$(nix_resource deployment "$writer")
  if [[ -n $existing ]]; then
    kubectl -n nix scale "deployment/$writer" --replicas=0
    pods=$(kubectl -n nix get pod -l "app=$writer" -o name)
    if [[ -n $pods ]]; then kubectl -n nix wait --for=delete pod -l "app=$writer" --timeout=180s; fi
  fi
done
kubectl -n nix delete deployment/nix-pet-browser service/nix-pet-browser networkpolicy/nix-pet-browser secret/nix-pet-browser --ignore-not-found
kubectl -n nix exec -i statefulset/postgres -c postgres -- \
  psql -X -v ON_ERROR_STOP=1 -U postgres -d nix -f - < deploy/seed/retired_browser_jobs.sql

echo "== Migrations (tag $TAG) =="
kubectl -n nix delete "job/nix-migrate-$TAG" "job/nix-migrate-documents-$TAG" --ignore-not-found
render deploy/k8s/job-migrate.yaml | kubectl apply -f -
kubectl -n nix wait --for=condition=complete "job/nix-migrate-$TAG" --timeout=300s
render deploy/k8s/job-migrate-documents.yaml | kubectl apply -f -
kubectl -n nix wait --for=condition=complete "job/nix-migrate-documents-$TAG" --timeout=300s

if [ "$NIX_BOOTSTRAP_IDENTITY" = true ] && [ "$AUTH_MODE" = oidc ]; then
  echo "== Identity bootstrap =="
  kubectl -n nix exec -i statefulset/postgres -c postgres -- \
    psql -X -v ON_ERROR_STOP=1 -U postgres -d nix \
    -v tenant_name="$NIX_BOOTSTRAP_TENANT_NAME" -v tenant_id="${NIX_BOOTSTRAP_TENANT_ID:-}" \
    -v oidc_issuer="$OIDC_ISSUER" -v oidc_client_id="$OIDC_CLIENT_ID" \
    -v oidc_project_id="$NIX_BOOTSTRAP_OIDC_PROJECT_ID" \
    -f - < deploy/seed/bootstrap_identity.sql
fi

echo "== Template presets (tag $TAG) =="
kubectl -n nix delete "job/nix-template-presets-$TAG" --ignore-not-found
kubectl -n nix create configmap nix-template-presets \
  --from-file=seed_template_presets.sql=deploy/seed/seed_template_presets.sql \
  --dry-run=client -o yaml | kubectl apply -f -
render deploy/k8s/job-template-presets.yaml | kubectl apply -f -
if ! kubectl -n nix wait --for=condition=complete "job/nix-template-presets-$TAG" --timeout=180s; then
  kubectl -n nix describe "job/nix-template-presets-$TAG" >&2 || true
  kubectl -n nix logs -l job-name="nix-template-presets-$TAG" --tail=200 >&2 || true
  exit 1
fi

echo "== Workloads =="
render deploy/k8s/api.yaml | kubectl apply -f -
kubectl -n nix scale deployment/nix-api --replicas=1
kubectl -n nix rollout status deployment/nix-api --timeout=180s
render deploy/k8s/node.yaml | kubectl apply -f -
kubectl -n nix scale deployment/nix-node --replicas=1
if [[ $NIX_SITES_ENABLED = true ]]; then
  render deploy/k8s/sites.yaml | kubectl apply -f -
  kubectl -n nix rollout status deployment/nix-sites-serve --timeout=180s
else
  kubectl -n nix delete ingress/nix-sites ingress/nix-sites-custom-hosts service/nix-sites-serve deployment/nix-sites-serve networkpolicy/sites-serve-egress --ignore-not-found
fi
if [[ -n $MCP_PUBLIC_URL ]]; then kubectl -n nix delete ingress/nix-mcp --ignore-not-found; fi
if [ -n "$MCP_PUBLIC_URL" ]; then
  render deploy/k8s/mcp.yaml | kubectl apply -f -
  kubectl -n nix rollout status deployment/nix-mcp --timeout=180s
else
  kubectl -n nix delete ingress/nix-mcp service/nix-mcp deployment/nix-mcp --ignore-not-found
fi
echo "== Ingress =="
if [ "$NIX_INGRESS_CLOUDFLARE_ONLY" = true ]; then kubectl apply -f deploy/k8s/cloudflare-only.yaml; fi
render deploy/k8s/ingress.yaml | kubectl apply -f -
kubectl -n nix rollout status deployment/nix-node --timeout=180s
kubectl -n nix delete deployment/nix-web service/nix-web configmap/nix-caddy --ignore-not-found
render deploy/k8s/backup.yaml | kubectl apply -f -

if [ "$NIX_TEMPLATE_BOOT_ENABLED" = true ]; then
  kubectl -n nix get "persistentvolumeclaim/$TEMPLATE_BOOT_PVC" >/dev/null
  kubectl -n nix get "secret/$TEMPLATE_BOOT_CREDENTIAL_SECRET" >/dev/null

  kubectl -n nix create configmap nix-template-boot-script \
    --from-file=sync-managed-templates.mjs=deploy/template-sync/sync-managed-templates.mjs \
    --dry-run=client -o yaml | kubectl apply -f -

  echo "== Managed templates (tag $TAG) =="
  kubectl -n nix delete "job/nix-template-boot-$TAG" --ignore-not-found
  render deploy/k8s/job-template-sync.yaml | kubectl apply -f -
  if ! kubectl -n nix wait --for=condition=complete "job/nix-template-boot-$TAG" --timeout=300s; then
    kubectl -n nix describe "job/nix-template-boot-$TAG" >&2 || true
    kubectl -n nix get pods -l job-name="nix-template-boot-$TAG" -o wide >&2 || true
    kubectl -n nix logs -l job-name="nix-template-boot-$TAG" --all-containers --tail=200 >&2 || true
    exit 1
  fi
else
  echo "== Managed templates skipped (NIX_TEMPLATE_BOOT_ENABLED=false) =="
fi


echo "Deployed tag $TAG. Next: DOMAIN=$DOMAIN PUBLIC_ORIGIN=$PUBLIC_ORIGIN deploy/k8s/verify.sh"
