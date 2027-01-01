using System.ComponentModel.DataAnnotations;
using System.Text.Json.Serialization;

namespace Nix.Features.Pets;

/// <summary>Independent appearance and communication preferences for one companion.</summary>
/// <remarks>
/// <c>ApplyWithoutAsking</c> is the pet's default for the conversation switch that runs clean
/// changes without an approval click (moves, trash and external links still ask).
/// It is a client-side convenience with no server authority: every change still runs under the
/// owner's own permissions. Last and defaulted so stored profiles without it read as off.
/// <c>Model</c> is the model chat uses; empty means the provider's default (Haiku class for Anthropic).
/// </remarks>
public sealed record PetProfile(Guid Id, string Name, string Appearance, string Instructions, bool ApplyWithoutAsking = false, string Provider = PetProviders.Anthropic, string Model = "");

/// <summary>Account preferences. Device placement is deliberately absent.</summary>
/// <remarks>
/// <c>InlineWriting</c> is the separate opt-in for sending text the person selects in a note to
/// the model provider from the editor. It defaults to off, and settings stored before it existed
/// read as off. <c>Memories</c> are what the pet has learned about the owner, which the owner sees and
/// edits in Settings. <c>MonthlyBudgetUsd</c> is the person's optional limit on what their pets may cost in a calendar month (their time zone), in USD
/// (<see langword="null"/> is no limit); at the limit new turns are refused. <c>MemoryMode</c> is <c>off</c> (nothing reaches the model and nothing is saved),
/// <c>ask</c> (each new memory waits for the owner's click) or <c>always</c> (saved without asking, with
/// Undo). All three trail and default so a stored document without them still deserialises.
/// </remarks>
public sealed record PetSettings(bool Enabled, Guid? ActivePetId, IReadOnlyList<PetProfile> Profiles, bool InlineWriting = false, IReadOnlyList<PetMemory>? Memories = null, string MemoryMode = PetMemoryModes.Ask, decimal? MonthlyBudgetUsd = null);

/// <summary>How the pet may save memories.</summary>
public static class PetMemoryModes
{
    /// <summary>No memories reach the model and none are saved.</summary>
    public const string Off = "off";

    /// <summary>Each new memory waits for the owner to approve it.</summary>
    public const string Ask = "ask";

    /// <summary>Memories are saved without asking, each with Undo.</summary>
    public const string Always = "always";
}

/// <summary>Where a pet learned a fact: a <c>conversation</c> or <c>message</c> item, its title and who said it, as they were then.</summary>
public sealed record PetMemorySource(string Kind, Guid Id, string Title, string Author);

/// <summary>One fact the pet saved, or the owner wrote, about the owner; <c>Source</c> says where a pet learned it.</summary>
public sealed record PetMemory(Guid Id, string Text, DateTimeOffset CreatedAt, PetMemorySource? Source = null);

/// <summary>The saved document and its concurrency version.</summary>
public sealed record PetSettingsResponse(long Revision, PetSettings Settings);

/// <summary>Replaces the owner's preferences only at the version they edited.</summary>
public sealed record SavePetSettingsRequest(long ExpectedRevision, PetSettings Settings);

/// <summary>The pet's provider availability and conversation state, without credentials or inferred entitlements.</summary>
/// <remarks>
/// <c>LockedRead</c> says the conversation's model thread holds a tool result read from under a
/// lock. The client holds every write for the owner while it is set; only a new thread clears it.
/// <c>Title</c> names the live conversation (the owner's rename, else its first message).
/// </remarks>
[System.Diagnostics.CodeAnalysis.SuppressMessage("Design", "CA1054", Justification = "The wire contract uses an empty string when no device login is pending; clients allowlist the provider URL.")]
[System.Diagnostics.CodeAnalysis.SuppressMessage("Design", "CA1056", Justification = "The wire contract uses an empty string when no device login is pending; clients allowlist the provider URL.")]
public sealed record PetConnectionResponse(string Provider, string Status, string Reason, bool CanConnect,
    string State = "idle", IReadOnlyList<PetMessage>? Messages = null,
    IReadOnlyList<PetModel>? Models = null, IReadOnlyList<PetToolCall>? Tools = null, IReadOnlyList<PetHistoryEntry>? History = null,
    long Revision = 0, bool LockedRead = false, string Title = "", bool ServerWrites = false, string TurnId = "",
    string ConversationId = "", PetPlannedBatch? PlannedBatch = null);

/// <summary>A complete private-chat tool batch available for exact durable plan adoption.</summary>
public sealed record PetPlannedBatch(string TurnId, string ConversationId, IReadOnlyList<string> ToolIds, bool Ready,
    PetSourceScopeDescriptor? SourceScope = null, PetPlannedToolScope? Scope = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] bool? RequiresReadDecision = null);

/// <summary>The original conversation anchor and read-only mode supplied by the companion.</summary>
public sealed record PetPlannedToolScope(
    [property: JsonRequired, JsonIgnore(Condition = JsonIgnoreCondition.Never)] Guid? RootItemId,
    [property: JsonRequired, JsonIgnore(Condition = JsonIgnoreCondition.Never)] bool ReadOnly);

/// <summary>The nonsecret source scope of a turn, validated by Core before disclosure.</summary>
public sealed record PetSourceScopeDescriptor(string Kind, IReadOnlyList<Guid>? ItemIds = null,
    IReadOnlyList<Guid>? ReadOnlyWorkspaceIds = null);

/// <summary>A private archived conversation in this workspace and pet.</summary>
public sealed record PetHistoryEntry(string Id, string Title, string CreatedAt);

/// <summary>A model offered by the pet's provider.</summary>
public sealed record PetModel(string Id, string Name, bool Default, bool SupportsTools = true);

/// <summary>A bounded tool request and its private execution receipt.</summary>
public sealed record PetToolCall(string Id, string Arguments, string Status, string Result, string ClaimId,
    PetToolPlanBinding? PlanBinding = null);

/// <summary>The exact durable plan association of an adopted model tool call.</summary>
public sealed record PetToolPlanBinding(string ToolId, Guid RunId, Guid PlanId, int PlanVersion, string ReviewDigest, Guid StepId);

/// <summary>One private conversation message. Changes the pet proposes are tool calls, never part of a message.</summary>
public sealed record PetMessage(string Id, string Role, string Text);

/// <summary>One container in the map a conversation's first message carries.</summary>
/// <param name="Id">The container item.</param>
/// <param name="Title">Its title (240 characters at most).</param>
/// <param name="Type">Its body type (64 characters at most).</param>
/// <param name="ViewKinds">The view kinds it offers, when the client knows them (12 at most, 40 characters each).</param>
public sealed record PetWorkspaceMapEntry(Guid Id, string Title, string Type, IReadOnlyList<string>? ViewKinds = null);

/// <summary>Companion operation. Identity and permissions are always derived by Core.</summary>
/// <remarks>
/// <c>Today</c> (yyyy-MM-dd in the owner's zone) and <c>TimeZone</c> (an IANA name) let the model
/// resolve relative dates; <c>WorkspaceMap</c> (at most 40 containers) is sent with a
/// conversation's first message only. <c>ToolLockedContent</c> reports, with a tool result, that the
/// result came from an item under a lock; it can only tighten what runs without asking. All of these
/// are the client's own view and never used for an authorization decision; every tool the model
/// calls is still checked against the caller's permissions.
/// <c>RootItemId</c> scopes a conversation to one readable item and its children. <c>ReadOnly</c>
/// limits the companion's tools; it never grants permission to read workspace data.
/// <c>ItemIds</c> attaches up to <see cref="PetWorkerClient.MaxSharedItems"/> items to a send, alongside
/// <c>ItemId</c>; the two are merged and de-duplicated, and each id gets the same checks. <c>SharedText</c>
/// is text the person selected in those items. <c>ReplaceFromMessageId</c> (send only) names the user
/// message the new turn replaces: the worker drops it and every message after it first.
/// <c>Text</c> is the new title for <c>rename</c>. <c>HistoryId</c> names the archive for <c>read_history</c>,
/// <c>delete_history</c> and <c>resume_history</c>, and for <c>rename</c> when it renames an archive rather
/// than the live conversation.
/// <c>ToolImage</c> (tool_result only) is a picture the result carries, a <c>data:image/jpeg;base64</c> URL of
/// at most <see cref="PetWorkerClient.MaxToolImageLength"/> characters, read by the browser from a file the
/// caller could open.
/// <c>ReadWithoutAsking</c> (send only) is the device setting that lets read tools run without a click; Core
/// sends the companion a turn token only when it is set.
/// <c>tool_approve</c> (an approved write the companion runs itself) carries <c>ToolId</c>, <c>RequestId</c>,
/// <c>ApprovedOperation</c> (the tool operation on the card the owner approved), the preview <c>Fingerprint</c>
/// the owner saw, <c>EditedArguments</c> and <c>EditNote</c> when the owner changed the request, and
/// <c>Automatic</c> when "Apply without asking" sent it. Core mints the write token only for this operation.
/// <c>ThinkHarder</c> (send only) runs this one message on the provider's larger model, over the pet's own pick.
/// <c>CurrentViewId</c> identifies a saved view selected on the one page shared with this turn.
/// A selection never grants access to that item or the rows displayed in the view.
/// <c>MaxToolCalls</c> (send only) lowers the workspace tool call limit for this turn; it defaults to 20.
/// <c>MessageId</c> names a chat message: a pet's turn in that message's thread is its own conversation, with the same tools and approvals as a pet chat. From the app only <c>read</c>, <c>tool_claim</c>, <c>tool_result</c> and <c>tool_approve</c> take it; Core starts the turns itself.
/// </remarks>
public sealed record PetRuntimeRequest(string Operation, Guid? WorkspaceId = null, Guid? PetId = null,
    Guid? RequestId = null, string Text = "", Guid? ItemId = null, string SharedText = "",
    string Model = "", bool WorkspaceAccess = false, string ToolId = "", string ToolResult = "", bool ToolSuccess = false, Guid? HistoryId = null,
    string Mode = "", string Today = "", string TimeZone = "", IReadOnlyList<PetWorkspaceMapEntry>? WorkspaceMap = null,
    bool ToolLockedContent = false, Guid? RootItemId = null, bool ReadOnly = false,
    IReadOnlyList<Guid>? ItemIds = null, Guid? ReplaceFromMessageId = null, string ToolImage = "",
    bool ReadWithoutAsking = false, string Fingerprint = "", string EditedArguments = "", string EditNote = "",
    bool Automatic = false, string ApprovedOperation = "", string ConsentMode = "", bool ThinkHarder = false, Guid? MessageId = null,
    [property: Range(1, 20)] int? MaxToolCalls = null, [property: StringLength(128)] string? CurrentViewId = null);

/// <summary>Opens a chat event stream: the conversation is the workspace, the pet and, for a note chat, the note.</summary>
public sealed record PetStreamRequest(Guid WorkspaceId, Guid PetId, string Mode = "", Guid? RootItemId = null);

/// <summary>One item attached to a turn: its id and the title Core read for it.</summary>
internal sealed record PetWorkerItem(string Id, string Title);

internal sealed record PetWorkerRequest(string TenantId, string PrincipalId, string WorkspaceId,
    string PetId, string Operation, string RequestId, string Text, string Instructions,
    string ItemId, string ItemTitle, string SharedText, string Model, bool WorkspaceAccess,
    string ToolId, string ToolResult, bool ToolSuccess, string HistoryId, string Mode, long After,
    string Today, string TimeZone, IReadOnlyList<PetWorkspaceMapEntry>? WorkspaceMap, bool ToolLockedContent,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? RootItemId,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingDefault)] bool ReadOnly,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] IReadOnlyList<PetWorkerItem>? Items,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? ReplaceFromMessageId,
    // The pet's provider and, for a key provider, the owner's key: forwarded on every request
    // over the internal channel and held by the worker in memory only. Never logged.
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? Provider = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? ApiKey = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? ConversationItemId = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] IReadOnlyList<string>? SourceWorkspaceIds = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] IReadOnlyList<PetMessage>? EarlierMessages = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? ToolImage = null,
    // A short-lived read token the companion runs this turn's read tools with. Like the API key it
    // crosses the internal channel only and is never logged.
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? TurnToken = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingDefault)] bool ReadWithoutAsking = false,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingDefault)] string? Fingerprint = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingDefault)] string? EditedArguments = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingDefault)] string? EditNote = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingDefault)] bool Automatic = false,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingDefault)] string? ApprovedOperation = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? SharingAttestation = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? ConsentMode = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingDefault)] bool ThinkHarder = false,
    // Core's signed ticket for the turn's usage report and the one budget line the turn carries; see PetUsageService.
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? UsageTicket = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? BudgetLine = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? MessageId = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] int? MaxToolCalls = null,
    // The address people open this install at, so a pet writes real links instead of a made-up host.
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? AppOrigin = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? CurrentViewId = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? ThreadUserText = null);

/// <summary>One inline writing request from the editor: the person's selection and what to do with it.</summary>
/// <param name="WorkspaceId">The workspace the item is in.</param>
/// <param name="ItemId">The item being edited; the caller must be able to read it and it must not be locked.</param>
/// <param name="RequestId">Client-chosen identity of this request, passed to the worker for tracing and de-duplication.</param>
/// <param name="Kind">One of continue, summarise, improve, fix, translate, action_items, custom.</param>
/// <param name="Selection">The material to work on (16,000 bytes of UTF-8 at most); empty only for continue and custom.</param>
/// <param name="Instruction">The person's own words; required for custom (2,000 bytes at most).</param>
/// <param name="Context">Surrounding text for orientation (32,000 bytes of UTF-8 at most).</param>
/// <param name="Language">The target language; required for translate (64 bytes at most).</param>
/// <param name="Model">An optional model identifier offered by the connected runtime.</param>
public sealed record PetInlineRequest(Guid WorkspaceId, Guid ItemId, Guid RequestId, string Kind,
    string Selection, string? Instruction = null, string? Context = null, string? Language = null, string? Model = null);

/// <summary>The worker's inline operation. Unknown fields are refused by the worker, so this is exactly its shape.</summary>
internal sealed record PetInlineWorkerRequest(string TenantId, string PrincipalId, string WorkspaceId,
    string PetId, string Operation, string RequestId, string Text, string SharedText, string ContextText,
    string InlineKind, string Language, string Model,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? Provider = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? ApiKey = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? SharingAttestation = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingDefault)] bool ThinkHarder = false,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? UsageTicket = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? BudgetLine = null);

[JsonSourceGenerationOptions(PropertyNamingPolicy = JsonKnownNamingPolicy.CamelCase)]
[JsonSerializable(typeof(PetSettings))]
[JsonSerializable(typeof(PetSettingsResponse))]
[JsonSerializable(typeof(SavePetSettingsRequest))]
[JsonSerializable(typeof(PetConnectionResponse))]
[JsonSerializable(typeof(PetProvidersResponse))]
[JsonSerializable(typeof(ListPetProviderModelsRequest))]
[JsonSerializable(typeof(PetProviderModelsResponse))]
[JsonSerializable(typeof(PetProviderKeyResponse))]
[JsonSerializable(typeof(SavePetProviderKeyRequest))]
[JsonSerializable(typeof(PetRuntimeRequest))]
[JsonSerializable(typeof(PetCallRequest))]
[JsonSerializable(typeof(PetCallReceiptRequest))]
[JsonSerializable(typeof(PetCallResponse))]
[JsonSerializable(typeof(PetStreamRequest))]
[JsonSerializable(typeof(PetInlineRequest))]
[JsonSerializable(typeof(PetWorkerRequest))]
[JsonSerializable(typeof(PetInlineWorkerRequest))]
[JsonSerializable(typeof(PetUsageResponse))]
[JsonSerializable(typeof(RecordPetUsageRequest))]
internal sealed partial class PetJsonContext : JsonSerializerContext;
