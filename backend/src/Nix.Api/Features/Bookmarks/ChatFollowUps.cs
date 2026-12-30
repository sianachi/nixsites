using System.Text.Json.Serialization;
using Microsoft.AspNetCore.Http.HttpResults;
using Microsoft.AspNetCore.Mvc;
using Nix.Abstractions;
using Nix.Abstractions.Scheduling;
using Nix.Domain.Items;
using Nix.Domain.Primitives;
using Nix.Domain.Scheduling;
using Nix.Domain.Tenancy;
using Nix.Errors;
using Nix.Features.Pets;
using Nix.Http;
using Nix.Messaging;
using Nix.Persistence.Bookmarks;
using Nix.Persistence.Items;

namespace Nix.Features.Bookmarks;

internal sealed record ListChatFollowUps(Guid? Before) : IQuery<Result<ChatFollowUpPage>>;
internal sealed record ChatFollowUpPage(IReadOnlyList<ChatFollowUpRow> Items, Guid? Before);
internal sealed record ChatFollowUpRequest(ChatAddress Target, string Action, DateTimeOffset? RemindAt = null);
internal sealed record ChangeChatFollowUp(ChatFollowUpRequest Request) : ICommand<bool>;

[System.Diagnostics.CodeAnalysis.SuppressMessage("Performance", "CA1812", Justification = "Created by scoped dependency injection.")]
internal sealed class ChatSourceAccess(ChatFollowUpStore store, IPermissionResolver permissions,
    IVisibleItems visible, NavigationTree navigation, NixDispatcher dispatcher)
{
    internal async Task<Guid[]> PetIdsAsync(CancellationToken stop)
    {
        var settings = await dispatcher.QueryAsync<GetPetSettings, PetSettingsResponse>(new(), stop).ConfigureAwait(false);
        return settings.Settings.Profiles.Select(pet => pet.Id).ToArray();
    }

    // Also used when a reminder fires, with the recipient's current session. A saved address is
    // never permission to read an item or to start a conversation with a companion.
    internal async Task<bool> MayReadAsync(ChatAddress address, CancellationToken stop)
    {
        if (!await permissions.CanReadWorkspaceAsync(WorkspaceId.From(address.WorkspaceId), stop).ConfigureAwait(false))
        {
            return false;
        }

        if (address.Kind == "pet")
        {
            // The companion keeps the transcript in this person's account. Never copy it here or
            // call a provider from the scheduler. The app resolves the opaque turn in that account.
            return (await PetIdsAsync(stop).ConfigureAwait(false)).Contains(address.ConversationId);
        }

        var message = Guid.Parse(address.MessageId);
        if (address.Kind == "direct")
        {
            return await store.CanReadDirectAsync(address, message, stop).ConfigureAwait(false);
        }

        var result = await visible.FindAsync(ItemId.From(message), ItemAccess.Read, stop,
            lockedDetail: "The message is unavailable.").ConfigureAwait(false);
        if (result.IsFailure || result.Value.WorkspaceId.Value != address.WorkspaceId || result.Value.Type != MessageItem.Type)
        {
            return false;
        }

        var path = await navigation.PathAsync(result.Value, 50, stop).ConfigureAwait(false);
        if (path is null)
        {
            return false;
        }

        var root = path[0];
        foreach (var parent in path.Skip(1))
        {
            if (root.Type != MessageItem.Type || parent.Type is not (MessageItem.Type or ChatItem.Type))
            {
                break;
            }
            root = parent;
        }

        return root.Id.Value == address.ConversationId && address.Kind == (root.Type == ChatItem.Type ? "group" : "thread");
    }
}

[System.Diagnostics.CodeAnalysis.SuppressMessage("Performance", "CA1812", Justification = "Created by scoped dependency injection.")]
internal sealed class ChatFollowUpHandler(ChatFollowUpStore store, ChatSourceAccess access, IPermissionResolver permissions,
    INixSessionContextAccessor session, AccessTokenSessionContext scope, IScheduledTriggerStore triggers,
    IPrincipalPreferencesStore preferences, TimeProvider clock)
    : IQueryHandler<ListChatFollowUps, Result<ChatFollowUpPage>>, ICommandHandler<ChangeChatFollowUp, bool>
{
    private static readonly NixError Interactive = new("chat_follow_ups.interactive_only", "Sign in through the app to manage saved messages.");
    private static readonly NixError Invalid = new("chat_follow_ups.invalid", "Choose a message and an action. Reminders need a future time.");

    public async ValueTask<Result<ChatFollowUpPage>> HandleAsync(ListChatFollowUps query, CancellationToken cancellationToken)
    {
        if (!scope.IsInteractive || scope.IsPetTurn)
        {
            return Result.Failure<ChatFollowUpPage>(Interactive);
        }

        var workspaces = await permissions.ReadableWorkspacesAsync(cancellationToken).ConfigureAwait(false);
        var pets = await access.PetIdsAsync(cancellationToken).ConfigureAwait(false);
        var rows = await store.ListAsync(workspaces, pets, query.Before, cancellationToken).ConfigureAwait(false);
        return Result.Success(new ChatFollowUpPage(rows.Take(100).ToArray(), rows.Count > 100 ? rows[99].Id : null));
    }

    public async ValueTask<Result<bool>> HandleAsync(ChangeChatFollowUp command, CancellationToken cancellationToken)
    {
        if (!scope.IsInteractive || scope.IsPetTurn)
        {
            return Result.Failure<bool>(Interactive);
        }

        var (target, action, requested) = command.Request;
        if (!Valid(target) || action is not ("bookmark" or "unbookmark" or "remind" or "cancel")
            || (action == "remind") != requested.HasValue
            || requested is { } when && (when <= clock.GetUtcNow() || when.Year >= 9999))
        {
            return Result.Failure<bool>(Invalid);
        }

        if (!await access.MayReadAsync(target, cancellationToken).ConfigureAwait(false))
        {
            return Result.Failure<bool>(new NixError("chat_follow_ups.unavailable", "The message is unavailable."));
        }

        if (action is "unbookmark" or "cancel")
        {
            var cleared = await store.ClearAsync(target, action == "unbookmark", cancellationToken).ConfigureAwait(false);
            if (cleared is { } id && action == "cancel")
            {
                await store.CancelPendingAsync(id, null, cancellationToken).ConfigureAwait(false);
            }
            return Result.Success(true);
        }

        // Round to the database's microsecond precision so a repeat PUT has exactly the same key.
        DateTimeOffset? instant = requested is { } at ? new DateTimeOffset(at.UtcTicks - at.UtcTicks % 10, TimeSpan.Zero) : null;
        var saved = await store.SetAsync(target, instant, cancellationToken).ConfigureAwait(false);
        if (instant is { } reminder)
        {
            var actor = session.Current ?? throw new InvalidOperationException("A session is required.");
            var settings = await preferences.FindAsync(actor.TenantId, actor.PrincipalId, cancellationToken).ConfigureAwait(false);
            var fireAt = settings is null ? reminder :
                ReminderQuietHours.Apply(reminder, settings.TimeZone, settings.QuietStart, settings.QuietEnd);
            var key = ChatReminderSource.Key(saved, reminder);
            await store.CancelPendingAsync(saved, key, cancellationToken).ConfigureAwait(false);
            await triggers.UpsertPendingAsync(TriggerKind.Reminder, ChatReminderSource.SourceName,
                [new DesiredTrigger(actor.TenantId, WorkspaceId.From(target.WorkspaceId), actor.PrincipalId, null, saved, fireAt, key)],
                cancellationToken).ConfigureAwait(false);
        }

        return Result.Success(true);
    }

    private static bool Valid(ChatAddress? target) =>
        target is { MessageId.Length: > 0 and <= 80 } && target.WorkspaceId != Guid.Empty && target.ConversationId != Guid.Empty
        && (target.Kind == "pet"
            ? !target.MessageId.Contains(":draft:", StringComparison.Ordinal)
              && target.MessageId.All(ch => char.IsAsciiLetterOrDigit(ch) || ch is ':' or '_' or '.' or '-')
            : target.Kind is "direct" or "group" or "thread"
              && Guid.TryParseExact(target.MessageId, "D", out var id) && id != Guid.Empty && target.MessageId == id.ToString("D"));
}

internal static class ChatFollowUpEndpoints
{
    internal static void MapChatFollowUps(this IEndpointRouteBuilder routes)
    {
        var group = routes.MapGroup("/api/v1/me/chat-follow-ups").WithTags("Bookmarks");
        group.MapGet("", List).WithName("ListChatFollowUps")
            .WithSummary("Read my saved messages and reminders in the app")
            .WithDescription("Only current, readable messages are shown. Companion turns are private references without a stored transcript.")
            .Produces<ChatFollowUpPage>().ProducesProblem(403);
        group.MapPut("", Change).WithName("ChangeChatFollowUp")
            .WithSummary("Bookmark a message or schedule a personal reminder in the app")
            .WithDescription("Choose bookmark, unbookmark, remind (with a future remindAt) or cancel. The target kind is direct, group, thread or pet. For a companion, conversationId is the owner’s companion profile ID.")
            .Produces(204).ProducesProblem(403).ProducesProblem(404).ProducesProblem(422)
            .RequireRateLimiting(RateLimitRefusal.WritesPolicyName);
    }

    private static async Task<Results<Ok<ChatFollowUpPage>, ProblemHttpResult>> List(Guid? before,
        HttpContext context, [FromServices] NixDispatcher dispatcher)
    {
        context.Response.Headers.CacheControl = "private, no-store";
        var result = await dispatcher.QueryAsync<ListChatFollowUps, Result<ChatFollowUpPage>>(new(before), context.RequestAborted).ConfigureAwait(false);
        return result.IsSuccess ? TypedResults.Ok(result.Value) : Problem(context, result.Error);
    }

    private static async Task<Results<NoContent, ProblemHttpResult>> Change(ChatFollowUpRequest request,
        HttpContext context, [FromServices] NixDispatcher dispatcher)
    {
        var result = await dispatcher.SendAsync<ChangeChatFollowUp, bool>(new ChangeChatFollowUp(request), context.RequestAborted).ConfigureAwait(false);
        return result.IsSuccess ? TypedResults.NoContent() : Problem(context, result.Error);
    }

    private static ProblemHttpResult Problem(HttpContext context, NixError error) =>
        TypedResults.Problem(ApiProblem.Create(context, error.Code switch
        {
            "chat_follow_ups.invalid" => 422,
            "chat_follow_ups.interactive_only" => 403,
            _ => 404,
        }, error.Code, "Saved message request refused", error.Message));
}

[JsonSourceGenerationOptions(PropertyNamingPolicy = JsonKnownNamingPolicy.CamelCase)]
[JsonSerializable(typeof(ChatFollowUpPage))]
[JsonSerializable(typeof(ChatFollowUpRequest))]
internal sealed partial class ChatFollowUpJson : JsonSerializerContext;
