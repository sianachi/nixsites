using System.Text.RegularExpressions;
using Microsoft.AspNetCore.Http;

namespace Nix.Authentication;

/// <summary>
/// What a pet turn token may reach: the routes its mode allows, minus everything an assistant
/// never does, whatever the mode.
/// </summary>
public static class PetTurnPolicy
{
    // Mirrors HUMAN_ONLY in packages/api-client/src/operations.ts, rule for rule. Keep the two
    // in step; the shared fixture packages/api-client/src/fixtures/human-only.json is replayed
    // against both (PetTurnPolicyTests), so a drift in either direction fails a test.
    private static readonly Regex WorkspaceRoot = Rule(@"^/api/v1/workspaces/[^/]+$");

    private static readonly (Regex Pattern, bool AnyMethod)[] HumanOnly =
    [
        (Rule(@"^/api/v1/workspaces/[^/]+/pet-plans(/|$)"), true),
        (Rule(@"^/api/v1/workspaces/[^/]+/pet-sharing(/|$)"), true),
        (Rule(@"^/api/v1/me/tokens(/|$)"), true),
        (Rule(@"^/api/v1/me/pets(/|$)"), true),
        (Rule(@"^/api/v1/me/push-subscriptions(/|$)"), true),
        (Rule(@"^/api/v1/me/calendar/connections(/|$)"), true),
        (Rule(@"^/api/v1/workspaces/[^/]+/pet-connections(/|$)"), true),
        (Rule(@"^/api/v1/(items|workspaces)/[^/]+/pet-runs(/|$)"), true),
        (Rule(@"^/api/v1/items/[^/]+/pet-peers(/|$)"), true),
        (Rule(@"^/api/v1/items/[^/]+/pet-turns/[^/]+/(approve|dismiss)$"), true),
        (Rule(@"^/api/v1/me/(preferences|ui-settings|workspace-arrangement)(/|$)"), false),
        (Rule(@"^/api/v1/me/notifications/[^/]+/snooze$"), true),
        (Rule(@"^/api/v1/conversations/[^/]+/(turns|configure|sources|cancel)$"), false),
        (Rule(@"^/api/v1/workspaces/[^/]+/conversations(/|$)"), false),
        (Rule(@"^/api/v1/tenant/admins(/|$)"), true),
        (Rule(@"^/api/v1/me/security(/|$)"), true),
        (Rule(@"^/api/v1/tenant/people(/|$)"), true),
        (Rule(@"^/api/v1/tenant/settings(/|$)"), true),
        (Rule(@"^/api/v1/sites/operators(/|$)"), true),
        (Rule(@"/approval/(approve|reject)$"), true),
        (Rule(@"^/api/v1/workspaces/[^/]+/agent-policy$"), true),
        (Rule(@"^/api/v1/workspaces/[^/]+/(password|unlock|join)(/|$)"), true),
        // A device's offline copy holds what a pet may not see; replay would skip the per-item checks.
        (Rule(@"^/api/v1/workspaces/[^/]+/sync(/|$)"), true),
        // An item lock password is typed by a person too; a leaked write token must not lock owners out.
        // Reading whether an item is locked stays open: the companion's lock check fails closed without it.
        (Rule(@"^/api/v1/items/[^/]+/lock(/|$)"), false),
        (Rule(@"^/api/v1/items/[^/]+/(unlock|protection|pet-protection)(/|$)"), true),
        // A calendar feed URL is a secret a person hands to their own calendar app, not to a pet.
        (Rule(@"^/api/v1/workspaces/[^/]+/calendar-feed$"), true),
        // A link can point into a workspace the run may not cross; people make links, not assistants.
        (Rule(@"^/api/v1/workspaces/[^/]+/links(/|$)"), true),
        // A group chat names the person's own pets: people make and change them, a pet never does.
        (Rule(@"^/api/v1/workspaces/[^/]+/group-chats$"), true),
        (Rule(@"^/api/v1/items/[^/]+/group-chat$"), true),
        // Skills are instructions a pet follows: people install and enable them, a pet never does (reads stay open).
        (Rule(@"^/api/v1/me/skills(/|$)"), false),
        (Rule(@"^/api/v1/workspaces/[^/]+/skills(/|$)"), false),
        (Rule(@"^/api/v1/items/[^/]+/skills$"), false),
        // Membership, invitations, sharing, final deletes and public links decide who may see or reach
        // a workspace: people do them, a pet never does (reads stay open).
        (Rule(@"^/api/v1/workspaces/[^/]+/(invitations|members|sharing)(/|$)"), false),
        (Rule(@"^/api/v1/workspaces/[^/]+/(leave|recover)$"), false),
        (Rule(@"^/api/v1/items/[^/]+/purge$"), false),
        (Rule(@"^/api/v1/items/[^/]+(/views/[^/]+)?/public-link$"), false),
    ];

    /// <summary>Whether the executor's human-only list covers this request.</summary>
    public static bool IsHumanOnly(HttpRequest request)
    {
        ArgumentNullException.ThrowIfNull(request);
        // Same trailing-slash rule as Classify, so "/approval/approve/" cannot slip past "$".
        var path = (request.Path.Value ?? string.Empty).TrimEnd('/');
        var get = HttpMethods.IsGet(request.Method); // the TS rule: "write" means any method but GET
        // Deleting a workspace for good is a person's act; reading and renaming it stay open.
        return (HttpMethods.IsDelete(request.Method) && WorkspaceRoot.IsMatch(path))
            || HumanOnly.Any(rule => (rule.AnyMethod || !get) && rule.Pattern.IsMatch(path));
    }

    /// <summary>
    /// A read token reads as the person, a write token also writes, and only an admin token
    /// reaches Admin routes. Never an interactive-only or human-only route, whatever the mode.
    /// </summary>
    public static bool Allows(HttpRequest request, ValidatedPetTurnToken token)
    {
        ArgumentNullException.ThrowIfNull(request);
        ArgumentNullException.ThrowIfNull(token);
        // A look token reaches only what drawing one view in its workspace needs, and only as a read.
        if (token.LookWorkspace is { } lookWorkspace)
        {
            return !IsHumanOnly(request) && PetLookPolicy.Allows(request, lookWorkspace)
                && AccessTokenScopePolicy.Classify(request.Method, request.Path) == AccessTokenScopePolicy.Requirement.Read;
        }
        if (token.PlanRead is not null && IsPlanReadPreflight(request))
        {
            return !IsHumanOnly(request);
        }
        return !IsHumanOnly(request) && AccessTokenScopePolicy.Classify(request.Method, request.Path) switch
        {
            AccessTokenScopePolicy.Requirement.Read => true,
            AccessTokenScopePolicy.Requirement.Write => token.MayWrite,
            AccessTokenScopePolicy.Requirement.Admin => token.MayAdminister,
            _ => false,
        };
    }

    internal static bool IsPlanReadPreflight(HttpRequest request)
    {
        const string prefix = "/api/v1/templates/";
        const string suffix = "/preflight";
        var path = request.Path.Value ?? "";
        return HttpMethods.IsPost(request.Method) && path.StartsWith(prefix, StringComparison.OrdinalIgnoreCase)
            && path.EndsWith(suffix, StringComparison.OrdinalIgnoreCase) && path.Length == prefix.Length + 36 + suffix.Length
            && Guid.TryParseExact(path.AsSpan(prefix.Length, 36), "D", out var id) && id != Guid.Empty;
    }

    private static Regex Rule(string pattern) =>
        new(pattern, RegexOptions.IgnoreCase | RegexOptions.CultureInvariant, TimeSpan.FromMilliseconds(100));
}
