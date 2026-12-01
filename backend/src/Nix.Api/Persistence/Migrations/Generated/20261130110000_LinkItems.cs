using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;

namespace Nix.Persistence.Migrations.Generated;

/// <summary>Adds the link item's target table, a tenant-isolated table outside the EF model.</summary>
[DbContext(typeof(NixDbContext))]
[Migration("20261130110000_LinkItems")]
public sealed class LinkItems : Migration
{
    /// <inheritdoc />
    protected override void Up(MigrationBuilder migrationBuilder) =>
        ItemLinkSecuritySql.Apply(sql => migrationBuilder.Sql(sql));

    /// <inheritdoc />
    protected override void Down(MigrationBuilder migrationBuilder) =>
        ItemLinkSecuritySql.Revert(sql => migrationBuilder.Sql(sql));
}
