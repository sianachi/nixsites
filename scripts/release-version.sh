#!/usr/bin/env bash
# Step one of a version release: rename "## Unreleased" in CHANGELOG.md to the version and today's
# date, and set the version in every package.json and the MCP server identity. The docs note, site
# publish, content export and tag follow by hand.
#
# Without an argument the version comes from the Unreleased section, by the rule in
# docs/release/release-process.md: a "**Breaking:**" entry moves the major number (the minor one
# while 0.x), an Added, Changed, Deprecated or Removed section moves the minor one, and Fixed or
# Security alone moves the patch.
#
# Pass an explicit version to cut a release candidate or to advance from one.
# Usage: scripts/release-version.sh [X.Y.Z[-rc.N]]
set -euo pipefail

cd "$(git rev-parse --show-toplevel)"

# Also invoked before publishing images and packaging standalone releases.
# Check the index even in sparse CI checkouts. Recording works without calls.
held=$(git ls-files --cached --others --exclude-standard -- \
  'packages/web-pets/src/pets/calls/' \
  'apps/companion/src/server/live-call*.ts' \
  'backend/src/Nix.Api/Features/Pets/PetCall*.cs' \
  'apps/web/src/files/saved-recording-player.tsx' \
  'packages/web-foundation/src/audio/recording-*')
if [ -n "$held" ]; then
  printf 'Release blocked: companion calls and recording are on hold. Use a clean release tree.\n%s\n' "$held" >&2
  exit 1
fi
if [ "${1:-}" = --check-edition ]; then
  exit 0
fi

if ! grep -q '^## Unreleased$' CHANGELOG.md; then
  echo 'release-version: CHANGELOG.md has no "## Unreleased" heading' >&2
  exit 1
fi

version=${1:-}
if [ -z "$version" ]; then
  unreleased=$(sed -n '/^## Unreleased$/,/^## [0-9]/p' CHANGELOG.md)
  current=$(sed -nE 's/^  "version": "([^"]+)".*/\1/p' package.json)
  if ! [[ $current =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
    echo "release-version: pass an explicit version when the current version is '$current'" >&2
    exit 2
  fi
  IFS=. read -r major minor patch <<<"$current"
  if grep -q '\*\*Breaking:\*\*' <<<"$unreleased" && [ "$major" -gt 0 ]; then
    version="$((major + 1)).0.0"
  elif grep -qE '\*\*Breaking:\*\*|^### (Added|Changed|Deprecated|Removed)$' <<<"$unreleased"; then
    version="$major.$((minor + 1)).0"
  elif grep -qE '^### (Fixed|Security)$' <<<"$unreleased"; then
    version="$major.$minor.$((patch + 1))"
  else
    echo 'release-version: the Unreleased section has no entries' >&2
    exit 1
  fi
fi
if ! [[ $version =~ ^[0-9]+\.[0-9]+\.[0-9]+(-rc\.(0|[1-9][0-9]*))?$ ]]; then
  echo "release-version: expected X.Y.Z or X.Y.Z-rc.N, got '$version'" >&2
  exit 2
fi

# -i.bak works with both BSD and GNU sed.
sed -i.bak "s/^## Unreleased\$/## $version - $(date +%Y-%m-%d)/" CHANGELOG.md
rm CHANGELOG.md.bak

# Two-space indent matches only the top-level "version" key.
git ls-files '*package.json' | while read -r file; do
  sed -i.bak -E "s/^  \"version\": \"[^\"]+\"/  \"version\": \"$version\"/" "$file"
  rm "$file.bak"
done

sed -i.bak -E "s/(name: 'nixctl', version: ')[^']+'/\1$version'/" apps/cli/src/mcp.ts
rm apps/cli/src/mcp.ts.bak

echo "release-version: marked $version; review with git diff."
