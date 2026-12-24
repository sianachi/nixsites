using System.Collections.Immutable;
using System.Security.Cryptography;
using System.Text.Json;
using System.Text.Json.Nodes;
using Microsoft.AspNetCore.DataProtection;
using Nix.Abstractions;
using Nix.Domain.Items;
using Nix.Domain.Primitives;
using Nix.Domain.Properties;
using Nix.Domain.Views;
using Nix.Features.Items;
using Nix.Features.Views;
using Nix.Messaging;
using Nix.Serialization;

namespace Nix.Features.Properties;

/// <summary>Apply only the reviewed plan, in the caller's transaction and through the normal write paths.</summary>
[System.Diagnostics.CodeAnalysis.SuppressMessage("Performance", "CA1812:Avoid uninstantiated internal classes",
    Justification = "Resolved by dependency injection through ICommandHandler.")]
internal sealed class ChangeItemStructureHandler(
    IVisibleItems visible,
    IItemTree tree,
    ISchemaResolver schemas,
    IStructuralLock topology,
    IItemLocks locks,
    IRecordKeyStore scopes,
    IOperationReceiptStore receipts,
    AccessTokenSessionContext access,
    INixSessionContextAccessor session,
    NixDispatcher dispatcher,
    TimeProvider clock,
    IDataProtectionProvider protection)
    : ICommandHandler<ChangeItemStructure, StructureChangeResponse>
{
    private const int MaximumTokenLength = 240 * 1024;

    public async ValueTask<Result<StructureChangeResponse>> HandleAsync(
        ChangeItemStructure command, CancellationToken cancellationToken)
    {
        var request = command.Request;
        var lookup = await FindOpenAsync(command.ItemId, cancellationToken).ConfigureAwait(false);
        if (lookup.IsFailure)
        {
            return Result.Failure<StructureChangeResponse>(lookup.Error);
        }

        var writing = request.Apply || request.UndoToken is not null;
        var root = lookup.Value;
        if (writing)
        {
            await topology.AcquireWorkspaceTopologyAsync(root.WorkspaceId, cancellationToken).ConfigureAwait(false);
            if (root.ParentId is { } parent)
            {
                await scopes.LockScopeAsync(parent, exclusive: true, cancellationToken).ConfigureAwait(false);
            }

            if (await receipts.LockItemRevisionAsync(root.WorkspaceId, root.Id, cancellationToken).ConfigureAwait(false) is null)
            {
                return Stale();
            }

            lookup = await FindOpenAsync(root.Id, cancellationToken).ConfigureAwait(false);
            if (lookup.IsFailure || lookup.Value.ParentId != root.ParentId || lookup.Value.WorkspaceId != root.WorkspaceId)
            {
                return Stale();
            }

            root = lookup.Value;
        }

        var inherited = await schemas.ResolveForChildrenAsync(root.ParentId, cancellationToken).ConfigureAwait(false);
        var branch = await StructureBranch.ReadAsync(
            root, inherited, tree, locks, scopes, access, writing, cancellationToken).ConfigureAwait(false);

        if (request.UndoToken is { } token)
        {
            var undo = ReadReceipt(root, token);
            if (undo is null || undo.Expires <= clock.GetUtcNow()
                || (branch.Truncated && undo.Keys.Length > 0)
                || undo.Guard != StructurePlan.Fingerprint(branch, undo.Keys))
            {
                return Stale();
            }

            var restored = await SaveAsync(branch, PropertySchemaJson.Read(undo.OriginalSchema),
                ViewDefinitionsJson.Read(undo.OriginalViews), undo.Patches, cancellationToken).ConfigureAwait(false);
            return restored is { } error
                ? Result.Failure<StructureChangeResponse>(error)
                : Result.Success(new StructureChangeResponse(undo.Guard, [], false, [], null));
        }

        var proposal = StructurePlan.Create(request, inherited, branch);
        if (proposal.IsFailure)
        {
            return Result.Failure<StructureChangeResponse>(proposal.Error);
        }

        var plan = proposal.Value;
        if (request.Apply && request.ExpectedPreview != plan.Preview.Version)
        {
            return Stale();
        }

        var receipt = new StructureUndo(plan.Preview.Version, root.Schema, root.Views, plan.Inverse,
            plan.Keys, clock.GetUtcNow().AddMinutes(30));
        var issues = plan.Preview.Issues.ToList();
        if (JsonSerializer.SerializeToUtf8Bytes(receipt, StructureJsonContext.Default.StructureUndo).Length
            > MaximumTokenLength * 3 / 4 - 256)
        {
            issues.Add("Too many values would change in one step. Make a smaller change so you can undo it.");
        }

        if (!request.Apply)
        {
            return Result.Success(plan.Preview with { Issues = issues });
        }

        if (issues.Count != 0)
        {
            return Result.Failure<StructureChangeResponse>(PropertyErrors.InvalidSchema(issues[0]));
        }

        var refused = await SaveAsync(branch, plan.Schema, plan.Views, plan.Updates, cancellationToken).ConfigureAwait(false);
        if (refused is { } failure)
        {
            return Result.Failure<StructureChangeResponse>(failure);
        }

        // Use persisted JSON here. Postgres can reorder keys and record fields may be canonicalized.
        var updated = await FindOpenAsync(root.Id, cancellationToken).ConfigureAwait(false);
        if (updated.IsFailure)
        {
            return Stale();
        }

        var current = await StructureBranch.ReadAsync(
            updated.Value, inherited, tree, locks, scopes, access, false, cancellationToken).ConfigureAwait(false);
        if (current.Truncated && plan.Keys.Length > 0)
        {
            return Stale();
        }

        var guarded = receipt with { Guard = StructurePlan.Fingerprint(current, plan.Keys) };
        var protectedToken = Protector(root).Protect(JsonSerializer.Serialize(guarded, StructureJsonContext.Default.StructureUndo));
        return Result.Success(plan.Preview with { UndoToken = protectedToken });
    }

    // Preserve the normal 404 for a hidden ancestor. A lock on the item itself is a 423.
    private async ValueTask<Result<Item>> FindOpenAsync(ItemId id, CancellationToken cancellationToken)
    {
        var lookup = await visible.FindAsync(id, ItemAccess.Write, cancellationToken).ConfigureAwait(false);
        if (lookup.IsFailure || await locks.MayReadBodyAsync(id, cancellationToken).ConfigureAwait(false))
        {
            return lookup;
        }

        return Result.Failure<Item>(ItemErrors.Locked("Unlock the item to edit its fields."));
    }

    private async ValueTask<NixError?> SaveAsync(
        StructureBranch branch, PropertySchema next, StoredViews views, Dictionary<Guid, JsonObject> patches,
        CancellationToken cancellationToken)
    {
        var root = branch.Members[0].Item;
        var originals = branch.Members.ToDictionary(member => member.Item.Id.Value, member => member.Item);
        // A move or scope change between the initial check and a write must invalidate both
        // Apply and Undo. Pin rows before the first mutation and check their exact stored bags.
        foreach (var id in patches.Keys)
        {
            if (!originals.TryGetValue(id, out var original) || original.ManagedBy is not null || original.Type == MessageItem.Type)
            {
                return Stale().Error;
            }

            if (id == root.Id.Value)
            {
                continue;
            }

            if (await receipts.LockItemRevisionAsync(root.WorkspaceId, original.Id, cancellationToken).ConfigureAwait(false) is null)
            {
                return Stale().Error;
            }

            var pinned = await FindOpenAsync(original.Id, cancellationToken).ConfigureAwait(false);
            if (pinned.IsFailure || pinned.Value.Properties != original.Properties || pinned.Value.Schema != original.Schema
                || pinned.Value.ManagedBy is not null || pinned.Value.Type != original.Type || pinned.Value.Views != original.Views)
            {
                return Stale().Error;
            }
        }

        var declared = PropertySchemaJson.Read(root.Schema);
        if (PropertySchemaJson.Write(declared) != PropertySchemaJson.Write(next))
        {
            var schema = await dispatcher.SendAsync<SetItemSchema, PropertySchema>(
                new SetItemSchema(root.Id, next, new SchemaBase(declared)) { KeepInheritanceBoundary = true },
                cancellationToken).ConfigureAwait(false);
            if (schema.IsFailure)
            {
                // Backfill errors on a unique key may mention ids outside the inheriting branch.
                return schema.Error.Code == Records.RecordErrors.DuplicateValuesCode
                    ? PropertyErrors.SetupCollision("Resolve the duplicate or invalid values before making a field unique.")
                    : schema.Error;
            }
        }

        var stored = ViewDefinitionsJson.Read(root.Views);
        if (ViewDefinitionsJson.Write(stored.Views, stored.Default, stored.HideDocument)
            != ViewDefinitionsJson.Write(views.Views, views.Default, views.HideDocument))
        {
            var saved = await dispatcher.SendAsync<SetContainerViews, ImmutableArray<ViewDefinition>>(
                new SetContainerViews(root.Id, views.Views, views.Default, views.HideDocument,
                    ViewConfigurationVersion.FromStored(root.Views)), cancellationToken).ConfigureAwait(false);
            if (saved.IsFailure)
            {
                return saved.Error;
            }
        }

        foreach (var (id, values) in patches)
        {
            var saved = await dispatcher.SendAsync<SetItemProperties, Item>(
                new SetItemProperties(ItemId.From(id), values.ToJsonString()), cancellationToken).ConfigureAwait(false);
            if (saved.IsFailure)
            {
                return saved.Error;
            }
        }

        return null;
    }

    private IDataProtector Protector(Item root)
    {
        var context = session.Current ?? throw new InvalidOperationException("No session context.");
        return protection.CreateProtector(
            $"Nix.Structure.v1.{context.TenantId.Value:D}.{context.PrincipalId.Value:D}.{root.WorkspaceId.Value:D}.{root.Id.Value:D}");
    }

    private StructureUndo? ReadReceipt(Item root, string token)
    {
        if (token.Length > MaximumTokenLength)
        {
            return null;
        }

        try
        {
            return JsonSerializer.Deserialize(Protector(root).Unprotect(token), StructureJsonContext.Default.StructureUndo);
        }
        catch (Exception exception) when (exception is CryptographicException or FormatException or JsonException)
        {
            return null;
        }
    }

    private static Result<StructureChangeResponse> Stale() =>
        Result.Failure<StructureChangeResponse>(PropertyErrors.SetupCollision(
            "This preview or undo is no longer current. Review the latest fields, views and values first."));
}
