using Microsoft.AspNetCore.Http.HttpResults;
using Microsoft.AspNetCore.Mvc;
using Nix.Abstractions;
using Nix.Domain.Items;
using Nix.Domain.Primitives;
using Nix.Domain.Properties;
using Nix.Domain.Views;
using Nix.Features.Items;
using Nix.Features.Records;
using Nix.Messaging;

namespace Nix.Features.Properties;

/// <summary>Writes property values onto an item, checked against the schema in force.</summary>
/// <param name="ItemId">The item.</param>
/// <param name="Changes">
/// The properties to set, as a JSON object. A member set to null clears that property.
/// </param>
/// <remarks>
/// <para>
/// <b>This is what a board drag and a calendar drag both come down to.</b> Moving a card between
/// columns sets its grouping property; dragging it to another day sets its date. Neither writes
/// anything view-local, which is what makes the change visible in every other view and to
/// everybody else - and is why view definitions carry no placement.
/// </para>
/// <para>
/// <b>A merge, not a replacement.</b> A caller sends the properties it is changing, and everything
/// else stays. Replacing the bag would make a board drag drop every property the board does not
/// display, which is most of them.
/// </para>
/// <para>
/// <b>And a partial one, for required values too.</b> The write is checked against the keys it
/// named: clearing a required property is refused, and a required property it never mentioned is
/// none of its business. Demanding a complete bag here meant that declaring a property required
/// write-locked every item that already existed - the drag above would be refused over a field the
/// board does not draw, with no way to supply it.
/// </para>
/// </remarks>
public sealed record SetItemProperties(ItemId ItemId, string Changes) : ICommand<Item>
{
    // The trusted marker lives on the command, never the HTTP DTO, for the habit handlers, which alone may write $habit_ keys.
    // It never admits a scheduler set-by key.
    internal bool HabitWrite { get; init; }

    // And for the calendar sync pull, which alone may write $cal_ keys.
    internal bool CalendarWrite { get; init; }

    /// <summary>Refuse undeclared keys (built-ins aside) among the ones this write sets.</summary>
    public bool Strict { get; init; }

    internal PropertyWriteReview? CompanionReview { get; init; }
}

/// <summary>Handles <see cref="SetItemProperties"/>.</summary>
public sealed class SetItemPropertiesHandler(
    IItemTree tree,
    ISchemaResolver schemas,
    IVisibleItems visible,
    INixSessionContextAccessor session,
    TimeProvider clock,
    RecordKeys? recordKeys = null)
    : ICommandHandler<SetItemProperties, Item>
{
    private readonly INixSessionContextAccessor _session = session;

    /// <summary>Writes the properties.</summary>
    /// <param name="command">The item and the properties to set.</param>
    /// <param name="cancellationToken">Cancels the work.</param>
    /// <returns>The updated item, or why it could not be written.</returns>
    public async ValueTask<Result<Item>> HandleAsync(
        SetItemProperties command,
        CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(command);

        var itemId = command.ItemId;
        var changes = command.Changes;

        ArgumentNullException.ThrowIfNull(changes);

        if (ContainsKeyMatching(changes, name => SchedulingReservedProperties.IsRefused(name, command.HabitWrite, command.CalendarWrite)))
        {
            return Result.Failure<Item>(SchedulingReservedProperties.Error);
        }

        if (ContainsKeyMatching(changes, name => name.StartsWith("$chat_", StringComparison.Ordinal)))
        {
            return Result.Failure<Item>(ReservedPropertyKeys.Refusal("$chat_config"));
        }

        // A null value clears the participants too, so the key is refused whenever it is present.
        if (ContainsKeyMatching(changes, name => name == ChatItem.Key))
        {
            return Result.Failure<Item>(ReservedPropertyKeys.Refusal(ChatItem.Key));
        }

        if (FirstKeySet(changes, name => ReservedPropertyKeys.IsRefused(name, command.HabitWrite, command.CalendarWrite)) is { } reserved)
        {
            return Result.Failure<Item>(ReservedPropertyKeys.Refusal(reserved));
        }

        var context = _session.Current
            ?? throw new InvalidOperationException("No session context; the pipeline must establish one.");

        var lookup = await visible.FindAsync(itemId, ItemAccess.Write, cancellationToken).ConfigureAwait(false);
        if (lookup.IsFailure)
        {
            return Result.Failure<Item>(lookup.Error);
        }

        var item = lookup.Value;
        if (command.CompanionReview is { } expected
            && (expected.WorkspaceId != item.WorkspaceId.Value || expected.ParentId != item.ParentId?.Value
                || expected.UpdatedAt != item.LastModifiedAt))
        {
            return Result.Failure<Item>(ItemErrors.PropertiesChanged());
        }

        if (item.Type == MessageItem.Type)
        {
            return Result.Failure<Item>(MessageItem.Immutable);
        }

        // An event the owner cannot edit at its source keeps its mirrored fields: the provider
        // would overwrite them on the next pull. Everything else on it, a reminder say, is the
        // user's own and stays writable.
        if (!command.CalendarWrite
            && item.ManagedBy == ItemManagers.CalendarEvent
            && ItemProperties.ReadCalendarReadOnly(item.Properties)
            && ContainsKeyMatching(changes, name => name is Nix.Features.CalendarSync.CalendarContainerSchema.StartKey
                or Nix.Features.CalendarSync.CalendarContainerSchema.EndKey
                or Nix.Features.CalendarSync.CalendarContainerSchema.LocationKey
                or Nix.Features.CalendarSync.CalendarContainerSchema.DetailsKey))
        {
            return Result.Failure<Item>(ItemErrors.ReadOnly(
                "This event cannot be edited in its calendar, so its time and details cannot be changed here."));
        }


        // A unique field's value is stored in canonical form and claimed under a lock; a collision
        // is a refusal (the offline replay surfaces it as a refused operation, never a 500).
        Item? collection = null;
        var claims = System.Collections.Immutable.ImmutableArray<RecordClaim>.Empty;
        if (recordKeys is not null && item.ParentId is { } parentId && ParseObject(changes) is { } changeObject)
        {
            await recordKeys.EnterScopeAsync(parentId, cancellationToken).ConfigureAwait(false);
            collection = await tree.FindAsync(parentId, cancellationToken).ConfigureAwait(false);
            var prepared = RecordKeys.Prepare(collection, changeObject);
            if (prepared.IsFailure)
            {
                return Result.Failure<Item>(prepared.Error);
            }

            changes = prepared.Value.Canonical.ToJsonString();
            claims = prepared.Value.Claims;
        }

        var write = ItemProperties.Merge(item.Properties, changes);
        if (write is not { } merged)
        {
            return Result.Failure<Item>(
                PropertyErrors.InvalidProperties(
                    [new PropertyViolation(string.Empty, "The properties must be a JSON object.")]));
        }

        // Resolved at the item, not at its parent: an item's own declaration is part of the schema
        // its own values are checked against.
        var schema = await schemas.ResolveForItemAsync(itemId, cancellationToken).ConfigureAwait(false);

        // The merge carries the keys this write named as well as its result, and required-ness is
        // enforced on those keys alone: clearing a required value is refused, leaving one alone is
        // not.
        if (ExpiryRules.Check(merged.Merged, merged.Touched, clock.GetUtcNow()) is { } badExpiry)
        {
            return Result.Failure<Item>(badExpiry);
        }

        var violations = command.Strict
            ? PropertyValidator.ValidateWriteStrict(merged, schema)
            : PropertyValidator.ValidateWrite(merged, schema);
        if (!violations.IsEmpty)
        {
            return Result.Failure<Item>(PropertyErrors.InvalidProperties(violations));
        }

        if (recordKeys is not null && await recordKeys.CheckAsync(collection, itemId, claims, cancellationToken).ConfigureAwait(false) is { } conflict)
        {
            return Result.Failure<Item>(conflict);
        }

        // The preview and the PATCH are separate requests. After record-key coordination,
        // pin the container before the child and compare only fresh reads under the pins.
        if (command.CompanionReview is { } review)
        {
            if (review.ViewId is not null || review.ViewVersion is not null)
            {
                if (item.ParentId is not { } owner || string.IsNullOrEmpty(review.ViewId)
                    || string.IsNullOrEmpty(review.ViewVersion)
                    || (await visible.FindAsync(owner, ItemAccess.Read, cancellationToken).ConfigureAwait(false)).IsFailure
                    || await tree.ReadPetRevisionAsync(item.WorkspaceId, owner, true, cancellationToken).ConfigureAwait(false) is null
                    || await tree.FindAsync(owner, cancellationToken).ConfigureAwait(false) is not { } container
                    || ViewConfigurationVersion.FromStored(container.Views) != review.ViewVersion
                    || !ViewDefinitionsJson.Read(container.Views).Views.Any(view => view.Id == review.ViewId))
                {
                    return Result.Failure<Item>(PropertyErrors.ViewVersionConflict());
                }
            }

            if (await tree.ReadPetRevisionAsync(item.WorkspaceId, itemId, true, cancellationToken).ConfigureAwait(false) is null
                || await tree.FindAsync(itemId, cancellationToken).ConfigureAwait(false) is not { } current
                || current.WorkspaceId != item.WorkspaceId || current.ParentId != item.ParentId
                || current.LastModifiedAt != review.UpdatedAt
                || await tree.IsWithheldFromPetsAsync(itemId, cancellationToken).ConfigureAwait(false))
            {
                return Result.Failure<Item>(ItemErrors.PropertiesChanged());
            }
        }

        // The one point this write's scheduled values, if any, are attributed - see
        // ItemProperties.StampSetBy.
        var stamped = ItemProperties.StampSetBy(
            merged.Merged,
            merged.Touched,
            context.PrincipalId.ToString());

        if (!await tree
            .TryUpdatePropertiesAsync(
                item,
                stamped,
                context.PrincipalId,
                clock.GetUtcNow(),
                cancellationToken)
            .ConfigureAwait(false))
        {
            return Result.Failure<Item>(ItemErrors.PropertiesChanged());
        }

        if (recordKeys is not null && await recordKeys.ApplyAsync(collection, itemId, claims, cancellationToken).ConfigureAwait(false) is { } backstop)
        {
            return Result.Failure<Item>(backstop);
        }

        var written = await tree.FindAsync(itemId, cancellationToken).ConfigureAwait(false);

        return written is null
            ? Result.Failure<Item>(ItemErrors.NotFound($"Item {itemId} disappeared during the write."))
            : Result.Success(written);
    }

    private static System.Text.Json.Nodes.JsonObject? ParseObject(string changes)
    {
        try
        {
            return System.Text.Json.Nodes.JsonNode.Parse(changes) as System.Text.Json.Nodes.JsonObject;
        }
        catch (System.Text.Json.JsonException)
        {
            return null; // The merge below returns the established error.
        }
    }

    /// <summary>The first key the change document sets (to anything but null) that matches, or null.</summary>
    private static string? FirstKeySet(string changes, Func<string, bool> matches)
    {
        try
        {
            using var document = System.Text.Json.JsonDocument.Parse(changes);
            if (document.RootElement.ValueKind != System.Text.Json.JsonValueKind.Object)
            {
                return null;
            }

            foreach (var property in document.RootElement.EnumerateObject())
            {
                if (property.Value.ValueKind != System.Text.Json.JsonValueKind.Null && matches(property.Name))
                {
                    return property.Name;
                }
            }

            return null;
        }
        catch (System.Text.Json.JsonException)
        {
            return null; // The ordinary JSON validator below returns the established error.
        }
    }

    private static bool ContainsKeyMatching(string changes, Func<string, bool> matches)
    {
        try
        {
            using var document = System.Text.Json.JsonDocument.Parse(changes);
            return document.RootElement.ValueKind == System.Text.Json.JsonValueKind.Object
                && document.RootElement.EnumerateObject().Any(property => matches(property.Name));
        }
        catch (System.Text.Json.JsonException)
        {
            return false; // The ordinary JSON validator below returns the established error.
        }
    }
}

/// <summary>
/// Route handler for writing property values onto an item.
/// </summary>
/// <remarks>
/// Named apart from <see cref="SetItemProperties"/> itself: the command record already owns that
/// identifier in this namespace, and a route handler with the same name would be an ambiguous
/// simple name at the <c>MapPatch</c> call site.
/// </remarks>
internal static class SetItemPropertiesEndpoint
{
    /// <summary>Handles a request to write property values onto an item.</summary>
    /// <param name="itemId">The item.</param>
    /// <param name="request">The properties to set.</param>
    /// <param name="httpContext">The current request.</param>
    /// <param name="dispatcher">Sends the command and the follow-up query to their handlers.</param>
    /// <returns>The updated item, or a problem describing why the write failed.</returns>
    internal static async Task<Results<Ok<ItemResponse>, ProblemHttpResult>> Handle(
        Guid itemId,
        SetPropertiesRequest request,
        HttpContext httpContext,
        [FromServices] NixDispatcher dispatcher)
    {
        var result = await dispatcher
            .SendAsync<SetItemProperties, Item>(
                new SetItemProperties(ItemId.From(itemId), request.Properties.ToJsonString())
                {
                    Strict = request.Strict == true,
                    CompanionReview = request.CompanionReview,
                },
                httpContext.RequestAborted)
            .ConfigureAwait(false);

        if (result.IsFailure)
        {
            return TypedResults.Problem(StructureEndpoints.Problem(httpContext, result.Error));
        }

        var item = result.Value;
        var withChildren = await dispatcher
            .QueryAsync<ItemsWithChildren, IReadOnlySet<ItemId>>(
                new ItemsWithChildren(item.WorkspaceId, [item.Id]),
                httpContext.RequestAborted)
            .ConfigureAwait(false);

        return TypedResults.Ok(ItemMapping.ToResponse(item, withChildren.Contains(item.Id)));
    }
}
