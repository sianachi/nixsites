using System.Diagnostics;
using System.Text;
using Nix.Workers.Import;
using static Nix.Tests.Workers.ImportFixtures;

namespace Nix.Tests.Workers;

/// <summary>Small hostile documents that used to expand or stall the importers.</summary>
public sealed class ImportLimitsTests
{
    private static CancellationToken Token => TestContext.Current.CancellationToken;

    // Work that took minutes before; generous so a loaded machine still passes.
    private static readonly TimeSpan Quickly = TimeSpan.FromSeconds(20);

    private static async Task<string> Refused(ImportSource source) =>
        (await Assert.ThrowsAsync<ImportPlanException>(() => ImportPlanner.ParseAsync(source, Limits, Token))).Message;

    private static async Task<string> Render(ImportSource source) =>
        (await ImportPlanner.ParseAsync(source, Limits, Token)).Items[0].Body!.Render!.Value.GetRawText();

    private static string Repeat(string value, int count) => new StringBuilder(value.Length * count).Insert(0, value, count).ToString();

    // One wide row, then many one-cell rows: few cells to read, millions once padded.
    public static TheoryData<string> WideTables() => ["html", "rtf", "odt"];

    private static ImportSource Table(string format, int wide, int narrow) => format switch
    {
        "html" => Source("a.html", format, Utf8("<table><tr>" + Repeat("<td>a", wide) + Repeat("<tr><td>b", narrow) + "</table>")),
        "rtf" => Source("a.rtf", format, Utf8(@"{\rtf1 \trowd " + Repeat(@"a\cell ", wide) + @"\row " + Repeat(@"\trowd b\cell \row ", narrow) + "}")),
        _ => Zip("a.odt", format, ("content.xml", Utf8(
            "<office:document-content xmlns:office=\"o\" xmlns:text=\"t\" xmlns:table=\"tb\"><office:body><office:text><table:table><table:table-row>"
            + Repeat("<table:table-cell/>", wide) + "</table:table-row>"
            + string.Concat(Enumerable.Range(0, narrow).Select(row => $"<table:table-row><table:table-cell><text:p>{row}</text:p></table:table-cell></table:table-row>"))
            + "</table:table></office:text></office:body></office:document-content>"))),
    };

    [Theory]
    [MemberData(nameof(WideTables))]
    public async Task Table_padding_counts_against_the_cell_cap(string format)
    {
        Assert.Contains("cells", await Refused(Table(format, 2_000, 2_000)), StringComparison.Ordinal);
        Assert.Contains("\"kind\":\"table\"", await Render(Table(format, 3, 2)), StringComparison.Ordinal);
    }

    [Theory]
    [InlineData("csv", ",")]
    [InlineData("tsv", "\t")]
    public async Task Delimited_text_counts_the_empty_cells_added_to_each_row(string format, string separator)
    {
        var data = Repeat("a" + separator, 99) + "b\n" + Repeat("c\n", 1_000);
        Assert.Contains("cells", await Refused(Source("a." + format, format, Utf8(data))), StringComparison.Ordinal);
    }

    [Fact]
    public async Task Separate_tables_share_the_padded_cell_limit()
    {
        var table = "<table><tr>" + Repeat("<td>a", 300) + Repeat("<tr><td>b", 200) + "</table>";
        Assert.Contains("cells", await Refused(Source("a.html", "html", Utf8(table + table))), StringComparison.Ordinal);
    }

    [Fact]
    public async Task Rendering_and_encoding_honor_the_configured_byte_budget()
    {
        var source = Docx(3, 400);
        var error = await Assert.ThrowsAsync<ImportPlanException>(() =>
            ImportPlanner.ParseAsync(source, Limits with { MaxPlanBytes = 1_000 }, Token));
        Assert.Equal(ImportPlanException.SourceInvalid, error.Code);
        Assert.Contains("byte limit", error.Message, StringComparison.Ordinal);

        var plan = await ImportPlanner.ParseAsync(source, Limits, Token);
        var (bytes, digest) = ImportPlanner.Encode(plan, Limits.MaxPlanBytes);
        Assert.Equal(digest, ImportPlanner.Encode(plan, bytes.Length).Sha256Hex);
        Assert.Equal(ImportPlanException.PlanInvalid, Assert.Throws<ImportPlanException>(() => ImportPlanner.Encode(plan, bytes.Length - 1)).Code);
    }

    [Fact]
    public async Task Epub_chapters_share_the_rendered_byte_budget()
    {
        var source = Zip("a.epub", "epub",
            ("META-INF/container.xml", Utf8("<container><rootfiles><rootfile full-path=\"content.opf\"/></rootfiles></container>")),
            ("content.opf", Utf8("<package><manifest><item id=\"c\" href=\"c.xhtml\" media-type=\"application/xhtml+xml\"/></manifest><spine>"
                + Repeat("<itemref idref=\"c\"/>", 10) + "</spine></package>")),
            ("c.xhtml", Utf8("<p>A</p>")));
        var error = await Assert.ThrowsAsync<ImportPlanException>(() =>
            ImportPlanner.ParseAsync(source, Limits with { MaxPlanBytes = 500 }, Token));
        Assert.Contains("byte limit", error.Message, StringComparison.Ordinal);
    }

    [Fact]
    public async Task Rtf_cells_past_the_cap_are_dropped_with_a_loss()
    {
        var rtf = @"{\rtf1 " + Repeat(@"\trowd " + Repeat(@"\cell ", 7) + @"\row ", 15_000) + "}";

        var plan = await ImportPlanner.ParseAsync(Source("a.rtf", "rtf", Utf8(rtf)), Limits, Token);

        Assert.Contains(plan.Loss, entry => entry.Contains("cells", StringComparison.Ordinal));
    }

    private static ImportSource Docx(int references, int noteLength)
    {
        var note = string.Concat(Enumerable.Range(0, noteLength / 8).Select(word => $"w{word:D6} "));
        return Zip("a.docx", "docx",
            ("word/document.xml", Utf8("<w:document xmlns:w=\"w\"><w:body><w:p>" + string.Concat(Enumerable.Range(0, references).Select(i => $"<w:r n=\"{i}\"><w:footnoteReference w:id=\"1\"/></w:r>")) + "</w:p></w:body></w:document>")),
            ("word/footnotes.xml", Utf8($"<w:footnotes xmlns:w=\"w\"><w:footnote w:id=\"1\"><w:p><w:r><w:t>{note}</w:t></w:r></w:p></w:footnote></w:footnotes>")));
    }

    [Fact]
    public async Task A_footnote_repeated_past_the_plan_limit_is_refused()
    {
        Assert.Contains("byte limit", await Refused(Docx(5_000, 100_000)), StringComparison.Ordinal);
        Assert.Contains("w000001", await Render(Docx(2, 80)), StringComparison.Ordinal);
    }

    [Fact]
    public async Task Html_with_very_many_text_nodes_in_one_run_finishes()
    {
        var clock = Stopwatch.StartNew();

        var render = await Render(Source("a.html", "html", Utf8("<p>" + Repeat("word <!---->", 200_000) + "a<br>b</p>")));

        Assert.True(clock.Elapsed < Quickly, clock.Elapsed.ToString());
        Assert.Contains(Repeat("word ", 100), render, StringComparison.Ordinal);
    }

    [Fact]
    public async Task Epub_parses_one_navigation_document_however_many_items_name_it()
    {
        var items = string.Concat(Enumerable.Range(0, 5_000).Select(i => $"<item id=\"n{i}\" href=\"nav.xhtml\" properties=\"nav\" media-type=\"text/plain\"/>"));
        var source = Zip("a.epub", "epub",
            ("META-INF/container.xml", Utf8("<container xmlns=\"c\"><rootfiles><rootfile full-path=\"content.opf\"/></rootfiles></container>")),
            ("content.opf", Utf8("<package xmlns=\"p\"><manifest><item id=\"c1\" href=\"c1.xhtml\" media-type=\"application/xhtml+xml\"/>" + items + "</manifest><spine><itemref idref=\"c1\"/></spine></package>")),
            ("c1.xhtml", Utf8("<p>Hello</p>")),
            ("nav.xhtml", Utf8("<nav><a href=\"c1.xhtml\">Opening</a>" + string.Concat(Enumerable.Range(0, 3_000).Select(i => $"<i>{i}</i>")) + "</nav>")));
        var clock = Stopwatch.StartNew();

        var plan = await ImportPlanner.ParseAsync(source, Limits, Token);

        Assert.True(clock.Elapsed < Quickly, clock.Elapsed.ToString());
        Assert.Contains(plan.Items, item => item.Title == "Opening");
    }

    [Fact]
    public async Task Json_that_indentation_would_multiply_is_kept_as_written()
    {
        var json = Repeat("[", 50) + "1" + Repeat(",1", 500_000) + Repeat("]", 50);

        var render = await Render(Source("a.json", "json", Utf8(json)));

        Assert.Contains(json, render, StringComparison.Ordinal);
    }
}
