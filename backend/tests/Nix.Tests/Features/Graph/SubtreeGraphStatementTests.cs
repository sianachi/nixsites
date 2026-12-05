using Nix.Persistence.Sql.Statements;

namespace Nix.Tests.Features.Graph;

/// <summary>
/// The subtree graph statement carries every filter the workspace graph carries, because both are
/// built from one node fragment, and starts from the closure of the root rather than the workspace.
/// </summary>
public sealed class SubtreeGraphStatementTests
{
    [Theory]
    [InlineData("item.workspace_id = ANY(@workspace_ids)")]
    [InlineData("item.workspace_id = @workspace_id")]
    [InlineData("item.tenant_id = @tenant_id")]
    [InlineData("item.lifecycle_state = 'active'")]
    [InlineData("item.template_id IS NULL")]
    [InlineData("FROM closed_lock_descendants AS hidden")]
    [InlineData("body_locked_nodes")]
    [InlineData("link.target_item_id IN (SELECT target.id FROM visible AS target)")]
    [InlineData("reference.target_item_id IN (SELECT target.id FROM visible AS target)")]
    public void The_subtree_statement_applies_what_the_workspace_statement_applies(string fragment)
    {
        Assert.Contains(fragment, GraphSql.WorkspaceGraph, StringComparison.Ordinal);
        Assert.Contains(fragment, GraphSql.SubtreeGraph, StringComparison.Ordinal);
    }

    [Fact]
    public void The_subtree_is_read_from_the_closure_of_the_root_down_to_the_depth()
    {
        Assert.Contains("edge.ancestor_id = @root_id", GraphSql.SubtreeGraph, StringComparison.Ordinal);
        Assert.Contains("edge.depth <= @max_depth", GraphSql.SubtreeGraph, StringComparison.Ordinal);
        Assert.Contains("@neighbours", GraphSql.SubtreeGraph, StringComparison.Ordinal);
    }

    [Fact]
    public void Only_the_pet_turn_form_withholds_items_from_pets()
    {
        Assert.DoesNotContain("withhold_edge", GraphSql.SubtreeGraph, StringComparison.Ordinal);
        Assert.Contains("withhold_edge", GraphSql.SubtreeGraphForPetTurn, StringComparison.Ordinal);
    }

    [Fact]
    public void The_workspace_statement_is_unchanged_in_what_it_filters_by_the_shared_fragment()
    {
        Assert.DoesNotContain("@root_id", GraphSql.WorkspaceGraph, StringComparison.Ordinal);
        Assert.DoesNotContain("withhold_edge", GraphSql.WorkspaceGraph, StringComparison.Ordinal);
        Assert.Contains("withhold_edge", GraphSql.WorkspaceGraphForPetTurn, StringComparison.Ordinal);
    }
}
