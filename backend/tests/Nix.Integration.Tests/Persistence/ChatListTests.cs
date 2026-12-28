using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Storage;
using Nix.Abstractions;
using Nix.Domain.Items;
using Nix.Domain.Primitives;
using Nix.Domain.Tenancy;
using Nix.Features.Conversations;
using Nix.Features.Items;
using Nix.Features.Locks;
using Nix.Features.Messages;
using Nix.Integration.Tests.Harness;
using Nix.Messaging;
using Npgsql;

namespace Nix.Integration.Tests.Persistence;

/// <summary>
/// The Chats list on real Postgres: chat notes, group chats and message thread roots a person may
/// read, and only those - nothing under a lock they have not opened, nothing trashed, no reply
/// inside a thread - with a cursor that walks the whole list once.
/// </summary>
[Collection(PostgresCollectionDefinition.Name)]
public sealed class ChatListTests(NixPostgresFixture fixture) : IAsyncLifetime
{
    private const string Password = "hunter22";
    private static readonly Guid Locker = new("6c8f1d00-3333-4333-8333-6c8f1d000001");
    private static readonly Guid OtherBrowser = new("6c8f1d00-3333-4333-8333-6c8f1d000002");
    private static CancellationToken Cancellation => TestContext.Current.CancellationToken;
    private static WorkspaceId Workspace => WorkspaceId.From(M0SchemaSeed.Alpha.WorkspaceId);
    private ItemId _threadRoot;
    private ItemId _reply;

    public async ValueTask InitializeAsync()
    {
        await fixture.ResetAsync();
        await M0SchemaSeed.SeedBothTenantsAsync(fixture);

        await CreateAsync("chat", "Open crew", null);
        var gone = await CreateAsync("chat", "Gone crew", null);
        await CreateAsync("note", "Plain note", null);
        var board = await CreateAsync("note", "Board", null);
        _threadRoot = await PostAsync(board, "Hello thread");
        _reply = await PostAsync(_threadRoot, "A reply");

        var chatNote = await CreateAsync("note", "Trip ideas", null);
        // The chat view's own schema rules are the conversation feature's; the list reads only the stored view kind.
        await ExecAsync($"UPDATE item SET views = '{{\"views\":[{{\"id\":\"chat\",\"name\":\"Chat\",\"kind\":\"chat\"}}]}}'::jsonb WHERE id = '{chatNote}'");

        var vault = await CreateAsync("note", "Vault", null);
        await CreateAsync("chat", "Hidden crew", vault);
        var locked = await SendAsync<LockItem, bool>(new LockItem(vault, Password, null));
        Assert.True(locked.IsSuccess, locked.IsFailure ? locked.Error.Message : string.Empty);

        var trashed = await SendAsync<DeleteItem, ItemId>(new DeleteItem(gone));
        Assert.True(trashed.IsSuccess, trashed.IsFailure ? trashed.Error.Message : string.Empty);
    }

    public ValueTask DisposeAsync() => ValueTask.CompletedTask;

    [Fact]
    public async Task Lists_each_kind_once_and_leaves_out_replies_plain_notes_and_the_trashed()
    {
        var page = await ListAsync(OtherBrowser, null, 50);

        Assert.Equal(
            ["Hello thread", "Open crew", "Trip ideas"],
            page.Items.Select(item => item.Title ?? string.Empty).Order(StringComparer.Ordinal));
        Assert.Equal(
            ["chat_note", "group_chat", "thread"],
            page.Items.Select(item => item.Kind).Distinct().Order(StringComparer.Ordinal));
        Assert.Null(page.NextCursor);
    }

    [Fact]
    public async Task Withholds_what_sits_under_a_lock_until_the_credential_opens_it()
    {
        Assert.DoesNotContain("Hidden crew", (await ListAsync(OtherBrowser, null, 50)).Items.Select(item => item.Title));
        Assert.Contains("Hidden crew", (await ListAsync(Locker, null, 50)).Items.Select(item => item.Title));
    }

    [Fact]
    public async Task Walks_the_whole_list_by_cursor_without_repeats_newest_change_first()
    {
        var seen = new List<ChatListItem>();
        string? cursor = null;
        do
        {
            var page = await ListAsync(OtherBrowser, cursor, 1);
            Assert.True(page.Items.Count <= 1);
            seen.AddRange(page.Items);
            cursor = page.NextCursor;
        }
        while (cursor is not null);

        Assert.Equal(3, seen.Count);
        Assert.Equal(seen.Count, seen.Select(item => item.ItemId).Distinct().Count());
        Assert.Equal(seen.OrderByDescending(item => item.UpdatedAt).Select(item => item.ItemId), seen.Select(item => item.ItemId));
    }

    [Fact]
    public async Task A_pet_token_never_sees_a_chat_withheld_from_pets_or_a_thread_in_a_withheld_container()
    {
        var withheld = await CreateAsync("chat", "Private crew", null);
        var diary = await CreateAsync("note", "Diary", null);
        await PostAsync(diary, "Dear diary");
        await ExecAsync($"UPDATE item SET settings = '{{\"withholdFromPets\":true}}'::jsonb WHERE id IN ('{withheld}', '{diary}')");

        var owner = (await ListAsync(OtherBrowser, null, 50)).Items.Select(item => item.Title).ToList();
        Assert.Contains("Private crew", owner);
        Assert.Contains("Dear diary", owner);

        var pet = (await ListAsync(OtherBrowser, null, 50, petTurn: true)).Items.Select(item => item.Title).ToList();
        Assert.DoesNotContain("Private crew", pet);
        Assert.DoesNotContain("Dear diary", pet);
        Assert.Contains("Open crew", pet);
        Assert.Contains("Hello thread", pet);
    }

    [Fact]
    public async Task A_pet_sees_only_visible_group_activity_even_when_a_withheld_message_has_replies()
    {
        var group = await CreateAsync("chat", "Project", null);
        await PostAsync(group, "Shared");
        var visible = Assert.Single((await ListAsync(OtherBrowser, null, 50)).Items, row => row.ItemId == group.Value);
        var hidden = await PostAsync(group, "Private");
        var reply = await PostAsync(hidden, "Private reply");
        await ExecAsync($$"""
            UPDATE item SET settings = '{"withholdFromPets":true}'::jsonb WHERE id = '{{hidden}}';
            INSERT INTO notification (id, tenant_id, principal_id, kind, title, body, item_id, workspace_id, created_at, dedupe_key)
            VALUES ('{{Guid.NewGuid()}}', '{{M0SchemaSeed.Alpha.TenantId}}', '{{TestTenants.AlphaPrincipal}}', 'message', 'Reply', '',
                    '{{reply}}', '{{M0SchemaSeed.Alpha.WorkspaceId}}', now(), 'withheld-group-test')
            """);

        var owner = Assert.Single((await ListAsync(OtherBrowser, null, 50)).Items, row => row.ItemId == group.Value);
        Assert.True(owner.UpdatedAt > visible.UpdatedAt);
        Assert.True(owner.Unread);
        var pet = Assert.Single((await ListAsync(OtherBrowser, null, 50, petTurn: true)).Items, row => row.ItemId == group.Value);
        Assert.Equal(visible.UpdatedAt, pet.UpdatedAt);
        Assert.False(pet.Unread);
    }

    [Fact]
    public async Task A_thread_takes_the_time_of_its_newest_reply_and_rises_to_the_top()
    {
        await CreateAsync("chat", "Later crew", null);
        Assert.Equal("Later crew", (await ListAsync(OtherBrowser, null, 50)).Items[0].Title);

        await PostAsync(_reply, "A newer reply to the reply");

        var page = await ListAsync(OtherBrowser, null, 50);
        Assert.Equal("Hello thread", page.Items[0].Title);
        Assert.True(page.Items[0].UpdatedAt > page.Items[1].UpdatedAt);
        // The cursor walks by the same time, so the thread is not met twice or skipped.
        var first = await ListAsync(OtherBrowser, null, 1);
        var second = await ListAsync(OtherBrowser, first.NextCursor, 1);
        Assert.Equal("Hello thread", first.Items[0].Title);
        Assert.Equal("Later crew", second.Items[0].Title);
    }

    [Fact]
    public async Task A_locked_group_keeps_its_title_but_hides_the_people_and_pets_from_other_credentials()
    {
        var group = await CreateAsync("chat", "Team", null);
        var roster = $$"""{"pets":[],"people":[{"id":"{{TestTenants.AlphaPrincipal}}","name":"Sam"}]}""";
        await ExecAsync($"UPDATE item SET properties = properties || jsonb_build_object('$chat', '{roster}'::text) WHERE id = '{group}'");
        var locked = await SendAsync<LockItem, bool>(new LockItem(group, Password, null));
        Assert.True(locked.IsSuccess);
        var closed = Assert.Single((await ListAsync(OtherBrowser, null, 50)).Items, row => row.ItemId == group.Value);
        Assert.Equal("Team", closed.Title);
        Assert.Null(closed.Participants);
        var open = Assert.Single((await ListAsync(Locker, null, 50)).Items, row => row.ItemId == group.Value);
        Assert.Equal("Sam", Assert.Single(open.Participants!.People!).Name);
    }

    [Fact]
    public async Task Group_messages_raise_the_group_and_show_unread_once_without_a_second_thread()
    {
        var group = await CreateAsync("chat", "Project", null);
        var message = await PostAsync(group, "First group post");
        await CreateAsync("chat", "Other group", null);
        var reply = await PostAsync(message, "Group reply");
        await ExecAsync($"""
            INSERT INTO notification (id, tenant_id, principal_id, kind, title, body, item_id, workspace_id, created_at, dedupe_key)
            VALUES ('{Guid.NewGuid()}', '{M0SchemaSeed.Alpha.TenantId}', '{TestTenants.AlphaPrincipal}', 'message', 'Reply', '',
                    '{reply}', '{M0SchemaSeed.Alpha.WorkspaceId}', now(), 'group-list-test')
            """);

        var page = await ListAsync(OtherBrowser, null, 50);
        Assert.Equal(group.Value, page.Items[0].ItemId);
        Assert.Equal("Project", Assert.Single(page.Items, item => item.Unread).Title);
        Assert.DoesNotContain(page.Items, item => item.ItemId == message.Value || item.ItemId == reply.Value);
    }

    [Fact]
    public async Task A_group_does_not_inherit_unread_or_activity_from_another_chat_saved_inside_it()
    {
        var outer = await CreateAsync("chat", "Project", null);
        var inner = await CreateAsync("chat", "Project review", outer);
        var original = Assert.Single((await ListAsync(OtherBrowser, null, 50)).Items, row => row.ItemId == outer.Value);
        var message = await PostAsync(inner, "Review this");
        await ExecAsync($"""
            INSERT INTO notification (id, tenant_id, principal_id, kind, title, body, item_id, workspace_id, created_at, dedupe_key)
            VALUES ('{Guid.NewGuid()}', '{M0SchemaSeed.Alpha.TenantId}', '{TestTenants.AlphaPrincipal}', 'message', 'Review', '',
                    '{message}', '{M0SchemaSeed.Alpha.WorkspaceId}', now(), 'nested-group-test')
            """);

        var page = await ListAsync(OtherBrowser, null, 50);
        Assert.Equal(inner.Value, Assert.Single(page.Items, row => row.Unread).ItemId);
        Assert.Equal(original.UpdatedAt, Assert.Single(page.Items, row => row.ItemId == outer.Value).UpdatedAt);
    }

    [Fact]
    public async Task A_thread_is_unread_for_the_person_with_an_unread_message_notification_on_a_reply()
    {
        Assert.DoesNotContain((await ListAsync(OtherBrowser, null, 50)).Items, item => item.Unread);

        var notification = Guid.NewGuid();
        var connection = await fixture.OpenMigratorConnectionAsync();
        await using (connection.ConfigureAwait(false))
        {
            await RawSql.ExecuteAsync(connection, null, $"""
                INSERT INTO notification (id, tenant_id, principal_id, kind, title, body, item_id, workspace_id, created_at, dedupe_key)
                VALUES ('{notification}', '{M0SchemaSeed.Alpha.TenantId}', '{TestTenants.AlphaPrincipal}', 'message', 'A reply', '',
                        '{_reply}', '{M0SchemaSeed.Alpha.WorkspaceId}', now(), 'chat-list-test')
                """);
        }

        var unread = (await ListAsync(OtherBrowser, null, 50)).Items.Where(item => item.Unread).ToList();
        Assert.Equal(["Hello thread"], unread.Select(item => item.Title));
        Assert.Equal(_threadRoot.Value, unread[0].ItemId);

        await ExecAsync($"UPDATE notification SET read_at = now() WHERE id = '{notification}'");
        Assert.DoesNotContain((await ListAsync(OtherBrowser, null, 50)).Items, item => item.Unread);
    }

    [Fact]
    public async Task Refuses_a_workspace_the_caller_cannot_read_and_a_bad_cursor()
    {
        var work = await BeginAsync(OtherBrowser);
        await using (work.ConfigureAwait(false))
        {
            var dispatcher = work.Resolve<NixDispatcher>();
            var other = await dispatcher.QueryAsync<ListChats, Result<ChatListResponse>>(
                new ListChats(M0SchemaSeed.Beta.WorkspaceId, null, 10), Cancellation);
            Assert.Equal("workspaces.not_found", other.Error.Code);

            var bad = await dispatcher.QueryAsync<ListChats, Result<ChatListResponse>>(
                new ListChats(M0SchemaSeed.Alpha.WorkspaceId, "not-a-cursor", 10), Cancellation);
            Assert.Equal("chats.invalid_cursor", bad.Error.Code);
        }
    }

    private async Task<ChatListResponse> ListAsync(Guid credential, string? cursor, int limit, bool petTurn = false)
    {
        var work = await BeginAsync(credential);
        await using (work.ConfigureAwait(false))
        {
            if (petTurn)
            {
                work.Resolve<AccessTokenSessionContext>().SetPetTurn(mayWrite: false, mayAdminister: false);
            }
            else
            {
                work.Resolve<AccessTokenSessionContext>().SetInteractive();
            }

            var result = await work.Resolve<NixDispatcher>().QueryAsync<ListChats, Result<ChatListResponse>>(
                new ListChats(M0SchemaSeed.Alpha.WorkspaceId, cursor, limit), Cancellation);
            Assert.True(result.IsSuccess, result.IsFailure ? result.Error.Message : string.Empty);
            return result.Value;
        }
    }

    private async Task<ItemId> CreateAsync(string type, string title, ItemId? parent)
    {
        // List tests can use a holder without participants. The group creation route and its directory checks have separate HTTP tests.
        var created = await SendAsync<CreateItem, Item>(
            new CreateItem(Workspace, type == "chat" ? "note" : type, title, parent, null));
        Assert.True(created.IsSuccess, created.IsFailure ? created.Error.Message : string.Empty);
        if (type == "chat")
        {
            await ExecAsync($"UPDATE item SET type = 'chat' WHERE id = '{created.Value.Id}'");
        }

        return created.Value.Id;
    }

    private async Task ExecAsync(string statement)
    {
        var work = await BeginAsync(Locker);
        await using (work.ConfigureAwait(false))
        {
            await RawSql.ExecuteAsync(
                (NpgsqlConnection)work.DbContext.Database.GetDbConnection(),
                (NpgsqlTransaction)work.Transaction.GetDbTransaction(),
                statement);
            await work.CommitAsync(Cancellation);
        }
    }

    private async Task<ItemId> PostAsync(ItemId parent, string text)
    {
        var posted = await SendAsync<PostMessage, PostedMessage>(new PostMessage(parent, new PostMessageRequest(text, null)));
        Assert.True(posted.IsSuccess, posted.IsFailure ? posted.Error.Message : string.Empty);
        return posted.Value.Message.Id;
    }

    private async Task<Result<TResult>> SendAsync<TCommand, TResult>(TCommand command)
        where TCommand : ICommand<TResult>
    {
        var work = await BeginAsync(Locker);
        await using (work.ConfigureAwait(false))
        {
            var result = await work.Resolve<NixDispatcher>().SendAsync<TCommand, TResult>(command, Cancellation);
            await work.CommitAsync(Cancellation);
            return result;
        }
    }

    private async Task<NixUnitOfWork> BeginAsync(Guid credential)
    {
        var work = await fixture.Application.BeginUnitOfWorkAsync(TestTenants.AlphaContext, Cancellation);
        work.Resolve<CredentialSessionContext>().Set(credential);
        return work;
    }
}
