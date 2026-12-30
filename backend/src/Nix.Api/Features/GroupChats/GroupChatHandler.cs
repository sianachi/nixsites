using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.Json.Serialization;
using Microsoft.AspNetCore.Http.HttpResults;
using Microsoft.AspNetCore.Mvc;
using Nix.Abstractions;
using Nix.Domain.Items;
using Nix.Domain.Primitives;
using Nix.Domain.Tenancy;
using Nix.Errors;
using Nix.Features.Items;
using Nix.Features.Pets;
using Nix.Http;
using Nix.Messaging;

namespace Nix.Features.GroupChats;

/// <summary>Creates a group chat. <c>ParentId</c> null puts it at the workspace root; choose other workspace members, your own pets, or both.</summary>
public sealed record CreateGroupChatRequest(Guid? ParentId, string? Title, IReadOnlyList<Guid> PetIds, IReadOnlyList<Guid>? PersonIds = null);

/// <summary>Changes a group chat's name or participants; a null field stays as it is.</summary>
public sealed record UpdateGroupChatRequest(string? Title, IReadOnlyList<Guid>? PetIds, IReadOnlyList<Guid>? PersonIds = null, int? ExpectedRevision = null);

/// <summary>Creates a group chat in a workspace.</summary>
public sealed record CreateGroupChat(WorkspaceId WorkspaceId, CreateGroupChatRequest Request) : ICommand<Item>;

/// <summary>Changes a group chat.</summary>
public sealed record UpdateGroupChat(ItemId ItemId, UpdateGroupChatRequest Request) : ICommand<Item>;

/// <summary>Creates and updates group chat items.</summary>
public sealed partial class GroupChatHandler(
    IItemTree tree,
    IPermissionResolver permissions,
    TimeProvider clock,
    IVisibleItems visible,
    NixDispatcher dispatcher,
    AccessTokenSessionContext scope,
    INixSessionContextAccessor session)
    : ICommandHandler<CreateGroupChat, Item>, ICommandHandler<UpdateGroupChat, Item>,
      IQueryHandler<GetGroupChatDetails, Result<GroupChatDetails>>, ICommandHandler<ChangeGroupMembership, bool>
{
    private static readonly NixError OwnerOnly = new("group_chats.owner_only", "Only the group owner can change who belongs to this group.");
    private static NixError Invalid(string detail) => new("group_chats.invalid", detail);

    /// <inheritdoc />
    public async ValueTask<Result<Item>> HandleAsync(CreateGroupChat command, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(command);
        var request = command.Request;
        if (Refusal() is { } refused)
        {
            return Result.Failure<Item>(refused);
        }

        var participants = await ParticipantsAsync(command.WorkspaceId, request.PetIds, request.PersonIds, null, cancellationToken).ConfigureAwait(false);
        if (participants.IsFailure)
        {
            return Result.Failure<Item>(participants.Error);
        }

        var title = string.IsNullOrWhiteSpace(request.Title) ? "Group chat" : request.Title.Trim();
        return await dispatcher.SendAsync<CreateItem, Item>(
            new CreateItem(command.WorkspaceId, ChatItem.Type, title,
                request.ParentId is { } parent ? ItemId.From(parent) : null,
                new JsonObject { [ChatItem.Key] = participants.Value })
            { ChatWrite = true },
            cancellationToken).ConfigureAwait(false);
    }

    /// <inheritdoc />
    public async ValueTask<Result<Item>> HandleAsync(UpdateGroupChat command, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(command);
        var request = command.Request;
        if (Refusal() is { } refused)
        {
            return Result.Failure<Item>(refused);
        }

        var found = await visible.FindAsync(command.ItemId, ItemAccess.Write, cancellationToken, lockedDetail: "Unlock the group before editing it.").ConfigureAwait(false);
        if (found.IsFailure)
        {
            return Result.Failure<Item>(found.Error);
        }

        if (found.Value.Type != ChatItem.Type)
        {
            return Result.Failure<Item>(new NixError("items.not_found", "No such item is visible."));
        }

        var item = found.Value;
        var current = GroupParticipants.Read(item);
        if (request.ExpectedRevision is { } expected && expected != (current?.Revision ?? 0))
        {
            return Result.Failure<Item>(ItemErrors.PropertiesChanged());
        }

        string? participants = null;
        if (request.PetIds is not null || request.PersonIds is not null)
        {
            if ((current?.OwnerId ?? item.CreatedBy.Value) != session.Current?.PrincipalId.Value)
            {
                return Result.Failure<Item>(OwnerOnly);
            }

            var resolved = await ParticipantsAsync(item.WorkspaceId, request.PetIds, request.PersonIds, current, cancellationToken).ConfigureAwait(false);
            if (resolved.IsFailure)
            {
                return Result.Failure<Item>(resolved.Error);
            }

            participants = resolved.Value;
        }

        if (request.Title is not null && string.IsNullOrWhiteSpace(request.Title))
        {
            return Result.Failure<Item>(Invalid("A group chat needs a name."));
        }

        var title = request.Title?.Trim();
        if (participants is null)
        {
            return title is null || title == ItemProperties.ReadTitle(item.Properties)
                ? Result.Success(item)
                : await dispatcher.SendAsync<RenameItem, Item>(new RenameItem(item.Id, title), cancellationToken).ConfigureAwait(false);
        }

        if (!await SaveRosterAsync(item, participants, title, cancellationToken).ConfigureAwait(false))
        {
            return Result.Failure<Item>(ItemErrors.PropertiesChanged());
        }

        return await visible.FindAsync(item.Id, ItemAccess.Read, cancellationToken).ConfigureAwait(false);
    }

    // A person makes group chats in the app; the policy lists the routes as human-only and tokens are refused there, this is the second lock.
    private NixError? Refusal() =>
        scope.IsPetTurn || !scope.IsInteractive ? new NixError("group_chats.interactive_only", "Only a person in the app can change a group chat.") : null;

    private async Task<Result<string>> ParticipantsAsync(
        WorkspaceId workspaceId, IReadOnlyList<Guid>? petIds, IReadOnlyList<Guid>? personIds,
        GroupParticipants? current, CancellationToken cancellationToken)
    {
        var owner = session.Current?.PrincipalId.Value ?? throw new InvalidOperationException("No session context.");
        var ids = petIds?.Distinct().ToArray();
        var others = personIds?.Where(id => id != owner).Distinct().ToArray();
        var petCount = ids?.Length ?? current?.Pets.Count ?? 0;
        var otherCount = others?.Length ?? current?.People?.Count(person => person.Id != owner) ?? 0;
        if ((current is null && petCount + otherCount == 0) || petCount > ChatItem.MaxPets || ids?.Contains(Guid.Empty) == true)
        {
            return Result.Failure<string>(Invalid($"Choose at least one other person or companion, with up to {ChatItem.MaxPets} of your companions."));
        }

        if (petCount + otherCount >= MessageItem.MaxRecipients || others?.Contains(Guid.Empty) == true)
        {
            return Result.Failure<string>(Invalid($"Choose up to {MessageItem.MaxRecipients - 1} other people and companions."));
        }

        // An omitted field is preserved, including an old pet whose profile was since removed.
        IReadOnlyList<GroupParticipant> pets = current?.Pets ?? [];
        if (ids is not null)
        {
            var chosen = new List<GroupParticipant>();
            if (ids.Length > 0)
            {
                var profiles = (await dispatcher.QueryAsync<GetPetSettings, PetSettingsResponse>(new(), cancellationToken).ConfigureAwait(false)).Settings.Profiles;
                foreach (var id in ids)
                {
                    if (profiles.FirstOrDefault(pet => pet.Id == id) is not { } pet)
                    {
                        return Result.Failure<string>(Invalid("You can only add your own companions."));
                    }

                    chosen.Add(new(id, pet.Name));
                }
            }

            pets = chosen;
        }

        // The current owner is always a member, including when no other people remain. Recheck
        // workspace membership on creation even if the group starts with pets only.
        IReadOnlyList<GroupParticipant> people = current?.People ?? [];
        if (others is not null || current is null)
        {
            Guid[] members = [owner, .. others ?? []];
            var known = await GroupParticipants.WorkspacePeopleAsync(dispatcher, workspaceId, members, cancellationToken).ConfigureAwait(false);
            if (members.Any(id => !known.ContainsKey(id)))
            {
                return Result.Failure<string>(Invalid("Choose people who belong to this workspace."));
            }

            people = members.Length == 1 ? [] : members.Select(id => new GroupParticipant(id, known[id])).ToArray();
        }

        return Result.Success(JsonSerializer.Serialize(new GroupParticipants(pets, people, current?.OwnerId,
            current is null ? 0 : current.Revision + 1), GroupChatJson.Default.GroupParticipants));
    }
}

public static partial class GroupChatEndpoints
{
    public static IEndpointRouteBuilder MapGroupChatEndpoints(this IEndpointRouteBuilder endpoints)
    {
        endpoints.MapPost("/api/v1/workspaces/{workspaceId:guid}/group-chats", Create).WithTags("GroupChats").WithName("CreateGroupChat")
            .WithSummary("Create a private group chat with workspace members, your own companions or both")
            .WithDescription("The app only (a token or a companion turn is refused with 403 'group_chats.interactive_only'). Choose 1 to 19 other participants, including at most 5 of your companions. Only the owner and the people added can read the group and its full history. They must still have access to the workspace.")
            .Produces<ItemResponse>(StatusCodes.Status201Created).ProducesProblem(403).ProducesProblem(404).ProducesProblem(409).ProducesProblem(422)
            .RequireRateLimiting(RateLimitRefusal.WritesPolicyName);
        endpoints.MapPut("/api/v1/items/{itemId:guid}/group-chat", Update).WithTags("GroupChats").WithName("UpdateGroupChat")
            .WithSummary("Rename a group chat or change its participants (the app only)")
            .WithDescription("Only the current owner can change participants. Omit personIds or petIds to keep that list, or pass an empty list to clear it. New members can read earlier messages. Removing a person ends their access to the entire group. Send expectedRevision to reject a stale edit. Use the membership action to leave or transfer ownership.")
            .Produces<ItemResponse>().ProducesProblem(403).ProducesProblem(404).ProducesProblem(409).ProducesProblem(422).ProducesProblem(423)
            .RequireRateLimiting(RateLimitRefusal.WritesPolicyName);
        endpoints.MapGet("/api/v1/items/{itemId:guid}/group-chat", Details).WithTags("GroupChats").WithName("GetGroupChatDetails")
            .WithSummary("See the current owner, people and companions in a private group")
            .WithDescription("Available to every current group member in the app, including workspace viewers.")
            .Produces<GroupChatDetails>().ProducesProblem(403).ProducesProblem(404).ProducesProblem(423);
        endpoints.MapPatch("/api/v1/items/{itemId:guid}/group-chat", Change).WithTags("GroupChats").WithName("ChangeGroupMembership")
            .WithSummary("Leave a group, transfer ownership or close the group as its last person")
            .WithDescription("Use the revision from the group details. Any member can leave with action 'leave' except the owner, who can 'transfer' or 'transfer-and-leave' with a current member's successorId, or 'close' when alone. A transfer removes the previous owner's companions. Leaving ends access to the full history.")
            .Produces(204).ProducesProblem(403).ProducesProblem(404).ProducesProblem(409).ProducesProblem(422).ProducesProblem(423)
            .RequireRateLimiting(RateLimitRefusal.WritesPolicyName);
        return endpoints;
    }

    private static async Task<Results<Created<ItemResponse>, ProblemHttpResult>> Create(
        Guid workspaceId, CreateGroupChatRequest request, HttpContext context, [FromServices] NixDispatcher dispatcher)
    {
        var result = await dispatcher.SendAsync<CreateGroupChat, Item>(new(WorkspaceId.From(workspaceId), request), context.RequestAborted).ConfigureAwait(false);
        return result.IsSuccess
            ? TypedResults.Created($"/api/v1/items/{result.Value.Id}", ItemMapping.ToResponse(result.Value, false))
            : Problem(context, result.Error);
    }

    private static async Task<Results<Ok<ItemResponse>, ProblemHttpResult>> Update(
        Guid itemId, UpdateGroupChatRequest request, HttpContext context, [FromServices] NixDispatcher dispatcher)
    {
        var result = await dispatcher.SendAsync<UpdateGroupChat, Item>(new(ItemId.From(itemId), request), context.RequestAborted).ConfigureAwait(false);
        return result.IsSuccess ? TypedResults.Ok(ItemMapping.ToResponse(result.Value, false)) : Problem(context, result.Error);
    }

    private static ProblemHttpResult Problem(HttpContext context, NixError error)
    {
        var status = error.Code switch
        {
            "group_chats.invalid" or "items.invalid_properties" => 422,
            "group_chats.interactive_only" or "group_chats.owner_only" => 403,
            "items.children_protected" or "items.reserved_type" or "items.properties_changed" => 409,
            "items.locked" => 423,
            _ => 404,
        };
        return TypedResults.Problem(ApiProblem.Create(context, status, error.Code, "Group chat request refused", error.Message));
    }
}

[JsonSourceGenerationOptions(PropertyNamingPolicy = JsonKnownNamingPolicy.CamelCase, DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull)]
[JsonSerializable(typeof(GroupParticipants))]
[JsonSerializable(typeof(GroupChatDetails))]
[JsonSerializable(typeof(ChangeGroupMembershipRequest))]
[JsonSerializable(typeof(CreateGroupChatRequest))]
[JsonSerializable(typeof(UpdateGroupChatRequest))]
internal sealed partial class GroupChatJson : JsonSerializerContext;
