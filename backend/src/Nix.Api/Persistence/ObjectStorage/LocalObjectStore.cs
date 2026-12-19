using System.Security.Cryptography;
using System.Text.Json;
using System.Text.Json.Serialization;
using Microsoft.AspNetCore.DataProtection;

namespace Nix.Persistence.ObjectStorage;

internal sealed record LocalTransferGrant(
    bool Publication, string Method, string Key, DateTimeOffset ExpiresAt,
    IReadOnlyDictionary<string, string>? Response, IReadOnlyDictionary<string, string>? Required);

[JsonSourceGenerationOptions(JsonSerializerDefaults.Web)]
[JsonSerializable(typeof(LocalTransferGrant))]
internal sealed partial class LocalTransferJson : JsonSerializerContext;

internal sealed class LocalObjectStore
{
    internal const string Route = "/storage/transfer";
    internal static readonly TimeSpan UploadTimeout = TimeSpan.FromMinutes(30);
    internal Uri Origin { get; }
    internal Uri Loopback { get; }
    internal LocalVolume Private { get; }
    internal LocalVolume? Published { get; }
    private readonly IDataProtector _protector;
    private readonly TimeProvider _clock;

    internal LocalObjectStore(IConfiguration configuration, Uri origin, IDataProtectionProvider keys, TimeProvider clock)
    {
        var section = configuration.GetSection(ObjectStorageOptions.SectionName);
        if (!Guid.TryParse(section["StoreId"] ?? configuration["NIX_STORAGE_ID"], out var id) || id == Guid.Empty)
        {
            throw new InvalidOperationException("Local storage needs the original installation's NIX_STORAGE_ID.");
        }
        var path = section["Path"] ?? configuration["NIX_STORAGE_PATH"] ?? "/var/lib/nix/storage";
        var webRoot = configuration["Nix:Web:Root"] ?? Path.Combine(configuration["ContentRoot"] ?? Directory.GetCurrentDirectory(), "wwwroot");
        Private = new LocalVolume(path, $"{id:N}:private", webRoot);
        if ((section["PublicationPath"] ?? configuration["NIX_PUBLICATION_PATH"]) is { Length: > 0 } sites)
        {
            LocalVolume.RequireSeparateDirectories(path, sites);
            Published = new LocalVolume(sites, $"{id:N}:published", webRoot);
        }
        Origin = origin;
        var port = configuration.GetValue("Nix:Web:PrivatePort", 8080);
        Loopback = new Uri($"http://127.0.0.1:{port}", UriKind.Absolute);
        _protector = keys.CreateProtector("Nix.LocalObjectStore.v1", id.ToString("N"));
        _clock = clock;
    }

    internal ObjectCapability Sign(bool publication, string method, string key, DateTimeOffset expiresAt,
        IReadOnlyDictionary<string, string>? response, IReadOnlyDictionary<string, string>? required)
    {
        LocalVolume.ValidateKey(key);
        var grant = new LocalTransferGrant(publication, method, key, expiresAt, response, required);
        var token = _protector.Protect(JsonSerializer.Serialize(grant, LocalTransferJson.Default.LocalTransferGrant));
        return new ObjectCapability(new Uri(Origin, $"{Route}?cap={token}"), expiresAt);
    }

    internal bool HasExpired(LocalTransferGrant grant) => grant.ExpiresAt <= _clock.GetUtcNow();

    internal LocalTransferGrant? Authorize(HttpRequest request)
    {
        var token = request.Query["cap"];
        if (request.Query.Count != 1 || token.Count != 1 || token[0] is not { Length: > 0 and <= 8192 } value)
        {
            return null;
        }
        try
        {
            var grant = JsonSerializer.Deserialize(_protector.Unprotect(value), LocalTransferJson.Default.LocalTransferGrant);
            if (grant is null || HasExpired(grant) || grant.Method != request.Method
                || (grant.Publication && Published is null)
                || grant.Required?.Any(pair => !string.Equals(request.Headers[pair.Key], pair.Value, StringComparison.Ordinal)) == true)
            {
                return null;
            }
            return grant;
        }
        catch (CryptographicException)
        {
            return null;
        }
    }

    internal void Scavenge()
    {
        // An upload is limited to 30 minutes. Leave room for the longest capability and interrupted requests.
        var cutoff = _clock.GetUtcNow().AddHours(-2).UtcDateTime;
        Private.Scavenge(cutoff);
        Published?.Scavenge(cutoff);
    }
}

internal sealed partial class LocalStagingCleanup(ObjectStorageOptions options, TimeProvider clock,
    ILogger<LocalStagingCleanup> logger) : BackgroundService
{
    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        using var timer = new PeriodicTimer(TimeSpan.FromHours(1), clock);
        do
        {
            try
            {
                options.Local!.Scavenge();
            }
            catch (Exception error) when (error is IOException or UnauthorizedAccessException)
            {
                CleanupFailed(logger);
            }
        }
        while (await timer.WaitForNextTickAsync(stoppingToken).ConfigureAwait(false));
    }

    [LoggerMessage(1, LogLevel.Warning, "Could not remove stale local upload staging files. Check the volume.")]
    private static partial void CleanupFailed(ILogger logger);
}
