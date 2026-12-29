#!/usr/bin/env bash
# Self-test for release-version.sh against a scratch repository.
set -euo pipefail

script="$(cd "$(dirname "$0")" && pwd)/release-version.sh"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

cd "$work"
# Keep the scratch repository independent of the caller's checkout and index.
unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE GIT_COMMON_DIR
git init -q
mkdir -p packages/a apps/cli/src
printf "new McpServer({ name: 'nixctl', version: '0.1.0' });\n" > apps/cli/src/mcp.ts
printf '# Changelog\n\n## Unreleased\n\n- New thing.\n\n## 0.1.0 - 2026-01-01\n' > CHANGELOG.md
printf '{\n  "name": "root",\n  "version": "0.1.0"\n}\n' > package.json
printf '{\n  "version": "0.1.0",\n  "dependencies": {\n    "x": {\n      "version": "9.9.9"\n    }\n  }\n}\n' > packages/a/package.json
git add CHANGELOG.md package.json packages/a/package.json apps/cli/src/mcp.ts

fail() { echo "FAIL: $1" >&2; exit 1; }

for allowed in packages/web-pets/src/pets/calls/voice.ts apps/companion/src/server/live-calls.ts \
  backend/src/Nix.Api/Features/Pets/PetCalls.cs; do
  mkdir -p "$(dirname "$allowed")"
  touch "$allowed"
  git add "$allowed"
done
"$script" --check-edition
for held in packages/web-pets/src/pets/calls/recording-panel.tsx \
  packages/web-pets/src/pets/calls/capture.ts \
  apps/web/src/files/saved-recording-player.tsx packages/web-foundation/src/audio/recording-source.ts; do
  mkdir -p "$(dirname "$held")"
  touch "$held"
  "$script" --check-edition >/dev/null 2>&1 && fail "untracked $held should block publication"
  git add "$held"
  "$script" 0.2.0 >/dev/null 2>&1 && fail "tracked $held should block versioning"
  git rm -qf "$held"
done
git diff --quiet || fail 'release hold should leave version files untouched'

for invalid in 1.2 v1.0.0-rc.1 1.0.0-rc 1.0.0-rc.-1 1.0.0-rc.01 1.0.0-rc.1extra; do
  "$script" "$invalid" >/dev/null 2>&1 && fail "invalid version $invalid should be refused"
done
git diff --quiet || fail 'invalid versions should leave release files untouched'

check_version() {
  local version=$1
  grep -Fqx "## $version - $(date +%Y-%m-%d)" CHANGELOG.md || fail 'Unreleased heading should be renamed'
  grep -Fqx "  \"version\": \"$version\"" package.json || fail 'root package.json should be bumped'
  grep -Fqx "  \"version\": \"$version\"," packages/a/package.json || fail 'workspace package.json should be bumped'
  grep -Fq "version: '$version'" apps/cli/src/mcp.ts || fail 'the MCP server identity should be bumped'
}

"$script" 0.2.0 >/dev/null
check_version 0.2.0
"$script" 0.3.0 >/dev/null 2>&1 && fail 'a changelog without Unreleased should be refused'

for version in 1.0.0-rc.1 1.0.0-rc.2 1.0.0; do
  sed '1,2d' CHANGELOG.md > history
  {
    printf '# Changelog\n\n## Unreleased\n\n### Fixed\n\n- A fix.\n\n'
    cat history
  } > CHANGELOG.md
  if [[ $version != 1.0.0-rc.1 ]]; then
    "$script" >/dev/null 2>&1 && fail 'advancing from an RC should require an explicit version'
  fi
  "$script" "$version" >/dev/null
  check_version "$version"
done

grep -Eqx '## 1\.0\.0-rc\.1 - [0-9-]+' CHANGELOG.md || fail 'RC headings should be retained'
grep -Fqx '## 0.1.0 - 2026-01-01' CHANGELOG.md || fail 'older headings should be untouched'
grep -Fq '"version": "9.9.9"' packages/a/package.json || fail 'nested version keys should be untouched'
[ -z "$(find . -name '*.bak')" ] || fail 'no .bak files should be left behind'

# Without an argument the version comes from the Unreleased section's headings.
next() {
  printf '# Changelog\n\n## Unreleased\n\n%b\n## %s - 2026-01-01\n\n### Added\n\n- Old.\n' "$2" "$1" > CHANGELOG.md
  sed -i.bak -E "s/^  \"version\": \"[^\"]+\"/  \"version\": \"$1\"/" package.json && rm package.json.bak
  "$script" >/dev/null || return 1
  sed -nE 's/^  "version": "([^"]+)".*/\1/p' package.json
}
expect() { [ "$1" = "$2" ] || fail "$3: expected $2, got $1"; }

expect "$(next 0.3.1 '### Fixed\n\n- A fix.\n')" 0.3.2 'fixes only should move the patch'
expect "$(next 0.3.1 '### Security\n\n- A fix.\n')" 0.3.2 'security only should move the patch'
expect "$(next 0.3.1 '### Added\n\n- A feature.\n\n### Fixed\n\n- A fix.\n')" 0.4.0 'an addition should move the minor'
expect "$(next 0.3.1 '### Changed\n\n- **Breaking:** a rename.\n')" 0.4.0 'a breaking change before 1.0 should move the minor'
expect "$(next 1.2.3 '### Changed\n\n- **Breaking:** a rename.\n')" 2.0.0 'a breaking change after 1.0 should move the major'
(next 0.3.1 '') >/dev/null 2>&1 && fail 'an empty Unreleased section should be refused'

echo 'release-version: all tests passed.'
