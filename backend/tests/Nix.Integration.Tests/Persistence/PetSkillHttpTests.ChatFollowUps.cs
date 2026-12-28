using System.Net;
using System.Text.Json;
using Microsoft.Extensions.DependencyInjection;
using Nix.Abstractions.Scheduling;
using Nix.Authentication;
using Nix.Domain.Identity;
using Nix.Domain.Tenancy;
using Nix.Integration.Tests.Harness;

namespace Nix.Integration.Tests.Persistence;

public sealed partial class PetSkillHttpTests
{
    private const string FollowUps = "/api/v1/me/chat-follow-ups";

    private async Task<JsonElement[]> SavedMessagesAsync(string bearer)
    {
        using var response = await SendAsync(HttpMethod.Get, FollowUps, bearer);
        response.EnsureSuccessStatusCode();
        Assert.True(response.Headers.CacheControl?.NoStore);
        using var document = JsonDocument.Parse(await response.Content.ReadAsStringAsync(Cancellation));
        return document.RootElement.GetProperty("items").EnumerateArray().Select(row => row.Clone()).ToArray();
    }

    private async Task SaveMessageAsync(string bearer, object target, string action, DateTimeOffset? at = null,
        HttpStatusCode expected = HttpStatusCode.NoContent)
    {
        using var response = await SendAsync(HttpMethod.Put, FollowUps, bearer, new { target, action, remindAt = at });
        Assert.Equal(expected, response.StatusCode);
    }

    private async Task<DueTrigger> LeaseChatReminderAsync()
    {
        // Advance the test queue without waiting for wall-clock time or running a second planner.
        var db = await _fixture.OpenMigratorConnectionAsync();
        await using (db.ConfigureAwait(false))
        {
            Assert.Equal(1, await RawSql.ExecuteAsync(db, null,
                "UPDATE scheduled_trigger SET fire_at = now() - interval '1 second' WHERE source = 'chat.reminder' AND status = 'pending'"));
        }

        await using var scope = _factory.Services.CreateAsyncScope();
        var leases = scope.ServiceProvider.GetRequiredService<IScheduledTriggerLeaseStore>();
        return Assert.Single(await leases.LeaseDueAsync(10, "chat-test", 30, 5, ["chat.reminder"], Cancellation));
    }

    private async Task FireChatReminderAsync(DueTrigger trigger, TriggerFireStatus expected)
    {
        await using var work = await UnitAsync(trigger.PrincipalId.Value);
        var source = work.Resolve<IEnumerable<ITriggerSource>>().Single(candidate => candidate.Name == trigger.Source);
        Assert.Equal(expected, (await source.FireAsync(trigger, Cancellation)).Status);
        await work.CommitAsync(Cancellation);
    }

    [Fact]
    public async Task Chat_follow_ups_are_personal_and_recheck_the_group_when_the_reminder_fires()
    {
        var owner = await BrowserAsync(Owner);
        var member = await BrowserAsync(Editor);
        var (_, created) = await CreateChatAsync(owner, new { personIds = new[] { Editor }, petIds = Array.Empty<Guid>() });
        using var body = created;
        var group = body.RootElement.GetProperty("id").GetGuid();
        var post = await PostInChatAsync(group, owner, null, Editor);
        var reply = await PostInChatAsync(post, owner, null, Editor);
        var target = new { workspaceId = WorkspaceA, kind = "group", conversationId = group, messageId = reply };
        await SaveMessageAsync(member, target, "bookmark");
        await SaveMessageAsync(member, target, "bookmark");
        Assert.Empty(await SavedMessagesAsync(owner));
        var kept = Assert.Single(await SavedMessagesAsync(member));
        Assert.Equal("Project notes", kept.GetProperty("preview").GetString());
        Assert.Equal(reply.ToString(), kept.GetProperty("messageId").GetString());
        Assert.True(kept.TryGetProperty("bookmarkedAt", out var bookmarked) && bookmarked.ValueKind == JsonValueKind.String);
        await SaveMessageAsync(owner, target with { workspaceId = WorkspaceB }, "bookmark", expected: HttpStatusCode.NotFound);
        await SaveMessageAsync(owner, target with { conversationId = post }, "bookmark", expected: HttpStatusCode.NotFound);
        var token = await AccessTokenAsync(Editor);
        using var denied = await SendAsync(HttpMethod.Get, FollowUps, token);
        Assert.Equal(HttpStatusCode.Forbidden, denied.StatusCode);
        await SaveMessageAsync(token, target, "cancel", expected: HttpStatusCode.Forbidden);

        var when = DateTimeOffset.UtcNow.AddDays(1);
        await SaveMessageAsync(member, target, "remind", when);
        await SaveMessageAsync(member, target, "remind", when);
        var first = await LeaseChatReminderAsync();
        Assert.Equal(Editor, first.PrincipalId.Value);
        await FireChatReminderAsync(first, TriggerFireStatus.Fired);
        using var notice = await SendAsync(HttpMethod.Get, "/api/v1/me/notifications", member);
        using var inbox = JsonDocument.Parse(await notice.Content.ReadAsStringAsync(Cancellation));
        var alert = Assert.Single(inbox.RootElement.GetProperty("items").EnumerateArray(), row => row.GetProperty("kind").GetString() == "reminder");
        Assert.Equal(kept.GetProperty("id").GetGuid(), alert.GetProperty("chatFollowUpId").GetGuid());
        Assert.DoesNotContain("Project notes", alert.GetRawText(), StringComparison.Ordinal);

        await SaveMessageAsync(member, target, "remind", when.AddDays(1));
        var second = await LeaseChatReminderAsync();
        using var leave = await SendAsync(HttpMethod.Patch, $"/api/v1/items/{group:D}/group-chat", member,
            new { action = "leave", expectedRevision = 0 });
        leave.EnsureSuccessStatusCode();
        await FireChatReminderAsync(second, TriggerFireStatus.Skipped);
        Assert.Empty(await SavedMessagesAsync(member));
        await SaveMessageAsync(member, target, "bookmark", expected: HttpStatusCode.NotFound);
        using var hidden = await SendAsync(HttpMethod.Get, "/api/v1/me/notifications", member);
        Assert.DoesNotContain("Message reminder", await hidden.Content.ReadAsStringAsync(Cancellation), StringComparison.Ordinal);
    }

    [Fact]
    public async Task Chat_follow_ups_keep_direct_bookmarks_and_reminders_independent_and_cancel_old_leases()
    {
        var owner = await BrowserAsync(Owner);
        var member = await BrowserAsync(Editor);
        var baseUri = $"/api/v1/workspaces/{WorkspaceA:D}/direct-messages";
        using var opened = await SendAsync(HttpMethod.Post, baseUri, owner, new { personId = Editor });
        opened.EnsureSuccessStatusCode();
        using var conversation = JsonDocument.Parse(await opened.Content.ReadAsStringAsync(Cancellation));
        var thread = conversation.RootElement.GetProperty("id").GetGuid();
        var message = Guid.CreateVersion7();
        using var sent = await SendAsync(HttpMethod.Post, $"{baseUri}/{thread:D}/messages", owner,
            new { id = message, text = "Contract follow-up" });
        sent.EnsureSuccessStatusCode();
        var target = new { workspaceId = WorkspaceA, kind = "direct", conversationId = thread, messageId = message };
        await SaveMessageAsync(member, target with { messageId = Guid.NewGuid() }, "bookmark", expected: HttpStatusCode.NotFound);
        await SaveMessageAsync(member, target, "remind", DateTimeOffset.UtcNow.AddHours(-1), HttpStatusCode.UnprocessableEntity);
        await SaveMessageAsync(member, target, "remind", expected: HttpStatusCode.UnprocessableEntity);
        var when = DateTimeOffset.UtcNow.AddHours(2);
        await SaveMessageAsync(member, target, "remind", when);
        await SaveMessageAsync(member, target, "bookmark");
        await SaveMessageAsync(member, target, "remind", when.AddHours(1));
        // Undoing cancellation while the bookmark survives must revive the same queue key.
        await SaveMessageAsync(member, target, "cancel");
        await SaveMessageAsync(member, target, "remind", when.AddHours(1));
        var saved = Assert.Single(await SavedMessagesAsync(member));
        Assert.Equal(1, saved.GetProperty("position").GetInt64());
        Assert.Equal("Contract follow-up", saved.GetProperty("preview").GetString());
        Assert.Empty(await SavedMessagesAsync(owner));
        var first = await LeaseChatReminderAsync();
        await SaveMessageAsync(member, target, "remind", when.AddHours(2));
        await FireChatReminderAsync(first, TriggerFireStatus.Skipped);
        var next = await LeaseChatReminderAsync();
        await SaveMessageAsync(member, target, "cancel");
        await FireChatReminderAsync(next, TriggerFireStatus.Skipped);
        Assert.Equal(saved.GetProperty("id").GetGuid(), Assert.Single(await SavedMessagesAsync(member)).GetProperty("id").GetGuid());
        await SaveMessageAsync(member, target, "remind", when.AddHours(3));
        await SaveMessageAsync(member, target, "unbookmark");
        Assert.Single(await SavedMessagesAsync(member));
        await SaveMessageAsync(member, target, "cancel");
        Assert.Empty(await SavedMessagesAsync(member));
    }

    [Fact]
    public async Task Chat_follow_ups_for_note_threads_respect_quiet_hours_and_a_mute_set_after_scheduling()
    {
        var owner = await BrowserAsync(Owner);
        var note = await CreateNoteAsync(owner, "Mobile tests");
        var first = await PostMessageAsync(owner, note);
        var reply = await PostMessageAsync(owner, first);
        var target = new { workspaceId = WorkspaceA, kind = "thread", conversationId = first, messageId = first };
        await SaveMessageAsync(owner, target, "bookmark");
        await SaveMessageAsync(owner, target with { conversationId = reply, messageId = reply }, "bookmark", expected: HttpStatusCode.NotFound);
        await SaveMessageAsync(owner, target with { kind = "group" }, "bookmark", expected: HttpStatusCode.NotFound);

        async Task SetPreferencesAsync(Guid[] muted)
        {
            using var current = await SendAsync(HttpMethod.Get, "/api/v1/me/preferences", owner);
            current.EnsureSuccessStatusCode();
            using var settings = JsonDocument.Parse(await current.Content.ReadAsStringAsync(Cancellation));
            using var response = await SendAsync(HttpMethod.Put, "/api/v1/me/preferences", owner, new
            {
                expectedRevision = settings.RootElement.GetProperty("revision").GetInt64(),
                preferences = new
                {
                    timeZone = "Etc/UTC",
                    quietStart = "22:00",
                    quietEnd = "07:00",
                    dueReminderTime = "09:00",
                    dueReminders = true,
                    habitReminders = true,
                    mutedContainerIds = muted,
                },
            });
            response.EnsureSuccessStatusCode();
        }

        await SetPreferencesAsync([]);
        var at = new DateTimeOffset(DateTime.UtcNow.Date.AddDays(2).AddHours(23));
        await SaveMessageAsync(owner, target with { messageId = reply }, "remind", at);
        var rows = await SavedMessagesAsync(owner);
        Assert.Equal(2, rows.Length);
        Assert.All(rows, row => Assert.Equal(first, row.GetProperty("conversationId").GetGuid()));
        Assert.Equal(at, Assert.Single(rows, row => row.GetProperty("messageId").GetGuid() == reply).GetProperty("remindAt").GetDateTimeOffset());
        var db = await _fixture.OpenMigratorConnectionAsync();
        await using (db.ConfigureAwait(false))
        {
            Assert.True(await RawSql.BooleanAsync(db, """
                SELECT t.fire_at = f.remind_at + interval '8 hours'
                FROM scheduled_trigger t JOIN chat_follow_up f ON f.id = t.rule_id
                WHERE t.source = 'chat.reminder' AND t.status = 'pending'
                """));
        }

        var leased = await LeaseChatReminderAsync();
        await SetPreferencesAsync([note]);
        await FireChatReminderAsync(leased, TriggerFireStatus.Skipped);
        using var inbox = await SendAsync(HttpMethod.Get, "/api/v1/me/notifications", owner);
        inbox.EnsureSuccessStatusCode();
        Assert.DoesNotContain("Message reminder", await inbox.Content.ReadAsStringAsync(Cancellation), StringComparison.Ordinal);
    }

    [Fact]
    public async Task Chat_follow_ups_for_a_pet_accept_only_the_owners_profile_and_never_a_draft()
    {
        await SavePetsAsync(Owner, ("Pip", PetOne));
        var bearer = await BrowserAsync(Owner);
        var target = new { workspaceId = WorkspaceA, kind = "pet", conversationId = PetOne, messageId = "turn-1:assistant" };
        await SaveMessageAsync(await BrowserAsync(Editor), target, "bookmark", expected: HttpStatusCode.NotFound);
        await SaveMessageAsync(bearer, target with { messageId = "turn-1:draft:text" }, "bookmark", expected: HttpStatusCode.UnprocessableEntity);
        await SaveMessageAsync(bearer, target, "bookmark");
        var saved = Assert.Single(await SavedMessagesAsync(bearer));
        Assert.False(saved.TryGetProperty("preview", out var value) && value.ValueKind == JsonValueKind.String);

        var pet = _factory.Services.GetRequiredService<SelfIssuedTokenService>()
            .MintPetTurn(PrincipalId.From(Owner), TenantId.From(M0SchemaSeed.Alpha.TenantId), Guid.NewGuid(), PetTurnMode.Admin);
        using var denied = await SendAsync(HttpMethod.Get, FollowUps, pet);
        Assert.Equal(HttpStatusCode.Forbidden, denied.StatusCode);
        await SaveMessageAsync(pet, target, "unbookmark", expected: HttpStatusCode.Forbidden);
        Assert.Single(await SavedMessagesAsync(bearer));
    }
}
