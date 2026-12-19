using System.Text.Json;
using Microsoft.AspNetCore.Mvc;
using Nix.Abstractions.Workers;
using static Nix.Features.Sites.SiteWorkerServices;

namespace Nix.Features.Sites.Worker;

/// <summary>Grants deletion of objects owned by the current purge and records its progress.</summary>
internal static class SitePurgeEndpoints
{
    private const int PurgeLimit = 500;

    internal static async Task<IResult> GetPurgeObjects(
        Guid jobId, string? after, int? limit, HttpContext context, [FromServices] SiteWorkerServices services)
    {
        var scope = await services.JobAsync(jobId, context, SiteJobKinds.Purge).ConfigureAwait(false);
        if (scope.Refusal is not null)
        {
            return scope.Refusal;
        }

        if (!TryPurgeId(scope.Job!, out var purgeId) || !services.Signer.IsConfigured)
        {
            return Problem(context, 409, RefusedCode, "The purge job is malformed.");
        }

        var take = Math.Clamp(limit ?? 200, 1, PurgeLimit);
        var keys = await services.Sites.ListPurgeObjectsAsync(purgeId, after, take, context.RequestAborted).ConfigureAwait(false);
        var objects = keys.Select(key =>
        {
            var capability = services.Signer.Delete(key);
            return new SitePurgeTarget(key, capability.Url, capability.ExpiresAt);
        }).ToArray();
        return TypedResults.Ok(new SitePurgeObjectsResponse(objects, keys.Count == take ? keys[^1] : null));
    }

    internal static async Task<IResult> PostPurgeDeleted(
        Guid jobId, SitePurgeDeletedRequest request, HttpContext context, [FromServices] SiteWorkerServices services)
    {
        var scope = await services.JobAsync(jobId, context, SiteJobKinds.Purge).ConfigureAwait(false);
        if (scope.Refusal is not null)
        {
            return scope.Refusal;
        }

        if (!TryPurgeId(scope.Job!, out var purgeId))
        {
            return Problem(context, 409, RefusedCode, "The purge job is malformed.");
        }

        if (request?.Keys is not { Count: > 0 and <= PurgeLimit } keys
            || keys.Any(key => string.IsNullOrEmpty(key) || key.Length > 700 || !key.StartsWith("sites/", StringComparison.Ordinal)))
        {
            return Problem(context, 422, SiteErrors.InvalidCode, "Send 1 to 500 site object keys.");
        }

        var removed = await services.Sites.MarkPurgedAsync(purgeId, keys, context.RequestAborted).ConfigureAwait(false);
        return TypedResults.Ok(new SitePurgeDeletedResponse(removed));
    }

    private static bool TryPurgeId(WorkerJobRecord job, out Guid purgeId)
    {
        purgeId = Guid.Empty;
        try
        {
            var payload = JsonSerializer.Deserialize(job.Payload, SitesJsonContext.Default.SitePurgeJobPayload);
            if (payload is null || payload.PurgeId == Guid.Empty)
            {
                return false;
            }

            purgeId = payload.PurgeId;
            return true;
        }
        catch (JsonException)
        {
            return false;
        }
    }
}
