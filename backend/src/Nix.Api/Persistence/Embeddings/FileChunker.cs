using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging.Abstractions;
using Nix.Persistence.Sql;
using Nix.Workers.Import;
using Nix.Workers.Transfer;
using Npgsql;

namespace Nix.Persistence.Embeddings;

/// <summary>Copies the object stored under a key into a local file, refusing more than the byte limit.</summary>
public delegate Task FileObjectCopy(string objectKey, long maxBytes, string destinationPath, CancellationToken cancellationToken);

/// <summary>
/// Splits uploaded PDF, DOCX, plain text and Markdown files into passages in <c>item_chunk</c>, so the
/// pet's passage search finds them like note text. The shown version of each file is indexed; a new
/// version, or a file that predates this, makes the shown version differ from <c>file_body.indexed_version_id</c> and is picked up by the same query.
/// </summary>
/// <remarks>
/// Text comes from the import planner's readers (PdfPig and the DOCX reader), so a file is parsed
/// by the code that already handles imports. Scans, images and spreadsheets yield nothing and are marked
/// done without a download. Like <see cref="ChunkEmbedder"/>, it works across tenants through the
/// definer functions of the <c>FileChunks</c> migration; the embedder then fills in the vectors.
/// </remarks>
public sealed class FileChunker(
    NpgsqlDataSource dataSource,
    FileObjectCopy? copy,
    TimeProvider clock,
    ILogger<FileChunker>? logger = null) : BackgroundService
{
    /// <summary>Files larger than this are not downloaded.</summary>
    public const long MaxSourceBytes = 32L << 20;

    /// <summary>The most extracted text indexed for one file.</summary>
    public const long MaxTextBytes = 2L << 20;

    private const int BatchSize = 5;
    private static readonly TimeSpan ExtractionDeadline = TimeSpan.FromSeconds(30);
    private static readonly ImportPlanLimits Limits = new(MaxSourceBytes, 16L << 20, MaxTextBytes, MaxTextBytes, 10_000, 32, 30);
    private static readonly TimeSpan EmptyDelay = TimeSpan.FromSeconds(10);
    private static readonly TimeSpan FailureDelay = TimeSpan.FromSeconds(30);
    private static readonly TimeSpan SweepEvery = TimeSpan.FromMinutes(10);
    private readonly PooledSql _db = new(dataSource);
    private readonly ILogger<FileChunker> _logger = logger ?? NullLogger<FileChunker>.Instance;
    private DateTimeOffset _nextSweep;

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        await Task.Yield();
        // No object store configured: there are no files to read.
        while (copy is not null && !stoppingToken.IsCancellationRequested)
        {
            try
            {
                if (await IndexOnceAsync(stoppingToken).ConfigureAwait(false) == 0)
                {
                    await Task.Delay(EmptyDelay, clock, stoppingToken).ConfigureAwait(false);
                }
            }
            catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested)
            {
                return;
            }
#pragma warning disable CA1031 // Justification: indexing is derived and retried; a transient failure must not end the loop.
            catch (Exception exception)
            {
                FileChunkerLog.Failed(_logger, exception);
                await Task.Delay(FailureDelay, clock, stoppingToken).ConfigureAwait(false);
            }
#pragma warning restore CA1031
        }
    }

    /// <summary>Indexes one batch and returns how many files it took; exposed for tests.</summary>
    public async Task<int> IndexOnceAsync(CancellationToken cancellationToken)
    {
        if (clock.GetUtcNow() >= _nextSweep)
        {
            await _db.RowsAsync("SELECT nix_drop_stale_file_chunks()", static _ => 0, cancellationToken).ConfigureAwait(false);
            _nextSweep = clock.GetUtcNow() + SweepEvery;
        }

        var pending = await _db.RowsAsync(
            "SELECT * FROM nix_find_unindexed_files(@limit)",
            static reader => new PendingFile(
                reader.GetGuid(0), reader.GetGuid(1), reader.GetGuid(2), reader.GetString(3),
                reader.GetString(4), reader.GetString(5), reader.GetInt64(6), reader.GetString(7)),
            cancellationToken,
            NixParameter.Integer("limit", BatchSize)).ConfigureAwait(false);

        foreach (var file in pending)
        {
            var passages = await ExtractAsync(file, cancellationToken).ConfigureAwait(false);
            await _db.RowsAsync(
                "SELECT nix_replace_file_chunks(@tenant, @item, @version, @headings, @bodies, @hashes)",
                static _ => 0,
                cancellationToken,
                NixParameter.Uuid("tenant", file.TenantId),
                NixParameter.Uuid("item", file.ItemId),
                NixParameter.Uuid("version", file.VersionId),
                NixParameter.TextArray("headings", [.. passages.Select(passage => passage.Heading)]),
                NixParameter.TextArray("bodies", [.. passages.Select(passage => passage.Body)]),
                NixParameter.TextArray("hashes", [.. passages.Select(passage => passage.Hash)])).ConfigureAwait(false);
        }
        return pending.Count;
    }

    /// <summary>The file's passages; none for a format or file that is not indexed, so it is marked done.</summary>
    private async Task<IReadOnlyList<FilePassage>> ExtractAsync(PendingFile file, CancellationToken cancellationToken)
    {
        var format = FormatOf(file.FileName, file.MediaType);
        if (format is null)
        {
            return [];
        }
        if (file.ByteLength > MaxSourceBytes)
        {
            FileChunkerLog.Skipped(_logger, file.ItemId, "the file is larger than the indexing limit");
            return [];
        }

        var path = Path.Combine(Path.GetTempPath(), "nix-file-index-" + Guid.NewGuid().ToString("N"));
        using var deadline = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
        deadline.CancelAfter(ExtractionDeadline);
        try
        {
            try
            {
                await copy!(file.ObjectKey, MaxSourceBytes, path, deadline.Token).ConfigureAwait(false);
            }
            catch (ObjectTransferException exception) when (exception.NotFound || exception.TooLarge)
            {
                FileChunkerLog.Skipped(_logger, file.ItemId, exception.NotFound ? "the stored object is missing" : "the stored object is too large");
                return [];
            }
            var source = new ImportSource(path, format, file.FileName, file.FileName, file.MediaType, file.ByteLength, file.Sha256);
            // shortcut: a parser that ignores the token (DOCX) is abandoned, not stopped, and finishes on a pool thread; one file at a time bounds it, a process-level sandbox is the upgrade.
            var plan = await Task.Run(() => ImportPlanner.ParseAsync(source, Limits, deadline.Token), deadline.Token)
                .WaitAsync(deadline.Token).ConfigureAwait(false);
            var body = plan.Items[0].Body;
            var blocks = body?.Render is { } render
                ? FilePassages.RenderBlocks(render)
                : FilePassages.TextBlocks(body?.Text ?? string.Empty, format == "markdown");
            return FilePassages.Pack(blocks);
        }
        catch (ImportPlanException exception)
        {
            // A scan, an encrypted or damaged file, or text past the cap: nothing to index, and nothing to retry.
            FileChunkerLog.Skipped(_logger, file.ItemId, exception.Code);
            return [];
        }
#pragma warning disable CA1031 // Justification: one bad file must not stop indexing for everyone; it is marked done with no passages.
        catch (Exception exception) when (!cancellationToken.IsCancellationRequested)
        {
            var kind = exception.GetType().Name;
            FileChunkerLog.Skipped(_logger, file.ItemId, kind);
            return [];
        }
#pragma warning restore CA1031
        finally
        {
            File.Delete(path);
        }
    }

    internal static string? FormatOf(string fileName, string mediaType)
    {
        var extension = Path.GetExtension(fileName).ToUpperInvariant();
        return extension switch
        {
            ".PDF" => "pdf",
            ".DOCX" => "docx",
            ".MD" or ".MARKDOWN" => "markdown",
            ".TXT" => "txt",
            _ => mediaType.ToUpperInvariant() switch
            {
                "APPLICATION/PDF" => "pdf",
                "TEXT/MARKDOWN" => "markdown",
                "TEXT/PLAIN" => "txt",
                _ => null,
            },
        };
    }

    private sealed record PendingFile(
        Guid TenantId, Guid ItemId, Guid VersionId, string ObjectKey, string FileName, string MediaType, long ByteLength, string Sha256);
}

internal static partial class FileChunkerLog
{
    [LoggerMessage(Level = LogLevel.Warning, Message = "Indexing uploaded files failed; retrying shortly.")]
    internal static partial void Failed(ILogger logger, Exception exception);

    [LoggerMessage(Level = LogLevel.Information, Message = "File {ItemId} is not indexed for pet retrieval: {Reason}.")]
    internal static partial void Skipped(ILogger logger, Guid itemId, string reason);
}
