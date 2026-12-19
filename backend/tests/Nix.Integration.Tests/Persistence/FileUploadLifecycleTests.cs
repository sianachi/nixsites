using System.Net;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Nix.Abstractions.Workers;
using Nix.Domain.Files;
using Nix.Features.Files;
using Nix.Integration.Tests.Harness;
using Nix.Persistence.ObjectStorage;

namespace Nix.Integration.Tests.Persistence;

[Collection(PostgresCollectionDefinition.Name)]
public sealed class FileUploadLifecycleTests(NixPostgresFixture fixture) : IAsyncLifetime
{
    private const string Uploads = "/api/v1/files/uploads";
    private const string Callbacks = "/internal/worker-executions/files/uploads";
    private const string Execution = "publication:019946d1-fbc1-7d99-9ce7-1c721b406ff0";
    private static CancellationToken Cancellation => TestContext.Current.CancellationToken;
    private static BeginFileUploadRequest Request => new(
        TestTenants.AlphaWorkspace, null, null, "report.pdf", "application/pdf", 12, "lifecycle");
    private static CompleteFileUploadRequest Inspection => new("application/pdf", 12, new string('a', 64), false, null, null);
    private SiteHttpHost _host = null!;
    private string _owner = null!;

    public async ValueTask InitializeAsync()
    {
        await fixture.ResetAsync();
        await M0SchemaSeed.SeedBothTenantsAsync(fixture);
        // Drive the worker callbacks explicitly, without a consumer racing for the same lease.
        _host = SiteHttpHost.Create(fixture, new Dictionary<string, string?> { ["Nix:Workers:Families:0"] = "notify" });
        _owner = await _host.TokenAsync(TestTenants.AlphaContext, admin: false);
    }

    public ValueTask DisposeAsync() => _host.DisposeAsync();

    [Fact]
    public async Task Begin_distinguishes_invalid_metadata_hidden_destinations_locks_and_key_conflicts()
    {
        await M0SchemaSeed.SeedItemLocksAsync(fixture);
        await RefusedAsync(Request with { FileName = "a/b" }, HttpStatusCode.BadRequest, "files.upload_invalid");
        await RefusedAsync(Request with { ByteLength = (100L << 20) + 1 }, HttpStatusCode.BadRequest, "files.upload_invalid");
        await RefusedAsync(Request with { WorkspaceId = TestTenants.BetaWorkspace }, HttpStatusCode.NotFound, "files.not_found");
        await RefusedAsync(Request with { ParentId = M0SchemaSeed.Beta.ItemId }, HttpStatusCode.NotFound, "files.not_found");
        await RefusedAsync(Request with { TargetItemId = M0SchemaSeed.Alpha.ItemId }, HttpStatusCode.NotFound, "files.not_found");
        await RefusedAsync(Request with { ParentId = M0SchemaSeed.Alpha.ItemId }, HttpStatusCode.Locked, "items.locked");

        var id = await BeginAsync(Request);
        Assert.Equal(id, await BeginAsync(Request));
        await RefusedAsync(Request with { FileName = "different.pdf" }, HttpStatusCode.Conflict, "files.idempotency_conflict");
    }

    [Fact]
    public async Task Only_the_actor_can_cancel_and_a_cancelled_upload_replays_without_a_capability()
    {
        var id = await BeginAsync(Request);
        var other = await _host.TokenAsync(TestTenants.BetaContext, admin: false);
        using var hidden = await _host.SendAsync(HttpMethod.Delete, $"{Uploads}/{id:D}", other);
        Assert.Equal(HttpStatusCode.NotFound, hidden.StatusCode);
        await AssertStatusAsync(id, "pending_upload");
        using var cancelled = await _host.SendAsync(HttpMethod.Delete, $"{Uploads}/{id:D}", _owner);
        Assert.Equal(HttpStatusCode.NoContent, cancelled.StatusCode);
        await AssertStatusAsync(id, "cancelled");
        using var replay = await _host.SendAsync(HttpMethod.Post, Uploads, _owner, Request);
        replay.EnsureSuccessStatusCode();
        using var body = await SiteHttpHost.JsonAsync(replay);
        Assert.Equal(id, body.RootElement.GetProperty("id").GetGuid());
        Assert.Equal(JsonValueKind.Null, body.RootElement.GetProperty("uploadUrl").ValueKind);
        await AssertCleanupAsync(id, published: false);
    }

    [Fact]
    public async Task Publication_needs_the_secret_the_live_lease_and_the_exact_upload()
    {
        var id = await BeginAsync(Request);
        var other = await BeginAsync(Request with { IdempotencyKey = "other" });
        var job = await ClaimAsync(id);
        var path = $"{Callbacks}/{id:D}/publish";
        using var noSecret = await _host.SendAsync(HttpMethod.Post, path, _owner, Inspection);
        Assert.Equal(HttpStatusCode.NotFound, noSecret.StatusCode);
        Assert.Equal("internal.not_found", await HttpProblem.CodeAsync(noSecret));
        using var stale = await _host.InternalAsync(HttpMethod.Post, path, job, "previous-execution", Inspection);
        Assert.Equal(HttpStatusCode.Conflict, stale.StatusCode);
        Assert.Equal("worker.execution_refused", await HttpProblem.CodeAsync(stale));
        using var mismatch = await _host.InternalAsync(HttpMethod.Post, $"{Callbacks}/{other:D}/publish", job, Execution, Inspection);
        Assert.Equal(HttpStatusCode.NotFound, mismatch.StatusCode);
        Assert.Equal("files.not_found", await HttpProblem.CodeAsync(mismatch));
        using var malformed = await _host.InternalAsync(HttpMethod.Post, path, job, Execution, Inspection with { Sha256 = "invalid" });
        Assert.Equal(HttpStatusCode.NotFound, malformed.StatusCode);
        await AssertStatusAsync(id, "pending_upload");
        await AssertStatusAsync(other, "pending_upload");
        await using var work = await fixture.Application.BeginUnitOfWorkAsync(TestTenants.AlphaContext, Cancellation);
        Assert.False(await work.DbContext.WorkerJobs.AnyAsync(row => row.Kind == ObjectCleanupJobs.Kind, Cancellation));
    }

    [Fact]
    public async Task Losing_the_lease_at_commit_rolls_back_the_version_and_cleanup_job()
    {
        var id = await BeginAsync(Request);
        var job = await ClaimAsync(id);
        await using var losingHost = SiteHttpHost.Create(
            fixture,
            new Dictionary<string, string?> { ["Nix:Workers:Families:0"] = "notify" },
            services => services.AddScoped<IWorkerExecutionFence>(_ => new LostExecutionFence()));
        using var response = await losingHost.InternalAsync(HttpMethod.Post, $"{Callbacks}/{id:D}/publish", job, Execution, Inspection);
        Assert.Equal(HttpStatusCode.Conflict, response.StatusCode);
        Assert.Equal("worker.execution_refused", await HttpProblem.CodeAsync(response));

        await AssertStatusAsync(id, "pending_upload");
        await using var work = await fixture.Application.BeginUnitOfWorkAsync(TestTenants.AlphaContext, Cancellation);
        var key = ObjectStorageKeys.FileVersion(TestTenants.AlphaContext.TenantId, FileUploadId.From(id));
        Assert.False(await work.DbContext.FileVersions.AnyAsync(version => version.ObjectKey == key, Cancellation));
        Assert.False(await work.DbContext.WorkerJobs.AnyAsync(row => row.Kind == ObjectCleanupJobs.Kind, Cancellation));
    }

    [Fact]
    public async Task The_inspector_can_obtain_capabilities_and_publish_once_even_on_retry()
    {
        var id = await BeginAsync(Request with { MediaType = "bad;type" });
        var job = await ClaimAsync(id);
        var path = $"{Callbacks}/{id:D}";
        using var inspect = await _host.InternalAsync(HttpMethod.Get, path, job, Execution);
        inspect.EnsureSuccessStatusCode();
        using var input = await SiteHttpHost.JsonAsync(inspect);
        Assert.Equal(id, input.RootElement.GetProperty("uploadId").GetGuid());
        Assert.Equal("application/octet-stream", input.RootElement.GetProperty("declaredMediaType").GetString());
        using var thumbnail = await _host.InternalAsync(HttpMethod.Post, $"{path}/thumbnail-upload", job, Execution, new { byteLength = 200 });
        thumbnail.EnsureSuccessStatusCode();
        using var publish = await _host.InternalAsync(HttpMethod.Post, $"{path}/publish", job, Execution, Inspection);
        publish.EnsureSuccessStatusCode();
        using var file = await SiteHttpHost.JsonAsync(publish);
        using var retry = await _host.InternalAsync(HttpMethod.Post, $"{path}/publish", job, Execution, Inspection);
        retry.EnsureSuccessStatusCode();
        using var repeated = await SiteHttpHost.JsonAsync(retry);
        Assert.Equal(file.RootElement.GetProperty("itemId").GetGuid(), repeated.RootElement.GetProperty("itemId").GetGuid());
        Assert.Single(repeated.RootElement.GetProperty("versions").EnumerateArray());
        await AssertStatusAsync(id, "completed");
        await AssertCleanupAsync(id, published: true);
    }

    [Fact]
    public async Task Rejection_records_the_failure_and_schedules_all_staging_objects_for_cleanup()
    {
        var id = await BeginAsync(Request);
        var job = await ClaimAsync(id);
        using var rejection = await _host.InternalAsync(HttpMethod.Post, $"{Callbacks}/{id:D}/reject", job, Execution, new { code = "files.invalid" });
        Assert.Equal(HttpStatusCode.NoContent, rejection.StatusCode);
        using var status = await _host.SendAsync(HttpMethod.Get, $"{Uploads}/{id:D}", _owner);
        using var body = await SiteHttpHost.JsonAsync(status);
        Assert.Equal("failed", body.RootElement.GetProperty("status").GetString());
        Assert.Equal("files.invalid", body.RootElement.GetProperty("failureCode").GetString());
        await AssertCleanupAsync(id, published: false);
    }

    private async Task RefusedAsync(BeginFileUploadRequest request, HttpStatusCode status, string code)
    {
        using var response = await _host.SendAsync(HttpMethod.Post, Uploads, _owner, request);
        Assert.Equal(status, response.StatusCode);
        Assert.Equal(code, await HttpProblem.CodeAsync(response));
    }

    private async Task<Guid> BeginAsync(BeginFileUploadRequest request)
    {
        using var response = await _host.SendAsync(HttpMethod.Post, Uploads, _owner, request);
        response.EnsureSuccessStatusCode();
        using var body = await SiteHttpHost.JsonAsync(response);
        Assert.Equal("pending_upload", body.RootElement.GetProperty("status").GetString());
        Assert.NotNull(body.RootElement.GetProperty("uploadUrl").GetString());
        return body.RootElement.GetProperty("id").GetGuid();
    }

    private async Task<Guid> ClaimAsync(Guid id)
    {
        using var completed = await _host.SendAsync(HttpMethod.Post, $"{Uploads}/{id:D}/complete", _owner);
        Assert.Equal(HttpStatusCode.Accepted, completed.StatusCode);
        using var operation = await SiteHttpHost.JsonAsync(completed);
        var job = operation.RootElement.GetProperty("id").GetGuid();
        await using var scope = fixture.Application.CreateUnscopedScope();
        var dispatch = scope.ServiceProvider.GetRequiredService<IWorkerDispatchStore>();
        Assert.NotNull(await dispatch.ClaimJobAsync(job, Execution, 60, Cancellation));
        return job;
    }

    private async Task AssertStatusAsync(Guid id, string expected)
    {
        using var status = await _host.SendAsync(HttpMethod.Get, $"{Uploads}/{id:D}", _owner);
        status.EnsureSuccessStatusCode();
        using var body = await SiteHttpHost.JsonAsync(status);
        Assert.Equal(expected, body.RootElement.GetProperty("status").GetString());
    }

    private async Task AssertCleanupAsync(Guid id, bool published)
    {
        await using var work = await fixture.Application.BeginUnitOfWorkAsync(TestTenants.AlphaContext, Cancellation);
        var job = await work.DbContext.WorkerJobs.AsNoTracking().SingleAsync(row => row.Kind == ObjectCleanupJobs.Kind, Cancellation);
        var cleanup = JsonSerializer.Deserialize(job.Payload, ObjectCleanupJsonContext.Default.ObjectCleanupJobPayload);
        Assert.NotNull(cleanup);
        Assert.Equal("file-upload", cleanup.OwnerKind);
        Assert.Equal(id, cleanup.OwnerId);
        var tenant = TestTenants.AlphaContext.TenantId;
        var upload = FileUploadId.From(id);
        var keys = new List<string> { ObjectStorageKeys.FileUpload(tenant, upload) };
        if (!published)
        {
            keys.Add(ObjectStorageKeys.FileVersion(tenant, upload));
            keys.Add(ObjectStorageKeys.FileThumbnail(tenant, upload));
        }
        Assert.Equal(keys.Order(StringComparer.Ordinal), cleanup.ObjectKeys);
    }
}
