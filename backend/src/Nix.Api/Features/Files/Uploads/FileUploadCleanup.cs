using Nix.Abstractions;
using Nix.Abstractions.Workers;
using Nix.Domain.Files;
using Nix.Domain.Tenancy;
using Nix.Persistence.ObjectStorage;

namespace Nix.Features.Files.Uploads;

/// <summary>Cancellation and rejection discard all three possible objects. Publication keeps the version and thumbnail.</summary>
internal static class FileUploadCleanup
{
    internal static ValueTask<WorkerJobRecord> QueueDiscardAsync(
        IWorkerJobStore jobs,
        NixSessionContext scoped,
        WorkspaceId workspaceId,
        FileUploadId id,
        DateTimeOffset notBefore,
        CancellationToken cancellationToken) =>
        ObjectCleanupJobs.QueueAsync(
            jobs,
            scoped.TenantId,
            scoped.PrincipalId,
            workspaceId,
            "file-upload",
            id.Value,
            notBefore,
            [
                ObjectStorageKeys.FileUpload(scoped.TenantId, id),
                ObjectStorageKeys.FileVersion(scoped.TenantId, id),
                ObjectStorageKeys.FileThumbnail(scoped.TenantId, id),
            ],
            cancellationToken);
}
