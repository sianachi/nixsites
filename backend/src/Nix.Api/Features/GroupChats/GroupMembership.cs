using System.Text.Json;
using System.Text.Json.Nodes;
using Microsoft.AspNetCore.Http.HttpResults;
using Microsoft.AspNetCore.Mvc;
using Nix.Abstractions;
using Nix.Domain.Items;
using Nix.Domain.Primitives;
using Nix.Features.Items;
using Nix.Messaging;

namespace Nix.Features.GroupChats;

/// <summary>A person on the roster. Only people who can still access the group can take ownership.</summary>
public sealed record GroupPerson(Guid Id, string Name, bool Active);

/// <summary>The current membership of a private chat, including the owner of a legacy pet-only chat.</summary>
public sealed record GroupChatDetails(Guid OwnerId, IReadOnlyList<GroupPerson> People, IReadOnlyList<GroupParticipant> Pets, int Revision, bool CanEdit);

/// <summary>Read the roster in the caller's own session.</summary>
public sealed record GetGroupChatDetails(ItemId ItemId) : IQuery<Result<GroupChatDetails>>;

/// <summary>A self-service membership change. SuccessorId is used only when handing over ownership.</summary>
public sealed record ChangeGroupMembershipRequest(string Action, int ExpectedRevision, Guid? SuccessorId = null);

/// <summary>Leave, transfer, transfer and leave, or close a group as its last member.</summary>
public sealed record ChangeGroupMembership(ItemId ItemId, ChangeGroupMembershipRequest Request) : ICommand<bool>;

public sealed partial class GroupChatHandler
{
    private async ValueTask<Result<(Item Item, GroupChatDetails Details)>> ReadAsync(ItemId id, CancellationToken cancellationToken)
    {
        if (Refusal() is { } refused)
        {
            return Result.Failure<(Item, GroupChatDetails)>(refused);
        }

        var found = await visible.FindAsync(id, ItemAccess.Read, cancellationToken,
            lockedDetail: "Unlock the group to see its members.").ConfigureAwait(false);
        if (found.IsFailure)
        {
            return Result.Failure<(Item, GroupChatDetails)>(found.Error);
        }

        var item = found.Value;
        var actor = session.Current?.PrincipalId.Value ?? throw new InvalidOperationException("No session context.");
        var saved = GroupParticipants.Read(item);
        if (item.Type != ChatItem.Type || saved is { Closed: true })
        {
            return Result.Failure<(Item, GroupChatDetails)>(ItemErrors.NotFound("No such group is visible."));
        }

        var ids = GroupParticipants.MemberIds(item, saved);
        var current = await GroupParticipants.WorkspacePeopleAsync(dispatcher, item.WorkspaceId, ids, cancellationToken).ConfigureAwait(false);
        // A nested group can only be reached through all its enclosing private groups.
        var audience = await GroupAudience.FindAsync(tree, item, actor, cancellationToken).ConfigureAwait(false);
        if (!current.ContainsKey(actor) || audience?.People.Contains(actor) != true)
        {
            return Result.Failure<(Item, GroupChatDetails)>(ItemErrors.NotFound("No such group is visible."));
        }

        var people = ids.Select(person => new GroupPerson(person,
            current.GetValueOrDefault(person) ?? saved?.People?.FirstOrDefault(entry => entry.Id == person)?.Name ?? "Former member",
            current.ContainsKey(person) && audience.People.Contains(person))).ToArray();
        var canEdit = await permissions.CanWriteWorkspaceAsync(item.WorkspaceId, cancellationToken).ConfigureAwait(false);
        return Result.Success((item, new GroupChatDetails(saved?.OwnerId ?? item.CreatedBy.Value, people,
            saved?.Pets ?? [], saved?.Revision ?? 0, canEdit)));
    }

    /// <inheritdoc />
    public async ValueTask<Result<GroupChatDetails>> HandleAsync(GetGroupChatDetails query, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(query);
        var result = await ReadAsync(query.ItemId, cancellationToken).ConfigureAwait(false);
        return result.IsFailure ? Result.Failure<GroupChatDetails>(result.Error) : Result.Success(result.Value.Details);
    }

    /// <inheritdoc />
    public async ValueTask<Result<bool>> HandleAsync(ChangeGroupMembership command, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(command);
        var result = await ReadAsync(command.ItemId, cancellationToken).ConfigureAwait(false);
        if (result.IsFailure)
        {
            return Result.Failure<bool>(result.Error);
        }

        var (item, details) = result.Value;
        var actor = session.Current?.PrincipalId.Value ?? throw new InvalidOperationException("No session context.");
        var request = command.Request;
        if (request.ExpectedRevision != details.Revision)
        {
            return Result.Failure<bool>(ItemErrors.PropertiesChanged());
        }

        var transfer = request.Action is "transfer" or "transfer-and-leave";
        var close = request.Action == "close";
        if ((transfer || close) && actor != details.OwnerId)
        {
            return Result.Failure<bool>(OwnerOnly);
        }

        if ((!transfer && !close && request.Action != "leave") || transfer != request.SuccessorId.HasValue)
        {
            return Result.Failure<bool>(Invalid("Choose a new owner only when transferring ownership."));
        }

        if (transfer && !details.People.Any(person => person.Id == request.SuccessorId && person.Id != actor && person.Active))
        {
            return Result.Failure<bool>(Invalid("Choose another current group member as the new owner."));
        }

        if ((close && details.People.Any(person => person.Id != actor && person.Active))
            || (request.Action == "leave" && actor == details.OwnerId))
        {
            return Result.Failure<bool>(Invalid("Transfer ownership before leaving, or close the group if you are the last person."));
        }

        // Only this session can leave. A transfer never carries the previous owner's personal pets
        // into the new owner's account. Skill access remains bound to the principal who owns it.
        var owner = request.SuccessorId ?? details.OwnerId;
        var people = details.People.Where(person => !close && (person.Id != actor || request.Action == "transfer"))
            .Select(person => new GroupParticipant(person.Id, person.Name)).ToArray();
        var saved = new GroupParticipants(transfer || close ? [] : details.Pets, people.Length == 1 ? [] : people,
            owner, details.Revision + 1, close);
        // Read access is sufficient to leave. Never expose an arbitrary property patch to a viewer,
        // and do not try to read the row back after the policy has withdrawn the caller's access.
        var written = await SaveRosterAsync(item, JsonSerializer.Serialize(saved, GroupChatJson.Default.GroupParticipants),
            null, cancellationToken).ConfigureAwait(false);
        return written ? Result.Success(true) : Result.Failure<bool>(ItemErrors.PropertiesChanged());
    }

    private ValueTask<bool> SaveRosterAsync(Item item, string roster, string? title, CancellationToken cancellationToken)
    {
        var actor = session.Current?.PrincipalId ?? throw new InvalidOperationException("No session context.");
        var properties = JsonNode.Parse(item.Properties ?? "{}")!.AsObject();
        properties[ChatItem.Key] = roster;
        var updated = properties.ToJsonString();
        // Compare the same snapshot on which membership and ownership were checked. A concurrent
        // leave must win over a stale edit, even when that edit also changes the group's name.
        return tree.TryUpdatePropertiesAsync(item, title is null ? updated : ItemProperties.WithTitle(updated, title),
            actor, clock.GetUtcNow(), cancellationToken);
    }
}

public static partial class GroupChatEndpoints
{
    private static async Task<Results<Ok<GroupChatDetails>, ProblemHttpResult>> Details(
        Guid itemId, HttpContext context, [FromServices] NixDispatcher dispatcher)
    {
        context.Response.Headers.CacheControl = "private, no-store";
        var result = await dispatcher.QueryAsync<GetGroupChatDetails, Result<GroupChatDetails>>(
            new(ItemId.From(itemId)), context.RequestAborted).ConfigureAwait(false);
        return result.IsSuccess ? TypedResults.Ok(result.Value) : Problem(context, result.Error);
    }

    private static async Task<Results<NoContent, ProblemHttpResult>> Change(
        Guid itemId, ChangeGroupMembershipRequest request, HttpContext context, [FromServices] NixDispatcher dispatcher)
    {
        var result = await dispatcher.SendAsync<ChangeGroupMembership, bool>(
            new ChangeGroupMembership(ItemId.From(itemId), request), context.RequestAborted).ConfigureAwait(false);
        return result.IsSuccess ? TypedResults.NoContent() : Problem(context, result.Error);
    }
}
