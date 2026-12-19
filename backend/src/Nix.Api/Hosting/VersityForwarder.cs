using Microsoft.AspNetCore.Http.Features;
using Yarp.ReverseProxy.Forwarder;

namespace Nix.Hosting;

/// <summary>Streams same-origin S3 requests to the configured gateway. Versity authenticates them.</summary>
internal sealed class VersityForwarder(string destination, string privatePrefix, string? publicationPrefix)
{
    private static readonly ForwarderRequestConfig Streaming = new() { ActivityTimeout = TimeSpan.FromMinutes(10) };
    private static readonly HttpTransformer PreserveS3Request = new S3Transformer();

    internal static VersityForwarder? Configure(IConfiguration config, string? destination)
    {
        if (destination is null)
        {
            return null;
        }

        var privatePrefix = BucketPrefix(config["Nix:ObjectStorage:Bucket"]);
        var publicationPrefix = string.IsNullOrEmpty(config["Nix:Sites:Domain"])
            ? null
            : BucketPrefix(config["Nix:Sites:Bucket"] ?? "nix-sites");
        if (publicationPrefix == privatePrefix)
        {
            throw new InvalidOperationException("Versity requires separate private and publication buckets.");
        }

        return new VersityForwarder(destination, privatePrefix, publicationPrefix);
    }

    private static string BucketPrefix(string? bucket)
    {
        if (bucket is not { Length: >= 3 and <= 63 }
            || !bucket.All(static c => char.IsAsciiLetterOrDigit(c) || c is '.' or '-')
            || bucket.ToUpperInvariant() is "API" or "AUTH" or "PUBLIC" or "INTERNAL" or "ASSETS" or "COLLAB" or "MCP")
        {
            throw new InvalidOperationException("The Versity bucket name must be valid and distinct from application routes.");
        }

        return "/" + bucket + "/";
    }

    internal async Task<bool> TryForwardAsync(HttpContext context, IHttpForwarder forwarder, HttpMessageInvoker client)
    {
        var path = context.Request.Path.Value;
        var prefix = path?.StartsWith(privatePrefix, StringComparison.Ordinal) == true
            ? privatePrefix
            : publicationPrefix is not null && path?.StartsWith(publicationPrefix, StringComparison.Ordinal) == true
                ? publicationPrefix
                : null;
        if (prefix is null)
        {
            return false;
        }

        // Require origin-form with the same literal bucket in both the parsed and wire paths.
        var target = context.Features.Get<IHttpRequestFeature>()?.RawTarget;
        if (target?.StartsWith(prefix, StringComparison.Ordinal) != true
            || target.Contains('#', StringComparison.Ordinal) || target.Contains('\\', StringComparison.Ordinal)
            || HttpMethods.IsConnect(context.Request.Method) || context.Request.Headers.ContainsKey("Upgrade"))
        {
            context.Response.StatusCode = StatusCodes.Status400BadRequest;
            return true;
        }

        if (context.Features.Get<IHttpMaxRequestBodySizeFeature>() is { IsReadOnly: false } body)
        {
            // Preserve the gateway's S3 upload limits. YARP streams the body.
            body.MaxRequestBodySize = null;
        }

        await forwarder.SendAsync(context, destination, client, Streaming, PreserveS3Request).ConfigureAwait(false);
        return true;
    }

    private sealed class S3Transformer : HttpTransformer
    {
        public override async ValueTask TransformRequestAsync(HttpContext context, HttpRequestMessage request,
            string destinationPrefix, CancellationToken cancellationToken)
        {
            await base.TransformRequestAsync(context, request, destinationPrefix, cancellationToken).ConfigureAwait(false);
            var target = context.Features.Get<IHttpRequestFeature>()!.RawTarget;
            request.RequestUri = new Uri(destinationPrefix + target,
                new UriCreationOptions { DangerousDisablePathAndQueryCanonicalization = true });
            request.Headers.Host = context.Request.Host.Value;

            request.Headers.Remove("Cookie");
            request.Headers.Remove("X-Nix-Internal-Secret");
            request.Headers.Remove("CF-Connecting-IP");
            request.Headers.Remove("Forwarded");
            request.Headers.Remove("X-Forwarded-For");
            request.Headers.Remove("X-Forwarded-Host");
            request.Headers.Remove("X-Forwarded-Proto");
            if (request.Headers.Authorization?.Scheme.StartsWith("AWS", StringComparison.Ordinal) != true)
            {
                request.Headers.Remove("Authorization");
            }
        }
    }
}
