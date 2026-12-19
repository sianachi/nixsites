using Nix.Features.Sites.Worker;

namespace Nix.Features.Sites;

/// <summary>Maps the private callbacks for site builds, host changes and object purges.</summary>
/// <remarks>
/// The worker middleware establishes the lease and tenant transaction and fences the job at commit.
/// Each callback checks its job kind through <see cref="SiteWorkerServices"/>. Build callbacks also
/// check the build identity and state. Core chooses the object keys and the exact host manifest
/// contents the worker can write.
/// </remarks>
internal static class SiteWorkerEndpoints
{
    /// <summary>Registers the routes under <c>/internal/worker-executions</c>.</summary>
    internal static void MapWorkerExecutions(IEndpointRouteBuilder group)
    {
        var sites = group.MapGroup("/sites");
        var builds = sites.MapGroup("/builds/{jobId:guid}");
        builds.MapGet(string.Empty, SiteBuildSourceEndpoints.GetManifest);
        builds.MapGet("/pages", SiteBuildSourceEndpoints.GetPages);
        builds.MapGet("/bodies/{itemId:guid}", SiteBuildSourceEndpoints.GetBody);
        builds.MapGet("/files/{fileItemId:guid}", SiteBuildSourceEndpoints.GetFile);

        builds.MapPost("/uploads", SiteBuildUploadEndpoint.PostUploads);
        builds.MapPost("/seal", SiteActivationEndpoints.PostSeal);
        builds.MapPost("/activated", SiteActivationEndpoints.PostActivated);

        sites.MapGet("/activations/{jobId:guid}", SiteActivationEndpoints.GetActivation);
        sites.MapPost("/activations/{jobId:guid}/applied", SiteActivationEndpoints.PostApplied);

        sites.MapGet("/purges/{jobId:guid}/objects", SitePurgeEndpoints.GetPurgeObjects);
        sites.MapPost("/purges/{jobId:guid}/objects/deleted", SitePurgeEndpoints.PostPurgeDeleted);
    }
}
