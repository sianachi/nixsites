using Microsoft.AspNetCore.Mvc;
using Nix.Domain.Sites;
using Nix.Persistence.ObjectStorage;
using static Nix.Features.Sites.SiteWorkerServices;

namespace Nix.Features.Sites.Worker;

/// <summary>Records the build's objects and signs create-only uploads for their exact keys, sizes and digests.</summary>
internal static class SiteBuildUploadEndpoint
{
    internal static async Task<IResult> PostUploads(
        Guid jobId, SiteUploadRequest request, HttpContext context, [FromServices] SiteWorkerServices services)
    {
        var scope = await services.BuildAsync(jobId, context, SiteRules.QueuedBuild).ConfigureAwait(false);
        if (scope.Refusal is not null)
        {
            return scope.Refusal;
        }

        var entries = request?.Entries;
        if (entries is null || entries.Count is 0 or > SiteRules.MaximumUploadBatch || !services.Signer.IsConfigured)
        {
            return Problem(context, 422, SiteErrors.InvalidCode, "Send 1 to 100 entries.");
        }

        var build = scope.Build!;
        var recorded = (await services.Sites.ListObjectsAsync(build.Id, context.RequestAborted).ConfigureAwait(false))
            .ToDictionary(row => row.Key, StringComparer.Ordinal);
        var count = recorded.Count;
        var bytes = recorded.Values.Sum(row => row.ByteLength);
        var targets = new List<SiteUploadTarget>(entries.Count);
        var now = services.Clock.GetUtcNow();
        foreach (var entry in entries)
        {
            if (!TryKey(scope.Site!.Id, build.Id, entry, out var key))
            {
                return Problem(context, 422, SiteErrors.InvalidCode, "An upload entry has an invalid path, kind, size, digest or media type.");
            }

            if (recorded.TryGetValue(key, out var existing))
            {
                if (existing.Sha256 != entry.Sha256 || existing.ByteLength != entry.ByteLength)
                {
                    return Problem(context, 409, "sites.object_conflict", "That path was already recorded with different content.");
                }
            }
            else
            {
                count++;
                bytes += entry.ByteLength;
                if (count > SiteRules.MaximumObjects || bytes > SiteRules.MaximumBuildBytes)
                {
                    return Problem(context, 422, "sites.build_too_large", "The build exceeds 20,000 objects or 2 GiB.");
                }

                var row = new SiteBuildObject
                {
                    TenantId = scope.Context.TenantId,
                    BuildId = build.Id,
                    Key = key,
                    Sha256 = entry.Sha256,
                    ByteLength = entry.ByteLength,
                    Kind = entry.Kind,
                    CreatedAt = now,
                };
                recorded[key] = row;
                services.Sites.AddObject(row);
            }

            var capability = services.Signer.PutImmutableVerified(key, entry.ByteLength, entry.Sha256);
            targets.Add(new SiteUploadTarget(entry.Path, key, capability.Url, capability.ExpiresAt));
        }

        // An image a retired build still lists may be mid-delete; writing it now could be undone by
        // that purge after this build relies on it. The worker retries once the purge has drained.
        var assets = targets.Select(target => target.Key).Where(key => recorded[key].Kind == SiteRules.AssetObject).ToArray();
        if (await services.Sites.IsAnyAssetPurgingAsync(assets, context.RequestAborted).ConfigureAwait(false))
        {
            return Problem(context, 409, "sites.asset_purging", "An image is being deleted by an earlier purge. Retry after it finishes.");
        }

        await services.Sites.SaveAsync(context.RequestAborted).ConfigureAwait(false);
        return TypedResults.Ok(new SiteUploadResponse(targets));
    }

    /// <summary>
    /// Build files have relative paths beneath this build's prefix. Assets use a content digest
    /// beneath the site's asset prefix so builds can share images, diagrams, videos and downloads.
    /// </summary>
    private static bool TryKey(Guid siteId, Guid buildId, SiteUploadEntry? entry, out string key)
    {
        key = string.Empty;
        if (entry is null
            || entry.Path is not { Length: > 0 and <= 400 }
            || entry.ByteLength is < 0 or > SiteRules.MaximumObjectBytes
            || !SiteRules.IsSha256(entry.Sha256)
            || entry.MediaType is null)
        {
            return false;
        }

        var dot = entry.Path.LastIndexOf('.');
        if (dot < 0 || dot == entry.Path.Length - 1)
        {
            return false;
        }

        var extension = entry.Path[(dot + 1)..];
        if (MediaTypeFor(extension) != entry.MediaType)
        {
            return false;
        }

        try
        {
            if (entry.Kind == SiteRules.AssetObject)
            {
                if (extension is not ("png" or "jpg" or "webp" or "svg" or "pdf" or "txt" or "csv" or "mp4" or "webm")
                    || entry.Path != entry.Sha256 + "." + extension
                    || entry.ByteLength > extension switch
                    {
                        "svg" => SiteRules.MaximumDiagramBytes,
                        "pdf" or "txt" or "csv" => SiteRules.MaximumDownloadBytes,
                        "mp4" or "webm" => SiteRules.MaximumVideoBytes,
                        _ => SiteRules.MaximumImageBytes,
                    })
                {
                    return false;
                }

                key = ObjectStorageKeys.SiteAsset(siteId, entry.Sha256, extension);
                return true;
            }

            if (entry.Kind != SiteRules.BuildObject)
            {
                return false;
            }

            key = ObjectStorageKeys.SiteBuild(siteId, buildId, entry.Path);
            return true;
        }
        catch (ArgumentException)
        {
            return false;
        }
    }

    /// <summary>The fixed media type of each extension a site may contain.</summary>
    private static string? MediaTypeFor(string extension) => extension switch
    {
        "html" => "text/html",
        "css" => "text/css",
        "js" => "text/javascript",
        "json" => "application/json",
        "xml" => "application/xml",
        "txt" => "text/plain",
        "png" => "image/png",
        "jpg" => "image/jpeg",
        "webp" => "image/webp",
        "svg" => "image/svg+xml",
        "woff2" => "font/woff2",
        "pdf" => "application/pdf",
        "csv" => "text/csv",
        "mp4" => "video/mp4",
        "webm" => "video/webm",
        _ => null,
    };
}
