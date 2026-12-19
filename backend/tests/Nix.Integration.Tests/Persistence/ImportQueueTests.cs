using System.Net;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Nix.Abstractions.Workers;
using Nix.Domain.Identity;
using Nix.Domain.Importing;
using Nix.Features.DocumentImports;
using Nix.Features.TemplateImports;
using Nix.Integration.Tests.Harness;

namespace Nix.Integration.Tests.Persistence;

[Collection(PostgresCollectionDefinition.Name)]
public sealed class ImportQueueTests(NixPostgresFixture fixture) : IAsyncLifetime
{
    private const string Documents = "/api/v1/imports";
    private const string Templates = "/api/v1/template-imports";
    private static readonly string SourceDigest = new('a', 64);
    private static readonly string PlanDigest = new('b', 64);
    private static CancellationToken Cancellation => TestContext.Current.CancellationToken;
    private SiteHttpHost _host = null!;
    private string _owner = null!;

    public async ValueTask InitializeAsync()
    {
        await fixture.ResetAsync();
        await M0SchemaSeed.SeedBothTenantsAsync(fixture);
        // Claim the preview here so the worker cannot race the test for it.
        _host = SiteHttpHost.Create(fixture, new Dictionary<string, string?> { ["Nix:Workers:Families:0"] = "notify" });
        _owner = await _host.TokenAsync(TestTenants.AlphaContext, admin: false);
    }

    public ValueTask DisposeAsync() => _host.DisposeAsync();

    [Fact]
    public async Task Document_preview_uses_the_normalized_format_and_both_stages_replay_their_own_operation()
    {
        var id = await BeginDocumentAsync();
        var path = $"{Documents}/{id:D}";
        await RefusedAsync($"{path}/commit", _owner, HttpStatusCode.Conflict, "imports.commit_not_available");
        var preview = await QueueAsync($"{path}/preview", "import.preview.txt");
        Assert.Equal(preview, await QueueAsync($"{path}/preview", "import.preview.txt"));
        await CompletePreviewAsync($"imports/{id:D}", preview,
            new CompleteDocumentImportPreviewRequest(PlanDigest, 100, SourceDigest, 1, 0, [], []));

        var commit = await QueueAsync($"{path}/commit", "import.commit");
        Assert.Equal(commit, await QueueAsync($"{path}/commit", "import.commit"));
        Assert.Equal(preview, await QueueAsync($"{path}/preview", "import.preview.txt"));
        await AssertJobsAsync(id, "import", preview, commit);
    }

    [Fact]
    public async Task An_expired_import_refuses_the_attachment_and_rolls_back_the_new_job()
    {
        var id = DocumentImportId.From(await BeginDocumentAsync());
        await using (var setup = await fixture.Application.BeginUnitOfWorkAsync(TestTenants.AlphaContext, Cancellation))
        {
            Assert.Equal(1, await setup.DbContext.DocumentImports.Where(row => row.Id == id)
                .ExecuteUpdateAsync(setters => setters.SetProperty(row => row.ExpiresAt, DateTimeOffset.UnixEpoch), Cancellation));
            await setup.CommitAsync(Cancellation);
        }

        await RefusedAsync($"{Documents}/{id.Value:D}/preview", _owner, HttpStatusCode.Conflict, "imports.preview_not_available");
        await using var work = await fixture.Application.BeginUnitOfWorkAsync(TestTenants.AlphaContext, Cancellation);
        var import = await work.DbContext.DocumentImports.AsNoTracking().SingleAsync(row => row.Id == id, Cancellation);
        Assert.Null(import.PreviewJobId);
        Assert.False(await work.DbContext.WorkerJobs.AnyAsync(job => job.Kind == "import.preview.txt", Cancellation));
    }

    [Fact]
    public async Task Template_commit_checks_the_digest_before_enqueueing_and_replays_an_attached_job()
    {
        var id = await BeginAsync(Templates, new BeginTemplateArchiveImportRequest(
            TestTenants.AlphaWorkspace, "notes.nix", "application/zip", 128, "template-queue"));
        var path = $"{Templates}/{id:D}";
        var preview = await QueueAsync($"{path}/preview", "template.preview");
        Assert.Equal(preview, await QueueAsync($"{path}/preview", "template.preview"));
        await CompletePreviewAsync($"template-imports/{id:D}", preview, new
        {
            planSha256 = PlanDigest,
            planByteLength = 100,
            sourceSha256 = SourceDigest,
            profile = new TemplateImportProfileResponse("template", 1, "notes", "Notes", "", true, false),
            rootItemType = "note",
            itemCount = 1,
            bodyCount = 1,
            viewCount = 0,
        });

        var wrong = new CommitTemplateImportRequest(PlanDigest);
        await RefusedAsync($"{path}/commit", _owner, HttpStatusCode.Conflict, "templates.commit_not_available", wrong);
        var commit = await QueueAsync($"{path}/commit", "template.commit", new CommitTemplateImportRequest(SourceDigest));
        Assert.Equal(commit, await QueueAsync($"{path}/commit", "template.commit", wrong));
        await AssertJobsAsync(id, "template", preview, commit);
    }

    [Fact]
    public async Task Template_routes_refuse_a_document_and_preview_needs_write_scope_and_the_import_actor()
    {
        var id = await BeginDocumentAsync();
        await RefusedAsync($"{Templates}/{id:D}/preview", _owner, HttpStatusCode.NotFound, "templates.import_not_found");
        await RefusedAsync($"{Templates}/{id:D}/commit", _owner, HttpStatusCode.NotFound, "templates.import_not_found",
            new CommitTemplateImportRequest(SourceDigest));
        var path = $"{Documents}/{id:D}/preview";
        var reader = await _host.TokenAsync(TestTenants.AlphaContext, [AccessTokenScopes.Read]);
        await RefusedAsync(path, reader, HttpStatusCode.Forbidden, "auth.insufficient_scope");
        await SiteScenario.SeedPeopleAsync(fixture);
        var editor = await _host.TokenAsync(SiteScenario.EditorContext, admin: false);
        await RefusedAsync(path, editor, HttpStatusCode.NotFound, "imports.not_found");
        var foreign = await _host.TokenAsync(TestTenants.BetaContext, admin: false);
        await RefusedAsync(path, foreign, HttpStatusCode.NotFound, "imports.not_found");
        await using var work = await fixture.Application.BeginUnitOfWorkAsync(TestTenants.AlphaContext, Cancellation);
        Assert.False(await work.DbContext.WorkerJobs.AnyAsync(
            job => job.Kind == "template.preview" || job.Kind == "import.preview.txt", Cancellation));
    }

    private Task<Guid> BeginDocumentAsync() => BeginAsync(Documents, new BeginDocumentImportRequest(
        TestTenants.AlphaWorkspace, null, "text", "Report", "report.txt", "text/plain", 12, "document-queue"));

    private async Task<Guid> BeginAsync(string path, object upload)
    {
        using var response = await _host.SendAsync(HttpMethod.Post, path, _owner, upload);
        response.EnsureSuccessStatusCode();
        using var body = await SiteHttpHost.JsonAsync(response);
        return body.RootElement.GetProperty("id").GetGuid();
    }

    private async Task<Guid> QueueAsync(string path, string kind, object? request = null)
    {
        using var response = await _host.SendAsync(HttpMethod.Post, path, _owner, request);
        Assert.Equal(HttpStatusCode.Accepted, response.StatusCode);
        using var body = await SiteHttpHost.JsonAsync(response);
        var id = body.RootElement.GetProperty("id").GetGuid();
        Assert.Equal($"/api/v1/operations/{id:D}", response.Headers.Location?.OriginalString);
        Assert.Equal(kind, body.RootElement.GetProperty("kind").GetString());
        return id;
    }

    private async Task CompletePreviewAsync(string resource, Guid job, object preview)
    {
        const string execution = "preview:019946d1-fbc1-7d99-9ce7-1c721b406ff0";
        await using var scope = fixture.Application.CreateUnscopedScope();
        var dispatch = scope.ServiceProvider.GetRequiredService<IWorkerDispatchStore>();
        Assert.NotNull(await dispatch.ClaimJobAsync(job, execution, 60, Cancellation));
        using var response = await _host.InternalAsync(
            HttpMethod.Post, $"/internal/worker-executions/{resource}/preview/complete", job, execution, preview);
        response.EnsureSuccessStatusCode();
    }

    private async Task RefusedAsync(string path, string actor, HttpStatusCode status, string code, object? request = null)
    {
        using var response = await _host.SendAsync(HttpMethod.Post, path, actor, request);
        Assert.Equal(status, response.StatusCode);
        Assert.Equal(code, await HttpProblem.CodeAsync(response));
    }

    private async Task AssertJobsAsync(Guid id, string family, Guid preview, Guid commit)
    {
        await using var work = await fixture.Application.BeginUnitOfWorkAsync(TestTenants.AlphaContext, Cancellation);
        var jobs = await work.DbContext.WorkerJobs.AsNoTracking()
            .Where(job => job.Kind == "template.preview" || job.Kind == "import.preview.txt"
                || job.Kind == "template.commit" || job.Kind == "import.commit")
            .ToListAsync(Cancellation);
        Assert.Equal(2, jobs.Count);
        Assert.Equal(preview, Assert.Single(jobs, job => job.IdempotencyKey == $"{family}.preview:{id:D}").Id.Value);
        Assert.Equal(commit, Assert.Single(jobs, job => job.IdempotencyKey == $"{family}.commit:{id:D}").Id.Value);
        foreach (var job in jobs)
        {
            Assert.Equal(TestTenants.AlphaContext.PrincipalId, job.ActorId);
            Assert.Equal(TestTenants.AlphaContext.WorkspaceId, job.WorkspaceId);
            using var payload = JsonDocument.Parse(job.Payload);
            Assert.Equal(id, payload.RootElement.GetProperty("importId").GetGuid());
        }
    }
}
