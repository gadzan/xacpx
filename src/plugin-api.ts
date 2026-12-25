import type {
  ActiveTurnRegistry,
  ChannelStartInput as CoreChannelStartInput,
  ConversationChannelAgent,
  SessionService,
} from "./channels/types.js";
import type { ChatRequest } from "./channels/chat-agent.js";

// Published packages still read the retired fields during their migration.
// Core's ChannelStartInput no longer carries them; this type-only superset keeps
// those packages source-compatible without importing daemon-owned modules.
export type ChannelStartInput = CoreChannelStartInput & {
  sessions?: SessionService;
  activeTurns?: ActiveTurnRegistry;
  routeConversation?: (request: ChatRequest) => ConversationChannelAgent | undefined;
};

export { ActiveConsumerLockError } from "./channels/types.js";
export { acquireFileLock, FileLockBusyError } from "./process/file-lock.js";
export type { FileLock } from "./process/file-lock.js";

const DURABLE_INGRESS_REJECTION = Symbol.for("@ganglion/xacpx/conversation-ingress-rejection");
const INGRESS_REJECTION_CODES = new Set([
  "binding_changed", "binding_topic_invalid", "external_request_conflict", "external_request_retired",
  "external_group_unsupported", "external_human_required", "external_media_unsupported",
  "external_ingress_invalid", "external_target_ambiguous", "external_target_invalid",
  "external_target_required", "external_target_changed", "external_target_unavailable",
  "external_queue_full", "external_routing_unsupported", "external_stop_unavailable", "external_request_aborted",
]);

/** Stable across separately bundled plugin/core copies; error codes alone are not proof. */
export function isConversationIngressRejection(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const candidate = error as Record<symbol, unknown> & { code?: unknown; message?: unknown };
  return candidate[DURABLE_INGRESS_REJECTION] === true && typeof candidate.code === "string"
    && INGRESS_REJECTION_CODES.has(candidate.code) && typeof candidate.message === "string";
}

export type {
  ChannelPluginDefinition,
  ChannelRetireContext,
} from "./channels/plugin.js";
export type { ChannelFactory, CreateChannelDeps } from "./channels/create-channel.js";
export type {
  RemoteAgentHost,
  RemoteAgentSender,
  RemoteSessionTransport,
} from "./remote-agent/remote-agent-contract.js";
// ACP form Elicitation: core-owned normalized field model + terminal decision.
// Channel plugins consume these instead of raw ACP SDK types (plugin contract
// principle §7); declaring `elicitationModes` without implementing
// `requestElicitation` advertises nothing.
export type {
  ChannelElicitationDecision,
  ChannelElicitationField,
  ChannelElicitationMode,
  ChannelElicitationOption,
  ChannelElicitationRequest,
  ChannelElicitationValue,
} from "./interactions/elicitation-types.js";
export type {
  ActiveTurnRegistry,
  CommandHint,
  ConversationChannelAgent,
  ChannelPermissionDecision,
  ChannelPermissionRequest,
  ConsumerLock,
  ConsumerLockMetadata,
  ConsumerLockOptions,
  ChannelRuntimeStatusFact,
  ChannelStopReason,
  ChannelVerifyOutcome,
  CoordinatorMessageInput,
  MessageChannelRuntime,
  OrchestrationTaskRecord,
  PermissionOutcome,
  PublicControlService,
  RpcGatewayPort,
  ScheduledChannelMessageInput,
  OrchestrationDeliveryCallbacks,
  OutboundQuota,
  PendingFinalChunk,
  PlanEntry,
  SessionResourceCatalog,
  SessionResourceDescriptor,
  SessionService,
  ToolUseEvent,
  ToolUseKind,
  ToolUseStatus,
} from "./channels/types.js";
// Text-channel subagent degradation: a shared formatter + per-turn dedup
// tracker so WeChat/Yuanbao surface delegations as one honest line each,
// consuming the same normalized `isSubagent` contract the web card uses.
export { formatSubagentNotice, SubagentNoticeTracker } from "./channels/subagent-notice.js";
// Streaming side-channel payloads (context usage + advertised commands) so
// channel plugins can render token/context footers and command hints. These
// originate in the transport layer; surfaced here as the public plugin contract.
export type {
  AgentCommand,
  PromptUsage,
  UsageBreakdown,
  UsageCost,
} from "./transport/types.js";
export type {
  ChannelCliInput,
  ChannelCliIo,
  ChannelCliParseResult,
  ChannelCliProvider,
  ChannelCliValidationIssue,
  ChannelDoctorFinding,
  ChannelDoctorFindingLevel,
} from "./channels/cli/provider.js";
export type { ChannelRuntimeConfig } from "./config/types.js";
export { QuotaDeferredError, isQuotaDeferredError } from "./channels/outbound-quota.js";
export type { AppLogger } from "./logging/app-logger.js";
export type { PerfTracer } from "./perf/perf-tracer.js";
export { createNoopPerfTracer } from "./perf/perf-tracer.js";
export type {
  ChannelId,
  ChannelMediaAttachment,
  ChannelMediaKind,
  MaybeArray,
  OutboundChannelMedia,
} from "./channels/media-types.js";
export { firstMediaOrUndefined, normalizeMediaArray } from "./channels/media-types.js";
// Channel Kit media primitives. Plugins previously copied the store, the type
// shape and the outbound path guard; a divergent copy could accept a path the
// core writer had already refused. One implementation, exported here.
export * from "./channels/kit/media.js";
export { isMessageExpired, MessageDedup } from "./channels/kit/dedup.js";
export type { MessageDedupOptions } from "./channels/kit/dedup.js";
export { isAbortTrigger, isLikelyAbortText, ZH_ABORT_TRIGGER_WORDS } from "./channels/kit/abort.js";
export {
  booleanOptional,
  enumValue,
  isRecord,
  nonNegativeNumber,
  parsePositiveOptionalNumber,
  positiveNumber,
  stringArray,
  stringOptional,
  stringOrNullOptional,
} from "./channels/kit/config.js";
export { parseBooleanFlag, stringField, takeFlagValue } from "./channels/kit/cli.js";
export { createChannelMessageCatalog } from "./channels/kit/locale.js";
export type { ChannelMessageCatalog } from "./channels/kit/locale.js";
export {
  buildAnswerContent,
  createAnswerMap,
  createElicitationToken,
  displayElicitationValue,
  findRejectedAnswer,
  hasAnswer,
  isFormComplete,
  isResolved,
  markSkipped,
  nextUnresolvedFieldKey,
  optionViolatesFieldConstraints,
  parseScalarElicitationAnswer,
  recordAnswer,
  remainingFieldCount,
  trySettle,
} from "./channels/kit/elicitation.js";
export type { ElicitationAnswerState } from "./channels/kit/elicitation.js";
export { readVersion } from "./version.js";
export {
  acquireIpcGuard,
  IpcGuardBusyError,
} from "./process/ipc-guard.js";
export { probePosixProcessIdentity } from "./process/posix-process-identity.js";
export type { WeacpxPlugin, XacpxPlugin } from "./plugins/types.js";
export {
  XACPX_PLUGIN_API_VERSION,
  XACPX_PLUGIN_API_SUPPORTED_VERSIONS,
  XACPX_PLUGIN_MIN_CORE_VERSION,
  WEACPX_PLUGIN_API_VERSION,
  WEACPX_PLUGIN_API_SUPPORTED_VERSIONS,
  WEACPX_PLUGIN_MIN_CORE_VERSION,
} from "./plugins/types.js";

// Realtime session switching + per-session concurrency primitives, shared with
// channel plugins (feishu, yuanbao, …) that re-implement their own dispatch/
// output layer but reuse core lane scheduling.
export { createConversationExecutor } from "./runtime/conversation-executor.js";
export type { ConversationExecutor, ConversationExecutorLane } from "./runtime/conversation-executor.js";
export { resolveTurnLane } from "./runtime/turn-lane.js";
export { toDisplaySessionAlias } from "./channels/channel-scope.js";
// Direct Conversation product key parsing. A channel that renders for a
// `bot:` turn must identify the conversation/topic it belongs to rather than
// treating the chatKey as an opaque string, and must use the project's own
// strict parser: a prefix match would let `bot:garbage` satisfy a route it
// cannot scope.
export { isDirectConversationChatKey, parseDirectConversationChatKey } from "./domain/ids.js";
export type { Agent, Agent as ChatAgent, ChatRequest, ChatResponse, ChatRequestMetadata } from "./channels/chat-agent.js";

// Localization: the resolved runtime locale and its type, so channel plugins can
// select language for their own per-package string catalogs. Plugins keep their
// OWN catalog (core's typed Messages contract is core-only); they read the active
// locale here, or take it from `ChannelStartInput.locale` for explicit threading.
export { getLocale } from "./i18n/index.js";
export type { Locale } from "./i18n/index.js";

// Core home directory (~/.xacpx or env override). Channel plugins that persist
// their own runtime credentials (weixin precedent) anchor their state files here.
export { coreHomeDir } from "./runtime/core-home.js";
// Deterministic string-format check shared with the channel renderability
// gates. They need to answer "would core accept this exact value?" about
// options they are about to show the user, and a hand-rolled approximation —
// an earlier round's date regex accepted "2026-99-99" — would re-open the
// dead-option hole. Exporting the same predicate core runs at submit time
// keeps one implementation instead of two that drift.
export { satisfiesElicitationFormat } from "./interactions/elicitation-schema.js";

// Cordis kernel SDK: third-party plugins extend xacpx by composing Context
// services and RPC blocks, not by patching core internals.
export { Context, Service } from "./kernel/context.js";
export type {
  Component,
  ForkScope,
  Inject,
  Plugin,
  ThreadAfterTurnEvent,
  ThreadRouteDecision,
  ThreadRouteEvent,
  ThreadTurnBeforeEvent,
  XacpxKernel,
} from "./kernel/context.js";
export type {
  AttachmentExtensionInput,
  AttachmentPreview,
  AttachmentPreviewExtension,
  AttachmentValidatorExtension,
  FileSearchHit,
  FileSearchInput,
  FileSearchProjection,
  FileSearchProviderExtension,
  GitGuardExtension,
  GitGuardInput,
  NativeSessionScanInput,
  NativeSessionScannerExtension,
  RoundtablePlan,
  RoundtablePlanInput,
  RoundtablePlannerExtension,
  SchedulerExecutionHandler,
  SchedulerExecutionInput,
  SchedulerJobGuard,
  ThreadDispatchGuardExtension,
  ThreadDispatchGuardInput,
  ThreadMemberDispatchInput,
  TraceProjectionExtension,
  TraceProjectionInput,
  UsageCalculatorExtension,
  UsageExtensionInput,
  UsageSnapshot,
  WorktreePolicyDecision,
  WorktreePolicyExtension,
  WorktreePolicyInput,
} from "./kernel/extensions.js";
export { KernelExtensionRegistry } from "./kernel/extensions.js";
export type { ScheduleTrigger, SchedulerJob } from "./kernel/plugins/scheduler-plugin.js";
// Bot capability pluginization Phase 1: the extension points a block composes
// against instead of reaching into core's SQLite tables.
export type {
  CreateThreadBundleInput,
  CreateThreadBundleResult,
  PluginTurnScope,
  ThreadCreationPort,
  ThreadMemoryAdvanceInput,
  ThreadMemoryPort,
  ThreadMemorySnapshot,
  ThreadProfileRef,
  ThreadRouteCandidate,
  ThreadRouteHandler,
  ThreadRouteRegistration,
  ThreadRouteSnapshot,
  ThreadRouteTarget,
  ThreadRoutingPort,
} from "./threads/types.js";
export type { KernelPluginDefinition } from "./kernel/plugin-host.js";
// Wave 1 contract surface: an out-of-tree plugin needs the same ownership
// vocabulary the built-in blocks use, or it cannot declare dependencies.
export type { CoreRpcOwner, RpcPrefixOwner as PluginRpcPrefixOwner } from "./kernel/rpc-owners.js";
export { RPC_OWNERS, assertCoreRpcOwnershipComplete as assertPluginRpcOwnership } from "./kernel/rpc-owners.js";
export {
  OFFICIAL_DEFAULT_DISABLED_PLUGINS,
  buildOfficialPluginDefinitions,
  officialDefaultEnableOrder,
  officialWorkbenchPreset,
} from "./kernel/presets.js";
export type { OfficialPluginFamilies, OfficialPluginsSelection } from "./kernel/presets.js";
export { TEAM_PLUGIN_ID, TEAM_REMOTE_PLUGIN_ID, OFFICIAL_TEAM_PLUGIN_IDS } from "./kernel/plugins/official-ids.js";
export { resolveOfficialPluginSelection } from "./kernel/presets.js";
export {
  DESKTOP_PLUGIN_ID, FILES_PLUGIN_ID, OFFICIAL_CAPABILITY_BLOCK_IDS, REMOTE_PLUGIN_ID, TERMINAL_PLUGIN_ID, WORKSPACES_PLUGIN_ID,
} from "./kernel/plugins/official-ids.js";
export type {
  PluginKvStore,
  PluginSqliteDb,
  PluginSqliteParam,
  PluginStorage,
  PluginStorageInspection,
  PluginStorageOptions,
} from "./kernel/plugin-storage.js";
export type {
  InstalledPluginInfo,
  InstalledPluginRecord,
  PluginInstallSource,
  PluginMarketApi,
  PluginMarketItem,
  PluginMarketPluginOptions,
  PluginRegistry,
  XacpxPluginManifest,
} from "./kernel/plugins/market-plugin.js";
export type { PluginWebAsset } from "./kernel/ports/rpc-gateway.js";
export type { WebShellAsset, WebShellConfig, WebShellStatus } from "./web-shell/web-shell.js";
export { defineRpc, s } from "@ganglion/xacpx-relay-protocol";
export type {
  Infer,
  RpcDefinition,
  RpcHandler,
  RpcManifest,
  Schema,
} from "@ganglion/xacpx-relay-protocol";
