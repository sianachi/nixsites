using System.IO.Compression;
using System.Text;
using System.Text.Json;
using Nix.Features.Exports;
using Nix.Workers.Archive;
using Nix.Workers.Export;
using Nix.Workers.Render;
using UglyToad.PdfPig;
using UglyToad.PdfPig.Content;

namespace Nix.Tests.Workers;

/// <summary>Page setup for exports: the options and their validation, and what the PDF, DOCX and Markdown writers do with them.</summary>
public sealed class ExportPageSetupTests
{
    private static readonly StreamLimits Limits = new(100L << 20, 4 << 20, 100_000);
    private const double PointsPerMm = 72 / 25.4;

    public static TheoryData<string, double, double> NamedSizes() => new()
    {
        { "a3", 297, 420 },
        { "a4", 210, 297 },
        { "a5", 148, 210 },
        { "a6", 105, 148 },
        { "b4", 250, 353 },
        { "b5", 176, 250 },
        { "letter", 215.9, 279.4 },
        { "legal", 215.9, 355.6 },
        { "tabloid", 279.4, 431.8 },
        { "executive", 184.15, 266.7 },
        { "statement", 139.7, 215.9 },
        { "5x8", 127, 203.2 },
        { "5.25x8", 133.35, 203.2 },
        { "5.5x8.5", 139.7, 215.9 },
        { "6x9", 152.4, 228.6 },
        { "7x10", 177.8, 254 },
        { "8.5x11", 215.9, 279.4 },
    };

    [Theory]
    [MemberData(nameof(NamedSizes))]
    public async Task Each_named_page_size_sets_the_media_box(string name, double widthMm, double heightMm)
    {
        using var portrait = PdfDocument.Open(await PdfAsync(new ExportOptions { PageSize = name }, Doc("Size")));
        Assert.Equal(widthMm * PointsPerMm, portrait.GetPage(1).Width, 0.5);
        Assert.Equal(heightMm * PointsPerMm, portrait.GetPage(1).Height, 0.5);

        using var landscape = PdfDocument.Open(await PdfAsync(new ExportOptions { PageSize = name, Orientation = "landscape" }, Doc("Size")));
        Assert.Equal(heightMm * PointsPerMm, landscape.GetPage(1).Width, 0.5);
        Assert.Equal(widthMm * PointsPerMm, landscape.GetPage(1).Height, 0.5);
    }

    [Fact]
    public async Task A_custom_page_takes_its_width_and_height_as_given()
    {
        using var document = PdfDocument.Open(await PdfAsync(new ExportOptions { PageSize = "custom", PageWidthMm = 300, PageHeightMm = 120 }, Doc("Wide")));
        Assert.Equal(300 * PointsPerMm, document.GetPage(1).Width, 0.5);
        Assert.Equal(120 * PointsPerMm, document.GetPage(1).Height, 0.5);
    }

    [Fact]
    public void Defaults_are_the_layout_that_existed_before_the_options()
    {
        var options = new ExportOptions();
        Assert.Null(options.Validate());
        Assert.Equal((595.28, 841.89), (Math.Round(options.PageSizePoints.Width, 2), Math.Round(options.PageSizePoints.Height, 2)));
        Assert.Equal(50, options.MarginPoints);
        Assert.Equal((11, 1.45, true, true, true, false, true), (options.FontSizePt, options.LineHeight, options.IncludeTitle, options.IncludeProperties, options.PageNumbers, options.TableOfContents, options.StartEachItemOnNewPage));
        var legacy = new BeginExportRequest(Guid.NewGuid(), "pdf", "item", "key", PageSize: "letter").Options();
        Assert.Equal("letter", legacy.PageSize);
        Assert.Null(legacy.Validate());
    }

    [Theory]
    [InlineData("pageSize", "a2")]
    [InlineData("pageSize", "custom")]
    [InlineData("orientation", "sideways")]
    [InlineData("margins", "tiny")]
    [InlineData("margins", "custom")]
    [InlineData("font", "comic")]
    [InlineData("fontSizePt", 7.9)]
    [InlineData("fontSizePt", 16.1)]
    [InlineData("lineHeight", 0.9)]
    [InlineData("lineHeight", 2.1)]
    [InlineData("marginMm", 101.0)]
    [InlineData("pageWidthMm", 49.0)]
    [InlineData("pageHeightMm", 1501.0)]
    public void Bad_options_are_refused(string field, object value)
    {
        var request = new BeginExportRequest(Guid.NewGuid(), "pdf", "item", "key");
        request = field switch
        {
            "pageSize" => request with { PageSize = (string)value, PageWidthMm = null },
            "orientation" => request with { Orientation = (string)value },
            "margins" => request with { Margins = (string)value },
            "font" => request with { Font = (string)value },
            "fontSizePt" => request with { FontSizePt = (double)value },
            "lineHeight" => request with { LineHeight = (double)value },
            "marginMm" => request with { Margins = "custom", MarginMm = (double)value },
            "pageWidthMm" => request with { PageSize = "custom", PageWidthMm = (double)value, PageHeightMm = 100 },
            _ => request with { PageSize = "custom", PageWidthMm = 100, PageHeightMm = (double)value },
        };
        Assert.NotNull(request.Options().Validate());
    }

    [Fact]
    public void Margins_that_leave_no_text_area_are_refused()
    {
        Assert.NotNull(new ExportOptions { PageSize = "custom", PageWidthMm = 60, PageHeightMm = 60, Margins = "custom", MarginMm = 30 }.Validate());
    }

    [Fact]
    public async Task Facing_pages_get_a_wider_inner_margin_and_the_page_number_on_the_outer_edge()
    {
        var blocks = Enumerable.Range(0, 120).Select(n => RenderTree.Paragraph($"Paragraph {n} " + Lorem(30))).ToList();
        using var document = PdfDocument.Open(await PdfAsync(new ExportOptions { MirrorMargins = true }, new ExportRecord { Id = "1", Title = "Book", Blocks = blocks }));
        Assert.True(document.NumberOfPages >= 4);
        var recto = document.GetPage(3);
        var verso = document.GetPage(2);
        Assert.Equal(75, recto.GetWords().Where(word => word.BoundingBox.Bottom > 60).Min(word => word.BoundingBox.Left), 1);
        Assert.Equal(50, verso.GetWords().Where(word => word.BoundingBox.Bottom > 60).Min(word => word.BoundingBox.Left), 1);
        var rectoNumber = recto.GetWords().Single(word => word.BoundingBox.Bottom < 45);
        var versoNumber = verso.GetWords().Single(word => word.BoundingBox.Bottom < 45);
        Assert.True(rectoNumber.BoundingBox.Left > recto.Width / 2);
        Assert.True(versoNumber.BoundingBox.Right < verso.Width / 2);
    }

    [Fact]
    public async Task Text_keeps_its_reading_order_and_wraps_inside_the_margins()
    {
        var text = Lorem(400);
        using var document = PdfDocument.Open(await PdfAsync(new ExportOptions(), new ExportRecord { Id = "1", Title = "Order", Blocks = [RenderTree.Paragraph(text), RenderTree.Paragraph("Last words here")] }));
        var words = document.GetPages().SelectMany(page => page.GetWords().Where(word => word.BoundingBox.Bottom > 45)).Select(word => word.Text);
        Assert.Equal(("Order " + text + " Last words here").Split(' '), words);
        Assert.All(document.GetPages().SelectMany(page => page.Letters), letter => Assert.True(letter.BoundingBox.Right <= 595.28 - 49));
    }

    [Fact]
    public async Task Justified_paragraphs_fill_every_line_but_the_last()
    {
        var block = new Block { Kind = "paragraph", Align = "justify", Runs = [new Run { Text = Lorem(120) }] };
        using var document = PdfDocument.Open(await PdfAsync(new ExportOptions(), new ExportRecord { Id = "1", Title = "J", Blocks = [block] }));
        var lines = document.GetPage(1).GetWords().Where(word => word.BoundingBox.Bottom > 45).GroupBy(word => Math.Round(word.BoundingBox.Bottom)).OrderByDescending(line => line.Key).Skip(1).ToList();
        Assert.True(lines.Count > 4);
        foreach (var line in lines.Take(lines.Count - 1))
        {
            Assert.Equal(595.28 - 50, line.Max(word => word.BoundingBox.Right), 1.5);
        }
        Assert.True(lines[^1].Max(word => word.BoundingBox.Right) < 595.28 - 50 - 20);
    }

    [Fact]
    public async Task Superscript_and_subscript_are_smaller_and_shifted()
    {
        var block = new Block { Kind = "paragraph", Runs = [new Run { Text = "H" }, new Run { Text = "2", Styles = ["subscript"] }, new Run { Text = "O and E=mc" }, new Run { Text = "2", Styles = ["superscript"] }] };
        using var document = PdfDocument.Open(await PdfAsync(new ExportOptions(), new ExportRecord { Id = "1", Title = "T", Blocks = [block] }));
        var letters = document.GetPage(1).Letters.Where(letter => letter.StartBaseLine.Y < 760 && letter.StartBaseLine.Y > 100).ToList();
        var h = letters.First(letter => letter.Value == "H");
        var subscript = letters.First(letter => letter.Value == "2");
        var superscript = letters.Last(letter => letter.Value == "2");
        Assert.True(subscript.PointSize < h.PointSize * 0.8);
        Assert.True(subscript.StartBaseLine.Y < h.StartBaseLine.Y - 0.5);
        Assert.True(superscript.StartBaseLine.Y > h.StartBaseLine.Y + 1.5);
    }

    [Fact]
    public async Task Links_are_clickable_annotations_and_the_address_is_not_printed()
    {
        var block = new Block { Kind = "paragraph", Runs = [new Run { Text = "See " }, new Run { Text = "the docs", Href = "https://example.com/docs" }, new Run { Text = " now" }] };
        using var document = PdfDocument.Open(await PdfAsync(new ExportOptions(), new ExportRecord { Id = "1", Title = "T", Blocks = [block] }));
        var page = document.GetPage(1);
        var link = Assert.Single(page.GetAnnotations().ToList(), annotation => annotation.Type == UglyToad.PdfPig.Annotations.AnnotationType.Link);
        Assert.Equal("https://example.com/docs", Assert.IsType<UglyToad.PdfPig.Actions.UriAction>(link.Action).Uri);
        var words = page.GetWords().ToList();
        Assert.DoesNotContain(words, word => word.Text.Contains("example.com", StringComparison.Ordinal));
        var label = words.Single(word => word.Text == "docs");
        Assert.InRange(label.BoundingBox.Left, link.Rectangle.Left - 1, link.Rectangle.Right);
    }

    [Fact]
    public async Task Titles_and_headings_become_an_outline_and_the_document_gets_a_title()
    {
        var record = new ExportRecord { Id = "1", Title = "Manual", Blocks = [RenderTree.Heading(1, "Setup"), RenderTree.Paragraph("x"), RenderTree.Heading(2, "Install"), RenderTree.Heading(1, "Use")] };
        using var document = PdfDocument.Open(await PdfAsync(new ExportOptions(), record));
        Assert.True(document.TryGetBookmarks(out var bookmarks));
        var top = Assert.Single(bookmarks.Roots);
        Assert.Equal("Manual", top.Title);
        Assert.Equal(["Setup", "Use"], top.Children.Select(child => child.Title));
        Assert.Equal("Install", Assert.Single(top.Children[0].Children).Title);
        Assert.Equal("Manual", document.Information.Title);
    }

    [Fact]
    public async Task A_contents_page_lists_every_title_and_heading_with_the_page_it_is_really_on()
    {
        var records = Enumerable.Range(1, 3).Select(n => new ExportRecord
        {
            Id = n.ToString(System.Globalization.CultureInfo.InvariantCulture),
            Title = $"Chapter{n}",
            Blocks = [.. Enumerable.Range(1, 12).SelectMany(section => new[] { RenderTree.Heading(2, $"Section{n}x{section}"), RenderTree.Paragraph(Lorem(220)) })],
        }).ToArray();
        using var document = PdfDocument.Open(await PdfAsync(new ExportOptions { TableOfContents = true }, records));
        var pages = document.GetPages().ToList();
        var contents = pages.Take(pages.TakeWhile(page => page.GetAnnotations().Any()).Count())
            .SelectMany(page => page.GetWords().Where(word => word.BoundingBox.Bottom > 45).GroupBy(word => Math.Round(word.BoundingBox.Bottom / 3)).OrderByDescending(line => line.Key))
            .Select(line => line.OrderBy(word => word.BoundingBox.Left).Select(word => word.Text).ToList()).ToList();
        var entries = contents.Where(line => line[0].StartsWith("Chapter", StringComparison.Ordinal) || line[0].StartsWith("Section", StringComparison.Ordinal)).ToList();
        Assert.Equal(3 + 36, entries.Count);
        var tocPages = pages.TakeWhile(page => page.GetAnnotations().Any()).Count();
        var firstBody = tocPages + 1;
        foreach (var entry in entries)
        {
            var listed = int.Parse(entry[^1], System.Globalization.CultureInfo.InvariantCulture);
            var actual = pages.FindIndex(firstBody - 1, page => page.GetWords().Any(word => word.Text == entry[0] && word.BoundingBox.Bottom > 45)) + 1;
            Assert.True(actual > 0, entry[0]);
            Assert.Equal(actual, listed);
        }
        Assert.Equal(["Contents"], contents[0]);
        Assert.Contains(pages[0].GetAnnotations(), annotation => annotation.Type == UglyToad.PdfPig.Annotations.AnnotationType.Link);
    }

    [Fact]
    public async Task A_heading_is_never_the_last_thing_on_a_page_and_paragraphs_leave_no_orphan_or_widow()
    {
        var blocks = new List<Block>();
        for (var section = 0; section < 40; section++)
        {
            blocks.Add(RenderTree.Heading(2, $"Heading {section}"));
            blocks.Add(RenderTree.Paragraph(Lorem(40 + section * 7 % 90)));
        }
        using var document = PdfDocument.Open(await PdfAsync(new ExportOptions(), new ExportRecord { Id = "1", Title = "Flow", Blocks = blocks }));
        Assert.True(document.NumberOfPages > 3);
        foreach (var page in document.GetPages())
        {
            var lines = page.Letters.Where(letter => letter.StartBaseLine.Y > 50).GroupBy(letter => Math.Round(letter.StartBaseLine.Y)).OrderBy(line => line.Key).ToList();
            Assert.True(lines[0].Max(letter => letter.PointSize) < 14, $"page {page.Number} ends on a heading");
            var bodyLines = lines.Count(line => line.Max(letter => letter.PointSize) < 14);
            Assert.True(bodyLines != 1 || lines.Count == 1, $"page {page.Number} has a single orphan or widow line");
        }
    }

    [Fact]
    public async Task A_table_that_runs_on_repeats_its_header_row_and_never_splits_a_row()
    {
        var rows = new List<Row> { new() { Header = true, Cells = [[new Run { Text = "Alpha" }], [new Run { Text = "Beta" }]] } };
        rows.AddRange(Enumerable.Range(0, 120).Select(n => new Row { Cells = [[new Run { Text = $"row{n}" }], [new Run { Text = Lorem(n % 3 == 0 ? 25 : 4) }]] }));
        using var document = PdfDocument.Open(await PdfAsync(new ExportOptions(), new ExportRecord { Id = "1", Title = "T", Blocks = [new Block { Kind = "table", Rows = rows }] }));
        Assert.True(document.NumberOfPages >= 3);
        foreach (var page in document.GetPages())
        {
            Assert.Contains(page.GetWords(), word => word.Text == "Alpha");
        }
        var counts = document.GetPages().SelectMany(page => page.GetWords()).Count(word => word.Text.StartsWith("row", StringComparison.Ordinal));
        Assert.Equal(120, counts);
    }

    [Fact]
    public async Task Tasks_lists_and_quotes_draw_shapes_instead_of_glyphs()
    {
        var list = new Block
        {
            Kind = "list",
            Items = [new ListItem { Checked = true, Blocks = [RenderTree.Paragraph("Done")] }, new ListItem { Checked = false, Blocks = [RenderTree.Paragraph("Open")] }],
        };
        var ordered = new Block { Kind = "list", Ordered = true, Start = 4, Items = [new ListItem { Blocks = [RenderTree.Paragraph("Four"), new Block { Kind = "list", Ordered = true, Items = [new ListItem { Blocks = [RenderTree.Paragraph("Nested")] }] }] }, new ListItem { Blocks = [RenderTree.Paragraph("Five")] }] };
        using var document = PdfDocument.Open(await PdfAsync(new ExportOptions(), new ExportRecord { Id = "1", Title = "T", Blocks = [list, ordered] }));
        var text = string.Join(' ', document.GetPage(1).GetWords().Select(word => word.Text));
        Assert.DoesNotContain("?", text, StringComparison.Ordinal);
        Assert.Contains("4. Four a. Nested 5. Five", text, StringComparison.Ordinal);
    }

    [Fact]
    public async Task Symbols_the_text_font_lacks_use_the_symbol_font_and_arabic_is_reported_as_lost()
    {
        const string Arrows = "Go → next, ✓ done, ┌─┐ box";
        Assert.False(ExportWriters.PdfTextRequiresSubstitution(Arrows));
        using var document = PdfDocument.Open(await PdfAsync(new ExportOptions { Font = "serif" }, new ExportRecord { Id = "1", Title = "S", Blocks = [RenderTree.Paragraph(Arrows)] }));
        var text = string.Concat(document.GetPage(1).Letters.Select(letter => letter.Value));
        Assert.Contains("→", text, StringComparison.Ordinal);
        Assert.Contains("✓", text, StringComparison.Ordinal);
        Assert.True(ExportWriters.PdfTextNeedsShaping("مرحبا"));
        Assert.True(ExportWriters.PdfTextRequiresSubstitution("مرحبا"));
        Assert.False(ExportWriters.PdfTextNeedsShaping(Arrows));
    }

    [Fact]
    public async Task Title_properties_page_numbers_and_item_breaks_can_be_switched_off()
    {
        var records = new[] { Doc("First"), Doc("Second") };
        using var defaults = PdfDocument.Open(await PdfAsync(new ExportOptions(), records));
        Assert.Equal(2, defaults.NumberOfPages);
        using var plain = PdfDocument.Open(await PdfAsync(new ExportOptions { IncludeTitle = false, PageNumbers = false, StartEachItemOnNewPage = false }, records));
        Assert.Equal(1, plain.NumberOfPages);
        var words = plain.GetPage(1).GetWords().Select(word => word.Text).ToList();
        Assert.DoesNotContain("First", words);
        Assert.DoesNotContain(words, word => word == "1");
        Assert.Equal(2, words.Count(word => word == "Body"));
    }

    [Fact]
    public async Task Serif_and_mono_fonts_are_embedded_and_a_larger_size_takes_more_pages()
    {
        var record = new ExportRecord { Id = "1", Title = "T", Blocks = [.. Enumerable.Range(0, 30).Select(_ => RenderTree.Paragraph(Lorem(120)))] };
        using var small = PdfDocument.Open(await PdfAsync(new ExportOptions { Font = "serif", FontSizePt = 9, LineHeight = 1.2 }, record));
        using var large = PdfDocument.Open(await PdfAsync(new ExportOptions { Font = "serif", FontSizePt = 14, LineHeight = 1.8 }, record));
        Assert.True(large.NumberOfPages > small.NumberOfPages * 2);
        Assert.True(small.GetPage(1).Letters.Any(letter => letter.FontName!.Contains("Serif", StringComparison.Ordinal)), string.Join(",", small.GetPage(1).Letters.Select(letter => letter.FontName).Distinct()));
        using var mono = PdfDocument.Open(await PdfAsync(new ExportOptions { Font = "mono" }, record));
        Assert.True(mono.GetPage(1).Letters.Any(letter => letter.FontName!.Contains("Mono", StringComparison.Ordinal)), string.Join(",", mono.GetPage(1).Letters.Select(letter => letter.FontName).Distinct()));
    }

    [Fact]
    public async Task The_render_fixture_draws_in_every_format_including_sup_sub_and_headings_four_to_six()
    {
        using var fixture = JsonDocument.Parse(await File.ReadAllBytesAsync(Path.Combine(FixtureDirectory(), "nix-render-v1.json"), TestContext.Current.CancellationToken));
        var tree = RenderTree.Decode(JsonSerializer.SerializeToUtf8Bytes(fixture.RootElement.GetProperty("render")));
        var runs = new List<Run> { new() { Text = "x" }, new() { Text = "2", Styles = ["superscript"] }, new() { Text = "y" }, new() { Text = "i", Styles = ["subscript"] }, new() { Text = "u", Styles = ["underline"] }, new() { Text = "h", Styles = ["highlight"] } };
        var blocks = new List<Block>(tree.Blocks) { new() { Kind = "paragraph", Runs = runs, Align = "justify" } };
        blocks.AddRange(Enumerable.Range(1, 6).Select(level => RenderTree.Heading(level, $"Level{level}")));
        var record = new ExportRecord { Id = "1", Title = "Fixture", Blocks = blocks };

        using var markdown = new MemoryStream();
        await ExportWriters.WriteAsync("markdown", One(record), markdown, Limits, new ExportOptions { IncludeTitle = false }, TestContext.Current.CancellationToken);
        var md = Encoding.UTF8.GetString(markdown.ToArray());
        Assert.Contains("x<sup>2</sup>y<sub>i</sub><u>u</u>==h==", md, StringComparison.Ordinal);
        Assert.Contains("###### Level6", md, StringComparison.Ordinal);
        Assert.Contains("#### Level4", md, StringComparison.Ordinal);
        Assert.DoesNotContain("# Fixture", md, StringComparison.Ordinal);

        using var docx = new MemoryStream();
        await ExportWriters.WriteAsync("docx", One(record), docx, Limits, new ExportOptions(), TestContext.Current.CancellationToken);
        var xml = Part(docx.ToArray(), "word/document.xml");
        Assert.Contains("w:val=\"superscript\"", xml, StringComparison.Ordinal);
        Assert.Contains("w:val=\"subscript\"", xml, StringComparison.Ordinal);
        Assert.Contains("w:val=\"Heading6\"", xml, StringComparison.Ordinal);
        Assert.Contains("<w:jc w:val=\"both\"", xml, StringComparison.Ordinal);

        using var pdf = PdfDocument.Open(await PdfAsync(new ExportOptions(), record));
        var letters = pdf.GetPages().SelectMany(page => page.Letters).ToList();
        Assert.Contains(letters, letter => letter.Value == "2" && letter.PointSize < 8);
        Assert.Contains("Level6", string.Concat(pdf.GetPages().SelectMany(page => page.GetWords().Select(word => word.Text))), StringComparison.Ordinal);
    }

    [Fact]
    public async Task Docx_follows_the_page_setup_and_writes_real_hyperlinks()
    {
        var link = new Block { Kind = "paragraph", Runs = [new Run { Text = "site", Href = "https://example.com/a" }] };
        var task = new Block { Kind = "list", Items = [new ListItem { Checked = true, Blocks = [RenderTree.Paragraph("Task")] }] };
        using var output = new MemoryStream();
        await ExportWriters.WriteAsync("docx", One(new ExportRecord { Id = "1", Title = "Doc", Blocks = [link, task, RenderTree.Heading(5, "Deep")] }), output, Limits,
            new ExportOptions { PageSize = "a5", Orientation = "landscape", Margins = "custom", MarginMm = 20, Font = "serif", FontSizePt = 12, IncludeTitle = false }, TestContext.Current.CancellationToken);
        var document = Part(output.ToArray(), "word/document.xml");
        Assert.Contains($"<w:pgSz w:w=\"{(long)Math.Round(210 * PointsPerMm * 20)}\" w:h=\"{(long)Math.Round(148 * PointsPerMm * 20)}\" w:orient=\"landscape\"", document, StringComparison.Ordinal);
        Assert.Contains($"w:left=\"{(long)Math.Round(20 * PointsPerMm * 20)}\"", document, StringComparison.Ordinal);
        Assert.DoesNotContain("w:val=\"Title\"", document, StringComparison.Ordinal);
        Assert.Contains("w:val=\"Heading5\"", document, StringComparison.Ordinal);
        Assert.Contains("<w:hyperlink r:id=\"rLink1\"", document, StringComparison.Ordinal);
        Assert.Contains("☒", document, StringComparison.Ordinal);
        Assert.Contains("<w:footerReference", document, StringComparison.Ordinal);
        var rels = Part(output.ToArray(), "word/_rels/document.xml.rels");
        Assert.Contains("Target=\"https://example.com/a\"", rels, StringComparison.Ordinal);
        Assert.Contains("TargetMode=\"External\"", rels, StringComparison.Ordinal);
        var styles = Part(output.ToArray(), "word/styles.xml");
        Assert.Contains("w:ascii=\"Times New Roman\"", styles, StringComparison.Ordinal);
        Assert.Contains("<w:sz w:val=\"24\"", styles, StringComparison.Ordinal);
        Assert.Contains("w:styleId=\"Heading6\"", styles, StringComparison.Ordinal);
        using var none = new MemoryStream();
        await ExportWriters.WriteAsync("docx", One(Doc("A")), none, Limits, new ExportOptions { PageNumbers = false }, TestContext.Current.CancellationToken);
        Assert.DoesNotContain("<w:footerReference", Part(none.ToArray(), "word/document.xml"), StringComparison.Ordinal);
    }

    /// <summary>With NIX_PDF_SAMPLES set to a directory, writes a manuscript-like sample in sans and serif at A4 and 6x9 for a look.</summary>
    [Fact]
    public async Task Sample_pages_for_a_visual_check()
    {
        Assert.SkipUnless(Environment.GetEnvironmentVariable("NIX_PDF_SAMPLES") is { Length: > 0 }, "Set NIX_PDF_SAMPLES to a directory to write the samples.");
        var directory = Environment.GetEnvironmentVariable("NIX_PDF_SAMPLES")!;
        Run Plain(string text, params string[] styles) => new() { Text = text, Styles = styles.Length == 0 ? null : styles };
        var blocks = new List<Block>
        {
            RenderTree.Heading(1, "The long way round"),
            new() { Kind = "paragraph", Align = "justify", Runs = [Plain(Lorem(55) + " "), Plain("bold", "bold"), Plain(", "), Plain("italic", "italic"), Plain(", "), Plain("both", "bold", "italic"), Plain(", "), Plain("marked", "highlight"), Plain(", "), Plain("struck", "strike"), Plain(", inline "), Plain("code()", "code"), Plain(", H"), Plain("2", "subscript"), Plain("O, x"), Plain("2", "superscript"), Plain(" and a "), new Run { Text = "link to the docs", Href = "https://example.com" }, Plain(". " + Lorem(40))] },
            RenderTree.Heading(2, "Lists and tasks"),
            new() { Kind = "list", Items = [new ListItem { Blocks = [RenderTree.Paragraph("First point"), new Block { Kind = "list", Items = [new ListItem { Blocks = [RenderTree.Paragraph("A nested point")] }, new ListItem { Blocks = [RenderTree.Paragraph("Another")] }] }] }, new ListItem { Blocks = [RenderTree.Paragraph("Second point")] }] },
            new() { Kind = "list", Ordered = true, Start = 3, Items = [new ListItem { Blocks = [RenderTree.Paragraph("Third")] }, new ListItem { Blocks = [RenderTree.Paragraph("Fourth")] }] },
            new() { Kind = "list", Items = [new ListItem { Checked = true, Blocks = [RenderTree.Paragraph("Done → shipped ✓")] }, new ListItem { Checked = false, Blocks = [RenderTree.Paragraph("Still to do")] }] },
            RenderTree.Heading(3, "Quote, callout and code"),
            RenderTree.Quote("The quick way is rarely the long one, and the long one is rarely wasted."),
            new() { Kind = "callout", Tone = "warning", Blocks = [RenderTree.Paragraph("Mind the gap between the platform and the train. " + Lorem(20))] },
            new() { Kind = "code", Text = "const answer = 42;\nfunction explain(question) { return question === 'everything' ? answer : undefined; } // a long line that has to wrap rather than run off the page" },
            new() { Kind = "table", Rows = [new Row { Header = true, Cells = [[Plain("Name")], [Plain("Notes")], [Plain("Qty")]], Aligns = [null, "center", "right"] }, new Row { Cells = [[Plain("Alpha")], [Plain(Lorem(18))], [Plain("3")]], Aligns = [null, "center", "right"] }, new Row { Cells = [[Plain("Beta")], [Plain("Short")], [Plain("12")]], Aligns = [null, "center", "right"] }] },
            RenderTree.Paragraph("Emoji: 🚀 ✅ 😀 🎉 ❤️ 👍"),
            new() { Kind = "rule" },
            new() { Kind = "paragraph", Align = "center", Runs = [Plain("Centred closing line")] },
        };
        blocks.AddRange(Enumerable.Range(1, 8).SelectMany(n => new[] { RenderTree.Heading(2, $"Chapter section {n}"), RenderTree.Paragraph(Lorem(160)) }));
        var record = new ExportRecord { Id = "1", Title = "A manuscript sample", Blocks = blocks };
        ListItem Entry(string text, params Block[] more) => new() { Blocks = [RenderTree.Paragraph(text), .. more] };
        var wordBlocks = new List<Block>
        {
            RenderTree.Heading(1, "Chapter One"),
            new() { Kind = "paragraph", Runs = [Plain("Text with "), Plain("bold", "bold"), Plain(", "), Plain("under", "underline"), Plain(", "), Plain("code()", "code"), Plain(", "), Plain("marked", "highlight"), Plain(", H"), Plain("2", "subscript"), Plain("O, x"), Plain("2", "superscript"), Plain(" and a "), new Run { Text = "link", Href = "https://example.com/a?b=1" }, Plain(".")] },
            RenderTree.Heading(2, "Lists"),
            new() { Kind = "list", Items = [Entry("First bullet", new Block { Kind = "list", Items = [Entry("Nested bullet")] }), Entry("Second bullet")] },
            new() { Kind = "list", Ordered = true, Items = [Entry("Step one"), Entry("Step two", new Block { Kind = "list", Ordered = true, Items = [Entry("Sub-step")] })] },
            new() { Kind = "list", Items = [new ListItem { Checked = false, Blocks = [RenderTree.Paragraph("Open task")] }, new ListItem { Checked = true, Blocks = [RenderTree.Paragraph("Done task")] }] },
            new() { Kind = "list", Ordered = true, Start = 3, Items = [Entry("Third"), Entry("Fourth")] },
            RenderTree.Heading(3, "Quote and code"),
            RenderTree.Quote("A quoted line."),
            new() { Kind = "code", Text = "def greet(name):\n    return name" },
            new() { Kind = "rule" },
            new() { Kind = "table", Rows = [new Row { Header = true, Cells = [[Plain("Item")], [Plain("Qty")]], Aligns = [null, "right"] }, new Row { Cells = [[Plain("Tea")], [Plain("3")]], Aligns = [null, "right"] }] },
            RenderTree.Heading(4, "Heading four"),
            RenderTree.Heading(5, "Heading five"),
        };
        using (var word = new MemoryStream())
        {
            await ExportWriters.WriteAsync("docx", One(new ExportRecord { Id = "2", Title = "Word sample", Blocks = wordBlocks }), word, Limits, new ExportOptions { PageSize = "a5", Font = "serif", IncludeProperties = false }, TestContext.Current.CancellationToken);
            await File.WriteAllBytesAsync(Path.Combine(directory, "sample-a5.docx"), word.ToArray(), TestContext.Current.CancellationToken);
        }
        foreach (var (size, font) in new[] { ("a4", "sans"), ("a4", "serif"), ("6x9", "sans"), ("6x9", "serif") })
        {
            var options = new ExportOptions { PageSize = size, Font = font, MirrorMargins = size == "6x9", TableOfContents = size == "a4" && font == "serif", Margins = size == "6x9" ? "narrow" : "normal" };
            await File.WriteAllBytesAsync(Path.Combine(directory, $"sample-{size}-{font}.pdf"), await PdfAsync(options, record), TestContext.Current.CancellationToken);
        }
    }

    [Fact]
    public async Task A_note_whose_only_property_is_its_title_has_no_properties_section()
    {
        static Bundle Note(params (string Key, string Value)[] properties) => new()
        {
            Id = "1",
            Type = "note",
            Title = "Plain",
            Properties = new System.Text.Json.Nodes.JsonObject([.. properties.Select(property => KeyValuePair.Create<string, System.Text.Json.Nodes.JsonNode?>(property.Key, property.Value))]),
            Render = JsonDocument.Parse("{\"format\":\"nix-render\",\"version\":1,\"blocks\":[{\"kind\":\"paragraph\",\"runs\":[{\"text\":\"Body\"}]}]}").RootElement,
        };
        var titleOnly = await Projection.ProjectAsync(Note(("title", "Plain")), 1 << 20, null, true, TestContext.Current.CancellationToken);
        Assert.DoesNotContain(titleOnly.Blocks, block => block.Kind == "heading");
        var more = await Projection.ProjectAsync(Note(("title", "Plain"), ("status", "open")), 1 << 20, null, true, TestContext.Current.CancellationToken);
        Assert.Contains(more.Blocks, block => block.Kind == "heading" && RenderTree.Plain(block.Runs) == "Properties");
        var hidden = await Projection.ProjectAsync(Note(("title", "Plain"), ("status", "open")), 1 << 20, null, false, TestContext.Current.CancellationToken);
        Assert.DoesNotContain(hidden.Blocks, block => block.Kind == "heading");
    }

    [Fact]
    public async Task Table_column_alignment_reaches_the_pdf_docx_and_markdown()
    {
        Run Text(string value) => new() { Text = value };
        var table = new Block
        {
            Kind = "table",
            Rows =
            [
                new Row { Header = true, Cells = [[Text("Item")], [Text("Mid")], [Text("Total")]], Aligns = [null, "center", "right"] },
                new Row { Cells = [[Text("Tea")], [Text("x")], [Text("1.50")]], Aligns = [null, "center", "right"] },
                new Row { Cells = [[Text("Cake with a rather long name")], [Text("y")], [Text("12.00")]], Aligns = ["bogus", "center", "right"] },
            ],
        };
        var record = new ExportRecord { Id = "1", Title = "T", Blocks = [table] };

        using var markdown = new MemoryStream();
        await ExportWriters.WriteAsync("markdown", One(record), markdown, Limits, new ExportOptions(), TestContext.Current.CancellationToken);
        Assert.Contains("| --- | :---: | ---: |", Encoding.UTF8.GetString(markdown.ToArray()), StringComparison.Ordinal);

        using var docx = new MemoryStream();
        await ExportWriters.WriteAsync("docx", One(record), docx, Limits, new ExportOptions(), TestContext.Current.CancellationToken);
        var xml = Part(docx.ToArray(), "word/document.xml");
        Assert.Equal(6, System.Text.RegularExpressions.Regex.Matches(xml, "<w:jc w:val=\"center\"|<w:jc w:val=\"right\"").Count);

        using var pdf = PdfDocument.Open(await PdfAsync(new ExportOptions(), record));
        var words = pdf.GetPage(1).GetWords().ToList();
        var total = words.Single(word => word.Text == "12.00");
        var small = words.Single(word => word.Text == "1.50");
        Assert.Equal(total.BoundingBox.Right, small.BoundingBox.Right, 0.5);
        var header = words.Single(word => word.Text == "Total");
        Assert.Equal(total.BoundingBox.Right, header.BoundingBox.Right, 0.5);
    }

    [Fact]
    public async Task Emoji_draw_in_the_pdf_and_a_callout_tone_is_capitalised()
    {
        var callout = new Block { Kind = "callout", Tone = "warning", Blocks = [RenderTree.Paragraph("Launch 🚀 ✅ 😀 done 👍🏽 ❤️")] };
        Assert.False(ExportWriters.PdfTextRequiresSubstitution("🚀 ✅ 😀"));
        using var pdf = PdfDocument.Open(await PdfAsync(new ExportOptions(), new ExportRecord { Id = "1", Title = "E", Blocks = [callout] }));
        var page = pdf.GetPage(1);
        Assert.DoesNotContain("?", string.Concat(page.Letters.Select(letter => letter.Value)), StringComparison.Ordinal);
        Assert.Contains(page.Letters, letter => letter.FontName!.Contains("Emoji", StringComparison.Ordinal));
        Assert.Contains(page.GetWords(), word => word.Text == "Warning");
    }

    [Fact]
    public async Task Docx_lists_tables_rules_and_code_have_their_own_structure()
    {
        Run Text(string value, params string[] styles) => new() { Text = value, Styles = styles.Length == 0 ? null : styles };
        ListItem Item(string text, params Block[] more) => new() { Blocks = [RenderTree.Paragraph(text), .. more] };
        Block Bullets(params ListItem[] items) => new() { Kind = "list", Items = items };
        Block Numbers(int start, params ListItem[] items) => new() { Kind = "list", Ordered = true, Start = start, Items = items };
        var blocks = new List<Block>
        {
            Bullets(Item("First", Bullets(Item("Nested bullet"))), Item("Second")),
            Numbers(1, Item("Step one"), Item("Step two", Numbers(1, Item("Sub-step")))),
            new() { Kind = "list", Items = [new ListItem { Checked = false, Blocks = [RenderTree.Paragraph("Open task")] }, new ListItem { Checked = true, Blocks = [RenderTree.Paragraph("Done task")] }] },
            Numbers(3, Item("Third"), Item("Fourth")),
            RenderTree.Quote("A quoted line"),
            new() { Kind = "code", Text = "def greet(name):\n    return name" },
            new() { Kind = "paragraph", Runs = [Text("Use "), Text("code()", "code")] },
            new() { Kind = "rule" },
            new() { Kind = "table", Rows = [new Row { Header = true, Cells = [[Text("Name")], [Text("Value")]] }, new Row { Cells = [[Text("a")], [Text("1")]] }] },
        };
        using var output = new MemoryStream();
        await ExportWriters.WriteAsync("docx", One(new ExportRecord { Id = "1", Title = "S", Blocks = blocks }), output, Limits, new ExportOptions(), TestContext.Current.CancellationToken);
        System.Xml.Linq.XNamespace w = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
        var document = System.Xml.Linq.XDocument.Parse(Part(output.ToArray(), "word/document.xml"));
        var numbering = System.Xml.Linq.XDocument.Parse(Part(output.ToArray(), "word/numbering.xml"));

        // Each of the five counting lists is its own numbering instance; the task list uses none; the later ordered list restarts at 3.
        var instances = numbering.Descendants(w + "num").ToList();
        Assert.Equal(5, instances.Count);
        Assert.Equal(5, document.Descendants(w + "numId").Select(id => id.Attribute(w + "val")!.Value).Distinct().Count());
        Assert.Contains(instances, num => num.Descendants(w + "startOverride").Any(start => start.Attribute(w + "val")!.Value == "3"));
        var paragraphs = document.Descendants(w + "p").ToList();
        var tasks = paragraphs.Where(paragraph => paragraph.Value.StartsWith("☐ ", StringComparison.Ordinal) || paragraph.Value.StartsWith("☒ ", StringComparison.Ordinal)).ToList();
        Assert.Equal(2, tasks.Count);
        Assert.All(tasks, task => Assert.Empty(task.Descendants(w + "numPr")));

        // Code lines keep their indentation in the SourceCode style, inline code has its character style, quotes the Quote style.
        var code = paragraphs.Where(paragraph => paragraph.Descendants(w + "pStyle").Any(style => style.Attribute(w + "val")!.Value == "SourceCode")).ToList();
        Assert.Equal(["def greet(name):", "    return name"], code.Select(paragraph => paragraph.Value));
        Assert.Contains(document.Descendants(w + "rStyle"), style => style.Attribute(w + "val")!.Value == "VerbatimChar");
        Assert.Contains(document.Descendants(w + "pStyle"), style => style.Attribute(w + "val")!.Value == "Quote");
        var styles = Part(output.ToArray(), "word/styles.xml");
        Assert.Contains("w:styleId=\"VerbatimChar\"", styles, StringComparison.Ordinal);
        Assert.Contains("w:styleId=\"SourceCode\"", styles, StringComparison.Ordinal);

        // The rule is Word's horizontal line; the table is complete: grid, widths, header row and borders.
        Assert.Contains("o:hr=\"t\"", Part(output.ToArray(), "word/document.xml"), StringComparison.Ordinal);
        var table = Assert.Single(document.Descendants(w + "tbl"));
        Assert.Equal(2, table.Element(w + "tblGrid")!.Elements(w + "gridCol").Count());
        Assert.NotNull(table.Element(w + "tblPr")!.Element(w + "tblBorders"));
        Assert.NotNull(table.Elements(w + "tr").First().Element(w + "trPr")!.Element(w + "tblHeader"));
        Assert.All(table.Descendants(w + "tc"), cell => Assert.NotNull(cell.Element(w + "tcPr")!.Element(w + "tcW")));
    }

    private static string FixtureDirectory()
    {
        var directory = new DirectoryInfo(AppContext.BaseDirectory);
        while (directory is not null && !File.Exists(Path.Combine(directory.FullName, "Nix.slnx")))
        {
            directory = directory.Parent;
        }
        return Path.Combine(directory!.FullName, "fixtures");
    }

    private static string Part(byte[] zip, string name)
    {
        using var archive = new ZipArchive(new MemoryStream(zip), ZipArchiveMode.Read);
        using var reader = new StreamReader(archive.GetEntry(name)!.Open());
        return reader.ReadToEnd();
    }

    private static ExportRecord Doc(string title) => new() { Id = title, Title = title, Blocks = [RenderTree.Paragraph("Body")] };

    private static string Lorem(int words)
    {
        string[] vocabulary = ["quiet", "river", "carries", "small", "stones", "toward", "the", "wide", "estuary", "while", "gulls", "circle", "above", "slow", "water"];
        return string.Join(' ', Enumerable.Range(0, words).Select(n => vocabulary[(n * 7 + n / 5) % vocabulary.Length]));
    }

    private static async Task<byte[]> PdfAsync(ExportOptions options, params ExportRecord[] records)
    {
        using var output = new MemoryStream();
        await ExportWriters.WriteAsync("pdf", One(records), output, Limits, options, TestContext.Current.CancellationToken);
        if (Environment.GetEnvironmentVariable("NIX_PARITY_DUMP") is { Length: > 0 } directory)
        {
            await File.WriteAllBytesAsync(Path.Combine(directory, $"setup-{records[0].Title}-{options.PageSize}-{options.Font}.pdf"), output.ToArray(), TestContext.Current.CancellationToken);
        }
        return output.ToArray();
    }

    private static async IAsyncEnumerable<ExportRecord> One(params ExportRecord[] records)
    {
        foreach (var record in records)
        {
            await Task.Yield();
            yield return record;
        }
    }
}
