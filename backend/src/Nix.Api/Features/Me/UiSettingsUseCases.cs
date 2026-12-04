using System.Collections.Frozen;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;
using Nix.Abstractions;
using Nix.Domain.Primitives;
using Nix.Messaging;
using Nix.Serialization;

namespace Nix.Features.CurrentUser;

/// <summary>
/// The trust boundary for synced interface settings: only known keys, each with its own value
/// type, in a document that cannot grow past a fixed size.
/// </summary>
public static class UiSettingsValidation
{
    /// <summary>The largest patch, and the largest stored document, in UTF-8 bytes.</summary>
    public const int MaximumBytes = 16 * 1024;

    /// <summary>Stable code for a patch with an unknown key or a value of the wrong type.</summary>
    public const string InvalidCode = "me.invalid_ui_settings";

    /// <summary>Stable code for a patch over <see cref="MaximumBytes"/>.</summary>
    public const string TooLargeCode = "me.ui_settings_too_large";

    private const string LayoutKey = "shell.layout";
    private const string SidebarKey = "shell.sidebarHidden";
    private const string MyDayKey = "myDay.widgets";
    private const string MyDaySizesKey = "myDay.widgetSizes";
    private const string MyDayConfigKey = "myDay.widgetConfig";

    // Keep in step with dayWidgetSchema in packages/api-client/src/schemas/ui-settings.ts.
    private static readonly FrozenSet<string> MyDayWidgets = new[]
    {
        "tasks", "habits", "schedule", "daily-note", "capture", "focus", "upcoming", "bookmarks", "recent",
        "next-meeting", "free-time", "week", "overdue", "assigned", "due-week", "reminders", "habit-streaks",
        "messages", "comments", "notifications", "pet-approvals", "pet-activity", "ask-pet", "pet-spend",
        "automations", "recent-files", "saved-view", "countdown",
    }.ToFrozenSet(StringComparer.Ordinal);
    private static readonly FrozenSet<string> OptionalDestinations = new[]
    {
        "daily", "calendar", "habits", "my-day", "chats", "graph", "bookmarks", "templates", "queries", "workspaces", "attachments", "import", "pet",
    }.ToFrozenSet(StringComparer.Ordinal);

    // A null value list means a boolean; otherwise the key takes one of the listed strings. The
    // enum values mirror the web stores that hold each setting today (keyboard-mode-store.ts,
    // text-width-preference.ts, suggestion-preferences.ts for viewSuggestions and choiceOrder); graph.openMode and
    // sites.publishingEnabled have no web store yet and follow the ticket.
    private static readonly FrozenDictionary<string, string[]?> Rules = new Dictionary<string, string[]?>(StringComparer.Ordinal)
    {
        ["editor.keyboardMode"] = ["standard", "vim", "emacs"],
        ["editor.textWidth"] = ["reading", "full"],
        ["editor.pageGuides"] = null,
        ["editor.phraseSuggestions"] = null,
        ["editor.unlinkedMentionUnderline"] = null,
        ["editor.viewSuggestions"] = ["on", "off"],
        ["editor.choiceOrder"] = ["on", "off"],
        ["editor.titleSuggestions"] = null,
        ["dailyNotes.openTodayOnStart"] = null,
        ["sites.publishingEnabled"] = null,
        ["graph.openMode"] = ["page", "dialog", "beside", "tab"],
        ["shell.statusBar"] = null,
        ["shell.iconStrip"] = null,
        ["shell.preferencesSeen"] = null,
    }.ToFrozenDictionary(StringComparer.Ordinal);

    // The shape of a setting name such as "editor.pageGuides"; a null patch value may delete any name of this shape.
    private static readonly Regex KeyShape = new(@"^[a-z][A-Za-z0-9]*(\.[A-Za-z][A-Za-z0-9]*)+$", RegexOptions.CultureInvariant | RegexOptions.ExplicitCapture, TimeSpan.FromMilliseconds(50));

    /// <summary>Returns why a patch is refused, or <see langword="null"/> when it may be merged.</summary>
    public static NixError? Check(IReadOnlyDictionary<string, JsonElement>? patch)
    {
        if (patch is null)
        {
            return new NixError(InvalidCode, "Send a settings object.");
        }

        // Size first: an oversized body is refused whatever it contains.
        var bytes = 0;
        foreach (var (key, value) in patch)
        {
            bytes += Encoding.UTF8.GetByteCount(key) + Encoding.UTF8.GetByteCount(value.GetRawText());
            if (bytes > MaximumBytes)
            {
                return new NixError(TooLargeCode, "Those settings are too large to save.");
            }
        }

        foreach (var (key, value) in patch)
        {
            if (key is not (LayoutKey or SidebarKey or MyDayKey or MyDaySizesKey or MyDayConfigKey) && !Rules.ContainsKey(key))
            {
                // A key retired from the allow-list can still be deleted, so a stored row never becomes unrepairable.
                if (value.ValueKind == JsonValueKind.Null && KeyShape.IsMatch(key))
                {
                    continue;
                }

                return new NixError(InvalidCode, $"'{key}' is not a setting that can be saved.");
            }

            if (!IsValid(key, value))
            {
                return new NixError(InvalidCode, $"'{key}' has a value of the wrong type or an unknown option.");
            }
        }

        return null;
    }

    private static bool IsValid(string key, JsonElement value) =>
        value.ValueKind == JsonValueKind.Null
        || (key switch
        {
            LayoutKey => IsValidLayout(value),
            SidebarKey => IsValidSidebar(value),
            MyDayKey => IsValidWidgets(value),
            MyDaySizesKey => IsValidWidgetSizes(value),
            MyDayConfigKey => IsValidWidgetConfig(value),
            _ => Rules.TryGetValue(key, out var allowed) && (allowed is null
                ? value.ValueKind is JsonValueKind.True or JsonValueKind.False
                : value.ValueKind == JsonValueKind.String && allowed.Contains(value.GetString(), StringComparer.Ordinal)),
        });

    private static bool IsValidWidgets(JsonElement value)
    {
        if (value.ValueKind != JsonValueKind.Array || value.GetArrayLength() > MyDayWidgets.Count)
        {
            return false;
        }

        var seen = new HashSet<string>(StringComparer.Ordinal);
        return value.EnumerateArray().All(widget => widget.ValueKind == JsonValueKind.String
            && MyDayWidgets.Contains(widget.GetString()!)
            && seen.Add(widget.GetString()!));
    }

    private static bool IsValidWidgetSizes(JsonElement value)
    {
        if (value.ValueKind != JsonValueKind.Object || value.EnumerateObject().Count() > MyDayWidgets.Count)
        {
            return false;
        }

        var seen = new HashSet<string>(StringComparer.Ordinal);
        return value.EnumerateObject().All(entry =>
            MyDayWidgets.Contains(entry.Name)
            && seen.Add(entry.Name)
            && entry.Value.ValueKind == JsonValueKind.Object
            && entry.Value.EnumerateObject().Count() == 2
            && entry.Value.TryGetProperty("columns", out var columns) && columns.ValueKind == JsonValueKind.Number && columns.TryGetInt32(out var columnCount) && columnCount is 1 or 2
            && entry.Value.TryGetProperty("height", out var height) && height.ValueKind == JsonValueKind.Number && height.TryGetInt32(out var heightUnits)
            && (heightUnits == 0 || heightUnits is >= 64 and <= 240 && heightUnits % 8 == 0));
    }

    // The two widgets that keep a choice: the saved view's item id and the countdown's title and day.
    private static bool IsValidWidgetConfig(JsonElement value) =>
        value.ValueKind == JsonValueKind.Object
        && value.EnumerateObject().All(entry => entry.Value.ValueKind == JsonValueKind.Object && entry.Name switch
        {
            "saved-view" => entry.Value.EnumerateObject().Count() == 1
                && entry.Value.TryGetProperty("itemId", out var id) && id.ValueKind == JsonValueKind.String && Guid.TryParse(id.GetString(), out _),
            "countdown" => entry.Value.EnumerateObject().Count() == 2
                && entry.Value.TryGetProperty("title", out var title) && title.ValueKind == JsonValueKind.String && title.GetString() is { Length: > 0 and <= 80 }
                && entry.Value.TryGetProperty("date", out var date) && date.ValueKind == JsonValueKind.String
                && DateOnly.TryParseExact(date.GetString(), "yyyy-MM-dd", System.Globalization.CultureInfo.InvariantCulture, System.Globalization.DateTimeStyles.None, out _),
            _ => false,
        });

    private static bool IsValidSidebar(JsonElement value) => value.ValueKind switch
    {
        JsonValueKind.Array => value.GetArrayLength() <= OptionalDestinations.Count
            && value.EnumerateArray().All(entry => entry.ValueKind == JsonValueKind.String && OptionalDestinations.Contains(entry.GetString()!)),
        JsonValueKind.Object => value.EnumerateObject().Count() <= OptionalDestinations.Count
            && value.EnumerateObject().All(entry => OptionalDestinations.Contains(entry.Name)
                && entry.Value.ValueKind is JsonValueKind.True or JsonValueKind.False),
        _ => false,
    };

    private static bool IsValidLayout(JsonElement value)
    {
        if (value.ValueKind != JsonValueKind.Object || value.EnumerateObject().Count() != 2
            || !value.TryGetProperty("preset", out var preset) || preset.ValueKind != JsonValueKind.String
            || preset.GetString() is not ("essentials" or "workspace" or "full")
            || !value.TryGetProperty("overrides", out var overrides) || overrides.ValueKind != JsonValueKind.Object)
        {
            return false;
        }

        var seen = new HashSet<string>(StringComparer.Ordinal);
        return overrides.EnumerateObject().All(option =>
            option.Name is "explorer" or "navigation" or "status" or "view" or "insert" or "advanced"
            && option.Value.ValueKind is JsonValueKind.True or JsonValueKind.False
            && seen.Add(option.Name));
    }

    // Only stored keys whose value passes today's rules are returned, so a key or option retired
    // from the allow-list can never make the client's strict parse of the response fail.
    internal static UiSettingsResponse ToResponse(string? settingsJson, long revision)
    {
        var stored = settingsJson is null
            ? []
            : JsonSerializer.Deserialize(settingsJson, MeJsonContext.Default.DictionaryStringJsonElement) ?? [];
        return new(
            stored.Where(pair => pair.Value.ValueKind != JsonValueKind.Null && IsValid(pair.Key, pair.Value))
                .ToDictionary(pair => pair.Key, pair => pair.Value, StringComparer.Ordinal),
            revision);
    }
}

/// <summary>Reads only the session owner's settings.</summary>
public sealed class GetUiSettingsHandler(IPrincipalUiSettingsStore store, INixSessionContextAccessor session) : IQueryHandler<GetUiSettings, UiSettingsResponse>
{
    /// <inheritdoc />
    public async ValueTask<UiSettingsResponse> HandleAsync(GetUiSettings query, CancellationToken cancellationToken)
    {
        var context = session.Current ?? throw new InvalidOperationException("A session is required.");
        var row = await store.FindAsync(context.TenantId, context.PrincipalId, cancellationToken).ConfigureAwait(false);
        return UiSettingsValidation.ToResponse(row?.SettingsJson, row?.Revision ?? 0);
    }
}

/// <summary>Merges a validated patch into the session owner's settings.</summary>
public sealed class PatchUiSettingsHandler(IPrincipalUiSettingsStore store, INixSessionContextAccessor session) : ICommandHandler<PatchUiSettings, UiSettingsResponse>
{
    /// <inheritdoc />
    public async ValueTask<Result<UiSettingsResponse>> HandleAsync(PatchUiSettings command, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(command);
        if (UiSettingsValidation.Check(command.Settings) is { } refused)
        {
            return Result.Failure<UiSettingsResponse>(refused);
        }

        var context = session.Current ?? throw new InvalidOperationException("A session is required.");
        var patch = command.Settings!;
        var set = patch.Where(pair => pair.Value.ValueKind != JsonValueKind.Null).ToDictionary(pair => pair.Key, pair => pair.Value, StringComparer.Ordinal);
        var remove = patch.Where(pair => pair.Value.ValueKind == JsonValueKind.Null).Select(pair => pair.Key).ToArray();
        var merged = await store.MergeAsync(
            context.TenantId, context.PrincipalId,
            JsonSerializer.Serialize(set, MeJsonContext.Default.DictionaryStringJsonElement), remove, cancellationToken).ConfigureAwait(false);
        return Result.Success(UiSettingsValidation.ToResponse(merged.SettingsJson, merged.Revision));
    }
}
