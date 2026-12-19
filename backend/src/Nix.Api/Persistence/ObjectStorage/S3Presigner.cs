using System.Globalization;
using System.Security.Cryptography;
using System.Text;
using Nix.Http;

namespace Nix.Persistence.ObjectStorage;

/// <summary>Signs path-style S3 transfers directly at the configured object origin.</summary>
internal sealed class S3Presigner(ObjectStorageOptions options)
{
    private readonly ObjectStorageOptions _options = options;

    internal ObjectCapability Sign(string method, string key, DateTimeOffset now, int lifetime,
        IReadOnlyDictionary<string, string>? responseParameters, IReadOnlyDictionary<string, string>? requestHeaders)
    {
        if (_options.Endpoint is null)
        {
            throw new InvalidOperationException("Private object storage is not configured.");
        }
        var timestamp = now.ToString("yyyyMMdd'T'HHmmss'Z'", CultureInfo.InvariantCulture);
        var day = timestamp[..8];
        var scope = $"{day}/{_options.Region}/s3/aws4_request";
        var canonicalPath = CanonicalPath(_options.Endpoint, _options.Bucket, key);
        var publicOrigin = _options.PublicOrigin ?? _options.Endpoint;
        var headers = new SortedDictionary<string, string>(StringComparer.Ordinal)
        {
            ["host"] = publicOrigin.Authority,
        };
        if (requestHeaders is not null)
        {
            foreach (var pair in requestHeaders)
            {
                var name = pair.Key;
                if (name == "host"
                    || name.Any(character => character is >= 'A' and <= 'Z')
                    || pair.Value.Contains('\n', StringComparison.Ordinal))
                {
                    throw new ArgumentException("A signed object header is invalid.", nameof(requestHeaders));
                }
                headers.Add(name, pair.Value.Trim());
            }
        }
        var signedHeaders = string.Join(';', headers.Keys);
        var parameters = new SortedDictionary<string, string>(StringComparer.Ordinal)
        {
            ["X-Amz-Algorithm"] = "AWS4-HMAC-SHA256",
            ["X-Amz-Credential"] = $"{_options.AccessKey}/{scope}",
            ["X-Amz-Date"] = timestamp,
            ["X-Amz-Expires"] = lifetime.ToString(CultureInfo.InvariantCulture),
            ["X-Amz-SignedHeaders"] = signedHeaders,
        };
        if (responseParameters is not null)
        {
            foreach (var pair in responseParameters)
            {
                parameters.Add(pair.Key, pair.Value);
            }
        }
        var canonicalQuery = CanonicalQuery(parameters);
        var canonicalHeaders = string.Concat(headers.Select(pair => $"{pair.Key}:{pair.Value}\n"));
        var canonicalRequest = string.Join(
            '\n',
            method,
            canonicalPath,
            canonicalQuery,
            canonicalHeaders,
            signedHeaders,
            "UNSIGNED-PAYLOAD");
        var canonicalDigest = SHA256.HashData(Encoding.UTF8.GetBytes(canonicalRequest)); // byte[]: required by the cryptographic hash API.
        var stringToSign = string.Join(
            '\n',
            "AWS4-HMAC-SHA256",
            timestamp,
            scope,
            Convert.ToHexStringLower(canonicalDigest));

        var initialKey = Encoding.UTF8.GetBytes("AWS4" + _options.SecretKey); // byte[]: required by the cryptographic HMAC API.
        var dateKey = HMACSHA256.HashData(initialKey, Encoding.UTF8.GetBytes(day)); // byte[]: bounded signing inputs for the cryptographic API.
        var regionKey = HMACSHA256.HashData(dateKey, Encoding.UTF8.GetBytes(_options.Region)); // byte[]: bounded signing inputs for the cryptographic API.
        var serviceKey = HMACSHA256.HashData(regionKey, "s3"u8); // byte[]: cryptographic digest passed to the next HMAC round.
        var signingKey = HMACSHA256.HashData(serviceKey, "aws4_request"u8); // byte[]: cryptographic digest passed to the final HMAC round.
        var signature = HMACSHA256.HashData(signingKey, Encoding.UTF8.GetBytes(stringToSign)); // byte[]: required by the cryptographic HMAC API.
        parameters["X-Amz-Signature"] = Convert.ToHexStringLower(signature);

        var baseUri = publicOrigin.GetLeftPart(UriPartial.Authority).TrimEnd('/');
        var endpointPath = _options.Endpoint.AbsolutePath.TrimEnd('/');
        var url = $"{baseUri}{endpointPath}{canonicalPath[(endpointPath.Length == 0 ? 0 : endpointPath.Length)..]}?{CanonicalQuery(parameters)}";
        return new ObjectCapability(new Uri(url, UriKind.Absolute), now.AddSeconds(lifetime));
    }

    private static string CanonicalPath(Uri endpoint, string bucket, string key)
    {
        var parts = new List<string>();
        foreach (var segment in endpoint.AbsolutePath.Split('/', StringSplitOptions.RemoveEmptyEntries))
        {
            parts.Add(Encode(Uri.UnescapeDataString(segment)));
        }
        parts.Add(Encode(bucket));
        foreach (var segment in key.Split('/'))
        {
            parts.Add(Encode(segment));
        }
        return "/" + string.Join('/', parts);
    }

    private static string CanonicalQuery(IEnumerable<KeyValuePair<string, string>> parameters) =>
        string.Join('&', parameters.Select(pair => $"{Encode(pair.Key)}={Encode(pair.Value)}"));

    private static string Encode(string value) => Uri.EscapeDataString(value)
        .Replace("%7E", "~", StringComparison.OrdinalIgnoreCase);

    internal static void Validate(ObjectStorageOptions options)
    {
        var any = options.Endpoint is not null
            || options.PublicOrigin is not null
            || !string.IsNullOrWhiteSpace(options.Region)
            || !string.IsNullOrWhiteSpace(options.Bucket)
            || !string.IsNullOrWhiteSpace(options.AccessKey)
            || !string.IsNullOrWhiteSpace(options.SecretKey);
        if (!any)
        {
            return;
        }
        if (options.Endpoint is null
            || string.IsNullOrWhiteSpace(options.Region)
            || string.IsNullOrWhiteSpace(options.Bucket)
            || string.IsNullOrWhiteSpace(options.AccessKey)
            || string.IsNullOrWhiteSpace(options.SecretKey))
        {
            throw new InvalidOperationException("Nix:ObjectStorage must be configured completely or omitted.");
        }
        if (!options.Endpoint.IsAbsoluteUri
            || options.Endpoint.Scheme is not ("http" or "https")
            || !string.IsNullOrEmpty(options.Endpoint.Query)
            || !string.IsNullOrEmpty(options.Endpoint.Fragment)
            || !string.IsNullOrEmpty(options.Endpoint.UserInfo))
        {
            throw new InvalidOperationException("Nix:ObjectStorage:Endpoint must be an absolute HTTP endpoint without credentials, query, or fragment.");
        }
        if (options.Endpoint.Scheme == "http" && !options.Endpoint.IsLocal())
        {
            throw new InvalidOperationException("Nix:ObjectStorage:Endpoint must use HTTPS outside loopback development.");
        }
        if (options.PublicOrigin is not null)
        {
            if (!options.PublicOrigin.IsAbsoluteUri
                || options.PublicOrigin.OriginalString.Length > 2048
                || options.PublicOrigin.OriginalString != options.PublicOrigin.OriginalString.Trim()
                || options.PublicOrigin.Scheme is not ("http" or "https")
                || !string.IsNullOrEmpty(options.PublicOrigin.UserInfo)
                || !string.IsNullOrEmpty(options.PublicOrigin.Query)
                || !string.IsNullOrEmpty(options.PublicOrigin.Fragment)
                || options.PublicOrigin.AbsolutePath != "/")
            {
                throw new InvalidOperationException("Nix:ObjectStorage:PublicOrigin must be an absolute HTTP origin without credentials, path, query, or fragment.");
            }
            if (options.PublicOrigin.Scheme == "http" && !options.PublicOrigin.IsLocal())
            {
                throw new InvalidOperationException("Nix:ObjectStorage:PublicOrigin must use HTTPS outside loopback development.");
            }
        }
        if (options.Region.Length > 64
            || options.Bucket.Length is < 3 or > 63
            || options.Bucket.Any(character => !(char.IsAsciiLetterOrDigit(character) || character is '-' or '.'))
            || options.AccessKey.Length > 128
            || options.SecretKey.Length > 256
            || options.CapabilitySeconds is < 1 or > 900)
        {
            throw new InvalidOperationException("Nix:ObjectStorage contains a value outside its supported bounds.");
        }
    }

}
