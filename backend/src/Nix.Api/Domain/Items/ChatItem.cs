using Nix.Domain.Primitives;

namespace Nix.Domain.Items;

/// <summary>
/// A private group chat holds its messages as child items. Its participants (workspace members and the owner's pets) live
/// in the one server-owned <c>$chat</c> property, a JSON string containing named <c>pets</c> and <c>people</c>.
/// </summary>
/// <remarks>
/// Only the current owner and named people who still belong to the workspace can read the group and its descendants.
/// Only the group-chat routes can set or change its roster. The chat has no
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
