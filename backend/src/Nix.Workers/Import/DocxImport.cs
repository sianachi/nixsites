using System.Globalization;
using System.IO.Compression;
using System.Text;
using System.Text.Json;
using System.Xml;
using Nix.Workers.Files;
using Nix.Workers.Render;

namespace Nix.Workers.Import;

/// <summary>
/// Reads a DOCX into a nix-render tree plus its embedded images as child files. XML is read
/// through <see cref="SafeXml"/>: names matched by their local part, and any document type refused
/// outright, so no entity can expand.
/// </summary>
internal static class DocxImport
{
    public const string MediaType = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
    private const int MaxXmlTokens = 500_000;
    private const int MaxListLevel = 8;
    private const int MaxNotes = 5000;

    public static ImportPlan Parse(ImportSource source, ImportPlanLimits limits, CancellationToken cancellationToken)
    {
        using var archive = ImportArchive.Open(source.Path, limits, allowNixFileVersions: false);
        var document = ImportArchive.ReadEntry(archive, "word/document.xml", limits.MaxBodyBytes);
        var maxDepth = Math.Max(limits.MaxDepth, 32);
        if (SafeXml.Validate(document, maxDepth, MaxXmlTokens) is { } documentError)
        {
            throw new ImportPlanException("DOCX document.xml: " + documentError);
        }
        var (links, imageTargets) = ReadRelationships(archive, limits, maxDepth);
        var numbering = ReadNumbering(archive, limits, maxDepth);
        var styles = ReadStyles(archive, limits, maxDepth);
        var notes = ReadNotes(archive, "word/footnotes.xml", "footnote", limits, maxDepth);
        foreach (var (key, text) in ReadNotes(archive, "word/endnotes.xml", "endnote", limits, maxDepth))
        {
            notes[key] = text;
        }
        var assets = new Dictionary<string, (string SourceId, ImportFile File)>(StringComparer.Ordinal);
        // Each member is inspected once, however many relationships name it.
        var inspected = new Dictionary<string, ImportFile?>(StringComparer.Ordinal);
        foreach (var (relationId, target) in imageTargets)
        {
            cancellationToken.ThrowIfCancellationRequested();
            if (!inspected.TryGetValue(target, out var file))
            {
                var entry = ImportArchive.Find(archive, target);
                inspected[target] = file = entry is null ? null : InspectAsset(entry, target[(target.LastIndexOf('/') + 1)..], cancellationToken);
            }
            if (file is not null)
            {
                assets[relationId] = (string.Empty, file);
            }
        }
        // Source identifiers come from sorted archive paths, so a retry produces the same plan and checksum.
        // shortcut: ordinal UTF-16 order, which differs from Go's byte order only between astral and U+E000+ characters in a member name.
        var order = assets.Keys
            .OrderBy(id => assets[id].File.AssetPath, StringComparer.Ordinal)
            .ThenBy(id => id, StringComparer.Ordinal)
            .ToList();
        for (var index = 0; index < order.Count; index++)
        {
            assets[order[index]] = (string.Create(CultureInfo.InvariantCulture, $"asset-{index + 1:D4}"), assets[order[index]].File);
        }

        var parser = new DocxParser(links, assets, numbering, styles, notes);
        foreach (var entry in archive.Entries)
        {
            parser.Report(entry.FullName);
        }
        parser.Parse(document);
        parser.AppendNotes();
        var items = new List<ImportItem>
        {
            ImportPlanner.NoteItem("root", null, 0, source.Title, ImportBuild.Render(parser.Blocks, limits.MaxPlanBytes)),
            ImportPlanner.OriginalItem(source, MediaType, 0),
        };
        for (var index = 0; index < parser.UsedAssets.Count; index++)
        {
            var (sourceId, file) = parser.UsedAssets[index];
            items.Add(new ImportItem
            {
                SourceId = sourceId,
                ParentSourceId = "root",
                Order = index + 1,
                Title = file.FileName,
                ItemType = "file",
                FinalLifecycleState = "active",
                File = file,
            });
        }
        if (parser.UsedAssets.Count > 0)
        {
            parser.Lose("DOCX inline image anchoring is approximated as a document block while the original image bytes are retained as child files.");
        }
        return new ImportPlan
        {
            Version = ImportPlan.CurrentVersion,
            Format = "docx",
            Title = source.Title,
            SourceSha256 = source.Sha256,
            Items = items,
            Loss = parser.Loss,
            Omissions = parser.Omissions,
        };
    }

    internal static ImportFile? InspectAsset(ZipArchiveEntry entry, string fileName, CancellationToken cancellationToken)
    {
        FileMetadata metadata;
        string digest;
        try
        {
            (metadata, digest, _) = ImportArchive.Inspect(entry, cancellationToken);
        }
        catch (Exception exception) when (exception is InvalidDataException or IOException)
        {
            return null;
        }
        if (metadata.Malformed || !metadata.MediaType.StartsWith("image/", StringComparison.Ordinal))
        {
            return null;
        }
        return new ImportFile
        {
            SourceKind = "asset",
            AssetPath = entry.FullName,
            FileName = fileName,
            MediaType = metadata.MediaType,
            ByteLength = entry.Length,
            Sha256 = digest,
            Previewable = metadata.Previewable,
            PixelWidth = metadata.Width,
            PixelHeight = metadata.Height,
        };
    }

    /// <summary>An optional small part, validated like the main document; null when the archive has none.</summary>
    private static byte[]? ReadOptionalXml(ZipArchive archive, string name, string label, ImportPlanLimits limits, int maxDepth)
    {
        if (ImportArchive.Find(archive, name) is null)
        {
            return null;
        }
        var body = ImportArchive.ReadEntry(archive, name, Math.Min(limits.MaxEntryBytes, 2 << 20));
        return SafeXml.Validate(body, maxDepth, MaxXmlTokens) is { } error ? throw new ImportPlanException(label + ": " + error) : body;
    }

    private static (Dictionary<string, string> Links, Dictionary<string, string> Images) ReadRelationships(ZipArchive archive, ImportPlanLimits limits, int maxDepth)
    {
        var links = new Dictionary<string, string>(StringComparer.Ordinal);
        var images = new Dictionary<string, string>(StringComparer.Ordinal);
        if (ReadOptionalXml(archive, "word/_rels/document.xml.rels", "DOCX relationships", limits, maxDepth) is not { } body)
        {
            return (links, images);
        }
        foreach (var relation in SafeXml.Root(body).Children("Relationship"))
        {
            var id = relation.AttributeValue("Id");
            var type = relation.AttributeValue("Type");
            var target = relation.AttributeValue("Target");
            var mode = relation.AttributeValue("TargetMode");
            if (type.EndsWith("/hyperlink", StringComparison.Ordinal) && string.Equals(mode, "External", StringComparison.OrdinalIgnoreCase))
            {
                if (ExternalLink(target) is { } link)
                {
                    links[id] = link;
                }
                continue;
            }
            if (!type.EndsWith("/image", StringComparison.Ordinal) || mode.Length != 0)
            {
                continue;
            }
            if (ImageTarget(target) is { } image)
            {
                images[id] = image;
            }
        }
        return (links, images);
    }

    /// <summary>
    /// An http(s) link without credentials or fragment. shortcut: Go re-serialised the link through
    /// net/url; this keeps the source spelling with only the scheme lowercased, which is what that
    /// produced for ordinary links. Upgrade if a link with unusual escaping must match byte for byte.
    /// </summary>
    private static string? ExternalLink(string target)
    {
        if (target.Contains('#', StringComparison.Ordinal) || target.Any(c => c < 0x20 || c == 0x7f || c == ' ')
            || !Uri.TryCreate(target, UriKind.Absolute, out var uri) || uri.Scheme is not ("http" or "https") || uri.UserInfo.Length != 0)
        {
            return null;
        }
        var colon = target.IndexOf(':', StringComparison.Ordinal);
        return uri.Scheme + target[colon..];
    }

    /// <summary>A relative target that resolves under word/media/, as Go's url and path rules resolved it.</summary>
    private static string? ImageTarget(string target)
    {
        if (target.Contains('\\', StringComparison.Ordinal) || target.Contains('?', StringComparison.Ordinal) || target.Contains('#', StringComparison.Ordinal)
            || target.StartsWith('/') || target.Any(c => c < 0x20 || c == 0x7f))
        {
            return null;
        }
        var slash = target.IndexOf('/', StringComparison.Ordinal);
        if ((slash < 0 ? target : target[..slash]).Contains(':', StringComparison.Ordinal))
        {
            // A scheme, or a colon Go's url.Parse refused in the first segment.
            return null;
        }
        if (Unescape(target) is not { } decoded || decoded.StartsWith('/') || ImportArchive.CleanPath(decoded).StartsWith("../", StringComparison.Ordinal))
        {
            return null;
        }
        var resolved = ImportArchive.CleanPath("word/" + decoded);
        return resolved.StartsWith("word/media/", StringComparison.Ordinal) && !resolved.Contains('\\', StringComparison.Ordinal) ? resolved : null;
    }

    /// <summary>url.PathUnescape: %XX sequences decoded as UTF-8 bytes, a malformed escape refused.</summary>
    private static string? Unescape(string value)
    {
        if (!value.Contains('%', StringComparison.Ordinal))
        {
            return value;
        }
        var bytes = new List<byte>();
        var text = Encoding.UTF8.GetBytes(value);
        for (var index = 0; index < text.Length; index++)
        {
            if (text[index] != '%')
            {
                bytes.Add(text[index]);
                continue;
            }
            if (index + 2 >= text.Length || !byte.TryParse(Encoding.ASCII.GetString(text, index + 1, 2), NumberStyles.AllowHexSpecifier, CultureInfo.InvariantCulture, out var decoded))
            {
                return null;
            }
            bytes.Add(decoded);
            index += 2;
        }
        return Encoding.UTF8.GetString([.. bytes]);
    }

    /// <summary>One list level: whether it counts, where it starts, and the box it draws when the list is a task list ("open", "done" or empty).</summary>
    private sealed record NumLevel(bool Ordered, int Start, string Task);

    private static readonly NumLevel BulletLevel = new(false, 1, string.Empty);

    private static Dictionary<string, Dictionary<int, NumLevel>> ReadNumbering(ZipArchive archive, ImportPlanLimits limits, int maxDepth)
    {
        var result = new Dictionary<string, Dictionary<int, NumLevel>>(StringComparer.Ordinal);
        if (ReadOptionalXml(archive, "word/numbering.xml", "DOCX numbering", limits, maxDepth) is not { } body)
        {
            return result;
        }
        var document = SafeXml.Root(body);
        var abstracts = new Dictionary<string, Dictionary<int, NumLevel>>(StringComparer.Ordinal);
        foreach (var value in document.Children("abstractNum"))
        {
            var levels = new Dictionary<int, NumLevel>();
            foreach (var level in value.Children("lvl"))
            {
                var levelNumber = XmlInt(level.AttributeValue("ilvl"));
                var format = level.Children("numFmt").LastOrDefault()?.AttributeValue("val") ?? string.Empty;
                var text = level.Children("lvlText").LastOrDefault()?.AttributeValue("val") ?? string.Empty;
                var ordered = format.Length != 0 && format is not ("bullet" or "none");
                var task = ordered ? string.Empty : text switch { "☐" => "open", "☒" or "☑" or "✓" or "✔" => "done", _ => string.Empty };
                var start = level.Children("start").LastOrDefault() is { } startElement ? Atoi(startElement.AttributeValue("val")) : 1;
                if (levelNumber is >= 0 and <= MaxListLevel)
                {
                    levels[(int)levelNumber] = new NumLevel(ordered, start, task);
                }
            }
            abstracts[value.AttributeValue("abstractNumId")] = levels;
        }
        foreach (var value in document.Children("num"))
        {
            var abstractId = string.Empty;
            foreach (var reference in value.Children("abstractNumId"))
            {
                abstractId = reference.FindAttribute("val") ?? abstractId;
            }
            var levels = new Dictionary<int, NumLevel>(abstracts.GetValueOrDefault(abstractId) ?? []);
            foreach (var overrideLevel in value.Children("lvlOverride"))
            {
                var levelNumber = Atoi(overrideLevel.AttributeValue("ilvl"));
                if (overrideLevel.Children("startOverride").LastOrDefault() is { } startOverride && levels.TryGetValue(levelNumber, out var existing))
                {
                    levels[levelNumber] = existing with { Start = Atoi(startOverride.AttributeValue("val")) };
                }
            }
            result[value.AttributeValue("numId")] = levels;
        }
        return result;
    }

    /// <summary>The style names (letters and digits, lower case) by style id, so "heading 2" and "Heading2" read alike.</summary>
    private static Dictionary<string, string> ReadStyles(ZipArchive archive, ImportPlanLimits limits, int maxDepth)
    {
        var result = new Dictionary<string, string>(StringComparer.Ordinal);
        if (ReadOptionalXml(archive, "word/styles.xml", "DOCX styles", limits, maxDepth) is { } body)
        {
            foreach (var style in SafeXml.Root(body).Children("style"))
            {
                result[style.AttributeValue("styleId")] = Normalize(style.Children("name").LastOrDefault()?.AttributeValue("val") ?? string.Empty);
            }
        }
        return result;
    }

    private static string Normalize(string value) => new([.. value.Where(char.IsLetterOrDigit).Select(char.ToLowerInvariant)]);

    /// <summary>Footnote and endnote bodies as plain text by "kind:id", separators left out. shortcut: formatting inside a note is dropped.</summary>
    private static Dictionary<string, string> ReadNotes(ZipArchive archive, string name, string kind, ImportPlanLimits limits, int maxDepth)
    {
        var result = new Dictionary<string, string>(StringComparer.Ordinal);
        if (ReadOptionalXml(archive, name, "DOCX " + kind + "s", limits, maxDepth) is not { } body)
        {
            return result;
        }
        foreach (var note in SafeXml.Root(body).Children(kind).Take(MaxNotes))
        {
            if (note.AttributeValue("type") is "separator" or "continuationSeparator" or "continuationNotice")
            {
                continue;
            }
            var paragraphs = note.Descendants().Where(element => element.Name.LocalName == "p")
                .Select(paragraph => string.Concat(paragraph.Descendants().Where(element => element.Name.LocalName == "t").Select(element => element.Value)).Trim())
                .Where(text => text.Length > 0);
            result[kind + ":" + note.AttributeValue("id")] = string.Join(' ', paragraphs);
        }
        return result;
    }

    /// <summary>encoding/xml's int attribute: empty is zero, otherwise a trimmed base-10 integer or an error.</summary>
    private static long XmlInt(string value)
    {
        if (value.Length == 0)
        {
            return 0;
        }
        return long.TryParse(value.Trim(), NumberStyles.AllowLeadingSign, CultureInfo.InvariantCulture, out var number)
            ? number
            : throw new ImportPlanException("DOCX numbering: strconv.ParseInt: parsing \"" + value + "\": invalid syntax");
    }

    /// <summary>strconv.Atoi as the parser used it: a syntax error is zero, an out-of-range value saturates.</summary>
    internal static int Atoi(string value)
    {
        if (int.TryParse(value, NumberStyles.AllowLeadingSign, CultureInfo.InvariantCulture, out var number))
        {
            return number;
        }
        var digits = value.TrimStart('+', '-');
        if (digits.Length > 0 && value.Length - digits.Length == 1 && digits.All(char.IsAsciiDigit))
        {
            return value[0] == '-' ? int.MinValue : int.MaxValue;
        }
        return 0;
    }

    private sealed class DocxParser(
        Dictionary<string, string> links,
        Dictionary<string, (string SourceId, ImportFile File)> assets,
        Dictionary<string, Dictionary<int, NumLevel>> numbering,
        Dictionary<string, string> styles,
        Dictionary<string, string> notes)
    {
        private static readonly string[] Marks = ["bold", "italic", "underline", "strike", "code", "highlight", "superscript", "subscript"];
        private static readonly string[] MonospaceFonts = ["courier", "consolas", "menlo", "monaco", "mono", "lucida console", "cascadia"];
        private static readonly HashSet<string> QuoteStyles = ["quote", "blocktext", "intensequote", "blockquote", "blockquotation"];
        private static readonly HashSet<string> CodeStyles = ["sourcecode", "verbatimchar", "htmlpreformatted", "htmlcode", "code", "codechar", "preformattedtext", "htmltypewriter"];
        private readonly HashSet<string> _used = new(StringComparer.Ordinal);
        private readonly List<(Block List, int Level, string NumId, bool Ordered)> _lists = [];
        private readonly Dictionary<(string NumId, int Level), int> _counts = [];
        private readonly List<string> _noteTexts = [];
        private HashSet<string> _runMarks = new(StringComparer.Ordinal);
        private Table? _table;
        private int _tableDepth;
        private int _tableCells;
        private Paragraph? _paragraph;
        private string _hyperlink = string.Empty;
        private bool? _pendingTask;
        private bool _inRunProps;
        private bool _inParaProps;
        private bool _inText;

        public List<Block> Blocks { get; } = [];

        public List<(string SourceId, ImportFile File)> UsedAssets { get; } = [];

        public List<string> Loss { get; } = [];

        public List<string> Omissions { get; } = [];

        public void Lose(string value) => ImportBuild.AddUnique(Loss, value);

        public void Report(string name)
        {
            if (name.StartsWith("word/header", StringComparison.Ordinal) && name.EndsWith(".xml", StringComparison.Ordinal))
            {
                ImportBuild.AddUnique(Omissions, "DOCX headers are retained only in the original file.");
            }
            else if (name.StartsWith("word/footer", StringComparison.Ordinal) && name.EndsWith(".xml", StringComparison.Ordinal))
            {
                ImportBuild.AddUnique(Omissions, "DOCX footers are retained only in the original file.");
            }
            else if (name == "word/comments.xml")
            {
                ImportBuild.AddUnique(Omissions, "DOCX comments are retained only in the original file.");
            }
            else if (name == "word/styles.xml")
            {
                Lose("DOCX named styles beyond headings, quotes and code are approximated using editable note formatting.");
            }
        }

        /// <summary>The notes the text referred to, as a final numbered "Notes" section.</summary>
        public void AppendNotes()
        {
            if (_noteTexts.Count == 0)
            {
                return;
            }
            ImportBuild.AppendNotes(Blocks, _noteTexts);
            Lose("DOCX footnotes and endnotes are listed at the end of the note as plain text.");
        }

        public void Parse(byte[] document)
        {
            try
            {
                using var reader = SafeXml.Open(document);
                while (reader.Read())
                {
                    switch (reader.NodeType)
                    {
                        case XmlNodeType.Element:
                            var name = reader.LocalName;
                            var empty = reader.IsEmptyElement;
                            Start(name, reader);
                            if (empty)
                            {
                                End(name);
                            }
                            break;
                        case XmlNodeType.EndElement:
                            End(reader.LocalName);
                            break;
                        case XmlNodeType.Text or XmlNodeType.CDATA or XmlNodeType.Whitespace or XmlNodeType.SignificantWhitespace
                            when _inText && _paragraph is not null:
                            AppendText(reader.Value);
                            break;
                    }
                }
            }
            catch (XmlException exception)
            {
                throw new ImportPlanException("DOCX document.xml: " + exception.Message, exception);
            }
        }

        private static bool Off(string value) => value is "0" or "false" or "off" or "none";

        private void Start(string name, XmlReader element)
        {
            switch (name)
            {
                case "tbl":
                    _tableDepth++;
                    _lists.Clear();
                    if (_tableDepth == 1)
                    {
                        _table = new Table();
                    }
                    else
                    {
                        Lose("Nested DOCX tables are flattened into their containing cell.");
                    }
                    break;
                case "tr":
                    if (_table is not null && _tableDepth == 1)
                    {
                        _table.CurrentRow = [];
                    }
                    break;
                case "tc":
                    if (_table is not null && _tableDepth == 1)
                    {
                        _table.CurrentCell = [];
                        _table.InCell = true;
                        _lists.Clear();
                    }
                    break;
                case "p":
                    _paragraph = new Paragraph { Task = _pendingTask };
                    _pendingTask = null;
                    break;
                case "pPr":
                    _inParaProps = true;
                    break;
                case "r":
                    _runMarks = new HashSet<string>(StringComparer.Ordinal);
                    break;
                case "rPr":
                    _inRunProps = true;
                    break;
                case "b" or "i" or "u" or "strike" or "dstrike":
                    if (_inRunProps)
                    {
                        var mark = name switch { "b" => "bold", "i" => "italic", "u" => "underline", _ => "strike" };
                        if (Off(element.AttributeValue("val")))
                        {
                            _runMarks.Remove(mark);
                        }
                        else
                        {
                            _runMarks.Add(mark);
                        }
                    }
                    break;
                case "highlight":
                    if (_inRunProps && !Off(element.AttributeValue("val")))
                    {
                        _runMarks.Add("highlight");
                    }
                    break;
                case "shd":
                    if (_inRunProps && !_inParaProps && element.AttributeValue("fill") is not ("" or "auto" or "FFFFFF" or "ffffff"))
                    {
                        _runMarks.Add("highlight");
                    }
                    break;
                case "vertAlign":
                    if (_inRunProps && element.AttributeValue("val") is "superscript" or "subscript")
                    {
                        _runMarks.Add(element.AttributeValue("val"));
                    }
                    break;
                case "rStyle":
                    if (_inRunProps && IsCodeStyle(element.AttributeValue("val")))
                    {
                        _runMarks.Add("code");
                    }
                    break;
                case "rFonts":
                    if (_inRunProps && MonospaceFonts.Any(font => element.AttributeValue("ascii").Contains(font, StringComparison.OrdinalIgnoreCase)))
                    {
                        _runMarks.Add("code");
                    }
                    break;
                case "pStyle":
                    if (_inParaProps && _paragraph is not null)
                    {
                        _paragraph.Style = element.AttributeValue("val");
                    }
                    break;
                case "pBdr":
                    if (_inParaProps && _paragraph is not null)
                    {
                        _paragraph.HasBorder = true;
                    }
                    break;
                case "rect":
                    if (_paragraph is not null && element.AttributeValue("hr") is "t" or "true")
                    {
                        _paragraph.Rule = true;
                    }
                    break;
                case "checkbox":
                    SetTask(false);
                    break;
                case "checked":
                    if (!Off(element.AttributeValue("val")))
                    {
                        SetTask(true);
                    }
                    break;
                case "footnoteReference" or "endnoteReference":
                    AddNote(name[..^"Reference".Length] + ":" + element.AttributeValue("id"));
                    break;
                case "numId":
                    if (_inParaProps && _paragraph is not null)
                    {
                        _paragraph.NumId = element.AttributeValue("val");
                    }
                    break;
                case "ilvl":
                    if (_inParaProps && _paragraph is not null)
                    {
                        _paragraph.Level = Atoi(element.AttributeValue("val"));
                    }
                    break;
                case "hyperlink":
                    _hyperlink = links.GetValueOrDefault(element.AttributeValue("id")) ?? string.Empty;
                    break;
                case "t":
                    _inText = true;
                    break;
                case "tab":
                    AppendText("\t");
                    break;
                case "br":
                    _paragraph?.Runs.Add(new Run { Text = "\n" });
                    break;
                case "blip":
                    _paragraph?.Images.Add(element.AttributeValue("embed"));
                    break;
                case "gridSpan" or "vMerge":
                    Lose("Merged DOCX table cells are flattened into ordinary cells.");
                    break;
                case "sectPr":
                    Lose("DOCX page size, margins, columns, and section layout are not preserved in the editable note.");
                    break;
                case "fldSimple" or "instrText":
                    Lose("DOCX dynamic fields are imported as their visible text where available.");
                    break;
                case "altChunk" or "object" or "oleObject":
                    ImportBuild.AddUnique(Omissions, "Embedded DOCX objects and alternate content are retained only in the original file.");
                    break;
            }
        }

        private void SetTask(bool isChecked)
        {
            if (_paragraph is not null)
            {
                _paragraph.Task = isChecked;
            }
            else
            {
                _pendingTask = isChecked;
            }
        }

        private void AddNote(string key)
        {
            if (_paragraph is null || !notes.TryGetValue(key, out var text) || _noteTexts.Count >= MaxNotes)
            {
                return;
            }
            _noteTexts.Add(text);
            _paragraph.Runs.Add(new Run { Text = string.Create(CultureInfo.InvariantCulture, $"[{_noteTexts.Count}]"), Styles = ["superscript"] });
        }

        private string StyleName(string id) => styles.GetValueOrDefault(id) ?? string.Empty;

        private bool IsCodeStyle(string id) => CodeStyles.Contains(Normalize(id)) || CodeStyles.Contains(StyleName(id));

        private void End(string name)
        {
            switch (name)
            {
                case "t":
                    _inText = false;
                    break;
                case "rPr":
                    _inRunProps = false;
                    break;
                case "pPr":
                    _inParaProps = false;
                    break;
                case "hyperlink":
                    _hyperlink = string.Empty;
                    break;
                case "p":
                    FinishParagraph();
                    break;
                case "tc":
                    if (_table is not null && _tableDepth == 1)
                    {
                        if (++_tableCells > ImportBuild.MaxCells)
                        {
                            throw new ImportPlanException($"DOCX tables exceed {ImportBuild.MaxCells} cells");
                        }
                        if (_table.CurrentCell.Count == 0)
                        {
                            _table.CurrentCell.Add(new Block { Kind = "paragraph" });
                        }
                        _table.CurrentRow.Add(_table.CurrentCell);
                        _table.CurrentCell = [];
                        _table.InCell = false;
                        _lists.Clear();
                    }
                    break;
                case "tr":
                    if (_table is not null && _tableDepth == 1 && _table.CurrentRow.Count > 0)
                    {
                        _table.Rows.Add(_table.CurrentRow);
                        _table.CurrentRow = [];
                    }
                    break;
                case "tbl":
                    if (_tableDepth == 1)
                    {
                        FinishTable();
                    }
                    if (_tableDepth > 0)
                    {
                        _tableDepth--;
                    }
                    _lists.Clear();
                    break;
            }
        }

        private void AppendText(string text)
        {
            if (_paragraph is null || text.Length == 0)
            {
                return;
            }
            // Word underlines links by convention; that is the link's look, not an underline the writer chose.
            var styles = Marks.Where(mark => _runMarks.Contains(mark) && (mark != "underline" || _hyperlink.Length == 0)).ToList();
            _paragraph.Runs.Add(new Run { Text = text, Href = _hyperlink, Styles = styles.Count == 0 ? null : styles });
        }

        private void FinishParagraph()
        {
            if (_paragraph is null)
            {
                return;
            }
            var current = _paragraph;
            _paragraph = null;
            var task = current.Task;
            StripTaskGlyph(current, ref task);
            var node = new Block { Kind = "paragraph", Runs = current.Runs };
            var styleId = Normalize(current.Style);
            var styleName = StyleName(current.Style);
            var level = HeadingLevel(current.Style.ToUpperInvariant()) ?? HeadingLevel(styleName.ToUpperInvariant());
            if (level is { } headingLevel)
            {
                node.Kind = "heading";
                node.Level = headingLevel;
            }
            var hasText = current.Runs.Any(run => run.Text.Trim().Length > 0);
            var isRule = current.Rule || (current.HasBorder && !hasText && current.Images.Count == 0);
            if (isRule)
            {
                AppendBlock(new Block { Kind = "rule" });
            }
            else if (current.NumId.Length != 0)
            {
                AddListItem(current, node, task);
            }
            else if (task is not null)
            {
                AddListItem(current, node, task);
            }
            else if (level is null && (CodeStyles.Contains(styleId) || CodeStyles.Contains(styleName) || AllCode(current.Runs)))
            {
                AppendCode(string.Concat(current.Runs.Select(run => run.Text)));
            }
            else if (level is null && (QuoteStyles.Contains(styleId) || QuoteStyles.Contains(styleName)))
            {
                var container = Container();
                if (container.Count > 0 && container[^1] is { Kind: "quote" } quote)
                {
                    quote.Blocks!.Add(node);
                }
                else
                {
                    AppendBlock(new Block { Kind = "quote", Blocks = [node] });
                }
            }
            else
            {
                AppendBlock(node);
            }
            foreach (var relationId in current.Images)
            {
                if (!assets.TryGetValue(relationId, out var asset))
                {
                    Lose("An embedded DOCX image was unsupported or malformed and remains only in the retained original file.");
                    continue;
                }
                if (_used.Add(relationId))
                {
                    UsedAssets.Add(asset);
                }
                AppendBlock(new Block { Kind = "image", Src = "nix-file:" + asset.SourceId, Alt = asset.File.FileName, Width = asset.File.PixelWidth ?? 0 });
            }
        }

        private static int? HeadingLevel(string style) =>
            style.StartsWith("HEADING", StringComparison.Ordinal)
            && int.TryParse(style["HEADING".Length..], NumberStyles.AllowLeadingSign, CultureInfo.InvariantCulture, out var level) && level is >= 1 and <= 6
                ? level
                : null;

        /// <summary>A paragraph whose every run is monospace is a code line.</summary>
        private static bool AllCode(List<Run> runs)
        {
            var text = runs.Where(run => run.Text != "\n" && run.Text.Trim().Length > 0).ToList();
            return text.Count > 0 && text.All(run => run.Has("code"));
        }

        private void AppendCode(string text)
        {
            var container = Container();
            if (container.Count > 0 && container[^1] is { Kind: "code" } code)
            {
                code.AppendText("\n" + text);
                return;
            }
            AppendBlock(new Block { Kind = "code", Text = text });
        }

        /// <summary>Drops the box a task item starts with ("☐", "☒") and keeps whether it was ticked.</summary>
        private static void StripTaskGlyph(Paragraph paragraph, ref bool? task)
        {
            if (paragraph.Runs.Count == 0 || paragraph.Runs[0].Text.Length == 0 || paragraph.Runs[0].Text[0] is not ('☐' or '☒' or '☑'))
            {
                return;
            }
            var first = paragraph.Runs[0];
            task ??= first.Text[0] != '☐';
            first.Text = first.Text[1..].TrimStart();
            if (first.Text.Length == 0)
            {
                paragraph.Runs.RemoveAt(0);
                if (paragraph.Runs.Count > 0)
                {
                    paragraph.Runs[0].Text = paragraph.Runs[0].Text.TrimStart();
                }
            }
        }

        private List<Block> Container() => _table is { InCell: true } ? _table.CurrentCell : Blocks;

        /// <summary>
        /// Puts the paragraph in the open list of its level, or opens one: deeper levels nest in the last item
        /// above, a shallower level closes the deeper lists, and a numbered list that changes its number
        /// definition starts anew. Bullets of different definitions at one level stay one list.
        /// </summary>
        private void AddListItem(Paragraph paragraph, Block content, bool? task)
        {
            var level = Math.Clamp(paragraph.Level, 0, MaxListLevel);
            var info = numbering.GetValueOrDefault(paragraph.NumId)?.GetValueOrDefault(level) ?? BulletLevel;
            var numId = paragraph.NumId.Length == 0 ? "task" : paragraph.NumId;
            task ??= info.Task.Length == 0 ? null : info.Task == "done";
            while (_lists.Count > 0 && _lists[^1].Level > level)
            {
                _lists.RemoveAt(_lists.Count - 1);
            }
            if (_lists.Count > 0 && _lists[^1].Level == level && (_lists[^1].Ordered != info.Ordered || (info.Ordered && _lists[^1].NumId != numId)))
            {
                _lists.RemoveAt(_lists.Count - 1);
            }
            for (var deeper = level + 1; deeper <= MaxListLevel; deeper++)
            {
                _counts.Remove((numId, deeper));
            }
            var item = new ListItem { Blocks = [content], Checked = task };
            var seen = _counts.GetValueOrDefault((numId, level));
            _counts[(numId, level)] = seen + 1;
            if (_lists.Count > 0 && _lists[^1].Level == level)
            {
                _lists[^1].List.Items!.Add(item);
                return;
            }
            var start = info.Start + seen;
            var list = new Block { Kind = "list", Ordered = info.Ordered, Start = info.Ordered && start > 1 ? start : 0, Items = [item] };
            if (_lists.Count > 0)
            {
                _lists[^1].List.Items![^1].Blocks.Add(list);
            }
            else
            {
                Container().Add(list);
            }
            _lists.Add((list, level, numId, info.Ordered));
        }

        private void AppendBlock(Block node)
        {
            _lists.Clear();
            Container().Add(node);
        }

        private void FinishTable()
        {
            if (_table is null)
            {
                return;
            }
            var current = _table;
            _table = null;
            if (current.Rows.Count == 0)
            {
                return;
            }
            var rows = new List<Row>(current.Rows.Count);
            foreach (var row in current.Rows)
            {
                var cells = new List<IList<Run>>(row.Count);
                foreach (var content in row)
                {
                    // A cell holds runs only; its paragraphs are joined by line breaks. No runs at all stays null, as Go's nil slice.
                    List<Run>? runs = null;
                    for (var index = 0; index < content.Count; index++)
                    {
                        if (index > 0)
                        {
                            (runs ??= []).Add(new Run { Text = "\n" });
                        }
                        if (content[index].Runs is { Count: > 0 } blockRuns)
                        {
                            (runs ??= []).AddRange(blockRuns);
                        }
                    }
                    cells.Add(runs!);
                }
                rows.Add(new Row { Cells = cells });
            }
            Blocks.Add(new Block { Kind = "table", Rows = rows });
        }

        private sealed class Paragraph
        {
            public string Style { get; set; } = string.Empty;

            public string NumId { get; set; } = string.Empty;

            public int Level { get; set; }

            public bool? Task { get; set; }

            public bool Rule { get; set; }

            public bool HasBorder { get; set; }

            public List<Run> Runs { get; } = [];

            public List<string> Images { get; } = [];
        }

        private sealed class Table
        {
            public List<List<List<Block>>> Rows { get; } = [];

            public List<List<Block>> CurrentRow { get; set; } = [];

            public List<Block> CurrentCell { get; set; } = [];

            public bool InCell { get; set; }
        }
    }
}

/// <summary>Writes a render tree, leaving out every member that holds nothing.</summary>
internal static class RenderJson
{
    public static byte[] Write(IList<Block> blocks, long maxBytes) => WorkerJson.Write(writer =>
    {
        writer.WriteStartObject();
        writer.WriteString("format", RenderTree.Format);
        writer.WriteNumber("version", RenderTree.Version);
        writer.WritePropertyName("blocks");
        Blocks(writer, blocks);
        writer.WriteStartArray("losses");
        writer.WriteEndArray();
        writer.WriteEndObject();
    }, maxBytes);

    private static void Blocks(Utf8JsonWriter writer, IList<Block>? blocks)
    {
        if (blocks is null)
        {
            writer.WriteNullValue();
            return;
        }
        writer.WriteStartArray();
        foreach (var block in blocks)
        {
            writer.WriteStartObject();
            writer.WriteString("kind", block.Kind);
            if (block.Runs is { Count: > 0 })
            {
                writer.WritePropertyName("runs");
                Runs(writer, block.Runs);
            }
            OptionalNumber(writer, "level", block.Level);
            OptionalString(writer, "align", block.Align);
            OptionalString(writer, "tone", block.Tone);
            if (block.Language is not null)
            {
                writer.WriteString("language", block.Language);
            }
            OptionalString(writer, "text", block.Text);
            OptionalString(writer, "renderFile", block.RenderFile);
            OptionalString(writer, "src", block.Src);
            OptionalString(writer, "alt", block.Alt);
            OptionalString(writer, "file", block.File);
            OptionalNumber(writer, "width", block.Width);
            if (block.Ordered)
            {
                writer.WriteBoolean("ordered", true);
            }
            OptionalNumber(writer, "start", block.Start);
            if (block.Items is { Count: > 0 })
            {
                writer.WriteStartArray("items");
                foreach (var item in block.Items)
                {
                    writer.WriteStartObject();
                    if (item.Checked is { } isChecked)
                    {
                        writer.WriteBoolean("checked", isChecked);
                    }
                    writer.WritePropertyName("blocks");
                    Blocks(writer, item.Blocks);
                    writer.WriteEndObject();
                }
                writer.WriteEndArray();
            }
            if (block.Rows is { Count: > 0 })
            {
                writer.WriteStartArray("rows");
                foreach (var row in block.Rows)
                {
                    writer.WriteStartObject();
                    writer.WriteBoolean("header", row.Header);
                    writer.WritePropertyName("cells");
                    if (row.Cells is null)
                    {
                        writer.WriteNullValue();
                    }
                    else
                    {
                        writer.WriteStartArray();
                        foreach (var cell in row.Cells)
                        {
                            Runs(writer, cell);
                        }
                        writer.WriteEndArray();
                    }
                    writer.WriteEndObject();
                }
                writer.WriteEndArray();
            }
            if (block.Summary is { Count: > 0 })
            {
                writer.WritePropertyName("summary");
                Runs(writer, block.Summary);
            }
            if (block.Blocks is { Count: > 0 })
            {
                writer.WritePropertyName("blocks");
                Blocks(writer, block.Blocks);
            }
            writer.WriteEndObject();
        }
        writer.WriteEndArray();
    }

    private static void Runs(Utf8JsonWriter writer, IList<Run>? runs)
    {
        if (runs is null)
        {
            writer.WriteNullValue();
            return;
        }
        writer.WriteStartArray();
        foreach (var run in runs)
        {
            writer.WriteStartObject();
            writer.WriteString("text", run.Text);
            var styles = Compatible(run);
            if (styles is { Count: > 0 })
            {
                WorkerJson.WriteStrings(writer, "styles", styles);
            }
            OptionalString(writer, "href", run.Href);
            writer.WriteEndObject();
        }
        writer.WriteEndArray();
    }

    /// <summary>
    /// The editor's code mark excludes every other mark and a link, and superscript excludes subscript, so a run
    /// is written as plain code, or as a link keeping its other marks, and never with both.
    /// </summary>
    private static IList<string>? Compatible(Run run)
    {
        if (run.Styles is not { Count: > 0 } styles)
        {
            return run.Styles;
        }
        if (styles.Contains("code", StringComparer.Ordinal))
        {
            styles = string.IsNullOrEmpty(run.Href) ? ["code"] : [.. styles.Where(style => style != "code")];
        }
        return styles.Contains("superscript", StringComparer.Ordinal) ? [.. styles.Where(style => style != "subscript")] : styles;
    }

    private static void OptionalString(Utf8JsonWriter writer, string name, string? value)
    {
        if (!string.IsNullOrEmpty(value))
        {
            writer.WriteString(name, value);
        }
    }

    private static void OptionalNumber(Utf8JsonWriter writer, string name, int value)
    {
        if (value != 0)
        {
            writer.WriteNumber(name, value);
        }
    }
}
