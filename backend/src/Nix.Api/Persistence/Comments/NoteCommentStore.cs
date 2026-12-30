using Microsoft.EntityFrameworkCore;
using Nix.Abstractions;
using Nix.Domain.Comments;
using Nix.Domain.Identity;
using Nix.Domain.Items;

namespace Nix.Persistence.Comments;

/// <inheritdoc />
public sealed class NoteCommentStore(NixDbContext db, INixSessionContextAccessor session) : INoteComments
{
    /// <inheritdoc />
    public async Task<IReadOnlyList<NoteComment>> ListAsync(ItemId itemId, CancellationToken cancellationToken) =>
        // Older installations could admit concurrent writes across the limit. Enforce
        // capacity on insert and keep every committed reply readable on upgrade.
        await Ordered(itemId).ToListAsync(cancellationToken).ConfigureAwait(false);

    /// <inheritdoc />
    public async Task<IReadOnlyList<NoteComment>> ListThreadAsync(ItemId itemId, Guid threadId, CancellationToken cancellationToken) =>
        await Ordered(itemId).Where(comment => comment.ThreadId == threadId)
            .ToListAsync(cancellationToken).ConfigureAwait(false);

    private IOrderedQueryable<NoteComment> Ordered(ItemId itemId) =>
        db.Set<NoteComment>().AsNoTracking().Where(comment => comment.ItemId == itemId)
            .OrderBy(comment => comment.CreatedAt).ThenBy(comment => comment.Id);

    /// <inheritdoc />
    public async Task<NoteComment?> FindAsync(ItemId itemId, Guid commentId, CancellationToken cancellationToken) =>
        await db.Set<NoteComment>().AsTracking()
            .SingleOrDefaultAsync(comment => comment.ItemId == itemId && comment.Id == commentId, cancellationToken)
            .ConfigureAwait(false);

    /// <inheritdoc />
    public async Task<int> CountAsync(ItemId itemId, CancellationToken cancellationToken) =>
        await db.Set<NoteComment>().CountAsync(comment => comment.ItemId == itemId, cancellationToken).ConfigureAwait(false);

    /// <inheritdoc />
    public async Task AddAsync(NoteComment comment, CancellationToken cancellationToken)
    {
        db.Set<NoteComment>().Add(comment);
        await SaveAsync(cancellationToken).ConfigureAwait(false);
    }

    /// <inheritdoc />
    public async Task SaveAsync(CancellationToken cancellationToken)
    {
        await db.SaveChangesAsync(cancellationToken).ConfigureAwait(false);
        db.MarkBrowserChange();
    }

    /// <inheritdoc />
    public async Task DeleteAsync(ItemId itemId, Guid commentId, CancellationToken cancellationToken)
    {
        await db.Set<NoteComment>().Where(comment => comment.ItemId == itemId && comment.Id == commentId)
            .ExecuteDeleteAsync(cancellationToken).ConfigureAwait(false);
        db.MarkBrowserChange();
    }

    /// <inheritdoc />
    public async Task<(long Revision, ItemSettings Settings)> DiscussionAsync(ItemId itemId, CancellationToken cancellationToken)
    {
        var tenant = (session.Current ?? throw new InvalidOperationException("A session is required.")).TenantId;
        var current = await db.Items.AsNoTracking()
            .Where(item => item.TenantId == tenant && item.Id == itemId)
            .Select(item => new
            {
                item.Settings,
                Revision = db.Set<NoteCommentRevision>().Where(row => row.ItemId == item.Id)
                    .Select(row => row.Revision).FirstOrDefault(),
            })
            .SingleOrDefaultAsync(cancellationToken).ConfigureAwait(false);
        return (current?.Revision ?? 0, ItemSettings.Read(current?.Settings));
    }

    /// <inheritdoc />
    public async Task<long> RevisionAsync(ItemId itemId, CancellationToken cancellationToken) =>
        await db.Set<NoteCommentRevision>().AsNoTracking()
            .Where(row => row.ItemId == itemId)
            .Select(row => row.Revision)
            .SingleOrDefaultAsync(cancellationToken).ConfigureAwait(false);

    /// <inheritdoc />
    public async Task<IReadOnlyDictionary<Guid, string>> NamesAsync(IReadOnlyCollection<Guid> principalIds, CancellationToken cancellationToken)
    {
        var ids = principalIds.Select(PrincipalId.From).ToList();
        var tenant = (session.Current ?? throw new InvalidOperationException("A session is required.")).TenantId;
        var rows = await db.Set<Principal>().AsNoTracking()
            .Where(principal => principal.TenantId == tenant && ids.Contains(principal.Id))
            .Select(principal => new { principal.Id, principal.DisplayName })
            .ToListAsync(cancellationToken).ConfigureAwait(false);
        return rows.ToDictionary(row => row.Id.Value, row => row.DisplayName);
    }
}
