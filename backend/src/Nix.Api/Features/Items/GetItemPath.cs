using System.Globalization;
using Microsoft.AspNetCore.Http.HttpResults;
using Microsoft.AspNetCore.Mvc;
using Nix.Abstractions;
using Nix.Domain.Items;
using Nix.Domain.Primitives;
using Nix.Messaging;
using Nix.Persistence.Items;

namespace Nix.Features.Items;

internal sealed record GetItemPath(ItemId ItemId, string? Cursor) : IQuery<Result<ItemPathResponse>>;

internal sealed record ItemPathNode(
    Guid Id, Guid? ParentId, string Title, string Type, string? DefaultViewKind, bool HasChildren, long Seq,
    string LifecycleState, bool NoDelete, bool NoChildren, bool Collaboration, string? ManagedBy, bool? HideChildren);
internal sealed record ItemPathResponse(
    Guid WorkspaceId, IReadOnlyList<ItemPathNode> Path, bool Truncated, IReadOnlyList<ItemPathNode> Siblings, string? NextCursor);

[System.Diagnostics.CodeAnalysis.SuppressMessage("Performance", "CA1812", Justification = "Created by scoped dependency injection.")]
internal sealed class GetItemPathHandler(NixDispatcher dispatcher, IItemTree tree, NavigationTree navigation,
    IWorkspaceReadValidation validation)
    : IQueryHandler<GetItemPath, Result<ItemPathResponse>>
{
    private const int MaxPath = 32;
    private const int PageSize = 400;

    public async ValueTask<Result<ItemPathResponse>> HandleAsync(GetItemPath query, CancellationToken cancellationToken)
    {
        // GetItem checks the whole visible ancestor path, including the current
        // credential's grant. The target itself may be closed. Only its row is shown.
        var selected = await dispatcher.QueryAsync<GetItem, Result<Item>>(
            new GetItem(query.ItemId), cancellationToken).ConfigureAwait(false);
        if (selected.IsFailure)
        {
            return Result.Failure<ItemPathResponse>(selected.Error);
        }

        var target = selected.Value;
        var chain = await navigation.PathAsync(target, MaxPath, cancellationToken).ConfigureAwait(false);
        if (chain is null)
        {
            return Missing();
        }

        var parents = chain.Skip(1).Select(row => row.Id.Value).ToArray();
        var after = long.MinValue;
        if (query.Cursor is { } cursor)
        {
            var separator = cursor.IndexOf('.', StringComparison.Ordinal);
            if (separator != 32 || !Guid.TryParseExact(cursor.AsSpan(0, separator), "N", out var parent)
                || ItemCursor.Decode(cursor[(separator + 1)..]) is not { } seq)
            {
                return PathChanged();
            }

            var index = Array.IndexOf(parents, parent);
            if (index < 0)
            {
                return PathChanged();
            }

            parents = parents[index..];
            after = seq;
        }

        var page = await navigation.SiblingsAsync(target, parents, after, PageSize + 1, cancellationToken)
            .ConfigureAwait(false);
        var window = page.Take(PageSize).ToArray();
        var path = chain.Take(MaxPath).Reverse().ToArray();
        var children = await tree.WithChildrenAsync(
            target.WorkspaceId, [.. path.Concat(window).Select(row => row.Id).Distinct()], cancellationToken)
            .ConfigureAwait(false);

        // Recheck permission and actual parent links before disclosing siblings.
        var current = await dispatcher.QueryAsync<GetItem, Result<Item>>(
            new GetItem(target.Id), cancellationToken).ConfigureAwait(false);
        if (current.IsFailure)
        {
            return Result.Failure<ItemPathResponse>(current.Error);
        }

        if (current.Value.WorkspaceId != target.WorkspaceId
            || !await validation.RecheckAsync(target.WorkspaceId, cancellationToken).ConfigureAwait(false))
        {
            return Missing();
        }

        var latest = await navigation.PathAsync(current.Value, MaxPath, cancellationToken).ConfigureAwait(false);
        if (latest is null || !latest.Select(row => row.Id).SequenceEqual(chain.Select(row => row.Id)))
        {
            return PathChanged();
        }

        ItemPathNode Map(Item row)
        {
            var value = ItemMapping.ToResponse(row, children.Contains(row.Id));
            return new ItemPathNode(
                value.Id, value.ParentId, value.Title, value.Type, value.DefaultViewKind, value.HasChildren, value.Seq,
                value.LifecycleState, value.NoDelete, value.NoChildren, value.Collaboration, value.ManagedBy, value.Settings.HideChildren);
        }

        var next = page.Count > PageSize
            ? string.Create(CultureInfo.InvariantCulture, $"{window[^1].ParentId!.Value.Value:N}.{window[^1].Seq}")
            : null;
        return Result.Success(new ItemPathResponse(
            target.WorkspaceId.Value, [.. path.Select(Map)], chain.Count > MaxPath, [.. window.Select(Map)], next));
    }

    private static Result<ItemPathResponse> Missing() =>
        Result.Failure<ItemPathResponse>(ItemErrors.NotFound("No such item is visible."));

    private static Result<ItemPathResponse> PathChanged() =>
        Result.Failure<ItemPathResponse>(ItemErrors.LifecycleConflict("The path changed. Reveal the item again."));
}

internal static class GetItemPathEndpoint
{
    internal static async Task<Results<Ok<ItemPathResponse>, ProblemHttpResult>> Handle(
        Guid itemId, HttpContext context, [FromServices] NixDispatcher dispatcher, string? cursor = null)
    {
        var result = await dispatcher.QueryAsync<GetItemPath, Result<ItemPathResponse>>(
            new GetItemPath(ItemId.From(itemId), cursor), context.RequestAborted).ConfigureAwait(false);
        context.Response.Headers.CacheControl = "private, no-store";
        return result.Match<Results<Ok<ItemPathResponse>, ProblemHttpResult>>(
            response => TypedResults.Ok(response), error => TypedResults.Problem(ItemEndpoints.Problem(context, error)));
    }
}
