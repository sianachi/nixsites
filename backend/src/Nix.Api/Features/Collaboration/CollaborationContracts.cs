using Nix.Abstractions;
using Nix.Domain.Items;
using Nix.Domain.Primitives;
using Nix.Domain.Tenancy;
using Nix.Messaging;
using Nix.Persistence.Collaboration;

namespace Nix.Features.Collaboration;

// Documents and collections with content tracked by the page version. Conversations
// and binary attachments have separate visibility and lifecycle rules.
internal static class ReviewablePage
{
    internal static bool Includes(string type) => type is "note" or "folder" or "spreadsheet" or "canvas";
}

internal sealed record ReadVisitSummary(Item Item) : IQuery<VisitSummary?>;
internal sealed record VisitSummary(long Through, long After, int Count, bool More, string[] Contributors);

internal sealed record ReadActivity(WorkspaceId Workspace, ItemId? Item = null, string Filter = "activity",
    long? Before = null, Guid? Person = null, DateTimeOffset? Since = null, long? After = null) : IQuery<Result<ActivityPage>>;

internal sealed record ActivityPage(IReadOnlyList<ActivityEntry> Entries, long? Before,
    IReadOnlyList<AccessRequestRow> Requests, bool CanManage, bool CanComment);

internal sealed record ReadCollaboration(ItemId Item) : IQuery<Result<CollaborationInfo>>;
internal sealed record CollaborationInfo(string Version, long? HeadSeq, bool Following, bool CanComment,
    bool CanEdit, bool CanManage, IReadOnlyList<ThreadInfo> Threads, ReviewRecord? Review, string Status);

internal sealed record CollaborationAction(string Action, Guid? ThreadId = null, Guid? EventId = null,
    Guid[]? Targets = null, string? Detail = null, DateTimeOffset? DueAt = null,
    string? Version = null, Guid? ReviewId = null, long? Through = null, Guid? AssignmentId = null);
internal sealed record ChangeCollaboration(ItemId Item, CollaborationAction Request) : ICommand<CollaborationResult>;
internal sealed record CollaborationResult(Guid? EventId = null, Guid? TaskId = null, bool? HasAccess = null);

internal sealed record AccessAction(string Action, Guid? RequestId = null, string? Role = null);
internal sealed record ChangeAccess(WorkspaceId Workspace, AccessAction Request) : ICommand<bool>;
internal sealed record CheckPageReviews(WorkspaceId Workspace, IReadOnlyList<EligiblePage> Pages) : IQuery<bool>;
