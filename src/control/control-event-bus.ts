import type { PeerTurnOrigin } from "./turn-support";
import type { ConversationTurnCorrelation } from "./conversation-control-dtos";
import type {
  ConversationMessageDto,
  ConversationRunDto,
  MemberTurnSummaryDto,
  TopicSummaryDto,
} from "./conversation-control-dtos";
import type { AppLogger } from "../logging/app-logger";
import type { ToolUseEvent, PlanEntry } from "../channels/types";
import type { AgentCommand, UsageBreakdown, UsageCost } from "../transport/types";
import type { NativeHistoryMessage } from "../transport/native-session-history";
import type { PeerMessageHistoryEntry } from "../orchestration/agent-messaging-types";
import type { ConversationAgentSwitchMetadata } from "../conversations/conversation-types";
import type { SwitchIntentRecord, SwitchTarget } from "../handoff/switch-intent";

export interface ScheduledOrigin {
  taskId: string;
  executeAt: string;
}

/** A single pending item in the per-session server-side prompt queue, as surfaced on
 *  the wire by `queue-updated`. `textPreview` is truncated server-side (~120 chars). */
export interface QueuedItemInfo {
  id: string;
  textPreview: string;
  enqueuedAt: string;
  /** v0.4: present ONLY for a reserved-but-not-started peer interrupt
   *  (snapshot-first item). Additive and backward compatible. */
  kind?: "interrupt";
}

export type ControlEvent =
  | { type: "turn-output"; chatKey: string; sessionAlias: string; chunk: string; conversation?: ConversationTurnCorrelation }
  // `prompt`/`scheduled` are populated only for turns started by a fired scheduled
  // task (relay channel), or a turn drained from the queue, letting the hub persist
  // the inbound prompt and the web badge it. A drained turn carries `queueItemId` so
  // the web can move its original optimistic bubble to the actual execution point.
  // `nodeId` is this core's durable identity for the prompt turn, carried so the
  // hub can stamp the inbound row and the web can fork at that exact node.
  | { type: "turn-started"; chatKey: string; sessionAlias: string; prompt?: string; scheduled?: ScheduledOrigin; queueItemId?: string; promptRequestId?: string; nodeId?: string; peerOrigin?: PeerTurnOrigin; conversation?: ConversationTurnCorrelation }
  // Full ordered snapshot (replace-latest) of the pending prompt queue for a session,
  // emitted on every enqueue/drain/cancel.
  | { type: "queue-updated"; chatKey: string; sessionAlias: string; items: QueuedItemInfo[] }
  | { type: "tool-event"; chatKey: string; sessionAlias: string; event: ToolUseEvent; conversation?: ConversationTurnCorrelation }
  | { type: "turn-thought"; chatKey: string; sessionAlias: string; chunk: string; conversation?: ConversationTurnCorrelation }
  | { type: "plan"; chatKey: string; sessionAlias: string; entries: PlanEntry[]; conversation?: ConversationTurnCorrelation }
  // Context-usage meter: `used` tokens in context, `size` total context window. Replace-latest.
  | { type: "turn-usage"; chatKey: string; sessionAlias: string; used: number; size: number; cost?: UsageCost; breakdown?: UsageBreakdown; conversation?: ConversationTurnCorrelation }
  // Agent-advertised slash commands (e.g. /compact). Session-scoped, replace-latest.
  | { type: "agent-commands"; chatKey: string; sessionAlias: string; commands: AgentCommand[]; conversation?: ConversationTurnCorrelation }
  // `text` carries the final reply text on success so a relay hub that lost the turn's
  // streamed chunks (e.g. hub restart mid-turn) can still persist the answer. Omitted on
  // failure paths (`errorMessage` already covers them).
  | { type: "turn-finished"; chatKey: string; sessionAlias: string; ok: boolean; errorMessage?: string; cancelled?: boolean; text?: string; silent?: boolean; peerOrigin?: PeerTurnOrigin; conversation?: ConversationTurnCorrelation }
  // Toast-only overflow tip for relay-web. Channel-relay maps this to
  // instance.notice kind "queue-overflow"; it is not forwarded as a control-event
  // and must never become a chat/history row.
  | { type: "queue-overflow-tip"; chatKey: string; sessionAlias: string; confirmed: boolean; text: string }
  // Present only after a successful create/attach lifecycle. Identifies the exact public
  // session incarnation whose transport is ready; ordinary list changes omit both.
  | { type: "sessions-changed"; readySessionAlias?: string; readyTransportSession?: string; sessionAlias?: string; consumedRevision?: number; pendingSwitch?: SwitchIntentRecord; effectiveTarget?: SwitchTarget }
  // The set of configured workspaces changed (e.g. a separate `xacpx workspace add`
  // CLI process edited config.json, or a `/config` mutation). Carries no payload;
  // structured consumers re-fetch the workspace list.
  | { type: "workspaces-changed" }
  // Automatic collaboration was switched through `control.conversations.router.set`.
  // Carries no payload; structured consumers re-read the router availability.
  | { type: "conversation-router-changed" }
  | { type: "scheduled-changed"; chatKey: string }
  // Recovered prior conversation for a freshly-attached native session, so the hub can
  // seed it into history. `sessionAlias` is the display alias the web loads history by.
  | { type: "session-history"; chatKey: string; sessionAlias: string; messages: NativeHistoryMessage[] }
  // Durable ordinary-Session engine boundary. Emitted after the switched turn's
  // finish row so it can never separate a received peer card from its reply.
  | {
      type: "session-agent-switch";
      chatKey: string;
      sessionAlias: string;
      text: string;
      agentSwitch: ConversationAgentSwitchMetadata;
      /** Present only when this turn actually retired the claimed intent. */
      consumedRevision?: number;
    }
  // Interactive terminal byte stream (web terminal). Emitted directly by
  // TerminalService — NOT an agent-turn callback, so it does not traverse
  // command-router/handlers. `seq` is a per-terminal monotonic counter for v2 replay.
  | { type: "terminal-output"; terminalId: string; seq: number; data: string }
  | { type: "terminal-exit"; terminalId: string; code: number }
  | { type: "orchestration-changed" }
  | { type: "agent-message"; chatKey?: string; sessionAlias: string; message: PeerMessageHistoryEntry }
  // v0.3: completion-status PATCH for an already-persisted sender card. Carries
  // only the correlation id and the new terminal status — never a rebuilt
  // PeerMessageHistoryEntry — so the durable row's content/peer/mode survive
  // daemon restarts and outbound-cache eviction.
  | { type: "agent-message-completion"; sessionAlias: string; messageId: string; completionStatus: "completed" | "failed" | "cancelled" }
  | { type: "bots-changed" }
  | { type: "conversations-changed" }
  | { type: "conversation-topic-changed"; topic: TopicSummaryDto }
  | { type: "conversation-message"; message: ConversationMessageDto }
  | { type: "conversation-run-changed"; run: ConversationRunDto }
  | { type: "member-turn-started"; run: ConversationRunDto; memberTurn: MemberTurnSummaryDto }
  | { type: "member-turn-finished"; run: ConversationRunDto; memberTurn: MemberTurnSummaryDto };

export type ControlEventListener = (event: ControlEvent) => void;

export interface ControlEventBus {
  subscribe(listener: ControlEventListener): () => void;
  emit(event: ControlEvent): void;
}

export function createControlEventBus(logger?: AppLogger): ControlEventBus {
  const listeners = new Set<ControlEventListener>();
  return {
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    emit(event) {
      for (const listener of [...listeners]) {
        try {
          listener(event);
        } catch (error) {
          void logger?.error("control.event_listener_failed", "control event listener threw", {
            eventType: event.type,
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }
    },
  };
}
