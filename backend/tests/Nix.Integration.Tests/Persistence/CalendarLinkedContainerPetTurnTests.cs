using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Storage;
using Nix.Abstractions;
using Nix.Abstractions.Calendar;
using Nix.Domain.Items;
using Nix.Domain.Primitives;
using Nix.Domain.Tenancy;
using Nix.Features.Items;
using Nix.Integration.Tests.Harness;
using Nix.Messaging;
using Npgsql;

namespace Nix.Integration.Tests.Persistence;

/// <summary>The containers with a calendar linked into them, as a person and as a companion's turn read them.</summary>
[Collection(PostgresCollectionDefinition.Name)]
public sealed class CalendarLinkedContainerPetTurnTests(NixPostgresFixture fixture) : IAsyncLifetime
{
    private static readonly Guid Credential = new("6c8f1d00-4444-4444-8444-6c8f1d000001");
    private static CancellationToken Cancellation => TestContext.Current.CancellationToken;

    public async ValueTask InitializeAsync()
    {
        await fixture.ResetAsync();
        await M0SchemaSeed.SeedBothTenantsAsync(fixture);
        var open = await CreateAsync("Open calendar", null);
        var secret = await CreateAsync("Secret calendar", null);
        var under = await CreateAsync("Under secret", secret);
        await ExecAsync($"UPDATE item SET managed_by = 'calendar', no_delete = true WHERE id IN ('{open}', '{secret}', '{under}')");
        await ExecAsync($"UPDATE item SET settings = '{{\"withholdFromPets\":true}}'::jsonb WHERE id = '{secret}'");
    }

    public ValueTask DisposeAsync() => ValueTask.CompletedTask;

    [Fact]
    public async Task A_companion_turn_does_not_see_a_linked_container_withheld_from_companions_or_under_one()
    {
        Assert.Equal(["Open calendar", "Secret calendar", "Under secret"], (await TitlesAsync(petTurn: false)).Order(StringComparer.Ordinal));
        Assert.Equal(["Open calendar"], await TitlesAsync(petTurn: true));
    }

    private async Task<string[]> TitlesAsync(bool petTurn)
    {
        var work = await BeginAsync();
        await using (work.ConfigureAwait(false))
        {
            if (petTurn)
            {
                work.Resolve<AccessTokenSessionContext>().SetPetTurn(mayWrite: false, mayAdminister: false);
            }

            var containers = await work.Resolve<ICalendarSyncStore>()
                .ListLinkedContainersAsync(WorkspaceId.From(M0SchemaSeed.Alpha.WorkspaceId), Cancellation);
            return [.. containers.Select(item => ItemProperties.ReadTitle(item.Properties) ?? string.Empty)];
        }
    }

    private async Task<ItemId> CreateAsync(string title, ItemId? parent)
    {
        var work = await BeginAsync();
        await using (work.ConfigureAwait(false))
        {
            var created = await work.Resolve<NixDispatcher>().SendAsync<CreateItem, Item>(
                new CreateItem(WorkspaceId.From(M0SchemaSeed.Alpha.WorkspaceId), "note", title, parent, null), Cancellation);
            Assert.True(created.IsSuccess, created.IsFailure ? created.Error.Message : string.Empty);
            await work.CommitAsync(Cancellation);
            return created.Value.Id;
        }
    }

    private async Task ExecAsync(string statement)
    {
        var work = await BeginAsync();
        await using (work.ConfigureAwait(false))
        {
            await RawSql.ExecuteAsync(
                (NpgsqlConnection)work.DbContext.Database.GetDbConnection(),
                (NpgsqlTransaction)work.Transaction.GetDbTransaction(),
                statement);
            await work.CommitAsync(Cancellation);
        }
    }

    private async Task<NixUnitOfWork> BeginAsync()
    {
        var work = await fixture.Application.BeginUnitOfWorkAsync(TestTenants.AlphaContext, Cancellation);
        work.Resolve<CredentialSessionContext>().Set(Credential);
        return work;
    }
}
