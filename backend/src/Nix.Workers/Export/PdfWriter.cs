using System.Text;
using Nix.Workers.Archive;
using Nix.Workers.Render;
using PdfSharp.Pdf;

namespace Nix.Workers.Export;

/// <summary>
/// Draws records as a PDF: page size, margins, font and optional parts from <see cref="ExportOptions"/>,
/// laid out by <see cref="PdfLayout"/>, with an outline, link annotations and an optional contents
/// page. At most 1000 pages and fixed dates, so the same input gives the same bytes.
/// </summary>
public static class PdfWriter
{
    /// <summary>Replaces every rune no embedded font has a glyph for with "?", keeping line breaks and tabs.</summary>
    public static string PdfText(string value)
    {
        var sanitized = TextRules.Sanitize(value);
        var output = new StringBuilder(sanitized.Length);
        foreach (var rune in sanitized.EnumerateRunes())
        {
            output.Append(rune.Value is '\n' or '\t' || PdfFonts.FamilyFor(rune.Value, GoFonts.Family) is not null ? rune.ToString() : "?");
        }
        return output.ToString();
    }

    public static async Task WriteAsync(Stream output, IAsyncEnumerable<ExportRecord> records, StreamLimits limits, ExportOptions options, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(output);
        ArgumentNullException.ThrowIfNull(records);
        ArgumentNullException.ThrowIfNull(limits);
        ArgumentNullException.ThrowIfNull(options);
        PdfFonts.Register();
        using var document = new PdfDocument();
        document.Info.CreationDate = DateTime.UnixEpoch;
        document.Info.ModificationDate = DateTime.UnixEpoch;
        var layout = new PdfLayout(document, options);
        // The PDF library retains pages and rasters until it writes; bound cumulative input too.
        var count = 0;
        var remaining = Math.Min(limits.MaxBytes, 32L << 20);
        var buffered = new List<ExportRecord>();
        await foreach (var record in records.WithCancellation(cancellationToken).ConfigureAwait(false))
        {
            count++;
            if (count > limits.MaxRecords)
            {
                throw new StreamLimitException();
            }
            if (string.IsNullOrEmpty(record.Title))
            {
                throw new ArchiveFormatException("export record title is required");
            }
            remaining -= record.Title.Length;
            RenderTree.Walk(record.Blocks, block => remaining -= RenderTree.Plain(block.Runs).Length + (block.Text?.Length ?? 0));
            foreach (var raster in record.Images)
            {
                remaining -= raster.Data.Length;
            }
            if (remaining < 0)
            {
                throw new StreamLimitException();
            }
            if (!options.TableOfContents)
            {
                layout.BeginRecord(record, count - 1);
                layout.Write(record.Blocks);
                continue;
            }
            // The contents come first and need every page number, so records are laid out once all are in.
            buffered.Add(record);
        }
        if (count == 0)
        {
            throw new ArchiveFormatException("cannot export an empty PDF");
        }
        if (options.TableOfContents)
        {
            layout.ReserveContents(layout.ContentsPages(buffered.Sum(record => 1 + Headings(record))));
            for (var index = 0; index < buffered.Count; index++)
            {
                layout.BeginRecord(buffered[index], index);
                layout.Write(buffered[index].Blocks);
            }
        }
        layout.Finish();
        document.Info.Title = TextRules.ProjectTitle(layout.Entries.FirstOrDefault(entry => entry.Level == 0).Text ?? "Untitled").Title;
        using var buffer = new MemoryStream();
        await document.SaveAsync(buffer, closeStream: false).ConfigureAwait(false);
        if (buffer.Length > limits.MaxBytes)
        {
            throw new StreamLimitException();
        }
        buffer.Position = 0;
        await buffer.CopyToAsync(output, cancellationToken).ConfigureAwait(false);
    }

    // The headings the contents lists (levels 1 to 3), counted the way the layout records them.
    private static int Headings(ExportRecord record)
    {
        var total = 0;
        RenderTree.Walk(record.Blocks, block => total += block.Kind == "heading" && block.Level <= 3 && RenderTree.Plain(block.RunsOrEmpty).Trim().Length > 0 ? 1 : 0);
        return total;
    }
}
