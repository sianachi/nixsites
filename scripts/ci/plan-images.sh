#!/usr/bin/env bash
# Keep the path lists in step with COPY in deploy/docker/*.Dockerfile.
set -euo pipefail
registry="ghcr.io/$(printf '%s' "$GITHUB_REPOSITORY_OWNER" | tr '[:upper:]' '[:lower:]')/nix"
changed="$RUNNER_TEMP/changed"
all=false
if [ -z "${BEFORE:-}" ] || [ "$BEFORE" = 0000000000000000000000000000000000000000 ]; then
  all=true
elif ! git fetch --no-tags --depth=1 origin "$BEFORE"; then
  all=true
else
  git diff --name-only "$BEFORE" "$GITHUB_SHA" > "$changed"
  # The build context and this workflow affect every image.
  if grep -qxE '\.dockerignore|\.github/workflows/ci-images\.yml|scripts/ci/plan-images\.sh' "$changed"; then all=true; fi
fi
echo "Rebuild everything: $all"

# A path ending in / matches everything under it; any other path matches itself.
touches() {
  [ "$all" = true ] && return 0
  local f p
  while IFS= read -r f; do
    for p in "$@"; do
      if [ "$f" = "$p" ] || { [[ "$p" == */ ]] && [[ "$f" == "$p"* ]]; }; then return 0; fi
    done
  done < "$changed"
  return 1
}

decide() {
  local name="$1"; shift
  if touches "$@"; then echo build; return; fi
  if ! docker buildx imagetools inspect --raw "$registry/$name:$BEFORE" 2>/dev/null |
      jq -ef deploy/docker/release-platforms.jq >/dev/null; then
    echo "::notice::$name:$BEFORE is absent or missing a platform, rebuilding $name" >&2
    echo build; return
  fi
  echo retag
}

build='[]'; publish='[]'; retag='[]'
plan() {
  local name="$1" dockerfile="$2" target="$3"; shift 3
  if [ "$(decide "$name" "$dockerfile" "$@")" = build ]; then
    for arch in amd64 arm64; do
      runner=ubuntu-24.04; [ "$arch" = arm64 ] && runner=ubuntu-24.04-arm
      build=$(jq -c --arg n "$name" --arg d "$dockerfile" --arg t "$target" --arg a "$arch" --arg r "$runner" \
        '. + [{name: $n, dockerfile: $d, target: $t, arch: $a, runner: $r}]' <<< "$build")
    done
    publish=$(jq -c --arg n "$name" '. + [$n]' <<< "$publish")
  else
    retag=$(jq -c --arg n "$name" '. + [$n]' <<< "$retag")
  fi
}

node_root="THIRD-PARTY-NOTICES.txt package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json packages/"
# shellcheck disable=SC2086
{
  plan api deploy/docker/backend.Dockerfile api Nix.slnx backend/ $node_root apps/web/ apps/collab/package.json scripts/fetch-embedding-model.sh scripts/fetch-pdf-fonts.sh
  plan collab deploy/docker/node.Dockerfile collab $node_root deploy/template-sync/ apps/collab/ apps/companion/ apps/sites/ apps/node-host/ apps/web/package.json
  plan release-tools deploy/docker/release-tools.Dockerfile release-tools $node_root deploy/template-sync/ \
    apps/cli/ apps/web/package.json apps/collab/package.json deploy/compose/smoke.mjs deploy/compose/nixctl.sh \
    deploy/compose/verify-artifact.py deploy/docker/release-tools-entrypoint.sh
}

jq -en --argjson publish "$publish" --argjson retag "$retag" \
  '($publish + $retag | sort) == ["api", "collab", "release-tools"]' >/dev/null

{
  echo "build=$build"
  echo "publish=$publish"
  echo "retag=$retag"
} >> "$GITHUB_OUTPUT"
{
  echo "### Image plan"
  echo "- Rebuild: $(jq -r 'join(", ")' <<< "$publish")"
  echo "- Carried forward from \`${BEFORE:-none}\`: $(jq -r 'join(", ")' <<< "$retag")"
} >> "$GITHUB_STEP_SUMMARY"
