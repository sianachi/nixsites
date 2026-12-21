using Nix.Abstractions;
using Nix.Domain.Query;
using Nix.Domain.Views;
using Nix.Persistence.Attachments;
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

    public static TheoryData<string, string, string> PetTurnForms() => new()
    {
        { AttachmentStore.Statement, AttachmentStore.PetTurnStatement, "item.id" },
        { GraphSql.WorkspaceGraph, GraphSql.WorkspaceGraphForPetTurn, "item.id" },
        { CalendarSql.WorkspaceCalendar, CalendarSql.WorkspaceCalendarForPetTurn, "child.id" },
        { CalendarSql.WorkspaceCalendar, CalendarSql.WorkspaceCalendarForPetTurn, "note.id" },
        { CalendarSql.WorkspaceCalendar, CalendarSql.WorkspaceCalendarForPetTurn, "container.id" },
        { RecurrenceSql.WorkspaceRecurrenceCandidates, RecurrenceSql.WorkspaceRecurrenceCandidatesForPetTurn, "child.id" },
        { RollupSql.AggregateChildProperties, RollupSql.AggregateChildPropertiesForPetTurn, "c.id" },
        { RollupSql.BucketChildrenByProperty, RollupSql.BucketChildrenByPropertyForPetTurn, "c.id" },
        { RollupSql.BucketChildrenByPropertyAndSeries, RollupSql.BucketChildrenByPropertyAndSeriesForPetTurn, "c.id" },
        { RollupSql.BucketChildrenByDay, RollupSql.BucketChildrenByDayForPetTurn, "c.id" },
        { SearchSql.ReadableItemsById, SearchSql.ReadableItemsByIdForPetTurn, "item.id" },
        { SearchSql.ItemsLinkingTo, SearchSql.ItemsLinkingToForPetTurn, "candidate.id" },
        { SearchSql.CoCitedItems, SearchSql.CoCitedItemsForPetTurn, "source.id" },
        { SearchSql.CoCitedItems, SearchSql.CoCitedItemsForPetTurn, "item.id" },
        { SearchSql.ItemsTitledAs, SearchSql.ItemsTitledAsForPetTurn, "item.id" },
        { BookmarkSql.ListShelf, BookmarkSql.ListShelfForPetTurn, "item.id" },
        { SiteEligibilitySql.Titles, SiteEligibilitySql.TitlesForPetTurn, "item.id" },
    };

    [Theory]
    [MemberData(nameof(PetTurnForms))]
    public void A_listing_has_a_pet_turn_form_that_drops_withheld_items_and_a_persons_form_without_the_probe(
        string person, string petTurn, string row)
    {
        Assert.Contains("AND NOT " + PetWithholdSql.WithheldAtOrAbove(row), petTurn, StringComparison.Ordinal);
        Assert.DoesNotContain("withhold", person, StringComparison.OrdinalIgnoreCase);
    }

    [Fact]
    public void A_pet_turns_query_and_aggregate_drop_withheld_rows_and_a_persons_do_not_probe()
    {
        var spec = new QuerySpec([], QueryOrder.Recency, new DateOnly(2026, 12, 5));
        var probe = "AND NOT " + PetWithholdSql.WithheldAtOrAbove("item.id");

        Assert.Contains(probe, QuerySql.Compile(spec, petTurn: true).Sql, StringComparison.Ordinal);
        Assert.Contains(probe, QuerySql.CompileAggregate(spec, new QueryAggregate("count", null), petTurn: true).Sql, StringComparison.Ordinal);
        Assert.DoesNotContain("withhold", QuerySql.Compile(spec).Sql, StringComparison.OrdinalIgnoreCase);
        Assert.DoesNotContain("withhold", QuerySql.CompileAggregate(spec, new QueryAggregate("count", null)).Sql, StringComparison.OrdinalIgnoreCase);
    }

    [Fact]
    public void The_list_source_for_a_pet_turn_is_the_items_not_withheld_at_or_above()
    {
        Assert.Contains("NOT " + PetWithholdSql.WithheldAtOrAbove("item.id"), PetWithholdSql.PetVisibleItems, StringComparison.Ordinal);
    }

    [Fact]
    public void A_copy_of_a_subtree_asks_about_the_item_what_is_above_it_and_what_is_under_it()
    {
        Assert.Contains(PetWithholdSql.WithheldAtOrAbove("@item_id"), PetWithholdSql.AnyAtAboveOrUnder, StringComparison.Ordinal);
        Assert.Contains("under_edge.ancestor_id = @item_id", PetWithholdSql.AnyAtAboveOrUnder, StringComparison.Ordinal);
        Assert.Contains(PetWithholdSql.Flagged("under"), PetWithholdSql.AnyAtAboveOrUnder, StringComparison.Ordinal);
    }

    [Theory]
    [InlineData("itemId", true)]
    [InlineData("sourceItemId", true)]
    [InlineData("containerItemId", true)]
    [InlineData("fileItemId", true)]
    [InlineData("parentId", true)]
    [InlineData("workspaceId", false)]
    [InlineData("templateId", false)]
    public void The_pet_turn_route_check_covers_every_item_id_route_value(string name, bool item)
    {
        Assert.Equal(item, Nix.Authentication.NixUnitOfWorkMiddleware.IsItemRouteValue(name));
    }
}
