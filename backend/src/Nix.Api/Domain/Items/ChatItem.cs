using Nix.Domain.Primitives;

namespace Nix.Domain.Items;

/// <summary>
/// A group chat: one item whose children are the chat's messages. Its participants (the creator's own pets) live
/// in the one server-owned <c>$chat</c> property, a JSON string like <c>{"pets":[{"id":"…","name":"…"}]}</c>.
/// </summary>
/// <remarks>
/// The <c>$</c> key means no generic write can set or change it; only the group-chat routes can. The chat has no
/// document body: it is the thread holder, so skills enabled on it reach every pet turn in it.
/// </remarks>
public static class ChatItem
{
    /// <summary>The item kind.</summary>
    public const string Type = "chat";

    /// <summary>The property holding the participants JSON.</summary>
    public const string Key = "$chat";

    /// <summary>The most pets one chat names.</summary>
    public const int MaxPets = 5;

    /// <summary>The refusal for creating a chat any way but the group-chat route.</summary>
    public static NixError Reserved => new("items.reserved_type", "Create a group chat with the group-chats route.");
}
