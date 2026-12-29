using Nix;
using Nix.Authentication;
using Nix.Features.Health;
using Nix.Features.Internal;
using Nix.Features.Notifications;
using Nix.Features.PetRuns;
using Nix.Features.Pets;
using Nix.Features.Sites;
using Nix.Hosting;
using Nix.Http;
using Nix.Persistence;
using Nix.Persistence.Notifications;
using Nix.Persistence.ObjectStorage;
using Nix.Workers;

const string nixConnectionStringName = "Nix";

var builder = WebApplication.CreateBuilder(args);
var web = WebListener.Configure(builder);

builder.Services.AddApiJson();
builder.AddApiServices();
builder.ConfigureApiHttp();
builder.AddApiRateLimits();

// Validate cookie isolation for published sites before accepting requests.
SiteOptions.Bind(builder.Configuration).AssertValid(
    Uri.TryCreate(builder.Configuration["Nix:Bff:PublicOrigin"], UriKind.Absolute, out var appOrigin) ? appOrigin.Host : null,
    builder.Environment.IsDevelopment());
builder.Services.AddHttpContextAccessor();
builder.Services.AddSingleton<Nix.Features.PetWeb.PetWebReader>();

// Contract generation and endpoint tests start this host without Postgres.
var nixConnectionString = builder.Configuration.GetConnectionString(nixConnectionStringName);
var persistenceConfigured = !string.IsNullOrWhiteSpace(nixConnectionString);
if (persistenceConfigured)
{
    builder.Services.AddNixPersistence(new Nix.Persistence.NixPersistenceOptions
    {
        ConnectionString = nixConnectionString!,
        SchedulingEnabled = builder.Configuration.GetValue("Nix:Scheduling:Enabled", true),
    });
    builder.Services.AddNixWorkers(builder.Configuration);
    builder.Services.AddSessionServices();
    builder.Services.AddSingleton<BrowserChangeSignals>();
    builder.Services.AddSingleton<Nix.Abstractions.IChangeWakeups>(static services => services.GetRequiredService<BrowserChangeSignals>());
    builder.Services.AddHostedService(static services => services.GetRequiredService<BrowserChangeSignals>());
    builder.Services.AddSingleton<BrowserChangeCommit>();
}

builder.Services.AddNixOpenApi();
var app = builder.Build();

if (!persistenceConfigured)
{
    ApiLog.PersistenceNotConfigured(app.Logger, nixConnectionStringName);
}
else
{
    Nix.Features.CalendarSync.CalendarSyncServiceCollectionExtensions.LogCalendarProviders(app.Services, app.Logger);
}

// Resolve the client address before any limit uses it. A standalone listener uses its socket peer.
if (web is null || web.BehindProxy)
{
    app.UseForwardedHeaders();
}

// Signed transfers stay outside status pages, tenant transactions and finite response buffers.
app.UseExceptionHandler();
web?.UsePublicListener(app);
app.UseLocalObjectTransfers();
app.UseStatusCodePages();

// WebApplication has matched the route, so both limits see its metadata before body binding.
app.UseMiddleware<RequestBodyLimitMiddleware>();
app.UseRateLimiter();

if (app.Environment.IsDevelopment())
{
    app.MapOpenApi();
}

app.MapHealthEndpoints();
if (persistenceConfigured)
{
    // Browser sessions and CLI login establish credentials before the caller can present a bearer.
    app.MapSignInRoutes();

    app.UseWhen(
        static context => context.GetEndpoint()?.Metadata.GetMetadata<BrowserChangeEndpoint>() is not null,
        static branch => branch.UseMiddleware<BrowserChangeStreamMiddleware>());

    // Health and OAuth bootstrap are anonymous. Consent still requires a tenant transaction.
    app.UseWhen(
        static context =>
            context.Request.Path.StartsWithSegments("/api/v1", StringComparison.OrdinalIgnoreCase)
            && !context.Request.Path.StartsWithSegments("/api/v1/health", StringComparison.OrdinalIgnoreCase)
            && !context.Request.Path.StartsWithSegments("/api/v1/oauth/register", StringComparison.OrdinalIgnoreCase)
            && !context.Request.Path.StartsWithSegments("/api/v1/oauth/token", StringComparison.OrdinalIgnoreCase),
        static branch => branch.UseMiddleware<NixUnitOfWorkMiddleware>());
}

// The service secret is required even on a host without persistence.
app.UseWhen(
    static context => context.Request.Path.StartsWithSegments("/internal", StringComparison.OrdinalIgnoreCase),
    branch =>
    {
        branch.UseMiddleware<InternalBoundaryMiddleware>();
        if (persistenceConfigured)
        {
            // Only the live lease can supply a worker's tenant and principal.
            branch.UseWhen(
                static context => context.Request.Path.StartsWithSegments("/internal/worker-executions", StringComparison.OrdinalIgnoreCase),
                static executionBranch =>
                {
                    executionBranch.UseMiddleware<WorkerExecutionMiddleware>();
                    executionBranch.UseMiddleware<InternalWriteRateLimitMiddleware>();
                });

            // Service callbacks and lease-bound executions must bypass the forwarded-user branch.
            branch.UseWhen(
                static context =>
                    !context.Request.Path.StartsWithSegments("/internal/conversations", StringComparison.OrdinalIgnoreCase)
                    && !context.Request.Path.StartsWithSegments("/internal/public-links", StringComparison.OrdinalIgnoreCase)
                    && !context.Request.Path.StartsWithSegments("/internal/worker-dispatch", StringComparison.OrdinalIgnoreCase)
                    && !context.Request.Path.Equals("/internal/pets/sharing/validate", StringComparison.OrdinalIgnoreCase)
                    && !context.Request.Path.Equals("/internal/pets/usage", StringComparison.OrdinalIgnoreCase)
                    && !PetCallEndpoint.IsReceipt(context.Request)
                    && !PetPlanDispatchEndpoints.IsServiceCallback(context.Request)
                    && !context.Request.Path.StartsWithSegments("/internal/worker-executions", StringComparison.OrdinalIgnoreCase),
                static tenantBranch =>
                {
                    tenantBranch.UseMiddleware<NixUnitOfWorkMiddleware>();
                    tenantBranch.UseMiddleware<InternalWriteRateLimitMiddleware>();
                });
        }
    });

if (string.IsNullOrWhiteSpace(app.Configuration[InternalBoundaryMiddleware.SecretConfigurationKey]))
{
    ApiLog.InternalSurfaceDisabled(app.Logger, InternalBoundaryMiddleware.SecretConfigurationKey);
}

app.MapWorkspaceAndFileRoutes();
app.MapAccountAndAdminRoutes();
app.MapInternalEndpoints();
app.MapCollaborationRoutes();
app.MapCalendarAndQueryRoutes();
app.MapMessagingAndSkillRoutes();
app.MapAccessAndPublishingRoutes();
app.MapDocumentRoutes();

app.Run();

/// <summary>Public entry-point marker so integration tests can host the application.</summary>
#pragma warning disable CA1515 // Justification: WebApplicationFactory<Program> requires the entry point to be public for test hosting.
public partial class Program;
#pragma warning restore CA1515
