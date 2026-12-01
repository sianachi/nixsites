using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;

namespace Nix.Persistence.Migrations.Generated;

/// <summary>
/// The workspace switch for pets reading the web in chats and threads: <c>off</c> (default),
/// <c>ask</c> or <c>on</c>. Only an owner in a signed-in session changes it.
/// </summary>
/// <remarks>Hand-written; read and written with raw SQL, so the model snapshot does not change.</remarks>
[DbContext(typeof(NixDbContext))]
[Migration("20261201100000_PetWebAccess")]
public sealed class PetWebAccess : Migration
{
    /// <inheritdoc />
    protected override void Up(MigrationBuilder migrationBuilder)
    {
        ArgumentNullException.ThrowIfNull(migrationBuilder);
        migrationBuilder.Sql("""
            ALTER TABLE workspace
                ADD COLUMN pets_read_web text NOT NULL DEFAULT 'off'
                    CONSTRAINT workspace_pets_read_web_valid CHECK (pets_read_web IN ('off', 'ask', 'on'));
            """);
    }

    /// <inheritdoc />
    protected override void Down(MigrationBuilder migrationBuilder)
    {
        ArgumentNullException.ThrowIfNull(migrationBuilder);
        migrationBuilder.Sql("ALTER TABLE workspace DROP COLUMN pets_read_web;");
    }
}
