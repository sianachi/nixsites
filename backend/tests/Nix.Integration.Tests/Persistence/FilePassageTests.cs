using System.IO.Compression;
using System.Text;
using Nix.Abstractions;
using Nix.Abstractions.Files;
using Nix.Domain.Items;
using Nix.Domain.Primitives;
using Nix.Features.Files;
using Nix.Features.Search;
using Nix.Integration.Tests.Harness;
using Nix.Messaging;
using Nix.Persistence.Embeddings;
using Npgsql;

namespace Nix.Integration.Tests.Persistence;

/// <summary>
/// Uploaded text, Markdown, PDF and DOCX files are indexed into the passage search, and a locked,
/// trashed or revoked file's passages are never returned.
/// </summary>
[Collection(PostgresCollectionDefinition.Name)]
public sealed class FilePassageTests : IAsyncLifetime
{
    private static readonly Guid Member = new("f11e0000-1111-4111-8111-000000000001");
    private static readonly Guid TextFile = new("f11e0000-1111-4111-8111-000000000010");
    private static readonly Guid PdfFile = new("f11e0000-1111-4111-8111-000000000011");
    private static readonly Guid DocxFile = new("f11e0000-1111-4111-8111-000000000012");
    private static readonly Guid LockedFile = new("f11e0000-1111-4111-8111-000000000013");
    private static readonly Guid TrashedFile = new("f11e0000-1111-4111-8111-000000000014");
    private static readonly Guid ScanFile = new("f11e0000-1111-4111-8111-000000000015");
    private static readonly Guid RevokedFile = new("f11e0000-1111-4111-8111-000000000016");

    private readonly NixPostgresFixture _fixture;
    private readonly Dictionary<string, byte[]> _objects = [];
    private NpgsqlDataSource _dataSource = null!;

    public FilePassageTests(NixPostgresFixture fixture) => _fixture = fixture;

    private static CancellationToken Cancellation => TestContext.Current.CancellationToken;

    public async ValueTask InitializeAsync()
    {
        await _fixture.ResetAsync();
        await M0SchemaSeed.SeedBothTenantsAsync(_fixture);
        _dataSource = NpgsqlDataSource.Create(_fixture.ApplicationConnectionString);

        _objects["text"] = Encoding.UTF8.GetBytes("# Lease\n\nThe tenant owes a quarterly gardening stipend.\n");
        _objects["pdf"] = Pdf("The warranty covers the compressor for seven winters.");
        _objects["docx"] = Docx("Procurement", "Vendors must disclose subcontractors before signing.");
        _objects["locked"] = Encoding.UTF8.GetBytes("The vault combination is hidden here.");
        _objects["trashed"] = Encoding.UTF8.GetBytes("The vault combination was in the trash.");
        _objects["scan"] = Pdf(string.Empty);
        _objects["revoked"] = Encoding.UTF8.GetBytes("The vault combination was revoked.");
        await SeedAsync();
    }

    public async ValueTask DisposeAsync() => await _dataSource.DisposeAsync();

    [Fact]
    public async Task Text_pdf_and_docx_files_are_found_by_their_text_with_the_files_item_id_and_title()
    {
        await IndexAsync();

        Assert.Equal(TextFile, (await FindAsync("gardening stipend")).Single().ItemId.Value);
        Assert.Equal(PdfFile, (await FindAsync("warranty compressor")).Single().ItemId.Value);
        var docx = Assert.Single(await FindAsync("subcontractors"));
        Assert.Equal(DocxFile, docx.ItemId.Value);
        Assert.Equal("Procurement", docx.Heading);
        Assert.Equal("procurement.docx", docx.Title);
        Assert.Equal("Lease", Assert.Single(await FindAsync("gardening")).Heading);
    }

    [Fact]
    public async Task A_scan_yields_no_passages_and_is_not_retried()
    {
        await IndexAsync();

        Assert.Equal(0, await IndexAsync());
    }

    [Fact]
    public async Task A_locked_trashed_or_revoked_file_is_never_returned()
    {
        await IndexAsync();
        var before = (await FindAsync("vault combination")).Select(passage => passage.ItemId.Value).ToArray();
        Assert.Empty(before);

        // The same words in an ordinary file are found, so the three above are hidden by their state, not by the words.
        await ExecuteAsync($"UPDATE item SET lifecycle_state = 'active' WHERE id = {RawSql.Literal(TrashedFile)};");
        await IndexAsync();
        Assert.Equal(TrashedFile, Assert.Single(await FindAsync("vault combination")).ItemId.Value);
    }

    [Fact]
    public async Task A_new_version_is_reindexed_and_a_file_with_every_version_revoked_loses_its_passages()
    {
        await IndexAsync();
        _objects["text-v2"] = Encoding.UTF8.GetBytes("The tenant now owes a monthly lantern fee.");
        await ExecuteAsync($"""
            INSERT INTO file_version (file_version_id, tenant_id, workspace_id, item_id, version, object_key, file_name, media_type, byte_length, sha256, previewable, created_by, created_at)
            VALUES ('f11e0000-1111-4111-8111-0000000000a1', {Tenant}, {Workspace}, {RawSql.Literal(TextFile)}, 2, 'text-v2', 'lease.md', 'text/markdown', 42, repeat('c', 64), false, {Principal}, now());
            UPDATE file_body SET current_version_id = 'f11e0000-1111-4111-8111-0000000000a1' WHERE item_id = {RawSql.Literal(TextFile)};
            """);
        await IndexAsync();

        Assert.Empty(await FindAsync("gardening stipend"));
        Assert.Equal(TextFile, Assert.Single(await FindAsync("lantern fee")).ItemId.Value);

        await ExecuteAsync($"UPDATE file_version SET state = 'revoked' WHERE item_id = {RawSql.Literal(TextFile)};");
        await IndexAsync();
        await ExecuteAsync("SELECT nix_drop_stale_file_chunks();");
        Assert.Empty(await FindAsync("lantern fee"));
        Assert.Empty(await FindAsync("gardening stipend"));
    }

    private const string V2 = "f11e0000-1111-4111-8111-0000000000a1";

    private Task AddV2Async(string key, string text)
    {
        _objects[key] = Encoding.UTF8.GetBytes(text);
        return ExecuteAsync($"""
            INSERT INTO file_version (file_version_id, tenant_id, workspace_id, item_id, version, object_key, file_name, media_type, byte_length, sha256, previewable, created_by, created_at)
            VALUES ('{V2}', {Tenant}, {Workspace}, {RawSql.Literal(TextFile)}, 2, '{key}', 'lease.md', 'text/markdown', 42, repeat('c', 64), false, {Principal}, now());
            UPDATE file_body SET current_version_id = '{V2}' WHERE item_id = {RawSql.Literal(TextFile)};
            """);
    }

    [Fact]
    public async Task Revoking_the_shown_version_brings_back_the_older_versions_text()
    {
        await AddV2Async("text-v2", "The tenant now owes a monthly lantern fee.");
        await IndexAsync();
        Assert.Single(await FindAsync("lantern fee"));

        await ExecuteAsync($"UPDATE file_version SET state = 'revoked' WHERE file_version_id = '{V2}';");
        await IndexAsync();

        Assert.Empty(await FindAsync("lantern fee"));
        Assert.Equal(TextFile, Assert.Single(await FindAsync("gardening stipend")).ItemId.Value);
    }

    [Fact]
    public async Task Restoring_an_older_approved_version_replaces_the_passages()
    {
        await AddV2Async("text-v2", "The tenant now owes a monthly lantern fee.");
        await ExecuteAsync($"UPDATE file_version SET state = 'approved' WHERE item_id = {RawSql.Literal(TextFile)};");
        await IndexAsync();
        Assert.Single(await FindAsync("lantern fee"));

        // Approval of version 2 withdrawn: version 1 alone is approved, so it is the shown one.
        await ExecuteAsync($"UPDATE file_version SET state = 'draft' WHERE file_version_id = '{V2}';");
        await IndexAsync();

        Assert.Empty(await FindAsync("lantern fee"));
        Assert.Single(await FindAsync("gardening stipend"));
    }

    [Fact]
    public async Task A_stale_replace_for_a_version_that_is_no_longer_shown_writes_nothing()
    {
        await IndexAsync();
        await AddV2Async("text-v2", "The tenant now owes a monthly lantern fee.");

        // An instance that read version 1 before version 2 arrived.
        await ExecuteAsync($"SELECT nix_replace_file_chunks({Tenant}, {RawSql.Literal(TextFile)}, {RawSql.Literal(TextFile)}, ARRAY['x'], ARRAY['stale zebra words'], ARRAY['h']);");

        Assert.Empty(await FindAsync("stale zebra"));
    }

    [Fact]
    public async Task A_replace_with_arrays_of_different_lengths_is_refused()
    {
        await IndexAsync();

        await Assert.ThrowsAnyAsync<Exception>(() => ExecuteAsync(
            $"SELECT nix_replace_file_chunks({Tenant}, {RawSql.Literal(TextFile)}, {RawSql.Literal(TextFile)}, ARRAY['x','y'], ARRAY['one'], ARRAY['h']);"));
    }

    [Fact]
    public async Task A_file_that_throws_while_being_read_is_skipped_and_the_batch_continues()
    {
        _objects.Remove("pdf");
        await IndexAsync(throwKey: "pdf");

        Assert.Equal(TextFile, Assert.Single(await FindAsync("gardening stipend")).ItemId.Value);
        Assert.Equal(0, await IndexAsync(throwKey: "pdf"));
    }

    [Fact]
    public async Task Reading_a_files_text_works_for_text_pdf_and_docx_and_refuses_what_the_download_refuses()
    {
        Assert.Contains("gardening stipend", (await ReadTextAsync(TextFile)).Text!.Text, StringComparison.Ordinal);
        Assert.Contains("seven winters", (await ReadTextAsync(PdfFile)).Text!.Text, StringComparison.Ordinal);
        Assert.Contains("subcontractors", (await ReadTextAsync(DocxFile)).Text!.Text, StringComparison.Ordinal);
        Assert.Equal(FileTextStatus.Unsupported, (await ReadTextAsync(ScanFile)).Status);
        Assert.Equal(FileTextStatus.NotFound, (await ReadTextAsync(LockedFile)).Status);
        Assert.Equal(FileTextStatus.NotFound, (await ReadTextAsync(RevokedFile)).Status);
        Assert.Equal(FileTextStatus.NotFound, (await ReadTextAsync(Guid.NewGuid())).Status);
        // Another workspace's member never sees it: the file sits in Alpha, the caller belongs to Beta.
        Assert.Equal(FileTextStatus.NotFound, (await ReadTextAsync(TextFile, M0SchemaSeed.Beta.TenantId, M0SchemaSeed.Beta.WorkspaceId)).Status);
        await ExecuteAsync($"UPDATE item SET settings = '{{\"withholdFromPets\":true}}'::jsonb WHERE id = {RawSql.Literal(TextFile)};");
        Assert.Equal(FileTextStatus.Ok, (await ReadTextAsync(TextFile)).Status);
        Assert.Equal(FileTextStatus.NotFound, (await ReadTextAsync(TextFile, petTurn: true)).Status);
    }

    [Fact]
    public async Task A_file_under_an_item_withheld_from_pets_gives_a_pet_neither_text_nor_passages()
    {
        await IndexAsync();
        var folder = RawSql.Literal(new Guid("f11e0000-1111-4111-8111-0000000000f0"));
        const string title = "{\"title\": \"Private\"}";
        const string settings = "{\"withholdFromPets\": true}";
        await ExecuteAsync($"""
            INSERT INTO item (id, tenant_id, workspace_id, type, parent_id, seq, properties, settings, lifecycle_state, purge_after, created_by, last_modified_by, created_at, last_modified_at)
            VALUES ({folder}, {Tenant}, {Workspace}, 'note', NULL, 1, '{title}'::jsonb, '{settings}'::jsonb, 'active', NULL, {Principal}, {Principal}, now(), now());
            INSERT INTO item_closure (descendant_id, ancestor_id, tenant_id, workspace_id, depth)
            VALUES ({folder}, {folder}, {Tenant}, {Workspace}, 0), ({RawSql.Literal(TextFile)}, {folder}, {Tenant}, {Workspace}, 1);
            UPDATE item SET parent_id = {folder} WHERE id = {RawSql.Literal(TextFile)};
            """);

        Assert.Equal(FileTextStatus.Ok, (await ReadTextAsync(TextFile)).Status);
        Assert.Equal(FileTextStatus.NotFound, (await ReadTextAsync(TextFile, petTurn: true)).Status);
        Assert.Equal(TextFile, Assert.Single(await FindAsync("gardening stipend")).ItemId.Value);
        Assert.Empty(await FindAsync("gardening stipend", petTurn: true));
    }

    private async Task<(FileTextStatus Status, FileTextResponse? Text)> ReadTextAsync(
        Guid itemId, Guid? tenantId = null, Guid? workspaceId = null, bool petTurn = false)
    {
        var context = TestTenants.ContextFor(tenantId ?? M0SchemaSeed.Alpha.TenantId, workspaceId ?? M0SchemaSeed.Alpha.WorkspaceId, Member);
        var work = await _fixture.Application.BeginUnitOfWorkAsync(context, Cancellation);
        await using (work.ConfigureAwait(false))
        {
            var access = work.Resolve<AccessTokenSessionContext>();
            if (petTurn)
            {
                access.SetPetTurn(mayWrite: false, mayAdminister: false);
            }
            var reader = new FileTextReader(work.Resolve<IFileStore>(), work.Resolve<IItemTree>(), access, Copy);
            return await reader.ReadAsync(ItemId.From(itemId), Cancellation);
        }
    }

    private async Task<int> IndexAsync(string? throwKey = null)
    {
        using var chunker = new FileChunker(_dataSource,
            (key, max, path, token) => key == throwKey ? throw new InvalidOperationException("boom") : Copy(key, max, path, token),
            TimeProvider.System);
        var total = 0;
        for (var batch = await chunker.IndexOnceAsync(Cancellation); batch > 0; batch = await chunker.IndexOnceAsync(Cancellation))
        {
            total += batch;
        }
        return total;
    }

    private async Task Copy(string key, long max, string path, CancellationToken cancellationToken) =>
        await File.WriteAllBytesAsync(path, _objects[key], cancellationToken);

    private static string Tenant => RawSql.Literal(M0SchemaSeed.Alpha.TenantId);

    private static string Workspace => RawSql.Literal(M0SchemaSeed.Alpha.WorkspaceId);

    private static string Principal => RawSql.Literal(M0SchemaSeed.Alpha.PrincipalId);

    private async Task<IReadOnlyList<NotePassage>> FindAsync(string query, bool petTurn = false)
    {
        var context = TestTenants.ContextFor(M0SchemaSeed.Alpha.TenantId, M0SchemaSeed.Alpha.WorkspaceId, Member);
        var work = await _fixture.Application.BeginUnitOfWorkAsync(context, Cancellation);
        await using (work.ConfigureAwait(false))
        {
            if (petTurn)
            {
                work.Resolve<AccessTokenSessionContext>().SetPetTurn(mayWrite: false, mayAdminister: false);
            }
            return (await work.Resolve<NixDispatcher>().QueryAsync<SearchPassages, Result<IReadOnlyList<NotePassage>>>(
                new SearchPassages(null, query, GetPassagesHandler.MaximumLimit), Cancellation)).Value;
        }
    }

    private async Task ExecuteAsync(string sql)
    {
        var connection = await _fixture.OpenMigratorConnectionAsync();
        await using (connection.ConfigureAwait(false))
        {
            await RawSql.ExecuteAsync(connection, transaction: null, sql);
        }
    }

    private Task SeedAsync()
    {
        string File(Guid id, string name, string type, string key, string state = "active", string version = "draft")
        {
            var props = "{\"title\": \"" + name + "\"}";
            return $"""
            INSERT INTO item (id, tenant_id, workspace_id, type, parent_id, seq, properties, lifecycle_state, purge_after, created_by, last_modified_by, created_at, last_modified_at)
            VALUES ({RawSql.Literal(id)}, {Tenant}, {Workspace}, 'file', NULL, 1, '{props}'::jsonb, '{state}', NULL, {Principal}, {Principal}, now(), now());
            INSERT INTO item_closure (descendant_id, ancestor_id, tenant_id, workspace_id, depth) VALUES ({RawSql.Literal(id)}, {RawSql.Literal(id)}, {Tenant}, {Workspace}, 0);
            INSERT INTO file_version (file_version_id, tenant_id, workspace_id, item_id, version, object_key, file_name, media_type, byte_length, sha256, previewable, created_by, created_at, state)
            VALUES ({RawSql.Literal(id)}, {Tenant}, {Workspace}, {RawSql.Literal(id)}, 1, '{key}', '{name}', '{type}', 100, repeat('b', 64), false, {Principal}, now(), '{version}');
            INSERT INTO file_body (item_id, tenant_id, workspace_id, current_version_id) VALUES ({RawSql.Literal(id)}, {Tenant}, {Workspace}, {RawSql.Literal(id)});
            """;
        }

        return ExecuteAsync($"""
            INSERT INTO principal (principal_id, tenant_id, external_subject, kind, display_name, email, status, deprovisioned_at)
            VALUES ({RawSql.Literal(Member)}, {Tenant}, 'alpha-file-passage-member', 'user', 'Member', 'filepassages@example.test', 'active', NULL);
            INSERT INTO workspace_member (workspace_id, subject_type, subject_id, tenant_id, role, granted_by, granted_at)
            VALUES ({Workspace}, 'principal', {RawSql.Literal(Member)}, {Tenant}, 'viewer', {Principal}, now());
            {File(TextFile, "lease.md", "text/markdown", "text")}
            {File(PdfFile, "warranty.pdf", "application/pdf", "pdf")}
            {File(DocxFile, "procurement.docx", "application/zip", "docx")}
            {File(LockedFile, "locked.txt", "text/plain", "locked")}
            {File(TrashedFile, "trashed.txt", "text/plain", "trashed", state: "deleted")}
            {File(ScanFile, "scan.pdf", "application/pdf", "scan")}
            {File(RevokedFile, "revoked.txt", "text/plain", "revoked", version: "revoked")}
            INSERT INTO item_lock (item_id, tenant_id, password_hash, locked_by, locked_at)
            VALUES ({RawSql.Literal(LockedFile)}, {Tenant}, 'pbkdf2-sha256$1$AAAAAAAAAAAAAAAAAAAAAA==$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=', {Principal}, now());
            """);
    }

    private static byte[] Docx(string heading, string paragraph)
    {
        using var stream = new MemoryStream();
        using (var zip = new ZipArchive(stream, ZipArchiveMode.Create, leaveOpen: true))
        {
            Add(zip, "[Content_Types].xml", """<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/></Types>""");
            Add(zip, "word/document.xml", $"""
                <?xml version="1.0"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>
                <w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>{heading}</w:t></w:r></w:p>
                <w:p><w:r><w:t>{paragraph}</w:t></w:r></w:p></w:body></w:document>
                """);
        }
        return stream.ToArray();
    }

    private static void Add(ZipArchive zip, string name, string content)
    {
        using var writer = new StreamWriter(zip.CreateEntry(name).Open(), new UTF8Encoding(false));
        writer.Write(content);
    }

    /// <summary>A one-page PDF with a Helvetica text line (blank when empty), with a real cross-reference table.</summary>
    private static byte[] Pdf(string text)
    {
        var content = text.Length == 0 ? " " : $"BT /F1 12 Tf 50 700 Td ({text}) Tj ET";
        string[] objects =
        [
            "<</Type/Catalog/Pages 2 0 R>>",
            "<</Type/Pages/Kids[3 0 R]/Count 1>>",
            "<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>",
            $"<</Length {content.Length}>>\nstream\n{content}\nendstream",
            "<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>",
        ];
        var pdf = new StringBuilder("%PDF-1.4\n");
        var offsets = new List<int>();
        for (var index = 0; index < objects.Length; index++)
        {
            offsets.Add(pdf.Length);
            pdf.Append(index + 1).Append(" 0 obj\n").Append(objects[index]).Append("\nendobj\n");
        }
        var xref = pdf.Length;
        pdf.Append("xref\n0 6\n0000000000 65535 f \n");
        foreach (var offset in offsets)
        {
            pdf.Append(offset.ToString("D10", System.Globalization.CultureInfo.InvariantCulture)).Append(" 00000 n \n");
        }
        pdf.Append("trailer<</Root 1 0 R/Size 6>>\nstartxref\n").Append(xref).Append("\n%%EOF\n");
        return Encoding.ASCII.GetBytes(pdf.ToString());
    }
}
