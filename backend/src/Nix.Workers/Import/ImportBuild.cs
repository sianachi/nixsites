using System.Globalization;
using System.IO.Compression;
using System.Security.Cryptography;
using System.Text;
using Nix.Workers.Files;
using Nix.Workers.Render;

namespace Nix.Workers.Import;

/// <summary>The caps and plan pieces the document formats share (HTML, ODT, EPUB, RTF, tables, notebooks).</summary>
internal static class ImportBuild
{
    /// <summary>The deepest element nesting a parser accepts; the render tree itself allows 64.</summary>
    public const int MaxNesting = 60;
    public const int MaxImages = 200;
    public const long MaxImageBytes = 64L << 20;
    public const int MaxCells = 100_000;
    public const int MaxListItems = 20_000;
    public const int MaxNodes = 500_000;

    public static ImportBody Render(IList<Block> blocks, long maxBytes) =>
        new() { Encoding = "nix-render", Render = WorkerJson.Parse(RenderJson.Write(blocks.Count == 0 ? [new Block { Kind = "paragraph" }] : blocks, maxBytes)) };

    public static ImportItem Note(string sourceId, string? parent, int order, string title, ImportBody body) =>
        ImportPlanner.NoteItem(sourceId, parent, order, title, body);

    public static ImportItem AssetItem(int order, (string SourceId, ImportFile File) asset) => new()
    {
        SourceId = asset.SourceId,
        ParentSourceId = "root",
        Order = order,
        Title = asset.File.FileName,
        ItemType = "file",
        FinalLifecycleState = "active",
        File = asset.File,
    };

    /// <summary>
    /// Pads every row to the widest one. The padded cells of a document's tables are counted in
    /// <paramref name="padded"/>, so one wide row cannot multiply every other row past <see cref="MaxCells"/>.
    /// </summary>
    public static void PadRows(IList<Row> rows, ref long padded)
    {
        var width = rows.Max(row => row.Cells.Count);
        padded += (long)rows.Count * width;
        if (padded > MaxCells)
        {
            throw new ImportPlanException($"tables exceed {MaxCells} cells once their rows are filled out");
        }
        foreach (var row in rows)
        {
            while (row.Cells.Count < width)
            {
                row.Cells.Add([]);
            }
        }
    }

    /// <summary>Lower-cases ASCII names (tags, attributes, class tokens) without the culture rules.</summary>
    public static string Lower(string value) => CultureInfo.InvariantCulture.TextInfo.ToLower(value);

    /// <summary>Footnote texts as a final numbered "Notes" section; nothing when there are none.</summary>
    public static void AppendNotes(IList<Block> blocks, IEnumerable<string> notes)
    {
        ListItem[] items = [.. notes.Select(text => new ListItem { Blocks = [new Block { Kind = "paragraph", Runs = [new Run { Text = text }] }] })];
        if (items.Length > 0)
        {
            blocks.Add(new Block { Kind = "heading", Level = 2, Runs = [new Run { Text = "Notes" }] });
            blocks.Add(new Block { Kind = "list", Ordered = true, Items = items });
        }
    }

    public static void AddUnique(IList<string> values, string value)
    {
        if (!values.Contains(value, StringComparer.Ordinal))
        {
            values.Add(value);
        }
    }

    /// <summary>The whole text of an upload as UTF-8 (a BOM dropped, bad bytes replaced); NUL bytes mark a binary file.</summary>
    public static string ReadText(ImportSource source, ImportPlanLimits limits, string label)
    {
        var body = ImportPlanner.ReadFileBounded(source.Path, limits.MaxBodyBytes).AsSpan();
        if (body.Contains((byte)0))
        {
            throw new ImportPlanException(label + " input appears to be binary");
        }
        return Encoding.UTF8.GetString(body.StartsWith("﻿"u8) ? body[3..] : body);
    }

    /// <summary>An http, https or mailto address without control characters or spaces; anything else is no link.</summary>
    public static string? SafeHref(string? value)
    {
        var href = value?.Trim() ?? string.Empty;
        return href.Length is > 0 and <= 2048
            && !href.Any(c => c < 0x20 || c == 0x7f || c == ' ')
            && Uri.TryCreate(href, UriKind.Absolute, out var uri)
            && uri.Scheme is "http" or "https" or "mailto"
            && uri.UserInfo.Length == 0
            ? href
            : null;
    }

    /// <summary>Joins the runs of a block, and of the blocks inside it, with line breaks (a table cell holds runs only).</summary>
    public static void CollectRuns(Block block, List<Run> into)
    {
        if (into.Count > 0 && into[^1].Text != "\n")
        {
            into.Add(new Run { Text = "\n" });
        }
        if (block.Kind == "code" && block.Text is { } code)
        {
            into.Add(new Run { Text = code, Styles = ["code"] });
        }
        into.AddRange(block.RunsOrEmpty);
        foreach (var child in block.BlocksOrEmpty)
        {
            CollectRuns(child, into);
        }
        foreach (var item in block.ItemsOrEmpty)
        {
            foreach (var child in item.Blocks)
            {
                CollectRuns(child, into);
            }
        }
    }
}

/// <summary>
/// The images one document keeps as child files. A data image or a notebook output has no member in
/// the source (its path is <c>inline/NNNN</c>, re-derived from the source at commit); an archive image
/// is a member of the zip, as in DOCX. Caps: <see cref="ImportBuild.MaxImages"/> files and
/// <see cref="ImportBuild.MaxImageBytes"/> bytes in all.
/// </summary>
internal sealed class ImageSet(List<byte[]>? inlineBytes = null)
{
    private readonly Dictionary<string, (string SourceId, ImportFile File)?> _byPath = new(StringComparer.Ordinal);
    private long _bytes;

    public List<(string SourceId, ImportFile File)> Used { get; } = [];

    /// <summary>True when the cap refused an image, so the caller can report it.</summary>
    public bool Refused { get; private set; }

    public (string SourceId, ImportFile File)? FromData(byte[] data, CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        var metadata = FileInspector.InspectHeader(data.AsSpan(0, Math.Min(data.Length, FileInspector.HeaderLimit)), data.Length);
        if (!Usable(metadata, data.Length))
        {
            return null;
        }
        var sourceId = NextId();
        var file = new ImportFile
        {
            SourceKind = "asset",
            AssetPath = string.Create(CultureInfo.InvariantCulture, $"inline/{Used.Count + 1:D4}"),
            FileName = FileNameFor(metadata.MediaType, Used.Count + 1),
            MediaType = metadata.MediaType,
            ByteLength = data.Length,
            Sha256 = Convert.ToHexStringLower(SHA256.HashData(data)),
            Previewable = metadata.Previewable,
            PixelWidth = metadata.Width,
            PixelHeight = metadata.Height,
        };
        inlineBytes?.Add(data);
        return Track(sourceId, file);
    }

    public (string SourceId, ImportFile File)? FromEntry(ZipArchive archive, string path, CancellationToken cancellationToken)
    {
        // A refused image is remembered too, so repeated references do not hash the member again.
        if (_byPath.TryGetValue(path, out var known))
        {
            return known;
        }
        (string SourceId, ImportFile File)? asset = null;
        if (ImportArchive.Find(archive, path) is { } entry && DocxImport.InspectAsset(entry, path[(path.LastIndexOf('/') + 1)..], cancellationToken) is { } file
            && file.MediaType != "image/svg+xml" && Usable(new FileMetadata(file.MediaType, file.Previewable, file.PixelWidth, file.PixelHeight), file.ByteLength))
        {
            asset = Track(NextId(), file);
        }
        _byPath[path] = asset;
        return asset;
    }

    public static Block ImageBlock((string SourceId, ImportFile File) asset, string alt) =>
        new() { Kind = "image", Src = "nix-file:" + asset.SourceId, Alt = alt.Length == 0 ? asset.File.FileName : alt, Width = asset.File.PixelWidth ?? 0 };

    private string NextId() => string.Create(CultureInfo.InvariantCulture, $"asset-{Used.Count + 1:D4}");

    private bool Usable(FileMetadata metadata, long length)
    {
        if (metadata.Malformed || !metadata.MediaType.StartsWith("image/", StringComparison.Ordinal) || metadata.MediaType == "image/svg+xml")
        {
            return false;
        }
        if (Used.Count >= ImportBuild.MaxImages || _bytes + length > ImportBuild.MaxImageBytes)
        {
            Refused = true;
            return false;
        }
        return true;
    }

    private (string SourceId, ImportFile File) Track(string sourceId, ImportFile file)
    {
        _bytes += file.ByteLength;
        var asset = (sourceId, file);
        Used.Add(asset);
        return asset;
    }

    private static string FileNameFor(string mediaType, int number) => string.Create(
        CultureInfo.InvariantCulture,
        $"image-{number:D4}.{mediaType switch { "image/jpeg" => "jpg", "image/png" => "png", "image/gif" => "gif", "image/webp" => "webp", _ => "avif" }}");
}
