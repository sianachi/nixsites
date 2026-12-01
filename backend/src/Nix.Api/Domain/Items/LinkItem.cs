using Nix.Domain.Primitives;

namespace Nix.Domain.Items;

/// <summary>
/// A link item points at one other Nix item, in this workspace or another. The target lives in
/// <c>item_link_target</c>, never in the item's properties, so no item read, search, sync or export
/// carries it: only the resolve route returns it, and only to a caller who may read the target.
/// </summary>
public static class LinkItem
{
    /// <summary>The item kind.</summary>
    public const string Type = "link";

    /// <summary>The refusal for creating a link any way but the links route.</summary>
    public static NixError Reserved => new("items.reserved_type", "Create a link with the links route.");
}
