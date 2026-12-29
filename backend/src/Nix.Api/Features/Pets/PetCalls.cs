using System.Diagnostics.CodeAnalysis;
using System.Globalization;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using Microsoft.AspNetCore.DataProtection;
using Microsoft.AspNetCore.Http.HttpResults;
using Microsoft.AspNetCore.Mvc;
using Microsoft.Extensions.DependencyInjection;
using Nix.Abstractions;
using Nix.Domain.Identity;
using Nix.Domain.Items;
using Nix.Domain.Primitives;
using Nix.Domain.Tenancy;
using Nix.Errors;
using Nix.Features.Items;
using Nix.Features.Locks;
using Nix.Features.Workspaces;
using Nix.Messaging;
using Nix.Persistence.Pets;
using Nix.Persistence.Workspaces;

namespace Nix.Features.Pets;

/// <summary>Call lifecycle commands. Only reserve accepts a payer. A call ID never grants access.</summary>
public sealed record PetCallRequest(string Operation, Guid? CallId = null, Guid? RequestId = null,
    Guid? WorkspaceId = null, Guid? PetId = null, string? Payer = null, int? Minutes = null,
    string? Offer = null, string? Kind = null, string? Content = null, string? ToolId = null, string? Outcome = null,
    Guid? ClaimId = null, string? ToolResult = null, bool? WorkspaceAccess = null, Guid? RootItemId = null, bool? ReadOnly = null,
    string? TimeZone = null, DateOnly? Today = null) : ICommand<PetCallResponse>;

/// <summary>Safe call details. Provider credentials and sideband addresses never cross this boundary.</summary>
public sealed record PetCallResponse(string State, Guid? CallId = null, int? Seconds = null,
    string? Answer = null, string? KeyHint = null, bool InstanceAvailable = false,
    string? Content = null, IReadOnlyList<SavedCall>? History = null, string? ToolId = null, string? Arguments = null, bool Claimed = false);

internal static class PetCallEndpoint
{
    internal const string ReceiptPath = "/internal/pets/calls/receipt";

    internal static bool IsReceipt(HttpRequest request) => HttpMethods.IsPost(request.Method)
        && (request.Path.Value ?? "").TrimEnd('/').Equals(ReceiptPath, StringComparison.OrdinalIgnoreCase);

    internal static async Task<Results<Ok<PetCallResponse>, ProblemHttpResult>> Handle(
        PetCallRequest request, HttpContext http, [FromServices] NixDispatcher dispatcher)
    {
        http.Response.Headers.CacheControl = "no-store";
        var result = await dispatcher.SendAsync<PetCallRequest, PetCallResponse>(request, http.RequestAborted).ConfigureAwait(false);
        if (result.IsSuccess)
        {
            return TypedResults.Ok(result.Value);
        }

        var error = result.Error;
        return TypedResults.Problem(ApiProblem.Create(http, error.Code switch
        {
            "pets.not_found" => 404,
            "pets.busy" => 409,
            "pets.unavailable" => 503,
            "pets.interactive_only" or PetUsageService.BudgetExhausted => 403,
            _ => 422,
        }, error.Code, "Companion call", error.Message));
    }

    internal static async Task<IResult> Receive(PetCallReceiptRequest request, HttpContext http,
        [FromServices] PetCallSettlement settlement)
    {
        if (settlement.Open(request.Ticket) is not { } ticket)
        {
            return TypedResults.Unauthorized();
        }
        if (PetCallReceipt.Parse(request.Receipt) is not { } receipt)
        {
            return TypedResults.BadRequest();
        }

        _ = await settlement.RecordAsync(ticket.Owner, ticket.CallId, receipt, http.RequestAborted).ConfigureAwait(false);
        return TypedResults.NoContent();
    }
}

[SuppressMessage("Performance", "CA1812", Justification = "Bound from the trusted worker request.")]
internal sealed record PetCallReceiptRequest(string? Ticket, JsonElement Receipt);

/// <summary>Short RLS transactions bracket provider I/O. Startup is charged against a committed reservation.</summary>
[SuppressMessage("Performance", "CA1812", Justification = "Created by dependency injection.")]
internal sealed class PetCallHandler(PetCallStore store, PetWorkerClient worker, IConfiguration config,
    INixSessionContextAccessor session, IPetProviderCredentialStore credentials, PetProviderKeyProtector protector,
    NixDispatcher dispatcher, IPermissionResolver permissions, PetUsageService usage, TimeProvider clock,
    AccessTokenSessionContext access, CredentialSessionContext consumer, IIsolatedUnitOfWork isolated,
    PetCallSettlement settlement, IBrowserSessions browserSessions, IItemTree tree) : ICommandHandler<PetCallRequest, PetCallResponse>
{
    private const string Prefix = "Nix:Pets:Calls:";
    private const int MinimumSeconds = 15;
    private const decimal MaxEstimatedUsdPerMinute = 0.10m;
    private const int HeartbeatLeaseSeconds = 25;
    private NixSessionContext Owner => session.Current ?? throw new InvalidOperationException("A session is required.");
    private static Result<PetCallResponse> Fail(string code, string message) => Result.Failure<PetCallResponse>(new(code, message));
    private static Result<PetCallResponse> Invalid => Fail("pets.invalid_request", "Check the call options and try again.");
    private static Result<PetCallResponse> Missing => Fail("pets.not_found", "This call is unavailable.");
    private static Result<PetCallResponse> NoKey => Fail("pets.no_provider_key", "The selected billing source is unavailable. Choose a key in Calls.");
    private static Result<PetCallResponse> Busy => Fail("pets.busy", "A call is already active or this request was already used.");
    private static Result<PetCallResponse> ConnectionFailed =>
        Fail("pets.unavailable", "OpenAI could not connect. Check call access, billing and the selected key.");
    private bool Enabled => config.GetValue(Prefix + "Enabled", false);
    private string? SharedKey => Enabled && config.GetValue(Prefix + "AllowShared", false)
        && config.GetValue(Prefix + "SharedKeyVerified", false)
        && Minutes("UserMinutes", 60) > 0 && Minutes("InstanceMinutes", 600) > 0 && Minutes("MaxMinutes", 30) > 0
        && PetProviders.IsPlausibleKey(config[Prefix + "OpenAiKey"]) ? config[Prefix + "OpenAiKey"] : null;

    public async ValueTask<Result<PetCallResponse>> HandleAsync(PetCallRequest command, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(command);
        var token = cancellationToken;
        if (!access.IsInteractive || consumer.CredentialId is not { } browser)
        {
            return Fail("pets.interactive_only", "Sign in to use Companion calls.");
        }
        if (command.Operation == "info")
        {
            var key = await credentials.FindAsync(Owner.TenantId, Owner.PrincipalId, PetProviders.OpenAi, token).ConfigureAwait(false);
            return Result.Success(new PetCallResponse(Enabled ? "ready" : "disabled", KeyHint: key?.KeyHint, InstanceAvailable: SharedKey is not null));
        }
        if (command.Operation == "reserve")
        {
            return await ReserveAsync(command, browser, token).ConfigureAwait(false);
        }
        if (command.Operation == "history" && command.WorkspaceId is { } workspace && command.PetId is { } pet)
        {
            return await CanUseAsync(workspace, token).ConfigureAwait(false)
                ? Result.Success(new PetCallResponse("history", History: await store.HistoryAsync(workspace, pet, token).ConfigureAwait(false)))
                : Missing;
        }
        if (command.CallId is not { } id || await store.FindAsync(id, token).ConfigureAwait(false) is not { } call)
        {
            return Missing;
        }

        switch (command.Operation)
        {
            case "forget":
                await store.ForgetAsync(id, token).ConfigureAwait(false);
                return Result.Success(new PetCallResponse("removed", id));
            case "read":
            case "save":
                return await HistoryAsync(command, call, token).ConfigureAwait(false);
            case "end":
                return await EndAsync(call, token).ConfigureAwait(false);
            case "connect" when call.ConsumerId == browser:
                return await ConnectAsync(command, call, token).ConfigureAwait(false);
            case "status" or "interrupt" or "claim" or "prompt" when call.ConsumerId == browser:
                return await StatusAsync(command, call, token).ConfigureAwait(false);
            case "connect" or "status" or "interrupt" or "claim" or "prompt":
                return Missing;
            default:
                return Invalid;
        }
    }

    private async Task<Result<PetCallResponse>> HistoryAsync(PetCallRequest request, CallReservation call, CancellationToken token)
    {
        if (!await CanUseAsync(call.WorkspaceId, token).ConfigureAwait(false))
        {
            return Missing;
        }
        if (request.Operation == "read")
        {
            var content = await store.ReadAsync(call.Id, token).ConfigureAwait(false);
            return content is null ? Missing : Result.Success(new PetCallResponse("history", call.Id, Content: content));
        }
        if (call.State is not ("closed" or "unconfirmed") || request.Kind is not ("summary" or "transcript")
            || string.IsNullOrWhiteSpace(request.Content) || request.Content.Contains('\0', StringComparison.Ordinal)
            || Encoding.UTF8.GetByteCount(request.Content) > 262144)
        {
            return Invalid;
        }
        return await store.SaveAsync(call.Id, request.Kind, request.Content, token).ConfigureAwait(false)
            ? Result.Success(new PetCallResponse("saved", call.Id))
            : Missing;
    }

    private async Task<bool> CanUseAsync(Guid id, CancellationToken token)
    {
        if (id == Guid.Empty)
        {
            return false;
        }
        var workspace = await dispatcher.QueryAsync<GetWorkspace, WorkspaceSnapshot?>(new(new WorkspaceId(id)), token).ConfigureAwait(false);
        return workspace is { Closed: false, LifecycleState: "active", PendingInvitationId: null }
            && await permissions.CanReadWorkspaceAsync(workspace.Id, token).ConfigureAwait(false);
    }

    private async Task<bool> CanUseRootAsync(Guid workspaceId, Guid? rootItemId, CancellationToken token)
    {
        if (rootItemId is not { } root)
        {
            return true;
        }

        var id = new ItemId(root);
        var item = await dispatcher.QueryAsync<GetItem, Result<Item>>(new(id), token).ConfigureAwait(false);
        if (item.IsFailure || item.Value.WorkspaceId.Value != workspaceId
            || await tree.IsWithheldFromPetsAsync(id, token).ConfigureAwait(false))
        {
            return false;
        }

        var state = await dispatcher.QueryAsync<GetItemLock, Result<ItemLockState>>(new(id), token).ConfigureAwait(false);
        return state.IsSuccess && !state.Value.Locked;
    }

    private async Task<PetProfile?> ReadActivePetAsync(Guid petId, CancellationToken token)
    {
        var settings = (await dispatcher.QueryAsync<GetPetSettings, PetSettingsResponse>(new(), token).ConfigureAwait(false)).Settings;
        return settings.Enabled ? settings.Profiles.FirstOrDefault(profile => profile.Id == petId) : null;
    }

    private async Task<(string? Key, string? Revision)> KeyAsync(bool shared, CancellationToken token)
    {
        if (shared)
        {
            var key = SharedKey;
            return key is null ? default : (key, Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(key))));
        }
        var stored = await credentials.FindAsync(Owner.TenantId, Owner.PrincipalId, PetProviders.OpenAi, token).ConfigureAwait(false);
        if (stored is null)
        {
            return default;
        }
        try
        {
            var key = protector.Unprotect(stored.ProtectedKey);
            return PetProviders.IsPlausibleKey(key)
                ? (key, Convert.ToHexString(SHA256.HashData(stored.ProtectedKey.Span)))
                : default;
        }
        catch (CryptographicException)
        {
            return default;
        }
    }

    private int Minutes(string name, int fallback) => Math.Clamp(config.GetValue(Prefix + name, fallback), 0, 1000000) * 60;

    private async Task<Result<PetCallResponse>> ReserveAsync(PetCallRequest request, Guid browser, CancellationToken token)
    {
        if (request.RequestId is not { } requestId || requestId == Guid.Empty || request.Payer is not ("personal" or "instance")
            || request.Minutes is not (>= 1 and <= 60) || request.PetId is not { } pet || pet == Guid.Empty
            || request.WorkspaceId is not { } workspace || !await CanUseAsync(workspace, token).ConfigureAwait(false))
        {
            return Invalid;
        }
        if (!Enabled || await ReadActivePetAsync(pet, token).ConfigureAwait(false) is null)
        {
            return Missing;
        }
        var shared = request.Payer == "instance";
        var credential = await KeyAsync(shared, token).ConfigureAwait(false);
        if (credential.Revision is not { } revision)
        {
            return NoKey;
        }

        var now = clock.GetUtcNow();
        if (await store.FindStaleAsync(now, token).ConfigureAwait(false) is { } stale)
        {
            _ = await EndAsync(stale, token).ConfigureAwait(false);
        }

        await store.LockReservationAsync(shared, token).ConfigureAwait(false);
        now = clock.GetUtcNow();
        if (await store.FindByRequestAsync(requestId, token).ConfigureAwait(false) is { } existing)
        {
            return existing is { State: "reserved" } && existing.LeaseUntil > now && existing.Shared == shared
                && existing.WorkspaceId == workspace && existing.PetId == pet && existing.ConsumerId == browser
                && existing.CredentialRevision == revision
                ? Result.Success(new PetCallResponse("reserved", existing.Id, existing.Seconds))
                : Busy;
        }
        var limit = Math.Min(request.Minutes.Value * 60, Minutes("MaxMinutes", 30));
        if (shared)
        {
            limit = Math.Min(limit, await store.SharedAllowanceAsync(Minutes("UserMinutes", 60), Minutes("InstanceMinutes", 600), token).ConfigureAwait(false));
        }
        else
        {
            var budget = await usage.BudgetAsync(token).ConfigureAwait(false);
            if (budget.RemainingUsd is { } remaining)
            {
                var (from, to, _) = PetUsageService.MonthOf(now, budget.TimeZone);
                var held = await store.PersonalHoldAsync(from, to, token).ConfigureAwait(false);
                limit = (int)Math.Min(limit, decimal.Floor(Math.Max(0, remaining - held) * 60 / MaxEstimatedUsdPerMinute));
            }
        }
        if (limit < MinimumSeconds)
        {
            return Fail(PetUsageService.BudgetExhausted, "The selected call allowance is exhausted.");
        }

        var expiry = now.AddSeconds(45);
        var call = new CallReservation(Guid.NewGuid(), workspace, pet, browser, shared, revision, now, expiry, expiry, "reserved",
            limit, decimal.Round(limit * MaxEstimatedUsdPerMinute / 60, 6));
        return await store.ReserveAsync(call, requestId, token).ConfigureAwait(false)
            ? Result.Success(new PetCallResponse("reserved", call.Id, limit))
            : Busy;
    }

    // The held time is already included in both shared limits. A personal call settles
    // against its start month even if the next heartbeat falls in a new month.
    private async Task<bool> WithinAllowanceAsync(CallReservation call, PetCallStore rows, PetUsageService budgets, CancellationToken token)
    {
        if (call.Seconds > Minutes("MaxMinutes", 30))
        {
            return false;
        }
        if (call.Shared)
        {
            return await rows.SharedAllowanceAsync(Minutes("UserMinutes", 60), Minutes("InstanceMinutes", 600), token)
                .ConfigureAwait(false) >= 0;
        }

        var budget = await budgets.BudgetAtAsync(call.CreatedAt, token).ConfigureAwait(false);
        var (from, to, _) = PetUsageService.MonthOf(call.CreatedAt, budget.TimeZone);
        return budget.RemainingUsd is not { } remaining
            || remaining >= await rows.PersonalHoldAsync(from, to, token).ConfigureAwait(false);
    }

    private async Task<Result<PetCallResponse>> ConnectAsync(PetCallRequest request, CallReservation call, CancellationToken token)
    {
        if (!Enabled || call.State != "reserved" || clock.GetUtcNow() >= call.ExpiresAt || request.Offer is not { Length: > 10 and <= 65536 }
            || !request.Offer.StartsWith("v=0", StringComparison.Ordinal) || request.Offer.Contains('\0', StringComparison.Ordinal)
            || request.RootItemId == Guid.Empty
            || request.TimeZone is { } zone && (zone.Length is 0 or > 64
                || zone.Any(character => !(char.IsAsciiLetterOrDigit(character) || character is '_' or '+' or '-' or '/'))))
        {
            return Invalid;
        }
        if (!await CanUseAsync(call.WorkspaceId, token).ConfigureAwait(false)
            || !await CanUseRootAsync(call.WorkspaceId, request.RootItemId, token).ConfigureAwait(false)
            || await ReadActivePetAsync(call.PetId, token).ConfigureAwait(false) is not { } pet)
        {
            return Missing;
        }
        var credential = await KeyAsync(call.Shared, token).ConfigureAwait(false);
        if (credential.Key is null || credential.Revision != call.CredentialRevision)
        {
            return NoKey;
        }

        var started = clock.GetUtcNow();
        var expires = started.AddSeconds(call.Seconds);
        var starting = await isolated.RunAsync(Owner, async (services, cancel) =>
        {
            var rows = services.GetRequiredService<PetCallStore>();
            await rows.LockReservationAsync(call.Shared, cancel).ConfigureAwait(false);
            if (!await WithinAllowanceAsync(call, rows, services.GetRequiredService<PetUsageService>(), cancel).ConfigureAwait(false))
            {
                return new IsolatedOutcome<string>("exhausted", false);
            }

            var transition = await rows.TransitionAsync(call, "connecting", expires, started.AddSeconds(HeartbeatLeaseSeconds), call.Seconds, cancel)
                .ConfigureAwait(false);
            return new IsolatedOutcome<string>(transition ? "connecting" : "busy", transition);
        }, token).ConfigureAwait(false);
        if (starting != "connecting")
        {
            return starting == "exhausted"
                ? Fail(PetUsageService.BudgetExhausted, "The selected call allowance is exhausted.")
                : Busy;
        }

        if (token.IsCancellationRequested || !await CurrentConsumerAsync(call.ConsumerId).ConfigureAwait(false)
            || !await CanUseRootAsync(call.WorkspaceId, request.RootItemId, CancellationToken.None).ConfigureAwait(false))
        {
            _ = await settlement.RecordAsync(Owner, call.Id, PetCallReceipt.Rejected, CancellationToken.None).ConfigureAwait(false);
            return ConnectionFailed;
        }

        // Settings are owner-entered personalization. Do not forward workspace content or memories with a conversation source.
        var settings = (await dispatcher.QueryAsync<GetPetSettings, PetSettingsResponse>(new(), CancellationToken.None).ConfigureAwait(false)).Settings;
        var memories = settings.MemoryMode == PetMemoryModes.Always
            ? string.Join('\n', (settings.Memories ?? []).Where(memory => memory.Source is null).Select(memory => memory.Text))
            : "";
        if (memories.Length > 16000)
        {
            memories = memories[..16000];
        }
        using var deadline = new CancellationTokenSource(TimeSpan.FromSeconds(20));
        var response = await ReadRpcAsync(new JsonObject
        {
            ["operation"] = "connect",
            ["id"] = call.Id,
            ["key"] = credential.Key,
            ["offer"] = request.Offer,
            ["seconds"] = call.Seconds,
            ["budgetUsd"] = call.BudgetUsd,
            ["receiptTicket"] = settlement.Ticket(Owner, call.Id),
            ["name"] = pet.Name,
            ["timeZone"] = request.TimeZone ?? await usage.ZoneAsync(CancellationToken.None).ConfigureAwait(false),
            ["today"] = request.Today?.ToString("O", CultureInfo.InvariantCulture),
            ["workspaceId"] = call.WorkspaceId,
            ["petId"] = call.PetId,
            ["workspaceAccess"] = request.WorkspaceAccess == true,
            ["rootItemId"] = request.RootItemId?.ToString(),
            ["readOnly"] = request.ReadOnly == true,
            ["instructions"] = pet.Instructions,
            ["memories"] = memories,
        }, deadline.Token).ConfigureAwait(false);
        if (Property(response, "state") == "rejected")
        {
            _ = await settlement.RecordAsync(Owner, call.Id, PetCallReceipt.Rejected, CancellationToken.None).ConfigureAwait(false);
            return ConnectionFailed;
        }
        if (Property(response, "state") != "active"
            || Property(response, "answer") is not { Length: > 10 and <= 65536 } answer
            || !answer.StartsWith("v=0", StringComparison.Ordinal)
            || token.IsCancellationRequested || clock.GetUtcNow() >= expires || !Enabled
            || !await CurrentConsumerAsync(call.ConsumerId).ConfigureAwait(false)
            || !await CanUseAsync(call.WorkspaceId, CancellationToken.None).ConfigureAwait(false)
            || !await CanUseRootAsync(call.WorkspaceId, request.RootItemId, CancellationToken.None).ConfigureAwait(false)
            || await ReadActivePetAsync(call.PetId, CancellationToken.None).ConfigureAwait(false) is null
            || (await KeyAsync(call.Shared, CancellationToken.None).ConfigureAwait(false)).Revision != call.CredentialRevision
            || !await WithinAllowanceAsync(call, store, usage, CancellationToken.None).ConfigureAwait(false))
        {
            _ = await EndAsync(call with { State = "connecting" }, CancellationToken.None).ConfigureAwait(false);
            return ConnectionFailed;
        }

        var connected = clock.GetUtcNow();
        var active = await ChangeAsync(call with { State = "connecting" }, "active", expires,
            Lease(connected, expires), call.Seconds, CancellationToken.None).ConfigureAwait(false);
        if (!active)
        {
            _ = await EndAsync(call with { State = "connecting" }, CancellationToken.None).ConfigureAwait(false);
            return ConnectionFailed;
        }
        return Result.Success(new PetCallResponse("active", call.Id, Remaining(connected, expires), answer));
    }

    private async Task<Result<PetCallResponse>> StatusAsync(PetCallRequest request, CallReservation call, CancellationToken token)
    {
        var hasToolCommand = request.Operation is "claim" or "prompt" || request.ToolId is not null || request.Outcome is not null
            || request.ClaimId is not null || request.ToolResult is not null;
        if (request.RootItemId == Guid.Empty || hasToolCommand && !ValidToolCommand(request))
        {
            return Invalid;
        }
        var now = clock.GetUtcNow();
        if (call.State == "closed")
        {
            return Result.Success(new PetCallResponse("closed", call.Id, call.Seconds));
        }
        if (call.State == "unconfirmed")
        {
            return await SettleAsync(call, await RpcAsync("reconcile", call.Id, token).ConfigureAwait(false), token).ConfigureAwait(false);
        }
        if (!Enabled || call.LeaseUntil <= now || now >= call.ExpiresAt
            || !await CanUseAsync(call.WorkspaceId, token).ConfigureAwait(false)
            || await ReadActivePetAsync(call.PetId, token).ConfigureAwait(false) is null
            || (await KeyAsync(call.Shared, token).ConfigureAwait(false)).Revision != call.CredentialRevision
            || !await WithinAllowanceAsync(call, store, usage, token).ConfigureAwait(false))
        {
            return await EndAsync(call, token).ConfigureAwait(false);
        }

        if (call.State is "reserved" or "connecting")
        {
            return Result.Success(new PetCallResponse("reserved", call.Id, call.Seconds));
        }

        if (hasToolCommand && (!await CurrentConsumerAsync(call.ConsumerId).ConfigureAwait(false)
            || !await CanUseRootAsync(call.WorkspaceId, request.RootItemId, token).ConfigureAwait(false)))
        {
            return Missing;
        }

        var response = await RpcAsync(request.Operation, call.Id, token, hasToolCommand ? request : null, request.Today).ConfigureAwait(false);
        if (Property(response, "state") != "active")
        {
            return await SettleAsync(call, response, token).ConfigureAwait(false);
        }

        var current = clock.GetUtcNow();
        var renewed = await ChangeAsync(call, "active", call.ExpiresAt, Lease(current, call.ExpiresAt), call.Seconds, token).ConfigureAwait(false);
        if (!renewed)
        {
            return await EndAsync(call, token).ConfigureAwait(false);
        }
        var toolId = Property(response, "toolId");
        var arguments = Property(response, "arguments");
        var hasTool = ValidToolId(toolId) && arguments is { Length: > 0 and <= 65536 };
        var claimed = request.Operation == "claim"
            && response.TryGetProperty("claimed", out var claim) && claim.ValueKind == JsonValueKind.True;
        return Result.Success(new PetCallResponse("active", call.Id, Remaining(current, call.ExpiresAt),
            ToolId: hasTool ? toolId : null, Arguments: hasTool ? arguments : null, Claimed: claimed));
    }

    private async Task<Result<PetCallResponse>> EndAsync(CallReservation call, CancellationToken token)
    {
        if (call.State == "closed")
        {
            return Result.Success(new PetCallResponse("closed", call.Id, call.Seconds));
        }
        if (call.State == "reserved")
        {
            var now = clock.GetUtcNow();
            if (await ChangeAsync(call, "closed", now, now, 0, token).ConfigureAwait(false))
            {
                return Result.Success(new PetCallResponse("closed", call.Id, 0));
            }
        }
        var stopping = await settlement.RecordAsync(Owner, call.Id, PetCallReceipt.Unconfirmed, token).ConfigureAwait(false);
        if (stopping is null)
        {
            return Missing;
        }
        if (stopping.State == "closed")
        {
            return Result.Success(stopping);
        }

        var ended = await RpcAsync("end", call.Id, token).ConfigureAwait(false);
        return await SettleAsync(call, ended, token).ConfigureAwait(false);
    }

    private async Task<Result<PetCallResponse>> SettleAsync(CallReservation call, JsonElement raw, CancellationToken token)
    {
        var receipt = PetCallReceipt.Parse(raw) ?? PetCallReceipt.Unconfirmed;
        return await settlement.RecordAsync(Owner, call.Id, receipt, token).ConfigureAwait(false) is { } result
            ? Result.Success(result)
            : Missing;
    }

    private Task<bool> ChangeAsync(CallReservation call, string state, DateTimeOffset expiry, DateTimeOffset lease, int seconds, CancellationToken token) =>
        isolated.RunAsync(Owner, async (services, cancel) =>
        {
            var rows = services.GetRequiredService<PetCallStore>();
            await rows.LockReservationAsync(call.Shared, cancel).ConfigureAwait(false);
            var changed = await rows.TransitionAsync(call, state, expiry, lease, seconds, cancel).ConfigureAwait(false);
            return new IsolatedOutcome<bool>(changed, changed);
        }, token);

    private async Task<bool> CurrentConsumerAsync(Guid id)
    {
        var browser = await browserSessions.FindByIdAsync(BrowserSessionId.From(id), CancellationToken.None).ConfigureAwait(false);
        return browser is { PrincipalStatus: PrincipalStatus.Active } && browser.TenantId == Owner.TenantId
            && browser.PrincipalId == Owner.PrincipalId;
    }

    private static DateTimeOffset Lease(DateTimeOffset now, DateTimeOffset expiry) =>
        expiry < now.AddSeconds(HeartbeatLeaseSeconds) ? expiry : now.AddSeconds(HeartbeatLeaseSeconds);

    private static int Remaining(DateTimeOffset now, DateTimeOffset expiry) =>
        Math.Max(0, (int)Math.Ceiling((expiry - now).TotalSeconds));

    private async Task<JsonElement> RpcAsync(string operation, Guid id, CancellationToken token,
        PetCallRequest? toolCommand = null, DateOnly? today = null)
    {
        using var deadline = CancellationTokenSource.CreateLinkedTokenSource(token);
        deadline.CancelAfter(TimeSpan.FromSeconds(8));
        var request = new JsonObject { ["operation"] = operation, ["id"] = id };
        if (operation is "status" or "interrupt" && today is { } day)
        {
            // Calendar context only. Leases, allowances and settlement always use Core's clock.
            request["today"] = day.ToString("O", CultureInfo.InvariantCulture);
        }
        if (toolCommand is not null)
        {
            request["toolId"] = toolCommand.ToolId;
            request["workspaceAccess"] = toolCommand.WorkspaceAccess == true;
            request["rootItemId"] = toolCommand.RootItemId?.ToString();
            request["readOnly"] = toolCommand.ReadOnly == true;
            if (operation == "prompt")
            {
                request["code"] = toolCommand.Content;
            }
            else
            {
                request["claimId"] = toolCommand.ClaimId?.ToString();
            }
            if (operation is not ("claim" or "prompt"))
            {
                request["outcome"] = toolCommand.Outcome;
                request["toolResult"] = toolCommand.ToolResult;
            }
        }
        return await ReadRpcAsync(request, deadline.Token).ConfigureAwait(false);
    }

    private async Task<JsonElement> ReadRpcAsync(JsonObject command, CancellationToken token)
    {
        try
        {
            var result = await worker.CallRpcAsync(command, token).ConfigureAwait(false);
            return result.IsSuccess ? result.Value : default;
        }
        catch (OperationCanceledException) when (token.IsCancellationRequested)
        {
            return default;
        }
    }

    private static bool ValidToolCommand(PetCallRequest request)
    {
        if (!ValidToolId(request.ToolId) || request.ClaimId == Guid.Empty)
        {
            return false;
        }
        if (request.Operation == "prompt")
        {
            // Only a three-digit challenge can reach the live instruction channel, never caller text.
            return request.ClaimId is null && request.Outcome is null && request.ToolResult is null
                && request.Content is { Length: 3 } code && code[0] != '0' && code.All(char.IsAsciiDigit);
        }
        if (request.Operation == "claim")
        {
            return request.ClaimId is not null && request.Outcome is null && request.ToolResult is null;
        }
        return request.Outcome is ("confirmed" or "declined" or "uncertain" or "pending_save")
            && (request.Outcome == "declined" || request.ClaimId is not null)
            && (request.ToolResult is null || request.WorkspaceAccess == true && request.ClaimId is not null
                && request.ToolResult.Length <= 32000 && !request.ToolResult.Contains('\0', StringComparison.Ordinal));
    }

    private static bool ValidToolId(string? id) => id is { Length: > 0 and <= 160 }
        && id.All(character => char.IsAsciiLetterOrDigit(character) || character is '_' or '-');

    private static string? Property(JsonElement value, string name) => value.ValueKind == JsonValueKind.Object
        && value.TryGetProperty(name, out var property) && property.ValueKind == JsonValueKind.String ? property.GetString() : null;
}
