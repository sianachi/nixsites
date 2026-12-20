namespace Nix.Abstractions;

/// <summary>Capture the current edge before reading. No principal, tenant or revision rides this signal.</summary>
public interface IChangeWakeups
{
    /// <summary>Resolves once a committed change might be available.</summary>
    public Task NextSignal { get; }
}
