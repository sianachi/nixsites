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
  if [[ $* == "buildx imagetools create "* ]]; then
    printf '%s\n' "$*" >> "$fixture/retagged"
    return
  fi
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

awk '
  /^      - name: Verify the whole release before moving any tag$/ { release = 1; next }
  release && /^      - / { exit }
  release && sub(/^          /, "") { print }
' .github/workflows/release-images.yml > "$fixture/release-images.sh"
test -s "$fixture/release-images.sh"

check_release_tags() (
  export GITHUB_REF_NAME=$1
  : > "$fixture/retagged"
  source "$fixture/release-images.sh"

  for name in api collab release-tools; do
    image="ghcr.io/fixture/nix/$name"
    targets="-t $image:$1"
    if [[ ${2:-} == latest ]]; then
      targets+=" -t $image:latest"
    fi
    printf 'buildx imagetools create %s %s:after\n' "$targets" "$image"
  done > "$fixture/expected-tags"
  diff -u "$fixture/expected-tags" "$fixture/retagged"
)

check_release_tags v0.9.1 latest
check_release_tags v1.0.0-rc.1 latest
check_release_tags v1.2.3-rc.12 latest
check_release_tags v1.0.0-rc
check_release_tags v1.0.0-beta.1
check_release_tags v1.0.0-rc.1-extra
echo 'Release image planning and tagging checks passed.'
