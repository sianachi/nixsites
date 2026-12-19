#!/usr/bin/env bash
# Obtain a consistent local backup and restore the original schedule and writers on exit.
set -euo pipefail
[[ ${NIX_DEPLOY_TARGET:-} = kubernetes ]] || { echo 'Set NIX_DEPLOY_TARGET=kubernetes' >&2; exit 2; }
k() { kubectl -n nix "$@"; }
[[ $(k get configmap nix-storage -o jsonpath='{.data.provider}') = local ]] ||
  { echo 'This procedure requires local storage.' >&2; exit 2; }
job=nix-backup-cold-$(date -u +%Y%m%d%H%M%S)
suspended=$(k get cronjob nix-backup -o jsonpath='{.spec.suspend}')
stopped=()
restart() {
  local result=$? writer
  for writer in ${stopped[@]+"${stopped[@]}"}; do
    if ! k scale "deployment/$writer" --replicas=1; then
      echo "Restart $writer manually." >&2
      result=1
    fi
  done
  if [[ $suspended != true ]]; then
    k patch cronjob nix-backup --type merge -p '{"spec":{"suspend":false}}' || result=1
  fi
  for writer in ${stopped[@]+"${stopped[@]}"}; do
    k rollout status "deployment/$writer" --timeout=300s || result=1
  done
  exit "$result"
}
trap restart EXIT
trap 'exit 130' INT TERM
k patch cronjob nix-backup --type merge -p '{"spec":{"suspend":true}}'
# Check after suspending. A failed status read must never count as an idle schedule.
active=$(k get cronjob nix-backup -o jsonpath='{.status.active[*].name}')
[[ -z $active ]] || { echo 'A scheduled backup is already running.' >&2; exit 1; }
for writer in nix-node nix-api; do
  [[ $(k get deployment "$writer" -o jsonpath='{.spec.replicas}') = 1 ]] || {
    echo "Expected one $writer instance." >&2; exit 2;
  }
done
for writer in nix-node nix-api; do
  stopped=("$writer" ${stopped[@]+"${stopped[@]}"})
  k scale "deployment/$writer" --replicas=0
  pods=$(k get pod -l "app=$writer" -o name)
  if [[ -n $pods ]]; then k wait --for=delete pod -l "app=$writer" --timeout=180s; fi
done
k create job "$job" --from=cronjob/nix-backup
k wait --for=condition=complete "job/$job" --timeout=3600s
echo "Cold backup completed in $job. Preserve the matching configuration and Secrets."
