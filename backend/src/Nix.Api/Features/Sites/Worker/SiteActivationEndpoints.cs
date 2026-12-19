using System.Text.Json;
using Microsoft.AspNetCore.Mvc;
using Nix.Abstractions;
using Nix.Domain.Sites;
using Nix.Persistence.ObjectStorage;
using static Nix.Features.Sites.SiteWorkerServices;

namespace Nix.Features.Sites.Worker;

/// <summary>Seals a build, signs the planned host manifests and applies the change once the worker confirms it.</summary>
internal static class SiteActivationEndpoints
{
    internal static async Task<IResult> PostSeal(
        Guid jobId, SiteSealRequest request, HttpContext context, [FromServices] SiteWorkerServices services)
    {
        var scope = await services.BuildAsync(jobId, context, SiteRules.QueuedBuild, SiteRules.SealedBuild).ConfigureAwait(false);
        if (scope.Refusal is not null)
        {
            return scope.Refusal;
        }

        var build = scope.Build!;
        var site = scope.Site!;
        if (build.Status == SiteRules.SealedBuild)
        {
            // A retried seal: the host manifests were fixed the first time, so hand out the same
            // bytes with fresh capabilities.
            var stored = await services.Sites.FindActivationByJobAsync(jobId, context.RequestAborted).ConfigureAwait(false);
            return stored is null
                ? Problem(context, 409, RefusedCode, "The sealed build has no activation.")
                : TypedResults.Ok(new SiteSealResponse(Writes(services, stored)));
        }

        if (request is null
            || request.FileCount is < 1 or > SiteRules.MaximumObjects
            || request.TotalBytes is < 0 or > SiteRules.MaximumBuildBytes
            || !SiteRules.IsSha256(request.BuildIndexSha256)
            || request.Loss is null
            || request.Loss.Count > SiteRules.MaximumLossEntries
            || request.Loss.Any(entry => string.IsNullOrWhiteSpace(entry) || entry.Length > 500 || entry.Any(char.IsControl)))
        {
            return Problem(context, 422, SiteErrors.InvalidCode, "The seal request is malformed.");
        }

        var objects = await services.Sites.ListObjectsAsync(build.Id, context.RequestAborted).ConfigureAwait(false);
        var prefix = ObjectStorageKeys.SiteBuildPrefix(site.Id, build.Id);
        var index = objects.SingleOrDefault(row => row.Key == prefix + "_nix/build.json");
        if (objects.Count != request.FileCount
            || objects.Sum(row => row.ByteLength) != request.TotalBytes
            || objects.All(row => row.Key != prefix + "index.html")
            || index is null
            || index.Sha256 != request.BuildIndexSha256)
        {
            return Problem(context, 422, "sites.seal_mismatch", "The recorded objects do not match the seal.");
        }

        var now = services.Clock.GetUtcNow();
        var hostnames = await services.Sites.ListHostnamesAsync([site.Id], context.RequestAborted).ConfigureAwait(false);
        var generation = await services.Sites.NextGenerationAsync(site.Id, context.RequestAborted).ConfigureAwait(false);
        var ops = SiteHostManifests.Puts(site, build.Id, hostnames, generation, now, services.Options.PublicUrl);
        build.Status = SiteRules.SealedBuild;
        build.SealedAt = now;
        build.FileCount = objects.Count;
        build.TotalBytes = request.TotalBytes;
        build.BuildIndexSha256 = request.BuildIndexSha256;
        var queuedLoss = JsonSerializer.Deserialize(build.Loss, SitesJsonContext.Default.StringArray) ?? [];
        build.Loss = JsonSerializer.Serialize(MergeLosses(queuedLoss, request.Loss), SitesJsonContext.Default.StringArray);
        var activation = new SiteActivation
        {
            TenantId = build.TenantId,
            Id = Guid.CreateVersion7(),
            SiteId = site.Id,
            JobId = jobId,
            BuildId = build.Id,
            Reason = SiteRules.PublishActivation,
            Generation = generation,
            Ops = JsonSerializer.Serialize(ops.ToArray(), SitesJsonContext.Default.SiteActivationOpRecordArray),
            CreatedAt = now,
        };
        services.Sites.AddActivation(activation);
        return await services.Sites.TrySaveActivationAsync(context.RequestAborted).ConfigureAwait(false)
            ? TypedResults.Ok(new SiteSealResponse(Writes(services, activation)))
            : Problem(context, 409, SiteErrors.BuildInProgressCode, "Another change of what is live took this generation. Retry the seal.");
    }

    private static string[] MergeLosses(string[] queued, IReadOnlyList<string> reported)
    {
        var total = queued.Length + reported.Count;
        var merged = queued.Concat(reported).Take(SiteRules.MaximumLossEntries).ToList();
        if (total > merged.Count)
        {
            merged[^1] = $"omitted: {total - merged.Count + 1} publishing notes were not listed.";
        }

        return [.. merged];
    }

    internal static async Task<IResult> PostActivated(
        Guid jobId, HttpContext context, [FromServices] SiteWorkerServices services)
    {
        var scope = await services.BuildAsync(jobId, context, SiteRules.SealedBuild, SiteRules.LiveBuild).ConfigureAwait(false);
        if (scope.Refusal is not null)
        {
            return scope.Refusal;
        }

        var build = scope.Build!;
        if (build.Status == SiteRules.LiveBuild)
        {
            return TypedResults.NoContent();
        }

        var activation = await services.Sites.FindActivationByJobAsync(jobId, context.RequestAborted).ConfigureAwait(false);
        if (activation is null || activation.BuildId != build.Id)
        {
            return Problem(context, 409, RefusedCode, "The build has no activation.");
        }

        var now = services.Clock.GetUtcNow();
        var purge = await services.Sites
            .ActivateAsync(scope.Site!, build, activation, services.Options.BuildsRetained, now, context.RequestAborted)
            .ConfigureAwait(false);
        if (purge is { } purgeId)
        {
            await QueuePurgeAsync(services, scope.Context, scope.Site!, purgeId, context.RequestAborted).ConfigureAwait(false);
        }

        return TypedResults.NoContent();
    }

    internal static async Task<IResult> GetActivation(
        Guid jobId, HttpContext context, [FromServices] SiteWorkerServices services)
    {
        var scope = await services.JobAsync(jobId, context, SiteJobKinds.Activate).ConfigureAwait(false);
        if (scope.Refusal is not null)
        {
            return scope.Refusal;
        }

        var activation = await services.Sites.FindActivationByJobAsync(jobId, context.RequestAborted).ConfigureAwait(false);
        if (activation is null || activation.AppliedAt is not null || !services.Signer.IsConfigured)
        {
            return Problem(context, 409, RefusedCode, "There is nothing to apply for this job.");
        }

        var ops = JsonSerializer.Deserialize(activation.Ops, SitesJsonContext.Default.SiteActivationOpRecordArray) ?? [];
        return TypedResults.Ok(new SiteActivationResponse(
            activation.Id,
            activation.Reason,
            [.. ops.Select(op => ToOp(services, op))],
            activation.SiteId));
    }

    internal static async Task<IResult> PostApplied(
        Guid jobId, HttpContext context, [FromServices] SiteWorkerServices services)
    {
        var scope = await services.JobAsync(jobId, context, SiteJobKinds.Activate).ConfigureAwait(false);
        if (scope.Refusal is not null)
        {
            return scope.Refusal;
        }

        if (SiteWorkerServices.TryReadActivationSite(scope.Job!) is not { } siteId)
        {
            return Problem(context, 409, RefusedCode, "The activation job is malformed.");
        }

        await services.Sites.LockSiteAsync(siteId, context.RequestAborted).ConfigureAwait(false);
        var activation = await services.Sites.FindActivationByJobAsync(jobId, context.RequestAborted).ConfigureAwait(false);
        if (activation is null || activation.SiteId != siteId)
        {
            return Problem(context, 409, RefusedCode, "There is nothing to apply for this job.");
        }

        if (activation.AppliedAt is not null)
        {
            return TypedResults.NoContent();
        }

        var site = await services.Sites.FindForUpdateAsync(activation.SiteId, context.RequestAborted).ConfigureAwait(false);
        if (site is null)
        {
            return Problem(context, 409, RefusedCode, "The site no longer exists.");
        }

        var now = services.Clock.GetUtcNow();
        if (activation.Reason == SiteRules.RollbackActivation)
        {
            var target = await services.Sites.FindBuildForUpdateAsync(activation.BuildId, context.RequestAborted).ConfigureAwait(false);
            if (target is null || target.Status != SiteRules.SupersededBuild || target.PurgeId is not null || site.Status != SiteRules.PublishedStatus)
            {
                return Problem(context, 409, RefusedCode, "The rollback target is no longer available.");
            }

            await services.Sites.RollBackAsync(site, target, activation, now, context.RequestAborted).ConfigureAwait(false);
        }
        else if (activation.Reason == SiteRules.UnpublishActivation)
        {
            if (await services.Sites.WithdrawAsync(site, activation, now, context.RequestAborted).ConfigureAwait(false) is { } purgeId)
            {
                await QueuePurgeAsync(services, scope.Context, site, purgeId, context.RequestAborted).ConfigureAwait(false);
            }
        }
        else if (activation.Reason == SiteRules.HostnamesActivation)
        {
            // The live build stays; only which hostnames point at it, and how, changed.
            activation.AppliedAt = now;
            await services.Sites.SaveAsync(context.RequestAborted).ConfigureAwait(false);
        }
        else
        {
            return Problem(context, 409, RefusedCode, "A publish activation is applied through the build job.");
        }

        return TypedResults.NoContent();
    }

    private static async ValueTask QueuePurgeAsync(
        SiteWorkerServices services, NixSessionContext context, Site site, Guid purgeId, CancellationToken cancellationToken) =>
        _ = await services.Jobs.CreateAsync(
            context.TenantId,
            context.PrincipalId,
            site.WorkspaceId,
            SiteJobKinds.Purge,
            "site.purge:" + purgeId.ToString("D"),
            JsonSerializer.Serialize(new SitePurgeJobPayload(site.Id, purgeId), SitesJsonContext.Default.SitePurgeJobPayload),
            cancellationToken).ConfigureAwait(false);

    private static IReadOnlyList<SiteHostWrite> Writes(SiteWorkerServices services, SiteActivation activation)
    {
        var ops = JsonSerializer.Deserialize(activation.Ops, SitesJsonContext.Default.SiteActivationOpRecordArray) ?? [];
        return [.. ops.Where(op => op.Op == "put").Select(op =>
        {
            var capability = services.Signer.PutHostManifest(op.Key, op.ByteLength, op.Sha256!);
            return new SiteHostWrite(op.Hostname, op.Key, op.Body!, capability.Url, capability.ExpiresAt);
        })];
    }

    private static SiteActivationOp ToOp(SiteWorkerServices services, SiteActivationOpRecord op)
    {
        var capability = op.Op == "put"
            ? services.Signer.PutHostManifest(op.Key, op.ByteLength, op.Sha256!)
            : services.Signer.DeleteHostManifest(op.Key);
        return new SiteActivationOp(
            op.Op, op.Hostname, op.Key, op.Body, capability.Url, capability.ExpiresAt, op.Op == "put" ? null : services.Signer.ReadHostManifest(op.Key).Url);
    }
}
