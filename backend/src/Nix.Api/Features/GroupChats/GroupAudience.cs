using Nix.Abstractions;
using Nix.Domain.Items;

namespace Nix.Features.GroupChats;

/// <summary>Limits addressing and notification fan-out after Core has authorized the target item.</summary>
internal sealed record GroupAudience(Guid[] People, Guid[] Pets)
{
    public bool Allows(string kind, Guid id) => kind switch
    {
        "person" => People.Contains(id),
        "pet" => Pets.Contains(id),
        _ => false,
    };

    public static async ValueTask<GroupAudience?> FindAsync(IItemTree tree, Item target, Guid actor, CancellationToken cancellationToken)
    {
        var groups = await tree.EnclosingGroupsAsync(target, cancellationToken).ConfigureAwait(false);
        GroupAudience? audience = null;
        foreach (var group in groups)
        {
            // The creator is implicit in older pet-only groups. Pet ids are local to their
            // owner. A matching id in a second person's settings cannot start a pet turn.
            var saved = GroupParticipants.Read(group);
            var people = GroupParticipants.MemberIds(group, saved);
            var pets = (saved?.OwnerId ?? group.CreatedBy.Value) == actor ? (saved?.Pets ?? []).Select(pet => pet.Id) : [];
            audience = audience is null
                ? new(people, pets.ToArray())
                : new(audience.People.Intersect(people).ToArray(), audience.Pets.Intersect(pets).ToArray());
        }

        return audience;
    }
}
