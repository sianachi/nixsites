using System.Text.Json;
using System.Text.Json.Nodes;

namespace Nix.Domain.Items;

/// <summary>Copied item content retains conversation settings, never an executable turn capability.</summary>
public static class ConversationImportProperties
{
    /// <summary>Interrupts a saved turn when its note leaves the active lifecycle.</summary>
    public static string? InterruptConfiguration(string? properties)
    {
        try
        {
            var bag = properties is null ? null : JsonNode.Parse(properties) as JsonObject;
            if (bag?["$chat_config"] is not JsonValue value || !value.TryGetValue<string>(out var json)
                || JsonNode.Parse(json) is not JsonObject config || config["turn"] is not JsonObject turn
                || turn["status"]?.GetValue<string>() != "running")
            {
                return null;
            }
            config["revision"] = (config["revision"]?.GetValue<long>() ?? 0) + 1;
            turn["status"] = "interrupted";
            turn["error"] = "The conversation was removed from the active workspace. Send a new message after restoring it.";
            return config.ToJsonString();
        }
        catch (Exception exception) when (exception is JsonException or InvalidOperationException)
        {
            return null;
        }
    }

    /// <summary>
    /// Keeps only the chat sources that are the destination workspace itself: a chat that arrives
    /// by import, copy or cross-workspace move must be configured again, through the
    /// acknowledgement, before it answers from another workspace. A chat left with no source loses
    /// its configuration.
    /// </summary>
    public static string? KeepOwnWorkspaceSources(string? properties, Guid workspaceId)
    {
        try
        {
            if (properties is null || JsonNode.Parse(properties) is not JsonObject bag
                || bag["$chat_config"] is not JsonValue value || !value.TryGetValue<string>(out var json)
                || JsonNode.Parse(json) is not JsonObject configuration)
            {
                return properties;
            }

            var sources = configuration["sourceWorkspaceIds"] as JsonArray;
            if (sources is null)
            {
                return properties;
            }

            var kept = sources.Where(source => source is JsonValue v && v.TryGetValue<Guid>(out var id) && id == workspaceId)
                .Select(source => source!.DeepClone()).ToArray();
            if (kept.Length == sources.Count)
            {
                return properties;
            }

            if (kept.Length == 0)
            {
                bag.Remove("$chat_config");
            }
            else
            {
                configuration["sourceWorkspaceIds"] = new JsonArray(kept);
                configuration["revision"] = (configuration["revision"]?.GetValue<long>() ?? 0) + 1;
                bag["$chat_config"] = configuration.ToJsonString();
            }

            return bag.ToJsonString();
        }
        catch (Exception exception) when (exception is JsonException or InvalidOperationException or FormatException)
        {
            return properties;
        }
    }

    public static string? Sanitize(string? properties, Guid workspaceId)
    {
        if (properties is null)
        {
            return null;
        }
        try
        {
            var bag = JsonNode.Parse(properties) as JsonObject;
            if (bag is null || !bag.ContainsKey("$chat_config"))
            {
                return properties;
            }
            if (bag["$chat_config"] is not JsonValue value || !value.TryGetValue<string>(out var json)
                || JsonNode.Parse(json) is not JsonObject configuration)
            {
                bag.Remove("$chat_config");
                return bag.ToJsonString();
            }
            configuration["turn"] = null;
            configuration["completedRequestIds"] = new JsonArray();
            bag["$chat_config"] = configuration.ToJsonString();
            return KeepOwnWorkspaceSources(bag.ToJsonString(), workspaceId);
        }
        catch (JsonException)
        {
            return properties;
        }
    }
}
