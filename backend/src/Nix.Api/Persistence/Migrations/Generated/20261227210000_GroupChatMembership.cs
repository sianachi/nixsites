using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;

namespace Nix.Persistence.Migrations.Generated;

[DbContext(typeof(NixDbContext))]
[Migration("20261227210000_GroupChatMembership")]
public sealed class GroupChatMembership : Migration
{
    protected override void Up(MigrationBuilder migrationBuilder)
    {
        ArgumentNullException.ThrowIfNull(migrationBuilder);
        GroupChatMembershipSql.Apply(sql => migrationBuilder.Sql(sql));
    }

    protected override void Down(MigrationBuilder migrationBuilder)
    {
        ArgumentNullException.ThrowIfNull(migrationBuilder);
        GroupChatMembershipSql.Revert(sql => migrationBuilder.Sql(sql));
    }
}
