#!/usr/bin/env bash
# Build immutable local Compose images from a committed tree, without copying secrets.
set -euo pipefail
root=$(cd "$(dirname "$0")/../.." && pwd)
ref=${1:-HEAD}
sha=$(git -C "$root" rev-parse --verify "$ref^{commit}")
context=$(mktemp -d)
trap 'rm -rf "$context"' EXIT
git -C "$root" archive "$sha" | tar -x -C "$context"
docker build --target api -f "$context/deploy/docker/backend.Dockerfile" -t "localhost/nix/api:$sha" "$context"
docker build --target collab -f "$context/deploy/docker/node.Dockerfile" -t "localhost/nix/collab:$sha" "$context"
docker build --target release-tools -f "$context/deploy/docker/release-tools.Dockerfile" -t "localhost/nix/release-tools:$sha" "$context"
printf 'Built Compose release %s. Set NIX_IMAGE_TAG to this SHA.\n' "$sha"
