using Nix.Abstractions;
using Nix.Domain.Items;
using Nix.Domain.Properties;

namespace Nix.Features.Properties;

/// <summary>
/// One bounded, breadth-first pass through an authorized workspace. Query children only for
/// already-open parents and never descend through a closed lock or an inheritance barrier.
/// </summary>
internal sealed record StructureBranch(IReadOnlyList<StructureMember> Members, bool Truncated)
{
    private const int MaximumDescendants = 200;

    internal static async ValueTask<StructureBranch> ReadAsync(
        Item root,
        PropertySchema inherited,
        IItemTree tree,
        IItemLocks locks,
        IRecordKeyStore scopes,
        AccessTokenSessionContext access,
        bool writing,
        CancellationToken cancellationToken)
    {
        var rootSchema = PropertySchemaJson.Read(root.Schema);
        var rootEffective = Merge(inherited, rootSchema);
        var members = new List<StructureMember> { new(root, 0, rootEffective, new HashSet<string>(StringComparer.Ordinal)) };
        var truncated = access.IsPetTurn && await tree.AnyWithheldFromPetsInSubtreeAsync(
            root.Id, cancellationToken).ConfigureAwait(false);

        var examined = 0;
        var level = members.ToArray();
        while (level.Length != 0)
        {
            var parents = await tree.WithChildrenAsync(
                root.WorkspaceId, [.. level.Select(m => m.Item.Id)], cancellationToken).ConfigureAwait(false);
            var next = new List<StructureMember>();
            foreach (var parent in level.Where(m => parents.Contains(m.Item.Id)))
            {
                // The workspace topology lock already covers inserts and moves during apply.
                // A property writer takes the shared half of this same lock before validation.
                if (writing)
                {
                    await scopes.LockScopeAsync(parent.Item.Id, exclusive: true, cancellationToken).ConfigureAwait(false);
                }

                var limit = MaximumDescendants + 1 - examined;
                var children = await tree.ListChildrenAsync(
                    root.WorkspaceId, parent.Item.Id, false, null,
                    limit, cancellationToken).ConfigureAwait(false);
                var locked = await locks.LockedAmongAsync(
                    [.. children.Select(c => c.Id)], cancellationToken).ConfigureAwait(false);
                foreach (var item in children)
                {
                    if (++examined > MaximumDescendants)
                    {
                        return new(members, true);
                    }

                    if (locked.Contains(item.Id)
                        && !await locks.MayReadBodyAsync(item.Id, cancellationToken).ConfigureAwait(false))
                    {
                        truncated = true;
                        continue;
                    }

                    var local = PropertySchemaJson.Read(item.Schema);
                    if (!local.Inherit)
                    {
                        continue;
                    }

                    var shadowed = local.IsEmpty
                        ? parent.Shadowed
                        : new HashSet<string>(parent.Shadowed.Concat(local.Properties.Select(p => p.Key)), StringComparer.Ordinal);
                    var child = new StructureMember(item, parent.Depth + 1, Merge(parent.Before, local), shadowed);
                    members.Add(child);
                    next.Add(child);
                }
            }

            level = [.. next];
        }

        return new(members, truncated);
    }

    internal static PropertySchema Merge(PropertySchema inherited, PropertySchema local) =>
        !local.Inherit ? local : local.IsEmpty ? inherited : PropertySchema.Merge(inherited, local);
}

internal sealed record StructureMember(Item Item, int Depth, PropertySchema Before, IReadOnlySet<string> Shadowed);
