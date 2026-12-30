using System.Globalization;

namespace Nix.Persistence.ObjectStorage;

/// <summary>Issues short-lived, method-bound transfers for the selected private storage provider.</summary>
public sealed class ObjectCapabilitySigner
{
    private const int MaximumKeyLength = 1024;
    private static readonly TimeSpan CleanupClockSkewGrace = TimeSpan.FromMinutes(1);
    private readonly ObjectStorageOptions _options;
    private readonly TimeProvider _clock;
    private readonly S3Presigner _s3;

    /// <summary>Initializes and validates the signer. An entirely empty configuration disables it.</summary>
    public ObjectCapabilitySigner(ObjectStorageOptions options, TimeProvider clock)
    {
        ArgumentNullException.ThrowIfNull(options);
        ArgumentNullException.ThrowIfNull(clock);
        if (options.Local is null)
        {
            S3Presigner.Validate(options);
        }
        _s3 = new S3Presigner(options);
        _options = options;
        _clock = clock;
    }

    /// <summary>Whether an object store was configured for this host.</summary>
    public bool IsConfigured => _options.Local is not null || _options.Endpoint is not null;

    /// <summary>
    /// Returns the earliest safe time to delete a staging object after an operation becomes
    /// terminal. A private upload begun just before expiry may still finish. Wait for the
    /// local transfer deadline as well as the capability lifetime and store clock skew.
    /// </summary>
    public DateTimeOffset GetCleanupNotBefore() =>
        _clock.GetUtcNow().AddSeconds(_options.CapabilitySeconds).Add(CleanupClockSkewGrace)
            .Add(_options.Local is null ? TimeSpan.Zero : LocalObjectStore.UploadTimeout);

    /// <summary>Signs an upload capability.</summary>
    public ObjectCapability Put(string key) => Sign("PUT", key);

    /// <summary>
    /// Signs an upload whose HTTP body must have the declared byte length and be stored as
    /// <c>application/octet-stream</c>, so an uploader cannot choose the object's served type.
    /// </summary>
    public ObjectCapability PutSized(string key, long byteLength)
    {
        ArgumentOutOfRangeException.ThrowIfNegative(byteLength);
        return Sign(
            "PUT",
            key,
            requestHeaders: new Dictionary<string, string>(StringComparer.Ordinal)
            {
                ["content-length"] = byteLength.ToString(CultureInfo.InvariantCulture),
                ["content-type"] = "application/octet-stream",
            });
    }

    /// <summary>Signs a create-only upload for an immutable published object.</summary>
    public ObjectCapability PutImmutable(string key, long byteLength)
    {
        ArgumentOutOfRangeException.ThrowIfNegative(byteLength);
        return Sign(
            "PUT",
            key,
            requestHeaders: new Dictionary<string, string>(StringComparer.Ordinal)
            {
                ["content-length"] = byteLength.ToString(CultureInfo.InvariantCulture),
                ["if-none-match"] = "*",
            });
    }

    /// <summary>Signs an immutable upload whose bytes object storage verifies by SHA-256.</summary>
    public ObjectCapability PutImmutableVerified(string key, long byteLength, string sha256) =>
        SignVerifiedPut(key, byteLength, sha256, createOnly: true);

    /// <summary>
    /// Signs an upload whose bytes object storage verifies by SHA-256 and that may replace an
    /// existing object, for the few mutable keys (a site's host manifest) whose content Core
    /// decides byte for byte.
    /// </summary>
    public ObjectCapability PutVerified(string key, long byteLength, string sha256) =>
        SignVerifiedPut(key, byteLength, sha256, createOnly: false);

    /// <summary>Signs a read capability.</summary>
    public ObjectCapability Get(string key) => Sign("GET", key, null);

    /// <summary>Signs an authorized browser download or bounded inline image preview.</summary>
    public ObjectCapability GetForBrowser(
        string key,
        string fileName,
        string mediaType,
        bool inline)
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(fileName);
        ArgumentException.ThrowIfNullOrWhiteSpace(mediaType);
        var disposition = inline ? "inline" : "attachment";
        var parameters = new Dictionary<string, string>(StringComparer.Ordinal)
        {
            ["response-content-disposition"] = ContentDisposition(disposition, fileName),
            ["response-content-type"] = inline ? mediaType : "application/octet-stream",
            ["response-cache-control"] = "private, max-age=300",
        };
        return Sign("GET", key, parameters);
    }

    /// <summary>The longest an anonymous public-link download URL lives.</summary>
    public const int PublicLinkSeconds = 60;

    // Presigned responses cannot carry nosniff, so only types a browser renders without sniffing
    // into script are served inline; SVG and everything else is forced to download.
    // Media types compare case-insensitively. The images are also the only types a draft file may
    // serve on a public note (PublicFileAccess), so the list is shared rather than copied.
    private static readonly HashSet<string> PublicInlineImageTypes = new(StringComparer.OrdinalIgnoreCase)
    {
        "image/png", "image/jpeg", "image/webp", "image/avif",
    };

    private static string ContentDisposition(string disposition, string fileName)
    {
        var asciiName = new string(fileName.Select(character =>
            character is >= (char)0x20 and <= (char)0x7e && character is not '"' and not '\\'
                ? character
                : '_').ToArray());
        return $"{disposition}; filename=\"{asciiName}\"; filename*=UTF-8''{Uri.EscapeDataString(fileName)}";
    }

    /// <summary>Whether this is an inline-safe image type for a public link (PNG, JPEG, WebP, AVIF).</summary>
    public static bool IsPublicInlineImage(string mediaType) => PublicInlineImageTypes.Contains(mediaType);

    /// <summary>
    /// Signs a read for an anonymous public link: at most 60 seconds, never cached, and inline only
    /// for the narrow list of types above (the public route is the only caller;
    /// private downloads use <see cref="GetForBrowser"/>).
    /// </summary>
    public ObjectCapability? GetForPublicLink(string key, string fileName, string mediaType, DateTimeOffset? expiresAt)
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(fileName);
        ArgumentException.ThrowIfNullOrWhiteSpace(mediaType);
        var inline = ServesInlineOnPublicLink(mediaType);
        var disposition = inline ? "inline" : "attachment";
        var parameters = new Dictionary<string, string>(StringComparer.Ordinal)
        {
            ["response-content-disposition"] = ContentDisposition(disposition, fileName),
            ["response-content-type"] = inline ? mediaType : "application/octet-stream",
            ["response-cache-control"] = "no-store",
        };
        // A link can expire while Core resolves an attachment. Use the same clock reading
        // for the remaining whole seconds and for issuing the storage capability.
        var now = _clock.GetUtcNow().ToUniversalTime();
        var lifetime = Math.Min(PublicLinkSeconds, _options.CapabilitySeconds);
        if (expiresAt is { } deadline)
        {
            var remaining = (deadline - now).TotalSeconds;
            if (remaining < 1)
            {
                return null;
            }
            lifetime = (int)Math.Min(remaining, lifetime);
        }
        return Sign("GET", key, parameters, lifetimeSeconds: lifetime, issuedAt: now);
    }

    /// <summary>Whether a public link serves this exact stored media type inline.</summary>
    public static bool ServesInlineOnPublicLink(string mediaType) =>
        string.Equals(mediaType, "application/pdf", StringComparison.OrdinalIgnoreCase) || IsPublicInlineImage(mediaType);

    /// <summary>Signs a cleanup capability.</summary>
    public ObjectCapability Delete(string key) => Sign("DELETE", key, null);

    private ObjectCapability SignVerifiedPut(string key, long byteLength, string sha256, bool createOnly)
    {
        ArgumentOutOfRangeException.ThrowIfNegative(byteLength);
        if (sha256 is not { Length: 64 } || sha256.Any(character => !char.IsAsciiHexDigit(character)))
        {
            throw new ArgumentException("The object checksum must be a SHA-256 hex digest.", nameof(sha256));
        }
        var headers = new Dictionary<string, string>(StringComparer.Ordinal)
        {
            ["content-length"] = byteLength.ToString(CultureInfo.InvariantCulture),
            ["x-amz-checksum-sha256"] = Convert.ToBase64String(Convert.FromHexString(sha256)),
        };
        if (createOnly)
        {
            headers["if-none-match"] = "*";
        }
        return Sign("PUT", key, requestHeaders: headers);
    }

    private ObjectCapability Sign(
        string method,
        string key,
        IReadOnlyDictionary<string, string>? responseParameters = null,
        IReadOnlyDictionary<string, string>? requestHeaders = null,
        int? lifetimeSeconds = null,
        DateTimeOffset? issuedAt = null)
    {
        var lifetime = lifetimeSeconds ?? _options.CapabilitySeconds;
        if (!IsConfigured)
        {
            throw new InvalidOperationException("Private object storage is not configured.");
        }

        ValidateKey(key);
        var now = issuedAt ?? _clock.GetUtcNow().ToUniversalTime();
        return _options.Local is { } local
            ? local.Sign(_options.Publication, method, key, now.AddSeconds(lifetime), responseParameters, requestHeaders)
            : _s3.Sign(method, key, now, lifetime, responseParameters, requestHeaders);
    }

    private static void ValidateKey(string key)
    {
        if (string.IsNullOrWhiteSpace(key)
            || key.Length > MaximumKeyLength
            || key[0] == '/'
            || key[^1] == '/'
            || key.Contains('\\', StringComparison.Ordinal)
            || key.Any(char.IsControl)
            || key.Split('/').Any(segment => segment.Length == 0 || segment is "." or ".."))
        {
            throw new ArgumentException("The object key is unsafe.", nameof(key));
        }
    }
}

/// <summary>A short-lived, method-bound URL for one private object.</summary>
public sealed record ObjectCapability(Uri Url, DateTimeOffset ExpiresAt);
