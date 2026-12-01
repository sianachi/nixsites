using System.Net;
using System.Net.Sockets;
using System.Text.RegularExpressions;

namespace Nix.Features.PetWeb;

/// <summary>
/// [SEC] Where a pet's web read may go: public addresses on the default port, never a private,
/// loopback, link-local or metadata range, and nothing that carries a credential. One rule set, checked
/// for the first request, every redirect and every resolved address.
/// </summary>
public static partial class PetWebEgress
{
    /// <summary>The longest URL or query a pet may send out.</summary>
    public const int MaxUrlLength = 2048;

    /// <summary>Whether an address is on the public internet.</summary>
    public static bool IsPublic(IPAddress address)
    {
        ArgumentNullException.ThrowIfNull(address);
        if (address.IsIPv4MappedToIPv6)
        {
            address = address.MapToIPv4();
        }

        var b = address.GetAddressBytes();
        if (address.AddressFamily == AddressFamily.InterNetwork)
        {
            return !(b[0] is 0 or 10 or 127 or >= 224
                || b[0] == 100 && b[1] is >= 64 and <= 127
                || b[0] == 169 && b[1] == 254
                || b[0] == 172 && b[1] is >= 16 and <= 31
                || b[0] == 192 && (b[1] == 168 || b[1] == 0 && b[2] is 0 or 2 || b[1] == 88 && b[2] == 99)
                || b[0] == 198 && (b[1] is 18 or 19 || b[1] == 51 && b[2] == 100)
                || b[0] == 203 && b[1] == 0 && b[2] == 113);
        }

        // Global unicast only (2000::/3), minus documentation space; 6to4 carries an IPv4 address that must be public too.
        if (address.AddressFamily != AddressFamily.InterNetworkV6 || (b[0] & 0xE0) != 0x20
            || b[0] == 0x20 && b[1] == 0x01 && b[2] == 0x0d && b[3] == 0xb8)
        {
            return false;
        }

        return !(b[0] == 0x20 && b[1] == 0x02) || IsPublic(new IPAddress(b[2..6]));
    }

    /// <summary>
    /// Whether a URL may be fetched: http or https, no port, no user info, and a public host name or address.
    /// <paramref name="testHosts"/> names the hosts a test configuration maps to a local server.
    /// </summary>
    public static bool AllowedUrl(Uri url, IReadOnlyDictionary<string, (IPAddress Address, int Port)> testHosts)
    {
        ArgumentNullException.ThrowIfNull(url);
        ArgumentNullException.ThrowIfNull(testHosts);
        if (url.OriginalString.Length > MaxUrlLength || !url.IsAbsoluteUri || url.Scheme is not ("http" or "https")
            || !url.IsDefaultPort || !string.IsNullOrEmpty(url.UserInfo) || ContainsCredential(url.OriginalString))
        {
            return false;
        }

        var host = url.IdnHost.TrimEnd('.');
        if (testHosts.ContainsKey(host))
        {
            return true;
        }

        if (IPAddress.TryParse(host.Trim('[', ']'), out var literal))
        {
            return IsPublic(literal);
        }

        return host.Contains('.', StringComparison.Ordinal) && !LocalName().IsMatch(host);
    }

    /// <summary>Whether text carries what looks like a key, token or password.</summary>
    public static bool ContainsCredential(string text)
    {
        var decoded = text;
        try
        {
            decoded = Uri.UnescapeDataString(text);
        }
        catch (UriFormatException)
        {
            // Plain text can hold a literal percent sign.
        }

        return Credential().IsMatch(text) || Credential().IsMatch(decoded);
    }

    [GeneratedRegex(@"(?:^|\.)(?:localhost|local|internal|home\.arpa)$", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant, 100)]
    private static partial Regex LocalName();

    [GeneratedRegex(@"-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----|\b(?:gh[pousr]_|github_pat_|glpat-|sk-(?:ant-|proj-)?|xox[baprs]-)[a-z0-9_-]{20,}|\bAKIA[A-Z0-9]{16}\b|\bbearer\s+[a-z0-9_.~+/=-]{16,}|\b(?:api[_ -]?key|client[_ -]?secret|access[_ -]?token|password)[""']?\s*[:=]\s*[""']?[a-z0-9_.~+/=-]{12,}", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant, 100)]
    private static partial Regex Credential();
}
