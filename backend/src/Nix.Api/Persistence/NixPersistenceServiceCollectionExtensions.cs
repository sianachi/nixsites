using System.Collections.Immutable;
using System.Text.Json.Nodes;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Nix.Abstractions;
using Nix.Abstractions.Files;
using Nix.Abstractions.Importing;
using Nix.Abstractions.PetRuns;
using Nix.Abstractions.Templates;
using Nix.Abstractions.Workers;
using Nix.Domain.Identity;
using Nix.Domain.Items;
using Nix.Domain.Primitives;
using Nix.Domain.Properties;
using Nix.Domain.Templates;
using Nix.Domain.Views;
using Nix.Features.Admin;
using Nix.Features.Bookmarks;
using Nix.Features.BrowserAuth;
using Nix.Features.Calendar;
using Nix.Features.Canvas;
using Nix.Features.Charts;
using Nix.Features.Comments;
using Nix.Features.Connections;
using Nix.Features.Conversations;
using Nix.Features.CurrentUser;
using Nix.Features.DocumentImports;
using Nix.Features.Exports;
using Nix.Features.Files;
using Nix.Features.Graph;
using Nix.Features.Habits;
using Nix.Features.Identity;
using Nix.Features.Internal;
using Nix.Features.Items;
using Nix.Features.Locks;
using Nix.Features.Notifications;
using Nix.Features.PetRuns;
using Nix.Features.Pets;
using Nix.Features.Properties;
using Nix.Features.Query;
using Nix.Features.Recurrence;
using Nix.Features.Search;
using Nix.Features.Sites;
using Nix.Features.TemplateImports;
using Nix.Features.Templates;
using Nix.Features.Tokens;
using Nix.Features.Views;
using Nix.Features.Workspaces;
using Nix.Messaging;
using Nix.Persistence.Admin;
using Nix.Persistence.Authorization;
using Nix.Persistence.Bookmarks;
using Nix.Persistence.Calendar;
using Nix.Persistence.Content;
using Nix.Persistence.Graph;
using Nix.Persistence.Identity;
using Nix.Persistence.Items;
using Nix.Persistence.Links;
using Nix.Persistence.Locks;
using Nix.Persistence.Notifications;
using Nix.Persistence.ObjectStorage;
using Nix.Persistence.PetRuns;
using Nix.Persistence.Pets;
using Nix.Persistence.Properties;
using Nix.Persistence.Query;
using Nix.Persistence.Receipts;
using Nix.Persistence.Recurrence;
using Nix.Persistence.Rls;
using Nix.Persistence.Search;
using Nix.Persistence.Settings;
using Nix.Persistence.Sites;
using Nix.Persistence.Sql;
using Nix.Persistence.Templates;
using Nix.Persistence.Tokens;
using Nix.Persistence.Workspaces;
using Npgsql;

namespace Nix.Persistence;

/// <summary>
/// Registers the persistence stack: the data source, the context, the row-level security session
/// interceptor, and the hand-written SQL executor.
/// </summary>
public static class NixPersistenceServiceCollectionExtensions
{
    /// <summary>
    /// Roles the application must never connect as.
    /// </summary>
    /// <remarks>
    /// <c>nix_migrator</c> holds <c>BYPASSRLS</c>. An application connected as that role would
    /// read every tenant's rows through policies that are still, technically, present and
    /// correct - so nothing would look wrong until it did. This list is checked at startup
    /// because a connection string is a deployment artefact and deployment artefacts get
    /// copy-pasted.
    /// </remarks>
    public static readonly IReadOnlyList<string> ForbiddenApplicationRoles =
        ["nix_migrator", "postgres"];

    /// <summary>
    /// Registers the persistence stack with default options.
    /// </summary>
    /// <param name="services">The service collection.</param>
    /// <param name="connectionString">A connection string for the runtime role.</param>
    /// <returns>The service collection, for chaining.</returns>
    public static IServiceCollection AddNixPersistence(this IServiceCollection services, string connectionString) =>
        services.AddNixPersistence(new NixPersistenceOptions { ConnectionString = connectionString });

    /// <summary>
    /// Registers the persistence stack.
    /// </summary>
    /// <param name="services">The service collection.</param>
    /// <param name="options">Connection and command configuration.</param>
    /// <returns>The service collection, for chaining.</returns>
    /// <remarks>
    /// <para>
    /// What this deliberately does not do is run migrations. Schema changes are a deployment step
    /// executed by <c>Nix.Migrator</c> as <c>nix_migrator</c>; see
    /// <c>Persistence.Migrations.NixMigrationRunner</c> for why startup is the wrong place.
    /// </para>
    /// <para>
    /// Lifetimes: the data source is a singleton because it owns the connection pool; the context,
    /// the session-context accessor, and the SQL executor are scoped, because a scope is a unit of
    /// work and a unit of work belongs to exactly one tenant. The context is intentionally not
    /// pooled - <c>AddDbContextPool</c> would outlive the scope that carries the tenant.
    /// </para>
    /// </remarks>
    /// <exception cref="ArgumentException">
    /// The connection string is empty, unparseable, or authenticates as a role the application
    /// must never use.
    /// </exception>
    public static IServiceCollection AddNixPersistence(
        this IServiceCollection services,
        NixPersistenceOptions options)
    {
        ArgumentNullException.ThrowIfNull(services);
        ArgumentNullException.ThrowIfNull(options);

        // TryAdd, not Add: the real host already registered its own IConfiguration before calling
        // this method, and that registration must win. A composition-root test that builds a bare
        // ServiceCollection has none, so an empty stand-in is what lets every configuration-reading
        // store (here, the notify.push gate on Nix:Push:VapidPublicKey) resolve without one - the
        // same reading a missing section gets in production: unset, so push stays unavailable.
        services.TryAddSingleton<IConfiguration>(new ConfigurationBuilder().Build());

        var connectionString = AssertRuntimeConnectionString(options.ConnectionString);

        services.AddSingleton(_ => new NpgsqlDataSourceBuilder(connectionString).Build());

        // One instance, two registrations: the writer type for whoever establishes the scope's
        // tenant, the read-only port for everyone who consumes it.
        services.AddScoped<ScopedNixSessionContextAccessor>();
        services.AddScoped<INixSessionContextAccessor>(
            static provider => provider.GetRequiredService<ScopedNixSessionContextAccessor>());

        // The scope ceiling of a token-authenticated request, set by the unit-of-work middleware
        // and read by the one handler that reports a write capability to the collaboration
        // service. Interactive sessions never set it and it stays permissive.
        services.AddScoped<AccessTokenSessionContext>();
        services.AddScoped<CredentialSessionContext>();

        services.AddScoped<RlsSessionContextInterceptor>();
        services.AddSingleton<RlsTransactionGuardInterceptor>();
        services.TryAddSingleton<IIsolatedUnitOfWork, IsolatedUnitOfWork>();

        var commandTimeoutSeconds = (int)options.CommandTimeout.TotalSeconds;
        services.AddDbContext<NixDbContext>((provider, builder) =>
        {
            if (provider.GetService<BrowserChangeCommit>() is { } pending)
            {
                builder.AddInterceptors(pending);
            }

            builder
                .UseNpgsql(
                    provider.GetRequiredService<NpgsqlDataSource>(),
                    npgsql =>
                    {
                        npgsql.CommandTimeout(commandTimeoutSeconds);

                        // No EnableRetryOnFailure. The execution strategy it installs refuses to
                        // work with user-initiated transactions, and every unit of work here is
                        // one: the session context only exists inside a transaction. Retries
                        // belong at the use-case level, where the work is known to be idempotent.
                    })
                .AddInterceptors(
                    provider.GetRequiredService<RlsSessionContextInterceptor>(),
                    provider.GetRequiredService<RlsTransactionGuardInterceptor>());
        });

        services.AddScoped<NixSqlExecutor>();
        services.AddSingleton<Nix.Persistence.Workers.WorkerDispatchStore>();
        services.AddSingleton<IWorkerDispatchStore>(provider => provider.GetRequiredService<Nix.Persistence.Workers.WorkerDispatchStore>());
        services.AddScoped<IWorkerExecutionFence, Nix.Persistence.Workers.WorkerExecutionFence>();
        services.AddScoped<Nix.Persistence.Workers.WorkerStore>();
        services.AddScoped<IWorkerJobStore>(provider => provider.GetRequiredService<Nix.Persistence.Workers.WorkerStore>());
        services.AddScoped<IFileStore, Nix.Persistence.Files.FileStore>();
        services.AddScoped<IDocumentImportStore, Nix.Persistence.Importing.DocumentImportStore>();
        services.AddSingleton<AbandonedObjectOperationStore>();
        services.AddSingleton<AbandonedObjectReaper>();
        services.AddSingleton<Microsoft.Extensions.Hosting.IHostedService>(
            provider => provider.GetRequiredService<AbandonedObjectReaper>());
        services.AddSingleton(provider => new Nix.Persistence.Embeddings.LocalEmbedder(
            Nix.Persistence.Embeddings.LocalEmbedder.DefaultDirectory,
            provider.GetService<ILogger<Nix.Persistence.Embeddings.LocalEmbedder>>()));
        services.AddSingleton<Nix.Persistence.Embeddings.ChunkEmbedder>();
        services.AddSingleton<Microsoft.Extensions.Hosting.IHostedService>(
            provider => provider.GetRequiredService<Nix.Persistence.Embeddings.ChunkEmbedder>());
        // One bounded copy of a stored object into a local file: the file indexer and the file text read share it.
        services.AddSingleton<Nix.Persistence.Embeddings.FileObjectCopy>(provider =>
        {
            var options = provider.GetRequiredService<Nix.Persistence.ObjectStorage.ObjectStorageOptions>();
            var signer = provider.GetRequiredService<Nix.Persistence.ObjectStorage.ObjectCapabilitySigner>();
            var transfer = new Nix.Workers.Transfer.ObjectTransfer(
                new HttpClient(ObjectStorageServiceCollectionExtensions.TransferHandler(options)) { Timeout = TimeSpan.FromMinutes(2) }, options.TransferOrigins);
            return async (key, maxBytes, path, cancellationToken) =>
            {
                var download = await transfer.DownloadAsync(signer.Get(key).Url, maxBytes, cancellationToken).ConfigureAwait(false);
                await using (download.ConfigureAwait(false))
                {
                    var file = File.Create(path);
                    await using (file.ConfigureAwait(false))
                    {
                        await download.Body.CopyToAsync(file, cancellationToken).ConfigureAwait(false);
                    }
                }
            };
        });
        services.AddSingleton<Nix.Persistence.Embeddings.FileChunker>(provider =>
            new Nix.Persistence.Embeddings.FileChunker(
                provider.GetRequiredService<Npgsql.NpgsqlDataSource>(),
                !provider.GetRequiredService<Nix.Persistence.ObjectStorage.ObjectCapabilitySigner>().IsConfigured
                    ? null
                    : provider.GetRequiredService<Nix.Persistence.Embeddings.FileObjectCopy>(),
                provider.GetRequiredService<TimeProvider>(),
                provider.GetService<ILogger<Nix.Persistence.Embeddings.FileChunker>>()));
        services.AddSingleton<Microsoft.Extensions.Hosting.IHostedService>(
            provider => provider.GetRequiredService<Nix.Persistence.Embeddings.FileChunker>());

        // Scoped, like everything else here: a store reads the scope's tenant and shares the
        // context's transaction, so it belongs to one unit of work and one tenant.
        services.AddScoped<IItemTree, ItemTree>();
        services.AddScoped<IVisibleItems, Nix.Features.Items.VisibleItems>();
        services.AddScoped<AdvisoryLocks>();
        services.AddScoped<IHabitLock>(provider => provider.GetRequiredService<AdvisoryLocks>());
        services.AddScoped<ICommandHandler<SetHabitSettings, HabitTrackerResponse>, HabitTrackerHandler>();
        services.AddScoped<Nix.Persistence.Items.HabitReadStore>();
        services.AddScoped<IQueryHandler<GetHabitTrackers, Result<HabitTrackersResponse>>, GetHabitTrackersHandler>();
        services.AddScoped<IQueryHandler<ReadHabitTracker, Result<HabitTrackerResponse>>, HabitTrackerHandler>();
        services.AddScoped<ICommandHandler<SetHabitCheckIn, HabitCheckInResponse>, HabitTrackerHandler>();
        services.AddScoped<ICommandHandler<UndoHabitCheckIn, ItemId>, HabitTrackerHandler>();
        services.AddScoped<ICommandHandler<SetHabitStatus, HabitStatusResponse>, HabitTrackerHandler>();
        services.AddScoped<IStructuralLock>(provider => provider.GetRequiredService<AdvisoryLocks>());
        services.AddScoped<IIdentityDirectory, IdentityDirectory>();
        services.AddScoped<IBrowserSessions, BrowserSessionStore>();
        services.AddScoped<ICliLoginSessions, CliLoginSessionStore>();
        services.AddScoped<IOAuthCodes, OAuthCodeStore>();
        services.AddScoped<Nix.Persistence.Calendar.CalendarFeedStore>();
        services.AddScoped<ILocalAccounts, LocalAccountStore>();
        services.AddScoped<ILocalCredentials, LocalCredentialStore>();
        services.AddScoped<LocalAccountLinkStore>();
        services.AddScoped<ILocalAccountLinks>(provider => provider.GetRequiredService<LocalAccountLinkStore>());
        services.AddScoped<ILocalChallenges>(provider => provider.GetRequiredService<LocalAccountLinkStore>());
        services.AddScoped<PersonalWorkspaceProvisioner>();
        services.AddScoped<IPersonalWorkspaceProvisioner>(provider => provider.GetRequiredService<PersonalWorkspaceProvisioner>());
        services.AddScoped<IPrincipalDirectory, PrincipalDirectory>();

        // Scoped because it memoises resolutions for the unit of work: a listing that renders
        // twenty items under one parent resolves one schema rather than twenty.
        services.AddScoped<ISchemaResolver, SchemaResolver>();

        // Scoped like the stores, and stateless: it holds no answers between calls because a fold
        // is over rows this same unit of work may be changing - the argument SchemaResolver makes
        // for not memoising, arriving at the same conclusion from the other direction.
        services.AddScoped<IChildAggregates, ChildAggregateReader>();

        // The one authorization code path. Scoped like the stores, and for a stronger reason: it
        // memoises answers for the lifetime of the unit of work, and a unit of work is one request
        // acting as one principal in one tenant.
        services.AddScoped<IPermissionResolver, WorkspaceMembershipResolver>();
        services.AddScoped<IWorkspaceReadValidation>(
            static provider => (WorkspaceMembershipResolver)provider.GetRequiredService<IPermissionResolver>());

        // The same instance, for the few callers that must work while a workspace is closed to
        // the caller by its password: lock management and the workspace list.
        services.AddScoped<IWorkspaceMembershipIgnoringLock>(
            static provider => (WorkspaceMembershipResolver)provider.GetRequiredService<IPermissionResolver>());
        services.AddScoped<IWorkspaceLocks, Nix.Persistence.Locks.WorkspaceLockStore>();

        // The two readers over the derived tables. Scoped like the stores: both borrow the unit of
        // work's connection so their statements run inside the transaction that published the RLS
        // session context.
        services.AddScoped<ItemSearch>();
        services.AddScoped<IItemSearch>(provider => provider.GetRequiredService<ItemSearch>());
        services.AddScoped<IItemLinks, ItemLinks>();
        services.AddScoped<ICanvasLibraryStore, CanvasLibraryStore>();
        services.AddScoped<ConversationService>();
        services.AddScoped<ConversationRunner>();
        services.AddScoped<Nix.Features.Messages.MessagePetRunner>();
        services.AddScoped<Nix.Persistence.Content.MessagePetTurnStore>();
        services.AddScoped<Nix.Persistence.Content.MessageAgentStore>();
        services.AddScoped<Nix.Features.Pets.PetUsageService>();
        services.AddScoped<ICommandHandler<CreateConversation, ConversationResponse>, ConversationHandlers>();
        services.AddScoped<ICommandHandler<ConfigureConversation, ConversationResponse>, ConversationHandlers>();
        services.AddScoped<IQueryHandler<GetConversation, Result<ConversationResponse>>, ConversationHandlers>();
        services.AddScoped<IQueryHandler<GetConversationMessages, Result<ConversationMessagesResponse>>, ConversationHandlers>();
        services.AddScoped<ICommandHandler<SendConversation, ConversationResponse>, ConversationHandlers>();
        services.AddScoped<ICommandHandler<CancelConversation, ConversationResponse>, ConversationHandlers>();
        services.AddScoped<ICommandHandler<ChangeConversationSources, ConversationResponse>, ConversationHandlers>();
        services.AddScoped<IPetPreferencesStore, PetPreferencesStore>();
        services.AddScoped<IPetUsageStore, PetUsageStore>();
        services.AddScoped<IQueryHandler<GetPetSettings, PetSettingsResponse>, GetPetSettingsHandler>();
        services.AddScoped<ICommandHandler<SavePetSettings, PetSettingsResponse>, SavePetSettingsHandler>();
        services.AddScoped<IPetProviderCredentialStore, PetProviderCredentialStore>();
        services.TryAddSingleton<PetProviderKeyProtector>();
        services.AddScoped<IQueryHandler<ListPetProviderKeys, PetProvidersResponse>, ListPetProviderKeysHandler>();
        services.AddScoped<ICommandHandler<SavePetProviderKey, PetProviderKeyResponse>, SavePetProviderKeyHandler>();
        services.AddScoped<ICommandHandler<RemovePetProviderKey, bool>, RemovePetProviderKeyHandler>();
        services.AddScoped<IPrincipalPreferencesStore, PrincipalPreferencesStore>();
        services.AddSingleton<IBackupRunStore, BackupRunStore>();
        services.AddScoped<IQueryHandler<ListBackupRuns, Result<BackupRunListResponse>>, ListBackupRunsHandler>();
        services.AddScoped<IPrincipalUiSettingsStore, PrincipalUiSettingsStore>();
        services.AddScoped<IQueryHandler<GetUiSettings, UiSettingsResponse>, GetUiSettingsHandler>();
        services.AddScoped<ICommandHandler<PatchUiSettings, UiSettingsResponse>, PatchUiSettingsHandler>();
        services.AddScoped<IWorkspaceArrangementStore, WorkspaceArrangementStore>();
        services.AddScoped<IOperationReceiptStore, OperationReceiptStore>();
        services.AddScoped<IRecordKeyStore, Nix.Persistence.Records.RecordKeyStore>();
        services.AddScoped<Nix.Features.Records.RecordKeys>();
        services.AddScoped<Nix.Features.Records.RecordService>();
        services.AddScoped<IQueryHandler<GetWorkspaceArrangement, WorkspaceArrangementResponse>, GetWorkspaceArrangementHandler>();
        services.AddScoped<ICommandHandler<SaveWorkspaceArrangement, WorkspaceArrangementResponse>, SaveWorkspaceArrangementHandler>();
        services.AddScoped<IQueryHandler<GetPreferences, PrincipalPreferencesResponse>, GetPreferencesHandler>();
        services.AddScoped<ICommandHandler<SavePreferences, PrincipalPreferencesResponse>, SavePreferencesHandler>();
        services.AddScoped<NotificationStore>();
        services.AddScoped<INotificationStore>(provider => provider.GetRequiredService<NotificationStore>());
        services.AddScoped<INotificationWriter>(provider => provider.GetRequiredService<NotificationStore>());
        services.AddScoped<IQueryHandler<GetNotifications, NotificationsPageResponse>, GetNotificationsHandler>();
        services.AddScoped<IQueryHandler<WatchNotifications, NotificationsPageResponse>, WatchNotificationsHandler>();
        services.AddScoped<IQueryHandler<ReadChangeRevisions, ChangeRevisions>, ReadChangeRevisionsHandler>();
        services.AddScoped<ICommandHandler<MarkNotificationRead, NotificationReadResponse>, MarkNotificationReadHandler>();
        services.AddScoped<ICommandHandler<SnoozeNotification, NotificationReadResponse>, SnoozeNotificationHandler>();
        services.AddScoped<ICommandHandler<MarkAllNotificationsRead, NotificationReadResponse>, MarkAllNotificationsReadHandler>();
        services.AddScoped<IPushSubscriptionStore, PushSubscriptionStore>();
        services.AddScoped<ICommandHandler<AddPushSubscription, PushSubscriptionDto>, AddPushSubscriptionHandler>();
        services.AddScoped<ICommandHandler<RemovePushSubscription, bool>, RemovePushSubscriptionHandler>();

        // The scheduler (ADR-0051 section 1). The lease store calls the cross-tenant SECURITY
        // DEFINER functions directly against the pool, exactly like AbandonedObjectOperationStore;
        // the plain store is RLS-scoped and used only inside a session already scoped to the
        // trigger's own tenant and principal.
        services.AddSingleton<Nix.Persistence.Scheduling.ScheduledTriggerLeaseStore>();
        services.AddSingleton<Nix.Abstractions.Scheduling.IScheduledTriggerLeaseStore>(
            provider => provider.GetRequiredService<Nix.Persistence.Scheduling.ScheduledTriggerLeaseStore>());
        services.AddScoped<Nix.Abstractions.Scheduling.IScheduledTriggerStore, Nix.Persistence.Scheduling.ScheduledTriggerStore>();
        services.AddSingleton<Nix.Abstractions.Scheduling.IRetentionStore, Nix.Persistence.Scheduling.RetentionStore>();

        // The three reminder sources (ADR-0051 section 4, lane B1). The candidate finder crosses
        // every tenant, exactly like the lease store above; the mute checker is ordinary RLS-scoped
        // reads inside the session already scoped to a trigger's recipient at fire time.
        services.AddSingleton<Nix.Persistence.Scheduling.ReminderCandidateFinder>();
        services.AddSingleton<Nix.Abstractions.Scheduling.IReminderCandidateFinder>(
            provider => provider.GetRequiredService<Nix.Persistence.Scheduling.ReminderCandidateFinder>());
        services.AddScoped<Nix.Persistence.Scheduling.MutedContainerChecker>();
        services.AddScoped<Nix.Abstractions.Scheduling.IPrincipalStatusChecker, Nix.Persistence.Scheduling.PrincipalStatusChecker>();
        services.AddScoped<Nix.Abstractions.Scheduling.ITriggerSource, Nix.Persistence.Scheduling.ExplicitReminderSource>();
        services.AddScoped<Nix.Abstractions.Scheduling.ITriggerSource, Nix.Persistence.Scheduling.ExpirySource>();
        services.AddScoped<Nix.Abstractions.Scheduling.ITriggerSource, Nix.Persistence.Scheduling.DueTaskReminderSource>();
        services.AddScoped<Nix.Abstractions.Scheduling.ITriggerSource, Nix.Persistence.Scheduling.HabitReminderSource>();

        // Automations (ADR-0051 section 6, lane C1). The finder crosses every tenant like the
        // reminder finder; everything else is scoped and runs under the rule owner's session - a
        // request's, or the dispatcher's per-trigger one.
        services.AddSingleton<Nix.Persistence.Automations.AutomationCandidateFinder>();
        services.AddSingleton<Nix.Abstractions.Automations.IAutomationCandidateFinder>(
            provider => provider.GetRequiredService<Nix.Persistence.Automations.AutomationCandidateFinder>());
        services.AddScoped<Nix.Abstractions.Automations.IAutomationRuleStore, Nix.Persistence.Automations.AutomationRuleStore>();
        services.AddScoped<Nix.Abstractions.Automations.IAutomationRunStore, Nix.Persistence.Automations.AutomationRunStore>();
        services.AddScoped<Nix.Abstractions.Automations.IAutomationActionScope, Nix.Persistence.Automations.AutomationActionScope>();
        services.AddScoped<Nix.Features.Automations.AutomationExecutor>();
        services.AddScoped<Nix.Features.Automations.PlannedAutomationRules>();
        services.AddScoped<Nix.Features.Automations.AutomationRuleSupport>();
        services.AddScoped<Nix.Abstractions.Scheduling.ITriggerSource, Nix.Features.Automations.AutomationScheduleSource>();
        services.AddScoped<Nix.Abstractions.Scheduling.ITriggerSource, Nix.Features.Automations.AutomationDateSource>();
        services.AddScoped<Nix.Abstractions.Scheduling.ITriggerSource, Nix.Features.Automations.AutomationPropertySource>();
        services.AddScoped<ICommandHandler<Nix.Features.Automations.ListAutomations, Nix.Features.Automations.AutomationListResponse>, Nix.Features.Automations.ListAutomationsHandler>();
        services.AddScoped<ICommandHandler<Nix.Features.Automations.CreateAutomation, Nix.Features.Automations.AutomationRuleResponse>, Nix.Features.Automations.CreateAutomationHandler>();
        services.AddScoped<ICommandHandler<Nix.Features.Automations.GetAutomation, Nix.Features.Automations.AutomationRuleResponse>, Nix.Features.Automations.GetAutomationHandler>();
        services.AddScoped<ICommandHandler<Nix.Features.Automations.UpdateAutomation, Nix.Features.Automations.AutomationRuleResponse>, Nix.Features.Automations.UpdateAutomationHandler>();
        services.AddScoped<ICommandHandler<Nix.Features.Automations.DeleteAutomation, bool>, Nix.Features.Automations.DeleteAutomationHandler>();
        services.AddScoped<ICommandHandler<Nix.Features.Automations.ListAutomationRuns, Nix.Features.Automations.AutomationRunsPageResponse>, Nix.Features.Automations.ListAutomationRunsHandler>();
        services.AddScoped<ICommandHandler<Nix.Features.Automations.RunAutomation, Nix.Features.Automations.AutomationRunResponse>, Nix.Features.Automations.RunAutomationHandler>();
        services.AddScoped<ICommandHandler<Nix.Features.Automations.RunPetFollowUps, bool>, Nix.Features.Automations.RunPetFollowUpsHandler>();
        services.AddScoped<ICommandHandler<Nix.Features.Automations.TestAutomation, Nix.Features.Automations.AutomationTestResponse>, Nix.Features.Automations.TestAutomationHandler>();

        // Two-way calendar sync (ADR-0052, lane D2): the owner-private store, the planned and
        // dirty trigger sources, the worker-execution engine and the connect/link handlers.
        Nix.Features.CalendarSync.CalendarSyncServiceCollectionExtensions.AddNixCalendarSync(services);

        if (options.SchedulingEnabled)
        {
            services.AddSingleton<Nix.Persistence.Scheduling.ScheduleDispatcher>();
            services.AddSingleton<Microsoft.Extensions.Hosting.IHostedService>(
                provider => provider.GetRequiredService<Nix.Persistence.Scheduling.ScheduleDispatcher>());
            services.AddSingleton<Nix.Persistence.Scheduling.TriggerPlanner>();
            services.AddSingleton<Microsoft.Extensions.Hosting.IHostedService>(
                provider => provider.GetRequiredService<Nix.Persistence.Scheduling.TriggerPlanner>());
        }
        services.AddScoped<IWorkspaceGraph, WorkspaceGraphReader>();
        services.AddScoped<IItemGraph>(provider => (WorkspaceGraphReader)provider.GetRequiredService<IWorkspaceGraph>());
        services.AddScoped<IWorkspaceCalendar, WorkspaceCalendarReader>();
        services.AddScoped<IRecurrenceCandidates, RecurrenceCandidateReader>();
        services.AddScoped<IRecurrenceStore, RecurrenceStore>();
        services.AddScoped<IItemQuery, ItemQueryReader>();
        services.AddScoped<IChatList, ChatListReader>();
        services.AddScoped<IQueryHandler<ListChats, Result<ChatListResponse>>, ListChatsHandler>();
        services.AddScoped<IBookmarkShelf, BookmarkShelfStore>();
        services.AddScoped<IItemLocks, ItemLockStore>();
        services.AddScoped<IItemProtections, Nix.Persistence.Items.ItemProtectionStore>();
        services.AddScoped<IItemReferenceStore, Nix.Persistence.References.ItemReferenceStore>();
        services.AddScoped<ICommandHandler<Nix.Features.References.AddReference, Nix.Features.References.ItemReferenceResponse>, Nix.Features.References.ReferenceHandler>();
        services.AddScoped<ICommandHandler<Nix.Features.References.RemoveReference, Guid>, Nix.Features.References.ReferenceHandler>();
        services.AddScoped<IQueryHandler<Nix.Features.References.ListReferences, Result<Nix.Features.References.ReferencePage<Nix.Features.References.ItemReferenceResponse>>>, Nix.Features.References.ReferenceHandler>();
        services.AddScoped<IQueryHandler<Nix.Features.References.ListReferencedBy, Result<Nix.Features.References.ReferencePage<Nix.Features.References.ItemReferencedByResponse>>>, Nix.Features.References.ReferenceHandler>();

        // One per process: the backoff it keeps and the derivation ceiling it enforces are only
        // meaningful if every request shares them.
        services.TryAddSingleton(static provider =>
            new LockPasswordGuard(provider.GetRequiredService<TimeProvider>()));
        services.AddScoped<IPublicFormStore, PublicFormStore>();
        services.AddSingleton<Nix.Features.PublicLinks.PublicLinkTokenService>();
        services.AddScoped<Nix.Persistence.PublicLinks.PublicLinkStore>();
        services.AddScoped<IPublicLinkStore>(static provider => provider.GetRequiredService<Nix.Persistence.PublicLinks.PublicLinkStore>());
        services.AddScoped<IPublicLinkResolver>(static provider => provider.GetRequiredService<Nix.Persistence.PublicLinks.PublicLinkStore>());
        services.AddScoped<IPublicLinkLifecycle>(static provider => provider.GetRequiredService<Nix.Persistence.PublicLinks.PublicLinkStore>());
        services.AddScoped<IPublicFileVersions, Nix.Persistence.PublicLinks.PublicFileVersions>();
        services.AddScoped<IExportSources, Nix.Persistence.Exports.ExportSources>();
        services.AddScoped<IPersonalAccessTokens, PersonalAccessTokenStore>();
        services.AddScoped<IPetRunStore, PetRunStore>();
        services.AddScoped<Nix.Abstractions.PetPeers.IPetPeerStore, Nix.Persistence.PetPeers.PetPeerStore>();
        services.AddPetConnections();
        services.AddPetRuns();
        services.AddScoped<WorkspaceAdministrationStore>();
        services.AddScoped<Nix.Abstractions.Scheduling.ITriggerSource, Nix.Features.Workspaces.InvitationNoticeSource>();
        services.AddScoped<INoteComments, Nix.Persistence.Comments.NoteCommentStore>();
        services.AddScoped<Nix.Abstractions.Scheduling.ITriggerSource, Nix.Features.Comments.CommentNoticeSource>();
        services.AddScoped<Nix.Abstractions.Scheduling.ITriggerSource, Nix.Features.Messages.MessageNoticeSource>();
        services.AddScoped<ISkillStore, Nix.Persistence.Skills.SkillStore>();
        services.AddScoped<ILinkTargets, Nix.Persistence.Links.LinkTargets>();
        services.AddScoped<Nix.Features.Skills.PetSkillService>();
        services.AddScoped<Nix.Features.Skills.SkillContext>();
        services.AddScoped<Nix.Features.Links.LinkHandler>();
        services.AddScoped<ICommandHandler<Nix.Features.Links.CreateLink, Item>>(sp => sp.GetRequiredService<Nix.Features.Links.LinkHandler>());
        services.AddScoped<Nix.Features.GroupChats.GroupChatHandler>();
        services.AddScoped<ICommandHandler<Nix.Features.GroupChats.CreateGroupChat, Item>>(sp => sp.GetRequiredService<Nix.Features.GroupChats.GroupChatHandler>());
        services.AddScoped<ICommandHandler<Nix.Features.GroupChats.UpdateGroupChat, Item>>(sp => sp.GetRequiredService<Nix.Features.GroupChats.GroupChatHandler>());
        services.AddScoped<IQueryHandler<Nix.Features.Links.ResolveLink, Result<Nix.Features.Links.LinkResolution>>>(sp => sp.GetRequiredService<Nix.Features.Links.LinkHandler>());
        services.AddScoped<Nix.Persistence.Items.NavigationTree>();
        services.AddScoped<IQueryHandler<Nix.Features.Messages.GetMessageThread, Result<Nix.Features.Messages.MessageThreadResponse>>,
            Nix.Features.Messages.GetMessageThreadHandler>();
        services.AddScoped<Nix.Features.Messages.MessageHandler>();
        services.AddScoped<ICommandHandler<Nix.Features.Messages.PostMessage, Nix.Features.Messages.PostedMessage>>(sp => sp.GetRequiredService<Nix.Features.Messages.MessageHandler>());
        services.AddScoped<IQueryHandler<Nix.Features.Messages.GetMessageDirectory, Result<Nix.Features.Messages.MessageDirectoryResponse>>>(sp => sp.GetRequiredService<Nix.Features.Messages.MessageHandler>());
        services.AddScoped<CommentHandler>();
        services.AddScoped<ICommandHandler<AddComment, CommentThreadDto>, CommentHandler>();
        services.AddScoped<ICommandHandler<ReplyComment, CommentThreadDto>, CommentHandler>();
        services.AddScoped<ICommandHandler<EditComment, CommentThreadDto>, CommentHandler>();
        services.AddScoped<ICommandHandler<SetCommentAnchor, CommentThreadDto>, CommentHandler>();
        services.AddScoped<ICommandHandler<SetCommentResolved, CommentThreadDto>, CommentHandler>();
        services.AddScoped<ICommandHandler<DeleteComment, Guid>, CommentHandler>();
        services.AddScoped<IQueryHandler<ListComments, Result<CommentsResponse>>, CommentHandler>();
        services.AddScoped<IQueryHandler<WatchComments, Result<CommentsResponse>>, CommentHandler>();
        services.AddScoped<WorkspacePrincipalDirectoryStore>();
        services.AddSingleton<TemplateDefinitionValidator>();
        services.AddSingleton<TemplateMergePlanner>();
        services.AddScoped<TemplateStore>();
        services.AddScoped<ITemplateCatalogStore>(provider => provider.GetRequiredService<TemplateStore>());
        services.AddScoped<ITemplateDraftStore>(provider => provider.GetRequiredService<TemplateStore>());
        services.AddScoped<ITemplateStagingStore>(provider => provider.GetRequiredService<TemplateStore>());
        services.AddScoped<ITemplateApplicationStore>(provider => provider.GetRequiredService<TemplateStore>());
        services.AddScoped<ITemplateManagedStore>(provider => provider.GetRequiredService<TemplateStore>());
        services.AddScoped<ITemplateAuthorizationStore>(provider => provider.GetRequiredService<TemplateStore>());
        services.AddScoped<ITemplateFileTransferStore>(provider => provider.GetRequiredService<TemplateStore>());

        // The use cases below take a clock, so this registration owes them one. TryAdd rather than
        // Add: a host that wants a controllable clock registers its own first and keeps it, while a
        // host that registers nothing still gets a working graph instead of a resolution failure at
        // the first request that creates something.
        services.TryAddSingleton(TimeProvider.System);

        // The dispatcher resolves handlers from the scope it is given, so it is scoped like
        // everything else here: one unit of work, one tenant.
        services.AddScoped<NixDispatcher>();

        // Handlers are scoped for the same reason as the stores they call: one unit of work, one
        // tenant.
        //
        // Registered one line at a time, by hand, with no assembly scanning. Scanning would find
        // these by reflection at startup and hide a missing registration until the first request
        // that needed it; written out, the list is greppable, trims cleanly, and the composition
        // test can walk it. The cost is that adding a handler means remembering this file - which
        // is what CompositionRootTests exists to catch.
        services.AddScoped<ICommandHandler<CreateItem, Item>, CreateItemHandler>();
        services.AddScoped<ICommandHandler<ProvisionPersonalWorkspace, AuthenticatedPrincipal>, ProvisionPersonalWorkspaceHandler>();
        services.AddScoped<ICommandHandler<CompleteBrowserSignIn, CompletedBrowserSignIn>, CompleteBrowserSignInHandler>();
        services.AddScoped<ICommandHandler<CreateStructuredItem, Item>, CreateStructuredItemHandler>();
        services.AddScoped<ICommandHandler<AppendViewSetup, Item>, AppendViewSetupHandler>();
        services.AddScoped<ICommandHandler<ReplaceViewSetup, Item>, ReplaceViewSetupHandler>();
        services.AddScoped<ICommandHandler<DeleteItem, ItemId>, DeleteItemHandler>();
        services.AddScoped<ICommandHandler<RenameItem, Item>, RenameItemHandler>();
        services.AddScoped<ICommandHandler<SetItemProtection, Item>, SetItemProtectionHandler>();
        services.AddScoped<ICommandHandler<SetItemSettings, Item>, SetItemSettingsHandler>();
        services.AddScoped<ICommandHandler<MoveItem, Item>, MoveItemHandler>();
        services.AddScoped<IQueryHandler<ListItemMoveWorkspaces, Result<ItemMoveWorkspacePage>>, ListItemMoveWorkspacesHandler>();
        services.AddScoped<ICommandHandler<RestoreItem, Item>, RestoreItemHandler>();
        services.AddScoped<IQueryHandler<GetItem, Result<Item>>, GetItemHandler>();
        services.AddScoped<Nix.Persistence.Items.HiddenTitleStore>();
        services.AddScoped<IQueryHandler<GetHiddenItemTitles, Result<HiddenItemTitlesResponse>>, GetHiddenItemTitlesHandler>();
        services.AddScoped<IQueryHandler<GetItemPath, Result<ItemPathResponse>>, GetItemPathHandler>();
        services.AddScoped<IQueryHandler<GetItemOpen, Result<ItemOpenResponse>>, GetItemOpenHandler>();
        services.AddHttpClient<ItemBodyClient>(static client =>
        {
            client.Timeout = TimeSpan.FromSeconds(30);
        }).ConfigurePrimaryHttpMessageHandler(static () => new HttpClientHandler
        {
            AllowAutoRedirect = false,
        });
        services.AddHttpClient<IExportRevisionNamer, ExportRevisionNamer>(static client =>
        {
            client.Timeout = TimeSpan.FromSeconds(30);
        }).ConfigurePrimaryHttpMessageHandler(static () => new HttpClientHandler
        {
            AllowAutoRedirect = false,
        });
        services.AddScoped<IQueryHandler<ReadItemBody, Result<ItemBodyResponse>>, ItemBodyHandlers>();
        services.AddScoped<ICommandHandler<WriteItemBody, ItemBodyWriteResponse>, ItemBodyHandlers>();
        services.AddScoped<IQueryHandler<ListItems, Result<IReadOnlyList<Item>>>, ListItemsHandler>();
        services.AddScoped<IQueryHandler<ListTrash, Result<IReadOnlyList<Item>>>, ListTrashHandler>();
        services.AddScoped<ICommandHandler<PurgeItem, ItemId>, PurgeItemHandler>();
        services.AddScoped<IQueryHandler<ItemsWithChildren, IReadOnlySet<ItemId>>, ItemsWithChildrenHandler>();

        services.AddFileHandlers();
        services.AddDocumentImportHandlers();
        services.AddTemplateImportHandlers();
        services.AddExportHandlers();

        services.AddScoped<IQueryHandler<GetEffectiveSchema, Result<EffectiveSchema>>, GetEffectiveSchemaHandler>();
        services.AddScoped<ICommandHandler<SetItemSchema, PropertySchema>, SetItemSchemaHandler>();
        services.AddScoped<ICommandHandler<ChangeItemStructure, StructureChangeResponse>, ChangeItemStructureHandler>();
        services.AddScoped<ICommandHandler<SetItemProperties, Item>, SetItemPropertiesHandler>();
        services.AddScoped<IQueryHandler<ItemRollups, IReadOnlyDictionary<ItemId, JsonObject>>, ItemRollupsHandler>();
        services.AddScoped<IQueryHandler<RunItemChart, Result<ItemChart>>, RunItemChartHandler>();

        services.AddScoped<IQueryHandler<GetContainerViews, Result<ContainerViewSet>>, GetContainerViewsHandler>();
        services.AddScoped<ICommandHandler<SetContainerViews, ImmutableArray<ViewDefinition>>, SetContainerViewsHandler>();

        services.AddScoped<IQueryHandler<GetCurrentPrincipal, Result<CurrentPrincipal>>, GetCurrentPrincipalHandler>();
        services.AddScoped<CurrentPrincipalProjection>();
        services.AddScoped<IQueryHandler<GetAppBootstrap, Result<AppBootstrapResponse>>, GetAppBootstrapHandler>();

        services.AddScoped<IQueryHandler<GetItemAuthorization, Result<ItemAuthorization>>, GetItemAuthorizationHandler>();
        services.AddScoped<ICommandHandler<TouchItem, ItemId>, TouchItemHandler>();

        services.AddScoped<IQueryHandler<SearchItems, Result<SearchResults>>, SearchItemsHandler>();
        services.AddScoped<IQueryHandler<ResolveReferences, Result<ResolvedReferences>>, ResolveReferencesHandler>();
        services.AddScoped<IQueryHandler<GetBacklinks, Result<BacklinkResults>>, GetBacklinksHandler>();
        services.AddScoped<IAttachmentStore, Nix.Persistence.Attachments.AttachmentStore>();
        services.AddScoped<IQueryHandler<Nix.Features.Attachments.ListAttachments, Result<Nix.Features.Attachments.AttachmentPage>>, Nix.Features.Attachments.ListAttachmentsHandler>();
        services.AddScoped<IQueryHandler<GetPassages, Result<IReadOnlyList<NotePassage>>>, GetPassagesHandler>();
        services.AddScoped<IQueryHandler<SearchPassages, Result<IReadOnlyList<NotePassage>>>, SearchPassagesHandler>();
        services.AddScoped<IQueryHandler<GetRelatedItems, Result<RelatedItemResults>>, GetRelatedItemsHandler>();
        services.AddScoped<IQueryHandler<FindMentions, Result<MentionResults>>, FindMentionsHandler>();

        services.AddScoped<IQueryHandler<GetCanvasLibrary, CanvasLibraryItems>, GetCanvasLibraryHandler>();
        services.AddScoped<ICommandHandler<SaveCanvasLibrary, CanvasLibraryItems>, SaveCanvasLibraryHandler>();

        services.AddScoped<IQueryHandler<GetWorkspaceGraph, Result<WorkspaceGraphResults>>, GetWorkspaceGraphHandler>();
        services.AddScoped<IQueryHandler<GetItemGraph, Result<ItemGraphResults>>, GetItemGraphHandler>();
        services.AddScoped<IQueryHandler<GetWorkspaceCalendar, Result<WorkspaceCalendarResults>>, GetWorkspaceCalendarHandler>();
        services.AddScoped<IQueryHandler<FindFreeSlots, Result<FreeSlotResults>>, FindFreeSlotsHandler>();
        services.AddScoped<IQueryHandler<GetMyCalendar, Result<MyCalendarResults>>, GetMyCalendarHandler>();
        services.AddScoped<ICommandHandler<SetItemRecurrence, Item>, SetItemRecurrenceHandler>();
        services.AddScoped<ICommandHandler<CompleteRecurrenceOccurrence, Item>, CompleteRecurrenceOccurrenceHandler>();
        services.AddScoped<IQueryHandler<RunItemQuery, Result<ItemQueryResults>>, RunItemQueryHandler>();
        services.TryAddSingleton<QueryConcurrencyLimiter>();
        services.AddScoped<IQueryHandler<RunWorkspaceQuery, Result<WorkspaceQueryResults>>, WorkspaceQueryHandler>();
        services.AddScoped<IQueryHandler<GetMyDay, Result<MyDayResponse>>, GetMyDayHandler>();
        services.AddScoped<IQueryHandler<AggregateWorkspaceQuery, Result<WorkspaceAggregateResults>>, WorkspaceQueryHandler>();
        services.AddScoped<IQueryHandler<GetShelf, Result<ShelfResults>>, GetShelfHandler>();
        services.AddScoped<ICommandHandler<KeepItem, bool>, KeepItemHandler>();
        services.AddScoped<ICommandHandler<ReleaseItem, bool>, ReleaseItemHandler>();
        services.AddScoped<IQueryHandler<GetItemLock, Result<ItemLockState>>, GetItemLockHandler>();
        services.AddScoped<ICommandHandler<LockItem, bool>, LockItemHandler>();
        services.AddScoped<ICommandHandler<RemoveItemLock, bool>, RemoveItemLockHandler>();
        services.AddScoped<ICommandHandler<UnlockItem, DateTimeOffset>, UnlockItemHandler>();
        services.AddScoped<ICommandHandler<RelockItem, bool>, RelockItemHandler>();

        services.AddScoped<ICommandHandler<Nix.Features.WorkspaceLocks.SetWorkspacePassword, bool>, Nix.Features.WorkspaceLocks.SetWorkspacePasswordHandler>();
        services.AddScoped<ICommandHandler<Nix.Features.WorkspaceLocks.RemoveWorkspacePassword, bool>, Nix.Features.WorkspaceLocks.RemoveWorkspacePasswordHandler>();
        services.AddScoped<ICommandHandler<Nix.Features.WorkspaceLocks.UnlockWorkspace, DateTimeOffset>, Nix.Features.WorkspaceLocks.UnlockWorkspaceHandler>();
        services.AddScoped<ICommandHandler<Nix.Features.WorkspaceLocks.RelockWorkspace, bool>, Nix.Features.WorkspaceLocks.RelockWorkspaceHandler>();
        services.AddScoped<ICommandHandler<Nix.Features.WorkspaceLocks.JoinWorkspace, DateTimeOffset>, Nix.Features.WorkspaceLocks.JoinWorkspaceHandler>();

        services.AddScoped<ICommandHandler<CreateAccessToken, IssuedAccessToken>, CreateAccessTokenHandler>();
        services.AddScoped<IQueryHandler<ListAccessTokens, Result<IReadOnlyList<PersonalAccessToken>>>, ListAccessTokensHandler>();
        services.AddScoped<ICommandHandler<RevokeAccessToken, bool>, RevokeAccessTokenHandler>();
        services.AddScoped<ICommandHandler<RotateAccessToken, IssuedAccessToken>, RotateAccessTokenHandler>();

        services.AddScoped<IQueryHandler<ListWorkspaces, IReadOnlyList<WorkspaceSnapshot>>, ListWorkspacesHandler>();
        services.AddScoped<IQueryHandler<GetWorkspace, WorkspaceSnapshot?>, GetWorkspaceHandler>();
        services.AddScoped<IQueryHandler<GetWorkspaceOpen, Result<WorkspaceOpenResponse>>, GetWorkspaceOpenHandler>();
        services.AddScoped<ICommandHandler<CreateWorkspace, WorkspaceSnapshot>, CreateWorkspaceHandler>();
        services.AddScoped<ICommandHandler<RenameWorkspace, WorkspaceSnapshot>, RenameWorkspaceHandler>();
        services.AddScoped<ICommandHandler<SetWorkspaceSharing, WorkspaceSnapshot>, SetWorkspaceSharingHandler>();
        services.AddScoped<ICommandHandler<ArchiveWorkspace, WorkspaceSnapshot>, ArchiveWorkspaceHandler>();
        services.AddScoped<ICommandHandler<RestoreWorkspace, WorkspaceSnapshot>, RestoreWorkspaceHandler>();
        services.AddScoped<ICommandHandler<PurgeWorkspace, bool>, PurgeWorkspaceHandler>();
        services.AddScoped<IQueryHandler<ListWorkspaceMembers, IReadOnlyList<WorkspaceMemberSnapshot>>, ListWorkspaceMembersHandler>();
        services.AddScoped<IQueryHandler<ListWorkspaceAssignablePrincipals, IReadOnlyList<WorkspacePrincipalSnapshot>>, ListWorkspaceAssignablePrincipalsHandler>();
        services.AddScoped<IQueryHandler<ListWorkspaceInvitees, IReadOnlyList<WorkspaceInviteeSnapshot>>, ListWorkspaceInviteesHandler>();
        services.AddScoped<IQueryHandler<ListWorkspaceInvitations, IReadOnlyList<WorkspaceInvitationSnapshot>>, ListWorkspaceInvitationsHandler>();
        services.AddScoped<ICommandHandler<InviteWorkspaceMember, WorkspaceInvitationSnapshot>, InviteWorkspaceMemberHandler>();
        services.AddScoped<ICommandHandler<RevokeWorkspaceInvitation, bool>, RevokeWorkspaceInvitationHandler>();
        services.AddScoped<ICommandHandler<AcceptWorkspaceInvitation, bool>, AcceptWorkspaceInvitationHandler>();
        services.AddScoped<ICommandHandler<DeclineWorkspaceInvitation, bool>, DeclineWorkspaceInvitationHandler>();
        services.AddScoped<
            ICommandHandler<ChangeWorkspaceMemberRole, WorkspaceMemberSnapshot>,
            ChangeWorkspaceMemberRoleHandler>();
        services.AddScoped<ICommandHandler<RemoveWorkspaceMember, bool>, RemoveWorkspaceMemberHandler>();
        services.AddScoped<ICommandHandler<LeaveWorkspace, bool>, LeaveWorkspaceHandler>();
        services.AddScoped<ICommandHandler<RecoverWorkspace, WorkspaceSnapshot>, RecoverWorkspaceHandler>();
        services.AddScoped<ICommandHandler<OpenDailyNote, DailyNoteResponse>, OpenDailyNoteHandler>();
        services.AddScoped<IQueryHandler<GetDailyNoteSettings, Nix.Domain.Tenancy.DailyNoteSettings?>, GetDailyNoteSettingsHandler>();
        services.AddScoped<ICommandHandler<SaveDailyNoteSettings, Nix.Domain.Tenancy.DailyNoteSettings>, SaveDailyNoteSettingsHandler>();

        services.AddScoped<IQueryHandler<ListTemplates, Result<TemplateLibrarySnapshot>>, ListTemplatesHandler>();
        services.AddScoped<IQueryHandler<PreviewTemplateCapture, Result<TemplateCaptureSnapshot>>, PreviewTemplateCaptureHandler>();
        services.AddScoped<IQueryHandler<GetTemplate, Result<TemplateDetailSnapshot>>, GetTemplateHandler>();
        services.AddScoped<IQueryHandler<GetTemplateItem, Result<TemplateItemSnapshot>>, GetTemplateItemHandler>();
        services.AddScoped<ICommandHandler<DeleteTemplate, bool>, DeleteTemplateHandler>();
        services.AddScoped<IQueryHandler<PreflightTemplateApplication, Result<TemplatePreflight>>, PreflightTemplateApplicationHandler>();
        services.AddScoped<IQueryHandler<ExportTemplate, Result<TemplateExportSnapshot>>, ExportTemplateHandler>();
        services.AddScoped<IQueryHandler<ExportTemplateFiles, Result<TemplateExportFilesPage>>, ExportTemplateFilesHandler>();
        services.AddScoped<IQueryHandler<AuthorizeTemplateExportFile, TemplateExportFileDownload?>, AuthorizeTemplateExportFileHandler>();
        services.AddScoped<ICommandHandler<BeginTemplateDraft, TemplateDraftPlan>, BeginTemplateDraftHandler>();
        services.AddScoped<IQueryHandler<GetTemplateDraft, Result<TemplateDraftPlan>>, GetTemplateDraftHandler>();
        services.AddScoped<ICommandHandler<UpdateTemplateDraft, TemplateDraftPlan>, UpdateTemplateDraftHandler>();
        services.AddScoped<ICommandHandler<UpdateTemplateDraftItem, TemplateItemSnapshot>, UpdateTemplateDraftItemHandler>();
        services.AddScoped<IQueryHandler<AuthorizeTemplateDraftItem, Result<TemplateItemAuthorization>>, AuthorizeTemplateDraftItemHandler>();
        services.AddScoped<ICommandHandler<SaveTemplateDraft, TemplateId>, SaveTemplateDraftHandler>();
        services.AddScoped<ICommandHandler<DiscardTemplateDraft, bool>, DiscardTemplateDraftHandler>();
        services.AddScoped<ICommandHandler<BeginTemplateCapture, TemplateCapturePlan>, BeginTemplateCaptureHandler>();
        services.AddScoped<ICommandHandler<BeginTemplateImport, TemplateImportPlan>, BeginTemplateImportHandler>();
        services.AddScoped<ICommandHandler<FinalizeTemplateOperation, TemplateId>, FinalizeTemplateOperationHandler>();
        services.AddScoped<ICommandHandler<AbortTemplateOperation, bool>, AbortTemplateOperationHandler>();
        services.AddScoped<ICommandHandler<BeginTemplateApplication, TemplateApplicationPlan>, BeginTemplateApplicationHandler>();
        services.AddScoped<ICommandHandler<FinalizeTemplateApplication, ItemId>, FinalizeTemplateApplicationHandler>();
        services.AddScoped<ICommandHandler<AbortTemplateApplication, bool>, AbortTemplateApplicationHandler>();
        services.AddScoped<ICommandHandler<FinalizeManagedTemplates, ManagedTemplateBatchResult>, FinalizeManagedTemplatesHandler>();
        services.AddScoped<ICommandHandler<SweepExpiredTemplateStages, TemplateStageSweepResult>, SweepExpiredTemplateStagesHandler>();
        services.AddScoped<IQueryHandler<AuthorizeTemplateImport, Result<TemplateWorkspaceAuthorization>>, AuthorizeTemplateImportHandler>();
        services.AddScoped<IQueryHandler<AuthorizeTemplateOperationItem, Result<TemplateOperationAuthorization>>, AuthorizeTemplateOperationItemHandler>();
        services.AddScoped<IQueryHandler<AuthorizeTemplateOperationWrites, Result<TemplateOperationWriteAuthorization>>, AuthorizeTemplateOperationWritesHandler>();
        services.AddScoped<IQueryHandler<AuthorizeTemplateItem, Result<TemplateItemAuthorization>>, AuthorizeTemplateItemHandler>();

        // Sites (ADR-0063). The options and the sites-bucket signer are read from configuration the
        // host already registered, so a host with no sites configuration gets a disabled feature
        // rather than a resolution failure.
        services.TryAddSingleton(static provider => SiteOptions.Bind(provider.GetRequiredService<IConfiguration>()));
        services.TryAddSingleton(static provider => SiteCapabilitySigner.For(
            provider.GetService<ObjectStorageOptions>() ?? new ObjectStorageOptions(),
            provider.GetRequiredService<SiteOptions>().Bucket,
            provider.GetRequiredService<TimeProvider>()));
        services.AddSingleton<ISiteRebuildCandidates, SiteRebuildCandidateFinder>();
        services.AddScoped<ISiteStore, SiteStore>();
        services.AddScoped<IAccessGrantStore, Nix.Persistence.Identity.AccessGrantStore>();
        services.AddScoped<Nix.Features.Roles.TenantAdminHandlers>();
        services.AddScoped<IQueryHandler<Nix.Features.Roles.ListTenantAdmins, IReadOnlyList<AccessGrantRow>>>(static provider => provider.GetRequiredService<Nix.Features.Roles.TenantAdminHandlers>());
        services.AddScoped<ICommandHandler<Nix.Features.Roles.GrantTenantAdmin, Guid>>(static provider => provider.GetRequiredService<Nix.Features.Roles.TenantAdminHandlers>());
        services.AddScoped<ICommandHandler<Nix.Features.Roles.RevokeTenantAdmin, Guid>>(static provider => provider.GetRequiredService<Nix.Features.Roles.TenantAdminHandlers>());
        services.AddScoped<ITenantSettingsStore, Nix.Persistence.Identity.TenantSettingsStore>();
        services.AddScoped<Nix.Features.Roles.TenantSettingsHandlers>();
        services.AddScoped<IQueryHandler<Nix.Features.Roles.GetTenantSettings, Result<Nix.Features.Roles.TenantSettingsResponse>>>(static provider => provider.GetRequiredService<Nix.Features.Roles.TenantSettingsHandlers>());
        services.AddScoped<ICommandHandler<Nix.Features.Roles.UpdateTenantSettings, Nix.Features.Roles.TenantSettingsResponse>>(static provider => provider.GetRequiredService<Nix.Features.Roles.TenantSettingsHandlers>());
        services.AddScoped<SiteAccess>();
        services.AddScoped<SiteAudit>();
        services.AddScoped<SiteViews>();
        services.AddScoped<SiteWorkerServices>();
        services.AddScoped<Nix.Abstractions.Scheduling.ITriggerSource, SiteRebuildTriggerSource>();
        services.AddScoped<ICommandHandler<CreateSite, SiteResponse>, CreateSiteHandler>();
        services.AddScoped<ICommandHandler<UpdateSite, SiteResponse>, UpdateSiteHandler>();
        services.AddScoped<ICommandHandler<SetSiteHostnames, SiteResponse>, SetSiteHostnamesHandler>();
        services.AddScoped<ICommandHandler<PublishSite, SiteBuildResponse>, PublishSiteHandler>();
        services.AddScoped<ICommandHandler<RollbackSite, SiteBuildResponse>, RollbackSiteHandler>();
        services.AddScoped<ICommandHandler<UnpublishSite, SiteResponse>, UnpublishSiteHandler>();
        services.AddScoped<ICommandHandler<SetSitePagePath, SitePageResponse>, SetSitePagePathHandler>();
        services.AddScoped<ICommandHandler<DeleteSite, Guid>, DeleteSiteHandler>();
        services.AddScoped<IQueryHandler<GetSite, Result<SiteResponse>>, SiteQueryHandlers>();
        services.AddScoped<IQueryHandler<GetItemSite, Result<SiteResponse>>, SiteQueryHandlers>();
        services.AddScoped<IQueryHandler<ListSites, Result<SiteListResponse>>, SiteQueryHandlers>();
        services.AddScoped<IQueryHandler<ListBuilds, Result<SiteBuildListResponse>>, SiteQueryHandlers>();
        services.AddScoped<IQueryHandler<GetBuild, Result<SiteBuildResponse>>, SiteQueryHandlers>();
        services.AddScoped<IQueryHandler<ListPages, Result<SitePageListResponse>>, SiteQueryHandlers>();
        services.AddSiteHosting();

        return services;
    }

    private static string AssertRuntimeConnectionString(string connectionString)
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(connectionString);

        NpgsqlConnectionStringBuilder parsed;
        try
        {
            parsed = new NpgsqlConnectionStringBuilder(connectionString);
        }
        catch (ArgumentException exception)
        {
            throw new ArgumentException(
                "The persistence connection string could not be parsed.",
                nameof(connectionString),
                exception);
        }

        var username = parsed.Username;
        if (username is null)
        {
            return connectionString;
        }

        foreach (var forbidden in ForbiddenApplicationRoles)
        {
            if (!string.Equals(username, forbidden, StringComparison.OrdinalIgnoreCase))
            {
                continue;
            }

            throw new ArgumentException(
                $"Refusing to start: the application is configured to connect as '{username}'. " +
                "That role can bypass row-level security, which is the tenant isolation " +
                "boundary. Use the runtime role (nix_app).",
                nameof(connectionString));
        }

        return connectionString;
    }
}
