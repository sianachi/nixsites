using System.Globalization;
using System.IO.Compression;
using System.Text;
using System.Xml;
using Nix.Workers.Archive;
using Nix.Workers.Render;

namespace Nix.Workers.Export;

/// <summary>
/// Writes a DOCX: WordprocessingML parts in a zip, one Title paragraph per note, lists as flat
/// numbered paragraphs, images as inline drawings. Every part that carries content is written with
/// <see cref="XmlWriter"/>, which does the escaping and keeps the namespaces straight.
/// </summary>
public static class DocxWriter
{
    private const string W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
    private const string R = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
    private const string Wp = "http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing";
    private const string A = "http://schemas.openxmlformats.org/drawingml/2006/main";
    private const string V = "urn:schemas-microsoft-com:vml";
    private const string O = "urn:schemas-microsoft-com:office:office";
    private const string Pic = "http://schemas.openxmlformats.org/drawingml/2006/picture";
    private const string PackageRelationships = "http://schemas.openxmlformats.org/package/2006/relationships";

    // The three parts with no content of their own are fixed documents.
    private const string ContentTypes = "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?><Types xmlns=\"http://schemas.openxmlformats.org/package/2006/content-types\"><Default Extension=\"rels\" ContentType=\"application/vnd.openxmlformats-package.relationships+xml\"/><Default Extension=\"xml\" ContentType=\"application/xml\"/><Default Extension=\"png\" ContentType=\"image/png\"/><Default Extension=\"jpeg\" ContentType=\"image/jpeg\"/><Override PartName=\"/word/document.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml\"/><Override PartName=\"/word/styles.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml\"/><Override PartName=\"/word/numbering.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml\"/><Override PartName=\"/word/footer1.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml\"/></Types>";
    private const string RootRelationships = "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?><Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\"><Relationship Id=\"rId1\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument\" Target=\"word/document.xml\"/></Relationships>";
    private static readonly DateTimeOffset FixedEntryTime = new(1980, 1, 1, 0, 0, 0, TimeSpan.Zero);

    // Line breaks are written as they are, so a parsed document holds the text it was given.
    private static readonly XmlWriterSettings XmlSettings = new()
    {
        Async = true,
        Encoding = new UTF8Encoding(false),
        NewLineHandling = NewLineHandling.None,
        CloseOutput = false,
    };

    /// <summary>Paragraph properties; Depth counts the lists around the paragraph, Indent is twips for task items that carry no numbering.</summary>
    private sealed record Paragraph(string Style = "", int Numbering = 0, int Depth = 0, bool PageBreakBefore = false, string Align = "", int Indent = 0);

    private readonly record struct InlineStyle(bool Bold, bool Italic, bool Strike, bool Code, bool Underline, bool Highlight, bool Superscript, bool Subscript, bool Link = false)
    {
        public static InlineStyle Of(Run run) => new(run.Has("bold"), run.Has("italic"), run.Has("strike"), run.Has("code"), run.Has("underline"), run.Has("highlight"), run.Has("superscript"), run.Has("subscript"));

        public bool Any => Bold || Italic || Strike || Code || Underline || Highlight || Superscript || Subscript || Link;
    }

    /// <summary>What one export accumulates across records: the image counter and the image relationships.</summary>
    private sealed class Images
    {
        public int Count { get; set; }

        public List<(string Id, string Target)> Relationships { get; } = [];

        /// <summary>The current record's image files, added to the archive once its XML is flushed.</summary>
        public List<(string Name, byte[] Data)> Pending { get; } = [];

        /// <summary>External hyperlink targets and their relationship ids.</summary>
        public Dictionary<string, string> Links { get; } = [];

        /// <summary>One numbering instance per list: whether it counts, where it starts and the level it sits at.</summary>
        public List<(bool Ordered, int Start, int Level)> Lists { get; } = [];
    }

    /// <summary>What block writers need beyond the XML: how to embed an image and to relate a link.</summary>
    private sealed class Sink(Images images, ExportOptions options)
    {
        public ExportOptions Options { get; } = options;

        /// <summary>A fresh numbering instance, so a list never continues the numbers of one before it.</summary>
        public int NewList(bool ordered, int start, int level)
        {
            images.Lists.Add((ordered, start, level));
            return images.Lists.Count;
        }

        public Action<ExportImage, string> Embed { get; set; } = (_, _) => { };

        public string Link(string target)
        {
            if (!images.Links.TryGetValue(target, out var id))
            {
                id = images.Links[target] = "rLink" + Invariant(images.Links.Count + 1);
            }
            return id;
        }
    }

    public static async Task WriteAsync(Stream output, IAsyncEnumerable<ExportRecord> records, StreamLimits limits, ExportOptions options, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(options);
        ArgumentNullException.ThrowIfNull(output);
        ArgumentNullException.ThrowIfNull(records);
        ArgumentNullException.ThrowIfNull(limits);
        using var limited = new LimitedStream(output, limits.MaxBytes);
        using var archive = new ZipArchive(limited, ZipArchiveMode.Create, leaveOpen: true);
        foreach (var (name, body) in new[] { ("[Content_Types].xml", Encoding.UTF8.GetBytes(ContentTypes)), ("_rels/.rels", Encoding.UTF8.GetBytes(RootRelationships)), ("word/styles.xml", Encoding.UTF8.GetBytes(Styles(options))), ("word/footer1.xml", Part(WriteFooter)) })
        {
            await Entry(archive, name, body, limits, cancellationToken).ConfigureAwait(false);
        }
        var documentPath = Nix.Workers.Transfer.WorkSpool.Create(null, "nix-export-");
        var document = new FileStream(documentPath, FileMode.Open, FileAccess.ReadWrite, FileShare.None, 64 * 1024, FileOptions.DeleteOnClose | FileOptions.Asynchronous);
        await using (document.ConfigureAwait(false))
        {
            var images = new Images();
            var sink = new Sink(images, options);
            var xml = XmlWriter.Create(document, XmlSettings);
            await using (xml.ConfigureAwait(false))
            {
                var count = 0;
                OpenDocument(xml);
                await foreach (var record in records.WithCancellation(cancellationToken).ConfigureAwait(false))
                {
                    if (string.IsNullOrEmpty(record.Title))
                    {
                        throw new ArchiveFormatException("export record title is required");
                    }
                    count++;
                    if (count > limits.MaxRecords)
                    {
                        throw new StreamLimitException();
                    }
                    WriteRecord(xml, record, count, images, sink, options);
                    await xml.FlushAsync().ConfigureAwait(false);
                    foreach (var (name, data) in images.Pending)
                    {
                        await AddEntryAsync(archive, "word/" + name, new MemoryStream(data, writable: false), cancellationToken).ConfigureAwait(false);
                    }
                    images.Pending.Clear();
                    if (document.Length > limits.MaxBytes)
                    {
                        throw new StreamLimitException();
                    }
                }
                if (count == 0)
                {
                    throw new ArchiveFormatException("cannot export an empty DOCX");
                }
                CloseDocument(xml, options);
                await xml.FlushAsync().ConfigureAwait(false);
            }
            document.Position = 0;
            await AddEntryAsync(archive, "word/document.xml", document, cancellationToken).ConfigureAwait(false);
            await Entry(archive, "word/numbering.xml", Part(part => WriteNumbering(part, images.Lists)), limits, cancellationToken).ConfigureAwait(false);
            await Entry(archive, "word/_rels/document.xml.rels", Part(part => WriteRelationships(part, images)), limits, cancellationToken).ConfigureAwait(false);
        }
    }

    // The XML is written into the writer's buffer and flushed to the spool file once per record.
    private static void OpenDocument(XmlWriter xml)
    {
        xml.WriteStartDocument(standalone: true);
        xml.WriteStartElement("w", "document", W);
        xml.WriteAttributeString("xmlns", "w", null, W);
        xml.WriteAttributeString("xmlns", "r", null, R);
        xml.WriteAttributeString("xmlns", "wp", null, Wp);
        xml.WriteAttributeString("xmlns", "a", null, A);
        xml.WriteAttributeString("xmlns", "pic", null, Pic);
        xml.WriteAttributeString("xmlns", "v", null, V);
        xml.WriteAttributeString("xmlns", "o", null, O);
        xml.WriteStartElement("w", "body", W);
    }

    private static void CloseDocument(XmlWriter xml, ExportOptions options)
    {
        var (width, height) = options.PageSizePoints;
        var margin = Invariant((long)Math.Round(options.MarginPoints * 20));
        xml.WriteStartElement("w", "sectPr", W);
        if (options.PageNumbers)
        {
            xml.WriteStartElement("w", "footerReference", W);
            xml.WriteAttributeString("w", "type", W, "default");
            xml.WriteAttributeString("r", "id", R, "rFooter");
            xml.WriteEndElement();
        }
        xml.WriteStartElement("w", "pgSz", W);
        xml.WriteAttributeString("w", "w", W, Invariant((long)Math.Round(width * 20)));
        xml.WriteAttributeString("w", "h", W, Invariant((long)Math.Round(height * 20)));
        if (width > height)
        {
            xml.WriteAttributeString("w", "orient", W, "landscape");
        }
        xml.WriteEndElement();
        xml.WriteStartElement("w", "pgMar", W);
        foreach (var side in new[] { "top", "right", "bottom", "left" })
        {
            xml.WriteAttributeString("w", side, W, margin);
        }
        xml.WriteAttributeString("w", "header", W, "720");
        xml.WriteAttributeString("w", "footer", W, "720");
        xml.WriteAttributeString("w", "gutter", W, "0");
        xml.WriteEndElement();
        xml.WriteEndElement();
        xml.WriteEndDocument();
    }

    private static void WriteRecord(XmlWriter xml, ExportRecord record, int count, Images images, Sink sink, ExportOptions options)
    {
        var (title, _) = TextRules.ProjectTitle(record.Title);
        var newPage = count > 1 && options.StartEachItemOnNewPage;
        if (options.IncludeTitle)
        {
            WriteParagraph(xml, sink, [new Run { Text = title }], new Paragraph("Title", PageBreakBefore: newPage));
        }
        else if (newPage)
        {
            // Without a title there is no paragraph to carry the break, so the break is its own.
            WriteBlock(xml, record, new Block { Kind = "pageBreak" }, new Paragraph(), sink);
        }
        sink.Embed = (raster, alt) =>
        {
            images.Count++;
            var name = $"media/image{Invariant(images.Count)}.{raster.Format}";
            var relationship = $"rImage{Invariant(images.Count)}";
            images.Relationships.Add((relationship, name));
            images.Pending.Add((name, raster.Data));
            WriteImage(xml, raster, alt, relationship, images.Count);
        };
        WriteBlocks(xml, record, record.Blocks, new Paragraph(), sink);
    }

    // Own method per zip entry: CA2000's disposal dataflow is quadratic in the size of the method it analyses.
    private static async Task AddEntryAsync(ZipArchive archive, string name, Stream source, CancellationToken cancellationToken)
    {
        var entry = archive.CreateEntry(name, CompressionLevel.Optimal);
        entry.LastWriteTime = FixedEntryTime;
        var target = await entry.OpenAsync(cancellationToken).ConfigureAwait(false);
        await using (target.ConfigureAwait(false))
        {
            await source.CopyToAsync(target, cancellationToken).ConfigureAwait(false);
        }
    }

    private static async Task Entry(ZipArchive archive, string name, byte[] body, StreamLimits limits, CancellationToken cancellationToken)
    {
        if (body.Length > limits.MaxLine)
        {
            throw new StreamLimitException();
        }
        await ArchiveWriter.WriteEntryAsync(archive, name, body, cancellationToken).ConfigureAwait(false);
    }

    /// <summary>A small part written whole into memory.</summary>
    private static byte[] Part(Action<XmlWriter> write)
    {
        using var buffer = new MemoryStream();
        using (var xml = XmlWriter.Create(buffer, new XmlWriterSettings { Encoding = new UTF8Encoding(false), NewLineHandling = NewLineHandling.None }))
        {
            xml.WriteStartDocument(standalone: true);
            write(xml);
            xml.WriteEndDocument();
        }
        return buffer.ToArray();
    }

    private static void WriteRelationships(XmlWriter xml, Images images)
    {
        xml.WriteStartElement("Relationships", PackageRelationships);
        foreach (var (id, kind, target) in (IEnumerable<(string, string, string)>)[("rId1", "styles", "styles.xml"), ("rId2", "numbering", "numbering.xml"), ("rFooter", "footer", "footer1.xml"), .. images.Relationships.Select(image => (image.Id, "image", image.Target)), .. images.Links.Select(link => (link.Value, "hyperlink", link.Key))])
        {
            xml.WriteStartElement("Relationship", PackageRelationships);
            xml.WriteAttributeString("Id", id);
            xml.WriteAttributeString("Type", R + "/" + kind);
            xml.WriteAttributeString("Target", target);
            if (kind == "hyperlink")
            {
                xml.WriteAttributeString("TargetMode", "External");
            }
            xml.WriteEndElement();
        }
        xml.WriteEndElement();
    }

    // The page number in the footer, centred.
    private static void WriteFooter(XmlWriter xml)
    {
        xml.WriteStartElement("w", "ftr", W);
        xml.WriteAttributeString("xmlns", "w", null, W);
        xml.WriteStartElement("w", "p", W);
        xml.WriteStartElement("w", "pPr", W);
        Value(xml, "jc", "center");
        xml.WriteEndElement();
        xml.WriteStartElement("w", "fldSimple", W);
        xml.WriteAttributeString("w", "instr", W, " PAGE ");
        xml.WriteStartElement("w", "r", W);
        xml.WriteStartElement("w", "t", W);
        xml.WriteString("1");
        xml.WriteEndElement();
        xml.WriteEndElement();
        xml.WriteEndElement();
        xml.WriteEndElement();
        xml.WriteEndElement();
    }

    private static string Justification(string? align) => align switch
    {
        "center" => "center",
        "right" => "right",
        "justify" => "both",
        _ => string.Empty,
    };

    // The styles part follows the font, size and line height the export was asked for; the heading sizes
    // keep the proportions the PDF uses.
    private static string Styles(ExportOptions options)
    {
        var family = options.Font switch { "serif" => "Times New Roman", "mono" => "Courier New", _ => "Arial" };
        var half = (double points) => Invariant((long)Math.Round(points * options.FontSizePt / 11 * 2));
        var styles = new StringBuilder("<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?><w:styles xmlns:w=\"" + W + "\">");
        styles.Append("<w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii=\"" + family + "\" w:hAnsi=\"" + family + "\" w:cs=\"" + family + "\" w:eastAsia=\"" + family + "\"/><w:sz w:val=\"" + half(11) + "\"/></w:rPr></w:rPrDefault>");
        styles.Append("<w:pPrDefault><w:pPr><w:spacing w:after=\"" + Invariant((long)Math.Round(options.FontSizePt * 0.65 * 20)) + "\" w:line=\"" + Invariant((long)Math.Round(options.LineHeight * 240)) + "\" w:lineRule=\"auto\"/></w:pPr></w:pPrDefault></w:docDefaults>");
        styles.Append("<w:style w:type=\"paragraph\" w:default=\"1\" w:styleId=\"Normal\"><w:name w:val=\"Normal\"/></w:style>");
        styles.Append("<w:style w:type=\"paragraph\" w:styleId=\"Title\"><w:name w:val=\"Title\"/><w:basedOn w:val=\"Normal\"/><w:rPr><w:b/><w:sz w:val=\"" + half(24) + "\"/></w:rPr></w:style>");
        var sizes = new[] { 20, 17, 14, 13, 12, 11 };
        for (var level = 1; level <= 6; level++)
        {
            styles.Append("<w:style w:type=\"paragraph\" w:styleId=\"Heading" + level + "\"><w:name w:val=\"heading " + level + "\"/><w:basedOn w:val=\"Normal\"/><w:pPr><w:keepNext/><w:spacing w:before=\"" + Invariant((long)Math.Round(sizes[level - 1] * options.FontSizePt / 11 * 0.9 * 20)) + "\"/></w:pPr><w:rPr><w:b/><w:sz w:val=\"" + half(sizes[level - 1]) + "\"/></w:rPr></w:style>");
        }
        styles.Append("<w:style w:type=\"paragraph\" w:styleId=\"Quote\"><w:name w:val=\"Quote\"/><w:basedOn w:val=\"Normal\"/><w:pPr><w:ind w:left=\"360\"/></w:pPr></w:style>");
        styles.Append("<w:style w:type=\"character\" w:styleId=\"VerbatimChar\"><w:name w:val=\"Verbatim Char\"/><w:rPr><w:rFonts w:ascii=\"Courier New\" w:hAnsi=\"Courier New\" w:cs=\"Courier New\"/><w:shd w:val=\"clear\" w:fill=\"EDEDED\"/></w:rPr></w:style>");
        styles.Append("<w:style w:type=\"paragraph\" w:styleId=\"SourceCode\"><w:name w:val=\"Source Code\"/><w:basedOn w:val=\"Normal\"/><w:pPr><w:spacing w:after=\"0\"/><w:shd w:val=\"clear\" w:fill=\"F3F4F6\"/><w:ind w:left=\"360\"/></w:pPr><w:rPr><w:rFonts w:ascii=\"Courier New\" w:hAnsi=\"Courier New\"/><w:sz w:val=\"" + half(10) + "\"/></w:rPr></w:style>");
        return styles.Append("</w:styles>").ToString();
    }

    // Two level definitions (bullets, numbers); every list is its own w:num over one of them, so numbers
    // restart per list and nesting is a level of the list's own instance.
    private static void WriteNumbering(XmlWriter xml, List<(bool Ordered, int Start, int Level)> lists)
    {
        string[] bullets = ["•", "◦", "▪"];
        string[] formats = ["decimal", "lowerLetter", "lowerRoman"];
        xml.WriteStartElement("w", "numbering", W);
        for (var abstractId = 1; abstractId <= 2; abstractId++)
        {
            xml.WriteStartElement("w", "abstractNum", W);
            xml.WriteAttributeString("w", "abstractNumId", W, Invariant(abstractId));
            Value(xml, "multiLevelType", "multilevel");
            for (var level = 0; level <= 8; level++)
            {
                xml.WriteStartElement("w", "lvl", W);
                xml.WriteAttributeString("w", "ilvl", W, Invariant(level));
                Value(xml, "start", "1");
                Value(xml, "numFmt", abstractId == 2 ? formats[level % 3] : "bullet");
                Value(xml, "lvlText", abstractId == 2 ? "%" + Invariant(level + 1) + "." : bullets[level % 3]);
                xml.WriteStartElement("w", "pPr", W);
                xml.WriteStartElement("w", "ind", W);
                xml.WriteAttributeString("w", "left", W, Invariant((level + 1) * 360));
                xml.WriteAttributeString("w", "hanging", W, "260");
                xml.WriteEndElement();
                xml.WriteEndElement();
                xml.WriteEndElement();
            }
            xml.WriteEndElement();
        }
        for (var index = 0; index < lists.Count; index++)
        {
            var (ordered, start, level) = lists[index];
            xml.WriteStartElement("w", "num", W);
            xml.WriteAttributeString("w", "numId", W, Invariant(index + 1));
            Value(xml, "abstractNumId", ordered ? "2" : "1");
            if (ordered && start != 1)
            {
                xml.WriteStartElement("w", "lvlOverride", W);
                xml.WriteAttributeString("w", "ilvl", W, Invariant(Math.Min(level, 8)));
                Value(xml, "startOverride", Invariant(start));
                xml.WriteEndElement();
            }
            xml.WriteEndElement();
        }
        xml.WriteEndElement();
    }

    /// <summary>An empty WordprocessingML element.</summary>
    private static void Empty(XmlWriter xml, string name)
    {
        xml.WriteStartElement("w", name, W);
        xml.WriteEndElement();
    }

    /// <summary>A WordprocessingML element whose one attribute is <c>w:val</c>.</summary>
    private static void Value(XmlWriter xml, string name, string value)
    {
        xml.WriteStartElement("w", name, W);
        xml.WriteAttributeString("w", "val", W, value);
        xml.WriteEndElement();
    }

    private static void WriteParagraph(XmlWriter xml, Sink sink, IList<Run> runs, Paragraph options)
    {
        xml.WriteStartElement("w", "p", W);
        if (options.Style.Length > 0 || options.Numbering != 0 || options.PageBreakBefore || options.Align.Length > 0 || options.Indent > 0)
        {
            xml.WriteStartElement("w", "pPr", W);
            if (options.Style.Length > 0)
            {
                Value(xml, "pStyle", options.Style);
            }
            if (options.PageBreakBefore)
            {
                Empty(xml, "pageBreakBefore");
            }
            if (options.Numbering != 0)
            {
                xml.WriteStartElement("w", "numPr", W);
                Value(xml, "ilvl", Invariant(Math.Min(Math.Max(options.Depth - 1, 0), 8)));
                Value(xml, "numId", Invariant(options.Numbering));
                xml.WriteEndElement();
            }
            if (options.Indent > 0)
            {
                xml.WriteStartElement("w", "ind", W);
                xml.WriteAttributeString("w", "left", W, Invariant(options.Indent));
                xml.WriteEndElement();
            }
            if (options.Align.Length > 0)
            {
                Value(xml, "jc", options.Align);
            }
            xml.WriteEndElement();
        }
        WriteRuns(xml, sink, runs);
        xml.WriteEndElement();
    }

    private static void WriteRun(XmlWriter xml, string value, InlineStyle style)
    {
        value = TextRules.Sanitize(value);
        if (value.Length == 0)
        {
            return;
        }
        xml.WriteStartElement("w", "r", W);
        if (style.Any)
        {
            xml.WriteStartElement("w", "rPr", W);
            if (style.Code)
            {
                Value(xml, "rStyle", "VerbatimChar");
            }
            if (style.Bold)
            {
                Empty(xml, "b");
            }
            if (style.Italic)
            {
                Empty(xml, "i");
            }
            if (style.Strike)
            {
                Empty(xml, "strike");
            }
            if (style.Link)
            {
                Value(xml, "color", "0563C1");
            }
            if (style.Underline || style.Link)
            {
                Value(xml, "u", "single");
            }
            if (style.Highlight)
            {
                Value(xml, "highlight", "yellow");
            }
            if (style.Superscript || style.Subscript)
            {
                Value(xml, "vertAlign", style.Superscript ? "superscript" : "subscript");
            }
            xml.WriteEndElement();
        }
        xml.WriteStartElement("w", "t", W);
        xml.WriteAttributeString("xml", "space", null, "preserve");
        xml.WriteString(value);
        xml.WriteEndElement();
        xml.WriteEndElement();
    }

    private static void WriteLink(XmlWriter xml, Sink sink, string label, string target, InlineStyle style)
    {
        if (!TextRules.SafeDocumentLink(target))
        {
            WriteRun(xml, label, style);
            return;
        }
        xml.WriteStartElement("w", "hyperlink", W);
        xml.WriteAttributeString("r", "id", R, sink.Link(target));
        WriteRun(xml, label, style with { Link = true });
        xml.WriteEndElement();
    }

    private static void WriteImage(XmlWriter xml, ExportImage raster, string alt, string relationship, int id)
    {
        var (width, height) = ImageFiles.Size(raster, 468, 648);
        var cx = Invariant((long)(width * 12700));
        var cy = Invariant((long)(height * 12700));
        var n = Invariant(id);
        xml.WriteStartElement("w", "p", W);
        xml.WriteStartElement("w", "r", W);
        xml.WriteStartElement("w", "drawing", W);
        xml.WriteStartElement("wp", "inline", Wp);
        xml.WriteStartElement("wp", "extent", Wp);
        xml.WriteAttributeString("cx", cx);
        xml.WriteAttributeString("cy", cy);
        xml.WriteEndElement();
        xml.WriteStartElement("wp", "docPr", Wp);
        xml.WriteAttributeString("id", n);
        xml.WriteAttributeString("name", "Image " + n);
        xml.WriteAttributeString("descr", TextRules.Sanitize(alt));
        xml.WriteEndElement();
        xml.WriteStartElement("a", "graphic", A);
        xml.WriteStartElement("a", "graphicData", A);
        xml.WriteAttributeString("uri", Pic);
        xml.WriteStartElement("pic", "pic", Pic);
        xml.WriteStartElement("pic", "nvPicPr", Pic);
        xml.WriteStartElement("pic", "cNvPr", Pic);
        xml.WriteAttributeString("id", n);
        xml.WriteAttributeString("name", "Image " + n);
        xml.WriteEndElement();
        xml.WriteStartElement("pic", "cNvPicPr", Pic);
        xml.WriteEndElement();
        xml.WriteEndElement();
        xml.WriteStartElement("pic", "blipFill", Pic);
        xml.WriteStartElement("a", "blip", A);
        xml.WriteAttributeString("r", "embed", R, relationship);
        xml.WriteEndElement();
        xml.WriteStartElement("a", "stretch", A);
        xml.WriteStartElement("a", "fillRect", A);
        xml.WriteEndElement();
        xml.WriteEndElement();
        xml.WriteEndElement();
        xml.WriteStartElement("pic", "spPr", Pic);
        xml.WriteStartElement("a", "xfrm", A);
        xml.WriteStartElement("a", "off", A);
        xml.WriteAttributeString("x", "0");
        xml.WriteAttributeString("y", "0");
        xml.WriteEndElement();
        xml.WriteStartElement("a", "ext", A);
        xml.WriteAttributeString("cx", cx);
        xml.WriteAttributeString("cy", cy);
        xml.WriteEndElement();
        xml.WriteEndElement();
        xml.WriteStartElement("a", "prstGeom", A);
        xml.WriteAttributeString("prst", "rect");
        xml.WriteStartElement("a", "avLst", A);
        xml.WriteEndElement();
        xml.WriteEndElement();
        xml.WriteEndElement();
        xml.WriteEndElement(); // pic:pic
        xml.WriteEndElement(); // a:graphicData
        xml.WriteEndElement(); // a:graphic
        xml.WriteEndElement(); // wp:inline
        xml.WriteEndElement(); // w:drawing
        xml.WriteEndElement(); // w:r
        xml.WriteEndElement(); // w:p
    }

    private static void WriteRuns(XmlWriter xml, Sink sink, IList<Run> runs)
    {
        foreach (var run in runs)
        {
            if (run.Text == "\n")
            {
                xml.WriteStartElement("w", "r", W);
                Empty(xml, "br");
                xml.WriteEndElement();
                continue;
            }
            if (!string.IsNullOrEmpty(run.Href))
            {
                WriteLink(xml, sink, run.Text, run.Href, InlineStyle.Of(run));
                continue;
            }
            WriteRun(xml, run.Text, InlineStyle.Of(run));
        }
    }

    // Walks a render tree. `inherited` carries list numbering and depth into nested blocks: OOXML
    // lists are flat paragraphs with a level, so the nesting is a number here rather than a structure.
    private static void WriteBlocks(XmlWriter xml, ExportRecord record, IList<Block> blocks, Paragraph inherited, Sink embed)
    {
        foreach (var block in blocks)
        {
            WriteBlock(xml, record, block, inherited, embed);
        }
    }

    private static void WriteBlock(XmlWriter xml, ExportRecord record, Block block, Paragraph inherited, Sink embed)
    {
        switch (block.Kind)
        {
            case "heading":
                WriteParagraph(xml, embed, block.RunsOrEmpty, inherited with { Style = "Heading" + Invariant(Math.Min(Math.Max(block.Level, 1), 6)), Align = Justification(block.Align) });
                break;
            case "quote":
            case "callout":
                var quote = inherited with { Style = "Quote" };
                if (block.Kind == "callout" && !string.IsNullOrEmpty(block.Tone))
                {
                    WriteParagraph(xml, embed, [new Run { Text = char.ToUpperInvariant(block.Tone[0]) + block.Tone[1..], Styles = ["bold"] }], quote);
                }
                WriteBlocks(xml, record, block.BlocksOrEmpty, quote, embed);
                break;
            case "code":
                if (record.Image(block.Src) is { } diagram)
                {
                    embed.Embed(diagram, "Diagram");
                    break;
                }
                foreach (var line in (block.Text ?? string.Empty).Split('\n'))
                {
                    WriteParagraph(xml, embed, [new Run { Text = line }], inherited with { Style = "SourceCode" });
                }
                break;
            case "rule":
                // The horizontal line Word itself writes; readers such as pandoc know it as a rule.
                xml.WriteStartElement("w", "p", W);
                xml.WriteStartElement("w", "r", W);
                xml.WriteStartElement("w", "pict", W);
                xml.WriteStartElement("v", "rect", V);
                xml.WriteAttributeString("style", "width:0;height:1.5pt");
                xml.WriteAttributeString("hralign", O, "center");
                xml.WriteAttributeString("hrstd", O, "t");
                xml.WriteAttributeString("hr", O, "t");
                xml.WriteAttributeString("fillcolor", "#a0a0a0");
                xml.WriteAttributeString("stroked", "f");
                xml.WriteEndElement();
                xml.WriteEndElement();
                xml.WriteEndElement();
                xml.WriteEndElement();
                break;
            case "pageBreak":
                xml.WriteStartElement("w", "p", W);
                xml.WriteStartElement("w", "r", W);
                xml.WriteStartElement("w", "br", W);
                xml.WriteAttributeString("w", "type", W, "page");
                xml.WriteEndElement();
                xml.WriteEndElement();
                xml.WriteEndElement();
                break;
            case "image":
                if (record.Image(block.Src) is { } raster)
                {
                    embed.Embed(raster, block.Alt ?? string.Empty);
                    break;
                }
                WriteParagraph(xml, embed, [new Run { Text = "Image: " + (block.Alt ?? string.Empty), Href = block.Src }], inherited);
                break;
            case "list":
                WriteList(xml, record, block, inherited, embed);
                break;
            case "table":
                WriteTable(xml, embed, block.RowsOrEmpty, inherited.Indent);
                break;
            case "details":
                WriteParagraph(xml, embed, block.SummaryOrEmpty, new Paragraph("Heading3"));
                WriteBlocks(xml, record, block.BlocksOrEmpty, inherited, embed);
                break;
            default: // paragraph, and any kind this build does not know but whose runs it can keep.
                WriteParagraph(xml, embed, block.RunsOrEmpty, inherited with { Align = Justification(block.Align) });
                break;
        }
    }

    private static void WriteList(XmlWriter xml, ExportRecord record, Block block, Paragraph inherited, Sink embed)
    {
        var depth = inherited.Depth + 1;
        // One numbering instance for this list; task items carry their box in the text and only an indent.
        var numbering = block.ItemsOrEmpty.Any(item => item.Checked is null) ? embed.NewList(block.Ordered, Math.Max(block.Start, 1), depth - 1) : 0;
        foreach (var item in block.ItemsOrEmpty)
        {
            IList<Block> itemBlocks = item.Blocks.Count == 0 ? [RenderTree.Paragraph(string.Empty)] : item.Blocks;
            if (item.Checked is { } check && itemBlocks.Count > 0 && itemBlocks[0].Kind == "paragraph")
            {
                var first = itemBlocks[0];
                var marked = new Block { Kind = first.Kind, Level = first.Level, Align = first.Align, Runs = [new Run { Text = check ? "☒ " : "☐ " }, .. first.RunsOrEmpty] };
                itemBlocks = [marked, .. itemBlocks.Skip(1)];
            }
            // The item's first block carries the marker; later blocks only line up under it.
            WriteBlock(xml, record, itemBlocks[0], item.Checked is null ? new Paragraph(Numbering: numbering, Depth: depth) : new Paragraph(Depth: depth, Indent: (depth - 1) * 360), embed);
            WriteBlocks(xml, record, [.. itemBlocks.Skip(1)], new Paragraph(Depth: depth, Indent: (depth - 1) * 360), embed);
        }
    }

    private static void WriteTable(XmlWriter xml, Sink sink, IList<Row> rows, int indent)
    {
        var columns = rows.Count == 0 ? 0 : rows.Max(row => row.Cells.Count);
        if (columns == 0)
        {
            return;
        }
        // Column widths follow the longest cell of each column, within the text width of the page.
        var (pageWidth, _) = sink.Options.PageSizePoints;
        var total = Math.Max(1000, (long)Math.Round((pageWidth - 2 * sink.Options.MarginPoints) * 20) - indent);
        var weights = Enumerable.Range(0, columns).Select(column => Math.Clamp(rows.Max(row => column < row.Cells.Count ? RenderTree.Plain(row.Cells[column]).Length : 0), 6, 60)).ToArray();
        var widths = weights.Select(weight => total * weight / weights.Sum()).ToArray();
        xml.WriteStartElement("w", "tbl", W);
        xml.WriteStartElement("w", "tblPr", W);
        xml.WriteStartElement("w", "tblW", W);
        xml.WriteAttributeString("w", "w", W, Invariant(widths.Sum()));
        xml.WriteAttributeString("w", "type", W, "dxa");
        xml.WriteEndElement();
        if (indent > 0)
        {
            xml.WriteStartElement("w", "tblInd", W);
            xml.WriteAttributeString("w", "w", W, Invariant(indent));
            xml.WriteAttributeString("w", "type", W, "dxa");
            xml.WriteEndElement();
        }
        xml.WriteStartElement("w", "tblBorders", W);
        foreach (var side in new[] { "top", "left", "bottom", "right", "insideH", "insideV" })
        {
            xml.WriteStartElement("w", side, W);
            xml.WriteAttributeString("w", "val", W, "single");
            xml.WriteAttributeString("w", "sz", W, "4");
            xml.WriteAttributeString("w", "space", W, "0");
            xml.WriteAttributeString("w", "color", W, "BFC5CB");
            xml.WriteEndElement();
        }
        xml.WriteEndElement();
        xml.WriteStartElement("w", "tblLayout", W);
        xml.WriteAttributeString("w", "type", W, "fixed");
        xml.WriteEndElement();
        xml.WriteEndElement();
        xml.WriteStartElement("w", "tblGrid", W);
        foreach (var width in widths)
        {
            xml.WriteStartElement("w", "gridCol", W);
            xml.WriteAttributeString("w", "w", W, Invariant(width));
            xml.WriteEndElement();
        }
        xml.WriteEndElement();
        foreach (var row in rows)
        {
            xml.WriteStartElement("w", "tr", W);
            xml.WriteStartElement("w", "trPr", W);
            Empty(xml, "cantSplit");
            if (row.Header)
            {
                Empty(xml, "tblHeader");
            }
            xml.WriteEndElement();
            for (var column = 0; column < columns; column++)
            {
                var cell = column < row.Cells.Count ? row.Cells[column] : [];
                xml.WriteStartElement("w", "tc", W);
                xml.WriteStartElement("w", "tcPr", W);
                xml.WriteStartElement("w", "tcW", W);
                xml.WriteAttributeString("w", "w", W, Invariant(widths[column]));
                xml.WriteAttributeString("w", "type", W, "dxa");
                xml.WriteEndElement();
                if (row.Header)
                {
                    xml.WriteStartElement("w", "shd", W);
                    xml.WriteAttributeString("w", "val", W, "clear");
                    xml.WriteAttributeString("w", "fill", W, "F0F3F6");
                    xml.WriteEndElement();
                }
                xml.WriteEndElement();
                IList<Run> runs = row.Header
                    ? [.. cell.Select(run => new Run { Text = run.Text, Href = run.Href, Styles = [.. run.Styles ?? [], "bold"] })]
                    : cell;
                WriteParagraph(xml, sink, runs, new Paragraph(Align: Justification(row.AlignOf(column))));
                xml.WriteEndElement();
            }
            xml.WriteEndElement();
        }
        xml.WriteEndElement();
    }

    private static string Invariant(long value) => value.ToString(CultureInfo.InvariantCulture);
}
