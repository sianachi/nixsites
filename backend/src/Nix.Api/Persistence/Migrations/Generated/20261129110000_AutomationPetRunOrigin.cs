using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;

namespace Nix.Persistence.Migrations.Generated;

/// <summary>
/// A rule's actions after <c>start_pet_run</c> run when that pet run finishes, and are recorded as runs with
/// their own origin, <c>pet_run</c>. Widens the run table's origin check; nothing else changes.
/// </summary>
/// <remarks>Hand-written; the model snapshot carries the same check text.</remarks>
[DbContext(typeof(NixDbContext))]
[Migration("20261129110000_AutomationPetRunOrigin")]
public sealed class AutomationPetRunOrigin : Migration
{
    /// <inheritdoc />
    protected override void Up(MigrationBuilder migrationBuilder)
    {
        ArgumentNullException.ThrowIfNull(migrationBuilder);
        migrationBuilder.Sql(Check("'schedule', 'date', 'property', 'manual', 'pet_run'"));
    }

    /// <inheritdoc />
    protected override void Down(MigrationBuilder migrationBuilder)
    {
        ArgumentNullException.ThrowIfNull(migrationBuilder);
        migrationBuilder.Sql("DELETE FROM automation_run WHERE origin = 'pet_run';");
        migrationBuilder.Sql(Check("'schedule', 'date', 'property', 'manual'"));
    }

    private static string Check(string origins) => $"""
        ALTER TABLE automation_run
            DROP CONSTRAINT automation_run_bounded,
            ADD CONSTRAINT automation_run_bounded CHECK (
                origin IN ({origins})
                AND status IN ('succeeded', 'noop', 'skipped', 'failed', 'throttled', 'suppressed')
                AND depth >= 0 AND char_length(trigger_key) <= 200
                AND (detail IS NULL OR octet_length(detail::text) <= 2048));
        """;
}
