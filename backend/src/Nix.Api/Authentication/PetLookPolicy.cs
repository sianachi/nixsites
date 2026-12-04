using System.Text.RegularExpressions;
using Microsoft.AspNetCore.Http;

namespace Nix.Authentication;

/// <summary>
/// The routes a look token may call: the ones the web app calls to draw one view in one workspace, and nothing
/// else. A route not listed here is refused (default-deny), so a new route is closed to the token until someone adds it.
/// </summary>
/// <remarks>
/// The list was derived from the OpenAPI path list: only reads of the bound workspace's items, schema, views and
/// view queries, plus the person's own display settings. It names no tenant route, no token, session, people,
/// invitation, site, export or import route, and no route that returns file bytes beyond a thumbnail.
/// Item routes carry an item id, so the middleware also checks the item belongs to the bound workspace.
/// <c>GET /api/v1/workspaces</c> is allowed because the app lists workspaces to resolve its address; the list
/// handler narrows it to the bound workspace.
/// </remarks>
public static class PetLookPolicy
{
    private static readonly TimeSpan Timeout = TimeSpan.FromMilliseconds(100);
    private const string UuidPattern = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";

    private static readonly Regex Items = new(
        $"^/api/v1/items/{UuidPattern}(/(schema|views|query|chart|habit|lock|file/thumbnail))?$",
        RegexOptions.IgnoreCase | RegexOptions.CultureInvariant, Timeout);

    /// <summary>Whether a look token bound to <paramref name="workspaceId"/> may make this request.</summary>
    public static bool Allows(HttpRequest request, Guid workspaceId)
    {
        ArgumentNullException.ThrowIfNull(request);
        var path = (request.Path.Value ?? string.Empty).TrimEnd('/');
        var workspace = $"/api/v1/workspaces/{workspaceId:D}";
        if (HttpMethods.IsPost(request.Method))
        {
            // The two view queries are reads sent as POSTs because their rules do not fit a URL.
            return path.Equals(workspace + "/query", StringComparison.OrdinalIgnoreCase)
                || path.Equals(workspace + "/query/aggregate", StringComparison.OrdinalIgnoreCase);
        }

        if (!HttpMethods.IsGet(request.Method))
        {
            return false;
        }

        return path.Equals("/api/v1/workspaces", StringComparison.OrdinalIgnoreCase)
            || path.Equals(workspace, StringComparison.OrdinalIgnoreCase)
            || path.Equals(workspace + "/items", StringComparison.OrdinalIgnoreCase)
            || path.Equals(workspace + "/item-defaults", StringComparison.OrdinalIgnoreCase)
            || path.Equals(workspace + "/calendar", StringComparison.OrdinalIgnoreCase)
            || path.Equals(workspace + "/principals", StringComparison.OrdinalIgnoreCase)
            || path.Equals("/api/v1/me", StringComparison.OrdinalIgnoreCase)
            || path.Equals("/api/v1/me/preferences", StringComparison.OrdinalIgnoreCase)
            || path.Equals("/api/v1/me/ui-settings", StringComparison.OrdinalIgnoreCase)
            || Items.IsMatch(path);
    }
}
