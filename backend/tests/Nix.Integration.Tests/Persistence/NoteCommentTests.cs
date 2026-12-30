using System.Globalization;
using Nix.Abstractions;
using Nix.Abstractions.Scheduling;
using Nix.Domain.Identity;
using Nix.Domain.Items;
using Nix.Domain.Primitives;
using Nix.Domain.Scheduling;
using Nix.Domain.Tenancy;
using Nix.Features.Comments;
using Nix.Features.Items;
using Nix.Integration.Tests.Harness;
using Nix.Messaging;

namespace Nix.Integration.Tests.Persistence;

/// <summary>
/// Note comments: who may write, who may change what, what a lock and the trash do, who is told,
/// and how a watcher learns of a change.
/// </summary>
[Collection(PostgresSecondaryCollectionDefinition.Name)]
public sealed class NoteCommentTests : IAsyncLifetime
{
    private static readonly Guid Note = new("c0c0c000-4444-4444-8444-c0c0c0000001");
    private static readonly Guid LockedNote = new("c0c0c000-4444-4444-8444-c0c0c0000002");
    private static readonly Guid TrashedNote = new("c0c0c000-4444-4444-8444-c0c0c0000003");
    private static readonly Guid TrashedParent = new("c0c0c000-4444-4444-8444-c0c0c0000004");
    private static readonly Guid UnderTrashed = new("c0c0c000-4444-4444-8444-c0c0c0000005");
    private static readonly Guid Viewer = new("c0c0c000-4444-4444-8444-c0c0c0000011");
    private static readonly Guid Commenter = new("c0c0c000-4444-4444-8444-c0c0c0000012");
    private static readonly Guid Editor = new("c0c0c000-4444-4444-8444-c0c0c0000013");
    private static readonly Guid Stranger = new("c0c0c000-4444-4444-8444-c0c0c0000014");

    private readonly NixPostgresFixture _fixture;

    public NoteCommentTests(NixPostgresFixture fixture) => _fixture = fixture;

    private static CancellationToken Cancellation => TestContext.Current.CancellationToken;

    private static NixSessionContext As(Guid principal) =>
        TestTenants.ContextFor(M0SchemaSeed.Alpha.TenantId, M0SchemaSeed.Alpha.WorkspaceId, principal);

    public async ValueTask InitializeAsync()
    {
        await _fixture.ResetAsync();
        await M0SchemaSeed.SeedBothTenantsAsync(_fixture);
        await SeedAsync();
    }

    public ValueTask DisposeAsync() => ValueTask.CompletedTask;

    [Fact]
    public async Task A_viewer_can_read_but_not_comment_and_a_commenter_and_an_editor_can()
    {
        Assert.Equal("comments.forbidden", (await AddAsync(Viewer, Note, "no")).Error.Code);
        Assert.True((await ListAsync(Viewer, Note)).IsSuccess);
        Assert.True((await AddAsync(Commenter, Note, "yes")).IsSuccess);
        Assert.True((await AddAsync(Editor, Note, "also")).IsSuccess);
    }

    [Fact]
    public async Task The_list_says_whether_the_caller_may_comment()
    {
        Assert.False((await ListAsync(Viewer, Note)).Value.CanComment);
        Assert.True((await ListAsync(Commenter, Note)).Value.CanComment);
    }

    [Fact]
    public async Task Only_the_author_edits_or_deletes_and_deleting_a_root_deletes_the_thread()
    {
        var thread = (await AddAsync(Commenter, Note, "root")).Value;
        var reply = (await SendAsync<ReplyComment, CommentThreadDto>(Editor, new ReplyComment(ItemId.From(Note), thread.Id, new("reply", null)))).Value;
        var replyId = reply.Comments[1].Id;

        Assert.Equal("comments.not_author", (await SendAsync<EditComment, CommentThreadDto>(Editor, new EditComment(ItemId.From(Note), thread.Id, new("x")))).Error.Code);
        Assert.Equal("comments.not_author", (await SendAsync<DeleteComment, Guid>(Editor, new DeleteComment(ItemId.From(Note), thread.Id))).Error.Code);

        var edited = (await SendAsync<EditComment, CommentThreadDto>(Commenter, new EditComment(ItemId.From(Note), thread.Id, new("root v2")))).Value;
        Assert.Equal("root v2", edited.Comments[0].Body);
        Assert.NotNull(edited.Comments[0].EditedAt);

        Assert.True((await SendAsync<DeleteComment, Guid>(Editor, new DeleteComment(ItemId.From(Note), replyId))).IsSuccess);
        Assert.True((await SendAsync<DeleteComment, Guid>(Commenter, new DeleteComment(ItemId.From(Note), thread.Id))).IsSuccess);
        Assert.Empty((await ListAsync(Editor, Note)).Value.Threads);
    }

    [Fact]
    public async Task A_locked_note_refuses_reads_and_writes_and_a_trashed_one_refuses_writes()
    {
        Assert.Equal("items.locked", (await AddAsync(Editor, LockedNote, "x")).Error.Code);
        Assert.Equal("items.locked", (await ListAsync(Editor, LockedNote)).Error.Code);
        Assert.Equal("items.lifecycle_conflict", (await AddAsync(Editor, TrashedNote, "x")).Error.Code);
    }

    [Fact]
    public async Task Resolving_and_anchoring_update_the_root()
    {
        var thread = (await SendAsync<AddComment, CommentThreadDto>(Commenter, new AddComment(ItemId.From(Note), new("q", null, new(null, null, "quoted text"))))).Value;
        Assert.Equal("quoted text", thread.Quote);
        Assert.Null(thread.AnchorStart);

        var anchored = (await SendAsync<SetCommentAnchor, CommentThreadDto>(Editor, new SetCommentAnchor(ItemId.From(Note), thread.Id, new("AAA=", "BBB=")))).Value;
        Assert.Equal("AAA=", anchored.AnchorStart);

        var resolved = (await SendAsync<SetCommentResolved, CommentThreadDto>(Editor, new SetCommentResolved(ItemId.From(Note), thread.Id, true))).Value;
        Assert.NotNull(resolved.ResolvedAt);
        Assert.Equal("Editor", resolved.ResolvedByName);
        Assert.Null((await SendAsync<SetCommentResolved, CommentThreadDto>(Editor, new SetCommentResolved(ItemId.From(Note), thread.Id, false))).Value.ResolvedAt);
    }

    [Fact]
    public async Task Notices_go_to_mentioned_people_and_other_thread_authors_but_never_the_actor()
    {
        var thread = (await SendAsync<AddComment, CommentThreadDto>(Commenter, new AddComment(ItemId.From(Note), new("hi", [Editor, Commenter], null)))).Value;
        Assert.Equal([Editor], await RecipientsAsync(thread.Id));

        var reply = (await SendAsync<ReplyComment, CommentThreadDto>(Editor, new ReplyComment(ItemId.From(Note), thread.Id, new("hello", [Stranger])))).Value;
        Assert.Equal([Commenter, Stranger], (await RecipientsAsync(reply.Comments[1].Id)).Order());
    }

    [Fact]
    public async Task A_notice_for_someone_who_cannot_read_the_note_is_skipped_and_one_for_a_member_is_delivered()
    {
        var thread = (await SendAsync<AddComment, CommentThreadDto>(Commenter, new AddComment(ItemId.From(Note), new("hi", [Editor, Stranger], null)))).Value;

        Assert.Equal(TriggerFireStatus.Skipped, (await FireAsync(Stranger, thread.Id)).Status);
        Assert.Equal(TriggerFireStatus.Fired, (await FireAsync(Editor, thread.Id)).Status);

        var connection = await _fixture.OpenMigratorConnectionAsync();
        await using (connection.ConfigureAwait(false))
        {
            Assert.Equal(1, await RawSql.CountAsync(connection, null, "SELECT count(*) FROM notification WHERE kind = 'comment'"));
            Assert.Equal(0, await RawSql.CountAsync(connection, null, $"SELECT count(*) FROM notification WHERE principal_id = {RawSql.Literal(Stranger)}"));
        }
    }

    [Fact]
    public async Task Open_editors_see_discussion_switches_even_before_the_first_comment()
    {
        var before = (await ListAsync(Commenter, Note)).Value;
        Assert.True(before.Enabled);
        Assert.False(before.Suggesting);
        var watch = SendWatchAsync(Commenter, before.Revision);
        var change = new SetItemSettings(ItemId.From(Note), false, true, null, null, null);
        Assert.True((await SendAsync<SetItemSettings, Item>(Editor, change)).IsSuccess);
        var after = (await watch.WaitAsync(TimeSpan.FromSeconds(5), Cancellation)).Value;
        Assert.True(after.Revision > before.Revision);
        Assert.False(after.Enabled);
        Assert.False(after.CanComment);
        Assert.True(after.Suggesting);

        Assert.True((await SendAsync<SetItemSettings, Item>(Editor, change)).IsSuccess);
        var layout = new SetItemSettings(ItemId.From(Note), null, null, null, true, null);
        Assert.True((await SendAsync<SetItemSettings, Item>(Editor, layout)).IsSuccess);
        Assert.Equal(after.Revision, (await ListAsync(Commenter, Note)).Value.Revision);
        Assert.True((await SendAsync<SetItemSettings, Item>(Editor, change with { Comments = true })).IsSuccess);
        var reopened = (await ListAsync(Commenter, Note)).Value;
        Assert.True(reopened.Revision > after.Revision);
        Assert.True(reopened.CanComment);
        Assert.True(reopened.Suggesting);
    }

    [Fact]
    public async Task An_imported_comment_queues_nothing()
    {
        var id = Guid.NewGuid();
        var connection = await _fixture.OpenMigratorConnectionAsync();
        await using (connection.ConfigureAwait(false))
        {
            await RawSql.ExecuteAsync(connection, null, $"""
                INSERT INTO note_comment (id, tenant_id, item_id, thread_id, author_principal_id, imported_author, body, mention_ids, created_at)
                VALUES ({RawSql.Literal(id)}, {RawSql.Literal(M0SchemaSeed.Alpha.TenantId)}, {RawSql.Literal(Note)}, {RawSql.Literal(id)}, {RawSql.Literal(Commenter)}, 'Original Author', 'old', ARRAY[{RawSql.Literal(Editor)}], now());
                """);
            Assert.Equal(0, await RawSql.CountAsync(connection, null, "SELECT count(*) FROM scheduled_trigger WHERE source = 'note.comment'"));
        }
    }

    [Fact]
    public async Task Every_change_bumps_the_revision_and_a_watch_returns_when_one_lands()
    {
        Assert.Equal(0, (await ListAsync(Editor, Note)).Value.Revision);
        var thread = (await AddAsync(Commenter, Note, "one")).Value;
        var revision = (await ListAsync(Editor, Note)).Value.Revision;
        Assert.True(revision >= 1);

        var watch = SendWatchAsync(Editor, revision);
        await Task.Delay(1500, Cancellation);
        Assert.False(watch.IsCompleted);

        await SendAsync<SetCommentResolved, CommentThreadDto>(Commenter, new SetCommentResolved(ItemId.From(Note), thread.Id, true));
        var changed = await watch.WaitAsync(TimeSpan.FromSeconds(10), Cancellation);
        Assert.True(changed.Value.Revision > revision);
        Assert.NotNull(changed.Value.Threads.Single().ResolvedAt);
    }

    [Fact]
    public async Task More_than_twenty_mentions_are_refused()
    {
        var mentions = Enumerable.Range(0, 21).Select(_ => Guid.NewGuid()).ToList();
        Assert.Equal("comments.invalid", (await SendAsync<AddComment, CommentThreadDto>(Commenter, new AddComment(ItemId.From(Note), new("x", mentions, null)))).Error.Code);
    }

    [Fact]
    public async Task A_note_holds_at_most_two_thousand_comments_and_the_database_backs_it_up()
    {
        var thread = (await AddAsync(Commenter, Note, "first")).Value;
        await RunAsync($"""
            INSERT INTO note_comment (id, tenant_id, item_id, thread_id, author_principal_id, body, mention_ids, created_at)
            SELECT gen_random_uuid(), {RawSql.Literal(M0SchemaSeed.Alpha.TenantId)}, {RawSql.Literal(Note)}, {RawSql.Literal(thread.Id)}, {RawSql.Literal(Commenter)}, 'filler', ARRAY[]::uuid[], now()
              FROM generate_series(1, 1999);
            """);

        var full = await AddAsync(Commenter, Note, "one too many");
        Assert.Equal("comments.limit", full.Error.Code);
        Assert.Equal("comments.limit", (await SendAsync<ReplyComment, CommentThreadDto>(Editor, new ReplyComment(ItemId.From(Note), thread.Id, new("reply", null)))).Error.Code);
        Assert.Equal(2000, (await ListAsync(Editor, Note)).Value.Threads.Sum(candidate => candidate.Comments.Count));

        var connection = await _fixture.OpenMigratorConnectionAsync();
        await using (connection.ConfigureAwait(false))
        {
            var refused = await Assert.ThrowsAsync<Npgsql.PostgresException>(() => RawSql.ExecuteAsync(connection, null, $"""
                INSERT INTO note_comment (id, tenant_id, item_id, thread_id, author_principal_id, body, mention_ids, created_at)
                VALUES (gen_random_uuid(), {RawSql.Literal(M0SchemaSeed.Alpha.TenantId)}, {RawSql.Literal(Note)}, {RawSql.Literal(thread.Id)}, {RawSql.Literal(Commenter)}, 'x', ARRAY[]::uuid[], now());
                """));
            Assert.Equal("23514", refused.SqlState);
        }
    }

    [Fact]
    public async Task A_note_under_a_trashed_parent_is_neither_listed_nor_commentable()
    {
        Assert.Equal("comments.not_found", (await ListAsync(Editor, UnderTrashed)).Error.Code);
        Assert.Equal("comments.not_found", (await AddAsync(Editor, UnderTrashed, "x")).Error.Code);
    }

    [Fact]
    public async Task A_thread_is_re_anchored_by_its_author_or_an_editor_but_not_by_another_commenter()
    {
        var mine = (await SendAsync<AddComment, CommentThreadDto>(Editor, new AddComment(ItemId.From(Note), new("q", null, new(null, null, "text"))))).Value;
        // No anchor yet: anyone who can comment places the first one.
        Assert.Equal("AAA=", (await SendAsync<SetCommentAnchor, CommentThreadDto>(Commenter, new SetCommentAnchor(ItemId.From(Note), mine.Id, new("AAA=", "BBB=")))).Value.AnchorStart);
        // Anchored now: the commenter is neither author nor editor.
        Assert.Equal("comments.not_author", (await SendAsync<SetCommentAnchor, CommentThreadDto>(Commenter, new SetCommentAnchor(ItemId.From(Note), mine.Id, new("CCC=", "DDD=")))).Error.Code);
        Assert.Equal("CCC=", (await SendAsync<SetCommentAnchor, CommentThreadDto>(Editor, new SetCommentAnchor(ItemId.From(Note), mine.Id, new("CCC=", "DDD=")))).Value.AnchorStart);

        var theirs = (await SendAsync<AddComment, CommentThreadDto>(Commenter, new AddComment(ItemId.From(Note), new("q", null, new("EEE=", "FFF=", null))))).Value;
        Assert.Equal("GGG=", (await SendAsync<SetCommentAnchor, CommentThreadDto>(Commenter, new SetCommentAnchor(ItemId.From(Note), theirs.Id, new("GGG=", "HHH=")))).Value.AnchorStart);
        Assert.Equal("III=", (await SendAsync<SetCommentAnchor, CommentThreadDto>(Editor, new SetCommentAnchor(ItemId.From(Note), theirs.Id, new("III=", "JJJ=")))).Value.AnchorStart);
    }

    [Fact]
    public async Task Deleting_a_root_that_others_replied_to_leaves_a_tombstone_and_keeps_the_replies()
    {
        var thread = (await AddAsync(Commenter, Note, "secret root")).Value;
        await SendAsync<ReplyComment, CommentThreadDto>(Editor, new ReplyComment(ItemId.From(Note), thread.Id, new("my reply", [Commenter])));

        Assert.True((await SendAsync<DeleteComment, Guid>(Commenter, new DeleteComment(ItemId.From(Note), thread.Id))).IsSuccess);
        var kept = (await ListAsync(Editor, Note)).Value.Threads.Single();
        Assert.True(kept.Comments[0].Deleted);
        Assert.Equal(string.Empty, kept.Comments[0].Body);
        Assert.Equal("my reply", kept.Comments[1].Body);
        Assert.False(kept.Comments[1].Deleted);
        Assert.Equal("comments.not_found", (await SendAsync<EditComment, CommentThreadDto>(Commenter, new EditComment(ItemId.From(Note), thread.Id, new("back")))).Error.Code);

        // The last reply under a tombstone takes it along.
        Assert.True((await SendAsync<DeleteComment, Guid>(Editor, new DeleteComment(ItemId.From(Note), kept.Comments[1].Id))).IsSuccess);
        Assert.Empty((await ListAsync(Editor, Note)).Value.Threads);
    }

    [Fact]
    public async Task A_watch_that_outlives_the_callers_access_returns_the_refusal_not_the_threads()
    {
        await AddAsync(Commenter, Note, "one");
        var revision = (await ListAsync(Editor, Note)).Value.Revision;
        var watch = SendWatchAsync(Editor, revision);
        await Task.Delay(1500, Cancellation);

        await RunAsync($"""
            INSERT INTO item_lock (item_id, tenant_id, password_hash, locked_by, locked_at)
            VALUES ({RawSql.Literal(Note)}, {RawSql.Literal(M0SchemaSeed.Alpha.TenantId)}, 'pbkdf2-sha256$1$AAAAAAAAAAAAAAAAAAAAAA==$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=', {RawSql.Literal(M0SchemaSeed.Alpha.PrincipalId)}, now());
            UPDATE note_comment_revision SET revision = revision + 1;
            """);

        Assert.Equal("items.locked", (await watch.WaitAsync(TimeSpan.FromSeconds(10), Cancellation)).Error.Code);
    }

    [Fact]
    public async Task A_notice_carries_a_snippet_cut_on_a_code_point_boundary()
    {
        var body = new string('a', 139) + "\U0001F600" + new string('b', 300);
        var thread = (await SendAsync<AddComment, CommentThreadDto>(Commenter, new AddComment(ItemId.From(Note), new(body, [Editor], null)))).Value;
        await FireAsync(Editor, thread.Id);

        var connection = await _fixture.OpenMigratorConnectionAsync();
        await using (connection.ConfigureAwait(false))
        {
            var snippet = await RawSql.TextAsync(connection, null, "SELECT body FROM notification WHERE kind = 'comment'");
            Assert.Equal(new string('a', 139), snippet);
        }
    }

    private async Task RunAsync(string sql)
    {
        var connection = await _fixture.OpenMigratorConnectionAsync();
        await using (connection.ConfigureAwait(false))
        {
            await RawSql.ExecuteAsync(connection, null, sql);
        }
    }

    private Task<Result<CommentThreadDto>> AddAsync(Guid who, Guid note, string body) =>
        SendAsync<AddComment, CommentThreadDto>(who, new AddComment(ItemId.From(note), new(body, null, null)));

    private async Task<Result<CommentsResponse>> ListAsync(Guid who, Guid note)
    {
        var work = await _fixture.Application.BeginUnitOfWorkAsync(As(who), Cancellation);
        await using (work.ConfigureAwait(false))
        {
            return await work.Resolve<NixDispatcher>().QueryAsync<ListComments, Result<CommentsResponse>>(new ListComments(ItemId.From(note)), Cancellation);
        }
    }

    private async Task<Result<CommentsResponse>> SendWatchAsync(Guid who, long after)
    {
        var work = await _fixture.Application.BeginUnitOfWorkAsync(As(who), Cancellation);
        await using (work.ConfigureAwait(false))
        {
            return await work.Resolve<NixDispatcher>().QueryAsync<WatchComments, Result<CommentsResponse>>(new WatchComments(ItemId.From(Note), after), Cancellation);
        }
    }

    private async Task<Result<TValue>> SendAsync<TCommand, TValue>(Guid who, TCommand command)
        where TCommand : ICommand<TValue>
    {
        var work = await _fixture.Application.BeginUnitOfWorkAsync(As(who), Cancellation);
        await using (work.ConfigureAwait(false))
        {
            var result = await work.Resolve<NixDispatcher>().SendAsync<TCommand, TValue>(command, Cancellation);
            if (result.IsSuccess)
            {
                await work.CommitAsync(Cancellation);
            }

            return result;
        }
    }

    private async Task<List<Guid>> RecipientsAsync(Guid commentId)
    {
        var connection = await _fixture.OpenMigratorConnectionAsync();
        await using (connection.ConfigureAwait(false))
        {
            return [.. await RawSql.GuidListAsync(connection, null,
                $"SELECT principal_id FROM scheduled_trigger WHERE source = 'note.comment' AND rule_id = {RawSql.Literal(commentId)}")];
        }
    }

    private async Task<TriggerOutcome> FireAsync(Guid recipient, Guid commentId)
    {
        var work = await _fixture.Application.BeginUnitOfWorkAsync(As(recipient), Cancellation);
        await using (work.ConfigureAwait(false))
        {
            var source = work.Resolve<IEnumerable<ITriggerSource>>().Single(candidate => candidate.Name == "note.comment");
            var outcome = await source.FireAsync(new DueTrigger(
                TenantId.From(M0SchemaSeed.Alpha.TenantId), Guid.NewGuid(), WorkspaceId.From(M0SchemaSeed.Alpha.WorkspaceId),
                PrincipalId.From(recipient), TriggerKind.System, "note.comment", Note, commentId, DateTimeOffset.UtcNow,
                "comment:" + commentId, 0), Cancellation);
            await work.CommitAsync(Cancellation);
            return outcome;
        }
    }

    private async Task SeedAsync()
    {
        var tenant = RawSql.Literal(M0SchemaSeed.Alpha.TenantId);
        var workspace = RawSql.Literal(M0SchemaSeed.Alpha.WorkspaceId);
        var granter = RawSql.Literal(M0SchemaSeed.Alpha.PrincipalId);
        var sql = $$"""
            INSERT INTO principal (principal_id, tenant_id, external_subject, kind, display_name, email, status, deprovisioned_at)
            VALUES
                ({{RawSql.Literal(Viewer)}}, {{tenant}}, 'c-viewer', 'user', 'Viewer', 'viewer@example.test', 'active', NULL),
                ({{RawSql.Literal(Commenter)}}, {{tenant}}, 'c-commenter', 'user', 'Commenter', 'commenter@example.test', 'active', NULL),
                ({{RawSql.Literal(Editor)}}, {{tenant}}, 'c-editor', 'user', 'Editor', 'editor@example.test', 'active', NULL),
                ({{RawSql.Literal(Stranger)}}, {{tenant}}, 'c-stranger', 'user', 'Stranger', 'stranger@example.test', 'active', NULL);

            INSERT INTO workspace_member (workspace_id, subject_type, subject_id, tenant_id, role, granted_by, granted_at)
            VALUES
                ({{workspace}}, 'principal', {{RawSql.Literal(Viewer)}}, {{tenant}}, 'viewer', {{granter}}, now()),
                ({{workspace}}, 'principal', {{RawSql.Literal(Commenter)}}, {{tenant}}, 'commenter', {{granter}}, now()),
                ({{workspace}}, 'principal', {{RawSql.Literal(Editor)}}, {{tenant}}, 'editor', {{granter}}, now());

            INSERT INTO item (id, tenant_id, workspace_id, type, parent_id, seq, properties, settings, lifecycle_state, purge_after, created_by, last_modified_by, created_at, last_modified_at)
            VALUES
                ({{RawSql.Literal(Note)}}, {{tenant}}, {{workspace}}, 'note', NULL, 1000, '{"title": "Plan"}'::jsonb, '{"comments": true}'::jsonb, 'active', NULL, {{granter}}, {{granter}}, now(), now()),
                ({{RawSql.Literal(LockedNote)}}, {{tenant}}, {{workspace}}, 'note', NULL, 2000, '{"title": "Locked"}'::jsonb, '{"comments": true}'::jsonb, 'active', NULL, {{granter}}, {{granter}}, now(), now()),
                ({{RawSql.Literal(TrashedNote)}}, {{tenant}}, {{workspace}}, 'note', NULL, 3000, '{"title": "Old"}'::jsonb, '{"comments": true}'::jsonb, 'deleted', NULL, {{granter}}, {{granter}}, now(), now()),
                ({{RawSql.Literal(TrashedParent)}}, {{tenant}}, {{workspace}}, 'note', NULL, 4000, '{"title": "Parent"}'::jsonb, '{"comments": true}'::jsonb, 'deleted', NULL, {{granter}}, {{granter}}, now(), now()),
                ({{RawSql.Literal(UnderTrashed)}}, {{tenant}}, {{workspace}}, 'note', {{RawSql.Literal(TrashedParent)}}, 1000, '{"title": "Child"}'::jsonb, '{"comments": true}'::jsonb, 'active', NULL, {{granter}}, {{granter}}, now(), now());

            INSERT INTO item_closure (descendant_id, ancestor_id, tenant_id, workspace_id, depth)
            VALUES
                ({{RawSql.Literal(Note)}}, {{RawSql.Literal(Note)}}, {{tenant}}, {{workspace}}, 0),
                ({{RawSql.Literal(LockedNote)}}, {{RawSql.Literal(LockedNote)}}, {{tenant}}, {{workspace}}, 0),
                ({{RawSql.Literal(TrashedNote)}}, {{RawSql.Literal(TrashedNote)}}, {{tenant}}, {{workspace}}, 0),
                ({{RawSql.Literal(TrashedParent)}}, {{RawSql.Literal(TrashedParent)}}, {{tenant}}, {{workspace}}, 0),
                ({{RawSql.Literal(UnderTrashed)}}, {{RawSql.Literal(UnderTrashed)}}, {{tenant}}, {{workspace}}, 0),
                ({{RawSql.Literal(UnderTrashed)}}, {{RawSql.Literal(TrashedParent)}}, {{tenant}}, {{workspace}}, 1);

            INSERT INTO item_lock (item_id, tenant_id, password_hash, locked_by, locked_at)
            VALUES ({{RawSql.Literal(LockedNote)}}, {{tenant}}, 'pbkdf2-sha256$1$AAAAAAAAAAAAAAAAAAAAAA==$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=', {{granter}}, now());
            """;
        var connection = await _fixture.OpenMigratorConnectionAsync();
        await using (connection.ConfigureAwait(false))
        {
            await RawSql.ExecuteAsync(connection, transaction: null, sql);
        }
    }
}
