using System.Globalization;
using System.Text.Json;
using Microsoft.AspNetCore.Mvc;
using Nix.Abstractions;
using Nix.Authentication;
using Nix.Domain.Items;
using Nix.Domain.Sites;
using Nix.Http;
using static Nix.Features.Sites.SiteWorkerServices;

namespace Nix.Features.Sites.Worker;

/// <summary>Reads the queued manifest and grants access to the bodies and files it can include.</summary>
internal static class SiteBuildSourceEndpoints
{
    private const int PageLimit = 200;

    internal static async Task<IResult> GetManifest(
        Guid jobId, HttpContext context, [FromServices] SiteWorkerServices services)
    {
        var scope = await services.BuildAsync(jobId, context, SiteRules.QueuedBuild).ConfigureAwait(false);
        return scope.Refusal ?? TypedResults.Content(scope.Build!.Header, "application/json");
    }

    internal static async Task<IResult> GetPages(
        Guid jobId, int? after, int? limit, HttpContext context, [FromServices] SiteWorkerServices services)
    {
        var scope = await services.BuildAsync(jobId, context, SiteRules.QueuedBuild).ConfigureAwait(false);
        if (scope.Refusal is not null)
        {
            return scope.Refusal;
        }

        var take = Math.Clamp(limit ?? 100, 1, PageLimit);
        var rows = await services.Sites.ListBuildPagesAsync(scope.Build!.Id, Math.Max(after ?? -1, -1), take + 1, context.RequestAborted)
            .ConfigureAwait(false);
        var page = rows.Take(take).Select(ToWorkerPage).ToArray();
        return TypedResults.Ok(new SiteWorkerPageList(page, rows.Count > take ? page[^1].Ordinal : null));
    }

    internal static async Task<IResult> GetBody(
        Guid jobId, Guid itemId, HttpContext context, [FromServices] SiteWorkerServices services)
    {
        var scope = await services.BuildAsync(jobId, context, SiteRules.QueuedBuild).ConfigureAwait(false);
        if (scope.Refusal is not null)
        {
            return scope.Refusal;
        }

        var page = await services.Sites.FindBuildPageAsync(scope.Build!.Id, ItemId.From(itemId), context.RequestAborted).ConfigureAwait(false);
        if (page is null || page.DocId is null || page.ContentSeq is null)
        {
            return Problem(context, 404, "sites.body_unavailable", "The page is not in the manifest or has no body.");
        }

        if (!services.Tokens.IsConfigured || !CollaborationEndpoint.TryGetBaseUri(services.Configuration, out var collaboration))
        {
            return Problem(context, 503, SiteErrors.NotConfiguredCode, "Bodies cannot be read on this deployment.");
        }

        // Pinned to the content position the manifest recorded, so a body edited after the
        // publish request is not part of this build.
        var source = new Uri(
            collaboration,
            $"documents/{itemId:D}/bundles?scope=item&atSeq={page.ContentSeq.Value.ToString(CultureInfo.InvariantCulture)}");
        var bearer = services.Tokens.MintWorkerExecution(
            scope.Context.PrincipalId,
            scope.Context.TenantId,
            jobId,
            itemId,
            scope.Site!.WorkspaceId.Value,
            "item",
            scope.Execution!);
        return TypedResults.Ok(new SiteWorkerBody(
            source, bearer, services.Clock.GetUtcNow().Add(SelfIssuedTokenService.WorkerExecutionLifetime)));
    }

    internal static async Task<IResult> GetFile(
        Guid jobId, Guid fileItemId, Guid? source, HttpContext context, [FromServices] SiteWorkerServices services)
    {
        var scope = await services.BuildAsync(jobId, context, SiteRules.QueuedBuild).ConfigureAwait(false);
        if (scope.Refusal is not null)
        {
            return scope.Refusal;
        }

        if (source is null || source == Guid.Empty)
        {
            return Problem(context, 422, SiteErrors.InvalidCode, "Name the page that references the file with ?source=.");
        }

        // Core cannot parse a current body, so the worker reports what it found and Core
        // validates it: the page must be in the manifest, and the image must pass the same rules a
        // property image does. The row is what lets the sealed manifest stay complete.
        if (await services.Sites.FindBuildPageAsync(scope.Build!.Id, ItemId.From(source.Value), context.RequestAborted).ConfigureAwait(false) is null)
        {
            return Problem(context, 409, "sites.source_not_in_manifest", "The page that references this file is not part of the build.");
        }

        // Judged as of the manifest's instant, under the same exclusions and dated collections.
        var candidate = await services.Sites.FindFileAsync(scope.Site!, ItemId.From(fileItemId), scope.Build!.CreatedAt, context.RequestAborted).ConfigureAwait(false);
        if (candidate is null
            // The build is the owner's explicit publication and runs under an execution token, which
            // never holds a workspace unlock: membership is what is checked here, not the password.
            || await services.Membership.RoleIgnoringLockAsync(scope.Site!.WorkspaceId, context.RequestAborted).ConfigureAwait(false) is null
            || !services.Storage.IsConfigured)
        {
            return Problem(context, 404, "sites.file_unavailable", "The image is not available to this site.");
        }

        var recorded = await services.Sites
            .RecordFileAsync(scope.Build, ItemId.From(source.Value), candidate, services.Clock.GetUtcNow(), context.RequestAborted)
            .ConfigureAwait(false);
        if (recorded == SiteFileRecording.BuildClosed)
        {
            return Problem(context, 409, "sites.build_closed", "The build no longer accepts files.");
        }

        var capability = services.Storage.Get(candidate.ObjectKey);
        return TypedResults.Ok(new SiteWorkerFile(
            candidate.FileItemId.Value,
            candidate.FileVersionId,
            candidate.Sha256,
            candidate.MediaType,
            candidate.ByteLength,
            candidate.FileName,
            capability.Url,
            capability.ExpiresAt));
    }

    private static SiteWorkerPage ToWorkerPage(SiteBuildPage row) => new(
        row.Ordinal,
        row.ItemId.Value,
        row.ParentItemId?.Value,
        row.Path,
        row.Title,
        row.Type,
        row.Seq.ToString(CultureInfo.InvariantCulture),
        row.ItemCreatedAt,
        row.ItemUpdatedAt,
        Element(row.Properties),
        row.Schema is null ? null : Element(row.Schema),
        row.Views is null ? null : Element(row.Views),
        row.Chart is null ? null : Element(row.Chart),
        row.DocId is { } docId && row.ContentSeq is { } seq ? new SiteContentPosition(docId, seq) : null,
        row.DatedCollectionId?.Value,
        row.PublishedAt,
        JsonSerializer.Deserialize(row.PropertyFiles, SitesJsonContext.Default.SitePropertyFileArray) ?? []);

    private static JsonElement Element(string json)
    {
        using var document = JsonDocument.Parse(json);
        return document.RootElement.Clone();
    }
}
