using System.Globalization;
using Nix.Workers.Archive;
using Nix.Workers.Render;
using PdfSharp.Drawing;
using PdfSharp.Pdf;

namespace Nix.Workers.Export;

/// <summary>
/// The page layout the PDF is drawn with: a cursor that flows blocks down pages, with drawing
/// deferred per page so backgrounds sit under text and boxes (quotes, callouts, code) can span a
/// page break. Text, blocks and tables are in the partial files beside this one.
/// </summary>
internal sealed partial class PdfLayout
{
    /// <summary>Where a title or heading landed: the outline and the contents page both read these.</summary>
    internal readonly record struct Entry(int Level, string Text, int Page);

    public const int MaximumPages = 1000;
    private const double Eps = 0.5;
    private const double FooterReserve = 34;
    private const int AboveBoxes = 99;

    private readonly PdfDocument _document;
    private readonly ExportOptions _options;
    private readonly string _primary;
    private readonly XGraphics _measure = XGraphics.CreateMeasureContext(new XSize(4000, 4000), XGraphicsUnit.Point, XPageDirection.Downwards);
    private readonly double _width;
    private readonly double _height;
    private readonly double _outer;
    private readonly double _inner;
    private readonly double _base;
    private readonly List<(int Depth, Action<XGraphics> Draw)> _under = [];
    private readonly List<Action<XGraphics>> _over = [];
    private readonly List<Box> _boxes = [];
    private readonly Dictionary<(string, double, XFontStyleEx), XFont> _fonts = [];
    private readonly Dictionary<(XFont, string), double> _widths = [];
    private readonly Dictionary<XColor, XSolidBrush> _brushes = [];
    private ExportRecord _record = new();
    private PdfPage? _page;
    private int _number;
    private int _tocPages;
    private double _y;
    private double _after;

    public PdfLayout(PdfDocument document, ExportOptions options)
    {
        _document = document;
        _options = options;
        _primary = PdfFonts.Primary(options.Font);
        _base = options.FontSizePt;
        (_width, _height) = options.PageSizePoints;
        _outer = options.MarginPoints;
        _inner = options.MirrorMargins ? _outer * 1.5 : _outer;
    }

    public List<Entry> Entries { get; } = [];

    private bool Recto => _number % 2 == 1;

    private double Left => _options.MirrorMargins && Recto ? _inner : _outer;

    private double ContentWidth => _width - _inner - _outer;

    private double Top => _outer;

    private double Bottom => _height - (_options.PageNumbers ? Math.Max(_outer, FooterReserve) : _outer);

    private double Scale => _base / 11;

    private sealed class Box(double left, double width, XColor? fill, XColor? bar, double barWidth, int depth, double start)
    {
        public double Left { get; } = left;

        public double Width { get; } = width;

        public XColor? Fill { get; } = fill;

        public XColor? Bar { get; } = bar;

        public double BarWidth { get; } = barWidth;

        public int Depth { get; } = depth;

        public double Start { get; set; } = start;
    }

    public void NewPage()
    {
        if (_page is not null)
        {
            foreach (var box in _boxes)
            {
                EmitSegment(box, _y);
            }
            Flush(footer: true);
        }
        if (_document.PageCount >= MaximumPages)
        {
            throw new StreamLimitException();
        }
        _page = _document.AddPage();
        _page.Width = XUnitPt.FromPoint(_width);
        _page.Height = XUnitPt.FromPoint(_height);
        _number = _document.PageCount;
        _y = Top;
        _after = 0;
        foreach (var box in _boxes)
        {
            box.Start = _y;
        }
    }

    /// <summary>Draws what the page collected, in order: box backgrounds, other backgrounds, then text and rules.</summary>
    private void Flush(bool footer)
    {
        using var graphics = XGraphics.FromPdfPage(_page!);
        foreach (var (_, draw) in _under.OrderBy(entry => entry.Depth))
        {
            draw(graphics);
        }
        foreach (var draw in _over)
        {
            draw(graphics);
        }
        if (footer && _options.PageNumbers)
        {
            var zone = _height - Bottom;
            var format = !_options.MirrorMargins ? XStringFormats.Center : Recto ? XStringFormats.CenterRight : XStringFormats.CenterLeft;
            graphics.DrawString(_number.ToString(CultureInfo.InvariantCulture), Font(GoFonts.Family, 9, XFontStyleEx.Regular), Brush(XColor.FromArgb(100, 100, 100)),
                new XRect(Left, _height - zone / 2 - 6, ContentWidth, 12), format);
        }
        _under.Clear();
        _over.Clear();
    }

    /// <summary>Flushes the last page, then draws the contents pages (reserved first) and the outline.</summary>
    public void Finish()
    {
        if (_page is null)
        {
            return;
        }
        Flush(footer: true);
        if (_tocPages > 0)
        {
            DrawContents();
        }
        var stack = new List<(int Level, PdfOutline Node)>();
        foreach (var entry in Entries)
        {
            while (stack.Count > 0 && stack[^1].Level >= entry.Level)
            {
                stack.RemoveAt(stack.Count - 1);
            }
            var page = _document.Pages[entry.Page - 1];
            stack.Add((entry.Level, stack.Count == 0 ? _document.Outlines.Add(entry.Text, page, true) : stack[^1].Node.Outlines.Add(entry.Text, page, true)));
        }
        _measure.Dispose();
    }

    /// <summary>Starts an item: on a new page, or after a gap when items run on.</summary>
    public void BeginRecord(ExportRecord record, int index)
    {
        _record = record;
        if (_page is null || (index == 0 ? _tocPages > 0 : _options.StartEachItemOnNewPage))
        {
            NewPage();
        }
        else if (index > 0)
        {
            _after = Math.Max(_after, _base * 2);
        }
        var title = TextRules.ProjectTitle(record.Title).Title;
        if (!_options.IncludeTitle)
        {
            Record(0, title);
            return;
        }
        var size = 24 * Scale;
        Paragraph([new Run { Text = title }], default, new TextStyle(size) { Bold = true, Color = Heading, After = 12 * Scale, LineHeight = size * 1.25, KeepWhole = true, KeepWith = 2 * _base * _options.LineHeight, Placed = () => Record(0, title) });
    }

    public void Write(IList<Block> blocks) => Blocks(blocks, default);

    private void Record(int level, string text)
    {
        text = text.Trim();
        if (text.Length > 0)
        {
            Entries.Add(new Entry(level, text, _number));
        }
    }

    private XFont Font(string family, double size, XFontStyleEx style)
    {
        if (!_fonts.TryGetValue((family, size, style), out var font))
        {
            font = _fonts[(family, size, style)] = new XFont(family, size, style);
        }
        return font;
    }

    private double Width(string text, XFont font)
    {
        if (!_widths.TryGetValue((font, text), out var width))
        {
            width = _widths[(font, text)] = _measure.MeasureString(text, font).Width;
        }
        return width;
    }

    private XSolidBrush Brush(XColor color)
    {
        if (!_brushes.TryGetValue(color, out var brush))
        {
            brush = _brushes[color] = new XSolidBrush(color);
        }
        return brush;
    }

    /// <summary>Waits for room: the gap before a block collapses into the gap after the last one, and a block that does not fit its first lines starts the next page.</summary>
    private void Start(double before, double need)
    {
        var gap = Math.Max(_after, before);
        _after = 0;
        if (_y <= Top + Eps)
        {
            gap = 0;
        }
        else if (_y + gap + need > Bottom)
        {
            NewPage();
            gap = 0;
        }
        _y += gap;
    }

    private void BeginBox(double left, double width, XColor? fill, XColor? bar, double barWidth, double pad)
    {
        _boxes.Add(new Box(left, width, fill, bar, barWidth, _boxes.Count, _y));
        _y += pad;
    }

    private void EndBox(double pad)
    {
        _y += pad;
        EmitSegment(_boxes[^1], _y);
        _boxes.RemoveAt(_boxes.Count - 1);
    }

    private void EmitSegment(Box box, double end)
    {
        var (start, height) = (box.Start, end - box.Start);
        if (height < 0.1)
        {
            return;
        }
        _under.Add((box.Depth, graphics =>
        {
            if (box.Fill is { } fill)
            {
                graphics.DrawRectangle(Brush(fill), box.Left, start, box.Width, height);
            }
            if (box.Bar is { } bar)
            {
                graphics.DrawRectangle(Brush(bar), box.Left, start, box.BarWidth, height);
            }
        }
        ));
    }

    private void Under(Action<XGraphics> draw) => _under.Add((AboveBoxes, draw));
}
