using System.Globalization;
using System.IO.Compression;
using System.Xml.Linq;
using Nix.Workers.Render;

namespace Nix.Workers.Import;

/// <summary>
/// Reads an OpenDocument text file (content.xml) into a render tree: headings by outline level,
/// paragraphs, spans with their automatic styles, nested lists, tables, links, line breaks, footnotes
/// and images from the archive as child files. Names are matched by local part and a document type
/// is refused outright (<see cref="SafeXml"/>).
/// shortcut: only automatic styles in content.xml are read; styles that live in styles.xml count as plain text.
/// </summary>
internal static class OdtImport
{
    public const string MediaType = "application/vnd.oasis.opendocument.text";
    private const int MaxXmlTokens = 1_000_000;

    private sealed record Props(bool Bold, bool Italic, bool Underline, bool Strike, bool Sup, bool Sub, bool Mark, bool Code, string Parent);

    public static ImportPlan Parse(ImportSource source, ImportPlanLimits limits, CancellationToken cancellationToken)
    {
        using var archive = ImportArchive.Open(source.Path, limits, allowNixFileVersions: false);
        var mimetype = ImportArchive.Find(archive, "mimetype") is { } entry ? System.Text.Encoding.ASCII.GetString(ImportArchive.ReadEntry(entry, 256)).Trim() : string.Empty;
        if (mimetype.Length != 0 && mimetype != MediaType)
        {
            throw new ImportPlanException("ODT mimetype is not an OpenDocument text document");
        }
        var content = ImportArchive.ReadEntry(archive, "content.xml", limits.MaxBodyBytes);
        var maxDepth = Math.Max(limits.MaxDepth, 32);
        if (SafeXml.Validate(content, maxDepth, MaxXmlTokens) is { } error)
        {
            throw new ImportPlanException("ODT content.xml: " + error);
        }
        var root = SafeXml.Root(content);
        var named = ImportArchive.Find(archive, "styles.xml") is { } stylesEntry && ImportArchive.ReadEntry(stylesEntry, Math.Min(limits.MaxEntryBytes, 4 << 20)) is { } stylesBody
            ? SafeXml.Validate(stylesBody, maxDepth, MaxXmlTokens) is { } stylesError ? throw new ImportPlanException("ODT styles.xml: " + stylesError) : SafeXml.Root(stylesBody)
            : null;
        var converter = new Converter(named is null ? [root] : [root, named], archive, cancellationToken);
        var body = root.Children("body").SelectMany(element => element.Children("text")).FirstOrDefault()
            ?? throw new ImportPlanException("ODT content.xml has no text body");
        converter.Blocks(body.Elements(), converter.Out, string.Empty, 0);
        converter.AppendNotes();
        var items = new List<ImportItem>
        {
            ImportBuild.Note("root", null, 0, source.Title, ImportBuild.Render(converter.Out)),
            ImportPlanner.OriginalItem(source, MediaType, 0),
        };
        items.AddRange(converter.Images.Used.Select((asset, index) => ImportBuild.AssetItem(index + 1, asset)));
        if (converter.Images.Refused)
        {
            converter.Loss.Add($"ODT images beyond {ImportBuild.MaxImages} files or {ImportBuild.MaxImageBytes >> 20} MiB were not imported.");
        }
        return new ImportPlan { Version = ImportPlan.CurrentVersion, Format = "odt", Title = source.Title, SourceSha256 = source.Sha256, Items = items, Loss = converter.Loss };
    }

    private sealed class Converter(XElement[] roots, ZipArchive archive, CancellationToken cancellationToken)
    {
        private readonly Dictionary<string, Props> _styles = ReadStyles(roots);
        private readonly Dictionary<string, Dictionary<int, (bool Ordered, int Start)>> _listStyles = ReadListStyles(roots);
        private readonly List<string> _notes = [];
        private int _cells;
        private int _items;

        public List<Block> Out { get; } = [];

        public ImageSet Images { get; } = new();

        public List<string> Loss { get; } = ["ODT page layout, headers, footers and drawings are not preserved."];

        private static string Style(XElement element) => element.AttributeValue("style-name");

        private static Dictionary<string, Props> ReadStyles(XElement[] roots)
        {
            var result = new Dictionary<string, Props>(StringComparer.Ordinal);
            foreach (var style in roots.SelectMany(root => root.Descendants()).Where(element => element.Name.LocalName == "style"))
            {
                var text = style.Children("text-properties").LastOrDefault();
                var position = text?.AttributeValue("text-position") ?? string.Empty;
                var font = text?.AttributeValue("font-name") ?? string.Empty;
                var name = style.AttributeValue("name");
                result[name] = new Props(
                    text?.AttributeValue("font-weight") is "bold" or "700" or "800" or "900",
                    text?.AttributeValue("font-style") is "italic" or "oblique",
                    text?.AttributeValue("text-underline-style") is { Length: > 0 } underline && underline != "none",
                    text?.AttributeValue("text-line-through-style") is { Length: > 0 } strike && strike != "none",
                    position.StartsWith("super", StringComparison.Ordinal) || position.StartsWith('+'),
                    position.StartsWith("sub", StringComparison.Ordinal) || position.StartsWith('-'),
                    text?.AttributeValue("background-color") is { Length: > 0 } background && background != "transparent",
                    style.AttributeValue("family") == "text"
                        && (font.Contains("mono", StringComparison.OrdinalIgnoreCase) || font.Contains("courier", StringComparison.OrdinalIgnoreCase) || Plain(name) is "sourcetext" or "teletype" or "sourcecode"),
                    style.AttributeValue("parent-style-name"));
            }
            return result;
        }

        /// <summary>The number or bullet kind and start of each level of each list style.</summary>
        private static Dictionary<string, Dictionary<int, (bool Ordered, int Start)>> ReadListStyles(XElement[] roots)
        {
            var result = new Dictionary<string, Dictionary<int, (bool, int)>>(StringComparer.Ordinal);
            foreach (var style in roots.SelectMany(root => root.Descendants()).Where(element => element.Name.LocalName == "list-style"))
            {
                var levels = new Dictionary<int, (bool, int)>();
                foreach (var level in style.Elements().Where(element => element.Name.LocalName is "list-level-style-number" or "list-level-style-bullet"))
                {
                    if (int.TryParse(level.AttributeValue("level"), NumberStyles.None, CultureInfo.InvariantCulture, out var number))
                    {
                        _ = int.TryParse(level.AttributeValue("start-value"), NumberStyles.None, CultureInfo.InvariantCulture, out var start);
                        levels[number] = (level.Name.LocalName.EndsWith("number", StringComparison.Ordinal), start);
                    }
                }
                result[style.AttributeValue("name")] = levels;
            }
            return result;
        }

        /// <summary>A style name reduced to lower-case letters, so "Preformatted_20_Text" reads as "preformattedtext".</summary>
        private static string Plain(string name) => new([.. name.Replace("_20_", string.Empty, StringComparison.Ordinal).Where(char.IsLetter).Select(char.ToLowerInvariant)]);

        /// <summary>The style and its parents, nearest first.</summary>
        private IEnumerable<string> Chain(string name)
        {
            for (var depth = 0; depth < 10 && name.Length > 0; depth++)
            {
                yield return name;
                name = _styles.TryGetValue(name, out var props) ? props.Parent : string.Empty;
            }
        }

        /// <summary>"quote", "code" or "rule" when the paragraph style, or one it inherits, is one of those.</summary>
        private string ParagraphKind(string style)
        {
            foreach (var name in Chain(style).Select(Plain))
            {
                if (name.Contains("quotation", StringComparison.Ordinal) || name == "blockquote")
                {
                    return "quote";
                }
                if (name is "preformattedtext" or "sourcecode")
                {
                    return "code";
                }
                if (name is "horizontalline" or "horizontalrule")
                {
                    return "rule";
                }
            }
            return string.Empty;
        }

        /// <summary>The text properties of a style with those of its parents merged in.</summary>
        private Props? Resolve(string name)
        {
            Props? result = null;
            foreach (var link in Chain(name))
            {
                if (_styles.TryGetValue(link, out var props))
                {
                    result = result is null ? props : Merge(result, props);
                }
            }
            return result;
        }

        public void Blocks(IEnumerable<XElement> elements, List<Block> target, string listStyle, int depth)
        {
            foreach (var element in elements)
            {
                cancellationToken.ThrowIfCancellationRequested();
                switch (element.Name.LocalName)
                {
                    case "h":
                        var level = int.TryParse(element.AttributeValue("outline-level"), NumberStyles.None, CultureInfo.InvariantCulture, out var parsed) ? Math.Clamp(parsed, 1, 6) : 1;
                        AddParagraph(element, target, "heading", level, string.Empty);
                        break;
                    case "p":
                        AddParagraph(element, target, "paragraph", 0, ParagraphKind(Style(element)));
                        break;
                    case "list":
                        target.Add(List(element, listStyle, depth));
                        break;
                    case "table":
                        Table(element, target);
                        break;
                    case "section" or "index-body" or "table-of-content":
                        Blocks(element.Elements(), target, listStyle, depth);
                        break;
                }
            }
        }

        private void AddParagraph(XElement element, List<Block> target, string kind, int level, string special)
        {
            if (special == "rule")
            {
                target.Add(new Block { Kind = "rule" });
                return;
            }
            var runs = new List<Run>();
            var images = new List<Block>();
            Inline(element, runs, default, images, preserve: special == "code");
            if (runs.Any(run => run.Text.Trim().Length > 0))
            {
                if (special == "code")
                {
                    var text = string.Concat(runs.Select(run => run.Text));
                    if (target.Count > 0 && target[^1] is { Kind: "code" } code)
                    {
                        code.AppendText("\n" + text);
                    }
                    else
                    {
                        target.Add(new Block { Kind = "code", Text = text });
                    }
                }
                else if (special == "quote")
                {
                    var node = new Block { Kind = kind, Level = level, Runs = Trim(runs) };
                    if (target.Count > 0 && target[^1] is { Kind: "quote" } quote)
                    {
                        quote.Blocks!.Add(node);
                    }
                    else
                    {
                        target.Add(new Block { Kind = "quote", Blocks = [node] });
                    }
                }
                else
                {
                    target.Add(new Block { Kind = kind, Level = level, Runs = Trim(runs) });
                }
            }
            target.AddRange(images);
        }

        private static List<Run> Trim(List<Run> runs)
        {
            runs[0].Text = runs[0].Text.TrimStart();
            runs[^1].Text = runs[^1].Text.TrimEnd();
            return [.. runs.Where(run => run.Text.Length > 0)];
        }

        private void Inline(XElement parent, List<Run> runs, Props? inherited, List<Block> images, string? href = null, bool preserve = false)
        {
            foreach (var node in parent.Nodes())
            {
                if (node is XText text)
                {
                    Add(runs, text.Value, inherited, href, preserve);
                    continue;
                }
                if (node is not XElement element)
                {
                    continue;
                }
                switch (element.Name.LocalName)
                {
                    case "span":
                        var props = Resolve(Style(element));
                        Inline(element, runs, props is null ? inherited : Merge(inherited, props), images, href, preserve);
                        break;
                    case "a":
                        Inline(element, runs, inherited, images, ImportBuild.SafeHref(element.AttributeValue("href")) ?? href, preserve);
                        break;
                    case "s":
                        Add(runs, new string(' ', Math.Clamp(int.TryParse(element.AttributeValue("c"), NumberStyles.None, CultureInfo.InvariantCulture, out var count) ? count : 1, 1, 100)), inherited, href, raw: true);
                        break;
                    case "tab":
                        Add(runs, "\t", inherited, href, raw: true);
                        break;
                    case "line-break":
                        runs.Add(new Run { Text = "\n" });
                        break;
                    case "note":
                        if (element.Children("note-body").FirstOrDefault() is { } noteBody && _notes.Count < 5000)
                        {
                            _notes.Add(string.Join(' ', noteBody.Descendants().Where(e => e.Name.LocalName is "p").Select(p => p.Value.Trim()).Where(t => t.Length > 0)));
                            runs.Add(new Run { Text = string.Create(CultureInfo.InvariantCulture, $"[{_notes.Count}]"), Styles = ["superscript"] });
                        }
                        break;
                    case "frame":
                        foreach (var image in element.Descendants().Where(e => e.Name.LocalName == "image"))
                        {
                            var path = ImportArchive.CleanPath(image.AttributeValue("href"));
                            if (path.StartsWith("Pictures/", StringComparison.Ordinal) && Images.FromEntry(archive, path, cancellationToken) is { } asset)
                            {
                                images.Add(ImageSet.ImageBlock(asset, element.AttributeValue("name")));
                            }
                            else
                            {
                                ImportBuild.AddUnique(Loss, "ODT images that are not stored in the archive or cannot be read were not imported.");
                            }
                        }
                        break;
                    default:
                        Inline(element, runs, inherited, images, href, preserve);
                        break;
                }
            }
        }

        private static Props Merge(Props? a, Props b) => a is null ? b : new Props(a.Bold || b.Bold, a.Italic || b.Italic, a.Underline || b.Underline, a.Strike || b.Strike, a.Sup || b.Sup, a.Sub || b.Sub, a.Mark || b.Mark, a.Code || b.Code, string.Empty);

        private static void Add(List<Run> runs, string value, Props? props, string? href, bool raw = false)
        {
            // Source line breaks and indentation inside a text node are layout, not content.
            var text = raw ? value : string.Join(' ', value.Split((char[]?)null, StringSplitOptions.RemoveEmptyEntries));
            if (!raw && value.Length > 0 && char.IsWhiteSpace(value[0]) && runs.Count > 0 && !runs[^1].Text.EndsWith(' '))
            {
                text = " " + text;
            }
            if (!raw && value.Length > 0 && char.IsWhiteSpace(value[^1]) && text.Length > 0 && !text.EndsWith(' '))
            {
                text += " ";
            }
            if (text.Length == 0)
            {
                return;
            }
            var styles = new List<string>(4);
            if (props is not null)
            {
                if (props.Bold) { styles.Add("bold"); }
                if (props.Italic) { styles.Add("italic"); }
                if (props.Underline) { styles.Add("underline"); }
                if (props.Strike) { styles.Add("strike"); }
                if (props.Code) { styles.Add("code"); }
                if (props.Mark) { styles.Add("highlight"); }
                if (props.Sup) { styles.Add("superscript"); }
                if (props.Sub) { styles.Add("subscript"); }
            }
            runs.Add(new Run { Text = text, Styles = styles.Count == 0 ? null : styles, Href = href });
        }

        private Block List(XElement list, string inheritedStyle, int depth)
        {
            var style = list.AttributeValue("style-name") is { Length: > 0 } own ? own : inheritedStyle;
            var level = _listStyles.GetValueOrDefault(style)?.GetValueOrDefault(depth + 1) ?? default;
            var items = new List<ListItem>();
            foreach (var item in list.Children("list-item"))
            {
                if (++_items > ImportBuild.MaxListItems)
                {
                    ImportBuild.AddUnique(Loss, $"ODT lists beyond {ImportBuild.MaxListItems} items were not imported.");
                    break;
                }
                var blocks = new List<Block>();
                Blocks(item.Elements(), blocks, style, depth + 1);
                var listItem = new ListItem { Blocks = blocks.Count == 0 ? [new Block { Kind = "paragraph" }] : blocks };
                if (blocks.Count > 0 && blocks[0] is { Kind: "paragraph", Runs: { Count: > 0 } first } && first[0].Text is [var glyph and ('☐' or '☒' or '☑'), ..])
                {
                    listItem.Checked = glyph != '☐';
                    first[0].Text = first[0].Text[1..].TrimStart();
                    if (first[0].Text.Length == 0)
                    {
                        first.RemoveAt(0);
                    }
                }
                items.Add(listItem);
            }
            return new Block { Kind = "list", Ordered = level.Ordered, Start = level.Ordered && level.Start > 1 ? level.Start : 0, Items = items };
        }

        private void Table(XElement table, List<Block> target)
        {
            var rows = new List<Row>();
            foreach (var row in table.Descendants().Where(element => element.Name.LocalName == "table-row" && element.Ancestors().First(a => a.Name.LocalName == "table") == table))
            {
                var cells = new List<IList<Run>>();
                foreach (var cell in row.Elements().Where(element => element.Name.LocalName is "table-cell" or "covered-table-cell"))
                {
                    if (++_cells > ImportBuild.MaxCells)
                    {
                        ImportBuild.AddUnique(Loss, $"ODT tables beyond {ImportBuild.MaxCells} cells were not imported.");
                        break;
                    }
                    var blocks = new List<Block>();
                    Blocks(cell.Elements(), blocks, string.Empty, 0);
                    var runs = new List<Run>();
                    foreach (var block in blocks)
                    {
                        ImportBuild.CollectRuns(block, runs);
                    }
                    cells.Add(runs);
                }
                if (cells.Count > 0)
                {
                    rows.Add(new Row { Header = row.Parent?.Name.LocalName == "table-header-rows", Cells = cells });
                }
            }
            if (rows.Count > 0)
            {
                var width = rows.Max(row => row.Cells.Count);
                foreach (var row in rows)
                {
                    while (row.Cells.Count < width)
                    {
                        row.Cells.Add([]);
                    }
                }
                target.Add(new Block { Kind = "table", Rows = rows });
            }
        }

        public void AppendNotes()
        {
            if (_notes.Count == 0)
            {
                return;
            }
            ImportBuild.AppendNotes(Out, _notes);
            ImportBuild.AddUnique(Loss, "ODT footnotes and endnotes are listed at the end of the note as plain text.");
        }
    }
}
