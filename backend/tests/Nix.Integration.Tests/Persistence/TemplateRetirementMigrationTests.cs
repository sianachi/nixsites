using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;
using Microsoft.Extensions.DependencyInjection;
using Nix.Abstractions.Workers;
using Nix.Domain.Identity;
using Nix.Domain.Tenancy;
using Nix.Domain.Workers;
using Nix.Integration.Tests.Harness;
using Nix.Persistence;

namespace Nix.Integration.Tests.Persistence;

[Collection(PostgresCollectionDefinition.Name)]
public sealed class TemplateRetirementMigrationTests(NixPostgresFixture fixture) : IAsyncLifetime
{
    private static CancellationToken Cancellation => TestContext.Current.CancellationToken;

    public async ValueTask InitializeAsync()
    {
        await fixture.ResetAsync();
        await M0SchemaSeed.SeedBothTenantsAsync(fixture);
    }

    public ValueTask DisposeAsync() => ValueTask.CompletedTask;

    [Fact]
    public async Task Upgrade_retires_only_active_template_work_and_preserves_stored_content()
    {
        var options = new DbContextOptionsBuilder<NixDbContext>()
            .UseNpgsql(fixture.MigratorConnectionString).Options;
        await using var context = new NixDbContext(options);
        var migrator = context.GetService<IMigrator>();
        await migrator.MigrateAsync("20261221100000_DropSearchIndexReaders", Cancellation);
        try
        {
            var before = new DateTimeOffset(2020, 1, 1, 0, 0, 0, TimeSpan.Zero);
            // Exercise sub-microsecond precision even on systems whose clock only returns whole microseconds.
            var leaseUntil = DateTimeOffset.FromUnixTimeSeconds(DateTimeOffset.UtcNow.ToUnixTimeSeconds())
                .AddHours(1).AddTicks(1);
            var jobs = new List<WorkerJob>();
            foreach (var (kind, status, tenant) in new[]
            {
                ("template.preview", "queued", M0SchemaSeed.Alpha),
                ("template.commit", "running", M0SchemaSeed.Alpha),
                ("template.files.copy", "queued", M0SchemaSeed.Beta),
                ("template.commit", "completed", M0SchemaSeed.Alpha),
                ("template.commit", "failed", M0SchemaSeed.Alpha),
                ("template.commit", "cancelled", M0SchemaSeed.Alpha),
                ("import.commit", "running", M0SchemaSeed.Beta),
                ("export.docx", "queued", M0SchemaSeed.Alpha),
            })
            {
                var job = new WorkerJob
                {
                    Id = WorkerJobId.Create(),
                    TenantId = TenantId.From(tenant.TenantId),
                    WorkspaceId = WorkspaceId.From(tenant.WorkspaceId),
                    ActorId = PrincipalId.From(tenant.PrincipalId),
                    Kind = kind,
                    IdempotencyKey = Guid.NewGuid().ToString(),
                    Payload = "{}",
                    Result = "{\"preserved\": true}",
                    Status = status,
                    LeaseOwner = status == "running" ? "old-import-worker" : null,
                    LeaseUntil = status == "running" ? leaseUntil : null,
                    CompletedAt = status is "completed" or "failed" or "cancelled" ? before : null,
                    CreatedAt = before,
                    UpdatedAt = before,
                };
                jobs.Add(job);
                context.WorkerJobs.Add(job);
            }
            await context.SaveChangesAsync(Cancellation);

            // Compare the persisted rows on both sides of the migration. PostgreSQL stores
            // timestamps to microseconds, so a tracked lease may have one extra fractional digit.
            var unchangedIds = jobs.Where(job => job.Kind is "import.commit" or "export.docx"
                || job.Status is "completed" or "failed" or "cancelled")
                .Select(job => job.Id).ToArray();
            var unchangedJobs = await context.WorkerJobs.AsNoTracking()
                .Where(job => unchangedIds.Contains(job.Id))
                .ToDictionaryAsync(job => job.Id, job => JsonSerializer.Serialize(job), Cancellation);
            Assert.Equal(unchangedIds.Length, unchangedJobs.Count);
            await using var connection = await fixture.OpenMigratorConnectionAsync();
            var alpha = RawSql.Literal(M0SchemaSeed.Alpha.TenantId);
            var beta = RawSql.Literal(M0SchemaSeed.Beta.TenantId);
            await RawSql.ExecuteAsync(connection, null, $$"""
                UPDATE document_import
                   SET purpose = 'template_user', status = 'preview_ready', root_item_id = NULL, completed_at = NULL
                 WHERE tenant_id = {{alpha}};
                UPDATE document_import SET status = 'preview_ready', root_item_id = NULL, completed_at = NULL
                 WHERE tenant_id = {{beta}};
                UPDATE automation_rule SET enabled = true;
                UPDATE automation_rule
                   SET actions = '[{"type":"start_pet_run","abilities":["workspace.apply_template"]}]'
                 WHERE tenant_id = {{alpha}};
                """);

            const string contentSql = """
                SELECT jsonb_build_object(
                    'items', (SELECT jsonb_agg(to_jsonb(i) ORDER BY id) FROM item i),
                    'files', (SELECT jsonb_agg(to_jsonb(f) ORDER BY file_version_id) FROM file_version f),
                    'private', (SELECT jsonb_agg(to_jsonb(t) ORDER BY template_id) FROM workspace_template t)
                )::text;
                """;
            var contentBefore = await RawSql.TextAsync(connection, null, contentSql);
            Assert.NotNull(contentBefore);
            Assert.True(await context.FileVersions.AnyAsync(Cancellation));
            Assert.True(await context.Items.AnyAsync(Cancellation));

            await migrator.MigrateAsync(targetMigration: null, cancellationToken: Cancellation);

            foreach (var original in jobs)
            {
                var job = await context.WorkerJobs.AsNoTracking().SingleAsync(row => row.Id == original.Id, Cancellation);
                Assert.Equal(original.Payload, job.Payload);
                Assert.Equal(original.Result, job.Result);
                if (unchangedJobs.TryGetValue(job.Id, out var unchanged))
                {
                    Assert.Equal(unchanged, JsonSerializer.Serialize(job));
                }
                else
                {
                    Assert.Equal("cancelled", job.Status);
                    Assert.True(job.CancellationRequested);
                    Assert.Null(job.LeaseOwner);
                    Assert.Null(job.LeaseUntil);
                    Assert.Equal("job_cancelled", job.ErrorCode);
                    Assert.True(job.CompletedAt > before);
                    Assert.True(job.UpdatedAt > before);
                }
            }
            Assert.Equal(contentBefore, await RawSql.TextAsync(connection, null, contentSql));
            Assert.Equal(1, await RawSql.CountAsync(connection, null,
                $"SELECT count(*) FROM document_import WHERE tenant_id = {alpha} AND status = 'cancelled' AND failure_code = 'operation_retired'"));
            Assert.Equal(1, await RawSql.CountAsync(connection, null,
                $"SELECT count(*) FROM document_import WHERE tenant_id = {beta} AND status = 'preview_ready' AND failure_code IS NULL"));
            Assert.Equal(1, await RawSql.CountAsync(connection, null,
                $"SELECT count(*) FROM automation_rule WHERE tenant_id = {alpha} AND NOT enabled AND disabled_reason = 'operation_retired'"));
            Assert.Equal(1, await RawSql.CountAsync(connection, null,
                $"SELECT count(*) FROM automation_rule WHERE tenant_id = {beta} AND enabled AND revision = 1"));

            await using var scope = fixture.Application.CreateUnscopedScope();
            var dispatch = scope.ServiceProvider.GetRequiredService<IWorkerDispatchStore>();
            foreach (var kind in new[] { "template.preview", "template.commit", "template.files.copy" })
            {
                Assert.Empty(await dispatch.LeaseJobsAsync(kind, "new-worker", 10, 60, Cancellation));
            }

            foreach (var tenant in new[] { M0SchemaSeed.Alpha, M0SchemaSeed.Beta })
            {
                Assert.Equal(1, await RawSql.CountAsync(connection, null,
                    $"SELECT count(*) FROM template_operation WHERE operation_id = '{tenant.TemplateOperationId}' AND state = 'aborted'"));
                Assert.Equal(1, await RawSql.CountAsync(connection, null,
                    $"SELECT count(*) FROM template_application WHERE application_id = '{tenant.TemplateApplicationId}' AND state = 'aborted'"));
                Assert.Equal(1, await RawSql.CountAsync(connection, null,
                    $"SELECT count(*) FROM workspace_template WHERE template_id = '{tenant.TemplateId}'"));
            }
        }
        finally
        {
            await migrator.MigrateAsync(targetMigration: null, cancellationToken: Cancellation);
        }
    }

    [Theory]
    [InlineData("workspace.save_as_template", "pending", "cancelled", "cancelled")]
    [InlineData("workspace.save_as_template", "applying", "review_required", "unknown")]
    [InlineData("nix.action", "pending", "cancelled", "cancelled")]
    public async Task Upgrade_preserves_blueprint_receipts_and_quarantines_only_mixed_plans(
        string capability, string step, string runStatus, string stepStatus)
    {
        await M0SchemaSeed.SeedCurrentSchemaRowsAsync(fixture);
        var options = new DbContextOptionsBuilder<NixDbContext>()
            .UseNpgsql(fixture.MigratorConnectionString).Options;
        await using var context = new NixDbContext(options);
        var migrator = context.GetService<IMigrator>();
        await migrator.MigrateAsync("20261221100000_DropSearchIndexReaders", Cancellation);
        try
        {
            await using var connection = await fixture.OpenMigratorConnectionAsync();
            var alpha = RawSql.Literal(M0SchemaSeed.Alpha.TenantId);
            var beta = RawSql.Literal(M0SchemaSeed.Beta.TenantId);
            await RawSql.ExecuteAsync(connection, null, $$"""
                UPDATE pet_run SET status = 'waiting_for_approval',
                    state = '{"plan":{"status":"approved","steps":[
                      {"capability":"workspace.build_blueprint","status":"applied","receipt":"built"},
                      {"capability":"{{capability}}","arguments":{"operationId":"RunItemQuery"},"status":"{{step}}"}
                    ]} }'
                 WHERE tenant_id = {{alpha}};
                UPDATE pet_run SET status = 'waiting_for_approval',
                    state = '{"plan":{"status":"awaiting_review","steps":[
                      {"capability":"workspace.build_blueprint","status":"pending","arguments":{"title":"workspace.apply_template","operationId":"RunItemQuery"} }
                    ]} }'
                 WHERE tenant_id = {{beta}};
                """);
            var ordinary = $"SELECT to_jsonb(r)::text FROM pet_run r WHERE tenant_id = {beta}";
            var before = await RawSql.TextAsync(connection, null, ordinary);
            Assert.NotNull(before);
            await migrator.MigrateAsync(targetMigration: null, cancellationToken: Cancellation);
            Assert.Equal(before, await RawSql.TextAsync(connection, null, ordinary));
            Assert.Equal(1, await RawSql.CountAsync(connection, null, $$"""
                SELECT count(*) FROM pet_run WHERE tenant_id = {{alpha}} AND status = '{{runStatus}}'
                  AND state#>>'{plan,status}' = '{{runStatus}}'
                  AND state#>>'{plan,steps,0,status}' = 'applied' AND state#>>'{plan,steps,0,receipt}' = 'built'
                  AND state#>>'{plan,steps,1,status}' = '{{stepStatus}}'
                """));
        }
        finally
        {
            await migrator.MigrateAsync(targetMigration: null, cancellationToken: Cancellation);
        }
    }
}
