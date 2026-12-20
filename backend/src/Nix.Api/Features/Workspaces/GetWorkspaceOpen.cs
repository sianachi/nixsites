using Microsoft.AspNetCore.Http.HttpResults;
using Microsoft.AspNetCore.Mvc;
using Nix.Abstractions;
using Nix.Contracts;
using Nix.Domain.Items;
using Nix.Domain.Primitives;
using Nix.Domain.Templates;
using Nix.Domain.Tenancy;
using Nix.Features.BrowserAuth;
using Nix.Features.Items;
using Nix.Features.PetRuns;
using Nix.Features.Templates;
using Nix.Messaging;
using Nix.Persistence.Workspaces;

namespace Nix.Features.Workspaces;

internal sealed record GetWorkspaceOpen(WorkspaceId WorkspaceId, bool CanCheckRuns)
    : IQuery<Result<WorkspaceOpenResponse>>;

internal sealed record WorkspaceOpenResponse(
    WorkspaceResponse Workspace,
    CursorPage<ItemResponse> Roots,
    TemplateCatalogResponse? Templates,
    bool TemplatesDeferred,
    bool PetRunsDisabled);

[System.Diagnostics.CodeAnalysis.SuppressMessage("Performance", "CA1812", Justification = "Created by scoped dependency injection.")]
internal sealed class GetWorkspaceOpenHandler(
    NixDispatcher dispatcher,
    IPermissionResolver permissions,
    IWorkspaceReadValidation validation,
    IWorkspaceLocks locks,
    IConfiguration configuration) : IQueryHandler<GetWorkspaceOpen, Result<WorkspaceOpenResponse>>
{
    private const int InlineTemplateLimit = 128;

    public async ValueTask<Result<WorkspaceOpenResponse>> HandleAsync(
        GetWorkspaceOpen query, CancellationToken cancellationToken)
    {
        var id = query.WorkspaceId;
        var gate = await locks.GetStateAsync(id, cancellationToken).ConfigureAwait(false);
        if (gate.Closed || !await permissions.CanReadWorkspaceAsync(id, cancellationToken).ConfigureAwait(false))
        {
            return Missing();
        }

        var workspace = await dispatcher.QueryAsync<GetWorkspace, WorkspaceSnapshot?>(
            new GetWorkspace(id), cancellationToken).ConfigureAwait(false);
        if (workspace is null || workspace.PendingInvitationId is not null)
        {
            return Missing();
        }

        const int limit = ListItemsHandler.MaximumPageSize;
        var page = await dispatcher.QueryAsync<ListItems, Result<IReadOnlyList<Item>>>(
            new ListItems(id, null, false, null, limit), cancellationToken).ConfigureAwait(false);
        if (page.IsFailure)
        {
            return Missing();
        }

        var roots = await ItemProjection.PageAsync(
            id, null, page.Value, limit, dispatcher, cancellationToken).ConfigureAwait(false);
        var library = await dispatcher.QueryAsync<ListTemplates, Result<TemplateLibrarySnapshot>>(
            new ListTemplates(id), cancellationToken).ConfigureAwait(false);
        var deferred = !library.IsFailure && library.Value.Templates.Count > InlineTemplateLimit;
        var templates = library.IsFailure || deferred ? null : TemplateMapping.Catalog(library.Value);

        // Enabled pilots need the normal per-run scope checks and polling. Only
        // suppress the extra call if the original handler confirms the disabled state.
        var disabled = false;
        if (query.CanCheckRuns && !gate.PasswordProtected && !PetRunService.IsEnabled(configuration, id))
        {
            var runs = await dispatcher.QueryAsync<ListPetRuns, Result<PetRunsResponse>>(
                new ListPetRuns(null, id), cancellationToken).ConfigureAwait(false);
            disabled = !runs.IsFailure && !runs.Value.Enabled && runs.Value.Runs.Count == 0;
        }

        if (!await validation.RecheckAsync(id, cancellationToken).ConfigureAwait(false)
            || gate != await locks.GetStateAsync(id, cancellationToken).ConfigureAwait(false))
        {
            return Missing();
        }

        return Result.Success(new WorkspaceOpenResponse(
            WorkspaceEndpoints.ToResponse(workspace), roots, templates, deferred, disabled));
    }

    private static Result<WorkspaceOpenResponse> Missing() =>
        Result.Failure<WorkspaceOpenResponse>(WorkspaceErrors.NotFound());
}

internal static class GetWorkspaceOpenEndpoint
{
    internal static async ValueTask<bool> CanCheckRunsAsync(HttpContext context, BrowserAccess browser) =>
        browser.IsBearerPerson(context) || await browser.VerifyAsync(context, requireOrigin: false).ConfigureAwait(false) is not null;

    internal static async Task<Results<Ok<WorkspaceOpenResponse>, ProblemHttpResult>> Handle(
        Guid workspaceId, HttpContext context, [FromServices] BrowserAccess browser, [FromServices] NixDispatcher dispatcher)
    {
        var runs = await CanCheckRunsAsync(context, browser).ConfigureAwait(false);
        var result = await dispatcher.QueryAsync<GetWorkspaceOpen, Result<WorkspaceOpenResponse>>(
            new GetWorkspaceOpen(WorkspaceId.From(workspaceId), runs), context.RequestAborted).ConfigureAwait(false);
        context.Response.Headers.CacheControl = "private, no-store";
        return result.Match<Results<Ok<WorkspaceOpenResponse>, ProblemHttpResult>>(
            response => TypedResults.Ok(response), error => TypedResults.Problem(WorkspaceEndpoints.Problem(context, error)));
    }
}
