using Nix.Domain.Items;

namespace Nix.Features.Items;

internal static class NavigationIds
{
    internal const int Maximum = 50;

    internal static ItemId[]? Parse(string? value)
    {
        if (string.IsNullOrEmpty(value) || value.Length > (Maximum * 37) - 1)
        {
            return null;
        }

        var parts = value.Split(',');
        if (parts.Length > Maximum)
        {
            return null;
        }

        var ids = new ItemId[parts.Length];
        for (var i = 0; i < parts.Length; i++)
        {
            if (parts[i].Length != 36 || !Guid.TryParseExact(parts[i], "D", out var id) || id == Guid.Empty)
            {
                return null;
            }

            ids[i] = ItemId.From(id);
        }

        return ids;
    }
}
