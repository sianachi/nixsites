using System.Text;
using System.Text.Json;
using Nix.Workers.Import;
using Nix.Workers.Render;
using static Nix.Tests.Workers.ImportFixtures;

namespace Nix.Tests.Workers;

/// <summary>The HTML, RTF, ODT, EPUB, CSV/TSV, JSON, notebook and OPML importers, and the DOCX fidelity fixes.</summary>
public sealed class ImportFormatsTests
{
    private static CancellationToken Token => TestContext.Current.CancellationToken;

    private static async Task<(ImportPlan Plan, string Render)> Parse(ImportSource source, ImportPlanLimits? limits = null)
    {
        var plan = await ImportPlanner.ParseAsync(source, limits ?? Limits, Token);
        var render = plan.Items[0].Body!.Render is { } element ? element.GetRawText() : string.Empty;
        foreach (var item in plan.Items.Where(item => item.Body?.Render is not null))
        {
            var body = item.Body!.Render!.Value.GetRawText();
            RenderTree.Decode(Encoding.UTF8.GetBytes(body));
            EditorRules(body);
        }
        return (plan, render);
    }

    /// <summary>
    /// What Collab needs of a tree before it can build a document: a known block kind, levels 1 to 6, arrays where arrays
    /// belong, only known run styles, and the editor's mark rules (code stands alone and takes no link, superscript and subscript exclude each other).
    /// </summary>
    private static void EditorRules(string render)
    {
        using var document = JsonDocument.Parse(render);
        Blocks(document.RootElement.GetProperty("blocks"));

        static void Blocks(JsonElement blocks)
        {
            Assert.Equal(JsonValueKind.Array, blocks.ValueKind);
            foreach (var block in blocks.EnumerateArray())
            {
                var kind = block.GetProperty("kind").GetString();
                Assert.Contains(kind, (string[])["paragraph", "heading", "quote", "callout", "code", "rule", "pageBreak", "image", "list", "table", "details"]);
                if (kind == "heading")
                {
                    Assert.InRange(block.GetProperty("level").GetInt32(), 1, 6);
                }
                if (block.TryGetProperty("runs", out var runs))
                {
                    Runs(runs);
                }
                if (block.TryGetProperty("blocks", out var inner))
                {
                    Blocks(inner);
                }
                if (block.TryGetProperty("items", out var items))
                {
                    foreach (var item in items.EnumerateArray())
                    {
                        Blocks(item.GetProperty("blocks"));
                    }
                }
                if (block.TryGetProperty("rows", out var rows))
                {
                    foreach (var cell in rows.EnumerateArray().SelectMany(row => row.GetProperty("cells").EnumerateArray()))
                    {
                        Runs(cell);
                    }
                }
            }
        }

        static void Runs(JsonElement runs)
        {
            Assert.Equal(JsonValueKind.Array, runs.ValueKind);
            foreach (var run in runs.EnumerateArray())
            {
                var styles = run.TryGetProperty("styles", out var list) ? list.EnumerateArray().Select(style => style.GetString()!).ToList() : [];
                Assert.All(styles, style => Assert.Contains(style, (string[])["bold", "italic", "underline", "strike", "code", "highlight", "superscript", "subscript"]));
                if (styles.Contains("code"))
                {
                    Assert.Single(styles);
                    Assert.False(run.TryGetProperty("href", out _));
                }
                Assert.False(styles.Contains("superscript") && styles.Contains("subscript"));
            }
        }
    }

    private static string? Corpus(string name)
    {
        var directory = Environment.GetEnvironmentVariable("NIX_IMPORT_CORPUS");
        if (string.IsNullOrEmpty(directory))
        {
            return null;
        }
        var path = Path.Combine(directory, name);
        return File.Exists(path) ? path : null;
    }

    private static async Task<ImportPlanException> Refused(ImportSource source, ImportPlanLimits? limits = null) =>
        await Assert.ThrowsAsync<ImportPlanException>(() => ImportPlanner.ParseAsync(source, limits ?? Limits, Token));

    private static string DataPng() => "data:image/png;base64," + Convert.ToBase64String(Png(8, 6));

    // ---- HTML ----

    [Fact]
    public async Task Html_keeps_structure_styles_and_safe_links()
    {
        const string html = """
            <html><head><title>T</title></head><body>
            <h1>One</h1><h4>Four</h4><h6>Six</h6>
            <p>A <b>bold</b>, <em>it</em>, <u>un</u>, <s>st</s>, <code>co</code>, <mark>hi</mark>, x<sup>2</sup>, H<sub>2</sub>O
            <a href="https://example.test/a">ok</a> <a href="javascript:alert(1)">bad</a><br>next</p>
            <ul><li>a<ul><li>nested</li></ul></li><li><input type="checkbox" checked> done</li><li><input type="checkbox"> open</li></ul>
            <ol start="3"><li>three</li><li>four</li></ol>
            <blockquote><p>quoted</p></blockquote>
            <pre><code class="language-python">print(1)
            </code></pre><hr>
            <table><tr><th>H1</th><th>H2</th></tr><tr><td>a<td>b</table>
            </body></html>
            """;

        var (plan, render) = await Parse(Source("a.html", "html", Utf8(html)));

        Assert.Equal("html", plan.Format);
        Assert.Equal("original", plan.Items[1].SourceId);
        foreach (var expected in (string[])["\"level\":1", "\"level\":4", "\"level\":6", "\"bold\"", "\"italic\"", "\"underline\"", "\"strike\"", "\"code\"", "\"highlight\"", "\"superscript\"", "\"subscript\"",
            "\"href\":\"https://example.test/a\"", "\"kind\":\"quote\"", "\"language\":\"python\"", "\"kind\":\"rule\"", "\"kind\":\"table\"", "\"start\":3", "\"checked\":true", "\"checked\":false", "nested"])
        {
            Assert.Contains(expected, render, StringComparison.Ordinal);
        }
        Assert.DoesNotContain("javascript", render, StringComparison.Ordinal);
        Assert.Contains("\"header\":true", render, StringComparison.Ordinal);
    }

    [Fact]
    public async Task Html_drops_scripts_frames_forms_and_event_attributes()
    {
        const string html = """
            <p onclick="steal()" style="x">Hello</p><script>alert('s')</script><style>p{}</style><iframe src="https://evil.test">frame text</iframe>
            <object data="x">obj</object><form><input value="secret"></form><svg><text>vector</text></svg><!-- hidden comment --><p>World</p>
            """;

        var (plan, render) = await Parse(Source("a.html", "html", Utf8(html)));

        foreach (var banned in (string[])["alert", "steal", "frame text", "obj", "secret", "vector", "hidden", "evil.test", "onclick"])
        {
            Assert.DoesNotContain(banned, render, StringComparison.Ordinal);
        }
        Assert.Contains("Hello", render, StringComparison.Ordinal);
        Assert.Contains("World", render, StringComparison.Ordinal);
        Assert.NotEmpty(plan.Loss);
    }

    [Fact]
    public async Task Html_remote_images_are_not_fetched_and_data_images_become_files()
    {
        var html = $"""<p><img src="https://example.test/p.png" alt="remote"><img src="pic.png" alt="relative"><img src="{DataPng()}" alt="inline"></p>""";
        var source = Source("a.html", "html", Utf8(html));

        var (plan, render) = await Parse(source);

        Assert.Equal(3, plan.Items.Count);
        var asset = plan.Items[2].File!;
        Assert.Equal("asset", asset.SourceKind);
        Assert.Equal("inline/0001", asset.AssetPath);
        Assert.Contains("remote", render, StringComparison.Ordinal);
        Assert.DoesNotContain("example.test", render, StringComparison.Ordinal);
        Assert.Contains(plan.Loss, entry => entry.Contains("not imported", StringComparison.Ordinal));
        using var reader = AssetReader.Open(source, asset.AssetPath!, Limits);
        using var copy = new MemoryStream();
        await reader.Body.CopyToAsync(copy, Token);
        Assert.Equal(Png(8, 6), copy.ToArray());
    }

    [Fact]
    public async Task Html_nested_too_deep_is_refused()
    {
        var error = await Refused(Source("deep.html", "html", Utf8(string.Concat(Enumerable.Repeat("<div>", 5000)))));
        Assert.Contains("nesting", error.Message, StringComparison.Ordinal);
    }

    [Fact]
    public async Task Html_binary_input_is_refused()
    {
        await Refused(Source("bin.html", "html", [(byte)'<', 0, 1, 2]));
    }

    // ---- RTF ----

    [Fact]
    public async Task Rtf_reads_text_styles_unicode_and_headings()
    {
        var rtf = @"{\rtf1\ansi\ansicpg1252{\fonttbl{\f0 Arial;}}{\info{\title hidden}}\pard\outlinelevel0 Title\par\pard Plain \b bold\b0  \i it\i0  caf\'e9 " + "\\u8364" + @"?\uc1 \u916? end\par{\pict\jpegblip 00ff}{\field{\*\fldinst{HYPERLINK ""https://example.test/x""}}{\fldrslt link}}\par}";

        var (plan, render) = await Parse(Source("a.rtf", "rtf", Utf8(rtf)));

        Assert.Equal("rtf", plan.Format);
        foreach (var expected in (string[])["\"kind\":\"heading\"", "\"bold\"", "\"italic\"", "café", "€", "Δ", "\"href\":\"https://example.test/x\""])
        {
            Assert.True(render.Contains(expected, StringComparison.Ordinal), expected + " in " + render);
        }
        Assert.DoesNotContain("hidden", render, StringComparison.Ordinal);
        Assert.DoesNotContain("00ff", render, StringComparison.Ordinal);
        Assert.Contains(plan.Loss, entry => entry.Contains("pictures", StringComparison.Ordinal));
    }

    [Fact]
    public async Task Rtf_group_nesting_and_signature_are_checked()
    {
        var deep = "{\\rtf1" + string.Concat(Enumerable.Repeat("{", 5000)) + "x";
        Assert.Contains("nesting", (await Refused(Source("deep.rtf", "rtf", Utf8(deep)))).Message, StringComparison.Ordinal);
        await Refused(Source("not.rtf", "rtf", Utf8("plain text")));
    }

    // ---- ODT ----

    private const string OdtDocument = """
        <office:document-content xmlns:office="o" xmlns:text="t" xmlns:style="s" xmlns:fo="f" xmlns:table="tb" xmlns:xlink="x" xmlns:draw="d">
        <office:automatic-styles>
          <style:style style:name="B"><style:text-properties fo:font-weight="bold"/></style:style>
          <style:style style:name="Sup"><style:text-properties style:text-position="super 58%"/></style:style>
          <text:list-style style:name="Num"><text:list-level-style-number text:level="1"/></text:list-style>
        </office:automatic-styles>
        <office:body><office:text>
          <text:h text:outline-level="2">Heading</text:h>
          <text:p>Plain <text:span text:style-name="B">bold</text:span> x<text:span text:style-name="Sup">2</text:span> <text:a xlink:href="https://example.test/l">link</text:a><text:line-break/>next</text:p>
          <text:list text:style-name="Num"><text:list-item><text:p>one</text:p><text:list><text:list-item><text:p>inner</text:p></text:list-item></text:list></text:list-item></text:list>
          <table:table><table:table-row><table:table-cell><text:p>c1</text:p></table:table-cell><table:table-cell><text:p>c2</text:p></table:table-cell></table:table-row></table:table>
          <text:p><draw:frame draw:name="pic"><draw:image xlink:href="Pictures/p.png"/></draw:frame></text:p>
        </office:text></office:body></office:document-content>
        """;

    [Fact]
    public async Task Odt_reads_structure_and_images()
    {
        var source = Zip("a.odt", "odt", ("mimetype", Utf8("application/vnd.oasis.opendocument.text")), ("content.xml", Utf8(OdtDocument)), ("Pictures/p.png", Png(4, 4)));

        var (plan, render) = await Parse(source);

        Assert.Equal(3, plan.Items.Count);
        Assert.Equal("Pictures/p.png", plan.Items[2].File!.AssetPath);
        foreach (var expected in (string[])["\"kind\":\"heading\"", "\"bold\"", "\"superscript\"", "https://example.test/l", "\"ordered\":true", "inner", "\"kind\":\"table\"", "nix-file:asset-0001"])
        {
            Assert.Contains(expected, render, StringComparison.Ordinal);
        }
    }

    [Fact]
    public async Task Odt_refuses_entities_traversal_and_bombs()
    {
        var entity = Zip("e.odt", "odt", ("content.xml", Utf8("""<!DOCTYPE x [<!ENTITY e "bad">]><office:document-content xmlns:office="o"/>""")));
        Assert.Contains("XML", (await Refused(entity)).Message, StringComparison.Ordinal);
        await Refused(Zip("t.odt", "odt", ("../content.xml", Utf8(OdtDocument))));
        await Refused(Zip("b.odt", "odt", ("content.xml", Utf8(new string('a', 256 * 1024)))));
        await Refused(Source("n.odt", "odt", Utf8("not a zip")));
    }

    // ---- EPUB ----

    private static ImportSource Epub(params (string Name, byte[] Body)[] extra) => Zip("a.epub", "epub",
    [
        ("mimetype", Utf8("application/epub+zip")),
        ("META-INF/container.xml", Utf8("""<container xmlns="c"><rootfiles><rootfile full-path="OEBPS/content.opf"/></rootfiles></container>""")),
        ("OEBPS/content.opf", Utf8("""
            <package xmlns="p" xmlns:dc="d"><metadata><dc:title>The Book</dc:title></metadata>
            <manifest><item id="c1" href="c1.xhtml" media-type="application/xhtml+xml"/><item id="c2" href="text/c2.xhtml" media-type="application/xhtml+xml"/></manifest>
            <spine><itemref idref="c1"/><itemref idref="c2"/></spine></package>
            """)),
        ("OEBPS/c1.xhtml", Utf8("""<html><body><h1>First</h1><p>Hello <img src="img/a.png" alt="a"/></p><img src="../../outside.png"/></body></html>""")),
        ("OEBPS/text/c2.xhtml", Utf8("""<html><head><title>Second title</title></head><body><p>Two</p></body></html>""")),
        ("OEBPS/img/a.png", Png(4, 4)),
        .. extra,
    ]);

    [Fact]
    public async Task Epub_makes_a_note_per_spine_document()
    {
        var plan = await ImportPlanner.ParseAsync(Epub(), Limits, Token);

        Assert.Equal("The Book", plan.Items[0].Title);
        Assert.Equal("First|Second title", string.Join('|', plan.Items.Where(item => item.SourceId.StartsWith("chapter", StringComparison.Ordinal)).Select(item => item.Title)));
        Assert.Contains(plan.Items, item => item.File?.AssetPath == "OEBPS/img/a.png");
        Assert.Contains(plan.Loss, entry => entry.Contains("not imported", StringComparison.Ordinal));
    }

    // Two random bits per byte: under the 100:1 ratio limit, and not an image.
    private static byte[] LowEntropy(int length)
    {
        var body = new byte[length];
        var state = 2463534242u;
        for (var i = 0; i < body.Length; i++)
        {
            state ^= state << 13;
            state ^= state >> 17;
            state ^= state << 5;
            body[i] = (byte)(state >> 24 & 3);
        }
        return body;
    }

    [Fact]
    public async Task Epub_reads_an_unusable_image_once_however_often_it_is_referenced()
    {
        var page = Utf8("<html><body>" + string.Concat(Enumerable.Range(0, 3000).Select(i => $"<img src=\"img/big.bin\" alt=\"{i * 7919}\"/>")) + "<p>text</p></body></html>");
        var source = Zip("a.epub", "epub",
            ("META-INF/container.xml", Utf8("""<container xmlns="c"><rootfiles><rootfile full-path="content.opf"/></rootfiles></container>""")),
            ("content.opf", Utf8("""<package xmlns="p"><manifest><item id="c" href="c.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="c"/></spine></package>""")),
            ("c.xhtml", page),
            ("img/big.bin", LowEntropy(8 << 20)));
        var timer = System.Diagnostics.Stopwatch.StartNew();

        var plan = await ImportPlanner.ParseAsync(source, Limits, Token);

        Assert.NotEmpty(plan.Items);
        Assert.True(timer.Elapsed < TimeSpan.FromSeconds(5), $"took {timer.Elapsed}");
    }

    [Fact]
    public async Task Epub_with_drm_is_refused_but_font_obfuscation_is_fine()
    {
        const string drm = """<encryption xmlns="e" xmlns:enc="x"><enc:EncryptedData><enc:EncryptionMethod Algorithm="http://www.w3.org/2001/04/xmlenc#aes128-cbc"/></enc:EncryptedData></encryption>""";
        const string fonts = """<encryption xmlns="e" xmlns:enc="x"><enc:EncryptedData><enc:EncryptionMethod Algorithm="http://www.idpf.org/2008/embedding"/></enc:EncryptedData></encryption>""";
        Assert.Contains("DRM", (await Refused(Epub(("META-INF/encryption.xml", Utf8(drm))))).Message, StringComparison.Ordinal);
        Assert.NotEmpty((await ImportPlanner.ParseAsync(Epub(("META-INF/encryption.xml", Utf8(fonts))), Limits, Token)).Items);
    }

    // ---- CSV, TSV, JSON, notebooks, OPML, legacy ----

    [Fact]
    public async Task Csv_reads_quoted_fields_and_marks_the_header()
    {
        var (plan, render) = await Parse(Source("a.csv", "csv", Utf8("name,note\r\n\"Smith, J\",\"say \"\"hi\"\"\nthere\"\r\nx\r\n")));

        Assert.Equal("csv", plan.Format);
        Assert.Contains("Smith, J", render, StringComparison.Ordinal);
        Assert.Contains("say \\u0022hi\\u0022", render.Replace("\"hi\"", "\\u0022hi\\u0022", StringComparison.Ordinal), StringComparison.Ordinal);
        Assert.Contains("\"header\":true", render, StringComparison.Ordinal);
        Assert.Equal(3, RenderTree.Decode(Encoding.UTF8.GetBytes(render)).Blocks[0].RowsOrEmpty.Count);
    }

    [Fact]
    public async Task Tsv_and_oversized_csv_are_read_within_bounds()
    {
        var (_, tsv) = await Parse(Source("a.tsv", "tsv", Utf8("a\tb\n1\t2\n")));
        Assert.Contains("\"kind\":\"table\"", tsv, StringComparison.Ordinal);

        var many = string.Concat(Enumerable.Range(0, 6000).Select(index => $"{index},x\n"));
        var (plan, render) = await Parse(Source("big.csv", "csv", Utf8(many)));
        Assert.Contains(plan.Loss, entry => entry.Contains("Rows beyond", StringComparison.Ordinal));
        Assert.True(RenderTree.Decode(Encoding.UTF8.GetBytes(render)).Blocks[0].RowsOrEmpty.Count <= 5000);
    }

    [Fact]
    public async Task Csv_with_many_columns_reports_the_loss_once_and_stops_early()
    {
        var wide = await ImportPlanner.ParseAsync(Source("wide.csv", "csv", Utf8("a" + new string(',', 99_000) + "\n")), Limits, Token);
        Assert.Single(wide.Loss, entry => entry.StartsWith("Columns beyond", StringComparison.Ordinal));

        var clock = System.Diagnostics.Stopwatch.StartNew();
        try
        {
            var plan = await ImportPlanner.ParseAsync(Source("commas.csv", "csv", Utf8(new string(',', 6_000_000))), Limits, Token);
            Assert.True(plan.Loss.Count <= 2);
        }
        catch (ImportPlanException)
        {
            // refused at the cell cap is fine; only time and memory matter here
        }
        Assert.True(clock.Elapsed < TimeSpan.FromSeconds(10), $"took {clock.Elapsed}");
    }

    [Fact]
    public async Task Long_unbroken_rtf_and_stray_angle_brackets_import_in_linear_time()
    {
        var clock = System.Diagnostics.Stopwatch.StartNew();
        var rtf = await ImportPlanner.ParseAsync(Source("long.rtf", "rtf", Utf8(@"{\rtf1\ansi " + new string('a', 8_000_000) + "}")), Limits, Token);
        Assert.NotEmpty(rtf.Items);
        Assert.True(clock.Elapsed < TimeSpan.FromSeconds(10), $"rtf took {clock.Elapsed}");

        clock.Restart();
        try
        {
            await ImportPlanner.ParseAsync(Source("stray.html", "html", Utf8(string.Concat(Enumerable.Repeat("<1", 4_000_000)))), Limits, Token);
        }
        catch (ImportPlanException)
        {
            // refused at the node limit is fine
        }
        Assert.True(clock.Elapsed < TimeSpan.FromSeconds(10), $"html took {clock.Elapsed}");
    }

    [Fact]
    public async Task Json_is_pretty_printed_in_a_code_block_or_kept_raw()
    {
        var (_, good) = await Parse(Source("a.json", "json", Utf8("""{"a":[1,2],"b":"é"}""")));
        Assert.Contains("\"language\":\"json\"", good, StringComparison.Ordinal);
        Assert.Contains("\\n  ", good, StringComparison.Ordinal);

        var (plan, _) = await Parse(Source("b.json", "json", Utf8("{broken")));
        Assert.NotEmpty(plan.Loss);
    }

    [Fact]
    public async Task Notebook_becomes_markdown_with_code_outputs_and_image_files()
    {
        var notebook = Json(new
        {
            nbformat = 4,
            metadata = new { language_info = new { name = "python" } },
            cells = new object[]
            {
                new { cell_type = "markdown", source = "# Title\ntext" },
                new { cell_type = "code", source = "print(1)", outputs = new object[]
                {
                    new { output_type = "stream", name = "stdout", text = "1\n" },
                    new { output_type = "display_data", data = new Dictionary<string, object> { ["image/png"] = Convert.ToBase64String(Png(4, 4)), ["text/plain"] = "<img>" } },
                } },
            },
        });
        var source = Source("a.ipynb", "ipynb", notebook);

        var plan = await ImportPlanner.ParseAsync(source, Limits, Token);

        Assert.Equal("markdown", plan.Items[0].Body!.Encoding);
        var text = plan.Items[0].Body!.Text!;
        Assert.Contains("# Title", text, StringComparison.Ordinal);
        Assert.Contains("```python\nprint(1)\n```", text, StringComparison.Ordinal);
        Assert.Equal("inline/0001", plan.Items[2].File!.AssetPath);
        using var reader = AssetReader.Open(source, "inline/0001", Limits);
        Assert.Equal(Png(4, 4).Length, reader.Size);
        await Refused(Source("bad.ipynb", "ipynb", Utf8("""{"worksheets":[]}""")));
    }

    [Fact]
    public async Task Opml_becomes_a_nested_list_and_refuses_entities()
    {
        var (plan, render) = await Parse(Source("a.opml", "opml", Utf8("""<opml version="2.0"><head><title>My outline</title></head><body><outline text="One"><outline text="Two" url="https://example.test/"/></outline></body></opml>""")));

        Assert.Equal("My outline", plan.Items[0].Title);
        Assert.Contains("Two", render, StringComparison.Ordinal);
        Assert.Contains("https://example.test/", render, StringComparison.Ordinal);
        await Refused(Source("x.opml", "opml", Utf8("""<!DOCTYPE opml [<!ENTITY e "bad">]><opml><body><outline text="&e;"/></body></opml>""")));
    }

    [Theory]
    [InlineData("doc")]
    [InlineData("pages")]
    [InlineData("wps")]
    public async Task Legacy_binary_formats_are_refused_with_a_hint(string format)
    {
        var error = await Refused(Source("x." + format, format, [0xd0, 0xcf]));
        Assert.Equal(ImportPlanException.FormatUnsupported, error.Code);
        Assert.Contains("DOCX", error.Message, StringComparison.Ordinal);
    }

    // ---- DOCX fidelity ----

    [Fact]
    public async Task Docx_keeps_list_levels_numbering_tasks_quotes_code_marks_rules_and_notes()
    {
        const string document = """
            <w:document xmlns:w="w" xmlns:v="v" xmlns:o="o"><w:body>
              <w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr><w:r><w:t>top</w:t></w:r></w:p>
              <w:p><w:pPr><w:numPr><w:ilvl w:val="1"/><w:numId w:val="1"/></w:numPr></w:pPr><w:r><w:t>nested</w:t></w:r></w:p>
              <w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="2"/></w:numPr></w:pPr><w:r><w:t>five</w:t></w:r></w:p>
              <w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="2"/></w:numPr></w:pPr><w:r><w:t>six</w:t></w:r></w:p>
              <w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="3"/></w:numPr></w:pPr><w:r><w:t>open</w:t></w:r></w:p>
              <w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="4"/></w:numPr></w:pPr><w:r><w:t>done</w:t></w:r></w:p>
              <w:p><w:pPr><w:pStyle w:val="BlockText"/></w:pPr><w:r><w:t>quoted</w:t></w:r></w:p>
              <w:p><w:pPr><w:pStyle w:val="SourceCode"/></w:pPr><w:r><w:t>line one</w:t></w:r><w:r><w:br/></w:r><w:r><w:t>line two</w:t></w:r></w:p>
              <w:p><w:r><w:t>use </w:t></w:r><w:r><w:rPr><w:rStyle w:val="VerbatimChar"/></w:rPr><w:t>x()</w:t></w:r><w:r><w:rPr><w:highlight w:val="yellow"/></w:rPr><w:t>hi</w:t></w:r><w:r><w:rPr><w:vertAlign w:val="superscript"/><w:u w:val="single"/></w:rPr><w:t>2</w:t></w:r><w:r><w:rPr><w:b w:val="0"/></w:rPr><w:t>plain</w:t></w:r><w:r><w:footnoteReference w:id="10"/></w:r></w:p>
              <w:p><w:r><w:pict><v:rect o:hr="t"/></w:pict></w:r></w:p>
              <w:p><w:pPr><w:pStyle w:val="Heading5"/></w:pPr><w:r><w:t>H5</w:t></w:r></w:p>
            </w:body></w:document>
            """;
        const string numbering = """
            <w:numbering xmlns:w="w">
              <w:abstractNum w:abstractNumId="1"><w:lvl w:ilvl="0"><w:numFmt w:val="bullet"/></w:lvl><w:lvl w:ilvl="1"><w:numFmt w:val="bullet"/></w:lvl></w:abstractNum>
              <w:abstractNum w:abstractNumId="2"><w:lvl w:ilvl="0"><w:start w:val="5"/><w:numFmt w:val="decimal"/></w:lvl></w:abstractNum>
              <w:abstractNum w:abstractNumId="3"><w:lvl w:ilvl="0"><w:numFmt w:val="bullet"/><w:lvlText w:val="☐"/></w:lvl></w:abstractNum>
              <w:abstractNum w:abstractNumId="4"><w:lvl w:ilvl="0"><w:numFmt w:val="bullet"/><w:lvlText w:val="☒"/></w:lvl></w:abstractNum>
              <w:num w:numId="1"><w:abstractNumId w:val="1"/></w:num><w:num w:numId="2"><w:abstractNumId w:val="2"/></w:num>
              <w:num w:numId="3"><w:abstractNumId w:val="3"/></w:num><w:num w:numId="4"><w:abstractNumId w:val="4"/></w:num>
            </w:numbering>
            """;
        const string footnotes = """<w:footnotes xmlns:w="w"><w:footnote w:type="separator" w:id="-1"><w:p><w:r><w:t>sep</w:t></w:r></w:p></w:footnote><w:footnote w:id="10"><w:p><w:r><w:t>The note.</w:t></w:r></w:p></w:footnote></w:footnotes>""";
        const string styles = """<w:styles xmlns:w="w"><w:style w:styleId="BlockText"><w:name w:val="Block Text"/></w:style></w:styles>""";
        var source = Zip("a.docx", "docx", ("word/document.xml", Utf8(document)), ("word/numbering.xml", Utf8(numbering)), ("word/footnotes.xml", Utf8(footnotes)), ("word/styles.xml", Utf8(styles)));

        var (plan, render) = await Parse(source);
        var tree = RenderTree.Decode(Encoding.UTF8.GetBytes(render)).Blocks;

        Assert.Equal("list", tree[0].Kind);
        Assert.Single(tree[0].ItemsOrEmpty);
        Assert.Equal("list", tree[0].ItemsOrEmpty[0].Blocks[1].Kind);
        Assert.Equal(5, tree[1].Start);
        Assert.Equal(2, tree[1].ItemsOrEmpty.Count);
        var tasks = tree[2].ItemsOrEmpty;
        Assert.Equal("False,True", string.Join(',', tasks.Select(item => item.Checked == true)));
        Assert.Equal("quote", tree[3].Kind);
        Assert.Equal("code", tree[4].Kind);
        Assert.Equal("line one\nline two", tree[4].Text);
        Assert.Contains("\"code\"", render, StringComparison.Ordinal);
        Assert.Contains("\"highlight\"", render, StringComparison.Ordinal);
        Assert.Contains("\"superscript\"", render, StringComparison.Ordinal);
        Assert.Contains("\"kind\":\"rule\"", render, StringComparison.Ordinal);
        Assert.Contains("\"kind\":\"heading\"", render, StringComparison.Ordinal);
        Assert.Contains("The note.", render, StringComparison.Ordinal);
        Assert.Contains("[1]", render, StringComparison.Ordinal);
        Assert.Contains(plan.Loss, entry => entry.Contains("footnotes", StringComparison.Ordinal));
    }

    [Fact]
    public async Task Docx_checkbox_controls_and_glyph_text_make_task_items()
    {
        const string document = """
            <w:document xmlns:w="w" xmlns:w14="w14"><w:body>
              <w:p><w:sdt><w:sdtPr><w14:checkbox><w14:checked w14:val="1"/></w14:checkbox></w:sdtPr><w:sdtContent><w:r><w:t>☒</w:t></w:r></w:sdtContent></w:sdt><w:r><w:t> ticked</w:t></w:r></w:p>
              <w:p><w:r><w:t>☐ glyph open</w:t></w:r></w:p>
            </w:body></w:document>
            """;

        var (_, render) = await Parse(Zip("a.docx", "docx", ("word/document.xml", Utf8(document))));
        var items = RenderTree.Decode(Encoding.UTF8.GetBytes(render)).Blocks[0].ItemsOrEmpty;

        Assert.Equal("True,False", string.Join(',', items.Select(item => item.Checked == true)));
        Assert.DoesNotContain("☒", render, StringComparison.Ordinal);
        Assert.DoesNotContain("☐", render, StringComparison.Ordinal);
    }

    [Fact]
    public async Task Nix_archive_at_schema_version_8_is_accepted()
    {
        var source = Zip(
            "v8.nix",
            "nix",
            ("manifest.json", Json(Manifest(1, [ManifestItem(Root, null, "1", "Root", "note")], schemaVersion: 8))),
            ($"bodies/{Root}.json", Json(new { schemaVersion = 8, doc = new { type = "doc", content = Array.Empty<object>() } })));

        var error = await Record.ExceptionAsync(() => ImportPlanner.ParseAsync(source, Limits, Token));

        // The manifest check is the one that refuses a newer schema; anything else is the fixture's own shape.
        Assert.DoesNotContain("schema", error?.Message ?? string.Empty, StringComparison.OrdinalIgnoreCase);
    }

    // ---- Fixes after the pandoc corpus ----

    [Fact]
    public async Task Docx_runs_never_mix_code_with_other_marks_or_links()
    {
        const string document = """
            <w:document xmlns:w="w" xmlns:r="r"><w:body><w:p><w:r><w:t>plain </w:t></w:r>
              <w:r><w:rPr><w:rStyle w:val="VerbatimChar"/><w:highlight w:val="yellow"/><w:b/></w:rPr><w:t>codey</w:t></w:r>
              <w:hyperlink r:id="l"><w:r><w:rPr><w:rStyle w:val="VerbatimChar"/></w:rPr><w:t>linked</w:t></w:r></w:hyperlink>
              <w:r><w:rPr><w:vertAlign w:val="subscript"/><w:rFonts w:ascii="Courier New"/></w:rPr><w:t>x</w:t></w:r>
            </w:p></w:body></w:document>
            """;
        const string rels = """<Relationships><Relationship Id="l" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="https://example.test/" TargetMode="External"/></Relationships>""";

        var (_, render) = await Parse(Zip("a.docx", "docx", ("word/document.xml", Utf8(document)), ("word/_rels/document.xml.rels", Utf8(rels))));

        Assert.Contains("https://example.test/", render, StringComparison.Ordinal);
    }

    [Fact]
    public async Task Odt_reads_named_styles_for_code_highlight_quotes_blocks_rules_tasks_and_list_kinds()
    {
        const string content = """
            <office:document-content xmlns:office="o" xmlns:text="t" xmlns:style="s" xmlns:fo="f">
            <office:automatic-styles>
              <style:style style:name="Q" style:family="paragraph" style:parent-style-name="Quotations"/>
              <style:style style:name="C" style:family="paragraph" style:parent-style-name="Preformatted_20_Text"/>
              <text:list-style style:name="L1"><text:list-level-style-bullet text:level="1"/><text:list-level-style-number text:level="2" text:start-value="1"/></text:list-style>
            </office:automatic-styles>
            <office:body><office:text>
              <text:p>a <text:span text:style-name="Source_Text">code</text:span> <text:span text:style-name="Highlighted">mark</text:span></text:p>
              <text:p text:style-name="Q">one</text:p><text:p text:style-name="Q">two</text:p>
              <text:p text:style-name="C">def f():</text:p><text:p text:style-name="C"><text:s text:c="4"/>x<text:tab/>y<text:line-break/>z</text:p>
              <text:p text:style-name="Horizontal_20_Line"/>
              <text:list text:style-name="L1"><text:list-item><text:p>☒ done</text:p><text:list><text:list-item><text:p>sub</text:p></text:list-item></text:list></text:list-item></text:list>
            </office:text></office:body></office:document-content>
            """;
        const string styles = """
            <office:document-styles xmlns:office="o" xmlns:style="s" xmlns:fo="f">
            <style:style style:name="Source_Text" style:family="text"><style:text-properties style:font-name="Courier New"/></style:style>
            <style:style style:name="Highlighted" style:family="text"><style:text-properties fo:background-color="#ffff38"/></style:style>
            <style:style style:name="Quotations" style:family="paragraph"/><style:style style:name="Preformatted_20_Text" style:family="paragraph"/>
            </office:document-styles>
            """;

        var (_, render) = await Parse(Zip("a.odt", "odt", ("content.xml", Utf8(content)), ("styles.xml", Utf8(styles))));
        var blocks = RenderTree.Decode(Encoding.UTF8.GetBytes(render)).Blocks;

        Assert.Contains("\"code\"", render, StringComparison.Ordinal);
        Assert.Contains("\"highlight\"", render, StringComparison.Ordinal);
        Assert.Equal("quote", blocks[1].Kind);
        Assert.Equal(2, blocks[1].BlocksOrEmpty.Count);
        Assert.Equal("code", blocks[2].Kind);
        Assert.Equal("def f():\n    x\ty\nz", blocks[2].Text);
        Assert.Equal("rule", blocks[3].Kind);
        var item = blocks[4].ItemsOrEmpty[0];
        Assert.True(item.Checked);
        Assert.False(blocks[4].Ordered);
        Assert.True(item.Blocks[1].Ordered);
        Assert.DoesNotContain("☒", render, StringComparison.Ordinal);
    }

    private const string RtfBody = @"{\rtf1\ansi{\fonttbl{\f0 Helvetica;}}
        {\pard \outlinelevel0 \b \fs36 Title\par}
        {\pard \li360 \fi-360 \bullet \tx360\tab Top\par}
        {\pard \li720 \fi-360 \endash \tx360\tab Inner\par}
        {\pard \li360 \fi-360 1.\tx360\tab Step\par}
        {\pard \li360 \fi-360 \bullet \tx360\tab \u9746 ? Done\par}
        {\pard Body{\super\chftn}{\*\footnote\chftn\~\plain\pard {\pard The note.\par}} after\par}
        {\trowd \cellx2880\cellx5760\clbrdrb\intbl{{\pard\intbl H1\par}\cell}{{\pard\intbl H2\par}\cell}\intbl\row}
        {\trowd \cellx2880\cellx5760\intbl{{\pard\intbl a\par}\cell}{{\pard\intbl b\par}\cell}\intbl\row}
        {\pard Last\par}}";

    [Fact]
    public async Task Rtf_reads_headings_footnotes_tables_and_lists()
    {
        var (plan, render) = await Parse(Source("a.rtf", "rtf", Utf8(RtfBody)));
        var blocks = RenderTree.Decode(Encoding.UTF8.GetBytes(render)).Blocks;

        Assert.Equal("heading", blocks[0].Kind);
        Assert.Null(blocks[0].RunsOrEmpty[0].Styles);
        Assert.Equal("list", blocks[1].Kind);
        Assert.Equal("list", blocks[1].ItemsOrEmpty[0].Blocks[1].Kind);
        Assert.True(blocks[2].Ordered);
        Assert.True(blocks[3].ItemsOrEmpty[0].Checked);
        Assert.Equal("Body[1] after", string.Concat(blocks[4].RunsOrEmpty.Select(run => run.Text)));
        Assert.Equal("table", blocks[5].Kind);
        Assert.Equal(2, blocks[5].RowsOrEmpty.Count);
        Assert.True(blocks[5].RowsOrEmpty[0].Header);
        Assert.Equal("paragraph", blocks[6].Kind);
        Assert.Contains("The note.", render, StringComparison.Ordinal);
        Assert.Contains(plan.Loss, entry => entry.Contains("footnotes", StringComparison.Ordinal));
    }

    [Fact]
    public async Task Epub_skips_empty_sections_and_titles_from_the_nav_label_when_there_is_no_heading()
    {
        var source = Zip("a.epub", "epub",
            ("META-INF/container.xml", Utf8("""<container xmlns="c"><rootfiles><rootfile full-path="content.opf"/></rootfiles></container>""")),
            ("content.opf", Utf8("""
                <package xmlns="p"><manifest><item id="t" href="title.xhtml" media-type="application/xhtml+xml"/><item id="c" href="c.xhtml" media-type="application/xhtml+xml"/><item id="n" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/></manifest>
                <spine><itemref idref="t"/><itemref idref="c"/></spine></package>
                """)),
            ("title.xhtml", Utf8("""<html><head><title>UNTITLED</title></head><body></body></html>""")),
            ("c.xhtml", Utf8("""<html><head><title>Doc title</title></head><body><p>Text only</p></body></html>""")),
            ("nav.xhtml", Utf8("""<html><body><nav><ol><li><a href="c.xhtml#top">Nav label</a></li></ol></nav></body></html>""")));

        var plan = await ImportPlanner.ParseAsync(source, Limits, Token);

        Assert.Equal("Nav label", Assert.Single(plan.Items, item => item.SourceId.StartsWith("chapter", StringComparison.Ordinal)).Title);
    }

    [Fact]
    public async Task The_pandoc_corpus_files_import_into_valid_editor_trees()
    {
        Assert.SkipUnless(Corpus("rich.odt") is not null, "corpus not present");
        foreach (var (file, format) in new[] { ("rich.odt", "odt"), ("rich.rtf", "rtf"), ("rich.epub", "epub"), ("rich.html", "html"), ("rich.docx", "docx") })
        {
            if (Corpus(file) is { } path)
            {
                var (plan, _) = await Parse(FileSource(path, format));
                Assert.DoesNotContain(plan.Items, item => item.Title.Equals("UNTITLED", StringComparison.OrdinalIgnoreCase));
            }
        }
        var (rtf, rtfRender) = await Parse(FileSource(Corpus("rich.rtf")!, "rtf"));
        Assert.Equal(1, RenderTree.Decode(Encoding.UTF8.GetBytes(rtfRender)).Blocks.Count(block => block.Kind == "table"));
        Assert.NotEmpty(rtf.Loss);
    }
}
