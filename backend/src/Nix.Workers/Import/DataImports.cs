using System.Globalization;
using System.Text;
using System.Text.Encodings.Web;
using System.Text.Json;
using System.Text.Unicode;
using System.Xml.Linq;
using Nix.Workers.Render;

namespace Nix.Workers.Import;

/// <summary>CSV, TSV, JSON, Jupyter notebook and OPML imports: small structured formats that become one note each.</summary>
internal static class DataImports
{
    private const int MaxRows = 5_000;
    private const int MaxColumns = 100;
    private const int MaxCells = 100_000;
    private const int MaxNotebookCells = 2_000;
    private const int MaxOutputChars = 100_000;

    private static readonly JsonSerializerOptions Pretty = new() { WriteIndented = true, Encoder = JavaScriptEncoder.Create(UnicodeRanges.All) };

    private static ImportPlan Plan(ImportSource source, string format, string mediaType, string title, ImportBody body, List<string> loss, IEnumerable<ImportItem>? extra = null)
    {
        var items = new List<ImportItem> { ImportBuild.Note("root", null, 0, title, body), ImportPlanner.OriginalItem(source, mediaType, 0) };
        if (extra is not null)
        {
            items.AddRange(extra);
        }
        return new ImportPlan { Version = ImportPlan.CurrentVersion, Format = format, Title = source.Title, SourceSha256 = source.Sha256, Items = items, Loss = loss };
    }

    /// <summary>A text upload as clean UTF-8: not binary, line ends normalised.</summary>
    private static string Text(ImportSource source, ImportPlanLimits limits, string label) =>
        ImportBuild.ReadText(source, limits, label).Replace("\r\n", "\n", StringComparison.Ordinal).Replace('\r', '\n');

    // ---- CSV and TSV ----

    public static ImportPlan Delimited(ImportSource source, ImportPlanLimits limits, char delimiter, CancellationToken cancellationToken)
    {
        var text = Text(source, limits, delimiter == ',' ? "CSV" : "TSV");
        var loss = new List<string>();
        var rows = new List<List<string>>();
        var row = new List<string>();
        var field = new StringBuilder();
        var quoted = false;
        var cells = 0;
        var truncated = false;
        var columnsLost = false;
        for (var index = 0; index <= text.Length && !truncated; index++)
        {
            if ((index & 0xfff) == 0)
            {
                cancellationToken.ThrowIfCancellationRequested();
            }
            var end = index == text.Length;
            var c = end ? '\n' : text[index];
            if (quoted)
            {
                if (end)
                {
                    break;
                }
                if (c == '"' && index + 1 < text.Length && text[index + 1] == '"')
                {
                    field.Append('"');
                    index++;
                }
                else if (c == '"')
                {
                    quoted = false;
                }
                else
                {
                    field.Append(c);
                }
                continue;
            }
            if (c == '"' && field.Length == 0)
            {
                quoted = true;
            }
            else if (c == delimiter || c == '\n')
            {
                if (row.Count < MaxColumns)
                {
                    row.Add(field.ToString());
                }
                else if (!columnsLost)
                {
                    columnsLost = true;
                    loss.Add($"Columns beyond {MaxColumns} were not imported.");
                }
                field.Clear();
                cells++;
                if (c != '\n' && cells > MaxCells)
                {
                    truncated = true;
                    loss.Add($"Rows beyond {MaxRows} rows or {MaxCells} cells were not imported.");
                    break;
                }
                if (c == '\n' && !(end && row.Count == 1 && row[0].Length == 0))
                {
                    if (rows.Count >= MaxRows || cells > MaxCells)
                    {
                        truncated = true;
                        loss.Add($"Rows beyond {MaxRows} rows or {MaxCells} cells were not imported.");
                        break;
                    }
                    rows.Add(row);
                    row = [];
                }
                else if (c == '\n')
                {
                    row = [];
                }
            }
            else
            {
                field.Append(c);
            }
        }
        if (quoted && !truncated)
        {
            loss.Add("The file ends inside a quoted field; the rest was read as that field.");
            row.Add(field.ToString());
            rows.Add(row);
        }
        if (rows.Count == 0)
        {
            throw new ImportPlanException("the file has no rows");
        }
        var width = rows.Max(r => r.Count);
        var table = new Block
        {
            Kind = "table",
            Rows = [.. rows.Select((r, number) => new Row
            {
                Header = number == 0,
                Cells = [.. r.Concat(Enumerable.Repeat(string.Empty, width - r.Count)).Select(value => (IList<Run>)(value.Length == 0 ? [] : [new Run { Text = value }]))],
            })],
        };
        return Plan(source, delimiter == ',' ? "csv" : "tsv", delimiter == ',' ? "text/csv" : "text/tab-separated-values", source.Title, ImportBuild.Render([table]), [.. loss.Distinct(StringComparer.Ordinal)]);
    }

    // ---- JSON ----

    public static ImportPlan Json(ImportSource source, ImportPlanLimits limits)
    {
        var raw = ImportBuild.ReadText(source, limits, "JSON").Trim();
        var loss = new List<string>();
        var text = raw;
        try
        {
            using var document = JsonDocument.Parse(raw, new JsonDocumentOptions { MaxDepth = ImportBuild.MaxNesting });
            var pretty = JsonSerializer.Serialize(document.RootElement, Pretty);
            if (Encoding.UTF8.GetByteCount(pretty) <= limits.MaxBodyBytes)
            {
                text = pretty;
            }
        }
        catch (JsonException)
        {
            loss.Add("The file is not valid JSON, or is nested too deeply; it is kept as it was written.");
        }
        return Plan(source, "json", "application/json", source.Title, ImportBuild.Render([new Block { Kind = "code", Language = "json", Text = text.Length == 0 ? " " : text }]), loss);
    }

    // ---- OPML ----

    public static ImportPlan Opml(ImportSource source, ImportPlanLimits limits, CancellationToken cancellationToken)
    {
        var body = ImportPlanner.ReadFileBounded(source.Path, limits.MaxBodyBytes);
        if (SafeXml.Validate(body, Math.Max(limits.MaxDepth, 32), 500_000) is { } error)
        {
            throw new ImportPlanException("OPML: " + error);
        }
        var root = SafeXml.Root(body);
        if (root.Name.LocalName != "opml")
        {
            throw new ImportPlanException("OPML input does not have an opml root element");
        }
        var count = 0;
        var loss = new List<string>();
        Block? List(IEnumerable<XElement> outlines)
        {
            var items = new List<ListItem>();
            foreach (var outline in outlines.Where(element => element.Name.LocalName == "outline"))
            {
                cancellationToken.ThrowIfCancellationRequested();
                if (++count > ImportBuild.MaxListItems)
                {
                    ImportBuild.AddUnique(loss, $"Outline items beyond {ImportBuild.MaxListItems} were not imported.");
                    break;
                }
                var text = outline.FindAttribute("text") ?? outline.FindAttribute("title") ?? string.Empty;
                var href = ImportBuild.SafeHref(outline.FindAttribute("url") ?? outline.FindAttribute("htmlUrl") ?? outline.FindAttribute("xmlUrl"));
                var blocks = new List<Block> { new() { Kind = "paragraph", Runs = text.Length == 0 ? null : [new Run { Text = text, Href = href }] } };
                if (List(outline.Elements()) is { } nested)
                {
                    blocks.Add(nested);
                }
                items.Add(new ListItem { Blocks = blocks });
            }
            return items.Count == 0 ? null : new Block { Kind = "list", Items = items };
        }
        var list = List(root.Children("body").SelectMany(element => element.Elements())) ?? throw new ImportPlanException("OPML has no outline items");
        var title = root.Children("head").SelectMany(element => element.Children("title")).FirstOrDefault()?.Value.Trim() is { Length: > 0 } head ? (head.Length > 200 ? head[..200] : head) : source.Title;
        return Plan(source, "opml", "text/x-opml", title, ImportBuild.Render([list]), loss);
    }

    // ---- Jupyter notebooks ----

    public static ImportPlan Notebook(ImportSource source, ImportPlanLimits limits, CancellationToken cancellationToken, List<byte[]>? imageBytes = null)
    {
        var raw = ImportPlanner.ReadFileBounded(source.Path, limits.MaxBodyBytes);
        JsonDocument document;
        try
        {
            document = JsonDocument.Parse(raw, new JsonDocumentOptions { MaxDepth = ImportBuild.MaxNesting });
        }
        catch (JsonException exception)
        {
            throw new ImportPlanException("notebook is not valid JSON: " + exception.Message, exception);
        }
        using (document)
        {
            var root = document.RootElement;
            if (root.ValueKind != JsonValueKind.Object || !root.TryGetProperty("cells", out var cells) || cells.ValueKind != JsonValueKind.Array)
            {
                throw new ImportPlanException("notebook has no cells; only nbformat 4 notebooks are supported");
            }
            var language = Language(root);
            var images = new ImageSet(imageBytes);
            var loss = new List<string> { "Notebook cell metadata and rich (HTML, widget) outputs are not preserved." };
            var markdown = new StringBuilder();
            var seen = 0;
            foreach (var cell in cells.EnumerateArray())
            {
                cancellationToken.ThrowIfCancellationRequested();
                if (++seen > MaxNotebookCells)
                {
                    loss.Add($"Cells beyond {MaxNotebookCells} were not imported.");
                    break;
                }
                var cellSource = Joined(cell, "source");
                switch (cell.TryGetProperty("cell_type", out var type) ? type.GetString() : null)
                {
                    case "markdown":
                        markdown.Append(cellSource.TrimEnd()).Append("\n\n");
                        break;
                    case "code":
                        Fence(markdown, language, cellSource);
                        if (cell.TryGetProperty("outputs", out var outputs) && outputs.ValueKind == JsonValueKind.Array)
                        {
                            foreach (var output in outputs.EnumerateArray())
                            {
                                Output(markdown, output, images, loss, cancellationToken);
                            }
                        }
                        break;
                    case "raw":
                        Fence(markdown, string.Empty, cellSource);
                        break;
                }
                if (markdown.Length > limits.MaxBodyBytes)
                {
                    throw new ImportPlanException("notebook text exceeds the configured byte limit");
                }
            }
            if (images.Refused)
            {
                loss.Add($"Output images beyond {ImportBuild.MaxImages} files or {ImportBuild.MaxImageBytes >> 20} MiB were not imported.");
            }
            if (images.Used.Count > 0)
            {
                loss.Add("Notebook output images are kept as files under the note, not inline.");
            }
            var text = markdown.ToString().Trim();
            return Plan(
                source,
                "ipynb",
                "application/x-ipynb+json",
                source.Title,
                new ImportBody { Encoding = "markdown", Text = text.Length == 0 ? " " : text },
                loss,
                images.Used.Select((asset, index) => ImportBuild.AssetItem(index + 1, asset)));
        }
    }

    private static string Language(JsonElement root)
    {
        if (root.TryGetProperty("metadata", out var metadata) && metadata.ValueKind == JsonValueKind.Object)
        {
            foreach (var (parent, name) in (ReadOnlySpan<(string, string)>)[("language_info", "name"), ("kernelspec", "language")])
            {
                if (metadata.TryGetProperty(parent, out var info) && info.ValueKind == JsonValueKind.Object && info.TryGetProperty(name, out var value) && value.ValueKind == JsonValueKind.String)
                {
                    var language = new string([.. value.GetString()!.Where(char.IsAsciiLetterOrDigit)]);
                    return language.Length <= 20 ? ImportBuild.Lower(language) : string.Empty;
                }
            }
        }
        return string.Empty;
    }

    /// <summary>A notebook text field: a string, or an array of lines.</summary>
    private static string Joined(JsonElement parent, string name)
    {
        if (!parent.TryGetProperty(name, out var value))
        {
            return string.Empty;
        }
        return value.ValueKind switch
        {
            JsonValueKind.String => value.GetString() ?? string.Empty,
            JsonValueKind.Array => string.Concat(value.EnumerateArray().Where(line => line.ValueKind == JsonValueKind.String).Select(line => line.GetString())),
            _ => string.Empty,
        };
    }

    private static string Clean(string value)
    {
        var plain = System.Text.RegularExpressions.Regex.Replace(value, "\u001b\\[[0-9;?]*[ -/]*[@-~]", string.Empty, System.Text.RegularExpressions.RegexOptions.None, TimeSpan.FromSeconds(1));
        var cleaned = new string([.. plain.Where(c => c >= 0x20 || c is '\t' or '\n')]);
        return cleaned.Length > MaxOutputChars ? cleaned[..MaxOutputChars] + "\n[output truncated]" : cleaned;
    }

    private static void Fence(StringBuilder into, string language, string code)
    {
        var text = Clean(code).TrimEnd('\n');
        var longest = 0;
        var run = 0;
        foreach (var c in text)
        {
            run = c == '`' ? run + 1 : 0;
            longest = Math.Max(longest, run);
        }
        var fence = new string('`', Math.Max(3, longest + 1));
        into.Append(fence).Append(language).Append('\n').Append(text).Append('\n').Append(fence).Append("\n\n");
    }

    private static void Output(StringBuilder into, JsonElement output, ImageSet images, List<string> loss, CancellationToken cancellationToken)
    {
        switch (output.TryGetProperty("output_type", out var type) ? type.GetString() : null)
        {
            case "stream":
                Fence(into, string.Empty, Joined(output, "text"));
                break;
            case "error":
                var name = output.TryGetProperty("ename", out var ename) ? ename.GetString() : "Error";
                var value = output.TryGetProperty("evalue", out var evalue) ? evalue.GetString() : string.Empty;
                Fence(into, string.Empty, $"{name}: {value}");
                break;
            case "execute_result" or "display_data":
                if (!output.TryGetProperty("data", out var data) || data.ValueKind != JsonValueKind.Object)
                {
                    break;
                }
                foreach (var mime in (string[])["image/png", "image/jpeg"])
                {
                    if (data.TryGetProperty(mime, out _))
                    {
                        var payload = new string([.. Joined(data, mime).Where(c => !char.IsWhiteSpace(c))]);
                        var bytes = new byte[payload.Length / 4 * 3 + 3]; // byte[]: the decoded image
                        if (Convert.TryFromBase64String(payload, bytes, out var written) && written > 0 && images.FromData(bytes[..written], cancellationToken) is { } asset)
                        {
                            into.Append("*Output image: ").Append(asset.File.FileName).Append("*\n\n");
                        }
                        else
                        {
                            ImportBuild.AddUnique(loss, "An output image was unsupported or over the limits and was not imported.");
                        }
                    }
                }
                if (data.TryGetProperty("text/plain", out _))
                {
                    Fence(into, string.Empty, Joined(data, "text/plain"));
                }
                break;
        }
    }
}
