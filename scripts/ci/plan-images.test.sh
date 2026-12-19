#!/usr/bin/env bash
# Exercise the real change planner without a registry or Git remotes.
set -euo pipefail
cd "$(dirname "$0")/../.."
fixture=$(mktemp -d)
trap 'rm -rf "$fixture"' EXIT
export RUNNER_TEMP=$fixture GITHUB_REPOSITORY_OWNER=Fixture GITHUB_SHA=after BEFORE=before
export GITHUB_STEP_SUMMARY="$fixture/summary" GITHUB_OUTPUT="$fixture/output"
git() {
  case $1 in
    fetch) return 0 ;;
    diff) printf '%s\n' "$changed_file" ;;
    *) return 1 ;;
  esac
}
docker() {
  [[ $* = "buildx imagetools inspect --raw ghcr.io/fixture/nix/"* &&
     $* != "buildx imagetools inspect --raw ghcr.io/fixture/nix/${missing:-none}:before" ]] || return 1
  local arch=arm64
  if [[ $* = *"/${incomplete:-none}:before" ]]; then arch=amd64; fi
  jq -n --arg arch "$arch" '{manifests: [
    {platform:{os:"linux",architecture:"amd64"}},
    {platform:{os:"unknown",architecture:"unknown"}},
    {platform:{os:"linux",architecture:$arch}}
  ]}'
}
check() (
  changed_file=$1
  : > "$GITHUB_OUTPUT"
  source scripts/ci/plan-images.sh >/dev/null
  jq -en --argjson builds "$build" --argjson publish "$publish" --argjson retag "$retag" \
    --argjson expected "$2" '
      ($publish|sort) == ($expected|sort)
      and (($publish + $retag)|sort) == ["api","collab","release-tools"]
      and ([$builds[].name]|unique) == ($publish|sort)
      and ($builds|group_by(.name)|all(map(.arch)|sort == ["amd64","arm64"]))' >/dev/null ||
    { echo "Unexpected image plan for $changed_file" >&2; exit 1; }
)
all_images='["api","collab","release-tools"]'
check apps/web/src/home.tsx '["api"]'
check apps/sites/src/serve/index.ts '["collab"]'
check deploy/compose/smoke.mjs '["release-tools"]'
check THIRD-PARTY-NOTICES.txt "$all_images"
check packages/api-client/src/client.ts "$all_images"
check .github/workflows/ci-images.yml "$all_images"
check docs/install.md '[]'
missing=collab check docs/install.md '["collab"]'
incomplete=api check docs/install.md '["api"]'
BEFORE= check docs/install.md "$all_images"
grep -Fqx '          images=(api collab release-tools)' .github/workflows/release-images.yml
echo 'Release image planning checks passed.'
