# Images and tags

# Images and tags

CI builds Nix's images in `.github/workflows/ci-images.yml` on every push to `main`, and on demand.

| Image | Contents |
| --- | --- |
| api | Core, the web app it serves, and Core's database migrations and account commands |
| collab | The Node service (collaboration, AI pets and the sites worker, chosen with NIX\_NODE\_ROLES), its document migration command, and the separate sites serving process |
| release-tools | nixctl, the remote MCP service and the release smoke test, so the host needs no Node |

## Tags

Every image is tagged with its full 40-character commit SHA and published as `ghcr.io/<owner>/nix/<image>:<full-commit-sha>`. A stable release (`vX.Y.Z`) or a numbered release candidate (`vX.Y.Z-rc.N`) adds its version tag and updates `latest` on all three images without rebuilding them.

The installers use the release marked Latest on GitHub by default. Use `--version` to pin a tag or a full commit SHA. Run the deployment scripts and manifest from that same commit.

## Architectures

Each image is built natively on an `amd64` runner and an `arm64` runner, and the two are joined into one multi-architecture manifest. The same tag runs on an x86 server and on an ARM board.

## Rebuilding only what changed

A planning step works out which images' inputs changed in a commit. Only those are rebuilt; the others are re-tagged from the previous build with the new SHA, so every commit still has a complete set.

## Building your own

You do not need to build images to run Nix. If you want to, `deploy/compose/build.sh <ref>` builds local images from a clean `git archive` of a commit for use with `NIX_IMAGE_REGISTRY=localhost/nix`, and `deploy/docker/build-and-push.sh` builds and pushes all three to your own registry for Kubernetes. Do not build images on a production host as a routine release step.

