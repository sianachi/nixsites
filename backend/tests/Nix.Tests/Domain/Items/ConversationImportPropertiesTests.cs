using System.Text.Json.Nodes;
using Nix.Domain.Items;

namespace Nix.Tests.Domain.Items;

public sealed class ConversationImportPropertiesTests
{
    [Fact]
    public void Import_retains_settings_and_content_but_cannot_revive_a_turn_or_deduplication_receipt()
    {
        var source = Guid.NewGuid();
        var pet = Guid.NewGuid();
        var config = new JsonObject
        {
            ["sourceWorkspaceIds"] = new JsonArray(JsonValue.Create(source)),
            ["petId"] = pet,
            ["revision"] = 8,
            ["turn"] = new JsonObject
            {
                ["status"] = "running",
                ["actorId"] = Guid.NewGuid(),
                ["requestId"] = Guid.NewGuid(),
                ["expiresAt"] = "2099-01-01T00:00:00Z"
            },
            ["completedRequestIds"] = new JsonArray(JsonValue.Create(Guid.NewGuid()))
        };
        var bag = new JsonObject { ["title"] = "Imported conversation", ["$chat_config"] = config.ToJsonString() };
        var sanitized = JsonNode.Parse(ConversationImportProperties.Sanitize(bag.ToJsonString(), source)!)!;
        var result = JsonNode.Parse(sanitized["$chat_config"]!.GetValue<string>())!;
        Assert.Equal("Imported conversation", sanitized["title"]!.GetValue<string>());
        Assert.Equal(pet, result["petId"]!.GetValue<Guid>());
        Assert.Equal(source, result["sourceWorkspaceIds"]![0]!.GetValue<Guid>());
        Assert.Equal(8, result["revision"]!.GetValue<int>());
        Assert.Null(result["turn"]);
        Assert.Empty(result["completedRequestIds"]!.AsArray());
    }

    [Fact]
    public void Ordinary_items_are_unchanged()
    {
        Assert.Null(ConversationImportProperties.Sanitize(null, Guid.NewGuid()));
        Assert.Equal("{\"title\":\"A note\"}", ConversationImportProperties.Sanitize("{\"title\":\"A note\"}", Guid.NewGuid()));
    }

    private static string Chat(params Guid[] sources) => new JsonObject
    {
        ["title"] = "Chat",
        ["$chat_config"] = new JsonObject
        {
            ["sourceWorkspaceIds"] = new JsonArray(sources.Select(id => (JsonNode)JsonValue.Create(id)).ToArray()),
            ["petId"] = Guid.NewGuid(),
            ["revision"] = 3,
        }.ToJsonString(),
    }.ToJsonString();

    [Fact]
    public void A_chat_keeps_only_the_destination_workspace_as_a_source()
    {
        var own = Guid.NewGuid();
        var foreign = Guid.NewGuid();

        var result = JsonNode.Parse(ConversationImportProperties.KeepOwnWorkspaceSources(Chat(foreign, own), own)!)!;
        var config = JsonNode.Parse(result["$chat_config"]!.GetValue<string>())!;

        Assert.Equal([own], config["sourceWorkspaceIds"]!.AsArray().Select(id => id!.GetValue<Guid>()));
        Assert.Equal(4, config["revision"]!.GetValue<int>());
        Assert.Equal("Chat", result["title"]!.GetValue<string>());
    }

    [Fact]
    public void A_chat_with_only_foreign_sources_loses_its_configuration_and_an_own_only_chat_is_untouched()
    {
        var own = Guid.NewGuid();
        var foreign = Chat(Guid.NewGuid());

        Assert.Null(JsonNode.Parse(ConversationImportProperties.KeepOwnWorkspaceSources(foreign, own)!)!["$chat_config"]);
        var ownOnly = Chat(own);
        Assert.Equal(ownOnly, ConversationImportProperties.KeepOwnWorkspaceSources(ownOnly, own));
    }

    [Fact]
    public void A_native_import_drops_sources_outside_the_destination_workspace()
    {
        var own = Guid.NewGuid();
        var original = Chat(Guid.NewGuid(), own);

        var restored = JsonNode.Parse(ConversationNativeImportProperties.Restore(original, "{\"title\":\"Chat\"}", own)!)!;
        var config = JsonNode.Parse(restored["$chat_config"]!.GetValue<string>())!;
        Assert.Equal([own], config["sourceWorkspaceIds"]!.AsArray().Select(id => id!.GetValue<Guid>()));

        Assert.Equal("{\"title\":\"Chat\"}", ConversationNativeImportProperties.Restore(Chat(Guid.NewGuid()), "{\"title\":\"Chat\"}", own));
    }
}
