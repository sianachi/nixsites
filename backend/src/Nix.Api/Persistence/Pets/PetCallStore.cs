using Microsoft.EntityFrameworkCore;
using Nix.Abstractions;

namespace Nix.Persistence.Pets;

internal sealed record CallReservation(Guid Id, Guid WorkspaceId, Guid PetId, Guid ConsumerId, bool Shared,
    string CredentialRevision, DateTimeOffset CreatedAt, DateTimeOffset ExpiresAt, DateTimeOffset LeaseUntil, string State, int Seconds, decimal BudgetUsd);

/// <summary>Owner-only call reservations, leases and saved history under the tenant transaction.</summary>
[System.Diagnostics.CodeAnalysis.SuppressMessage("Performance", "CA1812", Justification = "Created by dependency injection.")]
internal sealed class PetCallStore(NixDbContext db, INixSessionContextAccessor session)
{
    private NixSessionContext Owner => session.Current ?? throw new InvalidOperationException("A call requires a session.");

    private const string Projection = """
        SELECT id AS "Id", workspace_id AS "WorkspaceId", pet_id AS "PetId", consumer_id AS "ConsumerId",
               shared AS "Shared", credential_revision AS "CredentialRevision", created_at AS "CreatedAt",
               expires_at AS "ExpiresAt", lease_until AS "LeaseUntil", state AS "State",
               seconds AS "Seconds", budget_usd AS "BudgetUsd"
          FROM pet_call WHERE tenant_id = {0} AND principal_id = {1}
        """;

    internal async Task<CallReservation?> FindAsync(Guid id, CancellationToken token, bool lockRow = false) =>
        (await db.Database.SqlQueryRaw<CallReservation>(
            lockRow ? Projection + " AND id = {2} FOR UPDATE" : Projection + " AND id = {2}",
            Owner.TenantId.Value, Owner.PrincipalId.Value, id).ToListAsync(token).ConfigureAwait(false)).SingleOrDefault();

    internal async Task<CallReservation?> FindByRequestAsync(Guid id, CancellationToken token) =>
        await db.Database.SqlQueryRaw<CallReservation>(Projection + " AND request_id = {2}",
            Owner.TenantId.Value, Owner.PrincipalId.Value, id).SingleOrDefaultAsync(token).ConfigureAwait(false);

    internal async Task<CallReservation?> FindStaleAsync(DateTimeOffset now, CancellationToken token) =>
        (await db.Database.SqlQueryRaw<CallReservation>(Projection + """
             AND state IN ('connecting', 'active') AND (lease_until <= {2} OR expires_at <= {2})
             ORDER BY created_at DESC LIMIT 1
            """, Owner.TenantId.Value, Owner.PrincipalId.Value, now)
            .ToListAsync(token).ConfigureAwait(false)).SingleOrDefault();

    internal async Task LockReservationAsync(bool shared, CancellationToken token)
    {
        // Distinct lock namespaces and a consistent order across simultaneous reservations.
        if (shared)
        {
            await db.Database.ExecuteSqlRawAsync("SELECT pg_advisory_xact_lock(194625831, 1)", token).ConfigureAwait(false);
        }
        await db.Database.ExecuteSqlInterpolatedAsync($"""
            SELECT pg_advisory_xact_lock(194625832, hashtext({Owner.PrincipalId.Value.ToString()}))
            """, token).ConfigureAwait(false);
    }

    internal async Task<int> SharedAllowanceAsync(int personal, int instance, CancellationToken token)
    {
        var total = await db.Database.SqlQueryRaw<long>("SELECT nix_shared_call_seconds() AS \"Value\"")
            .SingleAsync(token).ConfigureAwait(false);
        var used = await db.Database.SqlQuery<long>($"""
            SELECT COALESCE(sum(seconds), 0)::bigint AS "Value" FROM pet_call
             WHERE tenant_id = {Owner.TenantId.Value} AND principal_id = {Owner.PrincipalId.Value}
               AND shared AND created_at >= date_trunc('month', now(), 'UTC')
               AND (state <> 'reserved' OR expires_at > now())
            """).SingleAsync(token).ConfigureAwait(false);
        return (int)Math.Max(int.MinValue, Math.Min(instance - total, personal - used));
    }

    internal async Task<decimal> PersonalHoldAsync(DateTimeOffset from, DateTimeOffset to, CancellationToken token) =>
        await db.Database.SqlQuery<decimal>($"""
            SELECT COALESCE(sum(budget_usd), 0)::numeric AS "Value" FROM pet_call
             WHERE tenant_id = {Owner.TenantId.Value} AND principal_id = {Owner.PrincipalId.Value}
               AND NOT shared AND created_at >= {from} AND created_at < {to}
               AND (state IN ('connecting', 'active', 'unconfirmed') OR state = 'reserved' AND expires_at > now())
            """).SingleAsync(token).ConfigureAwait(false);

    internal async Task<bool> ReserveAsync(CallReservation call, Guid requestId, CancellationToken token) =>
        await db.Database.ExecuteSqlInterpolatedAsync($"""
            INSERT INTO pet_call (id, tenant_id, principal_id, workspace_id, pet_id, consumer_id, request_id, shared,
                credential_revision, created_at, expires_at, lease_until, state, seconds, budget_usd)
            SELECT {call.Id}, {Owner.TenantId.Value}, {Owner.PrincipalId.Value}, {call.WorkspaceId}, {call.PetId},
                   {call.ConsumerId}, {requestId}, {call.Shared}, {call.CredentialRevision}, {call.CreatedAt},
                   {call.ExpiresAt}, {call.LeaseUntil}, 'reserved', {call.Seconds}, {call.BudgetUsd}
             WHERE NOT EXISTS (SELECT 1 FROM pet_call WHERE tenant_id = {Owner.TenantId.Value}
                AND principal_id = {Owner.PrincipalId.Value}
                AND (state IN ('connecting', 'active') OR state <> 'closed' AND lease_until > now()))
            ON CONFLICT DO NOTHING
            """, token).ConfigureAwait(false) == 1;

    internal async Task<bool> TransitionAsync(CallReservation call, string state, DateTimeOffset expiry, DateTimeOffset lease, int seconds, CancellationToken token) =>
        await db.Database.ExecuteSqlInterpolatedAsync($"""
            UPDATE pet_call SET state = {state}, expires_at = {expiry}, lease_until = {lease}, seconds = {seconds}
             WHERE id = {call.Id} AND tenant_id = {Owner.TenantId.Value} AND principal_id = {Owner.PrincipalId.Value}
               AND state = {call.State}
               AND ({state} <> 'connecting' OR expires_at > now())
               AND ({state} <> 'active' OR lease_until > now())
            """, token).ConfigureAwait(false) == 1;

    // A delayed or retried save must never resurrect a transcript after the owner discarded it.
    internal async Task<bool> SaveAsync(Guid id, string kind, string content, CancellationToken token) =>
        await db.Database.ExecuteSqlInterpolatedAsync($"""
            UPDATE pet_call SET history_kind = {kind}, history = {content}
             WHERE id = {id} AND tenant_id = {Owner.TenantId.Value} AND principal_id = {Owner.PrincipalId.Value}
               AND NOT history_forgotten AND state IN ('closed', 'unconfirmed')
            """, token).ConfigureAwait(false) == 1;

    internal async Task ForgetAsync(Guid id, CancellationToken token) =>
        _ = await db.Database.ExecuteSqlInterpolatedAsync($"""
            UPDATE pet_call SET history_kind = NULL, history = NULL, history_forgotten = true
             WHERE id = {id} AND tenant_id = {Owner.TenantId.Value} AND principal_id = {Owner.PrincipalId.Value}
            """, token).ConfigureAwait(false);

    internal async Task<string?> ReadAsync(Guid id, CancellationToken token) =>
        await db.Database.SqlQuery<string?>($"""
            SELECT history AS "Value" FROM pet_call
             WHERE id = {id} AND tenant_id = {Owner.TenantId.Value} AND principal_id = {Owner.PrincipalId.Value}
            """).SingleOrDefaultAsync(token).ConfigureAwait(false);

    internal async Task<List<SavedCall>> HistoryAsync(Guid workspaceId, Guid petId, CancellationToken token) =>
        await db.Database.SqlQuery<SavedCall>($"""
            SELECT id AS "Id", created_at AS "CreatedAt", history_kind AS "Kind"
              FROM pet_call WHERE tenant_id = {Owner.TenantId.Value} AND principal_id = {Owner.PrincipalId.Value}
               AND workspace_id = {workspaceId} AND pet_id = {petId} AND history IS NOT NULL
             ORDER BY created_at DESC LIMIT 50
            """).ToListAsync(token).ConfigureAwait(false);
}

/// <summary>Metadata for a retained private summary or transcript.</summary>
public sealed record SavedCall(Guid Id, DateTimeOffset CreatedAt, string Kind);
