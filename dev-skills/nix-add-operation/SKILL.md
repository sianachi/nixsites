---
name: nix-add-operation
description: The generated-file chain behind every Core route. Use when the API contract changes - an /api/v1 route, a request or response field or an error code is added, renamed, removed or reshaped - or a pet tool is added or renamed.
---

# Add or change a Core operation

One route change fans out into a chain of generated and classified files. CI checks each link in a
separate workflow, so a missed link turns CI red one push at a time. Walk the whole chain before
the first commit.

## The chain

Run in this order; each step reads the output of the one before.

1. **Contract.** `dotnet build backend/src/Nix.Api/Nix.Api.csproj -p:NixGenerateOpenApiContract=true`
   rewrites `backend/openapi/nix-api.json`. Ordinary builds leave it stale.
2. **Client.** `pnpm --filter @nix/api-client generate` rewrites `packages/api-client/src/generated/`.
   Then add or adjust the hand-written resource and Zod schema in `src/resources/` and `src/schemas/`.
3. **Token scope.** Classify the route in `Classify()` in
   `backend/src/Nix.Api/Authentication/AccessTokenScopePolicy.cs`, and give it a row in
   `ExpectedByOperation` in `AccessTokenScopePolicyTests.cs`. The test compares both ways: a
   removed or renamed operation loses or renames its row.
4. **Pet capability.** `packages/api-client/src/pet-capabilities.json` is hand-edited and must
   hold exactly the generated operations: add an entry, and drop or rename it when the operation
   goes or moves. An entry is `{ mode, method, path }`, with `method` and `path` equal to the
   contract's and no other keys. `mode` is `read`, `review`, `routine`, `human` or `internal`;
   every human-only operation (step 5) is `human`. Core embeds this file.
5. **Human-only.** When a pet or assistant must never call it (credentials, tokens, locks, sharing,
   approvals), add the rule in both `HUMAN_ONLY` in `packages/api-client/src/operations.ts` and
   `HumanOnly` in `PetTurnPolicy.cs`, plus an example in `src/fixtures/human-only.json`, which both
   sides replay.
6. **API reference.** `node scripts/generate-api-docs.mjs` rewrites the reference, the error-code
   pages and the contract copy under `docs/site/nix-docs/generated/` and `markdown/api/`.
7. **Callers.** `nixctl` and MCP reach any operation through the generated catalog
   (`find_nix_action` / `run_nix_action`), so a dedicated command or tool is optional. Add one only
   for a flow people run by name.
8. **Pet tools.** When the companion's tool catalog, tool names or always-on rules change, raise
   `TOOL_VERSION` in `apps/companion/src/core/account.ts`: the companion restarts each open
   provider thread on its next send so it receives the new catalog. A tool that calls a new route
   needs the Core that serves it, so the changelog entry says Core and the companion deploy together.
9. **Tests.** An HTTP test for the route beside the feature's existing ones in
   `backend/tests/Nix.Integration.Tests`, covering the caller who must be refused, and a client
   test for the new resource method.
10. **Changelog.** An entry under `## Unreleased`; `**Breaking:**` when a field, command or tool that
   worked stops working.

## Done when

Run both generators once more after your last code edit; the second run changes no file. Then
the checks pass:

```
dotnet build backend/src/Nix.Api/Nix.Api.csproj -p:NixGenerateOpenApiContract=true
pnpm --filter @nix/api-client generate
pnpm --filter @nix/api-client test
node --test scripts/api-docs/policy.test.mjs scripts/api-docs/facts.test.mjs
node scripts/generate-api-docs.mjs --check
dotnet test --project backend/tests/Nix.Tests/Nix.Tests.csproj
npx prettier --check <every touched ts, tsx and json file>   # again after any --write
```

Then run what `scripts/changed-path-checks.sh --working-tree` prints for the rest of the diff
(format, analyzers, layering guards).

## Gotchas

- The generator can emit a `locked` default hunk in the contract that breaks `references.ts`
  typing. Regenerate from a clean build and commit what the generator writes; when a hunk looks
  unrelated to your change, stop and report it.
- `apps/web` reads `packages/*/dist`. After the client changes, run
  `pnpm --filter @nix/api-client build` before trusting a web type error.
- Stories and tests that build a response by hand go stale when a field becomes required. Grep the
  type name across `apps/web` and `packages/*/src/tests`.
