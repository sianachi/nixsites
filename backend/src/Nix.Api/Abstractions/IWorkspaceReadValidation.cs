using Nix.Domain.Tenancy;

namespace Nix.Abstractions;

/// <summary>Rechecks the membership and readable workspace set used to compose a response.</summary>
public interface IWorkspaceReadValidation
{
    /// <summary>Checks the active role if supplied and verifies any previously read workspace set.</summary>
    public ValueTask<bool> RecheckAsync(WorkspaceId? workspace, CancellationToken cancellationToken);
}
