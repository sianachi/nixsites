using Microsoft.EntityFrameworkCore;
using Nix.Abstractions;
using Nix.Abstractions.Files;
using Nix.Domain.Files;
using Nix.Domain.Tenancy;

namespace Nix.Persistence.DirectMessages;

internal sealed record DirectAttachmentRow(Guid Id, Guid MessageId, string Name, long Bytes, string MediaType, bool Thumbnail);
internal sealed record DirectAttachmentStatus(string Status, string? Failure);

internal sealed class DirectAttachmentStore(NixDbContext database, INixSessionContextAccessor session, TimeProvider clock)
{
    private NixSessionContext Actor => session.Current
        ?? throw new InvalidOperationException("A direct attachment requires a principal context.");

    internal Task StageAsync(Guid conversation, Guid upload, string name, long bytes, CancellationToken stop) =>
        database.Database.ExecuteSqlInterpolatedAsync($"""
            INSERT INTO direct_attachment (tenant_id, conversation_id, upload_id, actor_id, file_name, byte_length)
            VALUES ({Actor.TenantId.Value}, {conversation}, {upload}, {Actor.PrincipalId.Value}, {name}, {bytes})
            ON CONFLICT (tenant_id, upload_id) DO NOTHING
            """, stop);

    internal Task<bool> HasInspectedBytesAsync(Guid upload, CancellationToken stop) =>
        database.Database.SqlQuery<bool>($"""
            SELECT EXISTS (SELECT 1 FROM direct_attachment WHERE tenant_id = {Actor.TenantId.Value}
                AND upload_id = {upload} AND actor_id = {Actor.PrincipalId.Value} AND media_type IS NOT NULL) AS "Value"
            """).SingleAsync(stop);

    internal async Task<FileRecord?> CompleteAsync(FileUpload upload, CompleteFileUpload request, CancellationToken stop)
    {
        var now = clock.GetUtcNow();
        if (upload.Status is not ("pending_upload" or "completed")
            || (upload.Status != "completed" && upload.ExpiresAt <= now)
            || request.ByteLength != upload.DeclaredByteLength)
        {
            return null;
        }

        var tenant = Actor.TenantId.Value;
        var actor = Actor.PrincipalId.Value;
        var thumbnail = request.ThumbnailWidth is not null;
        var count = await database.Database.ExecuteSqlInterpolatedAsync($"""
            UPDATE direct_attachment SET media_type = {request.DetectedMediaType}, thumbnail = {thumbnail}
            WHERE tenant_id = {tenant} AND actor_id = {actor} AND upload_id = {upload.Id.Value}
              AND message_id IS NULL
            """, stop).ConfigureAwait(false);
        if (count == 0 && upload.Status != "completed")
        {
            return null;
        }

        // The worker's receipt describes inspected bytes. This does not create a workspace item.
        var version = new FileVersionRecord(upload.Id.Value, 1, upload.FileName, request.DetectedMediaType,
            request.ByteLength, request.Sha256, request.Previewable, request.PixelWidth, request.PixelHeight, now, true);
        return new FileRecord(upload.Id.Value, upload.WorkspaceId.Value, version, [version]);
    }

    internal Task<DirectAttachmentStatus?> StatusAsync(Guid conversation, Guid upload, CancellationToken stop) =>
        database.Database.SqlQuery<DirectAttachmentStatus>($"""
            SELECT CASE WHEN f.status IN ('failed', 'cancelled') THEN f.status
                        WHEN a.message_id IS NOT NULL THEN 'sent'
                        WHEN f.expires_at <= clock_timestamp() THEN 'expired'
                        WHEN a.media_type IS NOT NULL THEN 'ready' ELSE 'pending' END AS "Status",
                   f.failure_code AS "Failure"
            FROM direct_attachment a
            JOIN file_upload f ON f.tenant_id = a.tenant_id AND f.upload_id = a.upload_id
            WHERE a.tenant_id = {Actor.TenantId.Value} AND a.conversation_id = {conversation}
              AND a.upload_id = {upload} AND a.actor_id = {Actor.PrincipalId.Value}
              AND EXISTS (SELECT 1 FROM direct_conversation c WHERE c.tenant_id = a.tenant_id AND c.id = a.conversation_id)
            """).SingleOrDefaultAsync(stop);

    internal async Task<bool> CanClaimAsync(Guid conversation, Guid message, Guid[] uploads, CancellationToken stop)
    {
        var tenant = Actor.TenantId.Value;
        var actor = Actor.PrincipalId.Value;
        foreach (var upload in uploads.Order())
        {
            await new AdvisoryLocks(database).LockFileUploadAsync(tenant, upload, stop).ConfigureAwait(false);
        }

        var count = await database.Database.SqlQuery<int>($"""
            SELECT count(*)::integer AS "Value" FROM direct_attachment a
            JOIN file_upload f ON f.tenant_id = a.tenant_id AND f.upload_id = a.upload_id
            WHERE a.tenant_id = {tenant} AND a.conversation_id = {conversation} AND a.actor_id = {actor}
              AND a.upload_id = ANY({uploads}) AND a.media_type IS NOT NULL
              AND (a.message_id = {message} OR
                   (a.message_id IS NULL AND f.status = 'pending_upload' AND f.expires_at > clock_timestamp()))
            """).SingleAsync(stop).ConfigureAwait(false);
        return count == uploads.Length;
    }

    internal async Task ClaimAsync(Guid conversation, Guid message, Guid[] uploads, CancellationToken stop)
    {
        var tenant = Actor.TenantId.Value;
        var actor = Actor.PrincipalId.Value;
        await database.Database.ExecuteSqlInterpolatedAsync($"""
            UPDATE direct_attachment SET message_id = {message}
            WHERE tenant_id = {tenant} AND conversation_id = {conversation} AND actor_id = {actor}
              AND upload_id = ANY({uploads}) AND message_id IS NULL
            """, stop).ConfigureAwait(false);
        await database.Database.ExecuteSqlInterpolatedAsync($"""
            UPDATE file_upload SET status = 'completed', updated_at = clock_timestamp()
            WHERE tenant_id = {tenant} AND actor_id = {actor}
              AND upload_id = ANY({uploads}) AND status = 'pending_upload'
            """, stop).ConfigureAwait(false);
    }

    internal async Task<IReadOnlyList<DirectAttachmentRow>> ListAsync(Guid conversation, Guid[] messages, CancellationToken stop) =>
        await database.Database.SqlQuery<DirectAttachmentRow>($"""
            SELECT upload_id AS "Id", message_id AS "MessageId", file_name AS "Name",
                   byte_length AS "Bytes", media_type AS "MediaType", thumbnail AS "Thumbnail"
            FROM direct_attachment WHERE tenant_id = {Actor.TenantId.Value} AND conversation_id = {conversation}
              AND message_id = ANY({messages}) ORDER BY upload_id
            """).ToListAsync(stop).ConfigureAwait(false);

    internal Task<DirectAttachmentRow?> FindAsync(WorkspaceId workspace, Guid conversation, Guid upload, CancellationToken stop) =>
        database.Database.SqlQuery<DirectAttachmentRow>($"""
            SELECT a.upload_id AS "Id", a.message_id AS "MessageId", a.file_name AS "Name",
                   a.byte_length AS "Bytes", a.media_type AS "MediaType", a.thumbnail AS "Thumbnail"
            FROM direct_attachment a JOIN direct_conversation c ON c.tenant_id = a.tenant_id AND c.id = a.conversation_id
            WHERE c.tenant_id = {Actor.TenantId.Value} AND c.workspace_id = {workspace.Value} AND c.id = {conversation}
              AND a.upload_id = {upload} AND a.message_id IS NOT NULL
            """).SingleOrDefaultAsync(stop);
}
