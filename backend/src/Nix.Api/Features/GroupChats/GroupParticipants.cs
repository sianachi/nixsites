using System.Text.Json;
using System.Text.Json.Nodes;
using Nix.Domain.Items;
using Nix.Domain.Tenancy;
using Nix.Features.Workspaces;
using Nix.Messaging;
using Nix.Persistence.Workspaces;

namespace Nix.Features.GroupChats;

/// <summary>The saved name of a person or pet in a group.</summary>
public sealed record GroupParticipant(Guid Id, string Name);

/// <summary>A group's saved roster. A missing people list is a legacy pet group.</summary>
public sealed record GroupParticipants(
    IReadOnlyList<GroupParticipant> Pets,
    IReadOnlyList<GroupParticipant>? People = null,
    Guid? OwnerId = null,
    int Revision = 0,
    bool Closed = false)
{
    // The item creator is the original owner. After a handover, only the current owner is implicit.
    internal static Guid[] MemberIds(Item item, GroupParticipants? saved) =>
        saved is { Closed: true } ? [] : (saved?.People ?? []).Select(person => person.Id)
            .Prepend(saved?.OwnerId ?? item.CreatedBy.Value).Distinct().ToArray();

    // Older chats carry only pets. A missing or malformed property never supplies notification recipients.
    internal static GroupParticipants? Read(Item item)
    {
        try
        {
            if (item.Type != ChatItem.Type || JsonNode.Parse(item.Properties ?? "{}") is not JsonObject properties
                || properties[ChatItem.Key] is not JsonValue value || !value.TryGetValue<string>(out var raw))
            {
                return null;
            }

            return Parse(raw);
        }
        catch (JsonException)
        {
            return null;
        }
    }

    internal static GroupParticipants? Parse(string? raw)
    {
        if (string.IsNullOrEmpty(raw))
        {
            return null;
        }

        try
        {
            var saved = JsonSerializer.Deserialize(raw, GroupChatJson.Default.GroupParticipants);
            return saved is { Pets.Count: <= ChatItem.MaxPets }
                && saved.People is not { Count: > MessageItem.MaxRecipients }
                && saved.Pets.All(pet => pet is not null) && saved.People?.All(person => person is not null) != false ? saved : null;
        }
        catch (JsonException)
        {
            return null;
        }
    }

    internal static async Task<Dictionary<Guid, string>> WorkspacePeopleAsync(
        NixDispatcher dispatcher, WorkspaceId workspaceId, Guid[] ids, CancellationToken cancellationToken)
    {
        var people = await dispatcher.QueryAsync<ListWorkspaceAssignablePrincipals, IReadOnlyList<WorkspacePrincipalSnapshot>>(
            new(workspaceId, null, null, ids.Length, ids), cancellationToken).ConfigureAwait(false);
        return people.Where(person => person.Kind == "user").ToDictionary(person => person.PrincipalId.Value, person => person.DisplayName);
    }
}
