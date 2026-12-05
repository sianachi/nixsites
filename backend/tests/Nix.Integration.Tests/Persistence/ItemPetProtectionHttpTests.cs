using System.Net;
using Nix.Integration.Tests.Harness;

namespace Nix.Integration.Tests.Persistence;

[Collection(PostgresSecondaryCollectionDefinition.Name)]
public sealed class ItemPetProtectionHttpTests(NixPostgresFixture fixture)
{
    [Fact]
    public async Task Only_a_signed_in_workspace_owner_can_change_pet_protection_and_must_supply_a_boolean()
    {
        await fixture.ResetAsync();
        await M0SchemaSeed.SeedBothTenantsAsync(fixture);
        await using var host = SiteHttpHost.Create(fixture);
        var owner = await host.InteractiveTokenAsync(TestTenants.AlphaContext);
        var token = await host.TokenAsync(TestTenants.AlphaContext);
        var item = $"/api/v1/items/{M0SchemaSeed.Alpha.ItemId:D}";
        var route = item + "/pet-protection";
        var aggregateRoute = $"/api/v1/workspaces/{M0SchemaSeed.Alpha.WorkspaceId:D}/pet-protection";

        using var missing = await host.SendAsync(HttpMethod.Put, route, owner, new { });
        Assert.Equal(HttpStatusCode.BadRequest, missing.StatusCode);
        Assert.Equal("items.pet_protection_required", await SiteHttpHost.ProblemCodeAsync(missing));

        using var mark = await host.SendAsync(HttpMethod.Put, route, owner, new { withholdFromPets = true });
        Assert.Equal(HttpStatusCode.OK, mark.StatusCode);
        using var marked = await SiteHttpHost.JsonAsync(mark);
        Assert.True(marked.RootElement.GetProperty("settings").GetProperty("withholdFromPets").GetBoolean());

        using var ownerSummary = await host.SendAsync(HttpMethod.Get, aggregateRoute, owner);
        Assert.Equal(HttpStatusCode.OK, ownerSummary.StatusCode);
        using var summary = await SiteHttpHost.JsonAsync(ownerSummary);
        Assert.True(summary.RootElement.GetProperty("hasProtectedItems").GetBoolean());

        using var agentClear = await host.SendAsync(HttpMethod.Put, route, token, new { withholdFromPets = false });
        Assert.Equal(HttpStatusCode.Forbidden, agentClear.StatusCode);
        using var agentSummary = await host.SendAsync(HttpMethod.Get, aggregateRoute, token);
        Assert.Equal(HttpStatusCode.NotFound, agentSummary.StatusCode);

        var connection = await fixture.OpenMigratorConnectionAsync();
        await using (connection.ConfigureAwait(false))
        {
            await RawSql.ExecuteAsync(connection, null, $"""
                UPDATE workspace_member SET role = 'editor'
                WHERE workspace_id = '{M0SchemaSeed.Alpha.WorkspaceId:D}' AND subject_id = '{M0SchemaSeed.Alpha.PrincipalId:D}'
                """);
        }

        using var editorClear = await host.SendAsync(HttpMethod.Put, route, owner, new { withholdFromPets = false });
        Assert.Equal(HttpStatusCode.NotFound, editorClear.StatusCode);
        using var editorSummary = await host.SendAsync(HttpMethod.Get, aggregateRoute, owner);
        Assert.Equal(HttpStatusCode.NotFound, editorSummary.StatusCode);
        using var current = await host.SendAsync(HttpMethod.Get, item, owner);
        Assert.Equal(HttpStatusCode.OK, current.StatusCode);
        using var stored = await SiteHttpHost.JsonAsync(current);
        Assert.True(stored.RootElement.GetProperty("settings").GetProperty("withholdFromPets").GetBoolean());
    }

    [Fact]
    public async Task A_marked_item_disappears_from_the_pet_turns_core_and_collaboration_reads()
    {
        await fixture.ResetAsync();
        await M0SchemaSeed.SeedBothTenantsAsync(fixture);
        await using var host = SiteHttpHost.Create(fixture);
        var owner = await host.InteractiveTokenAsync(TestTenants.AlphaContext);
        var pet = host.PetTurnToken(TestTenants.AlphaContext);
        var itemId = M0SchemaSeed.Alpha.ItemId;
        var item = $"/api/v1/items/{itemId:D}";
        var authz = $"/internal/authz/items/{itemId:D}";
        const string search = "/api/v1/search?q=petprotectioncanary";
        var petPicker = search + $"&petWorkspaceId={M0SchemaSeed.Alpha.WorkspaceId:D}";

        using var renamed = await host.SendAsync(HttpMethod.Patch, item, owner, new { title = "petprotectioncanary" });
        Assert.Equal(HttpStatusCode.OK, renamed.StatusCode);
        using var before = await host.SendAsync(HttpMethod.Get, item, pet);
        using var beforeCollab = await host.InternalBearerAsync(HttpMethod.Get, authz, pet);
        Assert.Equal(HttpStatusCode.OK, before.StatusCode);
        Assert.Equal(HttpStatusCode.OK, beforeCollab.StatusCode);

        using var mark = await host.SendAsync(HttpMethod.Put, item + "/pet-protection", owner, new { withholdFromPets = true });
        Assert.Equal(HttpStatusCode.OK, mark.StatusCode);

        using var marked = await host.SendAsync(HttpMethod.Get, item, pet);
        using var markedCollab = await host.InternalBearerAsync(HttpMethod.Get, authz, pet);
        Assert.Equal(HttpStatusCode.NotFound, marked.StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, markedCollab.StatusCode);

        using var human = await host.SendAsync(HttpMethod.Get, item, owner);
        using var humanCollab = await host.InternalBearerAsync(HttpMethod.Get, authz, owner);
        Assert.Equal(HttpStatusCode.OK, human.StatusCode);
        Assert.Equal(HttpStatusCode.OK, humanCollab.StatusCode);

        using var humanSearch = await host.SendAsync(HttpMethod.Get, search, owner);
        using var humanHits = await SiteHttpHost.JsonAsync(humanSearch);
        Assert.Equal(itemId, Assert.Single(humanHits.RootElement.GetProperty("results").EnumerateArray()).GetProperty("id").GetGuid());

        using var petSearch = await host.SendAsync(HttpMethod.Get, search, pet);
        using var petHits = await SiteHttpHost.JsonAsync(petSearch);
        Assert.Empty(petHits.RootElement.GetProperty("results").EnumerateArray());

        using var pickerSearch = await host.SendAsync(HttpMethod.Get, petPicker, owner);
        using var pickerHits = await SiteHttpHost.JsonAsync(pickerSearch);
        Assert.Empty(pickerHits.RootElement.GetProperty("results").EnumerateArray());
    }

    [Fact]
    public async Task Withholding_an_item_covers_the_items_under_it()
    {
        await fixture.ResetAsync();
        await M0SchemaSeed.SeedBothTenantsAsync(fixture);
        await using var host = SiteHttpHost.Create(fixture);
        var owner = await host.InteractiveTokenAsync(TestTenants.AlphaContext);
        var pet = host.PetTurnToken(TestTenants.AlphaContext);
        var folder = $"/api/v1/items/{M0SchemaSeed.Alpha.ItemId:D}";
        const string search = "/api/v1/search?q=petsubtreecanary";

        using var created = await host.SendAsync(
            HttpMethod.Post,
            $"/api/v1/workspaces/{M0SchemaSeed.Alpha.WorkspaceId:D}/items",
            owner,
            new { type = "note", title = "petsubtreecanary", parentId = M0SchemaSeed.Alpha.ItemId });
        Assert.Equal(HttpStatusCode.Created, created.StatusCode);
        using var createdBody = await SiteHttpHost.JsonAsync(created);
        var childId = createdBody.RootElement.GetProperty("id").GetGuid();
        var child = $"/api/v1/items/{childId:D}";
        var authz = $"/internal/authz/items/{childId:D}";

        using var before = await host.SendAsync(HttpMethod.Get, child, pet);
        using var beforeBody = await SiteHttpHost.JsonAsync(before);
        Assert.Equal(HttpStatusCode.OK, before.StatusCode);
        Assert.False(beforeBody.RootElement.GetProperty("withheldFromPets").GetBoolean());

        using var mark = await host.SendAsync(HttpMethod.Put, folder + "/pet-protection", owner, new { withholdFromPets = true });
        Assert.Equal(HttpStatusCode.OK, mark.StatusCode);

        using var marked = await host.SendAsync(HttpMethod.Get, child, pet);
        using var markedCollab = await host.InternalBearerAsync(HttpMethod.Get, authz, pet);
        Assert.Equal(HttpStatusCode.NotFound, marked.StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, markedCollab.StatusCode);

        using var petSearch = await host.SendAsync(HttpMethod.Get, search, pet);
        using var petHits = await SiteHttpHost.JsonAsync(petSearch);
        Assert.Empty(petHits.RootElement.GetProperty("results").EnumerateArray());

        using var pickerSearch = await host.SendAsync(
            HttpMethod.Get, search + $"&petWorkspaceId={M0SchemaSeed.Alpha.WorkspaceId:D}", owner);
        using var pickerHits = await SiteHttpHost.JsonAsync(pickerSearch);
        Assert.Empty(pickerHits.RootElement.GetProperty("results").EnumerateArray());

        // A person still reads and finds it, and the row says pets may not use it though its own switch is off.
        using var human = await host.SendAsync(HttpMethod.Get, child, owner);
        using var humanBody = await SiteHttpHost.JsonAsync(human);
        using var humanCollab = await host.InternalBearerAsync(HttpMethod.Get, authz, owner);
        Assert.Equal(HttpStatusCode.OK, human.StatusCode);
        Assert.Equal(HttpStatusCode.OK, humanCollab.StatusCode);
        Assert.True(humanBody.RootElement.GetProperty("withheldFromPets").GetBoolean());
        Assert.False(humanBody.RootElement.GetProperty("settings").GetProperty("withholdFromPets").GetBoolean());

        using var humanSearch = await host.SendAsync(HttpMethod.Get, search, owner);
        using var humanHits = await SiteHttpHost.JsonAsync(humanSearch);
        Assert.Equal(childId, Assert.Single(humanHits.RootElement.GetProperty("results").EnumerateArray()).GetProperty("id").GetGuid());
    }

    [Fact]
    public async Task A_pet_turns_listings_query_and_capture_preview_drop_a_withheld_item_and_what_is_under_it()
    {
        await fixture.ResetAsync();
        await M0SchemaSeed.SeedBothTenantsAsync(fixture);
        await using var host = SiteHttpHost.Create(fixture);
        var owner = await host.InteractiveTokenAsync(TestTenants.AlphaContext);
        var pet = host.PetTurnToken(TestTenants.AlphaContext);
        var workspace = $"/api/v1/workspaces/{M0SchemaSeed.Alpha.WorkspaceId:D}";
        var folderId = M0SchemaSeed.Alpha.ItemId;

        async Task<Guid> Create(string title, Guid parent)
        {
            using var created = await host.SendAsync(HttpMethod.Post, workspace + "/items", owner, new { type = "note", title, parentId = parent });
            Assert.Equal(HttpStatusCode.Created, created.StatusCode);
            using var body = await SiteHttpHost.JsonAsync(created);
            return body.RootElement.GetProperty("id").GetGuid();
        }

        async Task<Guid[]> Ids(HttpMethod method, string path, string bearer, string list, object? body = null)
        {
            using var response = await host.SendAsync(method, path, bearer, body);
            Assert.Equal(HttpStatusCode.OK, response.StatusCode);
            using var json = await SiteHttpHost.JsonAsync(response);
            return [.. json.RootElement.GetProperty(list).EnumerateArray().Select(row => row.GetProperty("id").GetGuid())];
        }

        var open = await Create("petlistopen", folderId);
        var secret = await Create("petlistsecret", folderId);
        var under = await Create("petlistunder", secret);
        using var mark = await host.SendAsync(HttpMethod.Put, $"/api/v1/items/{secret:D}/pet-protection", owner, new { withholdFromPets = true });
        Assert.Equal(HttpStatusCode.OK, mark.StatusCode);

        // List children: the withheld row is gone, its sibling stays, and what is under it has no parent to list from.
        var children = workspace + $"/items?parentId={folderId:D}";
        Assert.Contains(secret, await Ids(HttpMethod.Get, children, owner, "items"));
        var petChildren = await Ids(HttpMethod.Get, children, pet, "items");
        Assert.Contains(open, petChildren);
        Assert.DoesNotContain(secret, petChildren);
        using var petUnder = await host.SendAsync(HttpMethod.Get, workspace + $"/items?parentId={secret:D}", pet);
        Assert.Equal(HttpStatusCode.NotFound, petUnder.StatusCode);

        // Workspace query: neither the withheld item nor the one under it.
        var everything = new { scope = new { parentId = folderId, descendants = true } };
        var ownerRows = await Ids(HttpMethod.Post, workspace + "/query", owner, "results", everything);
        Assert.Contains(secret, ownerRows);
        Assert.Contains(under, ownerRows);
        var petRows = await Ids(HttpMethod.Post, workspace + "/query", pet, "results", everything);
        Assert.Contains(open, petRows);
        Assert.DoesNotContain(secret, petRows);
        Assert.DoesNotContain(under, petRows);

        // Capture preview: the route names the item as sourceItemId, and a tree holding a withheld item is not there either.
        using var previewSecret = await host.SendAsync(
            HttpMethod.Get, workspace + $"/templates/capture-preview/{under:D}?includeChildren=false", pet);
        using var previewTree = await host.SendAsync(
            HttpMethod.Get, workspace + $"/templates/capture-preview/{folderId:D}?includeChildren=true", pet);
        using var previewOpen = await host.SendAsync(
            HttpMethod.Get, workspace + $"/templates/capture-preview/{open:D}?includeChildren=true", pet);
        using var previewOwner = await host.SendAsync(
            HttpMethod.Get, workspace + $"/templates/capture-preview/{folderId:D}?includeChildren=true", owner);
        Assert.Equal(HttpStatusCode.NotFound, previewSecret.StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, previewTree.StatusCode);
        Assert.Equal(HttpStatusCode.OK, previewOpen.StatusCode);
        Assert.Equal(HttpStatusCode.OK, previewOwner.StatusCode);
    }
}
