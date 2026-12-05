using Nix.Domain.Views;

namespace Nix.Tests.Domain.Views;

public sealed class GraphPositionsTests
{
    [Fact]
    public void Hidden_positions_keep_their_slots_when_the_writer_sends_a_full_list()
    {
        var hidden = Enumerable.Range(0, 3).Select(_ => new GraphPosition(Guid.NewGuid(), 1, 1)).ToArray();
        var own = Enumerable.Range(0, GraphOptions.MaximumPositions).Select(_ => new GraphPosition(Guid.NewGuid(), 2, 2)).ToArray();
        var readable = own.Select(position => position.ItemId).ToHashSet();

        var merged = GraphPositions.KeepHidden([.. own], hidden, readable.Contains);

        Assert.Equal(GraphOptions.MaximumPositions, merged.Length);
        Assert.All(hidden, position => Assert.Contains(position, merged));
        Assert.Equal(GraphOptions.MaximumPositions - hidden.Length, merged.Count(position => readable.Contains(position.ItemId)));
    }

    [Fact]
    public void A_hidden_id_the_writer_names_keeps_its_stored_place()
    {
        var hidden = new GraphPosition(Guid.NewGuid(), 1, 1);

        var merged = GraphPositions.KeepHidden([hidden with { X = 99 }], [hidden], _ => false);

        Assert.Equal([hidden], merged);
    }
}
