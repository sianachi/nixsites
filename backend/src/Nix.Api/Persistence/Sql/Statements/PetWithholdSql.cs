namespace Nix.Persistence.Sql.Statements;

/// <summary>
/// The rule that withholding an item from pets covers everything under it. One place, so the
/// search statements and the single-item checks cannot drift apart.
/// </summary>
public static class PetWithholdSql
{
    /// <summary>Whether the row at <paramref name="alias"/> carries the flag itself.</summary>
    /// <remarks>An explicit malformed setting withholds the item, matching <c>ItemSettings.Read</c>.</remarks>
    public static string Flagged(string alias) => $"""
        (jsonb_typeof({alias}.settings) = 'object' AND {alias}.settings ? 'withholdFromPets'
            AND ({alias}.settings -> 'withholdFromPets') IS DISTINCT FROM 'false'::jsonb)
        """;

    /// <summary>
    /// Whether <paramref name="item"/> or any item above it carries the flag. Binds <c>@tenant_id</c>.
    /// </summary>
    /// <remarks>
    /// A probe of the item's own closure rows (one per ancestor, itself included) and the item
    /// point key for each. Use it on single items and on rows already cut to a page; a scan over a
    /// corpus should fold <see cref="Flagged"/> into an ancestor walk it already makes.
    /// </remarks>
    public static string WithheldAtOrAbove(string item) => $"""
        EXISTS (
            SELECT 1
            FROM item_closure AS withhold_edge
            JOIN item AS withholder
              ON withholder.tenant_id = @tenant_id
             AND withholder.id = withhold_edge.ancestor_id
            WHERE withhold_edge.tenant_id = @tenant_id
              AND withhold_edge.descendant_id = {item}
              AND {Flagged("withholder")}
        )
        """;

    /// <summary>The single-item question. Binds <c>@tenant_id</c> and <c>@item_id</c>.</summary>
    public static readonly string IsWithheld = $"""
        SELECT {WithheldAtOrAbove("@item_id")} AS "Value"
        """;
}
