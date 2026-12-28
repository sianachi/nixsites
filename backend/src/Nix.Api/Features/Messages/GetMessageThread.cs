using System.Text.Json.Nodes;
using Microsoft.AspNetCore.Http.HttpResults;
using Microsoft.AspNetCore.Mvc;
using Nix.Abstractions;
using Nix.Domain.Items;
using Nix.Domain.Primitives;
using Nix.Features.Items;
using Nix.Messaging;
using Nix.Persistence.Items;

namespace Nix.Features.Messages;

internal sealed record GetMessageThread(ItemId ItemId) : IQuery<Result<MessageThreadResponse>>;

internal sealed record ThreadReply(Guid Id, DateTimeOffset CreatedAt, string? Message);
internal sealed record ThreadPetStates(Guid MessageId, IReadOnlyList<MessagePetState> Pets);
internal sealed record MessageThreadResponse(
    Guid SelectedId, ItemResponse Root, IReadOnlyList<ThreadReply> Replies, bool Older, IReadOnlyList<ThreadPetStates> Turns,
    Guid? GroupCreatorId = null);

[System.Diagnostics.CodeAnalysis.SuppressMessage("Performance", "CA1812", Justification = "Created by scoped dependency injection.")]
internal sealed class GetMessageThreadHandler(
    NixDispatcher dispatcher, IItemTree tree, IItemLocks locks, NavigationTree navigation, MessageHandler messages,
    IWorkspaceReadValidation validation)
    : IQueryHandler<GetMessageThread, Result<MessageThreadResponse>>
{
    private const int MaxDepth = 50;
    private const int MaxMessages = 300;

    public async ValueTask<Result<MessageThreadResponse>> HandleAsync(
        GetMessageThread query, CancellationToken cancellationToken)
    {
        var selected = await dispatcher.QueryAsync<GetItem, Result<Item>>(
            new GetItem(query.ItemId), cancellationToken).ConfigureAwait(false);
        if (selected.IsFailure)
        {
            return Result.Failure<MessageThreadResponse>(selected.Error);
        }

        var item = selected.Value;
        if (item.Type is not (MessageItem.Type or ChatItem.Type))
        {
            return Missing();
        }

        if (!await locks.MayReadBodyAsync(item.Id, cancellationToken).ConfigureAwait(false))
        {
            return Closed();
        }

        var path = await navigation.PathAsync(item, MaxDepth, cancellationToken).ConfigureAwait(false);
        if (path is null)
        {
            return Missing();
        }

        var root = path[0];
        for (var i = 1; i < path.Count && root.Type == MessageItem.Type; i++)
        {
            if (path[i].Type is not (MessageItem.Type or ChatItem.Type))
            {
                break;
            }

            root = path[i];
        }

        var newest = await navigation.RepliesAsync(root, MaxMessages + 1, cancellationToken).ConfigureAwait(false);
        if (newest is null)
        {
            return Closed();
        }

        var replies = newest.Take(MaxMessages).Reverse().ToArray();
        var turns = await messages.ThreadStatesAsync(replies.Prepend(root), cancellationToken).ConfigureAwait(false);
        var header = await ItemProjection.SingleAsync(root, dispatcher, tree, cancellationToken).ConfigureAwait(false);

        var latest = await dispatcher.QueryAsync<GetItem, Result<Item>>(new GetItem(item.Id), cancellationToken)
            .ConfigureAwait(false);
        if (latest.IsFailure || latest.Value.WorkspaceId != item.WorkspaceId || latest.Value.ParentId != item.ParentId
            || !await validation.RecheckAsync(item.WorkspaceId, cancellationToken).ConfigureAwait(false))
        {
            return Missing();
        }

        if (!await locks.MayReadBodyAsync(item.Id, cancellationToken).ConfigureAwait(false)
            || await navigation.HasClosedAncestorAsync(root, replies, cancellationToken).ConfigureAwait(false))
        {
            return Closed();
        }

        // The view needs only the immutable message, id and timestamp for each reply.
        return Result.Success(new MessageThreadResponse(
            item.Id.Value, header,
            [.. replies.Select(reply => new ThreadReply(reply.Id.Value, reply.CreatedAt,
                (JsonNode.Parse(reply.Properties ?? "{}")?[MessageItem.Key] as JsonValue)?.TryGetValue<string>(out var text) == true
                    ? text : null))],
            newest.Count > MaxMessages, turns, root.Type == ChatItem.Type ? root.CreatedBy.Value : null));
    }

    private static Result<MessageThreadResponse> Missing() =>
        Result.Failure<MessageThreadResponse>(ItemErrors.NotFound("No such message is visible."));

    private static Result<MessageThreadResponse> Closed() =>
        Result.Failure<MessageThreadResponse>(ItemErrors.Locked("Unlock the item to see this thread."));
}

internal static class GetMessageThreadEndpoint
{
    internal static async Task<Results<Ok<MessageThreadResponse>, ProblemHttpResult>> Handle(
        Guid itemId, HttpContext context, [FromServices] NixDispatcher dispatcher)
    {
        var result = await dispatcher.QueryAsync<GetMessageThread, Result<MessageThreadResponse>>(
            new GetMessageThread(ItemId.From(itemId)), context.RequestAborted).ConfigureAwait(false);
        context.Response.Headers.CacheControl = "private, no-store";
        return result.Match<Results<Ok<MessageThreadResponse>, ProblemHttpResult>>(
            response => TypedResults.Ok(response), error => TypedResults.Problem(ItemEndpoints.Problem(context, error)));
    }
}
