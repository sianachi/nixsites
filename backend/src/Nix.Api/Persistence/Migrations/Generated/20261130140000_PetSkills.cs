using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;

namespace Nix.Persistence.Migrations.Generated;

/// <summary>Adds the pet skill library and the per-item enabled skills, tenant-isolated tables outside the EF model.</summary>
[DbContext(typeof(NixDbContext))]
[Migration("20261130140000_PetSkills")]
public sealed class PetSkills : Migration
{
    /// <inheritdoc />
    protected override void Up(MigrationBuilder migrationBuilder) =>
        PetSkillSecuritySql.Apply(sql => migrationBuilder.Sql(sql));

    /// <inheritdoc />
    protected override void Down(MigrationBuilder migrationBuilder) =>
        PetSkillSecuritySql.Revert(sql => migrationBuilder.Sql(sql));
}
