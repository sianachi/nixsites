using System.Globalization;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using Nix.Abstractions;
using Nix.Domain.Content;
using Nix.Domain.Identity;
using Nix.Domain.Items;
using Nix.Domain.Notifications;
using Nix.Domain.Primitives;
using Nix.Features.GroupChats;
using Nix.Features.Items;
using Nix.Features.Pets;
using Nix.Features.Workspaces;
using Nix.Messaging;
using Nix.Persistence.Content;
using Nix.Persistence.Workspaces;

namespace Nix.Features.Messages;

/// <summary>Posts messages and lists who they can address.</summary>
public sealed class MessageHandler(
    IVisibleItems visible,
    IIdentityDirectory identities,
    IPersonalAccessTokens accessTokens,
    INixSessionContextAccessor session,
    AccessTokenSessionContext scope,
    CredentialSessionContext credential,
    NixDispatcher dispatcher,
    MessagePetRunner pets,
    IItemLocks itemLocks,
    IWorkspaceLocks workspaceLocks,
    WorkspaceAdministrationStore workspaces,
    MessagePetTurnStore turns,
    MessageAgentStore agents,
    IItemTree tree,
    PetUsageService usage,
    INotificationWriter notifications,
    IPetPreferencesStore preferences,
    TimeProvider clock)
    : ICommandHandler<PostMessage, PostedMessage>, IQueryHandler<GetMessageDirectory, Result<MessageDirectoryResponse>>
{
    private const int DirectoryLimit = 100;

    /// <summary>The most pet turns one token may start in a day.</summary>
    public const int TokenTurnsPerDay = 50;

    /// <summary>How many agent or pet messages in a row a thread takes before a token may address agents or pets again.</summary>
    public const int ThreadAgentRunLimit = 30;

    private const int InboxPage = 25;

    private static NixError NotFound => new("items.not_found", "No such item is visible.");

    private static NixError Invalid(string detail) => new("messages.invalid", detail);

    /// <inheritdoc />
    public async ValueTask<Result<PostedMessage>> HandleAsync(PostMessage command, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(command);
        var request = command.Request;
        var text = request.Text?.Trim();
        var to = request.To?.DistinctBy(address => (address.Id, address.Kind)).ToArray() ?? [];
        if (string.IsNullOrEmpty(text) || text.Length > MessageItem.MaxTextLength)
        {
            return Result.Failure<PostedMessage>(Invalid($"A message is 1 to {MessageItem.MaxTextLength:N0} characters."));
        }

        if (to.Length > MessageItem.MaxRecipients || to.Any(address => address.Kind is not ("person" or "pet" or "agent") || address.Id == Guid.Empty))
        {
            return Result.Failure<PostedMessage>(Invalid($"Address at most {MessageItem.MaxRecipients} people, companions or agents. Choose a valid recipient type for each."));
        }

        // A pet-turn credential is an agent working for the person, not the person writing.
        if (scope.IsPetTurn)
        {
            return Result.Failure<PostedMessage>(new NixError("messages.interactive_only", "Companions cannot post messages."));
        }

        // A token may address a pet or an agent only with the agents scope; for a pet the workspace switch decides what happens next.
        var petIds = to.Where(address => address.Kind == "pet").Select(address => address.Id).ToArray();
        var addressesAgents = petIds.Length > 0 || to.Any(address => address.Kind == "agent");
        var agent = !scope.IsInteractive;
        if (addressesAgents && agent && !(scope.IsTokenSession && scope.MayAgents))
        {
            return Result.Failure<PostedMessage>(scope.IsTokenSession
                ? new NixError("messages.pets_scope_required", "Addressing a companion or an agent needs a token with the agents scope.")
                : new NixError("messages.pets_interactive_only", "Only the app or a token with the agents scope can address a companion or an agent."));
        }

        if (request.PetModels is { Count: > 0 } models && (!scope.IsInteractive || scope.IsTokenSession
            || models.Count > petIds.Length
            || models.Any(entry => !petIds.Contains(entry.Key) || string.IsNullOrWhiteSpace(entry.Value)
                || entry.Value.Length > 160 || entry.Value.Any(char.IsControl))))
        {
            return Result.Failure<PostedMessage>(new NixError("messages.invalid_models", "Choose models for the companions addressed in the app."));
        }

        if (request.Discuss && DiscussRefusal(scope.IsInteractive, scope.IsTokenSession, petIds.Distinct().Count()) is { } notDiscussable)
        {
            return Result.Failure<PostedMessage>(notDiscussable);
        }

        var context = session.Current ?? throw new InvalidOperationException("No session context; the pipeline must establish one.");
        var found = await visible.FindAsync(command.ParentId, ItemAccess.Write, cancellationToken).ConfigureAwait(false);
        if (found.IsFailure)
        {
            return Result.Failure<PostedMessage>(found.Error);
        }

        var parent = found.Value;
        var audience = await GroupAudience.FindAsync(tree, parent, context.PrincipalId.Value, cancellationToken).ConfigureAwait(false);
        if (audience is not null && to.Any(address => !audience.Allows(address.Kind, address.Id)))
        {
            return Result.Failure<PostedMessage>(Invalid("Choose only people and companions in this private group."));
        }

        if (petIds.Length > 0 && await PetRefusal(parent, cancellationToken).ConfigureAwait(false) is { } refusal)
        {
            return Result.Failure<PostedMessage>(refusal);
        }

        var author = await identities.FindPrincipalByIdAsync(context.TenantId, context.PrincipalId, cancellationToken).ConfigureAwait(false);
        string? via = null;
        Guid? postingToken = scope.IsTokenSession ? credential.CredentialId : null;
        if (postingToken is { } tokenId)
        {
            via = (await accessTokens.FindOwnAsync(PersonalAccessTokenId.From(tokenId), cancellationToken).ConfigureAwait(false))?.Name;
            if (await agents.PostedByTokenAsync(tokenId, cancellationToken).ConfigureAwait(false) >= MessageAgentStore.TokenPostsPerDay)
            {
                return Result.Failure<PostedMessage>(new NixError("messages.token_message_limit", $"A token may post {MessageAgentStore.TokenPostsPerDay} messages a day. Try again later."));
            }
        }

        // An agent-and-pet exchange with no person writing from the app stops after a run; the app's own message starts it again.
        if (scope.IsTokenSession && addressesAgents && parent.Type == MessageItem.Type
            && await ThreadAgentRunAsync(parent, true, cancellationToken).ConfigureAwait(false) >= ThreadAgentRunLimit)
        {
            return Result.Failure<PostedMessage>(new NixError("messages.thread_agent_limit",
                $"The last {ThreadAgentRunLimit} messages in this thread came from agents or companions. A person must write in the app before agents or companions are addressed again."));
        }

        var group = scope.IsInteractive && !scope.IsTokenSession && audience is not null
            ? audience.People.Where(id => id != context.PrincipalId.Value).ToArray()
            : [];
        var recipients = await ResolveAsync(parent.WorkspaceId, to, group, postingToken, cancellationToken).ConfigureAwait(false);
        if (recipients.IsFailure)
        {
            return Result.Failure<PostedMessage>(recipients.Error);
        }

        // Who starts at once: the app's pets, or an agent's under policy "on"; "ask" holds them for their owner.
        var policy = petIds.Length > 0 && agent
            ? await workspaces.ReadAgentsAddressPetsAsync(parent.WorkspaceId, cancellationToken).ConfigureAwait(false)
            : "on";
        var agentToken = agent ? credential.CredentialId : null;
        if (petIds.Length > 0 && policy == "on")
        {
            if (agentToken is { } limited && await turns.StartedByTokenAsync(limited, cancellationToken).ConfigureAwait(false) + petIds.Length > TokenTurnsPerDay)
            {
                return Result.Failure<PostedMessage>(new NixError("messages.pet_turn_limit", $"A token may start {TokenTurnsPerDay} companion turns a day. Try again later."));
            }

            var budget = await usage.RequireAsync(cancellationToken).ConfigureAwait(false);
            if (budget.IsFailure)
            {
                return Result.Failure<PostedMessage>(budget.Error);
            }
        }

        var posted = await Post(parent, text, new MessageAuthor(context.PrincipalId.Value, "person", author?.DisplayName ?? "Someone", via, postingToken), recipients.Value, cancellationToken, request.Discuss, request.PetModels).ConfigureAwait(false);
        if (posted.IsFailure)
        {
            return Result.Failure<PostedMessage>(posted.Error);
        }

        if (petIds.Length == 0)
        {
            return Result.Success(new PostedMessage(posted.Value, [], null));
        }

        var (status, reason) = policy switch
        {
            "on" => ("working", null),
            "ask" => ("pending", null),
            _ => ("declined", "Agents may not address companions in this workspace."),
        };
        foreach (var petId in petIds)
        {
            await turns.AddAsync(posted.Value.Id.Value, petId, status, reason, agentToken, via, cancellationToken).ConfigureAwait(false);
            if (status == "pending")
            {
                // The held turn waits in the app, where its owner may not be looking.
                var name = (await dispatcher.QueryAsync<GetPetSettings, PetSettingsResponse>(new(), cancellationToken).ConfigureAwait(false))
                    .Settings.Profiles.FirstOrDefault(pet => pet.Id == petId)?.Name ?? "a companion";
                _ = await notifications.CreateAsync(context.PrincipalId, NotificationKind.System,
                    TextCut.Cut($"{via ?? "An agent"} wants to message {name}", 200),
                    "Approve or dismiss it on the message.", posted.Value.Id, parent.WorkspaceId,
                    $"message-pet-turn:{posted.Value.Id.Value}:{petId}", cancellationToken).ConfigureAwait(false);
            }
        }

        if (status == "working" && request.Discuss)
        {
            // DiscussRefusal let only a person in the app through, so the policy is "on" and no token is involved.
            pets.LaunchDiscussion(context, posted.Value.Id.Value, petIds);
        }
        else if (status == "working")
        {
            pets.Launch(context, posted.Value.Id.Value, petIds, agent ? new(PetUsageSources.Token(via), agentToken) : null);
        }

        return Result.Success(new PostedMessage(posted.Value, await StatesAsync(posted.Value.Id.Value, cancellationToken).ConfigureAwait(false),
            await usage.BudgetAsync(cancellationToken).ConfigureAwait(false)));
    }

    /// <summary>Why a discussion cannot start: only a person in a browser session may ask, and 2 to <see cref="MessagePetRunner.MaxDiscussionPets"/> pets must be addressed.</summary>
    public static NixError? DiscussRefusal(bool interactive, bool tokenSession, int pets) =>
        !interactive || tokenSession ? new NixError("messages.discuss_interactive_only", "Only a person in the app can start a discussion between companions.")
        : pets is < 2 or > MessagePetRunner.MaxDiscussionPets ? new NixError("messages.discuss_needs_pets", $"Address 2 to {MessagePetRunner.MaxDiscussionPets} of your companions to start a discussion.")
        : null;

    private static NixError AgentsOnly => new("messages.agents_only", "Only a token with the agents scope has an inbox.");

    /// <summary>The calling agent token's unread messages, newest first, after the message id <paramref name="after"/>. Only that token reads them.</summary>
    public async Task<Result<MessageInboxResponse>> InboxAsync(Guid? after, int? limit, CancellationToken cancellationToken)
    {
        if (!(scope.IsTokenSession && scope.MayAgents && credential.CredentialId is { } tokenId))
        {
            return Result.Failure<MessageInboxResponse>(AgentsOnly);
        }

        var size = Math.Clamp(limit ?? InboxPage, 1, 100);
        var rows = await agents.UnreadAsync(tokenId, after, size, cancellationToken).ConfigureAwait(false);
        var entries = new List<MessageInboxEntry>(rows.Count);
        foreach (var row in rows)
        {
            // What the owner can no longer read (moved to the trash, locked) is left out and stays unread.
            if (await visible.FindAsync(ItemId.From(row.MessageId), ItemAccess.Read, cancellationToken, lockedDetail: "locked").ConfigureAwait(false) is not { IsSuccess: true } found
                || MessagePetRunner.Parse(found.Value) is not { } message)
            {
                continue;
            }

            var rootId = await MessagePetRunner.ThreadRootAsync(tree, found.Value, cancellationToken).ConfigureAwait(false);
            var root = await tree.FindAsync(rootId, cancellationToken).ConfigureAwait(false);
            entries.Add(new MessageInboxEntry(found.Value.Id.Value, rootId.Value, root?.ParentId?.Value, found.Value.WorkspaceId.Value, message.Author, message.Text, found.Value.CreatedAt));
        }

        return Result.Success(new MessageInboxResponse(entries, rows.Count == size ? rows[^1].MessageId : null));
    }

    /// <summary>Marks messages read in the calling agent token's inbox. Returns how many were unread.</summary>
    public async Task<Result<MarkMessagesReadResponse>> MarkReadAsync(IReadOnlyList<Guid>? messageIds, CancellationToken cancellationToken)
    {
        if (!(scope.IsTokenSession && scope.MayAgents && credential.CredentialId is { } tokenId))
        {
            return Result.Failure<MarkMessagesReadResponse>(AgentsOnly);
        }

        var ids = messageIds?.Distinct().ToArray() ?? [];
        if (ids.Length is 0 or > 100)
        {
            return Result.Failure<MarkMessagesReadResponse>(Invalid("Name 1 to 100 messages."));
        }

        return Result.Success(new MarkMessagesReadResponse(await agents.MarkReadAsync(tokenId, ids, cancellationToken).ConfigureAwait(false)));
    }

    /// <summary>Where each pet a message addressed stands. Only the pets' owner sees any.</summary>
    public async Task<Result<MessagePetStatesResponse>> PetStates(ItemId messageId, CancellationToken cancellationToken)
    {
        if ((await visible.FindAsync(messageId, ItemAccess.Read, cancellationToken).ConfigureAwait(false)).IsFailure)
        {
            return Result.Failure<MessagePetStatesResponse>(NotFound);
        }

        return Result.Success(new MessagePetStatesResponse(await StatesAsync(messageId.Value, cancellationToken).ConfigureAwait(false)));
    }

    /// <summary>The owner approves (starts the turn, or retries one that failed for want of sharing consent) or dismisses a pet's waiting turn. Only the app can.</summary>
    public async Task<Result<MessagePetState>> Decide(ItemId messageId, Guid petId, bool approve, CancellationToken cancellationToken)
    {
        if (!scope.IsInteractive)
        {
            return Result.Failure<MessagePetState>(new NixError("messages.interactive_only", "Only the app can approve or dismiss a companion's turn."));
        }

        // A fact the pet wants remembered waits on its answered turn; it is approved or dismissed once.
        if (await turns.TakeMemoryAsync(messageId.Value, petId, cancellationToken).ConfigureAwait(false) is { } held)
        {
            if (approve)
            {
                var saved = await visible.FindAsync(messageId, ItemAccess.Read, cancellationToken).ConfigureAwait(false) is { IsSuccess: true } message
                    ? await Remember(message.Value, held, cancellationToken).ConfigureAwait(false)
                    : Result.Failure<bool>(NotFound);
                if (saved.IsFailure)
                {
                    return Result.Failure<MessagePetState>(saved.Error);
                }
            }

            return Result.Success((await StatesAsync(messageId.Value, cancellationToken).ConfigureAwait(false)).First(state => state.PetId == petId));
        }

        if (approve && await usage.RequireAsync(cancellationToken).ConfigureAwait(false) is { IsFailure: true } exhausted)
        {
            return Result.Failure<MessagePetState>(exhausted.Error);
        }

        var row = approve
            ? await turns.ClaimAsync(messageId.Value, petId, cancellationToken).ConfigureAwait(false)
            : await turns.DeclineAsync(messageId.Value, petId, cancellationToken).ConfigureAwait(false);
        if (row is null)
        {
            return Result.Failure<MessagePetState>(new NixError("messages.no_waiting_turn", "No companion is waiting on that message, or the wait has run out."));
        }

        if (approve && row.TokenId is not null
            && await visible.FindAsync(messageId, ItemAccess.Read, cancellationToken).ConfigureAwait(false) is { IsSuccess: true } found
            && await workspaces.ReadAgentsAddressPetsAsync(found.Value.WorkspaceId, cancellationToken).ConfigureAwait(false) == "off")
        {
            // The switch was turned off while the turn waited.
            const string reason = "Agents may not address companions in this workspace.";
            await turns.FinishAsync(messageId.Value, petId, "declined", reason, cancellationToken).ConfigureAwait(false);
            return Result.Failure<MessagePetState>(new NixError("messages.agents_off", reason));
        }

        if (approve)
        {
            pets.Launch(session.Current ?? throw new InvalidOperationException("No session context."), messageId.Value, [petId], new(row.TokenName is null ? PetUsageSources.App : PetUsageSources.Token(row.TokenName), row.TokenId));
        }

        return Result.Success((await StatesAsync(messageId.Value, cancellationToken).ConfigureAwait(false)).First(state => state.PetId == petId));
    }

    private async Task<IReadOnlyList<MessagePetState>> StatesAsync(Guid messageId, CancellationToken cancellationToken)
    {
        var rows = await turns.ListAsync(messageId, cancellationToken).ConfigureAwait(false);
        if (rows.Count == 0)
        {
            return [];
        }

        var settings = await dispatcher.QueryAsync<GetPetSettings, PetSettingsResponse>(new(), cancellationToken).ConfigureAwait(false);
        return [.. rows.Select(row => ToState(row, settings))];
    }

    internal async Task<IReadOnlyList<ThreadPetStates>> ThreadStatesAsync(
        IEnumerable<Item> items, CancellationToken cancellationToken)
    {
        var ids = items.Where(item => item.Type == MessageItem.Type && MessagePetRunner.Parse(item) is { AddressedPets: > 0 })
            .Select(item => item.Id.Value).ToArray();
        if (ids.Length == 0)
        {
            return [];
        }

        var byMessage = await turns.ForThreadAsync(ids, cancellationToken).ConfigureAwait(false);
        if (byMessage.Count == 0)
        {
            return [];
        }

        var settings = await dispatcher.QueryAsync<GetPetSettings, PetSettingsResponse>(new(), cancellationToken).ConfigureAwait(false);
        return [.. byMessage.Select(group => new ThreadPetStates(group.Key, [.. group.Select(row => ToState(row, settings))]))];
    }

    private static MessagePetState ToState(MessagePetTurnRow row, PetSettingsResponse settings) =>
        new(row.PetId, settings.Settings.Profiles.FirstOrDefault(pet => pet.Id == row.PetId)?.Name ?? "A companion that was removed",
            row.Status, row.Reason, row.ExpiresAt, row.Memory, row.Code);

    // The turn runs later as the poster with no workspace unlock, so refuse here, where the person is looking.
    private async Task<NixError?> PetRefusal(Item parent, CancellationToken cancellationToken)
    {
        if ((await workspaceLocks.GetStateAsync(parent.WorkspaceId, cancellationToken).ConfigureAwait(false)).PasswordProtected)
        {
            return new NixError("messages.workspace_protected", "Companions are not available in a password-protected workspace. Remove the workspace password to use them.");
        }

        return await tree.IsWithheldFromPetsAsync(parent.Id, cancellationToken).ConfigureAwait(false)
            || (await itemLocks.LockedAmongAsync([parent.Id], cancellationToken).ConfigureAwait(false)).Contains(parent.Id)
            ? new NixError("messages.pet_unavailable", "This item is withheld from companions or locked.")
            : null;
    }

    /// <summary>
    /// Saves a fact a pet learned from a message turn as one of its owner's memories, under the owner's memory mode
    /// (off saves nothing). Core records where it came from: the message, its cleaned title and who wrote it, never
    /// anything the model or a token said. Succeeds without a change when the fact is already kept or is not plain visible text.
    /// </summary>
    public async Task<Result<bool>> Remember(Item message, string text, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(message);
        ArgumentNullException.ThrowIfNull(text);
        var fact = Visible(text, PetSettingsValidation.MaxMemoryLength);
        var context = session.Current ?? throw new InvalidOperationException("No session context; the pipeline must establish one.");
        for (var attempt = 0; attempt < 3 && fact.Length > 0; attempt++)
        {
            var row = await preferences.FindAsync(context.TenantId, context.PrincipalId, cancellationToken).ConfigureAwait(false);
            var stored = row is null ? null : JsonSerializer.Deserialize(row.SettingsJson, PetJsonContext.Default.PetSettings);
            var settings = stored is null ? null : PetSettingsValidation.ForRead(stored);
            if (row is null || settings is null || settings.MemoryMode == PetMemoryModes.Off)
            {
                return Result.Failure<bool>(new NixError("messages.memory_off", "Memory is off, so nothing was saved."));
            }

            var kept = settings.Memories ?? [];
            if (kept.Any(memory => string.Equals(memory.Text, fact, StringComparison.OrdinalIgnoreCase)))
            {
                return Result.Success(true);
            }

            if (kept.Count >= PetSettingsValidation.MaxMemories)
            {
                return Result.Failure<bool>(new NixError("messages.memory_full", "The companion's memory is full, so nothing was saved."));
            }

            var parsed = MessagePetRunner.Parse(message);
            var author = parsed is { } own
                ? own.Author.Kind == "person" ? (own.Author.Via is { Length: > 0 } via ? $"You via {via}" : "You") : own.Author.Name
                : "Someone";
            var source = new PetMemorySource("message", message.Id.Value,
                Visible(ItemProperties.ReadTitle(message.Properties), 100) is { Length: > 0 } title ? title : "A message", Visible(author, 100) is { Length: > 0 } label ? label : "Someone");
            var next = settings with { Memories = [.. kept, new PetMemory(Guid.NewGuid(), fact, clock.GetUtcNow(), source)] };
            if (!PetSettingsValidation.IsValid(next))
            {
                // Failing rolls the request back, so a held fact stays held.
                return Result.Failure<bool>(new NixError("messages.memory_invalid", "The companion's settings are not valid, so nothing was saved."));
            }

            if (await preferences.SaveAsync(new PetPreferences
            {
                TenantId = context.TenantId,
                PrincipalId = context.PrincipalId,
                SettingsJson = JsonSerializer.Serialize(next, PetJsonContext.Default.PetSettings),
                Revision = row.Revision + 1,
            }, row.Revision, cancellationToken).ConfigureAwait(false))
            {
                return Result.Success(true);
            }
        }

        return fact.Length == 0 ? Result.Success(true) : Result.Failure<bool>(new NixError("pets.settings_conflict", "Companion settings changed while saving the memory."));
    }

    // Text the owner can see in Settings: invisible characters dropped, one line, cut to length.
    internal static string Visible(string text, int length)
    {
        var plain = new StringBuilder(text.Length);
        foreach (var rune in text.EnumerateRunes())
        {
            plain.Append(PetSettingsValidation.IsVisibleText(rune.ToString()) ? rune.ToString() : " ");
        }

        var line = string.Join(' ', plain.ToString().Split(' ', StringSplitOptions.RemoveEmptyEntries));
        return line.Length <= length ? line : line[..length].TrimEnd();
    }

    /// <summary>
    /// Writes one message item. The poster's own author record is built by the caller; this is also
    /// the path a pet's reply takes.
    /// </summary>
    public async Task<Result<Item>> Post(Item parent, string text, MessageAuthor author, IReadOnlyList<MessageRecipient> to, CancellationToken cancellationToken, bool discuss = false,
        IReadOnlyDictionary<Guid, string>? petModels = null)
    {
        ArgumentNullException.ThrowIfNull(parent);
        ArgumentNullException.ThrowIfNull(text);
        ArgumentNullException.ThrowIfNull(author);
        var body = new JsonObject
        {
            ["text"] = text,
            ["author"] = JsonSerializer.SerializeToNode(author, MessageJson.Default.Options),
            ["to"] = JsonSerializer.SerializeToNode(to, MessageJson.Default.Options),
        };
        if (discuss)
        {
            body["discuss"] = true;
        }

        if (petModels is { Count: > 0 })
        {
            body["petModels"] = JsonSerializer.SerializeToNode(petModels, MessageJson.Default.Options);
        }

        var line = text.ReplaceLineEndings(" ");
        var created = await dispatcher.SendAsync<CreateItem, Item>(
            new CreateItem(parent.WorkspaceId, MessageItem.Type, line.Length > 80 ? line[..80] : line, parent.Id,
                new JsonObject { [MessageItem.Key] = body.ToJsonString() })
            { MessageWrite = true },
            cancellationToken).ConfigureAwait(false);
        if (created.IsSuccess)
        {
            // An agent is told by its inbox, which it polls; nothing starts.
            foreach (var recipient in to.Where(recipient => recipient.Kind == "agent"))
            {
                await agents.AddInboxAsync(created.Value.Id.Value, recipient.Id, cancellationToken).ConfigureAwait(false);
            }

            if (author.TokenId is { } token)
            {
                await agents.RecordPostAsync(created.Value.Id.Value, token, cancellationToken).ConfigureAwait(false);
            }
        }

        return created;
    }

    /// <summary>
    /// How many of the newest messages of the thread <paramref name="message"/> belongs to came from an agent or a pet,
    /// counting back until a person's message from the app. With <paramref name="lockThread"/> the thread's lock is held
    /// to the end of the unit, so two posts cannot both count below the limit.
    /// </summary>
    public async Task<int> ThreadAgentRunAsync(Item message, bool lockThread, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(message);
        var root = await MessagePetRunner.ThreadRootAsync(tree, message, cancellationToken).ConfigureAwait(false);
        if (lockThread)
        {
            await turns.LockThreadAsync(root.Value, cancellationToken).ConfigureAwait(false);
        }

        // shortcut: the walk keeps the 500 oldest messages, so in a thread larger than that the newest are missed; upgrade to a recursive query if threads grow.
        var walked = new List<Item>();
        var pending = new Stack<Item>();
        if (await tree.FindAsync(root, cancellationToken).ConfigureAwait(false) is { } first)
        {
            pending.Push(first);
        }

        while (pending.Count > 0 && walked.Count < 500)
        {
            var current = pending.Pop();
            walked.Add(current);
            foreach (var child in await MessagePetRunner.RepliesAsync(tree, current, cancellationToken).ConfigureAwait(false))
            {
                pending.Push(child);
            }
        }

        var run = 0;
        foreach (var item in walked.OrderByDescending(item => item.CreatedAt).ThenByDescending(item => item.Id.Value))
        {
            if (MessagePetRunner.Parse(item) is not { } parsed)
            {
                continue;
            }

            if (parsed.Author is { Kind: "person", Via: null, TokenId: null })
            {
                break;
            }

            run++;
        }

        return run;
    }

    /// <inheritdoc />
    public async ValueTask<Result<MessageDirectoryResponse>> HandleAsync(GetMessageDirectory query, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(query);
        var found = await visible.FindAsync(query.ItemId, ItemAccess.Write, cancellationToken).ConfigureAwait(false);
        if (found.IsFailure)
        {
            return Result.Failure<MessageDirectoryResponse>(NotFound);
        }

        var actor = session.Current?.PrincipalId.Value ?? throw new InvalidOperationException("No session context.");
        var audience = await GroupAudience.FindAsync(tree, found.Value, actor, cancellationToken).ConfigureAwait(false);
        var search = query.Search?.Trim();
        var list = new List<MessageAddressee>();
        // The app, or a token that may address pets and agents (the agents scope), sees the person's own pets and agents; any other token sees people only.
        if (scope.IsInteractive || scope.IsTokenSession && scope.MayAgents)
        {
            var settings = await dispatcher.QueryAsync<GetPetSettings, PetSettingsResponse>(new(), cancellationToken).ConfigureAwait(false);
            list.AddRange(settings.Settings.Profiles
                .Where(pet => audience is null || audience.Allows("pet", pet.Id))
                .Where(pet => string.IsNullOrEmpty(search) || pet.Name.Contains(search, StringComparison.OrdinalIgnoreCase))
                .Select(pet => new MessageAddressee(pet.Id, pet.Name, "pet")));
            if (audience is null)
            {
                list.AddRange((await LiveAgentsAsync(scope.IsTokenSession ? credential.CredentialId : null, cancellationToken).ConfigureAwait(false))
                    .Where(token => string.IsNullOrEmpty(search) || token.Name.Contains(search, StringComparison.OrdinalIgnoreCase))
                    .Select(token => new MessageAddressee(token.Id.Value, token.Name, "agent")));
            }
        }

        var people = await dispatcher.QueryAsync<ListWorkspaceAssignablePrincipals, IReadOnlyList<Nix.Persistence.Workspaces.WorkspacePrincipalSnapshot>>(
            new(found.Value.WorkspaceId, string.IsNullOrEmpty(search) ? null : search, null, DirectoryLimit, audience?.People), cancellationToken).ConfigureAwait(false);
        list.AddRange(people.Where(person => person.Kind == "user").Select(person => new MessageAddressee(person.PrincipalId.Value, person.DisplayName, "person")));
        return Result.Success(new MessageDirectoryResponse(list));
    }

    /// <summary>The caller's own agent tokens: unrevoked, unexpired, holding the agents scope, and not the caller itself.</summary>
    private async Task<IReadOnlyList<PersonalAccessToken>> LiveAgentsAsync(Guid? self, CancellationToken cancellationToken)
    {
        var now = clock.GetUtcNow();
        return [.. (await accessTokens.ListOwnAsync(cancellationToken).ConfigureAwait(false))
            .Where(token => token.RevokedAt is null && token.ExpiresAt > now && token.Scopes.Contains(AccessTokenScopes.Agents) && token.Id.Value != self)];
    }

    private async Task<Result<IReadOnlyList<MessageRecipient>>> ResolveAsync(
        Nix.Domain.Tenancy.WorkspaceId workspaceId, MessageAddress[] to, Guid[] group, Guid? self, CancellationToken cancellationToken)
    {
        var recipients = new List<MessageRecipient>(to.Length);
        var explicitPeople = to.Where(address => address.Kind == "person").Select(address => address.Id).ToHashSet();
        var peopleIds = explicitPeople.Union(group).ToArray();
        if (peopleIds.Length > 0)
        {
            // A former member does not block the group. An explicit invalid address is still an error.
            var known = await GroupParticipants.WorkspacePeopleAsync(dispatcher, workspaceId, peopleIds, cancellationToken).ConfigureAwait(false);
            foreach (var id in peopleIds)
            {
                if (known.TryGetValue(id, out var name))
                {
                    recipients.Add(new MessageRecipient(id, "person", name));
                }
                else if (explicitPeople.Contains(id))
                {
                    return Result.Failure<IReadOnlyList<MessageRecipient>>(Invalid("Someone you addressed cannot read this item."));
                }
            }

            if (recipients.Count + to.Length - explicitPeople.Count > MessageItem.MaxRecipients)
            {
                return Result.Failure<IReadOnlyList<MessageRecipient>>(Invalid($"Address at most {MessageItem.MaxRecipients} recipients including the group."));
            }
        }

        var petIds = to.Where(address => address.Kind == "pet").Select(address => address.Id).ToArray();
        if (petIds.Length > 0)
        {
            var settings = await dispatcher.QueryAsync<GetPetSettings, PetSettingsResponse>(new(), cancellationToken).ConfigureAwait(false);
            foreach (var id in petIds)
            {
                // Only the poster's own pets; another person's pet gets the same answer as a missing one.
                if (settings.Settings.Profiles.FirstOrDefault(pet => pet.Id == id) is not { } pet)
                {
                    return Result.Failure<IReadOnlyList<MessageRecipient>>(Invalid("You can only address your own companions."));
                }

                recipients.Add(new MessageRecipient(id, "pet", pet.Name));
            }
        }

        var agentIds = to.Where(address => address.Kind == "agent").Select(address => address.Id).ToArray();
        if (agentIds.Length > 0)
        {
            var live = (await LiveAgentsAsync(self, cancellationToken).ConfigureAwait(false)).ToDictionary(token => token.Id.Value);
            foreach (var id in agentIds)
            {
                // Only the poster's own live agents; anyone else's, a revoked one and a missing one get the same answer.
                if (!live.TryGetValue(id, out var token))
                {
                    return Result.Failure<IReadOnlyList<MessageRecipient>>(Invalid("You can only address your own agents."));
                }

                recipients.Add(new MessageRecipient(id, "agent", token.Name));
            }
        }

        // Keep the poster's order: pets answer in the order they were listed.
        var order = to.Select((address, index) => (address, index)).ToDictionary(pair => pair.address, pair => pair.index);
        return Result.Success<IReadOnlyList<MessageRecipient>>(recipients.OrderBy(recipient => order.GetValueOrDefault(new MessageAddress(recipient.Id, recipient.Kind), to.Length)).ToArray());
    }
}
