using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;

namespace Nix.Persistence.Migrations.Generated;

/// <summary>Adds secret-URL calendar feeds, a capability-only table outside the EF model.</summary>
[DbContext(typeof(NixDbContext))]
[Migration("20261130100000_CalendarFeeds")]
public sealed class CalendarFeeds : Migration
{
    /// <inheritdoc />
    protected override void Up(MigrationBuilder migrationBuilder) =>
        CalendarFeedSecuritySql.Apply(sql => migrationBuilder.Sql(sql));

    /// <inheritdoc />
    protected override void Down(MigrationBuilder migrationBuilder) =>
        CalendarFeedSecuritySql.Revert(sql => migrationBuilder.Sql(sql));
}
