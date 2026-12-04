import type { ChannelMediaAttachment, OutboundChannelMedia } from "./media-types.js";
import type { PlanEntry, ScheduledSessionDescriptor, ToolUseEvent } from "./types.js";
import type { AgentCommand, PromptUsage } from "../transport/types.js";
import type { PermissionInteractionOrigin } from "../permissions/permission-types.js";
import type { PerfSpan } from "../perf/perf-tracer.js";

/** Agent interface implemented by the core chat dispatcher and available to channels. */
export interface Agent {
  /** Process a single message and return a reply. */
  chat(request: ChatRequest): Promise<ChatResponse>;
  /** Return true when the text begins with a command prefix handled by this agent. */
  isKnownCommand?(text: string): boolean;
  /** Clear/reset the session for a given conversation. */
  clearSession?(conversationId: string): void | Promise<void>;
}

export interface ChatRequest {
  /** Inbound channel account id that received this message. */
  accountId: string;
  /** Conversation / user identifier. Use this to maintain per-user context. */
  conversationId: string;
  /** Text content of the message. */
  text: string;
  /** Attached media file(s) (image, audio, video, or generic file). */
  media?: ChannelMediaAttachment | ChannelMediaAttachment[];
  /** Optional streaming text callback for long-running agent processing. */
  reply?: (text: string) => Promise<void>;
  /** Latest inbound channel context token for follow-up replies in the same chat. */
  replyContextToken?: string;
  /** Channel-provided facts for command authorization and routing policy. */
  metadata?: ChatRequestMetadata;
  /** Abort signal for lifecycle cancellation of the turn. */
  abortSignal?: AbortSignal;
  /** Admitted human Stop only. Lifecycle aborts must never fire this signal. */
  humanStopSignal?: AbortSignal;
  /** Structured tool-use side-channel; see PromptOptions.onToolEvent. */
  onToolEvent?: (event: ToolUseEvent) => void | Promise<void>;
  /** Structured thinking side-channel; see PromptOptions.onThought. */
  onThought?: (chunk: string) => void | Promise<void>;
  /** Structured plan/todo side-channel; see PromptOptions.onPlan. */
  onPlan?: (entries: PlanEntry[]) => void | Promise<void>;
  /** Context-usage side-channel; see PromptOptions.onUsage. */
  onUsage?: (usage: PromptUsage) => void | Promise<void>;
  /** Agent-advertised slash commands; see PromptOptions.onCommands. */
  onCommands?: (commands: AgentCommand[]) => void | Promise<void>;
  /** Optional per-turn performance tracing span. */
  perfSpan?: PerfSpan;
}

export type ChannelConversationTarget =
  | { botId: string }
  | { mode: "members"; botIds: string[] }
  | { mode: "everyone" }
  | { mode: "automatic" }
  | { mode: "roundtable"; botIds: string[]; rounds?: number };

export interface ChannelDirectMention {
  range: [number, number];
  handle: string;
  botId?: string;
  sessionAlias?: string;
  agent: string;
  workspace: string;
  displayName: string;
}

export interface ChatRequestMetadata {
  /** Original platform attachment presence, before downloading or degradation. */
  hadInboundMedia?: boolean;
  /** Admitted channel abort trigger, including its localized text forms. */
  humanStopRequested?: boolean;
  /** Stable id from an admitted platform event, never synthesized from time. */
  channelMessageId?: string;
  /** Adapter proved this admitted platform sender is a human (not a bot/app). */
  authenticatedHuman?: boolean;
  /** Explicit target supplied by the authenticated channel interaction. */
  conversationTarget?: ChannelConversationTarget;
  /** Core-private execution capability, passed only by the Conversation runner. */
  groupExecutionToken?: string;
  directExecutionToken?: string;
  directMentionContext?: ChannelDirectMention[];
  channel?: string;
  chatType?: "direct" | "group";
  senderId?: string;
  senderName?: string;
  groupId?: string;
  isOwner?: boolean;
  /** Internal xacpx session alias to use for non-interactive scheduled prompts. */
  scheduledSessionAlias?: string;
  /** Transient session descriptor for temp-mode scheduled prompts (no persisted alias). */
  scheduledSessionDescriptor?: ScheduledSessionDescriptor;
  /** Internal session alias captured at dispatch time for queued prompts. */
  boundSessionAlias?: string;
  /** Internal peer collaboration turn; must not overwrite the human return route. */
  preserveCoordinatorRoute?: boolean;
  /** Explicit turn provenance for permission interaction routing. */
  origin?: PermissionInteractionOrigin;
  /** Trusted permission return route when it differs from `conversationId`. */
  permissionChatKey?: string;
}

export interface ChatResponse {
  /** Final reply text when no streamed `reply()` output was delivered. */
  text?: string;
  /** When true, the channel must not post `text` as a chat/agent message. */
  silent?: boolean;
  /** Reply media file(s). */
  media?: OutboundChannelMedia | OutboundChannelMedia[];
}
