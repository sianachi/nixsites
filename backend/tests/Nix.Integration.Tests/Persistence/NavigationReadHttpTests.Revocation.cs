using System.Net;
using Microsoft.Extensions.DependencyInjection;
using Nix.Abstractions;
using Nix.Domain.Tenancy;
using Nix.Integration.Tests.Harness;

namespace Nix.Integration.Tests.Persistence;

public sealed partial class NavigationReadHttpTests
{
    // Deterministically lose the membership after assembling the response.
    private sealed class Revoked : IWorkspaceReadValidation
    {
        public ValueTask<bool> RecheckAsync(WorkspaceId? workspace, CancellationToken cancellationToken) =>
            ValueTask.FromResult(false);
    }

    [Fact]
    public async Task AGrantLostDuringAnAggregateReadDiscardsTheResponse()
    {
        await using var host = SiteHttpHost.Create(fixture, services: services =>
            services.AddScoped<IWorkspaceReadValidation>(_ => new Revoked()));
        var session = await host.InteractiveTokenAsync(TestTenants.AlphaContext);
        foreach (var path in new[] { $"{Item}/open", $"{Item}/path", $"{Workspace}/open", "/api/v1/me/bootstrap", $"{Workspace}/my-day?date=2026-06-01&timeZone=UTC&widgets=tasks" })
        {
            using var denied = await host.SendAsync(HttpMethod.Get, path, session);
            Assert.Equal(HttpStatusCode.NotFound, denied.StatusCode);
            Assert.DoesNotContain("workspaceId", await denied.Content.ReadAsStringAsync(Cancellation), StringComparison.Ordinal);
        }
    }
}
