using PdfSharp.Fonts;
using SkiaSharp;

namespace Nix.Workers.Export;

/// <summary>
/// The faces the PDF can draw with and which of them has a glyph for a rune: the chosen text font,
/// then Go, then a symbol font (arrows, check marks, box drawing, dingbats), then the CJK fallbacks.
/// </summary>
internal static class PdfFonts
{
    public const string Serif = "SourceSerif4";
    public const string Symbols = "NotoSansSymbols2";
    public const string Emoji = "NotoEmoji";

    private static readonly Lazy<byte[]> SerifRegular = new(() => GoFonts.Read("SourceSerif4-Regular.ttf"));
    private static readonly Lazy<byte[]> SerifBold = new(() => GoFonts.Read("SourceSerif4-Bold.ttf"));
    private static readonly Lazy<byte[]> SerifItalic = new(() => GoFonts.Read("SourceSerif4-It.ttf"));
    private static readonly Lazy<byte[]> SerifBoldItalic = new(() => GoFonts.Read("SourceSerif4-BoldIt.ttf"));
    private static readonly Lazy<byte[]> SymbolBytes = new(() => GoFonts.Read("NotoSansSymbols2-Regular.ttf"));
    private static readonly Lazy<byte[]> EmojiBytes = new(() => GoFonts.Read("NotoEmoji-Regular.ttf"));
    private static readonly Lazy<SKFont> EmojiCoverage = new(() => Coverage(EmojiBytes.Value));
    private static readonly Lazy<SKFont> SerifCoverage = new(() => Coverage(SerifRegular.Value));
    private static readonly Lazy<SKFont> SymbolCoverage = new(() => Coverage(SymbolBytes.Value));
    private static readonly Lazy<SKFont> MonoCoverage = new(() => Coverage(GoFonts.Mono));
    private static readonly Lazy<bool> Registered = new(() =>
    {
        GlobalFontSettings.FontResolver ??= new Resolver();
        return true;
    });

    public static void Register() => _ = Registered.Value;

    /// <summary>The family a document font choice (sans, serif, mono) draws text in.</summary>
    public static string Primary(string font) => font switch
    {
        "serif" => Serif,
        "mono" => GoFonts.MonoFamily,
        _ => GoFonts.Family,
    };

    /// <summary>The family to draw the rune in, or null when no embedded font has a glyph for it.</summary>
    public static string? FamilyFor(int rune, string primary)
    {
        if (Covers(primary, rune))
        {
            return primary;
        }
        if (primary != GoFonts.Family && GoFonts.HasGlyph(rune))
        {
            return GoFonts.Family;
        }
        if (Covers(Symbols, rune))
        {
            return Symbols;
        }
        return Covers(Emoji, rune) ? Emoji : CjkFonts.FamilyFor(rune);
    }

    private static bool Covers(string family, int rune) => family switch
    {
        GoFonts.Family => GoFonts.HasGlyph(rune),
        GoFonts.MonoFamily => MonoCoverage.Value.GetGlyph(rune) != 0,
        Serif => SerifCoverage.Value.GetGlyph(rune) != 0,
        Symbols => SymbolCoverage.Value.GetGlyph(rune) != 0,
        Emoji => EmojiCoverage.Value.GetGlyph(rune) != 0,
        _ => false,
    };

    private static SKFont Coverage(byte[] bytes) => new(SKTypeface.FromStream(new MemoryStream(bytes)));

    /// <summary>Serves the embedded fonts, and the CJK fallbacks, to PdfSharp by family and style; faces without a bold or italic are simulated.</summary>
    private sealed class Resolver : IFontResolver
    {
        public byte[]? GetFont(string faceName) => faceName switch
        {
            "Go#Regular" => GoFonts.Regular,
            "Go#Bold" => GoFonts.Bold,
            "Go#Italic" => GoFonts.Italic,
            "Go#BoldItalic" => GoFonts.BoldItalic,
            "GoMono#Regular" => GoFonts.Mono,
            "SourceSerif4#Regular" => SerifRegular.Value,
            "SourceSerif4#Bold" => SerifBold.Value,
            "SourceSerif4#Italic" => SerifItalic.Value,
            "SourceSerif4#BoldItalic" => SerifBoldItalic.Value,
            "NotoSansSymbols2#Regular" => SymbolBytes.Value,
            "NotoEmoji#Regular" => EmojiBytes.Value,
            _ => CjkFonts.Bytes(faceName),
        };

        public FontResolverInfo? ResolveTypeface(string familyName, bool bold, bool italic)
        {
            if (string.Equals(familyName, GoFonts.MonoFamily, StringComparison.OrdinalIgnoreCase))
            {
                return new FontResolverInfo("GoMono#Regular", bold, italic);
            }
            if (string.Equals(familyName, Symbols, StringComparison.OrdinalIgnoreCase))
            {
                return new FontResolverInfo("NotoSansSymbols2#Regular", bold, italic);
            }
            if (string.Equals(familyName, Emoji, StringComparison.OrdinalIgnoreCase))
            {
                return new FontResolverInfo("NotoEmoji#Regular", bold, italic);
            }
            if (CjkFonts.Has(familyName))
            {
                return new FontResolverInfo(familyName, bold, italic);
            }
            var face = string.Equals(familyName, Serif, StringComparison.OrdinalIgnoreCase) ? Serif
                : string.Equals(familyName, GoFonts.Family, StringComparison.OrdinalIgnoreCase) ? GoFonts.Family
                : null;
            return face is null ? null : new FontResolverInfo(face + (bold, italic) switch
            {
                (true, true) => "#BoldItalic",
                (true, false) => "#Bold",
                (false, true) => "#Italic",
                _ => "#Regular",
            });
        }
    }
}
