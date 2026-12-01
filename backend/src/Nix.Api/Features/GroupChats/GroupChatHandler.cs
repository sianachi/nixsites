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
using Nix.Features.Properties;
using Nix.Http;
using Nix.Messaging;

namespace Nix.Features.GroupChats;

/// <summary>Creates a group chat. <c>ParentId</c> null puts it at the workspace root; a blank <c>Title</c> reads "Group chat"; <c>PetIds</c> are 1 to 5 of the caller's own pets.</summary>
public sealed record CreateGroupChatRequest(Guid? ParentId, string? Title, IReadOnlyList<Guid> PetIds);

/// <summary>Changes a group chat's name and/or its pets; a null field stays as it is.</summary>
public sealed record UpdateGroupChatRequest(string? Title, IReadOnlyList<Guid>? PetIds);

/// <summary>Creates a group chat in a workspace.</summary>
public sealed record CreateGroupChat(WorkspaceId WorkspaceId, CreateGroupChatRequest Request) : ICommand<Item>;

/// <summary>Changes a group chat.</summary>
public sealed record UpdateGroupChat(ItemId ItemId, UpdateGroupChatRequest Request) : ICommand<Item>;

/// <summary>Creates and updates group chat items.</summary>
public sealed class GroupChatHandler(
    IVisibleItems visible,
    NixDispatcher dispatcher,
    AccessTokenSessionContext scope,
    INixSessionContextAccessor session)
    : ICommandHandler<CreateGroupChat, Item>, ICommandHandler<UpdateGroupChat, Item>
{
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

        var participants = await ParticipantsAsync(request.PetIds, cancellationToken).ConfigureAwait(false);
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

        var found = await visible.FindAsync(command.ItemId, ItemAccess.Write, cancellationToken).ConfigureAwait(false);
        if (found.IsFailure || found.Value.Type != ChatItem.Type)
        {
            return Result.Failure<Item>(new NixError("items.not_found", "No such item is visible."));
        }

        var item = found.Value;
        string? participants = null;
        if (request.PetIds is { } petIds)
        {
            if (item.CreatedBy != session.Current?.PrincipalId)
            {
                return Result.Failure<Item>(new NixError("group_chats.owner_only", "Only the person who made this chat can change its pets."));
            }

            var resolved = await ParticipantsAsync(petIds, cancellationToken).ConfigureAwait(false);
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

        if (request.Title?.Trim() is { } title && title != ItemProperties.ReadTitle(item.Properties))
        {
            var renamed = await dispatcher.SendAsync<RenameItem, Item>(new RenameItem(item.Id, title), cancellationToken).ConfigureAwait(false);
            if (renamed.IsFailure)
            {
                return renamed;
            }

            item = renamed.Value;
        }

        return participants is null
            ? Result.Success(item)
            : await dispatcher.SendAsync<SetItemProperties, Item>(
                new SetItemProperties(item.Id, new JsonObject { [ChatItem.Key] = participants }.ToJsonString()) { ChatWrite = true },
                cancellationToken).ConfigureAwait(false);
    }

    // A person makes group chats in the app; the policy lists the routes as human-only and tokens are refused there, this is the second lock.
    private NixError? Refusal() =>
        scope.IsPetTurn || !scope.IsInteractive ? new NixError("group_chats.interactive_only", "Only a person in the app can change a group chat.") : null;

    // The same resolution a message's 'to' gets for pets: only the caller's own, by id, each named once.
    private async Task<Result<string>> ParticipantsAsync(IReadOnlyList<Guid>? petIds, CancellationToken cancellationToken)
    {
        var ids = petIds?.Distinct().ToArray() ?? [];
        if (ids.Length is 0 or > ChatItem.MaxPets || ids.Any(id => id == Guid.Empty))
        {
            return Result.Failure<string>(Invalid($"A group chat has 1 to {ChatItem.MaxPets} of your pets."));
        }

        var profiles = (await dispatcher.QueryAsync<GetPetSettings, PetSettingsResponse>(new(), cancellationToken).ConfigureAwait(false)).Settings.Profiles;
        var pets = new JsonArray();
        foreach (var id in ids)
        {
            if (profiles.FirstOrDefault(pet => pet.Id == id) is not { } pet)
            {
                return Result.Failure<string>(Invalid("You can only add your own pets."));
            }

            pets.Add(new JsonObject { ["id"] = id, ["name"] = pet.Name });
        }

        return Result.Success(new JsonObject { ["pets"] = pets }.ToJsonString());
    }
}

public static class GroupChatEndpoints
{
    public static IEndpointRouteBuilder MapGroupChatEndpoints(this IEndpointRouteBuilder endpoints)
    {
        endpoints.MapPost("/api/v1/workspaces/{workspaceId:guid}/group-chats", Create).WithTags("GroupChats").WithName("CreateGroupChat")
            .WithSummary("Create a group chat item: one item whose children are the chat's messages, with 1 to 5 of the caller's own pets as participants")
            .WithDescription("The app only (a token or a pet turn is refused with 403 'group_chats.interactive_only'). Anyone who can read the item reads the chat and its participants.")
            .Produces<ItemResponse>(StatusCodes.Status201Created).ProducesProblem(403).ProducesProblem(404).ProducesProblem(409).ProducesProblem(422)
            .RequireRateLimiting(RateLimitRefusal.WritesPolicyName);
        endpoints.MapPut("/api/v1/items/{itemId:guid}/group-chat", Update).WithTags("GroupChats").WithName("UpdateGroupChat")
            .WithSummary("Rename a group chat or change its pets (the app only)")
            .Produces<ItemResponse>().ProducesProblem(403).ProducesProblem(404).ProducesProblem(422)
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
            "items.children_protected" or "items.reserved_type" => 409,
            "items.locked" => 423,
            _ => 404,
        };
        return TypedResults.Problem(ApiProblem.Create(context, status, error.Code, "Group chat request refused", error.Message));
    }
}

[JsonSourceGenerationOptions(PropertyNamingPolicy = JsonKnownNamingPolicy.CamelCase, DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull)]
[JsonSerializable(typeof(CreateGroupChatRequest))]
[JsonSerializable(typeof(UpdateGroupChatRequest))]
internal sealed partial class GroupChatJson : JsonSerializerContext;
