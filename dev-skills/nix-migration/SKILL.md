---
name: nix-migration
description: Rules and proof for a Nix database change. Use when writing or reviewing a migration, a new table, column or index, a grant, a policy, a database function or trigger, or SQL that a service other than Core runs.
---

# Write a Nix migration

Two facts shape every migration here:

- **Grants fail open.** The seed gives `nix_app` full read and write on every table the migrator
  creates. A new table is wide open to Core until the migration narrows it.
- **The dev database has drifted.** Hand-made grants and old function bodies live there. A
  migration is proven only on a **scratch** database built from migrations.

## Roles

| Role | Used by | Gets on a new table |
| --- | --- | --- |
| `nix_migrator` | migrations; owns the schema, bypasses RLS | everything |
| `nix_app` | Core at runtime; never bypasses RLS | full read and write by default |
| `nix_collab` | the collab service | nothing until granted |
| `nix_backup` | backup recording; cannot log in | nothing; it only executes one function |

## Shape

- A hand-written class in `Persistence/Migrations/Generated/` named `<timestamp>_<Name>.cs` with
  raw SQL in `Up` and `Down`. Larger security SQL goes in a `<Feature>SecuritySql` class one
  folder up, which `Up` and `Down` call. Leave `NixDbContextModelSnapshot.cs` alone
  unless the EF model itself changed. Keep no designer file: after `dotnet ef migrations add`, move its
  `[DbContext]` and `[Migration]` attributes onto the class and delete it. Copy the nearest recent migration of the
  same kind.
- **Additive.** A release never drops or rewrites a column in the version that stops reading it,
  so the previous commit keeps running on the new schema. A destructive change ships one version
  after the code that stopped reading. Its changelog entry starts `**Breaking:**` when an upgrade
  needs a step or a rollback would lose data, and says the step to take.
- `Down` is best-effort recovery: it puts back the old constraint and object names, and says in a
  comment what it cannot put back (rows a narrower constraint forces it to delete).

## Rules for the SQL

Every new table:

- is **registered** in `backend/src/Nix.Api/Persistence/NixTables.cs`: a name constant, a place
  in `TenantScoped` or `CapabilityOnly`, and its row in `ExpectedApplicationPrivileges`;
- has `ENABLE` and `FORCE ROW LEVEL SECURITY`;
- starts its grants with `REVOKE ALL ON <table> FROM PUBLIC, nix_app`, then grants `nix_app`
  exactly the verbs in its `ExpectedApplicationPrivileges` row;
- is one of two kinds:
  - **tenant-scoped:** carries `tenant_id`, with a policy (`USING` and `WITH CHECK`) on
    `current_setting('nix.tenant_id', true)`; a personal row adds the `nix.principal_id` bound;
  - **capability-only:** no policy and no runtime grant, reached only through `SECURITY DEFINER`
    functions (secrets, pairing codes, feed tokens).

A table or column the collab service reads or writes needs an explicit grant to `nix_collab`;
grep the name across `apps/collab`. Core's passing tests prove nothing about collab's access.

Every function: `REVOKE ALL ON FUNCTION ... FROM PUBLIC`, then `GRANT EXECUTE` to the one role
that calls it.

Every `SECURITY DEFINER` function also:

- has `SET search_path = pg_catalog, public, pg_temp` (the temporary schema last);
- treats its arguments as hostile, since it bypasses RLS: it takes the tenant and principal from
  `current_setting`, or checks the ids it is handed against them, and when it does neither a
  comment says which caller is trusted and why.

A check constraint that widens an enum-like column drops and re-adds it under the same name.

## Proof

1. `scripts/dev-db-drift.sh` builds a scratch database from this checkout's migrations and diffs
   it against dev. Your objects appear as intended; report any other line as drift.
2. Integration tests against real Postgres (they build their own database from migrations):
   `M0SchemaIsolationTests`, `DatabaseRoleTests`, `RlsIsolationTests`, `MigrationRunnerTests`.
3. A migration that moves or deletes existing rows gets its own `<Name>MigrationTests`: walk
   `Down` to the previous migration, seed old-shape rows, run `Up`, assert on the result. Model:
   `RemoveNamedConnectorsMigrationTests`.
   `SecuritySql` text can be unit-tested without a database, as `TemplateMigrationSecurityTests` does.
4. When collab touches the table, run the collab integration suite against the scratch database.

Run a class with `dotnet test --project backend/tests/Nix.Integration.Tests/Nix.Integration.Tests.csproj
--filter-class "*<Class>"`. On this runner `dotnet test <csproj>` without `--project` fails.

## Done when

- The drift diff holds only your intended objects.
- The four guard classes and your own migration test pass.
- The changelog entry names any upgrade step.
- The hand-off note names the migration, so the deploy takes a backup first, and asks for a test
  on a copy of a production backup when an existing table changed.
- A security review and a data review are requested: `scripts/changed-path-checks.sh` requires
  both for a migration.
