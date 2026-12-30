using System.Net.ServerSentEvents;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;
using Nix.Domain.Primitives;

namespace Nix.Features.Pets;

internal sealed record PetTaskStepInput(Guid RunId, Guid StepId, Guid WorkspaceId, Guid? ItemId, string Goal,
    IReadOnlyList<string> Context, IReadOnlyList<PetTaskCapability> Capabilities, IReadOnlyList<string>? ScopeAbilities = null, bool PlanMode = false, string? SharingAttestation = null, bool Routine = false);

internal sealed record PetTaskCapability(string Name, string Description, JsonElement? InputSchema = null);

internal sealed record PetTaskPlanStep(string Capability, JsonElement Arguments);

internal sealed record PetTaskStep(string Kind, string? Text, string? Capability, JsonElement? Arguments, string? Scope = null,
    IReadOnlyList<PetTaskPlanStep>? Steps = null);

internal sealed record PetTaskStepContext(Guid? TaskId, Guid WorkspaceId, IReadOnlyList<string> Observations,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingDefault)] bool PlanMode,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] IReadOnlyList<string>? ScopeAbilities);

[JsonSourceGenerationOptions(PropertyNamingPolicy = JsonKnownNamingPolicy.CamelCase)]
[JsonSerializable(typeof(IReadOnlyList<PetTaskCapability>), TypeInfoPropertyName = "Capabilities")]
[JsonSerializable(typeof(PetTaskStepContext))]
internal sealed partial class PetTaskStepJsonContext : JsonSerializerContext;

/// <summary>An in-memory credential and proposal context handed to the companion after authorization.</summary>
internal sealed class PreparedPetTaskStep(PetInlineWorkerRequest request, HashSet<string> capabilities, HashSet<string>? scopeAbilities, bool planMode = false)
{
    internal PetInlineWorkerRequest Request { get; } = request;
    internal bool AllowsPlans => planMode;
    internal bool AllowsScopeRequests => scopeAbilities is not null;
    internal bool Offers(string name) => capabilities.Contains(name);
    internal bool OffersScopeAbility(string name) => scopeAbilities?.Contains(name) == true;
}

public sealed partial class PetWorkerClient
{
    private const int MaxTaskGoalBytes = 8_000;
    private const int MaxTaskCapabilitiesBytes = 65_536;
    private const int MaxTaskContextBytes = 32_000;
    private const int MaxTaskStepOutputBytes = 24_000;
    private const int MaxScopeRequestTextLength = 1_600;

    internal async Task<Result<PreparedPetTaskStep>> PrepareTaskStepAsync(PetProfile pet, PetTaskStepInput input, CancellationToken token)
    {
        if (input.RunId == Guid.Empty || input.StepId == Guid.Empty || input.WorkspaceId == Guid.Empty || input.ItemId == Guid.Empty
            || string.IsNullOrWhiteSpace(input.Goal) || Encoding.UTF8.GetByteCount(input.Goal) > MaxTaskGoalBytes
            || input.Context.Count > 64 || input.Context.Any(value => value.Length > MaxTaskContextBytes)
            || input.Context.Sum(value => value.Length) > MaxTaskContextBytes
            || input.Capabilities.Count > 128 || input.ScopeAbilities is { Count: > 128 })
        {
            return Result.Failure<PreparedPetTaskStep>(InvalidTaskInput());
        }

        var offered = new HashSet<string>(StringComparer.Ordinal);
        var capabilityCharacters = 0;
        foreach (var capability in input.Capabilities)
        {
            if (!IsTaskAbilityName(capability.Name)
                || capability.Description.Length is < 1 or > 2_000
                || capability.InputSchema is { ValueKind: not JsonValueKind.Object }
                || !offered.Add(capability.Name))
            {
                return Result.Failure<PreparedPetTaskStep>(InvalidTaskInput());
            }

            capabilityCharacters += capability.Name.Length + capability.Description.Length + (capability.InputSchema?.GetRawText().Length ?? 0);
            if (capabilityCharacters > MaxTaskCapabilitiesBytes)
            {
                return Result.Failure<PreparedPetTaskStep>(InvalidTaskInput());
            }
        }

        var scopeAbilities = input.ScopeAbilities?.ToHashSet(StringComparer.Ordinal);
        if (input.ScopeAbilities is { } requestedAbilities && scopeAbilities is { } names
            && (names.Count != requestedAbilities.Count || names.Any(name => !IsTaskAbilityName(name))))
        {
            return Result.Failure<PreparedPetTaskStep>(InvalidTaskInput());
        }

        var capabilities = JsonSerializer.Serialize(input.Capabilities, PetTaskStepJsonContext.Default.Capabilities);
        var context = JsonSerializer.Serialize(new PetTaskStepContext(input.ItemId, input.WorkspaceId, input.Context, input.PlanMode, input.ScopeAbilities),
            PetTaskStepJsonContext.Default.PetTaskStepContext);
        if (Encoding.UTF8.GetByteCount(capabilities) > MaxTaskCapabilitiesBytes || Encoding.UTF8.GetByteCount(context) > MaxTaskContextBytes)
        {
            return Result.Failure<PreparedPetTaskStep>(InvalidTaskInput());
        }

        var prepared = await PrepareToolFreeTurnAsync(input.WorkspaceId, input.StepId, input.Goal, capabilities, context,
            "plan_task_step", pet, token, input.SharingAttestation, thinkHarder: true,
            usageSource: input.PlanMode ? PetUsageSources.Plan : input.Routine ? PetUsageSources.Routine : PetUsageSources.Run).ConfigureAwait(false);
        return prepared.IsFailure
            ? Result.Failure<PreparedPetTaskStep>(prepared.Error)
            : Result.Success(new PreparedPetTaskStep(prepared.Value, offered, scopeAbilities, input.PlanMode));
    }

    internal async Task<Result<PetTaskStep>> PlanTaskStepAsync(PreparedPetTaskStep prepared, CancellationToken token)
    {
        using var deadline = CancellationTokenSource.CreateLinkedTokenSource(token);
        deadline.CancelAfter(TimeSpan.FromSeconds(75));
        try
        {
            var opened = await OpenToolFreeTurnAsync(prepared.Request, deadline.Token).ConfigureAwait(false);
            if (opened.IsFailure)
            {
                return Result.Failure<PetTaskStep>(opened.Error);
            }

            using var response = opened.Value;
            var body = await response.Content.ReadAsStreamAsync(deadline.Token).ConfigureAwait(false);
            // The inline stream sends deltas and a final copy of the text in JSON.
            var bounded = new CappedStream(body, 512 * 1024);
            await using var boundedLease = bounded.ConfigureAwait(false);
            await foreach (var entry in SseParser.Create(bounded).EnumerateAsync(deadline.Token).ConfigureAwait(false))
            {
                if (entry.EventType == "error")
                {
                    return Result.Failure<PetTaskStep>(TaskStepUnavailable());
                }

                if (entry.EventType == "done")
                {
                    using var payload = JsonDocument.Parse(entry.Data, new JsonDocumentOptions { AllowDuplicateProperties = false });
                    if (payload.RootElement.ValueKind == JsonValueKind.Object
                        && payload.RootElement.TryGetProperty("text", out var text) && text.ValueKind == JsonValueKind.String
                        && TryParseTaskStep(text.GetString() ?? "", prepared) is { } step)
                    {
                        return Result.Success(step);
                    }

                    var output = payload.RootElement.ValueKind == JsonValueKind.Object
                        && payload.RootElement.TryGetProperty("text", out var raw) && raw.ValueKind == JsonValueKind.String ? raw.GetString() ?? "" : "";
                    var errorPosition = JsonErrorPosition(output);
                    var shown = output.Length > 1_500 ? output[..1_500] : output;
                    LogRejectedStep(output.Length, errorPosition);
                    LogRejectedStepOutput(shown);
                    return Result.Failure<PetTaskStep>(InvalidTaskStep());
                }
            }
        }
        catch (JsonException)
        {
            return Result.Failure<PetTaskStep>(InvalidTaskStep());
        }
        catch (Exception error) when (error is HttpRequestException or IOException or StreamCapExceededException
            || error is OperationCanceledException && !token.IsCancellationRequested)
        {
            return Result.Failure<PetTaskStep>(TaskStepUnavailable());
        }

        return Result.Failure<PetTaskStep>(TaskStepUnavailable());
    }

    // A model sometimes wraps its one JSON object in a Markdown fence; that is the only leniency, the object itself is still checked strictly.
    private static PetTaskStep? TryParseTaskStep(string output, PreparedPetTaskStep prepared)
    {
        var trimmed = output.Trim();
        if (trimmed.StartsWith("```", StringComparison.Ordinal) && trimmed.EndsWith("```", StringComparison.Ordinal) && trimmed.IndexOf('\n', StringComparison.Ordinal) is var newline and > 0)
        {
            trimmed = trimmed[newline..^3].Trim();
        }

        try
        {
            return ParseTaskStep(trimmed, prepared);
        }
        catch (JsonException)
        {
            // Stray text before the object (a model echoing tool-call markup): the last {"kind" to the last } must be the whole object.
            var start = trimmed.LastIndexOf("{\"kind\"", StringComparison.Ordinal);
            if (start < 0 || trimmed.IndexOf("{\"kind\"", StringComparison.Ordinal) != start)
            {
                return null;
            }

            // Also drop closing markup the model echoes after the object (for example </invoke>) and up to three surplus closing braces.
            var tail = trimmed[start..];
            var end = tail.LastIndexOf('}') + 1;
            if (!ClosingTags().IsMatch(tail[end..]))
            {
                return null;
            }

            for (var surplus = 0; surplus < 4 && end - surplus > 0 && tail[end - surplus - 1] == '}'; surplus++)
            {
                try
                {
                    return ParseTaskStep(tail[..(end - surplus)], prepared);
                }
                catch (JsonException)
                {
                    // Try with one closing brace fewer.
                }
            }

            return null;
        }
    }

    private static PetTaskStep? ParseTaskStep(string output, PreparedPetTaskStep prepared)
    {
        if (Encoding.UTF8.GetByteCount(output) > MaxTaskStepOutputBytes)
        {
            return null;
        }

        using var json = JsonDocument.Parse(output, new JsonDocumentOptions { MaxDepth = 24, AllowDuplicateProperties = false });
        var root = json.RootElement;
        if (root.ValueKind != JsonValueKind.Object || !root.TryGetProperty("kind", out var kindField)
            || kindField.ValueKind != JsonValueKind.String)
        {
            return null;
        }

        var kind = kindField.GetString();
        var members = root.EnumerateObject().Count();
        if ((kind is "question" or "complete") && members == 2 && root.TryGetProperty("text", out var field)
            && field.ValueKind == JsonValueKind.String && field.GetString() is { } text && !string.IsNullOrWhiteSpace(text))
        {
            return new PetTaskStep(kind, text, null, null);
        }

        if (kind == "action" && members == 3 && root.TryGetProperty("capability", out var nameField)
            && nameField.ValueKind == JsonValueKind.String && nameField.GetString() is { } name && prepared.Offers(name)
            && root.TryGetProperty("arguments", out var arguments) && arguments.ValueKind == JsonValueKind.Object)
        {
            return new PetTaskStep(kind, null, name, arguments.Clone());
        }

        if (kind == "plan" && members == 3
            && root.TryGetProperty("summary", out var summaryField) && summaryField.ValueKind == JsonValueKind.String
            && summaryField.GetString() is { Length: >= 1 and <= 1_600 } summary && !string.IsNullOrWhiteSpace(summary)
            && root.TryGetProperty("steps", out var stepsField) && stepsField.ValueKind == JsonValueKind.Array
            && stepsField.GetArrayLength() is >= 1 and <= 12)
        {
            var steps = new List<PetTaskPlanStep>();
            foreach (var entry in stepsField.EnumerateArray())
            {
                if (entry.ValueKind != JsonValueKind.Object || entry.EnumerateObject().Count() != 2
                    || !entry.TryGetProperty("capability", out var capabilityField) || capabilityField.ValueKind != JsonValueKind.String
                    || capabilityField.GetString() is not { } capability || !prepared.Offers(capability)
                    || !entry.TryGetProperty("arguments", out var argumentsField) || argumentsField.ValueKind != JsonValueKind.Object)
                {
                    return null;
                }
                steps.Add(new PetTaskPlanStep(capability, argumentsField.Clone()));
            }
            // shortcut: outside plan mode (a routine or job) a model that still answers with a plan runs its first step; the next turn plans the rest, upgrade by letting jobs hold plans.
            return prepared.AllowsPlans
                ? new PetTaskStep("plan", summary, null, null, Steps: steps)
                : new PetTaskStep("action", null, steps[0].Capability, steps[0].Arguments);
        }

        if (kind == "scope" && !prepared.AllowsPlans && prepared.AllowsScopeRequests && root.TryGetProperty("scope", out var scopeField)
            && scopeField.ValueKind == JsonValueKind.String && root.TryGetProperty("text", out var reasonField)
            && reasonField.ValueKind == JsonValueKind.String && reasonField.GetString() is { Length: <= MaxScopeRequestTextLength } reason
            && !string.IsNullOrWhiteSpace(reason))
        {
            if (scopeField.GetString() == "source" && members == 3)
            {
                return new PetTaskStep(kind, reason, null, null, "source");
            }

            if (scopeField.GetString() == "ability" && members == 4 && root.TryGetProperty("ability", out var abilityField)
                && abilityField.ValueKind == JsonValueKind.String && abilityField.GetString() is { } ability
                && prepared.OffersScopeAbility(ability))
            {
                return new PetTaskStep(kind, reason, ability, null, "ability");
            }
        }

        return null;
    }

    [System.Text.RegularExpressions.GeneratedRegex(@"^(\s*</[A-Za-z_:-]+>)*\s*$")]
    private static partial System.Text.RegularExpressions.Regex ClosingTags();

    // Model output can echo page or note text: Information carries its length and where JSON parsing failed, Debug the text.
    [LoggerMessage(Level = LogLevel.Information, Message = "Rejected task step ({Length} characters, JSON error at {Position})")]
    private partial void LogRejectedStep(int length, long position);

    [LoggerMessage(Level = LogLevel.Debug, Message = "Rejected task step (model output): {Output}")]
    private partial void LogRejectedStepOutput(string output);

    private static long JsonErrorPosition(string text)
    {
        try { using var _ = JsonDocument.Parse(text); return -1; }
        catch (JsonException error) { return error.BytePositionInLine ?? -1; }
    }

    private static bool IsTaskAbilityName(string? name) =>
        name is { Length: >= 1 and <= 100 } && char.IsAsciiLetter(name[0])
        && name.All(character => char.IsAsciiLetterOrDigit(character) || character is '_' or '.' or '-');

    private static NixError InvalidTaskInput() => new("pets.task_context_invalid", "The companion job context was invalid or too large.");

    private static NixError InvalidTaskStep() => new("pets.task_step_invalid", "The companion returned a step that could not be used.");

    private static NixError TaskStepUnavailable() => new("pets.task_step_unavailable", "AI could not complete this planning step.");
}
