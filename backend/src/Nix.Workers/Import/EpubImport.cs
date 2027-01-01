using System.Globalization;
using System.IO.Compression;
using System.Runtime.InteropServices;
using System.Xml.Linq;
using Nix.Workers.Render;

namespace Nix.Workers.Import;

/// <summary>
/// Reads an EPUB: container.xml, the package document and its spine; one note per spine document under
/// a root note named from the book title, each chapter through <see cref="HtmlConverter"/>. Only members
/// of the archive are ever read; DRM (anything in encryption.xml other than font obfuscation) is refused.
/// </summary>
internal static class EpubImport
{
    public const string MediaType = "application/epub+zip";
    private const int MaxChapters = 500;
    private const int MaxXmlTokens = 500_000;
    private static readonly string[] FontObfuscation = ["http://www.idpf.org/2008/embedding", "http://ns.adobe.com/pdf/enc#RC"];

    public static ImportPlan Parse(ImportSource source, ImportPlanLimits limits, CancellationToken cancellationToken)
    {
        using var archive = ImportArchive.Open(source.Path, limits, allowNixFileVersions: false);
        var maxDepth = Math.Max(limits.MaxDepth, 32);
        if (ImportArchive.Find(archive, "META-INF/encryption.xml") is { } encryption)
        {
            var body = ImportArchive.ReadEntry(encryption, Math.Min(limits.MaxEntryBytes, 2 << 20));
            if (SafeXml.Validate(body, maxDepth, MaxXmlTokens) is { } encryptionError)
            {
                throw new ImportPlanException("EPUB encryption.xml: " + encryptionError);
            }
            if (SafeXml.Root(body).Descendants().Any(element => element.Name.LocalName == "EncryptionMethod" && !FontObfuscation.Contains(element.AttributeValue("Algorithm"))))
            {
                throw new ImportPlanException("EPUB files protected by DRM are not supported");
            }
        }
        var container = Xml(archive, "META-INF/container.xml", "EPUB container", limits, maxDepth);
        var packagePath = ImportArchive.CleanPath(container.Descendants().FirstOrDefault(element => element.Name.LocalName == "rootfile")?.AttributeValue("full-path") ?? string.Empty);
        if (packagePath is "." or "" || packagePath.StartsWith("../", StringComparison.Ordinal) || packagePath.StartsWith('/'))
        {
            throw new ImportPlanException("EPUB container does not name a package document");
        }
        var package = Xml(archive, packagePath, "EPUB package", limits, maxDepth);
        var directory = packagePath.Contains('/', StringComparison.Ordinal) ? packagePath[..packagePath.LastIndexOf('/')] + "/" : string.Empty;
        var manifest = package.Children("manifest").SelectMany(element => element.Children("item"))
            .GroupBy(item => item.AttributeValue("id"), StringComparer.Ordinal).ToDictionary(group => group.Key, group => group.First(), StringComparer.Ordinal);
        var spine = package.Children("spine").SelectMany(element => element.Children("itemref")).Select(item => item.AttributeValue("idref")).ToList();
        if (spine.Count == 0)
        {
            throw new ImportPlanException("EPUB package has no reading order");
        }
        var bookTitle = package.Descendants().FirstOrDefault(element => element.Name.LocalName == "title")?.Value.Trim() is { Length: > 0 } title ? Cap(title) : source.Title;

        var labels = TocLabels(archive, manifest.Values, directory, limits, maxDepth, cancellationToken);
        var images = new ImageSet();
        var loss = new List<string> { "EPUB styling, covers, navigation and page layout are not preserved." };
        var items = new List<ImportItem> { ImportPlanner.OriginalItem(source, MediaType, 0) };
        var chapters = new List<ImportItem>();
        long total = 0;
        var remaining = limits.MaxPlanBytes;
        foreach (var idref in spine)
        {
            cancellationToken.ThrowIfCancellationRequested();
            if (!manifest.TryGetValue(idref, out var entry) || entry.AttributeValue("media-type") is not ("application/xhtml+xml" or "text/html"))
            {
                continue;
            }
            if (chapters.Count >= MaxChapters || chapters.Count + 2 >= limits.MaxItems)
            {
                throw new ImportPlanException($"EPUB has more sections than the import limit ({Math.Min(MaxChapters, limits.MaxItems - 2)})");
            }
            var path = Resolve(directory, entry.AttributeValue("href"));
            if (path is null || ImportArchive.Find(archive, path) is not { } member)
            {
                ImportBuild.AddUnique(loss, "EPUB sections that are missing from the archive were skipped.");
                continue;
            }
            total += member.Length;
            if (total > limits.MaxPlanBytes / 2)
            {
                throw new ImportPlanException("EPUB text exceeds the configured byte limit");
            }
            var html = System.Text.Encoding.UTF8.GetString(ImportArchive.ReadEntry(member, limits.MaxEntryBytes));
            var tree = HtmlParser.Parse(html, ImportBuild.MaxNesting, ImportBuild.MaxNodes, selfClosing: true, cancellationToken);
            var chapterDirectory = path.Contains('/', StringComparison.Ordinal) ? path[..path.LastIndexOf('/')] + "/" : string.Empty;
            var blocks = new HtmlConverter(src => Image(archive, chapterDirectory, src, images, cancellationToken), message => ImportBuild.AddUnique(loss, message), cancellationToken).ToBlocks(tree);
            if (blocks.Count == 0)
            {
                continue;
            }
            var chapterTitle = HtmlConverter.FirstHeading(tree) ?? labels.GetValueOrDefault(path) ?? HtmlConverter.Title(tree) ?? string.Create(CultureInfo.InvariantCulture, $"Section {chapters.Count + 1}");
            var rendering = ImportBuild.Render(blocks, remaining);
            remaining -= JsonMarshal.GetRawUtf8Value(rendering.Render!.Value).Length;
            chapters.Add(ImportBuild.Note(string.Create(CultureInfo.InvariantCulture, $"chapter-{chapters.Count + 1:D4}"), "root", chapters.Count, Cap(chapterTitle), rendering));
        }
        if (chapters.Count == 0)
        {
            throw new ImportPlanException("EPUB has no readable sections");
        }
        if (images.Refused)
        {
            loss.Add($"EPUB images beyond {ImportBuild.MaxImages} files or {ImportBuild.MaxImageBytes >> 20} MiB were not imported.");
        }
        items.Insert(0, ImportBuild.Note("root", null, 0, bookTitle, ImportBuild.Render([], remaining)));
        items.AddRange(chapters.Select((chapter, index) =>
        {
            chapter.Order = index + 1;
            return chapter;
        }));
        items.AddRange(images.Used.Select((asset, index) => ImportBuild.AssetItem(chapters.Count + index + 1, asset)));
        return new ImportPlan { Version = ImportPlan.CurrentVersion, Format = "epub", Title = source.Title, SourceSha256 = source.Sha256, Items = items, Loss = loss };
    }

    /// <summary>The table-of-contents label of each section path, from the EPUB 3 navigation document or the NCX; the first label of a path wins.</summary>
    private static Dictionary<string, string> TocLabels(ZipArchive archive, IEnumerable<XElement> items, string directory, ImportPlanLimits limits, int maxDepth, CancellationToken cancellationToken)
    {
        var labels = new Dictionary<string, string>(StringComparer.Ordinal);
        // A book has one navigation document and one NCX; further manifest items claiming either are not parsed.
        var read = new HashSet<bool>();
        foreach (var item in items)
        {
            var isNav = item.AttributeValue("properties").Split(' ').Contains("nav");
            var isNcx = item.AttributeValue("media-type") == "application/x-dtbncx+xml";
            if ((!isNav && !isNcx) || read.Contains(isNcx) || Resolve(directory, item.AttributeValue("href")) is not { } path || ImportArchive.Find(archive, path) is not { } entry)
            {
                continue;
            }
            read.Add(isNcx);
            var folder = path.Contains('/', StringComparison.Ordinal) ? path[..path.LastIndexOf('/')] + "/" : string.Empty;
            var body = ImportArchive.ReadEntry(entry, Math.Min(limits.MaxEntryBytes, 4 << 20));
            if (isNcx)
            {
                if (SafeXml.Validate(body, maxDepth, MaxXmlTokens) is not null)
                {
                    continue;
                }
                foreach (var point in SafeXml.Root(body).Descendants().Where(element => element.Name.LocalName == "navPoint"))
                {
                    var label = point.Children("navLabel").SelectMany(element => element.Children("text")).FirstOrDefault()?.Value;
                    AddLabel(labels, folder, point.Children("content").FirstOrDefault()?.AttributeValue("src"), label);
                }
                continue;
            }
            var tree = HtmlParser.Parse(System.Text.Encoding.UTF8.GetString(body), ImportBuild.MaxNesting, ImportBuild.MaxNodes, selfClosing: true, cancellationToken);
            Anchors(tree, folder, labels);
        }
        return labels;
    }

    private static void Anchors(HtmlNode node, string folder, Dictionary<string, string> labels)
    {
        foreach (var child in node.Children.Where(child => !child.IsText))
        {
            if (child.Tag == "a")
            {
                AddLabel(labels, folder, child.Attr("href"), child.InnerText());
            }
            Anchors(child, folder, labels);
        }
    }

    private static void AddLabel(Dictionary<string, string> labels, string folder, string? href, string? label)
    {
        var text = string.Join(' ', (label ?? string.Empty).Split((char[]?)null, StringSplitOptions.RemoveEmptyEntries));
        if (text.Length > 0 && href is not null && Resolve(folder, href) is { } target)
        {
            labels.TryAdd(target, text);
        }
    }

    private static string Cap(string value) => value.Length <= 200 ? value : value[..200];

    private static XElement Xml(ZipArchive archive, string name, string label, ImportPlanLimits limits, int maxDepth)
    {
        var body = ImportArchive.ReadEntry(archive, name, Math.Min(limits.MaxEntryBytes, 4 << 20));
        return SafeXml.Validate(body, maxDepth, MaxXmlTokens) is { } error ? throw new ImportPlanException(label + ": " + error) : SafeXml.Root(body);
    }

    /// <summary>The archive path an href names relative to a directory, or null when it leaves the archive or is not a plain relative path.</summary>
    private static string? Resolve(string directory, string href)
    {
        var path = href.Split('#', '?')[0];
        if (path.Length == 0 || path.Contains('\\', StringComparison.Ordinal) || path.StartsWith('/') || path.Any(c => c < 0x20) || path.Split('/')[0].Contains(':', StringComparison.Ordinal))
        {
            return null;
        }
        string decoded;
        try
        {
            decoded = Uri.UnescapeDataString(path);
        }
        catch (UriFormatException)
        {
            return null;
        }
        var clean = ImportArchive.CleanPath(directory + decoded);
        return clean.StartsWith("../", StringComparison.Ordinal) || clean is ".." or "." ? null : clean;
    }

    private static Block? Image(ZipArchive archive, string directory, string src, ImageSet images, CancellationToken cancellationToken)
    {
        if (Resolve(directory, src) is not { } path || images.FromEntry(archive, path, cancellationToken) is not { } asset)
        {
            return null;
        }
        return ImageSet.ImageBlock(asset, string.Empty);
    }
}
