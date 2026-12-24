using System.Text.Json.Nodes;
using Microsoft.AspNetCore.Http.HttpResults;
using Microsoft.AspNetCore.Mvc;
using Nix.Domain.Items;
using Nix.Features.Views;
using Nix.Messaging;

namespace Nix.Features.Properties;

internal sealed record StructureChangeRequest(
    SetSchemaRequest? BaseSchema = null,
    SetSchemaRequest? Schema = null,
    SetViewsRequest? Views = null,
    IReadOnlyList<FieldChoiceChange>? Choices = null,
    JsonObject? Fills = null,
    bool Apply = false,
    string? ExpectedPreview = null,
    string? UndoToken = null);

internal sealed record StructureChangeResponse(
    string Version,
    IReadOnlyList<StructureImpactRow> Items,
    bool Truncated,
    IReadOnlyList<string> Issues,
    string? UndoToken);

internal sealed record StructureImpactRow(
    Guid Id,
    Guid? ParentId,
    string Title,
    int Depth,
    JsonObject Before,
    JsonObject After,
    IReadOnlyList<string> Issues);

// Never accept inverse values directly from a caller. A protected receipt binds the original
// definitions and only the touched values to this item, tenant, workspace and principal.
internal sealed record StructureUndo(
    string Guard,
    string? OriginalSchema,
    string? OriginalViews,
    Dictionary<Guid, JsonObject> Patches,
    string[] Keys,
    DateTimeOffset Expires);

internal sealed record ChangeItemStructure(ItemId ItemId, StructureChangeRequest Request)
    : ICommand<StructureChangeResponse>;

internal static class ChangeItemStructureEndpoint
{
    internal static async Task<Results<Ok<StructureChangeResponse>, ProblemHttpResult>> Handle(
        Guid itemId,
        StructureChangeRequest request,
        HttpContext httpContext,
        [FromServices] NixDispatcher dispatcher)
    {
        httpContext.Response.Headers.CacheControl = "no-store";
        var result = await dispatcher.SendAsync<ChangeItemStructure, StructureChangeResponse>(
            new ChangeItemStructure(ItemId.From(itemId), request),
            httpContext.RequestAborted).ConfigureAwait(false);
        return result.Match<Results<Ok<StructureChangeResponse>, ProblemHttpResult>>(
            response => TypedResults.Ok(response),
            error => TypedResults.Problem(StructureEndpoints.Problem(httpContext, error)));
    }
}
