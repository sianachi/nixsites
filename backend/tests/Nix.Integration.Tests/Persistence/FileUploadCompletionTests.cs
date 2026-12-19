using System.Net;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Nix.Abstractions.Workers;
using Nix.Domain.Files;
using Nix.Domain.Identity;
using Nix.Features.Files.Uploads;
using Nix.Integration.Tests.Harness;
using Nix.Messaging;

namespace Nix.Integration.Tests.Persistence;

[Collection(PostgresCollectionDefinition.Name)]
public sealed class FileUploadCompletionTests(NixPostgresFixture fixture) : IAsyncLifetime
{
    private static CancellationToken Cancellation => TestContext.Current.CancellationToken;
    private SiteHttpHost _host = null!;
    private string _owner = null!;

    public async ValueTask InitializeAsync()
    {
        await fixture.ResetAsync();
        await M0SchemaSeed.SeedBothTenantsAsync(fixture);
        // Leave file.publish queued so the worker cannot race the assertions or fetch a test object.
        _host = SiteHttpHost.Create(fixture, new Dictionary<string, string?> { ["Nix:Workers:Families:0"] = "notify" });
        _owner = await _host.TokenAsync(TestTenants.AlphaContext, admin: false);
    }

    public ValueTask DisposeAsync() => _host.DisposeAsync();

    [Fact]
    public async Task Completing_twice_returns_the_same_operation_and_queues_one_inspection()
    {
        var uploadId = await BeginAsync();
        var operationId = await CompleteAsync(uploadId);
        Assert.Equal(operationId, await CompleteAsync(uploadId));

        await using var work = await fixture.Application.BeginUnitOfWorkAsync(TestTenants.AlphaContext, Cancellation);
        var job = await work.DbContext.WorkerJobs.AsNoTracking().SingleAsync(row => row.Kind == "file.publish", Cancellation);
        Assert.Equal(operationId, job.Id.Value);
        Assert.Equal(TestTenants.AlphaContext.TenantId, job.TenantId);
        Assert.Equal(TestTenants.AlphaContext.PrincipalId, job.ActorId);
        Assert.Equal(TestTenants.AlphaContext.WorkspaceId, job.WorkspaceId);
        Assert.Equal($"file.publish:{uploadId:D}", job.IdempotencyKey);
        using var payload = JsonDocument.Parse(job.Payload);
        Assert.Equal(uploadId, payload.RootElement.GetProperty("uploadId").GetGuid());
        var upload = await work.DbContext.FileUploads.AsNoTracking().SingleAsync(row => row.Id == FileUploadId.From(uploadId), Cancellation);
        Assert.Equal("pending_upload", upload.Status);
    }

    [Fact]
    public async Task Rolling_back_the_callers_transaction_discards_the_publication_job()
    {
        var uploadId = await BeginAsync();
        await using (var work = await fixture.Application.BeginUnitOfWorkAsync(TestTenants.AlphaContext, Cancellation))
        {
            var result = await work.Resolve<NixDispatcher>().SendAsync<QueueFileInspection, WorkerJobRecord>(
                new QueueFileInspection(FileUploadId.From(uploadId)), Cancellation);
            Assert.True(result.IsSuccess);
            var job = await work.DbContext.WorkerJobs.AsNoTracking().SingleAsync(row => row.Kind == "file.publish", Cancellation);
            Assert.Equal(result.Value.Id, job.Id.Value);
            await work.Transaction.RollbackAsync(Cancellation);
        }

        await AssertNoInspectionAsync();
    }

    [Fact]
    public async Task Missing_inaccessible_and_cancelled_uploads_return_the_same_problem_without_queuing_work()
    {
        await SiteScenario.SeedPeopleAsync(fixture);
        var uploadId = await BeginAsync();
        await AssertNotFoundAsync(Guid.NewGuid(), _owner);
        await AssertNotFoundAsync(uploadId, await _host.TokenAsync(SiteScenario.EditorContext, admin: false));
        await AssertNotFoundAsync(uploadId, await _host.TokenAsync(TestTenants.BetaContext, admin: false));

        using var cancel = await _host.SendAsync(HttpMethod.Delete, $"/api/v1/files/uploads/{uploadId:D}", _owner);
        Assert.Equal(HttpStatusCode.NoContent, cancel.StatusCode);
        await AssertNotFoundAsync(uploadId, _owner);
        await AssertNoInspectionAsync();
    }

    [Fact]
    public async Task A_read_only_token_cannot_queue_inspection_even_for_its_own_upload()
    {
        var uploadId = await BeginAsync();
        var reader = await _host.TokenAsync(TestTenants.AlphaContext, [AccessTokenScopes.Read]);
        using var response = await _host.SendAsync(HttpMethod.Post, $"/api/v1/files/uploads/{uploadId:D}/complete", reader);
        Assert.Equal(HttpStatusCode.Forbidden, response.StatusCode);
        Assert.Equal("auth.insufficient_scope", await HttpProblem.CodeAsync(response));
        await AssertNoInspectionAsync();
    }

    private async Task<Guid> BeginAsync()
    {
        using var response = await _host.SendAsync(HttpMethod.Post, "/api/v1/files/uploads", _owner, new
        {
            workspaceId = TestTenants.AlphaWorkspace,
            fileName = "inspection.txt",
            mediaType = "text/plain",
            byteLength = 12,
            idempotencyKey = "upload-completion",
        });
        response.EnsureSuccessStatusCode();
        using var body = await SiteHttpHost.JsonAsync(response);
        return body.RootElement.GetProperty("id").GetGuid();
    }

    private async Task<Guid> CompleteAsync(Guid uploadId)
    {
        using var response = await _host.SendAsync(HttpMethod.Post, $"/api/v1/files/uploads/{uploadId:D}/complete", _owner);
        Assert.Equal(HttpStatusCode.Accepted, response.StatusCode);
        using var body = await SiteHttpHost.JsonAsync(response);
        var id = body.RootElement.GetProperty("id").GetGuid();
        Assert.Equal($"/api/v1/operations/{id:D}", response.Headers.Location?.OriginalString);
        Assert.Equal("file.publish", body.RootElement.GetProperty("kind").GetString());
        Assert.Equal("queued", body.RootElement.GetProperty("status").GetString());
        return id;
    }

    private async Task AssertNotFoundAsync(Guid uploadId, string token)
    {
        var path = $"/api/v1/files/uploads/{uploadId:D}/complete";
        using var response = await _host.SendAsync(HttpMethod.Post, path, token);
        Assert.Equal(HttpStatusCode.NotFound, response.StatusCode);
        Assert.Equal("application/problem+json", response.Content.Headers.ContentType?.MediaType);
        using var body = await SiteHttpHost.JsonAsync(response);
        Assert.Equal("files.not_found", body.RootElement.GetProperty("code").GetString());
        Assert.Equal("File not found", body.RootElement.GetProperty("title").GetString());
        Assert.Equal("No such file is visible.", body.RootElement.GetProperty("detail").GetString());
        Assert.Equal(path, body.RootElement.GetProperty("instance").GetString());
    }

    private async Task AssertNoInspectionAsync()
    {
        await using var connection = await fixture.OpenMigratorConnectionAsync();
        Assert.Equal(0, await RawSql.CountAsync(connection, null, "SELECT count(*) FROM worker_job WHERE kind = 'file.publish'"));
    }
}
