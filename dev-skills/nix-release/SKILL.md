---
name: nix-release
description: Cut a Nix version from merged main. Use when asked to release, cut, tag or publish a version, or to prepare one.
---

# Release a Nix version

A version is a tag on merged `main` whose images CI already published. Deploying to an install is
a separate act with its own runbook (`deploy/README.md`); this skill ends at the tag and the
GitHub release. Each step below has a gate; stop at the first gate that fails and report it.

## 1. Ready

- Every workflow that ran on the SHA to tag is green, the images workflow among them: the tag
  step fails when that SHA has no published images.
- Migrations since the last tag were reviewed, and the changes have run on a production install.
  A minor wants a week there; when it has had less, say so and let the owner decide.
- No open security finding on a surface the release touches. Unreviewed merges since the last tag
  get their review now.
- `/ponytail-debt` run and its ledger read: nothing in it blocks this version.
- `node scripts/third-party-notices.mjs --check` passes after `pnpm install` and a
  `dotnet restore` of `backend/src`. On failure regenerate and commit `THIRD-PARTY-NOTICES.txt`.
- `## Unreleased` in `CHANGELOG.md` covers every user-facing change since the last tag. Compare it
  against `git log <last-tag>..HEAD --oneline` and add what is missing. Every `**Breaking:**`
  entry says the step to take.

Gate: all seven hold.

## 2. Version

`scripts/release-version.sh` with no argument. It picks the number from the Unreleased sections,
renames the heading, and sets the version in every `package.json` and the MCP identity. Pass a
number only when the owner names one.

Gate: `git diff --stat` shows only `CHANGELOG.md`, `package.json` files and `apps/cli/src/mcp.ts`.

## 3. Docs

Site content is edited in Nix, then exported.

1. Write the version's user-facing entry into the month's Changelog note in the live Nix Docs
   workspace (`nixctl note write`). The note needs a `date` property to appear in the list. Update
   any help page the release makes wrong. Note and site ids are in the local operator notes.
2. Publish the docs site: `nixctl site publish <siteId> --yes --wait`, with `--refresh-paths`
   when a page moved. A `worker_failed` with nothing logged has passed on one retry.
3. `scripts/export-site-content.sh [profile]`, then commit `docs/site/**`. The script waits out
   Core's rate limit by itself; rerun only when it gives up. Diff the page list against the
   previous snapshot and report any page that vanished.

Gate: the live Changelog page shows the new version, and the export commit holds it.

## 4. Merge and tag

1. Open a PR with the version commit and the export, and merge it once CI is green.
2. On merged `main`: `git tag vX.Y.Z <sha>` and push the tag. The images workflow retags that
   SHA's images as `vX.Y.Z` and `latest`.
3. `gh release create vX.Y.Z --title vX.Y.Z --notes-file <the changelog section>`. Publishing
   the release starts the artifacts workflow, which attaches the release files.

Gate: the tag points at a commit on `main`, the `vX.Y.Z` image tag exists in the registry, and the
release page lists the files.

## 5. After

- Sites set to republish on release are published by hand: no hook does it yet.
- A hotfix follows the same steps from a `hotfix/<slug>` branch off the released SHA.
- Refresh the local operator notes: the new tag, its SHA, and what is still owed.
- Report the version, the SHA, each gate's result and anything skipped.
