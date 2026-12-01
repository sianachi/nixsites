using System.Globalization;
using System.Text;
using Nix.Workers.Render;
using PdfSharp.Drawing;

namespace Nix.Workers.Export;

internal sealed partial class PdfLayout
{
    private static readonly XColor Body = XColor.FromArgb(35, 35, 35);
    private static readonly XColor Heading = XColor.FromArgb(25, 25, 25);
    private static readonly XColor Muted = XColor.FromArgb(105, 105, 105);
    private static readonly XColor LinkColor = XColor.FromArgb(0, 82, 204);
    private static readonly XColor HighlightFill = XColor.FromArgb(255, 238, 140);
    private static readonly XColor CodeFill = XColor.FromArgb(237, 238, 240);

    /// <summary>How a block inherits from its container: indent, tight spacing in lists, muted text in quotes and the list depth.</summary>
    private readonly record struct Ctx(double Indent = 0, bool Tight = false, bool Muted = false, int Depth = 0);

    private sealed record TextStyle(double Size)
    {
        public bool Bold { get; init; }

        public bool Italic { get; init; }

        public XColor? Color { get; init; }

        public string Align { get; init; } = "left";

        public double Before { get; init; }

        public double After { get; init; }

        /// <summary>Zero means the document's line height times the size.</summary>
        public double LineHeight { get; init; }

        /// <summary>Keep every line on one page, and <see cref="KeepWith"/> points of what follows (headings).</summary>
        public bool KeepWhole { get; init; }

        public double KeepWith { get; init; }

        /// <summary>Called once the first line has its page, so headings can record where they landed.</summary>
        public Action? Placed { get; init; }
    }

    private enum Kind
    {
        Word,
        Space,
        Break,
    }

    private sealed class Atom
    {
        public Kind Kind { get; init; }

        public string Text { get; init; } = string.Empty;

        public XFont Font { get; init; } = null!;

        public double Size { get; init; }

        public double Width { get; set; }

        /// <summary>No line break is allowed before this atom (it continues the word before it).</summary>
        public bool Joined { get; init; }

        public XColor Color { get; init; }

        public bool Underline { get; init; }

        public bool Strike { get; init; }

        public XColor? Background { get; init; }

        public double Shift { get; init; }

        public string? Href { get; init; }
    }

    private sealed class Line
    {
        public List<Atom> Atoms { get; } = [];

        public double Width { get; set; }

        /// <summary>Ended by a line break: never stretched.</summary>
        public bool Hard { get; set; }
    }

    // CJK text has no spaces: a line may break after any of these characters.
    private static bool IsCjk(int value) => value is (>= 0x3000 and <= 0x9FFF) or (>= 0xAC00 and <= 0xD7A3) or (>= 0xF900 and <= 0xFAFF) or (>= 0xFF00 and <= 0xFFEF);

    private List<Atom> Tokenize(IList<Run> runs, TextStyle style, Ctx ctx, double splitWidth)
    {
        var atoms = new List<Atom>();
        var baseColor = style.Color ?? (ctx.Muted ? Muted : Body);
        foreach (var run in runs)
        {
            if (run.Text == "\n")
            {
                atoms.Add(new Atom { Kind = Kind.Break });
                continue;
            }
            var code = run.Has("code");
            var small = run.Has("superscript") || run.Has("subscript");
            var family = code ? GoFonts.MonoFamily : _primary;
            var size = style.Size * (code ? 0.9 : small ? 0.65 : 1);
            var bold = !code && (style.Bold || run.Has("bold"));
            var italic = !code && (style.Italic || run.Has("italic"));
            var fontStyle = (bold ? XFontStyleEx.Bold : XFontStyleEx.Regular) | (italic ? XFontStyleEx.Italic : XFontStyleEx.Regular);
            var link = !string.IsNullOrEmpty(run.Href) && TextRules.SafeDocumentLink(run.Href) ? run.Href : null;
            var shared = new Atom
            {
                Color = link is null ? baseColor : LinkColor,
                Underline = run.Has("underline") || link is not null,
                Strike = run.Has("strike"),
                Background = run.Has("highlight") ? HighlightFill : code ? CodeFill : null,
                Shift = run.Has("superscript") ? -0.33 * style.Size : run.Has("subscript") ? 0.12 * style.Size : 0,
                Href = link,
                Size = size,
            };
            var word = new StringBuilder();
            string? wordFamily = null;
            // A run that starts mid-word (styled text inside a word) continues the word before it.
            var joined = atoms.Count > 0 && atoms[^1] is { Kind: Kind.Word } previous && !IsCjk(previous.Text[^1]);

            void Add(Kind kind, string text, string fontFamily, bool join)
            {
                var font = Font(fontFamily, size, fontStyle);
                var atom = new Atom
                {
                    Kind = kind,
                    Text = text,
                    Font = font,
                    Size = size,
                    Width = kind == Kind.Space ? Width("n n", font) - Width("nn", font) : Width(text, font),
                    Joined = join,
                    Color = shared.Color,
                    Underline = shared.Underline,
                    Strike = shared.Strike,
                    Background = shared.Background,
                    Shift = shared.Shift,
                    Href = shared.Href,
                };
                if (kind == Kind.Word && splitWidth > 0 && atom.Width > splitWidth)
                {
                    SplitWord(atoms, atom, fontFamily, fontStyle, splitWidth, join);
                    return;
                }
                atoms.Add(atom);
            }

            void FlushWord()
            {
                if (word.Length > 0)
                {
                    Add(Kind.Word, word.ToString(), wordFamily!, joined);
                    word.Clear();
                    joined = true;
                }
            }

            foreach (var rune in TextRules.Sanitize(run.Text).EnumerateRunes())
            {
                if (rune.Value == '\n')
                {
                    FlushWord();
                    atoms.Add(new Atom { Kind = Kind.Break });
                    joined = false;
                    continue;
                }
                if (rune.Value is ' ' or '\t')
                {
                    FlushWord();
                    Add(Kind.Space, " ", family, false);
                    joined = false;
                    continue;
                }
                // Variation selectors and joiners shape emoji sequences; the monochrome font draws each emoji alone.
                if (rune.Value is 0xFE0E or 0xFE0F or 0x200D)
                {
                    continue;
                }
                var fallback = PdfFonts.FamilyFor(rune.Value, family);
                var text = fallback is null ? "?" : rune.ToString();
                if (IsCjk(rune.Value))
                {
                    FlushWord();
                    Add(Kind.Word, text, fallback ?? family, false);
                    joined = false;
                    continue;
                }
                if (wordFamily != (fallback ?? family))
                {
                    FlushWord();
                    wordFamily = fallback ?? family;
                }
                word.Append(text);
            }
            FlushWord();
        }
        return atoms;
    }

    // A word wider than the line is cut at a rune boundary so it wraps instead of running past the margin.
    private void SplitWord(List<Atom> atoms, Atom wide, string family, XFontStyleEx style, double splitWidth, bool join)
    {
        var piece = new StringBuilder();
        var used = 0.0;
        var first = true;
        void Emit()
        {
            var font = Font(family, wide.Size, style);
            atoms.Add(new Atom
            {
                Kind = Kind.Word,
                Text = piece.ToString(),
                Font = font,
                Size = wide.Size,
                Width = used,
                Joined = first && join,
                Color = wide.Color,
                Underline = wide.Underline,
                Strike = wide.Strike,
                Background = wide.Background,
                Shift = wide.Shift,
                Href = wide.Href,
            });
            piece.Clear();
            used = 0;
            first = false;
        }
        foreach (var rune in wide.Text.EnumerateRunes())
        {
            var width = Width(rune.ToString(), wide.Font);
            if (used + width > splitWidth && piece.Length > 0)
            {
                Emit();
            }
            piece.Append(rune.ToString());
            used += width;
        }
        if (piece.Length > 0)
        {
            Emit();
        }
    }

    private static List<Line> BreakLines(List<Atom> atoms, double available)
    {
        var lines = new List<Line>();
        var current = new Line();
        var pending = new List<Atom>();
        void Close(bool hard)
        {
            current.Hard = hard;
            lines.Add(current);
            current = new Line();
            pending.Clear();
        }
        var index = 0;
        while (index < atoms.Count)
        {
            var atom = atoms[index];
            if (atom.Kind == Kind.Break)
            {
                Close(hard: true);
                index++;
                continue;
            }
            if (atom.Kind == Kind.Space)
            {
                if (current.Atoms.Count > 0)
                {
                    pending.Add(atom);
                }
                index++;
                continue;
            }
            var end = index;
            var unit = 0.0;
            while (end < atoms.Count && atoms[end].Kind == Kind.Word && (end == index || atoms[end].Joined))
            {
                unit += atoms[end].Width;
                end++;
            }
            var gap = pending.Sum(space => space.Width);
            if (current.Atoms.Count > 0 && current.Width + gap + unit > available + 0.01)
            {
                Close(hard: false);
            }
            else
            {
                current.Atoms.AddRange(pending);
                current.Width += gap;
                pending.Clear();
            }
            current.Atoms.AddRange(atoms.GetRange(index, end - index));
            current.Width += unit;
            index = end;
        }
        if (current.Atoms.Count > 0 || lines.Count == 0)
        {
            Close(hard: false);
        }
        return lines;
    }

    /// <summary>Flows runs as wrapped lines, honouring alignment, orphan and widow control, and a pending list marker.</summary>
    private void Paragraph(IList<Run> runs, Ctx ctx, TextStyle style)
    {
        var available = ContentWidth - ctx.Indent;
        var lines = BreakLines(Tokenize(runs, style, ctx, available), available);
        if (lines.Count == 1 && lines[0].Atoms.Count == 0 && _marker is null)
        {
            return;
        }
        var height = style.LineHeight > 0 ? style.LineHeight : style.Size * _options.LineHeight;
        Start(style.Before, style.KeepWhole ? lines.Count * height + style.After + style.KeepWith : Math.Min(lines.Count, 2) * height);
        style.Placed?.Invoke();
        var done = 0;
        while (done < lines.Count)
        {
            var remaining = lines.Count - done;
            var fit = (int)Math.Floor((Bottom - _y + 0.01) / height);
            var take = remaining;
            if (remaining > fit)
            {
                take = Math.Max(fit, 0);
                if (remaining - take == 1)
                {
                    take = take >= 3 ? take - 1 : 0;
                }
                if (take == 1)
                {
                    take = 0;
                }
                if (take == 0 && _y <= Top + Eps)
                {
                    take = Math.Max(fit, 1);
                }
            }
            if (take == 0)
            {
                NewPage();
                continue;
            }
            for (var n = 0; n < take; n++)
            {
                if (_marker is { } marker)
                {
                    DrawMarker(marker, _y, height, style.Size);
                    _marker = null;
                }
                DrawLine(lines[done + n], Left + ctx.Indent, available, _y, height, style, done + n == lines.Count - 1);
                _y += height;
            }
            done += take;
            if (done < lines.Count)
            {
                NewPage();
            }
        }
        _after = style.After;
    }

    private void DrawLine(Line line, double left, double available, double top, double height, TextStyle style, bool last)
    {
        var spaces = line.Atoms.Count(atom => atom.Kind == Kind.Space);
        var extra = 0.0;
        var x = left;
        switch (style.Align)
        {
            case "center":
                x += (available - line.Width) / 2;
                break;
            case "right":
                x += available - line.Width;
                break;
            case "justify" when !last && !line.Hard && spaces > 0 && line.Width >= available * 0.5:
                extra = (available - line.Width) / spaces;
                break;
            default:
                break;
        }
        var baseline = top + (height - style.Size) / 2 + style.Size * 0.8;
        string? href = null;
        var linkStart = 0.0;
        var page = _page!;
        void CloseLink(double to)
        {
            if (href is null)
            {
                return;
            }
            var (link, from) = (href, linkStart);
            _over.Add(graphics => page.AddWebLink(new PdfSharp.Pdf.PdfRectangle(graphics.Transformer.WorldToDefaultPage(new XRect(from, top, to - from, height))), link));
            href = null;
        }
        foreach (var atom in line.Atoms)
        {
            if (atom.Href != href)
            {
                CloseLink(x);
                href = atom.Href;
                linkStart = x;
            }
            var width = atom.Width + (atom.Kind == Kind.Space ? extra : 0);
            var (ax, ay) = (x, baseline + atom.Shift);
            if (atom.Background is { } background)
            {
                Under(graphics => graphics.DrawRectangle(Brush(background), ax, ay - atom.Size * 0.95, width, atom.Size * 1.25));
            }
            // Spaces are drawn too, so copied or searched text keeps its word breaks.
            _over.Add(graphics => graphics.DrawString(atom.Text, atom.Font, Brush(atom.Color), new XPoint(ax, ay)));
            if (atom.Underline || atom.Strike)
            {
                var pen = new XPen(atom.Color, Math.Max(0.4, atom.Size * 0.055));
                if (atom.Underline)
                {
                    _over.Add(graphics => graphics.DrawLine(pen, ax, ay + atom.Size * 0.14, ax + width, ay + atom.Size * 0.14));
                }
                if (atom.Strike)
                {
                    _over.Add(graphics => graphics.DrawLine(pen, ax, ay - atom.Size * 0.28, ax + width, ay - atom.Size * 0.28));
                }
            }
            x += width;
        }
        CloseLink(x);
    }

    private static string Plain(IList<Run> runs) => string.Concat(runs.Select(run => run.Text)).Replace('\n', ' ');

    private static string Alpha(int number, bool roman)
    {
        if (roman)
        {
            string[] symbols = ["m", "cm", "d", "cd", "c", "xc", "l", "xl", "x", "ix", "v", "iv", "i"];
            int[] values = [1000, 900, 500, 400, 100, 90, 50, 40, 10, 9, 5, 4, 1];
            var text = new StringBuilder();
            for (var index = 0; index < values.Length && number > 0; index++)
            {
                for (; number >= values[index]; number -= values[index])
                {
                    text.Append(symbols[index]);
                }
            }
            return text.ToString();
        }
        var letters = new StringBuilder();
        for (; number > 0; number = (number - 1) / 26)
        {
            letters.Insert(0, (char)('a' + (number - 1) % 26));
        }
        return letters.ToString();
    }

    private static string Number(int number, int depth) => depth switch
    {
        0 => number.ToString(CultureInfo.InvariantCulture),
        1 => Alpha(number, roman: false),
        _ => Alpha(number, roman: true),
    };
}
