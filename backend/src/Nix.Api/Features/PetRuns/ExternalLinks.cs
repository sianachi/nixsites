using System.Net;
using System.Text.RegularExpressions;

namespace Nix.Features.PetRuns;

/// <summary>
/// Whether text a write would store carries a link to another host. Core's mirror of <c>hasExternalLink</c> in
/// <c>packages/companion/src/auto-apply.ts</c>; both replay <c>packages/companion/src/fixtures/external-links.json</c>.
/// </summary>
public static partial class ExternalLinks
{
    /// <summary>True when a browser showing the stored text could fetch from, or follow a link to, another host.</summary>
    public static bool Found(string text)
    {
        ArgumentNullException.ThrowIfNull(text);

        // [SEC] Core has no Markdown converter, so the text is tested in every form the converter would read it:
        // as written, with entities decoded, with backslash escapes removed, and with the tabs and line breaks a URL parser drops.
        // This holds more than the companion does (any scheme in a link destination), never less.
        // HtmlDecode knows the HTML 4 names only; these HTML 5 ones are the rest that can spell a scheme or its slashes.
        var decoded = WebUtility.HtmlDecode(text)
            .Replace("&colon;", ":", StringComparison.Ordinal).Replace("&sol;", "/", StringComparison.Ordinal).Replace("&bsol;", "\\", StringComparison.Ordinal)
            .Replace("&Tab;", "\t", StringComparison.Ordinal).Replace("&NewLine;", "\n", StringComparison.Ordinal);
        var unescaped = Escape().Replace(decoded, "$1");
        var joined = unescaped.Replace("\t", string.Empty, StringComparison.Ordinal)
            .Replace("\r", string.Empty, StringComparison.Ordinal).Replace("\n", string.Empty, StringComparison.Ordinal);
        return Stored(text) || Stored(decoded) || Stored(unescaped) || Stored(joined);
    }

    private static bool Stored(string text) => Link().IsMatch(text) || Destination().IsMatch(text);

    // EXTERNAL_LINK in auto-apply.ts: an http, https or ftp address with or without its slashes, or a protocol-relative one.
    [GeneratedRegex(@"(?:^|[^A-Za-z0-9])(?:(?:https?|ftp):[\\/]*|[\\/]{2})[^\s/\\]+", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant)]
    private static partial Regex Link();

    // A link destination, autolink or reference definition that opens with any scheme, and a mail address the converter links.
    [GeneratedRegex(@"(?:\]\(|<|\]:)\s*<?[a-z][a-z0-9+.\-]*:|<[^\s<>@]+@[^\s<>]+>|(?:^|[^a-z0-9])mailto:", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant)]
    private static partial Regex Destination();

    [GeneratedRegex(@"\\([!-/:-@\[-`{-~])")]
    private static partial Regex Escape();
}
