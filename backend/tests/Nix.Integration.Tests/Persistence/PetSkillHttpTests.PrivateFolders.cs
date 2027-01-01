using System.Net;
using System.Text.Json;
using Nix.Integration.Tests.Harness;

namespace Nix.Integration.Tests.Persistence;

public sealed partial class PetSkillHttpTests
{
    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task Purging_a_folder_preserves_a_private_group_and_its_history_for_members_only(bool nested)
    {
        var owner = await BrowserAsync(Owner);
        var editor = await BrowserAsync(Editor);
        var folder = await CreateNoteAsync(owner, "Shared folder");
        var parent = nested ? await CreateNoteAsync(owner, "Project") : (Guid?)null;
        if (nested)
        {
            using var move = await SendAsync(HttpMethod.Post, $"/api/v1/items/{folder}/move", owner, new { parentId = parent });
            move.EnsureSuccessStatusCode();
        }

        await SavePetsAsync(Editor, ("Pip", PetOne));
        var (status, created) = await CreateChatAsync(editor, new { parentId = folder, petIds = new[] { PetOne } });
        using var body = created;
        Assert.Equal(HttpStatusCode.Created, status);
        var group = body.RootElement.GetProperty("id").GetGuid();
        var post = await PostInChatAsync(group, editor, null);
        var reply = await PostInChatAsync(post, editor, null);

        using var transfer = await SendAsync(HttpMethod.Post, $"/api/v1/items/{folder}/move", owner, new { workspaceId = WorkspaceB });
        Assert.Equal(HttpStatusCode.Conflict, transfer.StatusCode);
        Assert.Equal("items.transfer_conflict", await HttpProblem.CodeAsync(transfer));
        using var trash = await SendAsync(HttpMethod.Delete, $"/api/v1/items/{folder}", owner);
        trash.EnsureSuccessStatusCode();
        using var purge = await SendAsync(HttpMethod.Delete, $"/api/v1/items/{folder}/purge", owner);
        purge.EnsureSuccessStatusCode();

        await using var connection = await _fixture.OpenMigratorConnectionAsync();
        var depth = 0;
        foreach (var item in new[] { group, post, reply })
        {
            using var hidden = await SendAsync(HttpMethod.Get, $"/api/v1/items/{item}", owner);
            Assert.Equal(HttpStatusCode.NotFound, hidden.StatusCode);
            using var visible = await SendAsync(HttpMethod.Get, $"/api/v1/items/{item}", editor);
            visible.EnsureSuccessStatusCode();
            using var record = JsonDocument.Parse(await visible.Content.ReadAsStringAsync(Cancellation));
            if (item == group)
            {
                var actual = record.RootElement.TryGetProperty("parentId", out var id) && id.ValueKind == JsonValueKind.String
                    ? id.GetGuid() : (Guid?)null;
                Assert.Equal(parent, actual);
            }
            Assert.Equal(0, await RawSql.CountAsync(connection, null,
                $"SELECT count(*) FROM item_closure WHERE descendant_id = '{item}' AND ancestor_id = '{folder}'"));
            Assert.Equal(1, await RawSql.CountAsync(connection, null,
                $"SELECT count(*) FROM item_closure WHERE descendant_id = '{item}' AND ancestor_id = '{group}' AND depth = {depth}"));
            if (parent is { } root)
            {
                Assert.Equal(1, await RawSql.CountAsync(connection, null,
                    $"SELECT count(*) FROM item_closure WHERE descendant_id = '{item}' AND ancestor_id = '{root}' AND depth = {depth + 1}"));
            }
            depth++;
        }
    }

    [Fact]
    public async Task A_token_cannot_distinguish_a_hidden_item_from_an_unknown_one_by_changing_review_settings()
    {
        var item = await CreateNoteAsync(await BrowserAsync(Owner), "Private");
        var outsider = await AccessTokenAsync(Outsider);
        foreach (var id in new[] { item, Guid.NewGuid() })
        {
            using var response = await SendAsync(HttpMethod.Put, $"/api/v1/items/{id}/settings", outsider, new { reviewStates = false });
            Assert.Equal(HttpStatusCode.NotFound, response.StatusCode);
            Assert.Equal("items.not_found", await HttpProblem.CodeAsync(response));
        }
    }
}
