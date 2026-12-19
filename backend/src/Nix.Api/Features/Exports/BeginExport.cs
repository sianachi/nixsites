using System.Text.Json;
using Microsoft.AspNetCore.Mvc;
using Nix.Abstractions;
using Nix.Abstractions.Workers;
using Nix.Authentication;
using Nix.Domain.Items;
using Nix.Domain.Primitives;
using Nix.Http;
using Nix.Messaging;
using Nix.Persistence.ObjectStorage;

namespace Nix.Features.Exports;

internal static class BeginExportEndpoint
{
    internal static async Task<IResult> Handle(
        BeginExportRequest request,
        HttpContext context,
        [FromServices] IWorkerCapabilityRegistry registry,
        [FromServices] IWorkerJobStore jobs,
        [FromServices] IItemTree tree,
        [FromServices] NixDispatcher dispatcher,
        [FromServices] IPermissionResolver permissions,
        [FromServices] IItemLocks locks,
        [FromServices] INixSessionContextAccessor session,
        [FromServices] ObjectCapabilitySigner signer,
        [FromServices] SelfIssuedTokenService tokens,
        [FromServices] IConfiguration configuration,
        [FromServices] TimeProvider clock,
        [FromServices] IExportRevisionNamer namer,
        [FromServices] IExportSources sources)
    {
        var format = NormalizeFormat(request.Format);
        var scope = NormalizeScope(request.Scope);
        var options = request.Options();
        if (format.Length == 0
            || scope.Length == 0
            || options.Validate() is not null
            || string.IsNullOrWhiteSpace(request.IdempotencyKey)
            || request.IdempotencyKey.Length > 160
            || request.ItemId == Guid.Empty)
        {
            return ExportProblems.Create(context, 400, "exports.request_invalid", "Export request invalid", options.Validate() ?? "The item, format, scope, and idempotency key must be valid.");
        }
        var toFile = request.ToFile == true;
        if (!toFile && request.TargetItemId is not null)
        {
            return ExportProblems.Create(context, 400, "exports.request_invalid", "Export request invalid", "A target file needs toFile.");
        }
        if (toFile && format == "nix")
        {
            return ExportProblems.Create(context, 400, "exports.format_not_file", "Export format not allowed", "A .nix archive cannot be saved as a file item. Choose PDF, DOCX or Markdown.");
        }
        if (toFile && scope != "item")
        {
            return ExportProblems.Create(context, 400, "exports.request_invalid", "Export request invalid", "Saving to a file exports one note: use scope item.");
        }
        if (!signer.IsConfigured
            || !tokens.IsConfigured
            || !CollaborationEndpoint.TryGetBaseUri(configuration, out _))
        {
            return ExportProblems.Create(context, 503, "exports.not_configured", "Export unavailable", "This deployment cannot prepare durable exports.");
        }

        var advertised = registry.ExportFormats(clock.GetUtcNow());
        var descriptor = advertised.SingleOrDefault(candidate =>
            string.Equals(candidate.Format, format, StringComparison.Ordinal));
        if (descriptor is null)
        {
            return ExportProblems.Create(context, 503, "exports.format_unavailable", "Export format unavailable", "No active worker currently advertises this export format.");
        }
        if (!ExportState.ValidDescriptor(descriptor))
        {
            return ExportProblems.Create(context, 503, "exports.format_unavailable", "Export format unavailable", "The active worker advertised an invalid export format contract.");
        }

        var lookup = await dispatcher.QueryAsync<FindExportSource, Result<Item>>(
            new FindExportSource(ItemId.From(request.ItemId), scope == "subtree"),
            context.RequestAborted).ConfigureAwait(false);
        if (lookup.IsFailure)
        {
            return ExportProblems.FromError(context, lookup.Error);
        }

        var item = lookup.Value;
        long? sourceSeq = null;
        if (toFile)
        {
            var prepared = await PrepareToFileAsync(
                request, item, descriptor, context, permissions, locks, tree, namer, sources, clock).ConfigureAwait(false);
            if (prepared.Refusal is not null)
            {
                return prepared.Refusal;
            }
            sourceSeq = prepared.SourceSeq;
        }

        var scoped = session.Current
            ?? throw new InvalidOperationException("No session context; the pipeline must establish one.");
        var payload = new ExportJobPayload(
            request.ItemId,
            item.WorkspaceId.Value,
            descriptor.Format,
            scope,
            ItemProperties.ReadTitle(item.Properties),
            descriptor.Extension,
            descriptor.MediaType,
            descriptor.DeclaredLoss.ToArray(),
            request.IncludeComments,
            options.PageSize,
            toFile,
            request.TargetItemId,
            sourceSeq,
            options);
        WorkerJobRecord job;
        try
        {
            job = await jobs.CreateAsync(
                scoped.TenantId,
                scoped.PrincipalId,
                item.WorkspaceId,
                "export." + descriptor.Format,
                request.IdempotencyKey.Trim(),
                JsonSerializer.Serialize(payload, ExportsJsonContext.Default.ExportJobPayload),
                context.RequestAborted).ConfigureAwait(false);
        }
        catch (WorkerJobIdempotencyConflictException)
        {
            return ExportProblems.Create(context, 409, "exports.idempotency_conflict", "Export conflicts", "The idempotency key already belongs to a different export.");
        }

        if (!ExportState.TryRead(job, out var storedPayload, out var storedResult))
        {
            return ExportProblems.FromError(context, ExportAccess.InvalidState);
        }

        return TypedResults.Accepted(
            $"/api/v1/exports/{job.Id:D}",
            ExportState.ToResponse(job, storedPayload, storedResult, scoped.TenantId, clock.GetUtcNow()));
    }

    /// <summary>
    /// The checks only an export to a file item needs, then the revision it will be cut from. The
    /// revision is the log head Collab has flushed: edits younger than its flush window are not in
    /// the log yet, so they are in neither the export nor the recorded revision, and the two agree.
    /// </summary>
    private static async Task<(IResult? Refusal, long? SourceSeq)> PrepareToFileAsync(
        BeginExportRequest request,
        Item item,
        ExportFormatCapability descriptor,
        HttpContext context,
        IPermissionResolver permissions,
        IItemLocks locks,
        IItemTree tree,
        IExportRevisionNamer namer,
        IExportSources sources,
        TimeProvider clock)
    {
        if (item.Type != "note")
        {
            return (ExportProblems.Create(context, 400, "exports.source_not_note", "Export source not a note", "Only a note can be saved as a file."), null);
        }
        if (!await permissions.CanWriteWorkspaceAsync(item.WorkspaceId, context.RequestAborted).ConfigureAwait(false))
        {
            return (ExportProblems.Create(context, 403, "exports.write_required", "Export needs write access", "Saving an export adds a file, which needs write access to the workspace."), null);
        }
        if (request.TargetItemId is { } targetId)
        {
            var target = await tree.FindAsync(ItemId.From(targetId), context.RequestAborted).ConfigureAwait(false);
            if (target is not { Type: "file" } || target.WorkspaceId != item.WorkspaceId)
            {
                return (ExportProblems.Create(context, 400, "exports.target_invalid", "Export target invalid", "The target must be a file in the same workspace as the note."), null);
            }
            if (!await locks.MayReadBodyAsync(target.Id, context.RequestAborted).ConfigureAwait(false))
            {
                return (ExportProblems.Create(context, 409, "exports.item_locked", "Export target is locked", "Unlock the target file before adding a version."), null);
            }
        }
        else if (item.NoChildren)
        {
            return (ExportProblems.Create(context, 409, "exports.no_children", "Note refuses new children", "This note does not accept new files under it. Name a target file, or lift the protection."), null);
        }
        var bearer = Bearer(context);
        if (bearer is null)
        {
            return (ExportProblems.Create(context, 401, "auth.unauthenticated", "Not authenticated", "Saving an export needs a bearer token."), null);
        }

        // No row when nobody has opened the note yet: nothing to pin, and the export reads the empty body.
        var head = await sources.HeadSeqAsync(item.Id, context.RequestAborted).ConfigureAwait(false);
        if (head is { } seq
            && !await namer.EnsureNamedAsync(
                item.Id.Value,
                seq,
                $"Exported to {descriptor.Label} {clock.GetUtcNow():yyyy-MM-dd}",
                bearer,
                context.RequestAborted).ConfigureAwait(false))
        {
            return (ExportProblems.Create(context, 503, "exports.revision_unavailable", "Export revision unavailable", "The revision to export could not be recorded. Retry."), null);
        }
        return (null, head);
    }

    private static string? Bearer(HttpContext context)
    {
        const string prefix = "Bearer ";
        var header = context.Request.Headers.Authorization.ToString();
        return header.StartsWith(prefix, StringComparison.OrdinalIgnoreCase) && header[prefix.Length..].Trim() is { Length: > 0 } token
            ? token
            : null;
    }

    private static string NormalizeFormat(string? value)
    {
        var trimmed = value?.Trim();
        var normalized = trimmed is null
            ? null
            : string.Create(trimmed.Length, trimmed, static (destination, source) =>
            {
                for (var index = 0; index < source.Length; index++)
                {
                    var character = source[index];
                    destination[index] = character is >= 'A' and <= 'Z'
                        ? (char)(character + ('a' - 'A'))
                        : character;
                }
            });
        if (string.Equals(normalized, "md", StringComparison.OrdinalIgnoreCase)
            || string.Equals(normalized, "markdown", StringComparison.OrdinalIgnoreCase))
        {
            return "markdown";
        }
        return normalized is { Length: > 0 and <= 32 }
            && normalized.All(character => char.IsAsciiDigit(character)
                || character is >= 'a' and <= 'z'
                || character == '-')
                ? normalized
                : string.Empty;
    }

    private static string NormalizeScope(string? value)
    {
        var normalized = value?.Trim();
        if (string.Equals(normalized, "item", StringComparison.OrdinalIgnoreCase))
        {
            return "item";
        }
        return string.Equals(normalized, "subtree", StringComparison.OrdinalIgnoreCase)
            ? "subtree"
            : string.Empty;
    }
}
