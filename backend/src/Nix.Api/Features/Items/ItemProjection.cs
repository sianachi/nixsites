using System.Text.Json.Nodes;
using Nix.Abstractions;
using Nix.Contracts;
using Nix.Domain.Items;
using Nix.Domain.Properties;
using Nix.Domain.Tenancy;
using Nix.Features.Properties;
using Nix.Messaging;

namespace Nix.Features.Items;

/// <summary>Identical rollups, disclosure and cursors for standalone and composed reads.</summary>
internal static class ItemProjection
{
    internal static async ValueTask<ItemResponse> SingleAsync(
        Item item, NixDispatcher dispatcher, IItemTree tree, CancellationToken cancellationToken)
    {
        var withChildren = await dispatcher
            .QueryAsync<ItemsWithChildren, IReadOnlySet<ItemId>>(
                new ItemsWithChildren(item.WorkspaceId, [item.Id]),
                cancellationToken)
            .ConfigureAwait(false);

        // Folded from the item's own schema, because a rollup declared at an item is about that
        // item's children - which is the same question a listing asks of its container.
        var rollups = await dispatcher
            .QueryAsync<ItemRollups, IReadOnlyDictionary<ItemId, JsonObject>>(
                new ItemRollups(item.WorkspaceId, [item.Id], item.Id),
                cancellationToken)
            .ConfigureAwait(false);

        // Withholding covers the subtree, and a client that prepares model input from this row (the
        // companion in the browser) has no other way to learn about the items above it.
        var withheld = await tree.IsWithheldFromPetsAsync(item.Id, cancellationToken).ConfigureAwait(false);

        var response = ItemMapping.ToResponse(
            item,
            withChildren.Contains(item.Id),
            rollups.TryGetValue(item.Id, out var computed) ? computed : new JsonObject());
        return response with { WithheldFromPets = withheld };
    }

    // The parent and its first page share a schema source. Ask for children
    // and rollups once so the number of reads stays fixed as the page grows.
    internal static async ValueTask<(ItemResponse Row, CursorPage<ItemResponse> Children)> WithPageAsync(
        Item parent, IReadOnlyList<Item> page, int limit, PropertySchema schema, NixDispatcher dispatcher,
        IItemTree tree, CancellationToken cancellationToken)
    {
        ItemId[] ids = [parent.Id, .. page.Select(item => item.Id)];
        var withChildren = await tree.WithChildrenAsync(parent.WorkspaceId, ids, cancellationToken).ConfigureAwait(false);
        var rollups = await dispatcher.QueryAsync<ItemRollups, IReadOnlyDictionary<ItemId, JsonObject>>(
            new ItemRollups(parent.WorkspaceId, ids, parent.Id) { ResolvedSchema = schema }, cancellationToken)
            .ConfigureAwait(false);
        var withheld = await tree.IsWithheldFromPetsAsync(parent.Id, cancellationToken).ConfigureAwait(false);

        ItemResponse Map(Item row) => ItemMapping.ToResponse(
            row, withChildren.Contains(row.Id),
            rollups.TryGetValue(row.Id, out var computed) ? computed : new JsonObject());

        return (
            Map(parent) with { WithheldFromPets = withheld },
            new CursorPage<ItemResponse>([.. page.Select(Map)], ItemCursor.NextFrom(page, limit)));
    }

    internal static async ValueTask<CursorPage<ItemResponse>> PageAsync(
        WorkspaceId workspaceId, ItemId? parentId, IReadOnlyList<Item> page, int limit,
        NixDispatcher dispatcher, CancellationToken cancellationToken)
    {
        // One question for the whole page. Asked per row it would be a query per item in the tree,
        // which is the shape this exists to avoid - see TreeShapeSql for the measurement.
        var withChildren = await dispatcher
            .QueryAsync<ItemsWithChildren, IReadOnlySet<ItemId>>(
                new ItemsWithChildren(workspaceId, [.. page.Select(item => item.Id)]),
                cancellationToken)
            .ConfigureAwait(false);

        // The same shape again, and the same reason: one fold for the whole page, not one per row.
        // The declarations come from the container being listed, whose own schema is exactly what
        // its children carry; the workspace roots have no container and so no rollups.
        var rollups = await dispatcher
            .QueryAsync<ItemRollups, IReadOnlyDictionary<ItemId, JsonObject>>(
                new ItemRollups(
                    workspaceId,
                    [.. page.Select(item => item.Id)],
                    parentId),
                cancellationToken)
            .ConfigureAwait(false);

        return new CursorPage<ItemResponse>(
                [
                    .. page.Select(item => ItemMapping.ToResponse(
                        item,
                        withChildren.Contains(item.Id),
                        rollups.TryGetValue(item.Id, out var computed) ? computed : new JsonObject())),
                ],
                ItemCursor.NextFrom(page, limit));
    }
}
