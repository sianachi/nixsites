using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;

namespace Nix.Persistence.Migrations.Generated;

/// <summary>Lets a person hide a notification until a chosen time, then see it again unread.</summary>
[DbContext(typeof(NixDbContext))]
[Migration("20261130120000_SnoozeNotifications")]
public sealed class SnoozeNotifications : Migration
{
    /// <inheritdoc />
    protected override void Up(MigrationBuilder migrationBuilder) =>
        migrationBuilder.Sql("ALTER TABLE notification ADD COLUMN snoozed_until timestamptz;");

    /// <inheritdoc />
    // Dropping the column makes every snoozed notification reappear at once.
    protected override void Down(MigrationBuilder migrationBuilder) =>
        migrationBuilder.Sql("ALTER TABLE notification DROP COLUMN snoozed_until;");
}
