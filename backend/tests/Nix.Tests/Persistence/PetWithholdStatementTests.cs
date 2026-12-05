using Nix.Persistence.Sql.Statements;

namespace Nix.Tests.Persistence;

/// <summary>
/// Withholding an item from pets covers what sits under it, asserted against the statements' text:
/// a statement that checks only the row's own flag still compiles, runs and returns rows.
/// </summary>
public sealed class PetWithholdStatementTests
{
    [Fact]
    public void The_single_item_question_walks_the_items_own_ancestors_itself_included()
    {
        Assert.Contains("withhold_edge.descendant_id = @item_id", PetWithholdSql.IsWithheld, StringComparison.Ordinal);
        Assert.Contains("withholder.id = withhold_edge.ancestor_id", PetWithholdSql.IsWithheld, StringComparison.Ordinal);
        // No depth bound: the depth 0 row is the item's own flag.
        Assert.DoesNotContain("depth", PetWithholdSql.IsWithheld, StringComparison.Ordinal);
    }

    [Fact]
    public void A_malformed_flag_withholds()
    {
        Assert.Contains("IS DISTINCT FROM 'false'::jsonb", PetWithholdSql.Flagged("item"), StringComparison.Ordinal);
    }

    [Fact]
    public void A_pet_search_drops_a_hit_under_a_withheld_item()
    {
        Assert.Contains(
            "NOT " + PetWithholdSql.WithheldAtOrAbove("item.id"), SearchSql.MatchingItems, StringComparison.Ordinal);
    }

    [Fact]
    public void Pet_passages_drop_a_withheld_item_and_what_sits_under_one()
    {
        Assert.Contains(
            $"NOT @pet_sources_only OR {PetWithholdSql.Flagged("item")} IS NOT TRUE", SearchSql.Passages, StringComparison.Ordinal);
        Assert.Contains(
            $"OR (@pet_sources_only AND {PetWithholdSql.Flagged("ancestor")})", SearchSql.Passages, StringComparison.Ordinal);
    }
}
