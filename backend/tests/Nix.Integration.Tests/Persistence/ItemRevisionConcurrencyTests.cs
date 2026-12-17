using Nix.Domain.Items;
using Nix.Domain.Tenancy;
using Nix.Features.Items;
using Nix.Features.Workspaces;
using Nix.Integration.Tests.Harness;
using Nix.Messaging;
using Nix.Persistence.Workspaces;
using Npgsql;

namespace Nix.Integration.Tests.Persistence;

/// <summary>The commit-time item revision count when two transactions write the same workspaces at once.</summary>
[Collection(PostgresCollectionDefinition.Name)]
public sealed class ItemRevisionConcurrencyTests(NixPostgresFixture fixture) : IAsyncLifetime
{
    private static CancellationToken Cancellation => TestContext.Current.CancellationToken;
    private static WorkspaceId Workspace => WorkspaceId.From(M0SchemaSeed.Alpha.WorkspaceId);

    public async ValueTask InitializeAsync()
    {
        await fixture.ResetAsync();
        await M0SchemaSeed.SeedBothTenantsAsync(fixture);
    }

    public ValueTask DisposeAsync() => ValueTask.CompletedTask;

    [Fact]
    public async Task Opposite_workspace_write_orders_both_commit_and_count_each_item_once()
    {
        WorkspaceId other;
        await using (var work = await fixture.Application.BeginUnitOfWorkAsync(TestTenants.AlphaContext, Cancellation))
        {
            var created = await work.Resolve<NixDispatcher>().SendAsync<CreateWorkspace, WorkspaceSnapshot>(
                new("Second workspace"), Cancellation);
            Assert.True(created.IsSuccess);
            other = created.Value.Id;
            await work.CommitAsync(Cancellation);
        }
        var firstA = await CreateAsync("First A", Workspace);
        var secondA = await CreateAsync("Second A", Workspace);
        var firstB = await CreateAsync("First B", other);
        var secondB = await CreateAsync("Second B", other);
        Guid[] items = [firstA, secondA, firstB, secondB];
        var before = await RevisionsAsync(items);

        await using var firstConnection = await fixture.OpenMigratorConnectionAsync();
        await using var secondConnection = await fixture.OpenMigratorConnectionAsync();
        await using var first = await firstConnection.BeginTransactionAsync(Cancellation);
        await using var second = await secondConnection.BeginTransactionAsync(Cancellation);
        await RenameAsync(firstConnection, first, firstA);
        await RenameAsync(firstConnection, first, firstB);
        await RenameAsync(secondConnection, second, secondB);
        await RenameAsync(secondConnection, second, secondA);
        await Task.WhenAll(first.CommitAsync(Cancellation), second.CommitAsync(Cancellation))
            .WaitAsync(TimeSpan.FromSeconds(20), Cancellation);

        Assert.Equal(before.Select(revision => revision + 1), await RevisionsAsync(items));
    }

    private async Task<Guid> CreateAsync(string title, WorkspaceId workspace)
    {
        await using var work = await fixture.Application.BeginUnitOfWorkAsync(TestTenants.AlphaContext, Cancellation);
        var created = await work.Resolve<NixDispatcher>().SendAsync<CreateItem, Item>(new(workspace, "note", title, null, null), Cancellation);
        Assert.True(created.IsSuccess);
        await work.CommitAsync(Cancellation);
        return created.Value.Id.Value;
    }

    private static async Task RenameAsync(NpgsqlConnection connection, NpgsqlTransaction transaction, Guid item)
    {
        await using var command = new NpgsqlCommand(
            "UPDATE item SET properties = jsonb_build_object('title', 'Renamed') WHERE id = @item", connection, transaction);
        command.Parameters.AddWithValue("item", item);
        Assert.Equal(1, await command.ExecuteNonQueryAsync(Cancellation));
    }

    private async Task<List<long>> RevisionsAsync(Guid[] items)
    {
        await using var connection = await fixture.OpenMigratorConnectionAsync();
        var revisions = new List<long>();
        foreach (var item in items)
        {
            await using var command = new NpgsqlCommand("SELECT seq FROM workspace_sync_item_revision WHERE item_id = @item", connection);
            command.Parameters.AddWithValue("item", item);
            revisions.Add((long)(await command.ExecuteScalarAsync(Cancellation))!);
        }
        return revisions;
    }
}
