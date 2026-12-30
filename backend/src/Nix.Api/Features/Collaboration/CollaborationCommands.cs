using System.Globalization;
using System.Text.Json.Nodes;
using Nix.Abstractions;
using Nix.Domain.Identity;
using Nix.Domain.Items;
using Nix.Domain.Primitives;
using Nix.Features.Items;
using Nix.Features.Workspaces;
using Nix.Messaging;
using Nix.Persistence.Collaboration;
using Nix.Persistence.Workspaces;

namespace Nix.Features.Collaboration;

internal static class CollaborationErrors
{
    internal static readonly NixError Invalid = new("collaboration.invalid", "Check the action, people, text and date.");
    internal static readonly NixError Missing = new("collaboration.not_found", "This collaboration is unavailable.");
    internal static readonly NixError Forbidden = new("collaboration.forbidden", "You cannot perform this action.");
    internal static readonly NixError Conflict = new("collaboration.conflict", "The note or discussion has changed. Refresh and try again.");
}

[System.Diagnostics.CodeAnalysis.SuppressMessage("Performance", "CA1812", Justification = "Scoped dependency injection.")]
internal sealed class CollaborationCommands(IVisibleItems visible, IPermissionResolver permissions, IItemLocks locks,
    ActivityStore activity, ReviewStore reviews, AccessRequests access,
    INixSessionContextAccessor session, AccessTokenSessionContext scope, IStructuralLock topology,
    NixDispatcher dispatcher, TimeProvider clock)
    : ICommandHandler<ChangeCollaboration, CollaborationResult>, ICommandHandler<ChangeAccess, bool>
{
    private Guid Me => (session.Current ?? throw new InvalidOperationException("A session is required.")).PrincipalId.Value;
    private static Result<CollaborationResult> Refuse(NixError error) => Result.Failure<CollaborationResult>(error);

    public async ValueTask<Result<bool>> HandleAsync(ChangeAccess command, CancellationToken cancellationToken)
    {
        if (scope.IsPetTurn || !scope.MayWrite && !scope.MayAdminister)
        {
            return Result.Failure<bool>(CollaborationErrors.Forbidden);
        }
        var (action, request, role) = command.Request;
        if (action == "request")
        {
            await access.RequestAsync(command.Workspace, cancellationToken).ConfigureAwait(false);
            return Result.Success(true);
        }
        if (!scope.MayAdminister || !await permissions.CanManageWorkspaceAsync(command.Workspace, cancellationToken).ConfigureAwait(false))
        {
            return Result.Failure<bool>(CollaborationErrors.Missing);
        }
        if (action is not ("invite" or "decline") || request is null ||
            action == "invite" && role is not ("viewer" or "commenter" or "editor"))
        {
            return Result.Failure<bool>(CollaborationErrors.Invalid);
        }
        var person = await access.LockAsync(command.Workspace, request.Value, cancellationToken).ConfigureAwait(false);
        if (person is null)
        {
            return Result.Failure<bool>(CollaborationErrors.Conflict);
        }
        if (action == "invite")
        {
            var invited = await dispatcher.SendAsync<InviteWorkspaceMember, WorkspaceInvitationSnapshot>(
                new(command.Workspace, PrincipalId.From(person.Value), role!), cancellationToken).ConfigureAwait(false);
            if (invited.IsFailure)
            {
                return Result.Failure<bool>(invited.Error);
            }
        }
        await access.DecideAsync(command.Workspace, request.Value, action == "invite" ? "invited" : "declined",
            cancellationToken).ConfigureAwait(false);
        return Result.Success(true);
    }

    public async ValueTask<Result<CollaborationResult>> HandleAsync(ChangeCollaboration command, CancellationToken cancellationToken)
    {
        var r = command.Request;
        if (!scope.MayWrite || scope.IsPetTurn)
        {
            return Refuse(CollaborationErrors.Forbidden);
        }
        if (r.Detail?.Length > 2000 || r.Detail?.Contains('\0', StringComparison.Ordinal) == true ||
            r.Targets?.Length > 20 || r.DueAt is { Year: >= 9999 } || r.Targets?.Contains(Guid.Empty) == true)
        {
            return Refuse(CollaborationErrors.Invalid);
        }
        var found = await visible.FindAsync(command.Item, ItemAccess.Read, cancellationToken, lockedDetail: "Unlock the note.").ConfigureAwait(false);
        if (found.IsFailure || !ReviewablePage.Includes(found.Value.Type) && r.Action != "checkAccess")
        {
            return Refuse(CollaborationErrors.Missing);
        }
        var item = found.Value;
        var due = r.DueAt?.ToUniversalTime();
        if (r.Action == "visit" && r.Through is > 0)
        {
            await activity.VisitAsync(item, r.Through.Value, cancellationToken).ConfigureAwait(false);
            return Result.Success(new CollaborationResult());
        }
        if (r.Action is "done" or "restore" or "snooze")
        {
            if (r.EventId is not { } subject || r.Action == "snooze" && (due is null || due <= clock.GetUtcNow()))
            {
                return Refuse(CollaborationErrors.Invalid);
            }
            var count = await activity.TriageAsync(item, subject, r.Action == "done",
                r.Action == "snooze" ? due : null, cancellationToken).ConfigureAwait(false);
            return count == 0 ? Refuse(CollaborationErrors.Missing) : Result.Success(new CollaborationResult());
        }

        var targets = r.Targets?.Distinct().ToArray() ?? [];
        if (r.Action == "checkAccess" && targets.Length <= 1)
        {
            // A sender may check the other participant in their own direct conversation.
            // This cannot be used to enumerate workspace membership.
            if (targets.Length == 1
                && !await activity.HasConversationAsync(item.WorkspaceId, targets[0], cancellationToken).ConfigureAwait(false)
                && !(scope.MayAdminister && await permissions.CanManageWorkspaceAsync(item.WorkspaceId, cancellationToken).ConfigureAwait(false)))
            {
                return Refuse(CollaborationErrors.Forbidden);
            }
            var member = targets.Length == 0 || await activity.MembersAsync(item.WorkspaceId, targets, false, cancellationToken).ConfigureAwait(false);
            return Result.Success(new CollaborationResult(HasAccess: member && !(await locks.GetStateAsync(item.Id, cancellationToken).ConfigureAwait(false)).Locked));
        }
        if (r.Action is "review" or "changes" or "approve" or "withdraw" && r.ThreadId.HasValue)
        {
            return Refuse(CollaborationErrors.Invalid);
        }
        if (r.Action == "task")
        {
            await topology.AcquireWorkspaceTopologyAsync(item.WorkspaceId, cancellationToken).ConfigureAwait(false);
        }
        // Always acquire in the same order as item moves, comment deletes and resolution.
        await reviews.LockAsync(item.Id, cancellationToken).ConfigureAwait(false);
        var latest = await visible.FindAsync(item.Id, ItemAccess.Read, cancellationToken, lockedDetail: "Unlock the note.").ConfigureAwait(false);
        if (latest.IsFailure || latest.Value.WorkspaceId != item.WorkspaceId)
        {
            return Refuse(CollaborationErrors.Missing);
        }
        if (r.ThreadId is { } thread)
        {
            var resolved = await activity.LockThreadAsync(item, thread, cancellationToken).ConfigureAwait(false);
            if (resolved is null)
            {
                return Refuse(CollaborationErrors.Missing);
            }
            if (resolved.Value && r.Action is "assign" or "task")
            {
                return Refuse(CollaborationErrors.Conflict);
            }
        }
        if (r.Action is "follow" or "unfollow")
        {
            await activity.FollowAsync(item.Id, r.ThreadId ?? item.Id.Value, r.Action == "follow", cancellationToken).ConfigureAwait(false);
            return Result.Success(new CollaborationResult());
        }
        if (!await permissions.CanCommentWorkspaceAsync(item.WorkspaceId, cancellationToken).ConfigureAwait(false))
        {
            return Refuse(CollaborationErrors.Forbidden);
        }
        if (r.Action is "task" or "review" or "decision" or "invite"
            && !await permissions.CanWriteWorkspaceAsync(item.WorkspaceId, cancellationToken).ConfigureAwait(false))
        {
            return Refuse(CollaborationErrors.Forbidden);
        }
        if (targets.Length > 0 && !await activity.MembersAsync(item.WorkspaceId, targets,
            r.Action is "assign" or "review", cancellationToken).ConfigureAwait(false))
        {
            return Refuse(new("collaboration.invalid_member", "Choose a current workspace member with the required access."));
        }
        var version = await reviews.VersionAsync(item.Id, item.WorkspaceId, cancellationToken).ConfigureAwait(false);
        if (version is null)
        {
            return Refuse(CollaborationErrors.Conflict);
        }
        var detail = r.Detail?.Trim();
        switch (r.Action)
        {
            case "review" or "approve" or "changes" or "withdraw":
                return await ReviewAsync(item, r, targets, version, cancellationToken).ConfigureAwait(false);
            case "assign" or "task" when r.ThreadId is { } threadId && targets.Length <= 1:
                var current = (await activity.ThreadsAsync(item, cancellationToken, threadId).ConfigureAwait(false))
                    .SingleOrDefault(t => t.ThreadId == threadId);
                if (current is null || current.AssignmentId != r.AssignmentId)
                {
                    return Refuse(CollaborationErrors.Conflict);
                }
                if (r.Action == "assign")
                {
                    return await SaveAsync(item, new("assign", threadId, targets, DueAt: targets.Length == 0 ? null : due), cancellationToken).ConfigureAwait(false);
                }
                if (current.TaskId.HasValue)
                {
                    return Result.Success(new CollaborationResult(TaskId: current.TaskId));
                }
                if (await activity.HasActiveTaskAsync(item, threadId, cancellationToken).ConfigureAwait(false))
                {
                    return Refuse(CollaborationErrors.Conflict);
                }
                if (string.IsNullOrWhiteSpace(detail) || detail.Length > 300)
                {
                    return Refuse(CollaborationErrors.Invalid);
                }
                var properties = new JsonObject { ["completion"] = false };
                if (current.AssigneeId is { } assignee)
                {
                    if (!await activity.MembersAsync(item.WorkspaceId, [assignee], false, cancellationToken).ConfigureAwait(false))
                    {
                        return Refuse(CollaborationErrors.Conflict);
                    }
                    properties["assignee"] = assignee.ToString("D");
                }
                if (current.DueAt is { } deadline)
                {
                    properties["due_date"] = deadline.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture);
                }
                var created = await dispatcher.SendAsync<CreateItem, Item>(new(item.WorkspaceId, "note", detail, null, properties),
                    cancellationToken).ConfigureAwait(false);
                if (created.IsFailure)
                {
                    return Refuse(created.Error);
                }
                return await SaveAsync(item, new("task", threadId, TaskId: created.Value.Id.Value), cancellationToken).ConfigureAwait(false);
            case "decision" when !string.IsNullOrWhiteSpace(detail):
                return await SaveAsync(item, new("decision", r.ThreadId, Detail: detail), cancellationToken).ConfigureAwait(false);
            case "acknowledge" or "unacknowledge" when r.ThreadId.HasValue:
                return await SaveAsync(item, new(r.Action, r.ThreadId), cancellationToken).ConfigureAwait(false);
            case "invite" when targets.Length > 0:
                return await SaveAsync(item, new("invite", r.ThreadId, targets, detail), cancellationToken).ConfigureAwait(false);
            default:
                return Refuse(CollaborationErrors.Invalid);
        }
    }

    private async Task<Result<CollaborationResult>> ReviewAsync(Item item, CollaborationAction request, Guid[] targets,
        PageVersion version, CancellationToken stop)
    {
        var current = (await reviews.CurrentAsync(item.WorkspaceId, [item.Id.Value], stop).ConfigureAwait(false)).SingleOrDefault();
        if (request.ReviewId != current?.Id || request.Version != version.Stamp)
        {
            return Refuse(CollaborationErrors.Conflict);
        }
        if (request.Action == "review")
        {
            if (current is not null && current.RequesterId != Me
                && !(scope.MayAdminister && await permissions.CanManageWorkspaceAsync(item.WorkspaceId, stop).ConfigureAwait(false)))
            {
                return Refuse(CollaborationErrors.Forbidden);
            }
            if (targets.Length == 0 || targets.Contains(Me) || request.DueAt <= clock.GetUtcNow())
            {
                return Refuse(CollaborationErrors.Invalid);
            }
            return await SaveAsync(item, new("review", Targets: targets, ReviewId: Guid.CreateVersion7(),
                Detail: request.Detail?.Trim(), DueAt: request.DueAt?.ToUniversalTime(), Version: version), stop).ConfigureAwait(false);
        }
        if (current is null)
        {
            return Refuse(CollaborationErrors.Conflict);
        }
        if (request.Action == "withdraw")
        {
            if (!scope.MayAdminister || !await permissions.CanManageWorkspaceAsync(item.WorkspaceId, stop).ConfigureAwait(false))
            {
                return Refuse(CollaborationErrors.Forbidden);
            }
        }
        else if (!current.Reviewers.Contains(Me))
        {
            return Refuse(CollaborationErrors.Forbidden);
        }
        else if (current.Status(version.Stamp) != "pending" || current.Approved.Contains(Me))
        {
            return Refuse(CollaborationErrors.Conflict);
        }
        return await SaveAsync(item, new(request.Action, Targets: request.Action == "withdraw"
            ? [.. current.Reviewers, current.RequesterId] : [current.RequesterId], ReviewId: current.Id,
            Detail: request.Detail?.Trim(), Version: version), stop).ConfigureAwait(false);
    }

    private async Task<Result<CollaborationResult>> SaveAsync(Item item, CollaborationEvent entry, CancellationToken stop)
    {
        var id = await activity.AppendAsync(item, entry, stop).ConfigureAwait(false);
        return Result.Success(new CollaborationResult(id, entry.TaskId));
    }
}
