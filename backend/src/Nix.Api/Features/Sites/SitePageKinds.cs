using Nix.Abstractions;
using Nix.Domain.Items;
using Nix.Domain.Sites;

namespace Nix.Features.Sites;

/// <summary>
/// What a build makes of each item it holds. The renderer decides the same thing in
/// <c>packages/site-render</c> (<c>publishedPages</c> and <c>themeSubtree</c>); keep the two in step.
/// </summary>
public static class SitePageKinds
{
    /// <summary>A page a reader can open.</summary>
    public const string Page = "page";

    /// <summary>An attached file: served through the pages that use it, never at its own path.</summary>
    public const string File = "file";

    /// <summary>The custom layout's theme page or something under it.</summary>
    public const string Theme = "theme";

    /// <summary>A path kept for an item the live build does not hold.</summary>
    public const string Reserved = "reserved";

    /// <summary>Sorts a build's items into pages, files and theme sources.</summary>
    /// <param name="rows">The build's items, parents before children.</param>
    /// <param name="layout">The layout the build used.</param>
    /// <param name="themeItemId">The theme page the build used, if any.</param>
    /// <returns>The kind of each item.</returns>
    public static Dictionary<ItemId, string> Of(IReadOnlyList<SiteBuildOutlineRow> rows, string layout, Guid? themeItemId)
    {
        ArgumentNullException.ThrowIfNull(rows);
        var parents = rows.Select(row => row.ParentItemId).OfType<ItemId>().ToHashSet();
        var kinds = new Dictionary<ItemId, string>(rows.Count);
        foreach (var row in rows)
        {
            var isTheme = layout == SiteRules.CustomLayout
                && (row.ItemId.Value == themeItemId
                    || (row.ParentItemId is { } parent && kinds.GetValueOrDefault(parent) == Theme));
            kinds[row.ItemId] = isTheme ? Theme
                : row.Type == "file" && !parents.Contains(row.ItemId) ? File
                : Page;
        }

        return kinds;
    }
}
