using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;

namespace Nix.Persistence.Migrations.Generated;

/// <summary>Lets a document import name the formats added to the importer: HTML, RTF, ODT, EPUB, CSV, TSV, JSON, notebooks and OPML.</summary>
/// <remarks>Hand-written; the format check was created by raw SQL and is not in the model, so the snapshot does not change.</remarks>
[DbContext(typeof(NixDbContext))]
[Migration("20261201110000_ImportMoreFormats")]
public sealed class ImportMoreFormats : Migration
{
    /// <inheritdoc />
    protected override void Up(MigrationBuilder migrationBuilder)
    {
        ArgumentNullException.ThrowIfNull(migrationBuilder);
        migrationBuilder.Sql("""
            ALTER TABLE document_import DROP CONSTRAINT "CK_document_import_format";
            ALTER TABLE document_import ADD CONSTRAINT "CK_document_import_format"
                CHECK (format IN ('nix', 'markdown', 'txt', 'docx', 'pdf', 'html', 'rtf', 'odt', 'epub', 'csv', 'tsv', 'json', 'ipynb', 'opml'));
            """);
    }

    /// <inheritdoc />
    protected override void Down(MigrationBuilder migrationBuilder)
    {
        ArgumentNullException.ThrowIfNull(migrationBuilder);
        migrationBuilder.Sql("""
            DELETE FROM document_import WHERE format NOT IN ('nix', 'markdown', 'txt', 'docx', 'pdf');
            ALTER TABLE document_import DROP CONSTRAINT "CK_document_import_format";
            ALTER TABLE document_import ADD CONSTRAINT "CK_document_import_format"
                CHECK (format IN ('nix', 'markdown', 'txt', 'docx', 'pdf'));
            """);
    }
}
