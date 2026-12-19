namespace Nix.Features.Files.Uploads;

/// <summary>Limits shared by upload requests and the inspector's reports.</summary>
internal static class FileUploadRules
{
    internal const long MaximumFileBytes = 100L * 1024 * 1024;

    internal static bool ValidMediaType(string value)
    {
        var separator = value.IndexOf('/', StringComparison.Ordinal);
        return separator > 0
            && separator < value.Length - 1
            && value.Length <= 160
            && value.All(character =>
                character is >= (char)0x21 and <= (char)0x7e
                && character is not ';' and not '\\');
    }
}
