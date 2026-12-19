namespace Nix.Http;

/// <summary>Resolves the collaboration service for server-side requests that can carry credentials.</summary>
internal static class CollaborationEndpoint
{
    private const string ConfigurationKey = "Nix:Collaboration:BaseUrl";

    internal static bool TryGetBaseUri(IConfiguration configuration, out Uri baseUri)
    {
        var value = configuration[ConfigurationKey];
        if (!Uri.TryCreate(value, UriKind.Absolute, out var parsed)
            || parsed.UserInfo.Length != 0
            || parsed.Query.Length != 0
            || parsed.Fragment.Length != 0
            || parsed.Scheme is not ("http" or "https")
            || (parsed.Scheme == Uri.UriSchemeHttp
                && !parsed.IsLocal()
                && parsed.Host.Contains('.', StringComparison.Ordinal)))
        {
            baseUri = default!;
            return false;
        }
        baseUri = new Uri(parsed.AbsoluteUri.TrimEnd('/') + "/", UriKind.Absolute);
        return true;
    }
}
