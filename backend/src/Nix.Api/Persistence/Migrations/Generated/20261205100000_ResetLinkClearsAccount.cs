using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;

namespace Nix.Persistence.Migrations.Generated;

/// <summary>
/// Adds <c>nix_local_apply_reset</c>: a redeemed reset link removes the person's other passkeys, security
/// keys, authenticator app, access tokens and sessions in one transaction.
/// </summary>
/// <remarks>Hand-written; a function only, so the model snapshot does not change.</remarks>
[DbContext(typeof(NixDbContext))]
[Migration("20261205100000_ResetLinkClearsAccount")]
public sealed class ResetLinkClearsAccount : Migration
{
    /// <inheritdoc />
    protected override void Up(MigrationBuilder migrationBuilder)
    {
        ArgumentNullException.ThrowIfNull(migrationBuilder);
        LocalResetSecuritySql.Apply(sql => migrationBuilder.Sql(sql));
    }

    /// <inheritdoc />
    protected override void Down(MigrationBuilder migrationBuilder)
    {
        ArgumentNullException.ThrowIfNull(migrationBuilder);
        LocalResetSecuritySql.Revert(sql => migrationBuilder.Sql(sql));
    }
}
