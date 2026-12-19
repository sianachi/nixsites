#!/usr/bin/env bash
# Post-deploy checks, in order - each fails in a distinguishable way. Run after deploy/k8s/deploy.sh.
#
#   DOMAIN=nix.example.com SITE_HOST=docs.nix.example.com deploy/k8s/verify.sh
#
# PUBLIC_ORIGIN defaults to https://$DOMAIN; an http://<name>.localhost try-out passes its own.
#
# SITE_HOST is optional: a published site's hostname under $DOMAIN, checked for the site CSP and
# for the absence of Set-Cookie.
#
# Complete browser sign-in, offline and concurrent edit checks after the automated probes.
set -euo pipefail
: "${DOMAIN:?set DOMAIN, e.g. nix.example.com}"
ORIGIN="${PUBLIC_ORIGIN:-https://$DOMAIN}"

echo "== Pods =="
kubectl -n nix get pods

echo "== Private workloads =="
for deployment in nix-api nix-node nix-mcp nix-sites-serve; do
  installed=$(kubectl -n nix get deployment "$deployment" --ignore-not-found -o name)
  if [[ -n $installed ]]; then
    kubectl -n nix rollout status "$installed" --timeout=180s
  elif [[ $deployment = nix-api || $deployment = nix-node ]]; then
    echo "Missing $deployment" >&2; exit 1
  fi
done
provider=$(kubectl -n nix get configmap nix-storage -o jsonpath='{.data.provider}')
case $provider in
  local) kubectl -n nix get pvc nix-storage nix-publication nix-api-data-protection nix-companion-data ;;
  s3)
    endpoint=$(kubectl -n nix get secret nix-object-store -o jsonpath='{.data.endpoint}' | base64 -d)
    if [[ ${endpoint%/} = http://nix-versitygw:7070 ]]; then
      kubectl -n nix rollout status statefulset/nix-versitygw --timeout=180s
    fi ;;
  *) echo 'Unknown storage provider' >&2; exit 1 ;;
esac
echo "== Public web, API and browser session =="
"${NIXCTL_BIN:-nixctl}" --json health --api-url "$ORIGIN" --check-web --check-session

if [ -n "${SITE_HOST:-}" ]; then
  case "$SITE_HOST" in
    *".$DOMAIN") ;;
    *) echo "SITE_HOST must be a hostname under $DOMAIN." >&2; exit 1 ;;
  esac
  site_headers="$(curl -sS -D - -o /dev/null -w '%{http_code}' "https://$SITE_HOST/")"
  site_status="${site_headers##*$'\n'}"
  echo "$site_status site $SITE_HOST"
  if [ "$site_status" != 200 ]; then
    echo "Site $SITE_HOST did not answer 200." >&2
    exit 1
  fi
  if ! printf '%s\n' "$site_headers" | grep -qi "^content-security-policy: default-src 'none'"; then
    echo "Site $SITE_HOST is missing the sites Content-Security-Policy." >&2
    exit 1
  fi
  if printf '%s\n' "$site_headers" | grep -qi '^set-cookie:'; then
    echo "Site $SITE_HOST set a cookie." >&2
    exit 1
  fi
else
  echo "SITE_HOST not set - skipping the published-site check."
fi

echo "== Off-node backup =="
# The nightly Job succeeds only after its offsite push, forget and check, so with the secret present
# its last success is the age of the newest offsite snapshot.
if kubectl -n nix get secret nix-backup-offsite >/dev/null 2>&1; then
  last_backup="$(kubectl -n nix get cronjob nix-backup -o jsonpath='{.status.lastSuccessfulTime}')"
  offsite_since="$(kubectl -n nix get secret nix-backup-offsite -o jsonpath='{.metadata.creationTimestamp}')"
  # RFC 3339 UTC timestamps order as strings; a success before the secret existed pushed nothing.
  if [ -z "$last_backup" ] || [[ "$last_backup" < "$offsite_since" ]]; then
    echo "WARNING: offsite configured but no nix-backup run has succeeded since."
  else
    backup_age_hours=$(( ($(date -u +%s) - $(date -u -d "$last_backup" +%s 2>/dev/null || date -u -j -f '%Y-%m-%dT%H:%M:%SZ' "$last_backup" +%s)) / 3600 ))
    echo "last successful offsite snapshot $last_backup (${backup_age_hours}h ago)"
    if [ "$backup_age_hours" -gt 36 ]; then
      echo "WARNING: the last offsite snapshot is older than 36 hours - check: kubectl -n nix logs -l app=nix-backup -c offsite"
    fi
  fi
else
  echo "nix-backup-offsite not configured - backups stay on the node."
fi

echo "Automated checks done. Remaining: sign in, two-browser edit, PDF export, deep-route reload."
