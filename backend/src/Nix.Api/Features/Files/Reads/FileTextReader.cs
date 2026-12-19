using System.Text;
using Nix.Abstractions;
using Nix.Abstractions.Files;
using Nix.Domain.Files;
using Nix.Domain.Items;
using Nix.Persistence.Embeddings;
using Nix.Workers.Import;
using Nix.Workers.Transfer;

namespace Nix.Features.Files;

public enum FileTextStatus
{
    Ok,
    /// <summary>No readable version, a locked body, a withheld item, or no object store: all alike to the caller.</summary>
    NotFound,
    /// <summary>Not a PDF, DOCX or text file, or no text could be read from it.</summary>
    Unsupported,
    TooLarge,
}

/// <summary>
/// The text of a file's shown version, for a pet that cannot decode files itself. Authorization is
/// the download's own (<see cref="IFileStore.AuthorizeDownloadAsync"/>: permission, tree and lock),
/// plus the pet's withheld flag for a pet turn.
/// </summary>
public sealed class FileTextReader(IFileStore files, IItemTree tree, AccessTokenSessionContext access, FileObjectCopy copy)
{
    public const int MaxChars = 14_000;
    private const long MaxTextBytes = 5L << 20;
    private const long MaxSourceBytes = 32L << 20;
    private static readonly TimeSpan Deadline = TimeSpan.FromSeconds(30);
    private static readonly ImportPlanLimits Limits = new(MaxSourceBytes, 16L << 20, FileChunker.MaxTextBytes, FileChunker.MaxTextBytes, 10_000, 32, 30);
    private static readonly HashSet<string> TextExtensions = new(StringComparer.OrdinalIgnoreCase)
    {
        ".txt", ".md", ".markdown", ".csv", ".tsv", ".json", ".yaml", ".yml", ".xml", ".log", ".ini", ".toml",
    };

    public async Task<(FileTextStatus Status, FileTextResponse? Text)> ReadAsync(ItemId itemId, CancellationToken cancellationToken)
    {
        var item = await tree.FindAsync(itemId, cancellationToken).ConfigureAwait(false);
        if (item is null || access.IsPetTurn && await tree.IsWithheldFromPetsAsync(item.Id, cancellationToken).ConfigureAwait(false))
        {
            return (FileTextStatus.NotFound, null);
        }
        var file = await files.AuthorizeDownloadAsync(itemId, null, cancellationToken).ConfigureAwait(false);
        if (file is null || file.State == FileVersionStates.Revoked)
        {
            return (FileTextStatus.NotFound, null);
        }

        var extension = Path.GetExtension(file.FileName);
        var format = FileChunker.FormatOf(file.FileName, file.StoredMediaType);
        var plain = file.StoredMediaType.StartsWith("text/", StringComparison.OrdinalIgnoreCase)
            || TextExtensions.Contains(extension)
            || file.StoredMediaType is "application/json" or "application/xml" or "application/yaml" or "application/csv";
        if (!plain && format is not ("pdf" or "docx"))
        {
            return (FileTextStatus.Unsupported, null);
        }
        if (file.ByteLength > (plain ? MaxTextBytes : MaxSourceBytes))
        {
            return (FileTextStatus.TooLarge, null);
        }

        var path = Path.Combine(Path.GetTempPath(), "nix-file-text-" + Guid.NewGuid().ToString("N"));
        using var deadline = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
        deadline.CancelAfter(Deadline);
        try
        {
            try
            {
                await copy(file.ObjectKey, plain ? MaxTextBytes : MaxSourceBytes, path, deadline.Token).ConfigureAwait(false);
            }
            catch (ObjectTransferException exception) when (exception.NotFound)
            {
                return (FileTextStatus.NotFound, null);
            }
            catch (ObjectTransferException exception) when (exception.TooLarge)
            {
                return (FileTextStatus.TooLarge, null);
            }

            string text;
            if (plain)
            {
                text = await File.ReadAllTextAsync(path, Encoding.UTF8, deadline.Token).ConfigureAwait(false);
            }
            else
            {
                var source = new ImportSource(path, format!, file.FileName, file.FileName, file.StoredMediaType, file.ByteLength, file.Sha256);
                // shortcut: a parser that ignores the token (DOCX) is abandoned, not stopped; the same bound as indexing, a process sandbox is the upgrade.
                var plan = await Task.Run(() => ImportPlanner.ParseAsync(source, Limits, deadline.Token), deadline.Token)
                    .WaitAsync(deadline.Token).ConfigureAwait(false);
                var body = plan.Items[0].Body;
                var blocks = body?.Render is { } render
                    ? FilePassages.RenderBlocks(render)
                    : FilePassages.TextBlocks(body?.Text ?? string.Empty, false);
                text = string.Join("\n\n", blocks.Select(block => block.Level > 0 ? new string('#', block.Level) + " " + block.Text : block.Text));
            }
            if (string.IsNullOrWhiteSpace(text))
            {
                // A scan has no text layer; the app may still read it.
                return (FileTextStatus.Unsupported, null);
            }
            return (FileTextStatus.Ok, new FileTextResponse(
                file.FileName, file.StoredMediaType, text.Length > MaxChars ? text[..MaxChars] : text, text.Length > MaxChars));
        }
        catch (ImportPlanException)
        {
            return (FileTextStatus.Unsupported, null);
        }
        finally
        {
            File.Delete(path);
        }
    }
}
