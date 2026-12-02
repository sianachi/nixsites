namespace Nix.Abstractions;

/// <summary>A stored skill row; the rows come through row-level security, so a personal skill is only ever the caller's.</summary>
public sealed class SkillRow
{
    public Guid Id { get; set; }
    public Guid? WorkspaceId { get; set; }
    public Guid? OwnerPrincipalId { get; set; }
    public string Name { get; set; } = "";
    public string Description { get; set; } = "";
    public string Instructions { get; set; } = "";
    public string Files { get; set; } = "[]";
    public Guid CreatedBy { get; set; }
    public DateTimeOffset CreatedAt { get; set; }

    internal string Scope => WorkspaceId is null ? "personal" : "workspace";
}

/// <summary>Reads and writes pet skills and the skills a chat enables. Uniqueness violations surface as the database's own exception.</summary>
public interface ISkillStore
{
    /// <summary>The workspace's skills when <paramref name="workspaceId"/> is set, otherwise the person's own, by name.</summary>
    public Task<IReadOnlyList<SkillRow>> ListAsync(Guid? workspaceId, Guid principalId, CancellationToken cancellationToken);

    /// <summary>One skill of that library, or <see langword="null"/>.</summary>
    public Task<SkillRow?> FindAsync(Guid? workspaceId, Guid principalId, Guid id, CancellationToken cancellationToken);

    /// <summary>Replaces a skill's text.</summary>
    public Task UpdateAsync(Guid id, string name, string description, string instructions, string filesJson, DateTimeOffset now, CancellationToken cancellationToken);

    /// <summary>Adds a skill to a workspace library, or to the person's own when <paramref name="workspaceId"/> is null.</summary>
    public Task InsertAsync(Guid id, Guid tenantId, Guid principalId, Guid? workspaceId, string name, string description, string instructions, string filesJson,
        DateTimeOffset now, CancellationToken cancellationToken);

    /// <summary>Removes a skill; chat lists drop it by cascade.</summary>
    public Task DeleteAsync(Guid id, CancellationToken cancellationToken);

    /// <summary>Copies a skill into a workspace library under a new id.</summary>
    public Task CopyAsync(Guid newId, Guid sourceId, Guid workspaceId, Guid createdBy, DateTimeOffset now, CancellationToken cancellationToken);

    /// <summary>Which of <paramref name="ids"/> are in the workspace library or the person's own.</summary>
    public Task<IReadOnlySet<Guid>> UsableAsync(Guid[] ids, Guid workspaceId, Guid principalId, CancellationToken cancellationToken);

    /// <summary>Replaces the skills the person can see that a chat enables with <paramref name="ids"/>, in order.</summary>
    public Task ReplaceEnabledAsync(Guid itemId, Guid tenantId, Guid principalId, Guid[] ids, DateTimeOffset now, CancellationToken cancellationToken);

    /// <summary>The skills enabled on an item that its workspace library or the person owns, in enable order.</summary>
    public Task<IReadOnlyList<SkillRow>> EnabledAsync(Guid itemId, Guid principalId, CancellationToken cancellationToken);
}
