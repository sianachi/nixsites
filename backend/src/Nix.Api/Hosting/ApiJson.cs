using Nix.Features.Admin;
using Nix.Features.Automations;
using Nix.Features.BrowserAuth;
using Nix.Features.Connections;
using Nix.Features.Conversations;
using Nix.Features.DocumentImports;
using Nix.Features.Exports;
using Nix.Features.Files;
using Nix.Features.Internal;
using Nix.Features.Notifications;
using Nix.Features.Operations;
using Nix.Features.PetPeers;
using Nix.Features.PetRuns;
using Nix.Features.Pets;
using Nix.Features.TemplateImports;
using Nix.Features.Templates;
using Nix.Serialization;

namespace Nix.Hosting;

internal static class ApiJson
{
    internal static void AddApiJson(this IServiceCollection services)
    {
        // The first generated context that recognizes a type wins. Keep the order stable and
        // clear the reflection fallback so a missing contract fails during serialization.
        // Each feature has its own context because the generator emits conflicting files for
        // attributes spread over several partial declarations of a single context.
        services.ConfigureHttpJsonOptions(options =>
        {
            options.SerializerOptions.TypeInfoResolverChain.Clear();
            options.SerializerOptions.TypeInfoResolverChain.Add(NixJsonSerializerContext.Default);
            options.SerializerOptions.TypeInfoResolverChain.Add(HealthJsonContext.Default);
            options.SerializerOptions.TypeInfoResolverChain.Add(WorkspacesJsonContext.Default);
            options.SerializerOptions.TypeInfoResolverChain.Add(ItemsJsonContext.Default);
            options.SerializerOptions.TypeInfoResolverChain.Add(MeJsonContext.Default);
            options.SerializerOptions.TypeInfoResolverChain.Add(AdminJsonContext.Default);
            options.SerializerOptions.TypeInfoResolverChain.Add(StructureJsonContext.Default);
            options.SerializerOptions.TypeInfoResolverChain.Add(RolesJsonContext.Default);
            options.SerializerOptions.TypeInfoResolverChain.Add(InternalJsonContext.Default);
            options.SerializerOptions.TypeInfoResolverChain.Add(SearchJsonContext.Default);
            options.SerializerOptions.TypeInfoResolverChain.Add(CanvasJsonContext.Default);
            options.SerializerOptions.TypeInfoResolverChain.Add(PetJsonContext.Default);
            options.SerializerOptions.TypeInfoResolverChain.Add(PetRunJsonContext.Default);
            options.SerializerOptions.TypeInfoResolverChain.Add(PetPlanJsonContext.Default);
            options.SerializerOptions.TypeInfoResolverChain.Add(PetPlanSharingJson.Default);
            options.SerializerOptions.TypeInfoResolverChain.Add(PetPlanDispatchJsonContext.Default);
            options.SerializerOptions.TypeInfoResolverChain.Add(PetPeerJsonContext.Default);
            options.SerializerOptions.TypeInfoResolverChain.Add(Nix.Features.PetWeb.PetWebJsonContext.Default);
            options.SerializerOptions.TypeInfoResolverChain.Add(ConnectorJsonContext.Default);
            options.SerializerOptions.TypeInfoResolverChain.Add(ConversationJsonContext.Default);
            options.SerializerOptions.TypeInfoResolverChain.Add(NotificationsJsonContext.Default);
            options.SerializerOptions.TypeInfoResolverChain.Add(AutomationJsonContext.Default);
            options.SerializerOptions.TypeInfoResolverChain.Add(Nix.Features.CalendarSync.CalendarSyncJsonContext.Default);
            options.SerializerOptions.TypeInfoResolverChain.Add(GraphJsonContext.Default);
            options.SerializerOptions.TypeInfoResolverChain.Add(CalendarJsonContext.Default);
            options.SerializerOptions.TypeInfoResolverChain.Add(RecurrenceJsonContext.Default);
            options.SerializerOptions.TypeInfoResolverChain.Add(HabitsJsonContext.Default);
            options.SerializerOptions.TypeInfoResolverChain.Add(QueryJsonContext.Default);
            options.SerializerOptions.TypeInfoResolverChain.Add(ChartJsonContext.Default);
            options.SerializerOptions.TypeInfoResolverChain.Add(BookmarkJsonContext.Default);
            options.SerializerOptions.TypeInfoResolverChain.Add(CommentsJsonContext.Default);
            options.SerializerOptions.TypeInfoResolverChain.Add(Nix.Features.Messages.MessageJson.Default);
            options.SerializerOptions.TypeInfoResolverChain.Add(Nix.Features.Links.LinkJson.Default);
            options.SerializerOptions.TypeInfoResolverChain.Add(Nix.Features.GroupChats.GroupChatJson.Default);
            options.SerializerOptions.TypeInfoResolverChain.Add(Nix.Features.Skills.SkillJson.Default);
            options.SerializerOptions.TypeInfoResolverChain.Add(LockJsonContext.Default);
            options.SerializerOptions.TypeInfoResolverChain.Add(WorkspaceLockJsonContext.Default);
            options.SerializerOptions.TypeInfoResolverChain.Add(TemplateJsonContext.Default);
            options.SerializerOptions.TypeInfoResolverChain.Add(TemplateFileTransfersJsonContext.Default);
            options.SerializerOptions.TypeInfoResolverChain.Add(TemplateImportsJsonContext.Default);
            options.SerializerOptions.TypeInfoResolverChain.Add(TokensJsonContext.Default);
            options.SerializerOptions.TypeInfoResolverChain.Add(BrowserAuthJsonContext.Default);
            options.SerializerOptions.TypeInfoResolverChain.Add(Nix.Features.OAuth.OAuthJsonContext.Default);
            options.SerializerOptions.TypeInfoResolverChain.Add(Nix.Features.LocalAuth.LocalAuthJsonContext.Default);
            options.SerializerOptions.TypeInfoResolverChain.Add(Nix.Features.People.PeopleJsonContext.Default);
            options.SerializerOptions.TypeInfoResolverChain.Add(Nix.Features.LocalAuth.LocalTotpJsonContext.Default);
            options.SerializerOptions.TypeInfoResolverChain.Add(Nix.Features.LocalAuth.LocalPasskeyJsonContext.Default);
            options.SerializerOptions.TypeInfoResolverChain.Add(FilesJsonContext.Default);
            options.SerializerOptions.TypeInfoResolverChain.Add(OperationsJsonContext.Default);
            options.SerializerOptions.TypeInfoResolverChain.Add(DocumentImportsJsonContext.Default);
            options.SerializerOptions.TypeInfoResolverChain.Add(ExportsJsonContext.Default);
            options.SerializerOptions.TypeInfoResolverChain.Add(Nix.Features.Sites.SitesJsonContext.Default);
            options.SerializerOptions.TypeInfoResolverChain.Add(Nix.Features.References.ReferencesJsonContext.Default);
            options.SerializerOptions.TypeInfoResolverChain.Add(Nix.Features.Records.RecordsJsonContext.Default);
            options.SerializerOptions.TypeInfoResolverChain.Add(Nix.Features.PublicLinks.PublicLinksJsonContext.Default);
            options.SerializerOptions.TypeInfoResolverChain.Add(Nix.Features.Attachments.AttachmentsJsonContext.Default);
        });
    }
}
