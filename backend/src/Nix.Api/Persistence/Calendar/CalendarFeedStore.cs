using System.Security.Cryptography;
using System.Text;
using Microsoft.AspNetCore.WebUtilities;
using Microsoft.EntityFrameworkCore;
using Nix.Abstractions;
using Nix.Domain.Identity;
using Nix.Domain.Tenancy;
using Nix.Persistence.Sql;
using Npgsql;

namespace Nix.Persistence.Calendar;

/// <summary>
/// [SEC] Secret-URL calendar feeds. The secret is random and stored only as a SHA-256 hash, in a table
/// that is reachable through exact functions. Resolving a secret establishes the creator's own session
/// (tenant and principal) for the rest of the request, so the calendar read that follows runs as that
/// person under row-level security, exactly as their own request would.
/// </summary>
#pragma warning disable CA1812 // Constructed by ASP.NET Core dependency injection.
internal sealed class CalendarFeedStore(
    NpgsqlDataSource dataSource,
    NixDbContext database,
    ScopedNixSessionContextAccessor session)
{
    private readonly PooledSql _db = new(dataSource);

    /// <summary>Whether a string has the shape of a secret this store mints; anything else cannot be a live feed.</summary>
    internal static bool LooksLikeSecret(string? value) =>
        value is { Length: 43 } && value.All(static c => char.IsAsciiLetterOrDigit(c) || c is '-' or '_');

    /// <summary>Mints a secret and makes it the person's only live feed for the workspace.</summary>
    internal async ValueTask<string?> CreateAsync(TenantId tenant, PrincipalId principal, WorkspaceId workspace, CancellationToken cancellationToken)
    {
        var secret = WebEncoders.Base64UrlEncode(RandomNumberGenerator.GetBytes(32));
        var created = await _db.ScalarAsync<bool>(
            "SELECT nix_create_calendar_feed(@hash, @tenant, @principal, @workspace)",
            cancellationToken,
            NixParameter.Text("hash", Hash(secret)),
            NixParameter.Uuid("tenant", tenant.Value),
            NixParameter.Uuid("principal", principal.Value),
            NixParameter.Uuid("workspace", workspace.Value)).ConfigureAwait(false);
        return created is true ? secret : null;
    }

    /// <summary>When the person's live feed for the workspace was made, or null when they have none.</summary>
    internal async ValueTask<DateTimeOffset?> CreatedAtAsync(TenantId tenant, PrincipalId principal, WorkspaceId workspace, CancellationToken cancellationToken) =>
        await _db.ScalarAsync<DateTimeOffset>(
            "SELECT nix_calendar_feed_created_at(@tenant, @principal, @workspace)",
            cancellationToken,
            NixParameter.Uuid("tenant", tenant.Value),
            NixParameter.Uuid("principal", principal.Value),
            NixParameter.Uuid("workspace", workspace.Value)).ConfigureAwait(false);

    /// <summary>Revokes the person's live feed; false when there was none.</summary>
    internal async ValueTask<bool> RevokeAsync(TenantId tenant, PrincipalId principal, WorkspaceId workspace, CancellationToken cancellationToken) =>
        await _db.ScalarAsync<bool>(
            "SELECT nix_revoke_calendar_feed(@tenant, @principal, @workspace)",
            cancellationToken,
            NixParameter.Uuid("tenant", tenant.Value),
            NixParameter.Uuid("principal", principal.Value),
            NixParameter.Uuid("workspace", workspace.Value)).ConfigureAwait(false) is true;

    /// <summary>
    /// Resolves a live secret to its workspace and binds this request to its creator, or returns null for
    /// an unknown or revoked secret, a person who is no longer active, or a workspace that is not active.
    /// </summary>
    internal async ValueTask<WorkspaceId?> ResolveAsync(string? secret, CancellationToken cancellationToken)
    {
        if (!LooksLikeSecret(secret))
        {
            return null;
        }

        var found = (await _db.RowsAsync(
            "SELECT tenant_id, principal_id, workspace_id FROM nix_resolve_calendar_feed(@hash)",
            static reader => (Tenant: TenantId.From(reader.GetGuid(0)), Principal: PrincipalId.From(reader.GetGuid(1)), Workspace: WorkspaceId.From(reader.GetGuid(2))),
            cancellationToken,
            NixParameter.Text("hash", Hash(secret!))).ConfigureAwait(false)).FirstOrDefault();
        if (found == default)
        {
            return null;
        }

        session.Set(NixSessionContext.ForTenant(found.Tenant, found.Principal));
        await database.Database.BeginTransactionAsync(cancellationToken).ConfigureAwait(false);
        if (!await database.Principals.AnyAsync(
                principal => principal.Id == found.Principal && principal.Status == PrincipalStatus.Active,
                cancellationToken).ConfigureAwait(false))
        {
            // A person who is gone does not get a dormant URL that revives with them.
            await RevokeAsync(found.Tenant, found.Principal, found.Workspace, cancellationToken).ConfigureAwait(false);
            return null;
        }

        return await database.Workspaces.AnyAsync(
            workspace => workspace.Id == found.Workspace && workspace.LifecycleState == WorkspaceLifecycleState.Active,
            cancellationToken).ConfigureAwait(false) ? found.Workspace : null;
    }

    private static string Hash(string secret) => Convert.ToHexStringLower(SHA256.HashData(Encoding.ASCII.GetBytes(secret)));
}
#pragma warning restore CA1812
