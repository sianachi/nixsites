using System.Text.Json;
using Nix.Abstractions;
using Nix.Abstractions.Importing;
using Nix.Abstractions.Workers;
using Nix.Domain.Identity;
using Nix.Domain.Importing;
using Nix.Domain.Tenancy;
using Nix.Features.DocumentImports;
using Nix.Persistence.ObjectStorage;

namespace Nix.Workers;

/// <summary>
/// Cleans up interrupted document commits in the job's own tenant scope after its lease expires.
/// Discard staged items and queue the objects for cleanup so retries create a single tree.
/// </summary>
public sealed class InterruptedImportCleanup(IIsolatedUnitOfWork isolated) : IInterruptedJobCleanup
{
    public IReadOnlyList<string> Kinds { get; } = ["import.commit"];

    public async Task CleanUpAsync(DispatchedWorkerJob job, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(job);
        if (job.ActorId is not { } actor || job.WorkspaceId is not { } workspace)
        {
            return;
        }
        Guid importId;
        try
        {
            importId = JsonSerializer.Deserialize(job.Payload, DocumentImportsJsonContext.Default.DocumentImportJobPayload)?.ImportId ?? Guid.Empty;
        }
        catch (JsonException)
        {
            return;
        }
        if (importId == Guid.Empty)
        {
            return;
        }
        var session = new NixSessionContext(new TenantId(job.TenantId), new WorkspaceId(workspace), new PrincipalId(actor));
        await isolated.RunAsync(session, async (services, token) =>
        {
            var imports = services.GetRequiredService<IDocumentImportStore>();
            var cleanup = await imports.FailAsync(DocumentImportId.From(importId), InterruptedJobSweep.ErrorCode, token).ConfigureAwait(false);
            if (cleanup is null)
            {
                return new IsolatedOutcome<bool>(false, Commit: true);
            }
            await ObjectCleanupJobs.QueueBatchedAsync(
                services.GetRequiredService<IWorkerJobStore>(),
                session.TenantId,
                session.PrincipalId,
                WorkspaceId.From(cleanup.WorkspaceId),
                "document-import",
                importId,
                services.GetRequiredService<ObjectCapabilitySigner>().GetCleanupNotBefore(),
                cleanup.ObjectKeys,
                token).ConfigureAwait(false);
            return new IsolatedOutcome<bool>(true, Commit: true);
        }, cancellationToken).ConfigureAwait(false);
    }
}
