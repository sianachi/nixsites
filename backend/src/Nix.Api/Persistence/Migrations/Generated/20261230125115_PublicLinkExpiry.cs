using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;

namespace Nix.Persistence.Migrations.Generated;

/// <summary>Optional read deadline for an anonymous note or file link.</summary>
[DbContext(typeof(NixDbContext))]
[Migration("20261230125115_PublicLinkExpiry")]
public sealed class PublicLinkExpiry : Migration
{
    /// <inheritdoc />
    protected override void Up(MigrationBuilder migrationBuilder)
    {
        ArgumentNullException.ThrowIfNull(migrationBuilder);
        migrationBuilder.Sql("ALTER TABLE public_link ADD COLUMN expires_at timestamptz");
    }

    /// <inheritdoc />
    protected override void Down(MigrationBuilder migrationBuilder)
    {
        ArgumentNullException.ThrowIfNull(migrationBuilder);
        // An older reader cannot enforce a deadline. Revoke timed links before discarding it.
        migrationBuilder.Sql("""
            UPDATE public_link SET revoked_at = now() WHERE expires_at IS NOT NULL AND revoked_at IS NULL;
            ALTER TABLE public_link DROP COLUMN expires_at;
            """);
    }
}
