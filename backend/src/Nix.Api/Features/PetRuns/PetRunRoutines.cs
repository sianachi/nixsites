using System.Diagnostics.CodeAnalysis;
using System.Globalization;
using System.Text.Json;
using Nix.Abstractions;
using Nix.Abstractions.Automations;
using Nix.Abstractions.PetRuns;
using Nix.Domain.Automations;
using Nix.Domain.Items;
using Nix.Domain.Primitives;
using Nix.Features.Items;
using Nix.Messaging;
using Nix.Persistence.Workspaces;

namespace Nix.Features.PetRuns;

internal sealed record StartPetRoutine(PetRoutineBinding Binding, ItemId? TargetItemId = null) : ICommand<PetRunResponse>;

internal static class PetRoutineServices
{
    internal static void AddPetRoutines(this IServiceCollection services)
    {
        services.AddScoped<IPetRunRoutineAuthorization, PetRoutinePolicy>();
        services.AddScoped<ICommandHandler<StartPetRoutine, PetRunResponse>, StartPetRoutineHandler>();
        services.AddScoped<IPetRunCapability, PetTaskRenameCapability>();
        services.AddScoped<IPetRunCapability, PetWebReadCapability>();
    }
}

[SuppressMessage("Performance", "CA1812", Justification = "Created by ASP.NET Core dependency injection.")]
internal sealed class StartPetRoutineHandler(
    IAutomationRuleStore rules, IItemTree items, IPermissionResolver permissions,
    INixSessionContextAccessor session, PetRunService runs) : ICommandHandler<StartPetRoutine, PetRunResponse>
{
    public async ValueTask<Result<PetRunResponse>> HandleAsync(StartPetRoutine command, CancellationToken cancellationToken)
    {
        var rule = await rules.GetForUpdateAsync(command.Binding.RuleId, cancellationToken).ConfigureAwait(false);
        if (!PetRoutinePolicy.TryRead(rule, command.Binding, out var routine)
            || session.Current is not { } caller || rule.OwnerPrincipalId != caller.PrincipalId || rule.TenantId != caller.TenantId
            || !await permissions.CanWriteWorkspaceAsync(rule.WorkspaceId, cancellationToken).ConfigureAwait(false))
        {
            return Unavailable();
        }

        // A schedule runs on its scoped task; an event rule on the item that fired it, which must
        // sit inside the scope (when there is one).
        var isEvent = rule.TriggerType != "schedule";
        if ((isEvent ? command.TargetItemId : rule.ScopeItemId) is not { } taskId
            || await items.FindAsync(taskId, cancellationToken).ConfigureAwait(false) is not
            { Type: "note", LifecycleState: ItemLifecycleState.Active } task
            || task.WorkspaceId != rule.WorkspaceId
            || (isEvent && rule.ScopeItemId is { } scope && task.Id != scope
                && !await items.IsVisibleSubtreeMemberAsync(rule.WorkspaceId, scope, task.Id, cancellationToken).ConfigureAwait(false)))
        {
            return Unavailable();
        }

        static Result<PetRunResponse> Unavailable() =>
            Result.Failure<PetRunResponse>(new NixError("pet_runs.routine_unavailable", "This scheduled pet job is no longer available."));

        return await runs.StartRoutineAsync(taskId,
            new StartPetRunRequest(routine.Brief, routine.SourceItemIds, Abilities: routine.Abilities, IncludeTargetText: routine.IncludeTargetText),
            command.Binding, cancellationToken).ConfigureAwait(false);
    }
}

[SuppressMessage("Performance", "CA1812", Justification = "Created by ASP.NET Core dependency injection.")]
internal sealed class PetRoutinePolicy(
    IAutomationRuleStore rules, IStructuralLock topology, IItemTree items, WorkspaceAdministrationStore workspaces) : IPetRunRoutineAuthorization
{
    /// <summary>The most record rows one run may write without a decision.</summary>
    internal const int MaximumRows = 25;

    public async Task<bool> AllowsAsync(
        PetRoutineBinding binding, PetRunRecord run, string capability, PetRunEffect effect, int rowsUsed,
        IReadOnlyList<PetRunProposal> proposals, CancellationToken cancellationToken)
    {
        if (run.WorkspaceScope || capability is not (PetTaskRenameCapability.Id or NixActionPetCapability.CapabilityName or PetWebReadCapability.Id))
        {
            return false;
        }

        // The rename runs inside this transaction, so it locks the topology and the rule. A write or web read runs
        // through a request of its own that needs the same locks: holding them here would stall it until it times out.
        var inProcess = capability == PetTaskRenameCapability.Id;
        if (inProcess)
        {
            await topology.AcquireWorkspaceTopologyAsync(run.WorkspaceId, cancellationToken).ConfigureAwait(false);
        }

        var rule = inProcess
            ? await rules.GetForUpdateAsync(binding.RuleId, cancellationToken).ConfigureAwait(false)
            : await rules.GetAsync(binding.RuleId, cancellationToken).ConfigureAwait(false);
        if (!TryRead(rule, binding, out var routine)
            || !AutomationGuards.MayAutoApplyPetEffect(rule.TriggerType)
            || rule.TenantId != run.TenantId || rule.OwnerPrincipalId != run.ActorId || rule.WorkspaceId != run.WorkspaceId
            || rule.ScopeItemId != run.ItemId || !routine.Abilities.Contains(capability, StringComparer.Ordinal))
        {
            return false;
        }

        return capability switch
        {
            PetTaskRenameCapability.Id => routine.AutoRename is { } rename
                && effect.Parameters.GetProperty("itemId").GetGuid() == run.ItemId?.Value
                && effect.Parameters.GetProperty("from").GetString() == rename.From
                && effect.Parameters.GetProperty("to").GetString() == rename.To,
            PetWebReadCapability.Id => AllowedDomain(routine, effect, proposals)
                && (await workspaces.FindForResponseAsync(run.WorkspaceId, cancellationToken).ConfigureAwait(false))?.PetsReadWeb is "on",
            _ => await AllowsWriteAsync(routine, run, effect, rowsUsed, proposals, cancellationToken).ConfigureAwait(false),
        };
    }

    /// <summary>The record rows an effect writes: one per upsert, one per batch row.</summary>
    internal static int Rows(PetRunEffect effect)
    {
        if (effect.Parameters.ValueKind != JsonValueKind.Object
            || !effect.Parameters.TryGetProperty("inputs", out var inputs) || Text(inputs, "operationId") is not { } operation)
        {
            return 0;
        }

        return operation == "UpsertRecord" ? 1
            : operation == "BatchRecords" && Child(Child(inputs, "body"), "rows") is { ValueKind: JsonValueKind.Array } rows ? rows.GetArrayLength() : 0;
    }

    // [SEC] An automatic write is only ever one of three owner-chosen kinds, confined to the routine's scope item
    // and its children. A trash, move, delete, schema or sharing operation is not on the list, so it waits for approval.
    private async Task<bool> AllowsWriteAsync(
        StartPetRunAction routine, PetRunRecord run, PetRunEffect effect, int rowsUsed, IReadOnlyList<PetRunProposal> proposals, CancellationToken cancellationToken)
    {
        if (run.ItemId is not { } scope || effect.Parameters.ValueKind != JsonValueKind.Object
            || !effect.Parameters.TryGetProperty("inputs", out var inputs) || StoresOutsideLink(routine, proposals, inputs))
        {
            return false;
        }

        var path = Child(inputs, "path");
        var body = Child(inputs, "body");
        switch (Text(inputs, "operationId"))
        {
            case "UpsertRecord" when Has(routine, "records.upsert"):
                return Plain(body) && Text(body, "keyField") is { Length: > 0 } && Text(body, "keyValue") is { Length: > 0 }
                    && rowsUsed + 1 <= MaximumRows
                    && await InScopeAsync(run, scope, Text(path, "parentId"), strict: false, cancellationToken).ConfigureAwait(false);
            case "BatchRecords" when Has(routine, "records.upsert"):
                if (Child(body, "rows") is not { ValueKind: JsonValueKind.Array } rows || rows.GetArrayLength() is 0 || rowsUsed + rows.GetArrayLength() > MaximumRows)
                {
                    return false;
                }

                // Pure keyed upserts only: a row that names an existing item (an update by id) or has no key waits.
                foreach (var row in rows.EnumerateArray())
                {
                    // [SEC] Keys that differ only in case would let the binder read another one than this check did.
                    if (row.ValueKind != JsonValueKind.Object || !Plain(row)
                        || row.EnumerateObject().GroupBy(property => property.Name, StringComparer.OrdinalIgnoreCase).Any(group => group.Count() > 1)
                        || Text(row, "keyField") is not { Length: > 0 } || Text(row, "keyValue") is not { Length: > 0 }
                        || Child(row, "itemId").ValueKind is not (JsonValueKind.Undefined or JsonValueKind.Null)
                        || !await InScopeAsync(run, scope, Text(row, "parentId"), strict: false, cancellationToken).ConfigureAwait(false))
                    {
                        return false;
                    }
                }

                return true;
            case "SetItemProperties" when Has(routine, "properties.set"):
                return Child(body, "properties") is { ValueKind: JsonValueKind.Object } bag
                    && !bag.EnumerateObject().Any(property => property.Name.Equals(ItemProperties.TitleKey, StringComparison.OrdinalIgnoreCase))
                    && await InScopeAsync(run, scope, Text(path, "itemId"), strict: true, cancellationToken).ConfigureAwait(false);
            case "AppendItemBody" when Has(routine, "note.append"):
                return await InScopeAsync(run, scope, Text(path, "itemId"), strict: false, cancellationToken).ConfigureAwait(false);
            default:
                return false;
        }
    }

    // [SEC] A browser fetches a stored image, and a reader may follow a stored link, so the address can carry what the run read
    // to another host. Any name or text the write would store with such a link waits for approval, as the companion's automatic writes do.
    private static bool StoresOutsideLink(StartPetRunAction routine, IReadOnlyList<PetRunProposal> proposals, JsonElement value) => value.ValueKind switch
    {
        JsonValueKind.String => value.GetString() is { } text && ExternalLinks.Found(text) && !SeenAddress(routine, proposals, text),
        JsonValueKind.Object => value.EnumerateObject().Any(property => ExternalLinks.Found(property.Name) || StoresOutsideLink(routine, proposals, property.Value)),
        JsonValueKind.Array => value.EnumerateArray().Any(element => StoresOutsideLink(routine, proposals, element)),
        _ => false,
    };

    // A record keyed by its source link is what a web-reading routine writes. A value that is exactly one address, on a host the owner
    // listed, with no query or fragment, and that the run was shown rather than built, opens no way out that its web reads lack.
    private static bool SeenAddress(StartPetRunAction routine, IReadOnlyList<PetRunProposal> proposals, string text) =>
        Uri.TryCreate(text, UriKind.Absolute, out var uri) && uri.Scheme is "https" or "http" && text == uri.AbsoluteUri
        && uri.IsDefaultPort && uri.UserInfo.Length == 0 && uri.Query.Length == 0 && uri.Fragment.Length == 0
        && HostAllowed(routine, uri.IdnHost) && UrlSeen(routine, proposals, text);

    // A row that sets a type or turns the strict check off changes more than a keyed upsert, so it waits.
    private static bool Plain(JsonElement row) =>
        Child(row, "type").ValueKind is JsonValueKind.Undefined or JsonValueKind.Null && Child(row, "strict").ValueKind != JsonValueKind.False;

    private async Task<bool> InScopeAsync(PetRunRecord run, ItemId scope, string? raw, bool strict, CancellationToken cancellationToken)
    {
        if (!Guid.TryParse(raw, out var id) || id == Guid.Empty)
        {
            return false;
        }

        var target = ItemId.From(id);
        return target == scope
            ? !strict
            : await items.IsVisibleSubtreeMemberAsync(run.WorkspaceId, scope, target, cancellationToken).ConfigureAwait(false);
    }

    private static bool Has(StartPetRunAction routine, string write) =>
        !routine.AutoWrites.IsDefaultOrEmpty && routine.AutoWrites.Contains(write, StringComparer.Ordinal);

    /// <summary>A listed host matches itself; only a <c>*.domain</c> entry also matches its subdomains.</summary>
    internal static bool HostAllowed(StartPetRunAction routine, string host) =>
        !routine.WebDomains.IsDefaultOrEmpty && routine.WebDomains.Any(domain => domain.StartsWith("*.", StringComparison.Ordinal)
            ? host.Equals(domain[2..], StringComparison.OrdinalIgnoreCase) || host.EndsWith(domain[1..], StringComparison.OrdinalIgnoreCase)
            : host.Equals(domain, StringComparison.OrdinalIgnoreCase));

    private static bool AllowedDomain(StartPetRunAction routine, PetRunEffect effect, IReadOnlyList<PetRunProposal> proposals) =>
        Text(effect.Parameters, "url") is { } url
        && Uri.TryCreate(url, UriKind.Absolute, out var uri) && uri.IsDefaultPort && HostAllowed(routine, uri.IdnHost)
        // [SEC] A query or fragment can carry scope text out to the host, so it waits for approval unless the rule's own brief names that URL.
        && (uri.Query.Length == 0 && uri.Fragment.Length == 0 || routine.Brief?.Contains(url, StringComparison.Ordinal) == true)
        && UrlSeen(routine, proposals, uri.AbsoluteUri);

    // [SEC] The model builds nothing: an automatic read opens only a URL the owner wrote (the brief), a page's own link (an earlier web read of this run),
    // or one stored in the workspace and read before this run's first write, so a run cannot write data into a URL and then fetch it.
    private static bool UrlSeen(StartPetRunAction routine, IReadOnlyList<PetRunProposal> proposals, string url)
    {
        if (routine.Brief?.Contains(url, StringComparison.Ordinal) == true)
        {
            return true;
        }

        var written = false;
        foreach (var proposal in proposals)
        {
            var web = proposal.Capability == PetWebReadCapability.Id;
            written |= !web && !IsRead(proposal);
            if ((web || !written) && proposal.Receipt?.Contains(url, StringComparison.Ordinal) == true)
            {
                return true;
            }
        }

        return false;
    }

    private static bool IsRead(PetRunProposal proposal) =>
        proposal.Capability == NixActionPetCapability.CapabilityName
        && Text(Child(proposal.Preview, "inputs"), "operationId") is { } operation && PetCapabilities.Find(operation)?.Mode == "read";

    private static JsonElement Child(JsonElement element, string name)
    {
        if (element.ValueKind == JsonValueKind.Object)
        {
            foreach (var property in element.EnumerateObject())
            {
                if (property.Name.Equals(name, StringComparison.OrdinalIgnoreCase))
                {
                    return property.Value;
                }
            }
        }

        return default;
    }

    private static string? Text(JsonElement element, string name) =>
        Child(element, name) is { ValueKind: JsonValueKind.String } value ? value.GetString() : null;

    internal static bool TryRead([NotNullWhen(true)] AutomationRule? rule, PetRoutineBinding binding, [NotNullWhen(true)] out StartPetRunAction? routine)
    {
        routine = null;
        if (rule is not { Enabled: true } || rule.Revision != binding.Revision || rule.Id != binding.RuleId
            || AutomationActionJson.ReadStored(rule.Actions) is not [StartPetRunAction start, ..])
        {
            return false;
        }

        routine = start;
        return true;
    }
}

[SuppressMessage("Performance", "CA1812", Justification = "Created by ASP.NET Core dependency injection.")]
internal sealed class PetTaskRenameCapability(
    IItemTree items, IPermissionResolver permissions, IItemLocks locks, IStructuralLock topology,
    INativeReplayStore revisions, IWorkspaceSync sync, NixDispatcher dispatcher) : IPetRunCapability
{
    internal const string Id = "task.rename";

    private static readonly JsonElement Schema = JsonSerializer.SerializeToElement(new
    {
        type = "object",
        properties = new { title = new { type = "string", minLength = 1, maxLength = AutomationActionJson.MaximumItemTitle } },
        required = new[] { "title" },
        additionalProperties = false,
    });

    public string Name => Id;
    public string Description => "Rename the assigned Nix task. Supply only the exact new title in title.";
    public JsonElement? InputSchema => Schema;
    public bool Atomic => true;
    public bool Reversible => true;
    public bool RoutineEligible(PetRunEffect effect) => true;

    public async Task<Result<PetRunEffect>> PreviewAsync(PetRunRecord run, JsonElement args, CancellationToken cancellationToken)
    {
        if (args.ValueKind != JsonValueKind.Object || args.EnumerateObject().Count() != 1
            || !args.TryGetProperty("title", out var field) || field.ValueKind != JsonValueKind.String
            || field.GetString() is not { } title || !AutomationActionJson.ValidPetTitle(title))
        {
            return Result.Failure<PetRunEffect>(new NixError("pet_runs.invalid_rename", "Supply the exact new task title."));
        }

        var task = await ReadAsync(run, cancellationToken).ConfigureAwait(false);
        if (task is not { } current || !AutomationActionJson.ValidPetTitle(current.Title) || current.Title == title)
        {
            return Result.Failure<PetRunEffect>(Conflict());
        }

        return Result.Success(new PetRunEffect("Rename the task", JsonSerializer.SerializeToElement(new
        {
            itemId = run.ItemId?.Value,
            from = current.Title,
            to = title,
            revision = current.Revision,
        })));
    }

    public Task<Result<string>> ApplyAsync(PetRunRecord run, Guid actionId, PetRunEffect effect, CancellationToken cancellationToken) =>
        RenameAsync(run, effect, effect.Parameters.GetProperty("revision").GetInt64(), "from", "to", cancellationToken);

    public Task<Result<string>> UndoAsync(
        PetRunRecord run, Guid actionId, PetRunEffect effect, string receipt, CancellationToken cancellationToken) =>
        long.TryParse(receipt, NumberStyles.None, CultureInfo.InvariantCulture, out var appliedRevision)
            ? RenameAsync(run, effect, appliedRevision, "to", "from", cancellationToken)
            : Task.FromResult(Result.Failure<string>(Conflict()));

    public async Task<string?> RevisionObservationAsync(PetRunRecord run, PetRunEffect effect, CancellationToken cancellationToken) =>
        effect.Parameters.GetProperty("itemId").GetGuid() == run.ItemId?.Value
        && await ReadAsync(run, cancellationToken).ConfigureAwait(false) is not null
            ? effect.Parameters.GetProperty("to").GetString()
            : null;

    private async Task<Result<string>> RenameAsync(
        PetRunRecord run, PetRunEffect effect, long revision, string fromKey, string toKey, CancellationToken cancellationToken)
    {
        var parameters = effect.Parameters;
        if (run.ItemId is not { } anchor || parameters.GetProperty("itemId").GetGuid() != anchor.Value
            || await ReadAsync(run, cancellationToken).ConfigureAwait(false) is not { } current
            || current.Revision != revision || current.Title != parameters.GetProperty(fromKey).GetString())
        {
            return Result.Failure<string>(Conflict());
        }

        var title = parameters.GetProperty(toKey).GetString()!;
        var renamed = await dispatcher.SendAsync<RenameItem, Item>(new RenameItem(anchor, title), cancellationToken).ConfigureAwait(false);
        if (renamed.IsFailure)
        {
            return Result.Failure<string>(renamed.Error);
        }

        await sync.PublishPendingAsync(cancellationToken).ConfigureAwait(false);
        var written = await revisions.LockItemRevisionAsync(run.WorkspaceId, anchor, cancellationToken).ConfigureAwait(false);
        if (written is not { } newRevision || newRevision <= revision || ItemProperties.ReadTitle(renamed.Value.Properties) != title)
        {
            throw new InvalidOperationException("The task rename did not advance its revision.");
        }

        return Result.Success(newRevision.ToString(CultureInfo.InvariantCulture));
    }

    private async Task<(long Revision, string Title)?> ReadAsync(PetRunRecord run, CancellationToken cancellationToken)
    {
        await topology.AcquireWorkspaceTopologyAsync(run.WorkspaceId, cancellationToken).ConfigureAwait(false);
        if (run.ItemId is not { } anchor || !await permissions.CanWriteWorkspaceAsync(run.WorkspaceId, cancellationToken).ConfigureAwait(false)
            || await revisions.LockItemRevisionAsync(run.WorkspaceId, anchor, cancellationToken).ConfigureAwait(false) is not { } revision
            || (await locks.LockedAmongAsync([anchor], cancellationToken).ConfigureAwait(false)).Count != 0
            || await items.FindAsync(anchor, cancellationToken).ConfigureAwait(false) is not
            { Type: "note", ManagedBy: null, LifecycleState: ItemLifecycleState.Active } item
            || item.WorkspaceId != run.WorkspaceId || await items.IsWithheldFromPetsAsync(item.Id, cancellationToken).ConfigureAwait(false))
        {
            return null;
        }

        return (revision, ItemProperties.ReadTitle(item.Properties));
    }

    private static NixError Conflict() => new("pet_runs.conflict", "The task changed or cannot be renamed.");
}
