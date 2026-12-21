/**
 * The public surface of @nix/api-client.
 *
 * What is deliberately absent is the point of this file: no axios instance, no
 * axios types, no interceptor registry, no generic `request(method, url)`, no
 * options bag of magic strings. A consumer can create a client, describe
 * endpoints, execute them with cancellation, observe cache state and branch on
 * typed errors - and nothing else.
 *
 * Everything a caller receives has already been parsed against a Zod schema at
 * the boundary and deep-frozen. Nothing downstream re-validates.
 *
 * Later goals extend this surface by adding `src/generated/` (types generated
 * from Core's OpenAPI document) and `src/resources/` (typed per-resource
 * methods built from `defineQuery` / `defineCommand`), which are then exposed
 * here as `client.items`, `client.search` and so on. The transport, auth,
 * error, schema and cache layers below them do not change.
 */

export { createDirectCollabClient, createNixClient } from './client.js';
export type { CallOptions, NixClient, PetPlanClientIoResult } from './client.js';

export { isUuid } from './util.js';

export { defineCommand, defineQuery } from './endpoints.js';
export type {
  BinaryQueryEndpoint,
  CommandEndpoint,
  PagedQueryEndpoint,
  QueryEndpoint,
} from './endpoints.js';

export {
  NixApiError,
  NixErrorKind,
  httpStatusCode,
  isCanceledError,
  isNixApiError,
} from './errors.js';

export { createInMemoryTokenStore } from './auth.js';
export type { TokenProvider } from './auth.js';

export { cacheKeyToString } from './cache.js';
export type { CacheEntry, CacheKey } from './cache.js';

export {
  KNOWN_ITEM_TYPES,
  itemChartSchema,
  itemQueryResultsSchema,
  viewConfigurationSchema,
  itemSchema,
  propertyDefinitionSchema,
  emptyTemplateInitialization,
  templateApplicationRequestSchema,
  templateCaptureRequestSchema,
  templateDraftItemPatchSchema,
  templateDraftMetadataPatchSchema,
  templateInitializationRuleSchema,
  templateInitializationSchema,
  templateInputSchema,
  templateCatalogSchema,
  templateDetailSchema,
  templateImportPreviewSchema,
  templateSummarySchema,
  dailyNoteSettingsSchema,
} from './schemas/index.js';
export type {
  CursorPage,
  CalendarEntry,
  EffectiveSchema,
  ChartBucket,
  ItemChart,
  ItemQueryResults,
  QueryGroup,
  WorkspaceAggregate,
  PropertyDefinition,
  ViewConfiguration,
  QueryResultRow,
  SearchHit,
  SearchResults,
  Mention,
  Mentions,
  KeptItem,
  GraphLink,
  GraphNode,
  Item,
  ItemSettings,
  ItemLock,
  ProblemDetails,
  CurrentPrincipal,
  Backlink,
  Backlinks,
  References,
  TemplateInitialization,
  TemplateInitializationRule,
  TemplateInput,
  TemplateReferenceRule,
  TemplateApplicationRequest,
  TemplateCaptureRequest,
  TemplateCaptureResult,
  TemplateDraft,
  TemplateCatalog,
  TemplateDetail,
  TemplateImport,
  TemplateImportPreview,
  TemplateImportProfile,
  TemplateImportResult,
  TemplateItem,
  TemplatePreflight,
  TemplateSummary,
  WorkspaceCalendar,
  MyCalendar,
  MyCalendarEntry,
  WorkspaceGraph,
  ItemGraph,
  RecurrenceFreq,
  RecurrenceWeekday,
  DailyNoteSettings,
  Workspace,
  WorkspaceInvitation,
  WorkspaceInvitee,
  WorkspaceMember,
  WorkspacePrincipal,
} from './schemas/index.js';

/**
 * Contract types, named one at a time, so a boundary schema living outside this package can tie
 * itself to the same source of truth with `satisfies`.
 *
 * The `components` map itself stays private, deliberately. Re-exporting it wholesale would make
 * every schema Core has - and every schema Core grows next - public API of this package the moment
 * `generate` runs, with nothing in between to notice. That contradicts the whole point of the file
 * you are reading. Adding a line here is the friction, and the friction is the feature: it is the
 * one place someone sees that a boundary schema has taken root outside the package that owns
 * boundaries, and can ask whether it should move in.
 *
 * Type-only. The generated file is rewritten wholesale by
 * `pnpm --filter @nix/api-client generate` and is not an editable surface.
 */
export type {
  AppendViewSetupRequestContract,
  ContainerViewsContract,
  CreateItemRequestContract,
  CreateStructuredItemRequestContract,
  SetViewsRequestContract,
  EffectiveSchemaContract,
  PropertyDefinitionContract,
  ViewContract,
  ViewRequestContract,
} from './contracts.js';

/**
 * Per-resource methods: the only place API paths appear. A caller builds a descriptor and hands it
 * to the client, so nothing above this package ever sees a URL.
 */
export * as accessTokens from './resources/access-tokens.js';
export * as oauth from './resources/oauth.js';
export * as health from './resources/health.js';
export type { ServiceVersion, SystemVersions } from './resources/health.js';
export * as principal from './resources/principal.js';
export * as pets from './resources/pets.js';
export { petSettingsSchema, petConnectionSchema, petProviderSchema } from './schemas/pets.js';
export type {
  PetProviderKey,
  PetProfile,
  PetSettings,
  PetSettingsResponse,
  PetUsageGroup,
  PetUsageResponse,
  PetConnection,
  PetMessage,
} from './schemas/pets.js';
export * as workspaceArrangement from './resources/workspace-arrangement.js';
export type {
  WorkspaceGroup,
  WorkspaceArrangementInput,
  WorkspaceArrangementResponse,
} from './schemas/workspace-arrangement.js';
export * as uiSettings from './resources/ui-settings.js';
export {
  sidebarDestinationSchema,
  workspaceLayoutSchema,
  type SidebarDestination,
  type SidebarOverrides,
} from './schemas/ui-settings.js';
export type { UiSettings, UiSettingsPatch, WorkspaceLayout } from './schemas/ui-settings.js';
export * as notifications from './resources/notifications.js';
export type {
  PreferencesInput,
  PrincipalPreferencesResponse,
  NotificationDto,
  NotificationsPageResponse,
} from './schemas/notifications.js';
export * as automations from './resources/automations.js';
export type {
  AutomationRuleInput,
  AutomationRuleResponse,
  AutomationRunResponse,
  AutomationRunsPageResponse,
  AutomationTestResponse,
} from './schemas/automations.js';
export * as calendarSync from './resources/calendar-sync.js';
export type {
  CalendarConnection,
  CalendarFeed,
  CalendarLink,
  CalendarSyncLogEntry,
  ExternalCalendar,
  WorkspaceCalendarLink,
} from './schemas/calendar-sync.js';
export * as bookmarks from './resources/bookmarks.js';
export * as locks from './resources/locks.js';
export * as items from './resources/items.js';
export type { ItemSettingsInput, LinkResolution } from './resources/items.js';
export * as workspaces from './resources/workspaces.js';
export * as workspaceLocks from './resources/workspace-locks.js';
export type { AssignableWorkspaceRole } from './resources/workspaces.js';
export * as views from './resources/views.js';
export * as structure from './resources/structure.js';
export * as search from './resources/search.js';
export * as petWeb from './resources/pet-web.js';
export * as references from './resources/references.js';
export * as attachments from './resources/attachments.js';
export type {
  AttachmentRow,
  FileVersionState,
  PublicLink,
  ReferencedBy,
} from './schemas/attachments.js';
export * as agentRecords from './resources/agent-records.js';
export { agentGate } from './resources/agent-records.js';
export type { AgentGate } from './resources/agent-records.js';
export * as suggestions from './resources/suggestions.js';
export {
  MAXIMUM_MENTION_EXCLUSIONS,
  MAXIMUM_MENTION_TEXT_LENGTH,
  type MentionLookup,
} from './resources/suggestions.js';
export * as canvasLibrary from './resources/canvas-library.js';
export * as itemChart from './resources/item-chart.js';
export * as itemQuery from './resources/item-query.js';
export * as workspaceQuery from './resources/workspace-query.js';
export type { WorkspaceQueryResults } from './schemas/workspace-query.js';
export type { WorkspaceAggregateQuery, WorkspaceQueryMatch } from './resources/workspace-query.js';
export * as workspaceCalendar from './resources/workspace-calendar.js';
export * as workspaceGraph from './resources/workspace-graph.js';
export * as itemGraph from './resources/item-graph.js';
export type { ItemGraphOptions } from './resources/item-graph.js';
export * as templates from './resources/templates.js';
export * as templateImports from './resources/template-imports.js';
export type { BeginTemplateImportInput } from './resources/template-imports.js';
export * as recurrence from './resources/recurrence.js';
export * as files from './resources/files.js';
export * as imports from './resources/imports.js';
export * as operations from './resources/operations.js';
export * as exports from './resources/exports.js';
export type { ExportPageSetup } from './resources/exports.js';
export type { FileRecord, FileThumbnail, FileVersion } from './schemas/files.js';
export type { DocumentImport, DocumentImportPlan } from './schemas/imports.js';
export type { Operation } from './schemas/operations.js';
export type {
  Export,
  ExportDownloadCapability,
  ExportFormat,
  ExportFormatCatalog,
  ExportStatus,
} from './schemas/exports.js';
export {
  exportDownloadCapabilitySchema,
  exportFormatCatalogSchema,
  exportFormatSchema,
  exportStatusSchema,
} from './schemas/exports.js';
export * as companionBodies from './resources/companion-bodies.js';
export * as backups from './resources/backups.js';
export type { BackupRun, BackupStep } from './schemas/backups.js';
export * as sites from './resources/sites.js';
export * as tenantRoles from './resources/tenant-roles.js';
export * as tenantSettings from './resources/tenant-settings.js';
export type { TenantSettings } from './resources/tenant-settings.js';
export type { UpdateSiteInput } from './resources/sites.js';
export type {
  Site,
  SiteBuild,
  SiteDatedCollection,
  SiteApproval,
  SiteApprovalEntry,
  SiteHostname,
  SiteLayout,
  SiteNavLink,
  SitePage,
  SiteRepublishMode,
  SiteServeMode,
} from './schemas/sites.js';
export type { PetToolCall, PetProviderModels } from './schemas/pets.js';

export * as comments from './resources/comments.js';
export type { AddCommentInput, ReplyCommentInput } from './resources/comments.js';
export type { Comment, CommentThread, CommentsResponse } from './schemas/comments.js';
export * as messages from './resources/messages.js';
export type { PostMessageInput } from './resources/messages.js';
export { MESSAGE_ITEM_TYPE, MESSAGE_MAX_LENGTH, readMessage } from './schemas/messages.js';
export { CHAT_ITEM_TYPE, readGroupChat } from './schemas/group-chat.js';
export type { GroupChat } from './schemas/group-chat.js';
export type {
  Message,
  MessageAddressee,
  MessageAuthor,
  MessageDirectory,
  MessageInbox,
  MessageInboxEntry,
  MarkMessagesRead,
  MessagePetState,
  MessagePetStates,
  MessageRecipient,
  PostedMessage,
} from './schemas/messages.js';
export * as habits from './resources/habits.js';
export { type HabitTracker } from './schemas/habits.js';
export type { SetHabitInput } from './resources/habits.js';

export * as conversations from './resources/conversations.js';
export * as petRuns from './resources/pet-runs.js';
export * as petPlans from './resources/pet-plans.js';
export type {
  PetPlanSourceScope,
  PetPlanResponse,
  PetPlanPrepared,
  PetPlanPreparedStep,
  PetPlanEditableField,
  PetPlanReceiptView,
  PetPlanList,
  StartPetPlan,
  PetPlanRevision,
  PetPlanDecision,
  PetPlanDecisionHandoffStatus,
  PetPlanDecisionContextRequest,
  PetPlanStepClaim,
  PetPlanClientIntent,
} from './resources/pet-plans.js';
export * as petConnections from './resources/pet-connections.js';
export type { PetConnectionList, PetServiceConnection } from './resources/pet-connections.js';
export type {
  PetRunAbility,
  PetRunList,
  PetRunProposal,
  PetRunResponse,
  StartPetRun,
} from './resources/pet-runs.js';
export * from './schemas/conversations.js';
export {
  OPERATIONS,
  OperationCallError,
  callOperation,
  findOperations,
  isHumanOnlyForTokens,
  isHumanOnlyOperation,
  operationById,
  operationRequest,
  operationRisk,
} from './operations.js';
export type { OperationCall, OperationEntry, OperationRisk } from './operations.js';
export { objectCapabilityUrl } from './object-capability.js';
export { petCapability, petCapabilityIds, type PetCapability } from './pet-capabilities.js';

export * as petPeers from './resources/pet-peers.js';
export type {
  PetPeer,
  PetPeerKind,
  PetPeerRegistration,
  PetPeerWork,
} from './resources/pet-peers.js';

export * as skills from './resources/skills.js';
export type { SkillDetail, SkillFile, SkillInput, SkillSummary } from './schemas/skills.js';

export type { MessageThread } from './schemas/message-thread.js';
export type { ItemPath } from './schemas/item-path.js';
export type { HabitTrackers } from './schemas/habit-trackers.js';
export type { HiddenItemTitles } from './schemas/hidden-item-titles.js';
export type { MyDay } from './schemas/my-day.js';
export type { WorkspaceOpen } from './schemas/workspace-open.js';
export type { AppBootstrap } from './schemas/app-bootstrap.js';
export type { ChangeRequest, ChangeFrame } from './schemas/browser-changes.js';
export * as navigation from './resources/navigation.js';
export type { ItemOpen } from './schemas/item-open.js';
