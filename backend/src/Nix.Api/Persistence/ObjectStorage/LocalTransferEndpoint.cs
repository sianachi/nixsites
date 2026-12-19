using System.Buffers;
using System.Security.Cryptography;
using Microsoft.AspNetCore.Http.Features;

namespace Nix.Persistence.ObjectStorage;

/// <summary>Capability-only transport. No tenant scope, cookies, database transaction or response buffering.</summary>
internal sealed class LocalTransferEndpoint(LocalObjectStore store) : IDisposable
{
    private const int BufferSize = 64 * 1024;
    private const long MaximumPlanBytes = 100L * 1024 * 1024;
    private readonly FileStream _writer = store.Private.AcquireWriter();
    private readonly FileStream? _publisher = store.Published?.AcquireWriter();
    private readonly SemaphoreSlim _transfers = new(32, 32);

    internal async Task HandleAsync(HttpContext context)
    {
        var response = context.Response;
        response.Headers.CacheControl = "no-store";
        response.Headers.ContentSecurityPolicy = "sandbox; default-src 'none'; base-uri 'none'; frame-ancestors 'none'";
        response.Headers.XContentTypeOptions = "nosniff";
        response.Headers["Referrer-Policy"] = "no-referrer";
        var grant = store.Authorize(context.Request);
        // A capability is a credential. Later diagnostics must never see it, even on failure.
        context.Request.QueryString = QueryString.Empty;
        if (context.Features.Get<IHttpRequestFeature>() is { } feature)
        {
            feature.RawTarget = LocalObjectStore.Route;
        }
        if (grant is null)
        {
            response.StatusCode = StatusCodes.Status403Forbidden;
            return;
        }
        if (!_transfers.Wait(0))
        {
            response.Headers.RetryAfter = "2";
            response.StatusCode = StatusCodes.Status429TooManyRequests;
            return;
        }
        try
        {
            var volume = grant.Publication ? store.Published! : store.Private;
            var path = volume.Resolve(grant.Key, create: grant.Method == "PUT");
            switch (grant.Method)
            {
                case "GET":
                    await ReadAsync(context, grant, path).ConfigureAwait(false);
                    break;
                case "PUT":
                    response.StatusCode = await UploadAsync(context, volume, grant, path).ConfigureAwait(false);
                    break;
                case "DELETE":
                    File.Delete(path);
                    response.StatusCode = StatusCodes.Status204NoContent;
                    break;
                default:
                    response.StatusCode = StatusCodes.Status403Forbidden;
                    break;
            }
        }
        catch (Exception error) when (!response.HasStarted && error is FileNotFoundException or DirectoryNotFoundException)
        {
            response.StatusCode = grant.Method == "DELETE" ? StatusCodes.Status204NoContent : StatusCodes.Status404NotFound;
        }
        catch (BadHttpRequestException error) when (!response.HasStarted)
        {
            response.StatusCode = error.StatusCode;
        }
        catch (OperationCanceledException) when (!response.HasStarted && !context.RequestAborted.IsCancellationRequested)
        {
            response.StatusCode = StatusCodes.Status408RequestTimeout;
        }
        catch (Exception error) when (!response.HasStarted && error is IOException or UnauthorizedAccessException)
        {
            response.StatusCode = StatusCodes.Status503ServiceUnavailable;
        }
        finally
        {
            _transfers.Release();
        }
    }

    private static async Task ReadAsync(HttpContext context, LocalTransferGrant grant, string path)
    {
        var stream = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.Read | FileShare.Delete,
            bufferSize: 1, FileOptions.Asynchronous | FileOptions.SequentialScan);
        await using (stream.ConfigureAwait(false))
        {
            if (grant.Response?.GetValueOrDefault("response-content-disposition") is { } disposition)
            {
                context.Response.Headers.ContentDisposition = disposition;
            }
            context.Response.Headers.CacheControl = grant.Response?.GetValueOrDefault("response-cache-control") ?? "no-store";
            var type = grant.Response?.GetValueOrDefault("response-content-type") ?? "application/octet-stream";
            await Results.Stream(stream, type, enableRangeProcessing: true).ExecuteAsync(context).ConfigureAwait(false);
        }
    }

    private async Task<int> UploadAsync(HttpContext context, LocalVolume volume, LocalTransferGrant grant, string path)
    {
        if (context.Request.ContentLength is not { } length)
        {
            return StatusCodes.Status411LengthRequired;
        }
        if (grant.Required?.ContainsKey("content-length") != true && length > MaximumPlanBytes)
        {
            return StatusCodes.Status413PayloadTooLarge;
        }
        if (context.Features.Get<IHttpMaxRequestBodySizeFeature>() is { IsReadOnly: false } limit)
        {
            limit.MaxRequestBodySize = length;
        }
        var immutable = grant.Required?.GetValueOrDefault("if-none-match") == "*";
        if (immutable && File.Exists(path))
        {
            return StatusCodes.Status412PreconditionFailed;
        }
        if (!volume.HasSpace(length))
        {
            return StatusCodes.Status507InsufficientStorage;
        }
        using var deadline = CancellationTokenSource.CreateLinkedTokenSource(context.RequestAborted);
        deadline.CancelAfter(LocalObjectStore.UploadTimeout);
        var temporary = volume.NewStagingPath();
        try
        {
            var checksum = grant.Required?.GetValueOrDefault("x-amz-checksum-sha256");
            if (!await CopyAsync(context.Request.Body, temporary, length, checksum, deadline.Token).ConfigureAwait(false))
            {
                return StatusCodes.Status400BadRequest;
            }
            deadline.Token.ThrowIfCancellationRequested();
            // Withdrawal may have finished while a publisher was still sending an old manifest.
            if (grant.Publication && store.HasExpired(grant))
            {
                return StatusCodes.Status403Forbidden;
            }
            return volume.Publish(temporary, grant.Key, immutable)
                ? StatusCodes.Status200OK : StatusCodes.Status412PreconditionFailed;
        }
        catch (IOException) when (immutable && File.Exists(path))
        {
            return StatusCodes.Status412PreconditionFailed;
        }
        catch (IOException) when (!volume.HasSpace(length))
        {
            return StatusCodes.Status507InsufficientStorage;
        }
        finally
        {
            File.Delete(temporary);
        }
    }

    private static async Task<bool> CopyAsync(Stream body, string temporary, long length, string? checksum, CancellationToken cancellationToken)
    {
        var file = new FileStream(temporary, FileMode.CreateNew, FileAccess.Write, FileShare.None,
            bufferSize: 1, FileOptions.Asynchronous | FileOptions.SequentialScan);
        await using (file.ConfigureAwait(false))
        {
            using var hash = checksum is null ? null : IncrementalHash.CreateHash(HashAlgorithmName.SHA256);
            using var owner = MemoryPool<byte>.Shared.Rent(BufferSize);
            var buffer = owner.Memory[..BufferSize];
            try
            {
                long written = 0;
                while (true)
                {
                    var count = await body.ReadAsync(buffer, cancellationToken).ConfigureAwait(false);
                    if (count == 0)
                    {
                        break;
                    }
                    if (count > length - written)
                    {
                        return false;
                    }
                    hash?.AppendData(buffer.Span[..count]);
                    await file.WriteAsync(buffer[..count], cancellationToken).ConfigureAwait(false);
                    written += count;
                }
                if (written != length || (hash is not null && Convert.ToBase64String(hash.GetHashAndReset()) != checksum))
                {
                    return false;
                }
                await file.FlushAsync(cancellationToken).ConfigureAwait(false);
                RandomAccess.FlushToDisk(file.SafeFileHandle);
                return true;
            }
            finally
            {
                buffer.Span.Clear();
            }
        }
    }

    public void Dispose()
    {
        _publisher?.Dispose();
        _writer.Dispose();
        _transfers.Dispose();
    }
}
