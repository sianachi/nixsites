using Microsoft.EntityFrameworkCore;
using Nix.Abstractions;
using Nix.Domain.Identity;
using Nix.Domain.Items;
using Nix.Domain.Tenancy;
using Nix.Persistence.Locks;
using Nix.Persistence.Sql;
using Nix.Persistence.Sql.Statements;
using Npgsql;
using static Nix.Persistence.Sql.NixParameter;

namespace Nix.Persistence.Items;

/// <summary>
/// The item tree over Postgres: EF Core for the envelope rows, hand-written SQL for the closure.
/// </summary>
/// <remarks>
/// <para>
/// The split follows the data-access rule. An item row is envelope CRUD and LINQ expresses it
/// perfectly well; closure maintenance is three set operations whose plans have to be legible, and
/// an expression tree between the author and those plans helps nobody. Both run on the same
/// connection and the same transaction - <see cref="NixSqlExecutor"/> borrows the context's - so
/// there is one unit of work and one <c>SET LOCAL</c> tenant scope covering both.
/// </para>
/// <para>
/// <b>Everything is tenant-scoped, and every hot read states the tenant explicitly.</b> Row-level
/// security still enforces the session context the request pipeline established. The EF point
/// reads and the hand-written SQL additionally predicate or bind the tenant - not because the
/// policy might fail, but because a condition the planner can see lets it use an index instead of
/// evaluating the policy per row, and because the security model asks for the assertion as defence
/// in depth.
/// </para>
/// </remarks>
public sealed partial class ItemTree(
    NixDbContext dbContext,
    NixSqlExecutor sql,
    INixSessionContextAccessor session,
    CredentialSessionContext credential,
    AccessTokenSessionContext scope,
    TimeProvider clock)
    : IItemTree
{
    private readonly NixDbContext _dbContext = dbContext;
    private readonly NixSqlExecutor _sql = sql;
    private readonly INixSessionContextAccessor _session = session;
    private readonly CredentialSessionContext _credential = credential;
    private readonly TimeProvider _clock = clock;

    private TenantId Tenant => _session.Current?.TenantId
        ?? throw new InvalidOperationException(
            "No session context has been established for this unit of work. Every item operation "
            + "is tenant-scoped and there is no unscoped path.");

    /// <inheritdoc />
    public async ValueTask<Item?> FindAsync(ItemId id, CancellationToken cancellationToken)
    {
        var tenant = Tenant;

        // Visibility is derived from the whole path, not only the row itself. The subject
        // predicate excludes direct deletion; the proper-ancestor closure range excludes an
        // otherwise-active descendant whose ancestor is hidden. This is the closure half of the
        // store and is hand-written for the same reason as closure maintenance: the measured LINQ
        // anti-join started from every lifecycle candidate in the tenant rather than from this
        // item's descendant range.
        var item = await _dbContext.Items
            .FromSqlRaw(
                ItemVisibilitySql.FindVisible,
                Uuid("tenant_id", tenant.Value),
                Uuid("item_id", id.Value))
            .IgnoreQueryFilters()
            .TagWith("ItemTree.FindAsync")
            .FirstOrDefaultAsync(cancellationToken)
            .ConfigureAwait(false);

        // A pet turn reads as the person, so the one visible-item read every handler shares is
        // where an item withheld from pets, or anything under one, stops existing for it.
        return item is not null && scope.IsPetTurn
            && await IsWithheldFromPetsAsync(id, cancellationToken).ConfigureAwait(false)
            ? null
            : item;
    }

    /// <inheritdoc />
    public async ValueTask<IReadOnlyList<Item>> EnclosingGroupsAsync(Item target, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(target);
        if (target.ParentId is null)
        {
            return target.Type == ChatItem.Type ? [target] : [];
        }

        var groups = _dbContext.Items
            .FromSqlRaw(
                ItemVisibilitySql.EnclosingGroups,
                Uuid("tenant_id", Tenant.Value),
                Uuid("workspace_id", target.WorkspaceId.Value),
                Uuid("item_id", target.Id.Value))
            .AsNoTracking();
        if (scope.IsPetTurn)
        {
            var allowed = ListedItems();
            groups = groups.Where(group => allowed.Any(item => item.Id == group.Id));
        }

        return await groups.ToListAsync(cancellationToken).ConfigureAwait(false);
    }

    // What a listing reads from: for a pet turn, never a withheld item or anything under one.
    private IQueryable<Item> ListedItems() => scope.IsPetTurn
        ? _dbContext.Items.FromSqlRaw(PetWithholdSql.PetVisibleItems, Uuid("tenant_id", Tenant.Value))
        : _dbContext.Items;

    /// <inheritdoc />
    public async ValueTask<Item?> FindStoredAsync(ItemId id, CancellationToken cancellationToken) =>
        await _dbContext.Items
            .FirstOrDefaultAsync(item => item.TenantId == Tenant && item.Id == id, cancellationToken)
            .ConfigureAwait(false);

    /// <inheritdoc />
    public async ValueTask<bool> IsVisibleSubtreeMemberAsync(
        WorkspaceId workspaceId,
        ItemId ancestorId,
        ItemId descendantId,
        CancellationToken cancellationToken)
    {
        var ancestor = await FindAsync(ancestorId, cancellationToken).ConfigureAwait(false);
        var descendant = await FindAsync(descendantId, cancellationToken).ConfigureAwait(false);
        if (ancestor is null || descendant is null
            || ancestor.WorkspaceId != workspaceId || descendant.WorkspaceId != workspaceId)
        {
            return false;
        }

        return await _dbContext.ItemClosure.AsNoTracking().AnyAsync(
            edge => edge.TenantId == Tenant
                && edge.WorkspaceId == workspaceId
                && edge.AncestorId == ancestorId
                && edge.DescendantId == descendantId,
            cancellationToken).ConfigureAwait(false);
    }

    /// <inheritdoc />
    public async ValueTask<IReadOnlySet<ItemId>> WithChildrenAsync(
        WorkspaceId workspaceId,
        IReadOnlyList<ItemId> parents,
        CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(parents);

        if (parents.Count == 0)
        {
            return new HashSet<ItemId>();
        }

        // Hand-written, and see TreeShapeSql for the plan that decided it: the LINQ spelling reads
        // every child of every parent and deduplicates, so its cost grows with how full the
        // containers are rather than with how many were asked about.
        var ids = new Guid[parents.Count];
        for (var index = 0; index < parents.Count; index++)
        {
            ids[index] = parents[index].Value;
        }

        var found = new HashSet<ItemId>(parents.Count);

        var rows = _sql.QueryAsync<Guid, ItemIdMapper>(
            TreeShapeSql.ParentsWithChildren,
            default,
            [
                Uuid("tenant_id", Tenant.Value),
                Uuid("workspace_id", workspaceId.Value),
                UuidArray("parent_ids", ids),
            ],
            cancellationToken);

        await foreach (var id in rows.ConfigureAwait(false))
        {
            found.Add(ItemId.From(id));
        }

        return found;
    }

    /// <inheritdoc />
    public async ValueTask<IReadOnlyList<Item>> ListChildrenAsync(
        WorkspaceId workspaceId,
        ItemId? parentId,
        bool includeDeleted,
        long? afterSeq,
        int limit,
        CancellationToken cancellationToken)
    {
        var query = ListedItems()
            .Where(item => item.WorkspaceId == workspaceId && item.ParentId == parentId);

        if (!includeDeleted)
        {
            query = query.Where(item => item.LifecycleState == ItemLifecycleState.Active);
        }

        if (afterSeq is { } cursor)
        {
            query = query.Where(item => item.Seq > cursor);
        }

        return await query
            .OrderBy(item => item.Seq)
            .Take(limit)
            .ToListAsync(cancellationToken)
            .ConfigureAwait(false);
    }

    /// <inheritdoc />
    public async ValueTask<IReadOnlyList<Item>> ListDeletedAsync(
        WorkspaceId workspaceId,
        DateTimeOffset? before,
        Guid? beforeId,
        int limit,
        CancellationToken cancellationToken)
    {
        // Trashing marks only the item itself, so one under a closed lock would otherwise list its
        // title and properties to every reader; every other listing withholds it the same way.
        var closedLockParameter = await LockFilterParameters
            .ClosedLocksAsync(_sql, Tenant, _credential, _clock, cancellationToken)
            .ConfigureAwait(false);
        var closedLocks = ((Guid[])closedLockParameter.Value!).Select(ItemId.From).ToList();
        var query = ListedItems().Where(item =>
            item.WorkspaceId == workspaceId
            && item.LifecycleState == ItemLifecycleState.Deleted
            && (closedLocks.Count == 0 || !_dbContext.ItemClosure.Any(edge =>
                edge.DescendantId == item.Id && edge.Depth > 0 && closedLocks.Contains(edge.AncestorId))));

        if (before is { } cursor && beforeId is { } id)
        {
            // Compare the same pair that orders the page. EF maps the typed id as a whole.
            var cursorId = ItemId.From(id);
            query = query.Where(item => EF.Functions.LessThan(
                ValueTuple.Create(item.LastModifiedAt, item.Id),
                ValueTuple.Create(cursor, cursorId)));
        }

        return await query
            .OrderByDescending(item => item.LastModifiedAt)
            .ThenByDescending(item => item.Id)
            .Take(limit)
            .ToListAsync(cancellationToken)
            .ConfigureAwait(false);
    }

    /// <inheritdoc />
    public async ValueTask<bool> WorkspaceExistsAsync(
        WorkspaceId workspaceId,
        CancellationToken cancellationToken) =>
        await _dbContext.Workspaces
            .AnyAsync(workspace => workspace.Id == workspaceId, cancellationToken)
            .ConfigureAwait(false);

    /// <inheritdoc />
    public async ValueTask<long> NextSiblingSequenceAsync(
        WorkspaceId workspaceId,
        ItemId? parentId,
        CancellationToken cancellationToken) =>
        await _sql.ScalarAsync<long>(
            ClosureSql.NextSiblingSequence,
            [
                Uuid("tenant_id", Tenant.Value),
                Uuid("workspace_id", workspaceId.Value),
                Uuid("parent_id", parentId?.Value),
            ],
            cancellationToken).ConfigureAwait(false) ?? 0L;

    /// <inheritdoc />
    public async ValueTask<long> AllocateSiblingSequenceAsync(
        WorkspaceId workspaceId,
        ItemId? parentId,
        ItemId movingId,
        ItemId? afterId,
        CancellationToken cancellationToken)
    {
        var slot = await SlotAsync(workspaceId, parentId, movingId, afterId, cancellationToken)
            .ConfigureAwait(false);
        if (slot > 0)
        {
            return slot;
        }

        // No room between the neighbours. Spread this parent's children back out and ask once
        // more; the renumber preserves their order, so nobody reading the list sees anything move.
        await _sql.ExecuteAsync(
            ClosureSql.RenumberSiblings,
            [
                Uuid("tenant_id", Tenant.Value),
                Uuid("workspace_id", workspaceId.Value),
                Uuid("parent_id", parentId?.Value),
            ],
            cancellationToken).ConfigureAwait(false);

        slot = await SlotAsync(workspaceId, parentId, movingId, afterId, cancellationToken)
            .ConfigureAwait(false);
        if (slot > 0)
        {
            return slot;
        }

        // Only reachable when the anchor is not among these siblings at all, which the use case
        // checks for and refuses. Appending is the safe answer for a caller that got here anyway:
        // the item lands in the destination, at the end, rather than at position zero alongside
        // whatever else failed to find a slot.
        return await NextSiblingSequenceAsync(workspaceId, parentId, cancellationToken)
            .ConfigureAwait(false);
    }

    /// <inheritdoc />
    public async ValueTask InsertAsync(Item item, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(item);

        _dbContext.Items.Add(item);
        _dbContext.Entry(item).Property(row => row.Properties).CurrentValue = ConversationImportProperties.Sanitize(item.Properties, item.WorkspaceId.Value);

        // A new item starts with its workspace's defaults, whichever path created it.
        if (item.Settings is null
            && await ReadItemDefaultsAsync(item.WorkspaceId, cancellationToken).ConfigureAwait(false) is { } defaults)
        {
            _dbContext.Entry(item).Property(row => row.Settings).CurrentValue = defaults;
        }

        // A board's cards open on their conversation, so a note created under a board starts with
        // comments on unless the workspace defaults already say either way.
        if (item.Type == "note" && item.ParentId is { } parent)
        {
            var settings = _dbContext.Entry(item).Property(row => row.Settings);
            if (ItemSettings.WithCommentsOn(settings.CurrentValue) is { } withComments
                && await _dbContext.Database.SqlQuery<bool>($"""
                    SELECT jsonb_path_exists(views, '$.views[*] ? (@.kind == "board")') AS "Value"
                    FROM item WHERE id = {parent.Value} AND tenant_id = {Tenant.Value} AND views IS NOT NULL
                    """).FirstOrDefaultAsync(cancellationToken).ConfigureAwait(false))
            {
                settings.CurrentValue = withComments;
            }
        }

        await _dbContext.SaveChangesAsync(cancellationToken).ConfigureAwait(false);

        // The row has to exist before its edges do: item_closure references it both ways, and the
        // composite foreign keys are checked immediately.
        await _sql.ExecuteAsync(
            ClosureSql.InsertForNewItem,
            [
                Uuid("item_id", item.Id.Value),
                Uuid("tenant_id", item.TenantId.Value),
                Uuid("workspace_id", item.WorkspaceId.Value),
                Uuid("parent_id", item.ParentId?.Value),
            ],
            cancellationToken).ConfigureAwait(false);
    }

    /// <inheritdoc />
    public async ValueTask SetSettingsAsync(ItemId id, string patch, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(patch);

        // last_modified_at is left alone: a switch is not content. The sync trigger still marks the row.
        // Open editors subscribe to the note's discussion revision even while comments are off.
        // Advance that same cursor in the settings transaction so no separate poll is needed.
        var changed = await _dbContext.Database.ExecuteSqlInterpolatedAsync($"""
            WITH changed AS (
                UPDATE item SET settings = COALESCE(settings, jsonb_build_object()) || {patch}::jsonb
                WHERE id = {id.Value} AND tenant_id = {Tenant.Value}
                    AND settings IS DISTINCT FROM (COALESCE(settings, jsonb_build_object()) || {patch}::jsonb)
                RETURNING tenant_id, id, type
            )
            INSERT INTO note_comment_revision (tenant_id, item_id, revision)
            SELECT tenant_id, id, 1 FROM changed
            WHERE type = 'note' AND jsonb_exists_any({patch}::jsonb, ARRAY['comments', 'suggesting'])
            ON CONFLICT (tenant_id, item_id) DO UPDATE SET revision = note_comment_revision.revision + 1
            """, cancellationToken).ConfigureAwait(false);
        if (changed > 0)
        {
            _dbContext.MarkBrowserChange();
        }
    }

    /// <inheritdoc />
    public async ValueTask<bool> SetItemPetProtectionAsync(
        ItemId id, WorkspaceId workspaceId, bool withholdFromPets, CancellationToken cancellationToken) =>
        await _dbContext.Database.ExecuteSqlInterpolatedAsync($"""
            UPDATE item
            SET settings = (CASE WHEN jsonb_typeof(settings) = 'object' THEN settings ELSE jsonb_build_object() END)
                || jsonb_build_object('withholdFromPets', {withholdFromPets})
            WHERE id = {id.Value} AND tenant_id = {Tenant.Value} AND workspace_id = {workspaceId.Value}
            """, cancellationToken).ConfigureAwait(false) == 1;

    /// <inheritdoc />
    public async ValueTask<bool> AnyItemsWithheldFromPetsAsync(
        WorkspaceId workspaceId, CancellationToken cancellationToken) =>
        await _dbContext.Database.SqlQuery<bool>($"""
            SELECT EXISTS (
                SELECT 1 FROM item
                WHERE tenant_id = {Tenant.Value} AND workspace_id = {workspaceId.Value}
                    AND jsonb_typeof(settings) = 'object' AND settings ? 'withholdFromPets'
                    AND (settings -> 'withholdFromPets') IS DISTINCT FROM 'false'::jsonb
            ) AS "Value"
            """).SingleAsync(cancellationToken).ConfigureAwait(false);

    /// <inheritdoc />
    public async ValueTask<bool> IsWithheldFromPetsAsync(ItemId itemId, CancellationToken cancellationToken) =>
        await _dbContext.Database
            .SqlQueryRaw<bool>(PetWithholdSql.IsWithheld, Uuid("tenant_id", Tenant.Value), Uuid("item_id", itemId.Value))
            .SingleAsync(cancellationToken).ConfigureAwait(false);

    /// <inheritdoc />
    public async ValueTask<bool> AnyWithheldFromPetsInSubtreeAsync(ItemId itemId, CancellationToken cancellationToken) =>
        await _dbContext.Database
            .SqlQueryRaw<bool>(PetWithholdSql.AnyAtAboveOrUnder, Uuid("tenant_id", Tenant.Value), Uuid("item_id", itemId.Value))
            .SingleAsync(cancellationToken).ConfigureAwait(false);

    /// <inheritdoc />
    public async ValueTask<long?> ReadPetRevisionAsync(
        WorkspaceId workspaceId, ItemId id, bool pin, CancellationToken cancellationToken) =>
        await (pin
            ? _dbContext.Database.SqlQuery<long?>($"""
                SELECT xmin::text::bigint AS "Value" FROM item
                WHERE tenant_id = {Tenant.Value} AND workspace_id = {workspaceId.Value} AND id = {id.Value}
                FOR NO KEY UPDATE
                """)
            : _dbContext.Database.SqlQuery<long?>($"""
                SELECT xmin::text::bigint AS "Value" FROM item
                WHERE tenant_id = {Tenant.Value} AND workspace_id = {workspaceId.Value} AND id = {id.Value}
                """)).SingleOrDefaultAsync(cancellationToken).ConfigureAwait(false);

    private readonly Dictionary<WorkspaceId, string?> _itemDefaults = [];

    /// <inheritdoc />
    public async ValueTask<string?> ReadItemDefaultsAsync(WorkspaceId workspaceId, CancellationToken cancellationToken)
    {
        // Cached per request: an import creates many items in one workspace.
        if (_itemDefaults.TryGetValue(workspaceId, out var cached))
        {
            return cached;
        }

        var stored = await _dbContext.Database.SqlQuery<string>($"""
            SELECT item_defaults::text AS "Value" FROM workspace
            WHERE tenant_id = {Tenant.Value} AND workspace_id = {workspaceId.Value}
            """).FirstOrDefaultAsync(cancellationToken).ConfigureAwait(false);
        return _itemDefaults[workspaceId] = stored;
    }

    /// <inheritdoc />
    public async ValueTask UpdatePropertiesAsync(
        ItemId id,
        string properties,
        PrincipalId actor,
        DateTimeOffset at,
        CancellationToken cancellationToken) =>
        _ = await WritePropertiesAsync(id, null, properties, actor, at, cancellationToken).ConfigureAwait(false);

    /// <inheritdoc />
    public ValueTask<bool> TryUpdatePropertiesAsync(
        Item original, string properties, PrincipalId actor, DateTimeOffset at, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(original);
        return WritePropertiesAsync(original.Id, original, properties, actor, at, cancellationToken);
    }

    private async ValueTask<bool> WritePropertiesAsync(
        ItemId id, Item? original, string properties, PrincipalId actor, DateTimeOffset at, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(properties);

        // A patch or rename can have read the old bag before a migration acquired the lock.
        // Compare it in the update itself so a waiting writer cannot restore migrated values.
        var written = await _dbContext.Database.ExecuteSqlInterpolatedAsync($"""
            UPDATE item SET properties = ({properties}::jsonb - '$chat_config') ||
                CASE WHEN properties ? '$chat_config' THEN jsonb_build_object('$chat_config', properties -> '$chat_config') ELSE jsonb_build_object() END,
                last_modified_by = {actor.Value}, last_modified_at = {at}
            WHERE id = {id.Value} AND tenant_id = {Tenant.Value}
              AND ({original is null} OR (workspace_id = {original?.WorkspaceId.Value}::uuid
                    AND parent_id IS NOT DISTINCT FROM {original?.ParentId?.Value}::uuid
                    AND lifecycle_state = 'active'
                    AND properties IS NOT DISTINCT FROM {original?.Properties}::jsonb))
            """, cancellationToken).ConfigureAwait(false);
        return written == 1;
    }

    /// <inheritdoc />
    public async ValueTask UpdateConversationConfigurationAsync(ItemId id, string configuration,
        PrincipalId actor, DateTimeOffset at, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(configuration);
        await _dbContext.Database.ExecuteSqlInterpolatedAsync($"""
            UPDATE item SET properties = jsonb_set(COALESCE(properties, jsonb_build_object()), ARRAY['$chat_config'], to_jsonb({configuration}::text)),
                last_modified_by = {actor.Value}, last_modified_at = {at}
            WHERE id = {id.Value} AND tenant_id = {Tenant.Value}
            """, cancellationToken).ConfigureAwait(false);
    }

    /// <inheritdoc />
    public async ValueTask TouchAsync(
        ItemId id,
        PrincipalId actor,
        DateTimeOffset at,
        CancellationToken cancellationToken) =>
        await _dbContext.Items
            .Where(item => item.Id == id)
            .ExecuteUpdateAsync(
                update => update
                    .SetProperty(item => item.LastModifiedBy, actor)
                    .SetProperty(item => item.LastModifiedAt, at),
                cancellationToken)
            .ConfigureAwait(false);

    /// <inheritdoc />
    public async ValueTask UpdateSchemaAsync(
        ItemId id,
        string? schema,
        PrincipalId actor,
        DateTimeOffset at,
        CancellationToken cancellationToken) =>
        await _dbContext.Items
            .Where(item => item.Id == id)
            .ExecuteUpdateAsync(
                update => update
                    .SetProperty(item => item.Schema, schema)
                    .SetProperty(item => item.LastModifiedBy, actor)
                    .SetProperty(item => item.LastModifiedAt, at),
                cancellationToken)
            .ConfigureAwait(false);

    /// <inheritdoc />
    public async ValueTask UpdateViewsAsync(
        ItemId id,
        string? views,
        PrincipalId actor,
        DateTimeOffset at,
        CancellationToken cancellationToken)
    {
        await _dbContext.Items
            .Where(item => item.Id == id)
            .ExecuteUpdateAsync(
                update => update
                    .SetProperty(item => item.Views, views)
                    .SetProperty(item => item.LastModifiedBy, actor)
                    .SetProperty(item => item.LastModifiedAt, at),
                cancellationToken)
            .ConfigureAwait(false);
        await TurnOnBoardCardCommentsAsync(id, cancellationToken).ConfigureAwait(false);
    }

    // Gaining a board view makes the children cards: notes nobody has set comments on get them on.
    // An explicit off (the key is present) is left alone. Moving a note under a board does not do this.
    private async ValueTask TurnOnBoardCardCommentsAsync(ItemId parent, CancellationToken cancellationToken) =>
        await _dbContext.Database.ExecuteSqlInterpolatedAsync($"""
            UPDATE item c
            SET settings = COALESCE(c.settings, jsonb_build_object()) || jsonb_build_object('comments', true)
            FROM item p
            WHERE p.id = {parent.Value} AND p.tenant_id = {Tenant.Value}
              AND jsonb_path_exists(p.views, '$.views[*] ? (@.kind == "board")')
              AND c.tenant_id = p.tenant_id AND c.parent_id = p.id AND c.type = 'note'
              AND NOT jsonb_exists(COALESCE(c.settings, jsonb_build_object()), 'comments')
            """, cancellationToken).ConfigureAwait(false);

    /// <inheritdoc />
    public async ValueTask<bool> TryUpdateSchemaAsync(
        ItemId id,
        WorkspaceId workspaceId,
        string? expectedSchema,
        string? schema,
        PrincipalId actor,
        DateTimeOffset at,
        CancellationToken cancellationToken)
    {
        var tenant = Tenant;
        var changed = await _dbContext.Items
            .Where(item => item.TenantId == tenant && item.Id == id
                && item.WorkspaceId == workspaceId && item.LifecycleState == ItemLifecycleState.Active
                && item.Schema == expectedSchema)
            .TagWith("ItemTree.TryUpdateSchemaAsync")
            .ExecuteUpdateAsync(
                update => update
                    .SetProperty(item => item.Schema, schema)
                    .SetProperty(item => item.LastModifiedBy, actor)
                    .SetProperty(item => item.LastModifiedAt, at),
                cancellationToken)
            .ConfigureAwait(false);
        return changed == 1;
    }

    /// <inheritdoc />
    public async ValueTask<bool> TryUpdateViewsAsync(
        ItemId id,
        WorkspaceId workspaceId,
        string? expectedViews,
        string? views,
        PrincipalId actor,
        DateTimeOffset at,
        CancellationToken cancellationToken)
    {
        var tenant = Tenant;
        var changed = await _dbContext.Items
            .Where(item => item.TenantId == tenant && item.Id == id
                && item.WorkspaceId == workspaceId && item.LifecycleState == ItemLifecycleState.Active
                && item.Views == expectedViews)
            .TagWith("ItemTree.TryUpdateViewsAsync")
            .ExecuteUpdateAsync(
                update => update
                    .SetProperty(item => item.Views, views)
                    .SetProperty(item => item.LastModifiedBy, actor)
                    .SetProperty(item => item.LastModifiedAt, at),
                cancellationToken)
            .ConfigureAwait(false);
        if (changed == 1)
        {
            await TurnOnBoardCardCommentsAsync(id, cancellationToken).ConfigureAwait(false);
        }

        return changed == 1;
    }

    /// <inheritdoc />
    public async ValueTask<bool> WouldCreateCycleAsync(
        ItemId id,
        ItemId parentId,
        CancellationToken cancellationToken) =>
        await _sql.ScalarAsync<bool>(
            ClosureSql.WouldCreateCycle,
            [
                Uuid("tenant_id", Tenant.Value),
                Uuid("item_id", id.Value),
                Uuid("parent_id", parentId.Value),
            ],
            cancellationToken).ConfigureAwait(false) ?? false;

    /// <inheritdoc />
    public async ValueTask ReparentAsync(
        ItemId id,
        ItemId? newParentId,
        long seq,
        PrincipalId actor,
        DateTimeOffset at,
        CancellationToken cancellationToken)
    {
        var item = await _dbContext.Items
            .FirstOrDefaultAsync(candidate => candidate.Id == id, cancellationToken)
            .ConfigureAwait(false)
            ?? throw new InvalidOperationException(
                $"Item {id} vanished between the caller's check and this write. The use case is "
                + "expected to have found it inside this transaction.");

        // Detach first, then attach. Between the two the subtree is a root, which is a state no
        // reader may observe - both statements run inside the caller's transaction, so none can.
        await _sql.ExecuteAsync(
            ClosureSql.DetachSubtree,
            [Uuid("tenant_id", Tenant.Value), Uuid("item_id", id.Value)],
            cancellationToken).ConfigureAwait(false);

        await _dbContext.Items
            .Where(candidate => candidate.Id == id)
            .ExecuteUpdateAsync(
                update => update
                    .SetProperty(candidate => candidate.ParentId, newParentId)
                    .SetProperty(candidate => candidate.Seq, seq)
                    .SetProperty(candidate => candidate.LastModifiedBy, actor)
                    .SetProperty(candidate => candidate.LastModifiedAt, at),
                cancellationToken)
            .ConfigureAwait(false);

        // Moving to the workspace root leaves the subtree's internal edges and its self-edges,
        // which is the whole of its closure when it has no ancestors.
        if (newParentId is { } parentId)
        {
            await _sql.ExecuteAsync(
                ClosureSql.AttachSubtree,
                [
                    Uuid("tenant_id", Tenant.Value),
                    Uuid("workspace_id", item.WorkspaceId.Value),
                    Uuid("item_id", id.Value),
                    Uuid("parent_id", parentId.Value),
                ],
                cancellationToken).ConfigureAwait(false);
        }
    }

    /// <inheritdoc />
    public async ValueTask ReparentChildrenAsync(
        WorkspaceId workspaceId,
        ItemId itemId,
        ItemId? newParentId,
        PrincipalId actor,
        DateTimeOffset at,
        CancellationToken cancellationToken)
    {
        // ReparentAsync's detach, attach and update, once for the whole set. The children are
        // found by their parent pointer, so the update that changes it comes last.
        await _sql.ExecuteAsync(
            ClosureSql.DetachChildren,
            [Uuid("tenant_id", Tenant.Value), Uuid("workspace_id", workspaceId.Value), Uuid("item_id", itemId.Value)],
            cancellationToken).ConfigureAwait(false);

        if (newParentId is { } parentId)
        {
            await _sql.ExecuteAsync(
                ClosureSql.AttachChildren,
                [
                    Uuid("tenant_id", Tenant.Value),
                    Uuid("workspace_id", workspaceId.Value),
                    Uuid("item_id", itemId.Value),
                    Uuid("parent_id", parentId.Value),
                ],
                cancellationToken).ConfigureAwait(false);
        }

        await _sql.ExecuteAsync(
            ClosureSql.ReparentChildren,
            [
                Uuid("tenant_id", Tenant.Value),
                Uuid("workspace_id", workspaceId.Value),
                Uuid("item_id", itemId.Value),
                Uuid("parent_id", newParentId?.Value),
                Uuid("actor", actor.Value),
                NixParameter.Timestamp("at", at),
            ],
            cancellationToken).ConfigureAwait(false);
    }

    /// <inheritdoc />
    public async ValueTask SetLifecycleAsync(
        ItemId id,
        ItemLifecycleState state,
        PrincipalId actor,
        DateTimeOffset at,
        CancellationToken cancellationToken)
    {
        if (state != ItemLifecycleState.Active)
        {
            await new AdvisoryLocks(_dbContext).LockItemStateAsync(id, cancellationToken).ConfigureAwait(false);
            var current = await FindStoredAsync(id, cancellationToken).ConfigureAwait(false);
            var interrupted = ConversationImportProperties.InterruptConfiguration(current?.Properties);
            if (interrupted is not null)
            {
                await UpdateConversationConfigurationAsync(id, interrupted, actor, at, cancellationToken).ConfigureAwait(false);
            }
        }
        await _dbContext.Items
            .Where(item => item.Id == id)
            .ExecuteUpdateAsync(update => update
                .SetProperty(item => item.LifecycleState, state)
                .SetProperty(item => item.LastModifiedBy, actor)
                .SetProperty(item => item.LastModifiedAt, at), cancellationToken).ConfigureAwait(false);
    }

    /// <summary>
    /// Asks the database for a free position, returning zero when there is none.
    /// </summary>
    /// <remarks>
    /// Zero doubles as "no room" because the numbering scheme never produces it: positions start at
    /// a gap and halving a positive minimum stops at one. The alternative - a nullable scalar -
    /// boxes on every call to say something the value range already says.
    /// </remarks>
    private async ValueTask<long> SlotAsync(
        WorkspaceId workspaceId,
        ItemId? parentId,
        ItemId movingId,
        ItemId? afterId,
        CancellationToken cancellationToken)
    {
        if (afterId is { } anchor)
        {
            return await _sql.ScalarAsync<long>(
                ClosureSql.SequenceSlotAfter,
                [
                    Uuid("tenant_id", Tenant.Value),
                    Uuid("workspace_id", workspaceId.Value),
                    Uuid("parent_id", parentId?.Value),
                    Uuid("item_id", movingId.Value),
                    Uuid("after_id", anchor.Value),
                ],
                cancellationToken).ConfigureAwait(false) ?? 0L;
        }

        return await _sql.ScalarAsync<long>(
            ClosureSql.SequenceSlotFirst,
            [
                Uuid("tenant_id", Tenant.Value),
                Uuid("workspace_id", workspaceId.Value),
                Uuid("parent_id", parentId?.Value),
                Uuid("item_id", movingId.Value),
            ],
            cancellationToken).ConfigureAwait(false) ?? 0L;
    }

    /// <summary>Reads a single uuid column.</summary>
    private readonly struct ItemIdMapper : INixRowMapper<Guid>
    {
        /// <inheritdoc />
        public Guid Map(NpgsqlDataReader reader)
        {
            ArgumentNullException.ThrowIfNull(reader);
            return reader.GetGuid(0);
        }
    }
}
