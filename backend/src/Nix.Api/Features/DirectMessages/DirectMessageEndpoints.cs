using System.Text.Json.Serialization;
using Microsoft.AspNetCore.Mvc;
using Nix.Abstractions;
using Nix.Abstractions.Files;
using Nix.Abstractions.Workers;
using Nix.Domain.Files;
using Nix.Domain.Tenancy;
using Nix.Errors;
using Nix.Features.Files.Uploads;
using Nix.Http;
using Nix.Persistence.DirectMessages;
using Nix.Persistence.ObjectStorage;

namespace Nix.Features.DirectMessages;

internal sealed record OpenDirectConversationRequest(Guid PersonId);
internal sealed record OpenDirectConversationResponse(Guid Id);
internal sealed record SendDirectMessageRequest(Guid Id, string? Text, Guid[]? Attachments);
internal sealed record ReadDirectConversationRequest(long Through);
internal sealed record DirectConversationPage(IReadOnlyList<DirectConversationRow> Items, DateTimeOffset? Before, Guid? BeforeId);
internal sealed record DirectMessagePage(DirectConversationRow Conversation, IReadOnlyList<DirectMessageRow> Items,
    IReadOnlyList<DirectAttachmentRow> Attachments, long? Before);
internal sealed record StartDirectAttachmentRequest(Guid Id, string Name, string? MediaType, long Bytes);
internal sealed record DirectAttachmentCapability(Guid Id, Uri? Url);

internal static class DirectMessageEndpoints
{
    internal static void MapDirectMessageEndpoints(this IEndpointRouteBuilder routes)
    {
        var group = routes.MapGroup("/api/v1/workspaces/{workspaceId:guid}/direct-messages")
            .WithTags("Direct messages").AddEndpointFilter(Authorize);
        group.MapGet("/", List).WithName("ListDirectConversations").Produces<DirectConversationPage>();
        group.MapPost("/", Open).WithName("OpenDirectConversation").Produces<OpenDirectConversationResponse>()
            .RequireRateLimiting(RateLimitRefusal.WritesPolicyName);
        group.MapGet("/{id:guid}", Read).WithName("ReadDirectConversation").Produces<DirectMessagePage>();
        group.MapPost("/{id:guid}/messages", Send).WithName("SendDirectMessage").Produces<DirectMessageRow>()
            .RequireRateLimiting(RateLimitRefusal.WritesPolicyName);
        group.MapPost("/{id:guid}/attachments", StartAttachment).WithName("StartDirectAttachment")
            .Produces<DirectAttachmentCapability>().RequireRateLimiting(RateLimitRefusal.WritesPolicyName);
        group.MapPost("/{id:guid}/attachments/{upload:guid}/complete", CompleteAttachment).WithName("CompleteDirectAttachment")
            .Produces(202).RequireRateLimiting(RateLimitRefusal.WritesPolicyName);
        group.MapGet("/{id:guid}/attachments/{upload:guid}/status", AttachmentStatus).WithName("ReadDirectAttachmentStatus")
            .Produces<DirectAttachmentStatus>();
        group.MapGet("/{id:guid}/attachments/{upload:guid}/download", DownloadAttachment).WithName("DownloadDirectAttachment")
            .Produces<DirectAttachmentCapability>();
        group.MapPost("/{id:guid}/read", MarkRead).WithName("MarkDirectConversationRead").Produces(204)
            .RequireRateLimiting(RateLimitRefusal.WritesPolicyName);
    }

    private static async ValueTask<object?> Authorize(EndpointFilterInvocationContext context, EndpointFilterDelegate next)
    {
        var http = context.HttpContext;
        http.Response.Headers.CacheControl = "private, no-store";
        var scope = http.RequestServices.GetRequiredService<AccessTokenSessionContext>();
        if (!scope.IsInteractive)
        {
            return Problem(http, 403, "Sign in through the web app to use direct messages.");
        }
        var permissions = http.RequestServices.GetRequiredService<IPermissionResolver>();
        return Guid.TryParse(http.Request.RouteValues["workspaceId"]?.ToString(), out var id)
            && await permissions.CanReadWorkspaceAsync(WorkspaceId.From(id), http.RequestAborted).ConfigureAwait(false)
            ? await next(context).ConfigureAwait(false)
            : Missing(http);
    }

    private static async Task<IResult> List(Guid workspaceId, DateTimeOffset? before, Guid? beforeId,
        HttpContext context, [FromServices] DirectMessageStore store)
    {
        if (before.HasValue != beforeId.HasValue)
        {
            return Problem(context, 400, "The conversation cursor is incomplete.");
        }
        var items = await store.ListAsync(WorkspaceId.From(workspaceId), null, before, beforeId, context.RequestAborted).ConfigureAwait(false);
        var last = items.Count == 51 ? items[49] : null;
        return TypedResults.Ok(new DirectConversationPage(items.Take(50).ToArray(), last?.UpdatedAt, last?.Id));
    }

    private static async Task<IResult> Open(Guid workspaceId, OpenDirectConversationRequest request,
        HttpContext context, [FromServices] DirectMessageStore store)
    {
        var id = await store.OpenAsync(WorkspaceId.From(workspaceId), request.PersonId, context.RequestAborted).ConfigureAwait(false);
        return id is { } opened ? TypedResults.Ok(new OpenDirectConversationResponse(opened)) : Missing(context);
    }

    private static async Task<IResult> Read(Guid workspaceId, Guid id, long? before,
        HttpContext context, [FromServices] DirectMessageStore store, [FromServices] DirectAttachmentStore attachments)
    {
        var stop = context.RequestAborted;
        var conversations = await store.ListAsync(WorkspaceId.From(workspaceId), id, null, null, stop).ConfigureAwait(false);
        if (conversations.Count == 0)
        {
            return Missing(context);
        }
        var items = await store.MessagesAsync(id, before, stop).ConfigureAwait(false);
        var shown = items.Take(50).Reverse().ToArray();
        var files = await attachments.ListAsync(id, shown.Select(message => message.Id).ToArray(), stop).ConfigureAwait(false);
        return TypedResults.Ok(new DirectMessagePage(conversations[0], shown, files, items.Count == 51 ? items[49].Position : null));
    }

    private static async Task<IResult> Send(Guid workspaceId, Guid id, SendDirectMessageRequest request,
        HttpContext context, [FromServices] DirectMessageStore store, [FromServices] DirectAttachmentStore attachments)
    {
        var text = request.Text?.Trim() ?? "";
        var supplied = request.Attachments ?? [];
        if (request.Id == Guid.Empty || text.Length > 12000 || text.Contains('\0', StringComparison.Ordinal)
            || supplied.Length > 8 || supplied.Any(upload => upload == Guid.Empty)
            || supplied.Distinct().Count() != supplied.Length || (text.Length == 0 && supplied.Length == 0))
        {
            return Problem(context, 422, "Enter a message of up to 12,000 characters or attach up to eight files.");
        }
        var stop = context.RequestAborted;
        if (!await store.LockAsync(WorkspaceId.From(workspaceId), id, stop).ConfigureAwait(false))
        {
            return Missing(context);
        }
        var uploads = supplied.Order().ToArray();
        if (uploads.Length > 0 && !await attachments.CanClaimAsync(id, request.Id, uploads, stop).ConfigureAwait(false))
        {
            return Problem(context, 409, "One or more attachments are unavailable. Upload them again.");
        }
        var message = await store.SendAsync(id, request.Id, text, uploads, stop).ConfigureAwait(false);
        if (message is null)
        {
            return Problem(context, 409, "This message ID is already in use.");
        }
        if (uploads.Length > 0)
        {
            await attachments.ClaimAsync(id, request.Id, uploads, stop).ConfigureAwait(false);
        }
        return TypedResults.Ok(message);
    }

    private static async Task<IResult> StartAttachment(Guid workspaceId, Guid id, StartDirectAttachmentRequest request,
        HttpContext context, [FromServices] DirectMessageStore messages, [FromServices] DirectAttachmentStore attachments,
        [FromServices] IFileStore files, [FromServices] ObjectCapabilitySigner signer)
    {
        var workspace = WorkspaceId.From(workspaceId);
        var stop = context.RequestAborted;
        if (!signer.IsConfigured)
        {
            return Problem(context, 503, "File storage is unavailable.");
        }
        if (request.Id == Guid.Empty || string.IsNullOrWhiteSpace(request.Name) || request.Name.Length > 255
            || request.Name.Any(char.IsControl) || request.Name.Contains('/', StringComparison.Ordinal) || request.Name.Contains('\\', StringComparison.Ordinal)
            || request.Bytes is < 0 or > FileUploadRules.MaximumFileBytes)
        {
            return Problem(context, 422, "The attachment name or size is invalid.");
        }
        if (!await messages.IsVisibleAsync(workspace, id, stop).ConfigureAwait(false))
        {
            return Missing(context);
        }
        var media = request.MediaType is { } declared && FileUploadRules.ValidMediaType(declared) ? declared : "application/octet-stream";
        var upload = await files.BeginAsync(new BeginFileUpload(workspace, null, null, request.Name, media, request.Bytes,
            $"direct-message:{id:D}:{request.Id:D}", FileUploadPurposes.DirectMessage), stop).ConfigureAwait(false);
        if (upload is null)
        {
            return Problem(context, 409, "This upload ID is already in use.");
        }
        await attachments.StageAsync(id, upload.Id, request.Name, request.Bytes, stop).ConfigureAwait(false);
        var capability = upload.Status == "pending_upload" && upload.ExpiresAt > DateTimeOffset.UtcNow
            ? signer.PutSized(upload.ObjectKey, request.Bytes)
            : null;
        return TypedResults.Ok(new DirectAttachmentCapability(upload.Id, capability?.Url));
    }

    private static async Task<IResult> CompleteAttachment(Guid workspaceId, Guid id, Guid upload,
        HttpContext context, [FromServices] DirectMessageStore messages, [FromServices] DirectAttachmentStore attachments,
        [FromServices] IFileStore files, [FromServices] IWorkerJobStore jobs, [FromServices] INixSessionContextAccessor session)
    {
        var workspace = WorkspaceId.From(workspaceId);
        var stop = context.RequestAborted;
        if (!await messages.IsVisibleAsync(workspace, id, stop).ConfigureAwait(false)
            || await attachments.StatusAsync(id, upload, stop).ConfigureAwait(false) is not { } status)
        {
            return Missing(context);
        }
        if (status.Status == "pending")
        {
            var file = FileUploadId.From(upload);
            if (await files.QueueInspectionAsync(file, stop).ConfigureAwait(false) is null)
            {
                return Missing(context);
            }
            var actor = session.Current ?? throw new InvalidOperationException("A direct attachment requires a session.");
            await FileInspectionJobs.CreateAsync(jobs, actor, workspace, file, stop).ConfigureAwait(false);
        }
        return Results.StatusCode(202);
    }

    private static async Task<IResult> AttachmentStatus(Guid workspaceId, Guid id, Guid upload,
        HttpContext context, [FromServices] DirectMessageStore messages, [FromServices] DirectAttachmentStore attachments)
    {
        var stop = context.RequestAborted;
        if (!await messages.IsVisibleAsync(WorkspaceId.From(workspaceId), id, stop).ConfigureAwait(false))
        {
            return Missing(context);
        }
        var result = await attachments.StatusAsync(id, upload, stop).ConfigureAwait(false);
        return result is null ? Missing(context) : TypedResults.Ok(result);
    }

    private static async Task<IResult> DownloadAttachment(Guid workspaceId, Guid id, Guid upload, bool? thumbnail,
        HttpContext context, [FromServices] DirectAttachmentStore attachments, [FromServices] INixSessionContextAccessor session,
        [FromServices] ObjectCapabilitySigner signer)
    {
        if (!signer.IsConfigured)
        {
            return Problem(context, 503, "File storage is unavailable.");
        }
        var file = await attachments.FindAsync(WorkspaceId.From(workspaceId), id, upload, context.RequestAborted).ConfigureAwait(false);
        if (file is null || (thumbnail == true && !file.Thumbnail))
        {
            return Missing(context);
        }
        var actor = session.Current ?? throw new InvalidOperationException("A direct attachment requires a session.");
        var key = ObjectStorageKeys.FileVersion(actor.TenantId, FileUploadId.From(upload));
        var capability = thumbnail == true
            ? signer.GetForBrowser(ObjectStorageKeys.FileThumbnail(key), "thumbnail.jpg", "image/jpeg", inline: true)
            : signer.GetForBrowser(key, file.Name, file.MediaType, inline: false);
        return TypedResults.Ok(new DirectAttachmentCapability(file.Id, capability.Url));
    }

    private static async Task<IResult> MarkRead(Guid workspaceId, Guid id, ReadDirectConversationRequest request,
        HttpContext context, [FromServices] DirectMessageStore store,
        [FromServices] Nix.Persistence.Notifications.NotificationStore notifications)
    {
        var workspace = WorkspaceId.From(workspaceId);
        if (!await store.IsVisibleAsync(workspace, id, context.RequestAborted).ConfigureAwait(false))
        {
            return Missing(context);
        }
        if (await store.MarkReadAsync(workspace, id, request.Through, context.RequestAborted).ConfigureAwait(false))
        {
            await notifications.MarkDirectMessagesReadAsync(id, request.Through, context.RequestAborted).ConfigureAwait(false);
        }
        return TypedResults.NoContent();
    }

    private static Microsoft.AspNetCore.Http.HttpResults.ProblemHttpResult Missing(HttpContext context) => Problem(context, 404, "The conversation is unavailable.");

    private static Microsoft.AspNetCore.Http.HttpResults.ProblemHttpResult Problem(HttpContext context, int status, string detail) =>
        TypedResults.Problem(ApiProblem.Create(context, status, "direct_messages.unavailable", "Direct messages", detail));
}

[JsonSourceGenerationOptions(PropertyNamingPolicy = JsonKnownNamingPolicy.CamelCase)]
[JsonSerializable(typeof(DirectConversationPage))]
[JsonSerializable(typeof(DirectMessagePage))]
[JsonSerializable(typeof(DirectMessageRow))]
[JsonSerializable(typeof(OpenDirectConversationRequest))]
[JsonSerializable(typeof(OpenDirectConversationResponse))]
[JsonSerializable(typeof(SendDirectMessageRequest))]
[JsonSerializable(typeof(ReadDirectConversationRequest))]
[JsonSerializable(typeof(StartDirectAttachmentRequest))]
[JsonSerializable(typeof(DirectAttachmentCapability))]
[JsonSerializable(typeof(DirectAttachmentStatus))]
internal sealed partial class DirectMessagesJsonContext : JsonSerializerContext;
