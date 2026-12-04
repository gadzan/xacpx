import type { BotRemovalRecord } from "../bots/bot-removal";
import type { BotProfile, BotRuntimeBinding } from "../bots/bot-types";
import type { ConversationRecord, ConversationTopic } from "../conversations/conversation-types";
import { createEmptyOrchestrationState, type OrchestrationState } from "../orchestration/orchestration-types";
import type { ScheduledTaskRecord } from "../scheduled/scheduled-types";
import type { SwitchIntentRecord } from "../handoff/switch-intent";
import type { ParkedEngineAnchor } from "../handoff/parked-engines";

export type SessionTransportEngine = "cli" | "runtime";
export type LogicalSessionSource = "xacpx" | "agent-side";

export interface LogicalSessionOwner {
  kind: "bot-direct" | "group-member" | "group-controller";
  bindingId: string;
  /**
   * Explicit Bot id for scoped bot-direct ownership. Optional on PR2 records
   * that only stored `bindingId` (the legacy deterministic default-Topic id).
   */
  botId?: string;
  conversationId?: string;
  topicId?: string;
}

export function createBotDirectOwner(input: {
  bindingId: string;
  botId: string;
  conversationId: string;
  topicId: string;
}): LogicalSessionOwner {
  return {
    kind: "bot-direct",
    bindingId: input.bindingId,
    botId: input.botId,
    conversationId: input.conversationId,
    topicId: input.topicId,
  };
}

export function createGroupMemberOwner(input: {
  bindingId: string;
  botId: string;
  conversationId: string;
  topicId: string;
}): LogicalSessionOwner {
  return {
    kind: "group-member",
    bindingId: input.bindingId,
    botId: input.botId,
    conversationId: input.conversationId,
    topicId: input.topicId,
  };
}

/** Owner kinds that must not appear on the ordinary product Sessions list. */
export function isHiddenProductSessionOwner(owner?: LogicalSessionOwner): boolean {
  return owner?.kind === "bot-direct"
    || owner?.kind === "group-member"
    || owner?.kind === "group-controller";
}

export interface NativeSessionCacheEntry {
  session_id: string;
  cwd?: string;
  title?: string | null;
  updated_at?: string;
}

export interface NativeSessionListCacheRecord {
  created_at: string;
  agent: string;
  workspace?: string;
  cwd: string;
  sessions: NativeSessionCacheEntry[];
  next_cursor?: string | null;
}

/**
 * Persisted adapter model list for one capability fingerprint. `fetched_at` is
 * the original discovery time — a reload reports the same timestamp instead of
 * implying the list was re-verified now.
 */
export interface CapabilityCacheRecord {
  models: Array<{ model_id: string; name?: string }>;
  efforts: string[];
  effort_known: boolean;
  fetched_at: string;
}

export interface LogicalSession {
  /** Core-owned resource identity; never an arbitrary client cwd override. */
  execution_worktree?: import("../conversations/conversation-worktree-types").ConversationWorktreeRef;
  /** Core-owned immutable capability ceiling; absent on writable/legacy sessions. */
  execution_policy?: import("../adapters/conversation-effect-policy").EnforcedExecutionPolicy;
  alias: string;
  agent: string;
  workspace: string;
  transport_session: string;
  /**
   * Immutable identity of this logical session (UUIDv4), assigned once at
   * create/attach time. Never changes across rename, display-name, agent,
   * workspace, or transport-binding updates; never reused after the alias is
   * deleted. Legacy records missing the field are migrated once at load time
   * and persisted before startup proceeds.
   */
  logical_session_id: string;
  source?: LogicalSessionSource;
  agent_session_id?: string;
  agent_session_title?: string;
  agent_session_updated_at?: string;
  attached_at?: string;
  transport_agent_command?: string;
  /** Positional acpx agent recorded at launch: overlay alias for structured
   * launches. Derived managed values are recomputed on restart from the current
   * pin; only truly custom launches keep their recorded alias/argv. */
  transport_acpx_agent?: string;
  transport_agent_argv?: string[];
  mode_id?: string;
  /** Per-session LLM model override (e.g. `gpt-5.2[high]`); falls back to the agent config default. */
  model?: string;
  /** Explicit reset: suppress agentConfig.model and use the adapter default. */
  model_reset?: true;
  /** Per-session reasoning-effort preference advertised by the active ACP adapter. */
  effort?: string;
  /** Selection waiting for the next send boundary; never mutates a live turn. */
  pending_switch?: SwitchIntentRecord;
  /** Native resume anchors retained across ordinary-session engine switches. */
  parked_engines?: Record<string, ParkedEngineAnchor>;
  /** Advanced by /clear so stale intents and parked anchors cannot be reused. */
  clear_epoch?: number;
  /** Persistent high-water switch revision; cancellation never rewinds it. */
  switch_revision?: number;
  /** Latest switch intent revision retired after a successful send. */
  consumed_switch_revision?: number;
  /** Optional remote execution target; omitted means this daemon's machine. */
  execution_instance_id?: string;
  /** Driver identity confirmed by the remote execution instance's agent directory. */
  execution_driver?: string;
  /** Persisted bridge-engine affinity for this session ("cli" | "runtime").
   *  Missing on legacy records => migrated once at load time to "cli" (fail-safe:
   *  existing sessions are never auto-upgraded onto the Runtime). */
  transport_engine?: SessionTransportEngine;
  /** Per-session cosmetic display label shown in the relay-web dashboard only.
   *  Never affects identity (`alias`), `/use`, or the transport session. Cleared → UI shows alias. */
  display_name?: string;
  reply_mode?: "stream" | "final" | "verbose";
  /** True when the user archived this session: process closed, row greyed + sunk.
   *  Cleared on the next useSession (restore-on-message). */
  archived?: boolean;
  archived_at?: string;
  created_at: string;
  last_used_at: string;
  owner?: LogicalSessionOwner;
}

export interface BackgroundResult {
  text: string;
  status: "done" | "error";
  finished_at: string;
}

export interface ChatContextState {
  current_session: string;
  previous_session?: string;
  background_results?: Record<string, BackgroundResult>;
}

export interface AppState {
  sessions: Record<string, LogicalSession>;
  chat_contexts: Record<string, ChatContextState>;
  native_session_lists: Record<string, NativeSessionListCacheRecord>;
  /** Adapter model lists keyed by capability fingerprint. Regenerable cache. */
  capability_lists: Record<string, CapabilityCacheRecord>;
  orchestration: OrchestrationState;
  scheduled_tasks: Record<string, ScheduledTaskRecord>;
  bots: Record<string, BotProfile>;
  /** Recoverable removal metadata. SQLite `bot_removal_barrier` is the accept authority. */
  bot_removals: Record<string, BotRemovalRecord>;
  conversations: Record<string, ConversationRecord>;
  conversation_topics: Record<string, ConversationTopic>;
  bot_runtime_bindings: Record<string, BotRuntimeBinding>;
}

export function createEmptyState(): AppState {
  return {
    sessions: {},
    chat_contexts: {},
    native_session_lists: {},
    capability_lists: {},
    orchestration: createEmptyOrchestrationState(),
    scheduled_tasks: {},
    bots: {},
    bot_removals: {},
    conversations: {},
    conversation_topics: {},
    bot_runtime_bindings: {},
  };
}
