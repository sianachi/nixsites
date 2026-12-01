using System.Globalization;
using System.Text;
using Nix.Workers.Render;
using PdfSharp.Drawing;

namespace Nix.Workers.Export;

internal sealed partial class PdfLayout
{
    private static readonly double[] HeadingSizes = [20, 17, 14, 13, 12, 11];
    private static readonly XColor Rule = XColor.FromArgb(190, 190, 190);
    private static readonly XColor QuoteBar = XColor.FromArgb(190, 194, 200);

    private Marker? _marker;

    /// <summary>A list marker waiting for the first line of its item: the item's own paragraph draws it.</summary>
    private sealed record Marker(string Kind, string Label, bool Checked, double X, double Width, int Depth);

    private void Blocks(IList<Block> blocks, Ctx ctx)
    {
        for (var index = 0; index < blocks.Count; index++)
        {
            Draw(blocks[index], index + 1 < blocks.Count ? blocks[index + 1] : null, ctx);
        }
    }

    private void Draw(Block block, Block? next, Ctx ctx)
    {
        var gap = _base * 0.65;
        switch (block.Kind)
        {
            case "heading":
                {
                    var level = Math.Clamp(block.Level, 1, 6);
                    var size = _base * HeadingSizes[level - 1] / 11;
                    var text = Plain(block.RunsOrEmpty);
                    Paragraph(block.RunsOrEmpty, ctx, new TextStyle(size)
                    {
                        Bold = true,
                        Color = Heading,
                        Align = block.Align ?? "left",
                        Before = size * (level == 1 ? 1.1 : 0.9),
                        After = size * 0.4,
                        LineHeight = size * 1.25,
                        KeepWhole = true,
                        KeepWith = Lead(next),
                        Placed = () => Record(level, text),
                    });
                    break;
                }
            case "quote":
                Container(block.BlocksOrEmpty, ctx, null, QuoteBar, 2.5, 2, ctx with { Indent = ctx.Indent + 12, Muted = true });
                break;
            case "callout":
                {
                    var (fill, bar) = Tone(block.Tone);
                    Container(block.BlocksOrEmpty, ctx, fill, bar, 3.5, 7, ctx with { Indent = ctx.Indent + 12 }, string.IsNullOrEmpty(block.Tone) ? null : char.ToUpperInvariant(block.Tone[0]) + block.Tone[1..], bar);
                    break;
                }
            case "code":
                if (_record.Image(block.Src) is { } diagram)
                {
                    Image(diagram, ctx);
                    break;
                }
                Code(block.Text ?? string.Empty, ctx);
                break;
            case "rule":
                Start(gap * 0.5, 2);
                {
                    var (left, y, width) = (Left + ctx.Indent, _y, ContentWidth - ctx.Indent);
                    _over.Add(graphics => graphics.DrawLine(new XPen(Rule, 0.6), left, y, left + width, y));
                }
                _y += 1;
                _after = gap;
                break;
            case "pageBreak":
                if (_y > Top + Eps)
                {
                    NewPage();
                }
                break;
            case "image":
                if (_record.Image(block.Src) is { } raster)
                {
                    Image(raster, ctx);
                    break;
                }
                Paragraph([new Run { Text = "Image: " + (block.Alt ?? string.Empty), Href = block.Src }], ctx, Plainstyle(ctx));
                break;
            case "list":
                List(block, ctx);
                break;
            case "table":
                Table(block.RowsOrEmpty, ctx);
                break;
            case "details":
                Paragraph(block.SummaryOrEmpty, ctx, new TextStyle(_base * 1.05) { Bold = true, After = _base * 0.3, KeepWhole = true, KeepWith = Lead(block.BlocksOrEmpty.Count > 0 ? block.BlocksOrEmpty[0] : null) });
                Blocks(block.BlocksOrEmpty, ctx with { Indent = ctx.Indent + 10 });
                break;
            default: // paragraph, and any kind this build does not know but whose runs it can keep.
                Paragraph(block.RunsOrEmpty, ctx, Plainstyle(ctx) with { Align = block.Align ?? "left" });
                break;
        }
    }

    private TextStyle Plainstyle(Ctx ctx) => new(_base) { After = ctx.Tight ? _base * 0.25 : _base * 0.65 };

    // What a heading needs under it on the same page: two lines of text, or the first rows of what follows.
    private double Lead(Block? next) => next?.Kind switch
    {
        null or "pageBreak" or "rule" => 0,
        "table" => 2 * (_base * 1.4 + 6),
        "code" => 2 * _base * 1.2 + 12,
        "image" when _record.Image(next.Src) is { } raster => ImageFiles.Size(raster, ContentWidth, Bottom - Top).Height,
        _ => 2 * _base * _options.LineHeight,
    };

    private static (XColor? Fill, XColor Bar) Tone(string? tone) => tone?.ToUpperInvariant() switch
    {
        "INFO" => (XColor.FromArgb(232, 242, 253), XColor.FromArgb(58, 134, 214)),
        "TIP" or "SUCCESS" => (XColor.FromArgb(232, 246, 236), XColor.FromArgb(46, 160, 90)),
        "WARNING" => (XColor.FromArgb(254, 246, 222), XColor.FromArgb(214, 158, 22)),
        "DANGER" or "ERROR" or "CAUTION" => (XColor.FromArgb(253, 235, 235), XColor.FromArgb(210, 68, 68)),
        _ => (XColor.FromArgb(240, 242, 245), XColor.FromArgb(120, 130, 145)),
    };

    // A quote or callout: a bar (and tint) beside its blocks, drawn per page so it can run across a page break.
    private void Container(IList<Block> blocks, Ctx ctx, XColor? fill, XColor bar, double barWidth, double pad, Ctx inner, string? label = null, XColor? labelColor = null)
    {
        // Room for the label (if any) and two lines, so a box never opens at the foot of a page with nothing in it.
        Start(_base * 0.3, 2 * _base * _options.LineHeight + 2 * pad + (label is null ? 0 : _base * 1.9));
        BeginBox(Left + ctx.Indent, ContentWidth - ctx.Indent, fill, bar, barWidth, pad);
        if (label is not null)
        {
            Paragraph([new Run { Text = label }], inner, new TextStyle(_base * 0.85) { Bold = true, Color = labelColor, After = _base * 0.25, KeepWhole = true, KeepWith = 2 * _base * _options.LineHeight });
        }
        Blocks(blocks, inner);
        EndBox(pad);
        _after = _base * 0.65;
    }

    private void Code(string text, Ctx ctx)
    {
        var size = _base * 0.9;
        var height = size * 1.35;
        const double Pad = 6;
        var width = ContentWidth - ctx.Indent - 2 * Pad;
        var rows = new List<List<(string Text, XFont Font, double Width)>>();
        foreach (var line in text.Split('\n'))
        {
            var row = new List<(string, XFont, double)>();
            var segment = new StringBuilder();
            XFont? font = null;
            var used = 0.0;
            var segmentWidth = 0.0;
            void Close()
            {
                if (segment.Length > 0)
                {
                    row.Add((segment.ToString(), font!, segmentWidth));
                    segment.Clear();
                    segmentWidth = 0;
                }
            }
            foreach (var rune in TextRules.Sanitize(line).Replace("\t", "    ", StringComparison.Ordinal).EnumerateRunes())
            {
                var family = PdfFonts.FamilyFor(rune.Value, GoFonts.MonoFamily);
                var glyph = family is null ? "?" : rune.ToString();
                var runeFont = Font(family ?? GoFonts.MonoFamily, size, XFontStyleEx.Regular);
                var runeWidth = Width(glyph, runeFont);
                if (used + runeWidth > width && used > 0)
                {
                    Close();
                    rows.Add(row);
                    row = [];
                    used = 0;
                }
                if (font != runeFont)
                {
                    Close();
                    font = runeFont;
                }
                segment.Append(glyph);
                segmentWidth += runeWidth;
                used += runeWidth;
            }
            Close();
            rows.Add(row);
        }
        Start(_base * 0.3, Math.Min(rows.Count, 2) * height + 2 * Pad);
        BeginBox(Left + ctx.Indent, ContentWidth - ctx.Indent, CodeFill, null, 0, Pad);
        foreach (var row in rows)
        {
            if (_y + height > Bottom && _y > Top + Eps)
            {
                NewPage();
                _y += Pad;
            }
            var (x, baseline) = (Left + ctx.Indent + Pad, _y + (height - size) / 2 + size * 0.8);
            foreach (var (segmentText, segmentFont, segmentWidth) in row)
            {
                var drawAt = x;
                _over.Add(graphics => graphics.DrawString(segmentText, segmentFont, Brush(Body), new XPoint(drawAt, baseline)));
                x += segmentWidth;
            }
            _y += height;
        }
        EndBox(Pad);
        _after = _base * 0.65;
    }

    private void Image(ExportImage raster, Ctx ctx)
    {
        var (width, height) = ImageFiles.Size(raster, ContentWidth - ctx.Indent, Bottom - Top);
        Start(_base * 0.4, height);
        var (x, y) = (Left + ctx.Indent + (ContentWidth - ctx.Indent - width) / 2, _y);
        _over.Add(graphics =>
        {
            using var image = XImage.FromStream(new MemoryStream(raster.Data));
            graphics.DrawImage(image, x, y, width, height);
        });
        _y += height;
        _after = _base * 0.65;
    }

    private void List(Block list, Ctx ctx)
    {
        Start(ctx.Depth > 0 ? _base * 0.25 : 0, 0);
        var number = Math.Max(list.Start, 1);
        var items = list.ItemsOrEmpty;
        var font = Font(_primary, _base, XFontStyleEx.Regular);
        var labelWidth = list.Ordered ? Width(Number(number + items.Count - 1, ctx.Depth) + ".", font) : 0;
        var area = list.Ordered ? Math.Max(labelWidth + _base * 0.7, _base * 1.8) : _base * 1.5;
        foreach (var item in items)
        {
            var kind = item.Checked is not null ? "task" : list.Ordered ? "number" : "bullet";
            var label = list.Ordered ? Number(number, ctx.Depth) + "." : string.Empty;
            var blocks = item.Blocks.Count > 0 && item.Blocks[0].Kind is "paragraph" or "heading" ? item.Blocks : [RenderTree.Paragraph(string.Empty), .. item.Blocks];
            _marker = new Marker(kind, label, item.Checked == true, Left + ctx.Indent, area, ctx.Depth);
            // An empty first paragraph still takes a line so the marker has somewhere to sit.
            Blocks(blocks, new Ctx(ctx.Indent + area, true, ctx.Muted, ctx.Depth + 1));
            _marker = null;
            number++;
        }
        _after = ctx.Depth > 0 ? _base * 0.25 : _base * 0.65;
    }

    private void DrawMarker(Marker marker, double top, double height, double size)
    {
        var baseline = top + (height - size) / 2 + size * 0.8;
        var gap = size * 0.5;
        switch (marker.Kind)
        {
            case "number":
                {
                    var font = Font(_primary, size, XFontStyleEx.Regular);
                    var x = marker.X + marker.Width - gap - Width(marker.Label, font);
                    _over.Add(graphics => graphics.DrawString(marker.Label, font, Brush(Body), new XPoint(x, baseline)));
                    break;
                }
            case "task":
                {
                    var side = size * 0.8;
                    var (x, y) = (marker.X + (marker.Width - gap - side), baseline - side * 0.92);
                    var pen = new XPen(Body, 0.8);
                    _over.Add(graphics =>
                    {
                        graphics.DrawRectangle(pen, x, y, side, side);
                        if (marker.Checked)
                        {
                            graphics.DrawLines(new XPen(Body, 1.3), [new XPoint(x + side * 0.2, y + side * 0.55), new XPoint(x + side * 0.43, y + side * 0.78), new XPoint(x + side * 0.82, y + side * 0.22)]);
                        }
                    });
                    break;
                }
            default:
                {
                    var diameter = size * 0.3;
                    var (x, y) = (marker.X + marker.Width - gap - diameter - size * 0.2, baseline - size * 0.32 - diameter / 2);
                    _over.Add(graphics =>
                    {
                        switch (marker.Depth)
                        {
                            case 0:
                                graphics.DrawEllipse(Brush(Body), x, y, diameter, diameter);
                                break;
                            case 1:
                                graphics.DrawEllipse(new XPen(Body, 0.7), x, y, diameter, diameter);
                                break;
                            default:
                                graphics.DrawRectangle(Brush(Body), x, y, diameter, diameter);
                                break;
                        }
                    });
                    break;
                }
        }
    }

    private void Table(IList<Row> rows, Ctx ctx)
    {
        var columns = rows.Count == 0 ? 0 : rows.Max(row => row.Cells.Count);
        if (columns == 0)
        {
            return;
        }
        const double PadX = 6;
        const double PadY = 3.5;
        var size = _base * 0.91;
        var height = size * 1.35;
        var available = ContentWidth - ctx.Indent;
        TextStyle StyleFor(Row row, int column) => new(size) { Bold = row.Header, Align = row.AlignOf(column) };

        // Column widths from content: each column wants its longest line; when they do not all fit, the
        // spare room goes to the columns that gain most from it, and none shrinks below its longest word.
        var wanted = new double[columns];
        var least = new double[columns];
        foreach (var row in rows)
        {
            for (var column = 0; column < row.Cells.Count; column++)
            {
                var atoms = Tokenize(row.Cells[column], StyleFor(row, column), ctx, 0);
                wanted[column] = Math.Max(wanted[column], atoms.Sum(atom => atom.Kind == Kind.Break ? 0 : atom.Width));
                least[column] = Math.Max(least[column], atoms.Where(atom => atom.Kind == Kind.Word).Select(atom => atom.Width).DefaultIfEmpty(0).Max());
            }
        }
        var widths = new double[columns];
        var content = available - 2 * PadX * columns;
        var wantedTotal = wanted.Sum();
        var leastTotal = least.Sum();
        for (var column = 0; column < columns; column++)
        {
            widths[column] = wantedTotal <= content
                ? wanted[column] + (content - wantedTotal) * (wantedTotal > 0 ? wanted[column] / wantedTotal : 1.0 / columns)
                : leastTotal >= content
                    ? content * (leastTotal > 0 ? least[column] / leastTotal : 1.0 / columns)
                    : least[column] + (content - leastTotal) * (wanted[column] - least[column]) / (wantedTotal - leastTotal);
            widths[column] += 2 * PadX;
        }

        var laid = rows.Select(row => (Row: row, Cells: Enumerable.Range(0, columns)
            .Select(column => column < row.Cells.Count ? BreakLines(Tokenize(row.Cells[column], StyleFor(row, column), ctx, widths[column] - 2 * PadX), widths[column] - 2 * PadX) : [])
            .ToList())).ToList();
        var headerCount = laid.TakeWhile(entry => entry.Row.Header).Count();

        int Lines(List<List<Line>> cells) => Math.Max(1, cells.Max(cell => cell.Count));

        void DrawRow((Row Row, List<List<Line>> Cells) entry, int from, int count)
        {
            var top = _y;
            var rowHeight = count * height + 2 * PadY;
            var x = Left + ctx.Indent;
            for (var column = 0; column < columns; column++)
            {
                var (cellX, cellWidth) = (x, widths[column]);
                var header = entry.Row.Header;
                Under(graphics =>
                {
                    var pen = new XPen(XColor.FromArgb(205, 210, 215), 0.4);
                    if (header)
                    {
                        graphics.DrawRectangle(pen, Brush(XColor.FromArgb(240, 243, 246)), cellX, top, cellWidth, rowHeight);
                    }
                    else
                    {
                        graphics.DrawRectangle(pen, cellX, top, cellWidth, rowHeight);
                    }
                });
                var cell = entry.Cells[column];
                for (var n = 0; n < count && from + n < cell.Count; n++)
                {
                    DrawLine(cell[from + n], cellX + PadX, cellWidth - 2 * PadX, top + PadY + n * height, height, StyleFor(entry.Row, column), last: true);
                }
                x += cellWidth;
            }
            _y = top + rowHeight;
        }

        void Header()
        {
            foreach (var entry in laid.Take(headerCount))
            {
                DrawRow(entry, 0, Lines(entry.Cells));
            }
        }

        var headerHeight = laid.Take(headerCount).Sum(entry => Lines(entry.Cells) * height + 2 * PadY);
        Start(_base * 0.3, headerHeight + (laid.Count > headerCount ? Lines(laid[headerCount].Cells) * height + 2 * PadY : 0));
        for (var index = 0; index < laid.Count; index++)
        {
            var entry = laid[index];
            var lines = Lines(entry.Cells);
            var rowHeight = lines * height + 2 * PadY;
            var repeated = index >= headerCount && headerCount > 0;
            if (_y + rowHeight > Bottom && _y > Top + Eps)
            {
                NewPage();
                if (repeated)
                {
                    Header();
                }
            }
            // A row taller than a page is cut at line boundaries; the header repeats on each page.
            for (var from = 0; from < lines;)
            {
                var fit = Math.Max(1, (int)((Bottom - _y - 2 * PadY) / height));
                var take = Math.Min(lines - from, fit);
                DrawRow(entry, from, take);
                from += take;
                if (from < lines)
                {
                    NewPage();
                    if (repeated)
                    {
                        Header();
                    }
                }
            }
        }
        _after = _base * 0.65;
    }

    // The contents pages: reserved before the body so every number below is the real page, drawn after it.
    public int ContentsPages(int entries)
    {
        if (entries == 0)
        {
            return 0;
        }
        var line = _base * 1.7;
        var pages = 1;
        var y = Top + _base * 2.2 + 14;
        for (var n = 0; n < entries; n++)
        {
            if (y + line > Bottom)
            {
                pages++;
                y = Top;
            }
            y += line;
        }
        return pages;
    }

    public void ReserveContents(int pages)
    {
        for (var page = 0; page < pages; page++)
        {
            NewPage();
        }
        _tocPages = pages;
    }

    private void DrawContents()
    {
        var line = _base * 1.7;
        var entries = Entries.Where(entry => entry.Level <= 3).ToList();
        var index = 0;
        for (var page = 0; page < _tocPages; page++)
        {
            _page = _document.Pages[page];
            _number = page + 1;
            _y = Top;
            if (page == 0)
            {
                var heading = new TextStyle(_base * 1.8) { Bold = true, Color = Heading };
                DrawLine(BreakLines(Tokenize([new Run { Text = "Contents" }], heading, default, 0), ContentWidth)[0], Left, ContentWidth, _y, _base * 2.2, heading, true);
                _y += _base * 2.2 + 14;
            }
            for (; index < entries.Count && _y + line <= Bottom; index++)
            {
                ContentsLine(entries[index], line);
                _y += line;
            }
            Flush(footer: false);
        }
    }

    private void ContentsLine(Entry entry, double line)
    {
        var indent = entry.Level * 12.0;
        var style = new TextStyle(_base) { Bold = entry.Level == 0 };
        var number = entry.Page.ToString(CultureInfo.InvariantCulture);
        var numberFont = Font(_primary, _base, XFontStyleEx.Regular);
        var numberWidth = Width(number, numberFont);
        var room = ContentWidth - indent - numberWidth - 14;
        var atoms = Tokenize([new Run { Text = entry.Text.Replace('\n', ' ') }], style, default, 0);
        var text = new Line();
        foreach (var atom in atoms)
        {
            if (text.Width + atom.Width > room)
            {
                break;
            }
            text.Atoms.Add(atom);
            text.Width += atom.Width;
        }
        var left = Left + indent;
        DrawLine(text, left, room, _y, line, style, true);
        var (page, top, leaderStart, right) = (_page!, _y, left + text.Width + 6, Left + ContentWidth);
        _over.Add(graphics =>
        {
            var baseline = top + (line - _base) / 2 + _base * 0.8;
            graphics.DrawString(number, numberFont, Brush(Body), new XPoint(right - numberWidth, baseline));
            if (right - numberWidth - 6 > leaderStart)
            {
                graphics.DrawLine(new XPen(XColor.FromArgb(160, 160, 160), 0.6) { DashStyle = XDashStyle.Dot }, leaderStart, baseline, right - numberWidth - 6, baseline);
            }
            page.AddDocumentLink(new PdfSharp.Pdf.PdfRectangle(graphics.Transformer.WorldToDefaultPage(new XRect(Left + indent, top, ContentWidth - indent, line))), entry.Page);
        });
    }
}
