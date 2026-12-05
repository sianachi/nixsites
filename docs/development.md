# Development commands

Start the whole local stack with `pnpm dev` (see the [README](../README.md#run-it-locally)). To run
the steps yourself: `scripts/dev-stack-up.sh` starts the infrastructure, applies migrations
(`scripts/dev-migrate.sh`) and seeds the development data; then `scripts/dev-api.sh` (Core),
`scripts/dev-node.sh` (the Node host) and `pnpm --filter @nix/web dev`.

Run frontend commands from the repository root; run backend commands from
the repository root too, since `Nix.slnx` lives there.

**Frontend**

```
pnpm lint          # ESLint + Prettier check
pnpm typecheck
pnpm test
pnpm build
```

Apps read workspace packages (`@nix/markdown`, `@nix/api-client`, ...) from their built
`dist`. After changing anything in `packages/`, run `pnpm run bootstrap` (or
`pnpm --filter "./packages/**" build`). A stale `dist` shows up as type errors or failing
tests in `apps/` that do not touch your change.

One package: `pnpm --filter @nix/web test` (also `@nix/ui`, `@nix/api-client`,
`@nix/design-tokens`, `@nix/editor-schema`, `@nix/collab`).

One file: `pnpm --filter @nix/web exec vitest run src/path/foo.test.ts`
(add `-t "behavior sentence"` to narrow further).

Dev server: `pnpm --filter @nix/web dev` (5173; proxies the API on 5014 and
collaboration on 8100).

Signing in locally: the dev stack runs Core in local sign-in mode, with no identity provider.
`scripts/dev-stack-up.sh` seeds the administrator `dev@nix.localhost` with the development-only
password `nix-dev-password` (the same password for the other seeded people). Mint a service
token for scripts with
`NIX_MIGRATOR_CONNECTION_STRING=... dotnet run --project backend/src/Nix.Migrator -- account service-token --name dev --scopes read,write --tenant a0000000-0000-4000-8000-000000000001`.

Storybook: `pnpm --filter @nix/ui storybook` (6006);
`pnpm --filter @nix/ui test-storybook` runs the axe pass.

**Backend**

```
dotnet format Nix.slnx --verify-no-changes
dotnet build Nix.slnx --configuration Release
dotnet test --project backend/tests/Nix.Tests/Nix.Tests.csproj              # unit, no Docker
dotnet test --project backend/tests/Nix.Integration.Tests/Nix.Integration.Tests.csproj  # needs Docker
```

For an API contract change, regenerate OpenAPI explicitly, then regenerate the
typed client and the public API reference:

```
dotnet build backend/src/Nix.Api/Nix.Api.csproj -p:NixGenerateOpenApiContract=true
pnpm --filter @nix/api-client generate
node scripts/generate-api-docs.mjs
```

Migrations on the dev database: `scripts/dev-migrate.sh`, or `dotnet run --project
backend/src/Nix.Migrator` with `NIX_MIGRATOR_CONNECTION_STRING` set.

**Node host** (collaboration, pet companion, sites worker): `scripts/dev-node.sh`; tests with
`pnpm --filter @nix/node-host test`.

**Validation selection**

Run `./scripts/changed-path-checks.sh --working-tree` first, or pass explicit changed paths.
Follow its selected checks and [the validation guide](agent-guides/workflow-and-validation.md).
Frontend guards include raw design values, layering, text primitives and spacing roles; each
fixture self-test runs before its guard. Broad root commands above are useful for cross-cutting work.
Query or stress a live Nix instance through `nixctl` or its MCP server.

