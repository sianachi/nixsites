using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;

namespace Nix.Persistence.Migrations.Generated;

[DbContext(typeof(NixDbContext))]
[Migration("20261227193000_PrivateGroupChats")]
public sealed class PrivateGroupChats : Migration
{
    protected override void Up(MigrationBuilder migrationBuilder)
    {
        ArgumentNullException.ThrowIfNull(migrationBuilder);
        PrivateGroupChatSecuritySql.Apply(sql => migrationBuilder.Sql(sql));
    }

    protected override void Down(MigrationBuilder migrationBuilder)
    {
        ArgumentNullException.ThrowIfNull(migrationBuilder);
        PrivateGroupChatSecuritySql.Revert(sql => migrationBuilder.Sql(sql));
    }
}
