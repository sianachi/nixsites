namespace Nix.Abstractions;

/// <summary>Where each link item points.</summary>
public interface ILinkTargets
{
    /// <summary>Records the target of a new link item.</summary>
    public Task AddAsync(Guid tenantId, Guid linkItemId, Guid targetItemId, Guid createdBy, DateTimeOffset now, CancellationToken cancellationToken);

    /// <summary>The stored targets of a link item (one, unless the row is damaged).</summary>
    public Task<IReadOnlyList<Guid>> TargetsAsync(Guid linkItemId, CancellationToken cancellationToken);
}
