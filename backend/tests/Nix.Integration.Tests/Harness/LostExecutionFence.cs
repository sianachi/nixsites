using Nix.Abstractions.Workers;

namespace Nix.Integration.Tests.Harness;

/// <summary>Simulates lease loss after the callback has written its response, immediately before commit.</summary>
internal sealed class LostExecutionFence : IWorkerExecutionFence
{
    public ValueTask<bool> HoldAsync(
        Guid jobId,
        string owner,
        WorkerExecutionAuthorization authorization,
        CancellationToken cancellationToken) => ValueTask.FromResult(false);
}
