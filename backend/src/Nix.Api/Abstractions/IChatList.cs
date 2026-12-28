using Nix.Domain.Tenancy;

namespace Nix.Abstractions;

/// <summary>One conversation item in a workspace: a chat note, a group chat or a message thread root.</summary>
/// <param name="Id">The item.</param>
/// <param name="Kind"><c>chat_note</c>, <c>group_chat</c> or <c>thread</c>.</param>
/// <param name="Title">The item's title, or <see langword="null"/> when never named.</param>
/// <param name="UpdatedAt">When the item last changed; for a group or thread, its newest message.</param>
/// <param name="Unread">Whether the caller has an unread message notification in this thread.</param>
/// <param name="Participants">The group's server-owned participant JSON, withheld when the item is locked.</param>
public sealed record ChatListEntry(Guid Id, string Kind, string? Title, DateTimeOffset UpdatedAt, bool Unread, string? Participants = null);

/// <summary>Lists the conversation items of one workspace the caller may read, newest change first.</summary>
public interface IChatList
{
    /// <summary>Returns up to <paramref name="limit"/> entries strictly after the keyset position.</summary>
    /// <param name="workspaceId">The workspace; the caller must already be known to read it.</param>
    /// <param name="afterAt">The last entry's change time of the previous page, or null for the first page.</param>
    /// <param name="afterId">The last entry's id of the previous page.</param>
    /// <param name="limit">The most entries to return.</param>
    /// <param name="forPet">Whether the caller is a pet, which never sees what is withheld from pets.</param>
    /// <param name="cancellationToken">Cancels the read.</param>
    /// <returns>The entries, which may be empty.</returns>
    public ValueTask<IReadOnlyList<ChatListEntry>> ListAsync(
        WorkspaceId workspaceId, DateTimeOffset? afterAt, Guid? afterId, int limit, bool forPet, CancellationToken cancellationToken);
}
