using System.Diagnostics.CodeAnalysis;
using System.Globalization;
using System.Security.Cryptography;
using System.Text.Json;
using Microsoft.AspNetCore.DataProtection;
using Microsoft.Extensions.DependencyInjection;
using Nix.Abstractions;
using Nix.Domain.Identity;
using Nix.Domain.Tenancy;
using Nix.Persistence.Pets;

namespace Nix.Features.Pets;

internal sealed record PetCallReceipt(string State, int Seconds = 0, int Video = 0, int Paused = 0,
    long Input = 0, long Output = 0, long CacheRead = 0, long CacheWrite = 0, decimal? DelegateUsd = null)
{
    internal static readonly PetCallReceipt Unconfirmed = new("unconfirmed");
    internal static readonly PetCallReceipt Rejected = new("rejected");

    internal decimal EstimatedUsd => decimal.Round(((Seconds - Paused) * 0.05m + Video * 0.02m + Paused * 0.02m) / 60
        + (DelegateUsd ?? ((Input - CacheRead - CacheWrite) * 0.10m + CacheRead * 0.01m + CacheWrite * 0.125m + Output * 0.50m) / 1_000_000), 6);

    internal static PetCallReceipt? Parse(JsonElement receipt)
    {
        if (receipt.ValueKind != JsonValueKind.Object || !receipt.TryGetProperty("state", out var state) || state.ValueKind != JsonValueKind.String)
        {
            return null;
        }
        if (state.GetString() == "unconfirmed")
        {
            return Unconfirmed;
        }
        if (state.GetString() != "closed" || !TryCount(receipt, "seconds", 7200, out var seconds)
            || !receipt.TryGetProperty("seconds", out _)
            || !TryCount(receipt, "video", seconds, out var video) || !TryCount(receipt, "pausedSeconds", seconds, out var paused)
            || !TryCount(receipt, "input", 1_000_000_000, out var input) || !TryCount(receipt, "output", 1_000_000_000, out var output)
            || !TryCount(receipt, "cachedInput", input, out var cacheRead) || !TryCount(receipt, "cacheWrite", input - cacheRead, out var cacheWrite))
        {
            return null;
        }
        if (receipt.TryGetProperty("activeSeconds", out _)
            && (!TryCount(receipt, "activeSeconds", seconds, out var active) || active + paused != seconds))
        {
            return null;
        }
        decimal? delegated = null;
        if (receipt.TryGetProperty("delegatedCostUsd", out var cost))
        {
            if (cost.ValueKind != JsonValueKind.Number || !cost.TryGetDecimal(out var amount) || amount is < 0 or > 10000)
            {
                return null;
            }
            delegated = amount;
        }
        return new PetCallReceipt("closed", (int)seconds, (int)video, (int)paused, input, output, cacheRead, cacheWrite, delegated);
    }

    private static bool TryCount(JsonElement receipt, string name, long upper, out long value)
    {
        value = 0;
        return !receipt.TryGetProperty(name, out var property)
            || property.ValueKind == JsonValueKind.Number && property.TryGetInt64(out value) && value >= 0 && value <= upper;
    }
}

[SuppressMessage("Performance", "CA1812", Justification = "Created by dependency injection.")]
internal sealed class PetCallSettlement(IDataProtectionProvider protection, IIsolatedUnitOfWork isolated, TimeProvider clock)
{
    internal const string SharedSource = "call.instance";
    private readonly IDataProtector _tickets = protection.CreateProtector("Nix.PetCalls.Receipt.v1");

    internal string Ticket(NixSessionContext owner, Guid callId) => _tickets.Protect(string.Create(CultureInfo.InvariantCulture,
        $"{owner.TenantId.Value}|{owner.PrincipalId.Value}|{callId}|{clock.GetUtcNow().AddHours(2).ToUnixTimeSeconds()}"));

    internal (NixSessionContext Owner, Guid CallId)? Open(string? ticket)
    {
        if (string.IsNullOrEmpty(ticket) || ticket.Length > 2048)
        {
            return null;
        }
        try
        {
            var parts = _tickets.Unprotect(ticket).Split('|', 4);
            return parts.Length == 4 && Guid.TryParse(parts[0], out var tenant) && Guid.TryParse(parts[1], out var person)
                && Guid.TryParse(parts[2], out var callId) && long.TryParse(parts[3], CultureInfo.InvariantCulture, out var expiry)
                && expiry > clock.GetUtcNow().ToUnixTimeSeconds()
                ? (NixSessionContext.ForTenant(TenantId.From(tenant), PrincipalId.From(person)), callId)
                : null;
        }
        catch (CryptographicException)
        {
            return null;
        }
    }

    internal Task<PetCallResponse?> RecordAsync(NixSessionContext owner, Guid id, PetCallReceipt receipt, CancellationToken token) =>
        isolated.RunAsync<PetCallResponse?>(owner, async (services, cancel) =>
        {
            var store = services.GetRequiredService<PetCallStore>();
            var call = await store.FindAsync(id, cancel).ConfigureAwait(false);
            if (call is null || call.State == "reserved")
            {
                return new(null, false);
            }
            if (call.State == "closed")
            {
                return new(new PetCallResponse("closed", id, call.Seconds), false);
            }

            // Keep a budget read, release of its outstanding reservation, and insert of actual
            // usage mutually exclusive. The owner row also serializes callback and poll retries.
            await store.LockReservationAsync(call.Shared, cancel).ConfigureAwait(false);
            call = await store.FindAsync(id, cancel, lockRow: true).ConfigureAwait(false);
            if (call is null)
            {
                return new(null, false);
            }
            if (call.State == "closed")
            {
                return new(new PetCallResponse("closed", id, call.Seconds), false);
            }

            var now = clock.GetUtcNow();
            if (receipt.State == "unconfirmed")
            {
                var lease = call.LeaseUntil < now ? now : call.LeaseUntil;
                var changed = call.State != "unconfirmed" && await store.TransitionAsync(call, "unconfirmed", call.ExpiresAt,
                    lease, call.Seconds, cancel).ConfigureAwait(false);
                return new(new PetCallResponse("unconfirmed", id, call.Seconds), changed);
            }
            var closed = await store.TransitionAsync(call, "closed", now, now, receipt.Seconds, cancel).ConfigureAwait(false);
            if (closed && receipt.State == "closed")
            {
                var ledger = services.GetRequiredService<IPetUsageStore>();
                await ledger.RecordAsync(new PetUsageRow(call.PetId, call.WorkspaceId, PetProviders.OpenAiLive,
                    "gpt-live-1.2 + gpt-6-luna", call.Shared ? SharedSource : "call.personal", receipt.Input - receipt.CacheRead - receipt.CacheWrite,
                    receipt.CacheRead, receipt.CacheWrite, receipt.Output, receipt.EstimatedUsd, call.CreatedAt,
                    receipt.Seconds * 1000), cancel).ConfigureAwait(false);
            }
            return new(new PetCallResponse("closed", id, receipt.Seconds), closed);
        }, token);
}
