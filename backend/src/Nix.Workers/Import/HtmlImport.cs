using System.Globalization;
using System.Net;
using System.Text;
using Nix.Workers.Render;

namespace Nix.Workers.Import;

/// <summary>One element or text run of a parsed HTML document.</summary>
internal sealed class HtmlNode
{
    public string Tag { get; init; } = string.Empty;

    private string _text = string.Empty;
    private StringBuilder? _tail;
    private bool _dirty;

    public string Text
    {
        get
        {
            if (_dirty)
            {
                _text = _tail!.ToString();
                _dirty = false;
            }
            return _text;
        }
        set
        {
            _tail = null;
            _dirty = false;
            _text = value;
        }
    }

    public void Append(string text)
    {
        _tail ??= new StringBuilder(_text);
        _tail.Append(text);
        _dirty = true;
    }

    public Dictionary<string, string>? Attrs { get; init; }

    public List<HtmlNode> Children { get; } = [];

    public bool IsText => Tag.Length == 0;

    public string Attr(string name) => Attrs is not null && Attrs.TryGetValue(name, out var value) ? value : string.Empty;

    /// <summary>The text under this node, line breaks kept, nothing collapsed.</summary>
    public string InnerText()
    {
        var builder = new StringBuilder();
        Append(builder);
        return builder.ToString();
    }

    private void Append(StringBuilder builder)
    {
        if (IsText)
        {
            builder.Append(Text);
        }
        else if (Tag == "br")
        {
            builder.Append('\n');
        }
        foreach (var child in Children)
        {
            child.Append(builder);
        }
    }
}

/// <summary>
/// A tolerant HTML tokenizer and tree builder over exactly the tags the converter reads. Nothing
/// is fetched or executed: script, style and frame contents are read as inert text and dropped by
/// the converter, and attributes starting with "on" are never kept.
/// shortcut: no foster parenting, no formatting-element reconstruction and no charset sniffing (UTF-8 only);
/// a closing tag pops to the nearest open element of its name. Upgrade if malformed real-world pages import badly.
/// </summary>
internal static class HtmlParser
{
    private static readonly HashSet<string> Void = new(StringComparer.Ordinal)
    {
        "area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr",
    };

    // Elements whose content is text up to the matching close tag.
    private static readonly HashSet<string> RawText = new(StringComparer.Ordinal) { "script", "style", "textarea", "title", "iframe", "noscript", "template" };

    private static readonly HashSet<string> ClosesParagraph = new(StringComparer.Ordinal)
    {
        "p", "div", "ul", "ol", "dl", "h1", "h2", "h3", "h4", "h5", "h6", "pre", "blockquote", "table", "hr", "section", "article", "aside",
        "header", "footer", "nav", "main", "figure", "form", "fieldset", "address",
    };

    private const int MaxAttributes = 64;

    public static HtmlNode Parse(string html, int maxDepth, int maxNodes, bool selfClosing, CancellationToken cancellationToken)
    {
        var root = new HtmlNode { Tag = "#root" };
        var stack = new List<HtmlNode> { root };
        var nodes = 0;
        var tick = 0;
        var index = 0;
        while (index < html.Length)
        {
            if ((++tick & 0x3ff) == 0)
            {
                cancellationToken.ThrowIfCancellationRequested();
            }
            var open = html.IndexOf('<', index);
            if (open < 0)
            {
                AddText(stack, html[index..], ref nodes, maxNodes);
                break;
            }
            if (open > index)
            {
                AddText(stack, html[index..open], ref nodes, maxNodes);
            }
            index = open;
            if (string.CompareOrdinal(html, index, "<!--", 0, 4) == 0)
            {
                var end = html.IndexOf("-->", index + 4, StringComparison.Ordinal);
                index = end < 0 ? html.Length : end + 3;
            }
            else if (index + 1 < html.Length && html[index + 1] is '!' or '?')
            {
                var end = html.IndexOf('>', index);
                index = end < 0 ? html.Length : end + 1;
            }
            else if (index + 1 < html.Length && html[index + 1] == '/')
            {
                var end = html.IndexOf('>', index);
                var nameEnd = index + 2;
                while (nameEnd < html.Length && IsNameChar(html[nameEnd]))
                {
                    nameEnd++;
                }
                Close(stack, ImportBuild.Lower(html[(index + 2)..nameEnd]));
                index = end < 0 ? html.Length : end + 1;
            }
            else if (index + 1 < html.Length && char.IsAsciiLetter(html[index + 1]))
            {
                index = StartTag(html, index, stack, ref nodes, maxNodes, maxDepth, selfClosing);
            }
            else
            {
                if (++nodes > maxNodes)
                {
                    throw new ImportPlanException("HTML has more elements than the import limit allows");
                }
                AddText(stack, "<", ref nodes, maxNodes);
                index++;
            }
        }
        return root;
    }

    private static int StartTag(string html, int start, List<HtmlNode> stack, ref int nodes, int maxNodes, int maxDepth, bool selfClosing)
    {
        var index = start + 1;
        while (index < html.Length && IsNameChar(html[index]))
        {
            index++;
        }
        var tag = ImportBuild.Lower(html[(start + 1)..index]);
        Dictionary<string, string>? attrs = null;
        var closedItself = false;
        while (index < html.Length)
        {
            while (index < html.Length && char.IsWhiteSpace(html[index]))
            {
                index++;
            }
            if (index >= html.Length)
            {
                break;
            }
            if (html[index] == '>')
            {
                index++;
                break;
            }
            if (html[index] == '/')
            {
                closedItself = index + 1 < html.Length && html[index + 1] == '>';
                index++;
                continue;
            }
            var nameStart = index;
            while (index < html.Length && !char.IsWhiteSpace(html[index]) && html[index] is not ('=' or '>' or '/'))
            {
                index++;
            }
            var name = ImportBuild.Lower(html[nameStart..index]);
            while (index < html.Length && char.IsWhiteSpace(html[index]))
            {
                index++;
            }
            var value = string.Empty;
            if (index < html.Length && html[index] == '=')
            {
                index++;
                while (index < html.Length && char.IsWhiteSpace(html[index]))
                {
                    index++;
                }
                if (index < html.Length && html[index] is '"' or '\'')
                {
                    var quote = html[index];
                    var end = html.IndexOf(quote, index + 1);
                    end = end < 0 ? html.Length : end;
                    value = html[(index + 1)..end];
                    index = Math.Min(end + 1, html.Length);
                }
                else
                {
                    var valueStart = index;
                    while (index < html.Length && !char.IsWhiteSpace(html[index]) && html[index] != '>')
                    {
                        index++;
                    }
                    value = html[valueStart..index];
                }
            }
            if (name.Length > 0 && !name.StartsWith("on", StringComparison.Ordinal) && (attrs?.Count ?? 0) < MaxAttributes)
            {
                (attrs ??= []).TryAdd(name, WebUtility.HtmlDecode(value));
            }
        }
        ImpliedClose(stack, tag);
        var node = new HtmlNode { Tag = tag, Attrs = attrs };
        if (++nodes > maxNodes)
        {
            throw new ImportPlanException("HTML has more elements than the import limit allows");
        }
        stack[^1].Children.Add(node);
        if (RawText.Contains(tag) && !closedItself)
        {
            var close = html.IndexOf("</" + tag, index, StringComparison.OrdinalIgnoreCase);
            var end = close < 0 ? html.Length : close;
            if (tag is "title" or "textarea")
            {
                node.Children.Add(new HtmlNode { Text = WebUtility.HtmlDecode(html[index..end]) });
            }
            var gt = close < 0 ? -1 : html.IndexOf('>', close);
            return gt < 0 ? html.Length : gt + 1;
        }
        if (!Void.Contains(tag) && !(closedItself && (selfClosing || Void.Contains(tag))))
        {
            stack.Add(node);
            if (stack.Count > maxDepth)
            {
                throw new ImportPlanException($"HTML nesting exceeds {maxDepth} levels");
            }
        }
        return index;
    }

    private static void AddText(List<HtmlNode> stack, string raw, ref int nodes, int maxNodes)
    {
        if (raw.Length == 0)
        {
            return;
        }
        var text = WebUtility.HtmlDecode(raw);
        var parent = stack[^1];
        if (parent.Children.Count > 0 && parent.Children[^1].IsText)
        {
            parent.Children[^1].Append(text);
            return;
        }
        if (++nodes > maxNodes)
        {
            throw new ImportPlanException("HTML has more elements than the import limit allows");
        }
        parent.Children.Add(new HtmlNode { Text = text });
    }

    private static bool IsNameChar(char c) => char.IsAsciiLetterOrDigit(c) || c is ':' or '-' or '_';

    private static void Close(List<HtmlNode> stack, string tag)
    {
        for (var index = stack.Count - 1; index >= 1; index--)
        {
            if (stack[index].Tag == tag)
            {
                stack.RemoveRange(index, stack.Count - index);
                return;
            }
        }
    }

    /// <summary>The end tags HTML implies when a start tag arrives (li, td, tr, p and friends).</summary>
    private static void ImpliedClose(List<HtmlNode> stack, string tag)
    {
        switch (tag)
        {
            case "li":
                PopNearest(stack, ["li"], ["ul", "ol"]);
                break;
            case "dt" or "dd":
                PopNearest(stack, ["dt", "dd"], ["dl"]);
                break;
            case "td" or "th":
                PopNearest(stack, ["td", "th"], ["tr", "table"]);
                break;
            case "tr":
                PopNearest(stack, ["tr"], ["table"]);
                break;
            case "thead" or "tbody" or "tfoot":
                PopNearest(stack, ["thead", "tbody", "tfoot"], ["table"]);
                break;
        }
        if (ClosesParagraph.Contains(tag))
        {
            PopNearest(stack, ["p"], ["table", "td", "th", "caption"]);
        }
    }

    private static void PopNearest(List<HtmlNode> stack, string[] names, string[] boundary)
    {
        for (var index = stack.Count - 1; index >= 1; index--)
        {
            if (Array.IndexOf(boundary, stack[index].Tag) >= 0)
            {
                return;
            }
            if (Array.IndexOf(names, stack[index].Tag) >= 0)
            {
                stack.RemoveRange(index, stack.Count - index);
                return;
            }
        }
    }
}

/// <summary>
/// Turns a parsed HTML tree into render-tree blocks. Headings h1 to h6 keep their level; script,
/// style, frames, objects, forms, SVG and the like are dropped with everything inside them; a link is
/// kept only for http, https and mailto addresses. <paramref name="resolveImage"/> maps an image
/// <c>src</c> to an image block, or null when the image is not imported (the alt text is kept then).
/// </summary>
internal sealed class HtmlConverter(Func<string, Block?> resolveImage, Action<string> lose, CancellationToken cancellationToken)
{
    private static readonly HashSet<string> Dropped = new(StringComparer.Ordinal)
    {
        "head", "title", "script", "style", "noscript", "template", "iframe", "frame", "frameset", "object", "embed", "applet", "form", "svg",
        "math", "canvas", "audio", "video", "select", "button", "textarea", "input", "link", "meta", "base", "map", "dialog",
    };

    private static readonly HashSet<string> Containers = new(StringComparer.Ordinal)
    {
        "p", "div", "section", "article", "aside", "header", "footer", "nav", "main", "figure", "figcaption", "address", "center", "body", "html",
        "dl", "dt", "dd", "fieldset", "li", "summary", "details", "hgroup", "caption",
    };

    private int _cells;
    private int _items;

    private readonly record struct Fmt(bool Bold, bool Italic, bool Underline, bool Strike, bool Code, bool Mark, bool Sup, bool Sub, string? Href);

    public List<Block> ToBlocks(HtmlNode root)
    {
        var blocks = new List<Block>();
        var runs = new List<Run>();
        Flow(root.Children, blocks, default, runs);
        Flush(runs, blocks);
        return blocks;
    }

    public static string? FirstHeading(HtmlNode root)
    {
        foreach (var child in root.Children)
        {
            if (child.Tag is "h1" or "h2" or "h3" or "h4" or "h5" or "h6" && Collapse(child.InnerText()) is { Length: > 0 } text)
            {
                return text;
            }
            if (!child.IsText && FirstHeading(child) is { } nested)
            {
                return nested;
            }
        }
        return null;
    }

    public static string? Title(HtmlNode root)
    {
        foreach (var child in root.Children)
        {
            if (child.Tag == "title" && Collapse(child.InnerText()) is { Length: > 0 } text)
            {
                return text;
            }
            if (!child.IsText && Title(child) is { } nested)
            {
                return nested;
            }
        }
        return null;
    }

    private static string Collapse(string value) => string.Join(' ', value.Split((char[]?)null, StringSplitOptions.RemoveEmptyEntries));

    private void Flow(List<HtmlNode> nodes, IList<Block> target, Fmt fmt, List<Run> runs)
    {
        foreach (var node in nodes)
        {
            cancellationToken.ThrowIfCancellationRequested();
            if (node.IsText)
            {
                AddText(runs, node.Text, fmt);
                continue;
            }
            var tag = node.Tag;
            if (Dropped.Contains(tag))
            {
                if (tag is not ("head" or "title" or "style" or "script" or "link" or "meta" or "base" or "input"))
                {
                    lose("Frames, forms, objects, SVG, media and scripts in the HTML are dropped.");
                }
                continue;
            }
            switch (tag)
            {
                case "br":
                    runs.Add(new Run { Text = "\n" });
                    break;
                case "hr":
                    Flush(runs, target);
                    target.Add(new Block { Kind = "rule" });
                    break;
                case "img":
                    Image(node, target, fmt, runs);
                    break;
                case "h1" or "h2" or "h3" or "h4" or "h5" or "h6":
                    Flush(runs, target);
                    var heading = new List<Run>();
                    Flow(node.Children, target, fmt, heading);
                    Flush(heading, target, "heading", tag[1] - '0');
                    break;
                case "blockquote":
                    Flush(runs, target);
                    var quoted = new List<Block>();
                    var quoteRuns = new List<Run>();
                    Flow(node.Children, quoted, fmt, quoteRuns);
                    Flush(quoteRuns, quoted);
                    if (quoted.Count > 0)
                    {
                        target.Add(new Block { Kind = "quote", Blocks = quoted });
                    }
                    break;
                case "pre":
                    Flush(runs, target);
                    Code(node, target);
                    break;
                case "ul" or "ol":
                    Flush(runs, target);
                    List(node, target);
                    break;
                case "table":
                    Flush(runs, target);
                    Table(node, target);
                    break;
                default:
                    if (Containers.Contains(tag))
                    {
                        Flush(runs, target);
                        var inner = new List<Run>();
                        Flow(node.Children, target, fmt, inner);
                        Flush(inner, target);
                    }
                    else
                    {
                        Flow(node.Children, target, Style(fmt, node), runs);
                    }
                    break;
            }
        }
    }

    private static Fmt Style(Fmt fmt, HtmlNode node) => node.Tag switch
    {
        "b" or "strong" => fmt with { Bold = true },
        "i" or "em" or "cite" or "dfn" or "var" => fmt with { Italic = true },
        "u" or "ins" => fmt with { Underline = true },
        "s" or "del" or "strike" => fmt with { Strike = true },
        "code" or "kbd" or "samp" or "tt" => fmt with { Code = true },
        "mark" => fmt with { Mark = true },
        "sup" => fmt with { Sup = true, Sub = false },
        "sub" => fmt with { Sub = true, Sup = false },
        "a" => fmt with { Href = ImportBuild.SafeHref(node.Attr("href")) ?? fmt.Href },
        _ => fmt,
    };

    private static List<string>? Styles(Fmt fmt)
    {
        var styles = new List<string>(4);
        if (fmt.Bold) { styles.Add("bold"); }
        if (fmt.Italic) { styles.Add("italic"); }
        if (fmt.Underline) { styles.Add("underline"); }
        if (fmt.Strike) { styles.Add("strike"); }
        if (fmt.Code) { styles.Add("code"); }
        if (fmt.Mark) { styles.Add("highlight"); }
        if (fmt.Sup) { styles.Add("superscript"); }
        if (fmt.Sub) { styles.Add("subscript"); }
        return styles.Count == 0 ? null : styles;
    }

    private static void AddText(List<Run> runs, string raw, Fmt fmt)
    {
        var text = new StringBuilder(raw.Length);
        var lastSpace = runs.Count == 0 || runs[^1].Text.EndsWith(' ') || runs[^1].Text.EndsWith('\n');
        foreach (var character in raw)
        {
            if (character != ' ' && char.IsWhiteSpace(character))
            {
                if (!lastSpace)
                {
                    text.Append(' ');
                }
                lastSpace = true;
            }
            else if (character >= 0x20 || character == '\t')
            {
                text.Append(character);
                lastSpace = false;
            }
        }
        if (text.Length > 0)
        {
            Append(runs, text.ToString(), fmt);
        }
    }

    private static void Append(List<Run> runs, string text, Fmt fmt)
    {
        var styles = Styles(fmt);
        if (runs.Count > 0 && runs[^1].Href == fmt.Href && string.Join(',', runs[^1].Styles ?? []) == string.Join(',', styles ?? []) && runs[^1].Text != "\n")
        {
            runs[^1].Append(text);
            return;
        }
        runs.Add(new Run { Text = text, Styles = styles, Href = fmt.Href });
    }

    /// <summary>Ends the paragraph in progress: trailing breaks and spaces go, and nothing is added when only blanks remain.</summary>
    private static void Flush(List<Run> runs, IList<Block> target, string kind = "paragraph", int level = 0)
    {
        while (runs.Count > 0 && (runs[^1].Text.Trim(' ', '\n') is { Length: 0 }))
        {
            runs.RemoveAt(runs.Count - 1);
        }
        if (runs.Count > 0)
        {
            runs[^1].Text = runs[^1].Text.TrimEnd(' ', '\n');
            target.Add(new Block { Kind = kind, Level = level, Runs = [.. runs] });
        }
        runs.Clear();
    }

    private void Image(HtmlNode node, IList<Block> target, Fmt fmt, List<Run> runs)
    {
        var alt = Collapse(node.Attr("alt"));
        var block = resolveImage(node.Attr("src"));
        if (block is null)
        {
            lose("Remote, relative and unsupported HTML images are not imported; only their alt text is kept.");
            if (alt.Length > 0)
            {
                AddText(runs, alt, fmt);
            }
            return;
        }
        Flush(runs, target);
        if (alt.Length > 0)
        {
            block.Alt = alt;
        }
        target.Add(block);
    }

    private static void Code(HtmlNode pre, IList<Block> target)
    {
        var text = pre.InnerText().Replace("\r\n", "\n", StringComparison.Ordinal).Replace('\r', '\n');
        text = (text.StartsWith('\n') ? text[1..] : text).TrimEnd('\n');
        var language = pre.Children.Count == 1 && !pre.Children[0].IsText ? Language(pre.Children[0]) ?? Language(pre) : Language(pre);
        if (text.Length > 0)
        {
            target.Add(new Block { Kind = "code", Text = text, Language = language });
        }
    }

    private static string? Language(HtmlNode node)
    {
        foreach (var token in node.Attr("class").Split(' ', StringSplitOptions.RemoveEmptyEntries))
        {
            foreach (var prefix in (string[])["language-", "lang-"])
            {
                if (token.StartsWith(prefix, StringComparison.OrdinalIgnoreCase) && token.Length > prefix.Length)
                {
                    return ImportBuild.Lower(token[prefix.Length..]);
                }
            }
        }
        return null;
    }

    private void List(HtmlNode node, IList<Block> target)
    {
        var ordered = node.Tag == "ol";
        _ = int.TryParse(node.Attr("start"), NumberStyles.None, CultureInfo.InvariantCulture, out var start);
        var items = new List<ListItem>();
        foreach (var child in node.Children)
        {
            cancellationToken.ThrowIfCancellationRequested();
            if (child.Tag is "ul" or "ol" && items.Count > 0)
            {
                List(child, items[^1].Blocks);
                continue;
            }
            if (child.Tag != "li")
            {
                continue;
            }
            if (++_items > ImportBuild.MaxListItems)
            {
                lose($"HTML lists beyond {ImportBuild.MaxListItems} items were not imported.");
                break;
            }
            var item = new ListItem();
            if (Checkbox(child) is { } input)
            {
                item.Checked = input.Attrs?.ContainsKey("checked") == true;
            }
            var runs = new List<Run>();
            Flow(child.Children, item.Blocks, default, runs);
            Flush(runs, item.Blocks);
            if (item.Blocks.Count == 0)
            {
                item.Blocks.Add(new Block { Kind = "paragraph" });
            }
            items.Add(item);
        }
        if (items.Count > 0)
        {
            target.Add(new Block { Kind = "list", Ordered = ordered, Start = ordered && start > 1 ? start : 0, Items = items });
        }
    }

    private static HtmlNode? Checkbox(HtmlNode item)
    {
        foreach (var child in item.Children)
        {
            if (child.Tag == "input" && child.Attr("type").Equals("checkbox", StringComparison.OrdinalIgnoreCase))
            {
                return child;
            }
            if (!child.IsText && child.Tag is not ("ul" or "ol") && Checkbox(child) is { } nested)
            {
                return nested;
            }
        }
        return null;
    }

    private void Table(HtmlNode table, IList<Block> target)
    {
        var rows = new List<Row>();
        CollectRows(table, false, rows);
        if (rows.Count == 0)
        {
            return;
        }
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

    private void CollectRows(HtmlNode node, bool inHead, List<Row> rows)
    {
        foreach (var child in node.Children)
        {
            cancellationToken.ThrowIfCancellationRequested();
            if (child.Tag is "thead" or "tbody" or "tfoot")
            {
                CollectRows(child, child.Tag == "thead", rows);
            }
            else if (child.Tag == "tr")
            {
                var cells = new List<IList<Run>>();
                var headers = 0;
                foreach (var cell in child.Children.Where(cell => cell.Tag is "td" or "th"))
                {
                    if (++_cells > ImportBuild.MaxCells)
                    {
                        lose($"HTML tables beyond {ImportBuild.MaxCells} cells were not imported.");
                        return;
                    }
                    if (cell.Attr("colspan") is not ("" or "1") || cell.Attr("rowspan") is not ("" or "1"))
                    {
                        lose("Merged table cells are flattened into ordinary cells.");
                    }
                    headers += cell.Tag == "th" ? 1 : 0;
                    var blocks = new List<Block>();
                    var runs = new List<Run>();
                    Flow(cell.Children, blocks, default, runs);
                    Flush(runs, blocks);
                    var joined = new List<Run>();
                    foreach (var block in blocks)
                    {
                        ImportBuild.CollectRuns(block, joined);
                    }
                    cells.Add(joined);
                }
                if (cells.Count > 0)
                {
                    rows.Add(new Row { Header = inHead || headers == cells.Count, Cells = cells });
                }
            }
        }
    }
}

/// <summary>Reads an HTML file into a render tree; images given as <c>data:</c> addresses become child files, nothing is fetched.</summary>
internal static class HtmlImport
{
    public const string MediaType = "text/html";

    public static ImportPlan Parse(ImportSource source, ImportPlanLimits limits, CancellationToken cancellationToken, List<byte[]>? imageBytes = null)
    {
        var html = ImportBuild.ReadText(source, limits, "HTML");
        var tree = HtmlParser.Parse(html, ImportBuild.MaxNesting, ImportBuild.MaxNodes, selfClosing: false, cancellationToken);
        var images = new ImageSet(imageBytes);
        var loss = new List<string> { "HTML styling, CSS and page layout are not preserved." };
        var blocks = new HtmlConverter(src => DataImage(src, images, cancellationToken), message => ImportBuild.AddUnique(loss, message), cancellationToken).ToBlocks(tree);
        if (images.Refused)
        {
            loss.Add($"HTML images beyond {ImportBuild.MaxImages} files or {ImportBuild.MaxImageBytes >> 20} MiB were not imported.");
        }
        var items = new List<ImportItem>
        {
            ImportBuild.Note("root", null, 0, source.Title, ImportBuild.Render(blocks)),
            ImportPlanner.OriginalItem(source, MediaType, 0),
        };
        items.AddRange(images.Used.Select((asset, index) => ImportBuild.AssetItem(index + 1, asset)));
        return new ImportPlan { Version = ImportPlan.CurrentVersion, Format = "html", Title = source.Title, SourceSha256 = source.Sha256, Items = items, Loss = loss };
    }

    /// <summary>An image block for a base64 <c>data:image/*</c> address within the limits, else null.</summary>
    internal static Block? DataImage(string src, ImageSet images, CancellationToken cancellationToken)
    {
        var address = src.Trim();
        var comma = address.IndexOf(',', StringComparison.Ordinal);
        if (!address.StartsWith("data:image/", StringComparison.OrdinalIgnoreCase) || comma < 0
            || !address[..comma].EndsWith(";base64", StringComparison.OrdinalIgnoreCase))
        {
            return null;
        }
        var payload = new string([.. address[(comma + 1)..].Where(c => !char.IsWhiteSpace(c))]);
        var data = new byte[payload.Length / 4 * 3 + 3]; // byte[]: the decoded image
        if (!Convert.TryFromBase64String(payload, data, out var written) || written == 0 || written > ImportBuild.MaxImageBytes)
        {
            return null;
        }
        return images.FromData(data[..written], cancellationToken) is { } asset ? ImageSet.ImageBlock(asset, string.Empty) : null;
    }
}
