using System.Collections.Immutable;
using Nix.Domain.Views;

namespace Nix.Tests.Domain.Views;

/// <summary>A graph view's depth, filters and saved positions: what may be stored, and how it reads back.</summary>
public sealed class GraphOptionsTests
{
    private static readonly Guid First = new("6a4a4000-2222-4222-8222-6a4a40000001");
    private static readonly Guid Second = new("6a4a4000-2222-4222-8222-6a4a40000002");

    private static ViewDefinition Graph(GraphOptions? options) =>
        new("graph", "Map", ViewKind.Graph, [], null, [], null, null, false, Graph: options);

    [Fact]
    public void A_graph_with_no_options_stores_no_graph_key()
    {
        Assert.DoesNotContain("\"graph\":", ViewDefinitionsJson.Write([Graph(null)]), StringComparison.Ordinal);
        Assert.DoesNotContain("\"graph\":", ViewDefinitionsJson.Write([Graph(new GraphOptions())]), StringComparison.Ordinal);
        Assert.Null(ViewDefinitionsJson.Read(ViewDefinitionsJson.Write([Graph(null)])).Views.Single().Graph);
    }

    [Fact]
    public void Every_option_round_trips_through_storage()
    {
        var options = new GraphOptions(
            3,
            true,
            ["note", "task"],
            "status",
            [new GraphPosition(First, -12.5, 40), new GraphPosition(Second, 0, 1e6)]);

        var read = ViewDefinitionsJson.Read(ViewDefinitionsJson.Write([Graph(options)])).Views.Single().Graph!;

        Assert.Equal(3, read.Depth);
        Assert.True(read.IncludeNeighbours);
        Assert.Equal(["note", "task"], read.Types);
        Assert.Equal("status", read.ColorBy);
        Assert.True(options.Positions.SequenceEqual(read.Positions));
    }

    [Fact]
    public void A_stored_entry_this_build_cannot_use_is_dropped_without_costing_the_view()
    {
        const string stored = """
            {"views":[{"id":"g","name":"Map","kind":"graph","graph":{"depth":99,"positions":[
              {"itemId":"not-a-guid","x":1,"y":1},
              {"itemId":"6a4a4000-2222-4222-8222-6a4a40000001","x":1,"y":2},
              {"itemId":"6a4a4000-2222-4222-8222-6a4a40000001","x":3,"y":4},
              {"itemId":"6a4a4000-2222-4222-8222-6a4a40000002","x":1e9,"y":0}]}}]}
            """;

        var graph = ViewDefinitionsJson.Read(stored).Views.Single().Graph!;

        Assert.Null(graph.Depth);
        Assert.Single(graph.Positions);
        Assert.Equal(2, graph.Positions[0].Y);
    }

    [Theory]
    [InlineData(0)]
    [InlineData(11)]
    public void A_depth_outside_one_to_ten_is_refused(int depth) =>
        Assert.NotNull(new GraphOptions(depth).Refuse());

    [Fact]
    public void Too_many_positions_a_repeated_item_or_a_non_finite_or_huge_coordinate_are_refused()
    {
        var many = Enumerable.Range(0, GraphOptions.MaximumPositions + 1)
            .Select(index => new GraphPosition(Guid.NewGuid(), index, index))
            .ToImmutableArray();

        Assert.NotNull(new GraphOptions(Positions: many).Refuse());
        Assert.Null(new GraphOptions(Positions: [.. many.Take(GraphOptions.MaximumPositions)]).Refuse());
        Assert.NotNull(new GraphOptions(Positions: [new(First, 0, 0), new(First, 1, 1)]).Refuse());
        Assert.NotNull(new GraphOptions(Positions: [new(First, double.NaN, 0)]).Refuse());
        Assert.NotNull(new GraphOptions(Positions: [new(First, 0, double.PositiveInfinity)]).Refuse());
        Assert.NotNull(new GraphOptions(Positions: [new(First, GraphOptions.MaximumCoordinate + 1, 0)]).Refuse());
        Assert.Null(new GraphOptions(Positions: [new(First, -GraphOptions.MaximumCoordinate, 0)]).Refuse());
    }

    [Fact]
    public void Type_and_colour_lists_are_bounded()
    {
        Assert.NotNull(new GraphOptions(Types: [.. Enumerable.Repeat("note", GraphOptions.MaximumTypes + 1)]).Refuse());
        Assert.NotNull(new GraphOptions(Types: [""]).Refuse());
        Assert.NotNull(new GraphOptions(Types: [new string('x', GraphOptions.MaximumTypeLength + 1)]).Refuse());
        Assert.NotNull(new GraphOptions(ColorBy: new string('x', ViewDefinitionRules.MaximumKeyLength + 1)).Refuse());
        Assert.NotNull(new GraphOptions(ColorBy: string.Empty).Refuse());
        Assert.Null(new GraphOptions(5, true, ["note"], "status").Refuse());
    }

    [Fact]
    public void The_view_rules_refuse_a_graph_view_with_bad_options_and_name_the_view()
    {
        var bad = Graph(new GraphOptions(Depth: 0));

        var reason = ViewDefinitionRules.Refuse([bad], null);

        Assert.NotNull(reason);
        Assert.Contains("'Map'", reason, StringComparison.Ordinal);
        Assert.Null(ViewDefinitionRules.Refuse([Graph(new GraphOptions(2))], null));
    }
}
