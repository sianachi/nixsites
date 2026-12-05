using System.Text.RegularExpressions;
using Microsoft.AspNetCore.Mvc;
using Nix.Abstractions;
using Nix.Authentication;
using Nix.Domain.Items;
using Nix.Domain.Primitives;
using Nix.Errors;
using Nix.Features.Views;
using Nix.Http;
using Nix.Messaging;

namespace Nix.Features.PetRuns;

/// <summary>
/// [SEC] A picture of one view for a pet. Only a pet's own turn token reaches this route; a person's session, an
/// access token and the look token itself get a refusal. Core checks the pet may read the item, mints a 60-second
/// look token bound to the item's workspace and hands it, with the ids, to the browser worker, which opens the
/// app with it. The token never reaches the companion or the model. <c>Nix:Pets:LookViews</c> is off by default;
/// with it off no token is minted.
/// </summary>
internal static partial class PetLookEndpoints
{
    internal const string SwitchKey = "Nix:Pets:LookViews";
    internal const string RateLimitPolicy = "pet-look";

    // shortcut: one capture at a time per person is counted in this process, upgrade to a shared lock when Core runs more than one instance.
    private static readonly System.Collections.Concurrent.ConcurrentDictionary<Guid, byte> Capturing = new();

    [GeneratedRegex("^[A-Za-z0-9_-]{1,96}$", RegexOptions.CultureInvariant)]
    private static partial Regex ViewIdPattern();

    internal static IEndpointRouteBuilder MapPetLookEndpoints(this IEndpointRouteBuilder endpoints)
    {
        ArgumentNullException.ThrowIfNull(endpoints);
        endpoints.MapGet("/api/v1/items/{itemId:guid}/look", Look).WithTags("Pets").WithName("PetLookAtView")
            .WithSummary("A picture of one view, for a pet")
            .WithDescription("Returns a PNG of one saved view as the app draws it. Only a pet's turn token may call it, and only when the install has view pictures switched on and the browser service configured.")
            .Produces(StatusCodes.Status200OK, contentType: "image/png")
            .ProducesProblem(StatusCodes.Status403Forbidden)
            .ProducesProblem(StatusCodes.Status404NotFound)
            .RequireRateLimiting(RateLimitPolicy);
        return endpoints;
    }

    private static async Task<IResult> Look(Guid itemId, string? viewId, HttpContext http, [FromServices] AccessTokenSessionContext credential,
        [FromServices] INixSessionContextAccessor session, [FromServices] IConfiguration settings, [FromServices] IItemTree items,
        [FromServices] IItemLocks locks, [FromServices] NixDispatcher dispatcher, [FromServices] SelfIssuedTokenService tokens,
        [FromServices] PetBrowserClient browser)
    {
        http.Response.Headers.CacheControl = "no-store";
        // Never a person's session or a PAT, and never the look token (the policy keeps it off this route too).
        if (!credential.IsPetTurn || credential.LookWorkspaceId is not null || session.Current is not { } context)
        {
            return Refuse(http, 403, "pets.look_pet_only", "Not allowed", "Only a pet's own turn can ask for a picture of a view.");
        }

        if (!settings.GetValue<bool>(SwitchKey) || !tokens.IsConfigured)
        {
            return Refuse(http, 404, "pets.look_unavailable", "Pictures of views are not available", "This install does not show pictures of views.");
        }

        if (viewId is null || !ViewIdPattern().IsMatch(viewId))
        {
            return Refuse(http, 422, "pets.look_invalid", "Invalid view", "Give the exact view id from the structure read.");
        }

        var item = await items.FindAsync(ItemId.From(itemId), http.RequestAborted).ConfigureAwait(false);
        if (item is null || item.LifecycleState != ItemLifecycleState.Active || await items.IsWithheldFromPetsAsync(item.Id, http.RequestAborted).ConfigureAwait(false))
        {
            return Refuse(http, 404, "items.not_found", "Item not found", "No such item is visible.");
        }

        // The same fail-closed answer a locked read gets: a lock anywhere above or on the item means no picture.
        if ((await locks.LockedAmongAsync([item.Id], http.RequestAborted).ConfigureAwait(false)).Count != 0)
        {
            return Refuse(http, 403, "items.locked", "Item locked", "This item is locked, so no picture was taken.");
        }

        // Core's listings and view queries still return a withheld item's row to a pet token (the companion drops it
        // after reading), and the app does not drop it, so a picture of a workspace that has any such item could show it.
        // Fail closed, as a pet's own opaque totals do.
        if (await items.AnyItemsWithheldFromPetsAsync(item.WorkspaceId, http.RequestAborted).ConfigureAwait(false))
        {
            return Refuse(http, 404, "pets.look_withheld", "No picture", "This workspace has items withheld from pets, so no picture of a view was taken.");
        }

        var views = await dispatcher.QueryAsync<GetContainerViews, Result<ContainerViewSet>>(new GetContainerViews(item.Id), http.RequestAborted).ConfigureAwait(false);
        if (views.IsFailure || !views.Value.Views.Any(view => view.Id == viewId))
        {
            return Refuse(http, 404, "views.not_found", "View not found", "This item has no view with that id.");
        }

        // One capture at a time per person; a second answers like "not available" so the companion falls back to text.
        if (!Capturing.TryAdd(context.PrincipalId.Value, 0))
        {
            return Refuse(http, 404, "pets.look_unavailable", "Pictures of views are not available", "A picture is already being taken.");
        }

        Result<byte[]> png;
        try
        {
            var lookToken = tokens.MintPetLook(context.PrincipalId, context.TenantId, item.WorkspaceId);
            png = await browser.CaptureAsync(item.WorkspaceId.Value, item.Id.Value, viewId, lookToken, http.RequestAborted).ConfigureAwait(false);
        }
        finally
        {
            Capturing.TryRemove(context.PrincipalId.Value, out _);
        }

        if (png.IsFailure)
        {
            return Refuse(http, 404, "pets.look_unavailable", "Pictures of views are not available", "The browser service could not draw this view.");
        }

        // The capture takes seconds: an item withheld or locked meanwhile discards the picture. Both reads are fresh SQL,
        // not the tracked item above (a withheld item anywhere in the workspace, this one included, fails the first).
        if (await items.AnyItemsWithheldFromPetsAsync(item.WorkspaceId, http.RequestAborted).ConfigureAwait(false)
            || (await locks.LockedAmongAsync([item.Id], http.RequestAborted).ConfigureAwait(false)).Count != 0)
        {
            return Refuse(http, 404, "pets.look_withheld", "No picture", "The item changed while the picture was taken, so it was discarded.");
        }

        return Results.Bytes(png.Value, "image/png");
    }

    private static Microsoft.AspNetCore.Http.HttpResults.ProblemHttpResult Refuse(HttpContext http, int status, string code, string title, string detail) =>
        TypedResults.Problem(ApiProblem.Create(http, status, code, title, detail));
}
