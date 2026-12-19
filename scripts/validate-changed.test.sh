#!/usr/bin/env bash
set -euo pipefail

script_dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
runner="$script_dir/validate-changed.sh"

output=$("$runner" --dry-run apps/web/src/app.tsx)
case "$output" in
  *'pnpm --filter @nix/web typecheck'*) ;;
  *) echo 'validate-changed dry run omitted the web typecheck.' >&2; exit 1 ;;
esac

# A deployment check may consume stdin, including through kubectl or Docker.
fixture=$(mktemp -d)
trap 'rm -rf "$fixture"' EXIT
cp "$runner" "$fixture/"
cat > "$fixture/changed-path-checks.sh" <<'EOF'
#!/usr/bin/env bash
printf '%s\n' 'cat >/dev/null' 'echo second-check-ran'
EOF
chmod +x "$fixture/changed-path-checks.sh"
output=$("$fixture/validate-changed.sh" --working-tree)
if ! grep -qx 'second-check-ran' <<<"$output"; then
  echo 'validate-changed skipped a check after a previous command read stdin.' >&2
  exit 1
fi

echo 'validate-changed.test: passed'
