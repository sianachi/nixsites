using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;

namespace Nix.Persistence.Migrations.Generated;

/// <summary>
/// Pets no longer connect to outside services over MCP: deletes every saved remote MCP connection
/// (provider <c>mcp</c>) together with its stored credential. Browser site sessions are kept.
/// </summary>
/// <remarks>
/// Hand-written; data only, so the model snapshot does not change. Runs as the migrator, which holds
/// <c>BYPASSRLS</c>. Down restores nothing: the deleted rows held credentials Core can no longer use.
/// </remarks>
[DbContext(typeof(NixDbContext))]
[Migration("20261216100000_RemoveRemoteMcpConnections")]
public sealed class RemoveRemoteMcpConnections : Migration
{
    /// <inheritdoc />
    protected override void Up(MigrationBuilder migrationBuilder)
    {
        ArgumentNullException.ThrowIfNull(migrationBuilder);
        migrationBuilder.Sql("DELETE FROM pet_connector_grant WHERE provider = 'mcp';");
    }

    /// <inheritdoc />
    protected override void Down(MigrationBuilder migrationBuilder)
    {
        ArgumentNullException.ThrowIfNull(migrationBuilder);
    }
}
