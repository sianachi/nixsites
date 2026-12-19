using Microsoft.AspNetCore.Http.Features;
using Yarp.ReverseProxy.Forwarder;

namespace Nix.Hosting;

/// <summary>Only browser transports cross this hop. Collab's service endpoints stay private.</summary>
internal sealed class PublicForwarder(IHttpForwarder forwarder, HttpMessageInvoker client, string? collab, string? mcp)
{
    private static readonly ForwarderRequestConfig Streaming = new() { ActivityTimeout = TimeSpan.FromMinutes(10) };

    internal async Task<bool> TryForwardAsync(HttpContext context)
    {
        var request = context.Request;
        string? destination;
        if (request.Path.StartsWithSegments("/collab", out var path))
        {
            destination = collab;
            if (!(path.StartsWithSegments("/documents", StringComparison.OrdinalIgnoreCase) || path.StartsWithSegments("/templates", StringComparison.OrdinalIgnoreCase)
                || path.StartsWithSegments("/workspaces", StringComparison.OrdinalIgnoreCase) || path.StartsWithSegments("/public", StringComparison.OrdinalIgnoreCase)))
            {
                context.Response.StatusCode = StatusCodes.Status404NotFound;
                return true;
            }
            request.Path = path;
        }
        else if (request.Path == "/mcp" || request.Path.StartsWithSegments("/mcp/pets", StringComparison.OrdinalIgnoreCase))
        {
            destination = mcp;
        }
        else
        {
            return false;
        }
        if (destination is null)
        {
            context.Response.StatusCode = StatusCodes.Status404NotFound;
            return true;
        }

        // Upstreams enforce their own per-operation limits. Keep a separate transport ceiling.
        if (context.Features.Get<IHttpMaxRequestBodySizeFeature>() is { IsReadOnly: false } body)
        {
            body.MaxRequestBodySize = 32 * 1024 * 1024;
        }
        request.Headers.Remove("Cookie");
        request.Headers.Remove("X-Nix-Internal-Secret");
        request.Headers.Remove("CF-Connecting-IP");
        request.Headers.Remove("Forwarded");
        request.Headers.Remove("X-Forwarded-For");
        request.Headers.Remove("X-Forwarded-Host");
        request.Headers.Remove("X-Forwarded-Proto");
        await forwarder.SendAsync(context, destination, client, Streaming, HttpTransformer.Default).ConfigureAwait(false);
        return true;
    }
}
