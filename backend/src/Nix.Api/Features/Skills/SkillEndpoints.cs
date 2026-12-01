using System.Text.Json;
using Microsoft.AspNetCore.Http.HttpResults;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using Nix.Abstractions;
using Nix.Domain.Items;
using Nix.Domain.Tenancy;
using Nix.Errors;
using Nix.Http;
using Nix.Persistence;
using Npgsql;

namespace Nix.Features.Skills;

/// <summary>
/// Skills for pets: small folders of instructions in a workspace library or a person's own library, and the list a chat enables.
/// Only people write them: a pet must not be able to install instructions for itself, so every write refuses a pet turn here
/// as well as in the assistant policies.
/// </summary>
internal static class SkillEndpoints
{
    internal static IEndpointRouteBuilder MapSkillEndpoints(this IEndpointRouteBuilder endpoints)
    {
        ArgumentNullException.ThrowIfNull(endpoints);
        var workspace = endpoints.MapGroup("/api/v1/workspaces/{workspaceId:guid}/skills").WithTags("Skills");
        workspace.MapGet("", (Guid workspaceId, HttpContext h, [FromServices] SkillContext c) => List(h, c, workspaceId)).WithName("ListWorkspaceSkills");
        workspace.MapPost("", (Guid workspaceId, SkillRequest r, HttpContext h, [FromServices] SkillContext c) => Save(h, c, workspaceId, null, r)).WithName("CreateWorkspaceSkill").RequireRateLimiting(RateLimitRefusal.WritesPolicyName);
        workspace.MapPost("/copy", (Guid workspaceId, CopySkillRequest r, HttpContext h, [FromServices] SkillContext c) => Copy(h, c, workspaceId, r)).WithName("CopySkillToWorkspace").RequireRateLimiting(RateLimitRefusal.WritesPolicyName);
        workspace.MapGet("/{id:guid}", (Guid workspaceId, Guid id, HttpContext h, [FromServices] SkillContext c) => Get(h, c, workspaceId, id)).WithName("GetWorkspaceSkill");
        workspace.MapPut("/{id:guid}", (Guid workspaceId, Guid id, SkillRequest r, HttpContext h, [FromServices] SkillContext c) => Save(h, c, workspaceId, id, r)).WithName("UpdateWorkspaceSkill").RequireRateLimiting(RateLimitRefusal.WritesPolicyName);
        workspace.MapDelete("/{id:guid}", (Guid workspaceId, Guid id, HttpContext h, [FromServices] SkillContext c) => Delete(h, c, workspaceId, id)).WithName("DeleteWorkspaceSkill").RequireRateLimiting(RateLimitRefusal.WritesPolicyName);

        var me = endpoints.MapGroup("/api/v1/me/skills").WithTags("Skills");
        me.MapGet("", (HttpContext h, [FromServices] SkillContext c) => List(h, c, null)).WithName("ListMySkills");
        me.MapPost("", (SkillRequest r, HttpContext h, [FromServices] SkillContext c) => Save(h, c, null, null, r)).WithName("CreateMySkill").RequireRateLimiting(RateLimitRefusal.WritesPolicyName);
        me.MapGet("/{id:guid}", (Guid id, HttpContext h, [FromServices] SkillContext c) => Get(h, c, null, id)).WithName("GetMySkill");
        me.MapPut("/{id:guid}", (Guid id, SkillRequest r, HttpContext h, [FromServices] SkillContext c) => Save(h, c, null, id, r)).WithName("UpdateMySkill").RequireRateLimiting(RateLimitRefusal.WritesPolicyName);
        me.MapDelete("/{id:guid}", (Guid id, HttpContext h, [FromServices] SkillContext c) => Delete(h, c, null, id)).WithName("DeleteMySkill").RequireRateLimiting(RateLimitRefusal.WritesPolicyName);

        var item = endpoints.MapGroup("/api/v1/items/{itemId:guid}/skills").WithTags("Skills");
        item.MapGet("", Enabled).WithName("ListItemSkills")
            .WithSummary("The skills enabled on an item that the caller's pets may use: workspace skills, and the caller's own personal skills");
        item.MapPut("", Enable).WithName("SetItemSkills").RequireRateLimiting(RateLimitRefusal.WritesPolicyName)
            .WithSummary("Replace the skills the caller enables on an item; other people's personal skills stay as they are");
        return endpoints;
    }

    private const string Select = """
        SELECT
        id AS "Id", workspace_id AS "WorkspaceId", owner_principal_id AS "OwnerPrincipalId", name AS "Name",
        description AS "Description", instructions AS "Instructions", files::text AS "Files", created_by AS "CreatedBy", created_at AS "CreatedAt" FROM pet_skill
        """;

    private static ProblemHttpResult Problem(HttpContext h, int status, string code, string detail) =>
        TypedResults.Problem(ApiProblem.Create(h, status, code, "Skill request refused", detail));

    // Writes are for people; a pet turn is refused here too, whatever its scope.
    private static ProblemHttpResult? Refuse(HttpContext h, SkillContext c) =>
        c.Credential.IsPetTurn ? Problem(h, 403, "skills.interactive_only", "Pets cannot change skills.") : null;

    // The workspace library, or null for the caller's own. A workspace the caller cannot read is not found.
    private static async Task<ProblemHttpResult?> Reach(HttpContext h, SkillContext c, Guid? workspaceId, bool write)
    {
        if (workspaceId is not { } id)
        {
            return null;
        }

        var workspace = WorkspaceId.From(id);
        var ct = h.RequestAborted;
        if (!await c.Permissions.CanReadWorkspaceAsync(workspace, ct).ConfigureAwait(false))
        {
            return Problem(h, 404, "skills.not_found", "No such workspace is visible.");
        }

        return write && !await c.Permissions.CanManageWorkspaceAsync(workspace, ct).ConfigureAwait(false)
            ? Problem(h, 403, "skills.manage_required", "Only someone who manages the workspace can change its skills.")
            : null;
    }

    private static async Task<Results<Ok<SkillSummary[]>, ProblemHttpResult>> List(HttpContext h, SkillContext c, Guid? workspaceId)
    {
        h.Response.Headers.CacheControl = "no-store";
        if (await Reach(h, c, workspaceId, false).ConfigureAwait(false) is { } refused)
        {
            return refused;
        }

        var rows = workspaceId is { } w
            ? await c.Database.Database.SqlQueryRaw<SkillRow>(Select + " WHERE workspace_id = {0} ORDER BY name", w).ToListAsync(h.RequestAborted).ConfigureAwait(false)
            : await c.Database.Database.SqlQueryRaw<SkillRow>(Select + " WHERE owner_principal_id = {0} ORDER BY name", c.Who.PrincipalId.Value).ToListAsync(h.RequestAborted).ConfigureAwait(false);
        return TypedResults.Ok(rows.Select(Summary).ToArray());
    }

    private static async Task<Results<Ok<SkillDetail>, ProblemHttpResult>> Get(HttpContext h, SkillContext c, Guid? workspaceId, Guid id)
    {
        h.Response.Headers.CacheControl = "no-store";
        if (await Reach(h, c, workspaceId, false).ConfigureAwait(false) is { } refused)
        {
            return refused;
        }

        return await Find(c, workspaceId, id, h.RequestAborted).ConfigureAwait(false) is { } row
            ? TypedResults.Ok(Detail(row))
            : Problem(h, 404, "skills.not_found", "No such skill.");
    }

    private static async Task<SkillRow?> Find(SkillContext c, Guid? workspaceId, Guid id, CancellationToken ct) =>
        (workspaceId is { } w
            ? await c.Database.Database.SqlQueryRaw<SkillRow>(Select + " WHERE id = {0} AND workspace_id = {1}", id, w).ToListAsync(ct).ConfigureAwait(false)
            : await c.Database.Database.SqlQueryRaw<SkillRow>(Select + " WHERE id = {0} AND owner_principal_id = {1}", id, c.Who.PrincipalId.Value).ToListAsync(ct).ConfigureAwait(false))
        .FirstOrDefault();

    private static async Task<Results<Ok<SkillDetail>, ProblemHttpResult>> Save(HttpContext h, SkillContext c, Guid? workspaceId, Guid? id, SkillRequest request)
    {
        if (Refuse(h, c) is { } pet)
        {
            return pet;
        }

        if (await Reach(h, c, workspaceId, true).ConfigureAwait(false) is { } refused)
        {
            return refused;
        }

        var (skill, error) = SkillParser.Parse(request);
        return skill is null
            ? Problem(h, 422, "skills.invalid", error!)
            : await Store(h, c, workspaceId, id, skill).ConfigureAwait(false);
    }

    private static async Task<Results<Ok<SkillDetail>, ProblemHttpResult>> Store(HttpContext h, SkillContext c, Guid? workspaceId, Guid? id, ParsedSkill skill)
    {
        var ct = h.RequestAborted;
        var now = c.Clock.GetUtcNow();
        try
        {
            if (id is { } existing)
            {
                if (await Find(c, workspaceId, existing, ct).ConfigureAwait(false) is null)
                {
                    return Problem(h, 404, "skills.not_found", "No such skill.");
                }

                await c.Database.Database.ExecuteSqlInterpolatedAsync($"""
                    UPDATE pet_skill SET name = {skill.Name}, description = {skill.Description}, instructions = {skill.Instructions},
                        files = {skill.FilesJson}::jsonb, updated_at = {now} WHERE id = {existing}
                    """, ct).ConfigureAwait(false);
                return TypedResults.Ok(Detail((await Find(c, workspaceId, existing, ct).ConfigureAwait(false))!));
            }

            var created = Guid.CreateVersion7();
            await Insert(c, created, workspaceId, skill, now, ct).ConfigureAwait(false);
            return TypedResults.Ok(Detail((await Find(c, workspaceId, created, ct).ConfigureAwait(false))!));
        }
        catch (Exception exception) when (exception is PostgresException { SqlState: PostgresErrorCodes.UniqueViolation } or DbUpdateException { InnerException: PostgresException { SqlState: PostgresErrorCodes.UniqueViolation } })
        {
            return Problem(h, 409, "skills.name_taken", "A skill with that name is already in this library.");
        }
    }

    private static Task<int> Insert(SkillContext c, Guid id, Guid? workspaceId, ParsedSkill skill, DateTimeOffset now, CancellationToken ct)
    {
        var who = c.Who;
        var owner = workspaceId is null ? who.PrincipalId.Value : (Guid?)null;
        return c.Database.Database.ExecuteSqlInterpolatedAsync($"""
            INSERT INTO pet_skill (id, tenant_id, workspace_id, owner_principal_id, name, description, instructions, files, created_by, created_at, updated_at)
            VALUES ({id}, {who.TenantId.Value}, {workspaceId}, {owner}, {skill.Name}, {skill.Description}, {skill.Instructions}, {skill.FilesJson}::jsonb,
                {who.PrincipalId.Value}, {now}, {now})
            """, ct);
    }

    private static async Task<Results<NoContent, ProblemHttpResult>> Delete(HttpContext h, SkillContext c, Guid? workspaceId, Guid id)
    {
        if (Refuse(h, c) is { } pet)
        {
            return pet;
        }

        if (await Reach(h, c, workspaceId, true).ConfigureAwait(false) is { } refused)
        {
            return refused;
        }

        // The chat lists reference the skill with ON DELETE CASCADE, so deleting it removes it from every chat.
        return await Find(c, workspaceId, id, h.RequestAborted).ConfigureAwait(false) is null
            ? Problem(h, 404, "skills.not_found", "No such skill.")
            : await Remove(c, id, h.RequestAborted).ConfigureAwait(false);
    }

    private static async Task<NoContent> Remove(SkillContext c, Guid id, CancellationToken ct)
    {
        await c.Database.Database.ExecuteSqlInterpolatedAsync($"DELETE FROM pet_skill WHERE id = {id}", ct).ConfigureAwait(false);
        return TypedResults.NoContent();
    }

    private static async Task<Results<Ok<SkillDetail>, ProblemHttpResult>> Copy(HttpContext h, SkillContext c, Guid workspaceId, CopySkillRequest request)
    {
        if (Refuse(h, c) is { } pet)
        {
            return pet;
        }

        if (await Reach(h, c, workspaceId, true).ConfigureAwait(false) is { } refused)
        {
            return refused;
        }

        var ct = h.RequestAborted;
        if (await Find(c, null, request.PersonalSkillId, ct).ConfigureAwait(false) is not { } source)
        {
            return Problem(h, 404, "skills.not_found", "No such personal skill.");
        }

        // A copy, not a link: later edits or deletes of either skill leave the other alone.
        var id = Guid.CreateVersion7();
        try
        {
            await c.Database.Database.ExecuteSqlInterpolatedAsync($"""
                INSERT INTO pet_skill (id, tenant_id, workspace_id, name, description, instructions, files, created_by, created_at, updated_at)
                SELECT {id}, tenant_id, {workspaceId}, name, description, instructions, files, {c.Who.PrincipalId.Value}, {c.Clock.GetUtcNow()}, {c.Clock.GetUtcNow()}
                FROM pet_skill WHERE id = {source.Id}
                """, ct).ConfigureAwait(false);
        }
        catch (Exception exception) when (exception is PostgresException { SqlState: PostgresErrorCodes.UniqueViolation } or DbUpdateException { InnerException: PostgresException { SqlState: PostgresErrorCodes.UniqueViolation } })
        {
            return Problem(h, 409, "skills.name_taken", "A skill with that name is already in this library.");
        }

        return TypedResults.Ok(Detail((await Find(c, workspaceId, id, ct).ConfigureAwait(false))!));
    }

    private static async Task<Results<Ok<SkillSummary[]>, ProblemHttpResult>> Enabled(Guid itemId, HttpContext h, [FromServices] SkillContext c)
    {
        h.Response.Headers.CacheControl = "no-store";
        var found = await c.Visible.FindAsync(ItemId.From(itemId), ItemAccess.Read, h.RequestAborted).ConfigureAwait(false);
        return found.IsFailure
            ? Problem(h, 404, "skills.not_found", "No such item is visible.")
            : TypedResults.Ok((await c.Skills.EnabledAsync(itemId, h.RequestAborted).ConfigureAwait(false)).Select(Summary).ToArray());
    }

    private static async Task<Results<Ok<SkillSummary[]>, ProblemHttpResult>> Enable(Guid itemId, ItemSkillsRequest request, HttpContext h, [FromServices] SkillContext c)
    {
        if (Refuse(h, c) is { } pet)
        {
            return pet;
        }

        var ct = h.RequestAborted;
        var found = await c.Visible.FindAsync(ItemId.From(itemId), ItemAccess.Write, ct).ConfigureAwait(false);
        if (found.IsFailure)
        {
            return Problem(h, 404, "skills.not_found", "No such item is visible.");
        }

        var ids = request.SkillIds?.Distinct().ToArray() ?? [];
        if (ids.Length > 50)
        {
            return Problem(h, 422, "skills.too_many", "An item enables at most 50 skills.");
        }

        // Row-level security hides other people's personal skills, so a skill that is not found here is not the caller's to enable.
        var workspace = found.Value.WorkspaceId.Value;
        var principal = c.Who.PrincipalId.Value;
        var usable = (await c.Database.Database.SqlQuery<Guid>($"""
            SELECT id AS "Value" FROM pet_skill WHERE id = ANY({ids}) AND (workspace_id = {workspace} OR owner_principal_id = {principal})
            """).ToListAsync(ct).ConfigureAwait(false)).ToHashSet();
        if (ids.Any(id => !usable.Contains(id)))
        {
            return Problem(h, 404, "skills.not_found", "A chosen skill is not available here.");
        }

        // Only what this person can see is replaced; another person's personal skill enabled here stays.
        await c.Database.Database.ExecuteSqlInterpolatedAsync($"DELETE FROM chat_skill WHERE chat_item_id = {itemId} AND skill_id IN (SELECT id FROM pet_skill)", ct).ConfigureAwait(false);
        var now = c.Clock.GetUtcNow();
        for (var index = 0; index < ids.Length; index++)
        {
            await c.Database.Database.ExecuteSqlInterpolatedAsync($"""
                INSERT INTO chat_skill (tenant_id, chat_item_id, skill_id, enabled_by, created_at)
                VALUES ({c.Who.TenantId.Value}, {itemId}, {ids[index]}, {principal}, {now.AddMilliseconds(index)})
                """, ct).ConfigureAwait(false);
        }

        return TypedResults.Ok((await c.Skills.EnabledAsync(itemId, ct).ConfigureAwait(false)).Select(Summary).ToArray());
    }

    private static int FileCount(SkillRow row) => JsonSerializer.Deserialize(row.Files, SkillJson.Default.SkillFileArray)?.Length ?? 0;

    private static SkillSummary Summary(SkillRow row) => new(row.Id, row.Name, row.Description, row.Scope, FileCount(row), row.CreatedAt);

    private static SkillDetail Detail(SkillRow row) => new(row.Id, row.Name, row.Description, row.Scope, row.CreatedAt, row.Instructions,
        JsonSerializer.Deserialize(row.Files, SkillJson.Default.SkillFileArray) ?? []);
}

/// <summary>The scoped services every skill route needs.</summary>
#pragma warning disable CA1812 // Constructed by dependency injection.
internal sealed class SkillContext(NixDbContext database, INixSessionContextAccessor session, AccessTokenSessionContext credential,
    IPermissionResolver permissions, IVisibleItems visible, PetSkillService skills, TimeProvider clock)
{
    internal NixDbContext Database => database;
    internal NixSessionContext Who => session.Current ?? throw new InvalidOperationException("No session context.");
    internal AccessTokenSessionContext Credential => credential;
    internal IPermissionResolver Permissions => permissions;
    internal IVisibleItems Visible => visible;
    internal PetSkillService Skills => skills;
    internal TimeProvider Clock => clock;
}
