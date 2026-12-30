using Nix.Features.Admin;
using Nix.Features.Attachments;
using Nix.Features.Automations;
using Nix.Features.Bookmarks;
using Nix.Features.BrowserAuth;
using Nix.Features.Calendar;
using Nix.Features.Canvas;
using Nix.Features.Charts;
using Nix.Features.Collaboration;
using Nix.Features.Comments;
using Nix.Features.Connections;
using Nix.Features.Conversations;
using Nix.Features.CurrentUser;
using Nix.Features.DirectMessages;
using Nix.Features.DocumentImports;
using Nix.Features.Exports;
using Nix.Features.Files;
using Nix.Features.Graph;
using Nix.Features.Habits;
using Nix.Features.Health;
using Nix.Features.Items;
using Nix.Features.Locks;
using Nix.Features.Messages;
using Nix.Features.Notifications;
using Nix.Features.Operations;
using Nix.Features.PetPeers;
using Nix.Features.PetRuns;
using Nix.Features.Pets;
using Nix.Features.Properties;
using Nix.Features.PublicLinks;
using Nix.Features.PublicLinks.Notes;
using Nix.Features.Query;
using Nix.Features.Records;
using Nix.Features.Recurrence;
using Nix.Features.References;
using Nix.Features.Roles;
using Nix.Features.Search;
using Nix.Features.Sites;
using Nix.Features.Tokens;
using Nix.Features.Views;
using Nix.Features.WorkspaceLocks;
using Nix.Features.Workspaces;

namespace Nix.Hosting;

/// <summary>Feature registrations in startup order. Program applies authentication and transaction boundaries by path.</summary>
internal static class ApiRoutes
{
    internal static void MapSignInRoutes(this IEndpointRouteBuilder app)
    {
        app.MapBrowserAuthEndpoints();
        app.MapCliLoginEndpoints();
        Nix.Features.LocalAuth.LocalAuthEndpoints.MapLocalAuthEndpoints(app);
        Nix.Features.LocalAuth.LocalPasskeyEndpoints.MapLocalPasskeySignInEndpoints(app);
        Nix.Features.LocalAuth.LocalTotpEndpoints.MapLocalTotpSignInEndpoints(app);
        Nix.Features.CalendarSync.CalendarOAuthCallbackEndpoint.MapCalendarOAuthCallback(app);
    }

    internal static void MapWorkspaceAndFileRoutes(this IEndpointRouteBuilder app)
    {
        app.MapWorkspaceEndpoints();
        app.MapWorkspaceArrangementEndpoints();
        app.MapItemEndpoints();
        app.MapFileEndpoints();
        app.MapDocumentImportEndpoints();
        app.MapExportEndpoints();
        app.MapOperationEndpoints();
    }

    internal static void MapAccountAndAdminRoutes(this IEndpointRouteBuilder app)
    {
        app.MapMeEndpoints();
        Nix.Features.LocalAuth.LocalSecurityEndpoints.MapLocalSecurityEndpoints(app);
        Nix.Features.LocalAuth.LocalPasskeyEndpoints.MapLocalPasskeySecurityEndpoints(app);
        Nix.Features.LocalAuth.LocalTotpEndpoints.MapLocalTotpSecurityEndpoints(app);
        Nix.Features.People.PeopleEndpoints.MapPeopleEndpoints(app);
        app.MapSystemVersionsEndpoints();
        app.MapUiSettingsEndpoints();
        app.MapBackupEndpoints();
        app.MapStructureEndpoints();
        app.MapRoleEndpoints();
    }

    internal static void MapCollaborationRoutes(this IEndpointRouteBuilder app)
    {
        app.MapSearchEndpoints();
        app.MapCanvasEndpoints();
        app.MapPetEndpoints();
        app.MapPetRunEndpoints();
        app.MapPetPeers();
        app.MapPetConnections();
        Nix.Features.PetWeb.PetWebEndpoints.MapPetWebEndpoints(app);
        app.MapConversationEndpoints();
        app.MapNotificationEndpoints();
        app.MapAutomationEndpoints();
    }

    internal static void MapCalendarAndQueryRoutes(this IEndpointRouteBuilder app)
    {
        Nix.Features.CalendarSync.CalendarSyncEndpoints.MapCalendarSyncEndpoints(app);
        app.MapGraphEndpoints();
        app.MapCalendarEndpoints();
        app.MapCalendarFeedEndpoints();
        app.MapRecurrenceEndpoints();
        app.MapHabitTrackerEndpoints();
        app.MapQueryEndpoints();
        app.MapChartEndpoints();
        app.MapBookmarkEndpoints();
    }

    internal static void MapMessagingAndSkillRoutes(this IEndpointRouteBuilder app)
    {
        app.MapCommentEndpoints();
        app.MapMessageEndpoints();
        app.MapDirectMessageEndpoints();
        app.MapChatFollowUps();
        app.MapCollaboration();
        Nix.Features.Links.LinkEndpoints.MapLinkEndpoints(app);
        Nix.Features.GroupChats.GroupChatEndpoints.MapGroupChatEndpoints(app);
        Nix.Features.Skills.SkillEndpoints.MapSkillEndpoints(app);
    }

    internal static void MapAccessAndPublishingRoutes(this IEndpointRouteBuilder app)
    {
        app.MapLockEndpoints();
        app.MapWorkspaceLockEndpoints();
        app.MapPublicFormEndpoints();
        app.MapTokenEndpoints();
        app.MapTokenExchangeEndpoints();
        Nix.Features.OAuth.OAuthEndpoints.MapOAuthEndpoints(app);
        app.MapSiteEndpoints();
    }

    internal static void MapDocumentRoutes(this IEndpointRouteBuilder app)
    {
        app.MapFileVersionStateEndpoints();
        app.MapAgentPolicyEndpoints();
        app.MapItemDefaultsEndpoints();
        app.MapReferenceEndpoints();
        app.MapRecordEndpoints();
        app.MapPublicLinkEndpoints();
        app.MapPublicLinkFileEndpoints();
        app.MapAttachmentEndpoints();
    }
}
