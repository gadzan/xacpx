import { bindDirectExecutionMetadata } from "../conversations/group-execution-metadata";
import path from "node:path";
import { randomUUID } from "node:crypto";
import type { ControlServiceDeps } from "./control-service";
import type { ConversationTurnCorrelation } from "./conversation-control-dtos";
import { bindGroupExecutionMetadata, GroupExecutionOutcomeUnknownError } from "../conversations/group-execution-metadata";
import type { ScheduledOrigin } from "./control-event-bus";
import type { PromptAttachmentRef } from "@ganglion/xacpx-relay-protocol";
import type { ToolUseEvent } from "../channels/types";
import type { ChatRequest } from "../weixin/agent/interface.js";
import { ToolEventBatcher } from "./tool-event-batcher";
import type { AgentMessageCompletion } from "../orchestration/agent-messaging-types";
import type { PermissionInteractionOrigin } from "../permissions/permission-types.js";
import { buildPeerCompletionPrompt } from "../orchestration/agent-message-completion";
import { renderDirectMentionsBlock } from "../conversations/direct-input-metadata";
import { commandEpoch, rememberAdvertisedCommands } from "../conversations/advertised-commands";
import { markTrustedConversationAgentRequest } from "../conversations/trusted-conversation-agent-request";
import {
  toErrorMessage,
  buildControlMetadata,
  TURN_IDLE_TIMEOUT_REASON,
  type PeerTurnOrigin,
  type TrustedPeerEnvelope,
} from "./turn-support";
import { isKnownXacpxCommandText } from "../commands/command-list";
import { sessionForkPromptDigest } from "../sessions/session-fork-node";

export interface TurnRequest {
  groupExecutionToken?: string;
  directExecutionToken?: string;
  directMentionContext?: import("../conversations/direct-input-metadata").ResolvedDirectMention[];
  chatKey: string;
  sessionAlias: string;
  boundSessionAlias?: string;
  text: string;
  senderId: string;
  isOwner?: boolean;
  /** Explicit turn provenance, set by the producer; only "human" may mint permission interactions. */
  turnOrigin: PermissionInteractionOrigin;
  /** Trusted permission return route when it differs from isolation `chatKey`. */
  permissionChatKey?: string;
  senderName?: string;
  accountId?: string;
  // Extra fields stamped onto turn-started for scheduled-origin turns. `queueItemId`
  // is set only for a drained queue head so the web can reconcile the badge.
  turnStarted?: { prompt?: string; scheduled?: ScheduledOrigin; queueItemId?: string; promptRequestId?: string };
  conversation?: ConversationTurnCorrelation;
  media?: PromptAttachmentRef[];
  agentMentions?: Array<{ range: [number, number]; handle: string }>;
  allowRestoreArchived?: boolean;
  preserveCoordinatorRoute?: boolean;
  peerOrigin?: PeerTurnOrigin;
  /** v0.3 structured system completion — the runner builds the trusted
   *  envelope server-side after disarming user text (see chatText composition). */
  trustedPeerCompletion?: AgentMessageCompletion;
  /** Trusted peer wrapper; text is disarmed before this is composed. */
  trustedPeerEnvelope?: TrustedPeerEnvelope;
}

export interface TurnResult {
  ok: boolean;
  /** Core Group transport failed without proven terminal evidence. */
  unknown?: boolean;
  blockedReason?: "human-authority-required" | "human-authority-unknown";
  text?: string;
  errorMessage?: string;
  /** Proven abort or typed Group Runtime cancellation. Idle-timeout aborts omit this. */
  cancelled?: boolean;
  // Inputs for the post-turn `sessions-changed` detection (a transport session that moved
  // during the turn — archived-restore or `/clear`). The CALLER performs the getSession
  // compare, not run(), because it must happen AFTER the caller sets `draining`: that await
  // window has to stay guarded so an aborted turn with a queued item cannot let a fresh
  // prompt race in. Set only when the turn ran past useSession with a prior session captured.
  postTurnDetection?: { internalAlias: string; priorTransportSession: string };
}

// Runs the per-turn execution body: session bind, turn-started, media sandboxing,
// stream/batched paragraph reconstruction, the agent.chat drive with all event
// emissions, and turn-finished. It also captures the pre-turn session state and
// returns it (postTurnDetection) so the CALLER can detect a transport session that
// moved (archived-session restore or `/clear`) during the turn — run() does not do
// that compare itself, see TurnResult.postTurnDetection.
//
// Contract: run() signals turn failure by RESOLVING with { ok: false, errorMessage }
// (session-bind and agent-drive failures are caught internally), never by rejecting —
// so TurnQueue can settle/advance the queue in a plain finally without a catch.
//
// Holds no concurrency state of its own — the inFlight/queues/draining lifecycle
// lives in TurnQueue, which decides whether to call run() at all.
export interface SessionTurnRunnerDeps
  extends Pick<
    ControlServiceDeps,
    "agent" | "sessions" | "events" | "uploadStore" | "sessionWarmth" | "sessionForks"
  > {
  resolveAgentTarget?: (handle: string) => Promise<{
    handle: string;
    displayName?: string;
    agent: string;
    workspace?: string;
  } | null>;
  agentMessaging?: Pick<
    NonNullable<ControlServiceDeps["agentMessaging"]>,
    "resolveTargetByHandle" | "getPublishedEndpoints"
  >;
}


export function disarmUserDirectiveTags(text: string): string {
  return text
    .replace(/<(\/?)xacpx-([^>]*)>/gi, "&lt;$1xacpx-$2&gt;")
    .replace(/<(\/?)xacpx-/gi, "&lt;$1xacpx-");
}

export function buildCollaborationDirective(
  targets: Array<{
    handle: string;
    displayName?: string;
    agent: string;
    workspace?: string;
  }>,
): string {
  const targetXmls = targets.map((target) => {
    const displayName = target.displayName || target.agent;
    const workspace = target.workspace || "";
    return [
      "  <target",
      `    handle="${escapeXmlAttribute(target.handle)}"`,
      `    display-name="${escapeXmlAttribute(displayName)}"`,
      `    agent="${escapeXmlAttribute(target.agent)}"`,
      `    workspace="${escapeXmlAttribute(workspace)}"`,
      "  />",
      "  <instruction>",
      `    The user explicitly directed to coordinate with @${escapeXmlAttribute(displayName)}.`,
      "    Use the `agent_send` tool targeting this handle or selector.",
      "  </instruction>",
    ].join("\n");
  });

  return [
    '<xacpx-collaboration-directive origin="xacpx-server">',
    ...targetXmls,
    "</xacpx-collaboration-directive>",
  ].join("\n");
}

function escapeXmlAttribute(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

/** Whitespace-free form, used ONLY to decide whether a transport re-sent content
 *  we already streamed. Batched transports re-join their trimmed segments with a
 *  single newline while the display re-inserts "\n\n", so the separator differs
 *  even though the answer does not. */
function squeezeWhitespace(text: string): string {
  return text.replace(/\s+/g, "");
}

/** True when `char` may sit at the seam of two independently truncated fragments
 *  without cutting a word in half: whitespace, punctuation, or a string edge. */
function isSeamBoundary(char: string | undefined): boolean {
  return char === undefined || /[\s\p{P}]/u.test(char);
}

/** Index in `text` just past its `count`-th non-whitespace character, so a
 *  whitespace-insensitive match can slice the ORIGINAL transport text and keep
 *  the separators it chose. */
function indexAfterSqueezed(text: string, count: number): number {
  let consumed = 0;
  for (let at = 0; at < text.length; at += 1) {
    if (consumed === count) return at;
    if (!/\s/.test(text[at]!)) consumed += 1;
  }
  return text.length;
}

/**
 * Return the part of a transport's trailing `tail` that still has to be appended
 * to what we already streamed — the empty string when the tail is a repeat.
 *
 * `sent` is the RAW reply-chunk concatenation, never the display text: batched
 * segments lose their paragraph breaks, and the display re-inserts "\n\n" only
 * for rendering. Comparisons therefore trim trailing whitespace and, where the
 * transport merely re-joined its own segments, ignore whitespace entirely — but
 * slices always come from the original `tail`, so its breaks survive.
 *
 * A fuzzy seam overlap is accepted only when it begins at whitespace or
 * punctuation. A mid-word coincidence ("Done" ← "one more thing") would silently
 * swallow characters, so those tails are appended whole instead.
 */
export function dedupeStreamedSuffix(sent: string, tail: string): string {
  const tailCmp = tail.trimEnd();
  if (!tailCmp) return "";
  const sentCmp = sent.trimEnd();
  if (!sentCmp) return tail;

  let suffix: string;
  if (tail.startsWith(sent)) {
    // Exact continuation: keep the tail's own text, minus the streamed prefix.
    suffix = tail.slice(sent.length);
  } else if (tailCmp.endsWith(sentCmp) && isSeamBoundary(tailCmp[tailCmp.length - sentCmp.length - 1])) {
    // The tail re-sends the whole streamed answer BEHIND a prefix (a summary).
    // Emit only that prefix: appending the tail wholesale would duplicate the answer.
    suffix = tailCmp.slice(0, tailCmp.length - sentCmp.length).trimEnd();
  } else if (squeezeWhitespace(tailCmp) === squeezeWhitespace(sentCmp)) {
    // Same answer, different separators (see squeezeWhitespace): nothing to append.
    suffix = "";
  } else if (tailCmp.startsWith(sentCmp)) {
    suffix = tail.slice(sentCmp.length);
  } else if (squeezeWhitespace(tailCmp).startsWith(squeezeWhitespace(sentCmp))) {
    suffix = tail.slice(indexAfterSqueezed(tail, squeezeWhitespace(sentCmp).length));
  } else {
    // Not a repeat this code can prove. Transports also return a bare DELTA here
    // (the bridge slices the settled text past what it already streamed), so a
    // seam guess truncates a legitimate tail. Append the whole tail.
    suffix = tail;
  }
  // A whitespace-only remainder adds nothing: the separator already reached the
  // display, and emitting it again would widen the gap on every turn.
  return suffix.trim() ? suffix : "";
}

/** Approximate displayable size of a tool event, for the batcher's growth check.
 *  Deliberately cheap and total: the batcher only needs to know whether the payload
 *  grew enough to be worth a publish, not its exact byte count. Never throws on a
 *  malformed event — a bad frame must not abort the turn. */
function toolEventPayloadSize(event: ToolUseEvent): number {
  let size = event.toolName?.length ?? 0;
  size += event.summary?.length ?? 0;
  if (typeof event.rawOutput === "string") size += event.rawOutput.length;
  if (Array.isArray(event.content)) size += event.content.length;
  return size;
}

export class SessionTurnRunner {
  constructor(private readonly deps: SessionTurnRunnerDeps) {}
  /** Take the target's one-time portable-fork handoff and consume it. Absent
   *  store or a known xacpx command turn leaves the window untouched. */
  private takeForkHandoff(
    req: TurnRequest,
    internalAlias: string | undefined,
    userText: string,
  ): string | undefined {
    const store = this.deps.sessionForks;
    if (!store || !internalAlias || !userText.trim()) return undefined;
    if (isKnownXacpxCommandText(userText)) return undefined;
    const logicalSessionId =
      this.deps.sessions.getLogicalSessionRecord?.(internalAlias)?.logical_session_id;
    if (!logicalSessionId) return undefined;
    return store.takeHandoff(logicalSessionId, new Date().toISOString())?.text;
  }

  private async resolveMentionTarget(handle: string): Promise<{
    handle: string;
    displayName?: string;
    agent: string;
    workspace?: string;
  } | null> {
    if (this.deps.resolveAgentTarget) {
      return await this.deps.resolveAgentTarget(handle);
    }
    if (this.deps.agentMessaging?.resolveTargetByHandle) {
      return await this.deps.agentMessaging.resolveTargetByHandle(handle);
    }
    if (this.deps.agentMessaging?.getPublishedEndpoints) {
      const endpoints = await this.deps.agentMessaging.getPublishedEndpoints();
      const match = endpoints.find(
        (e) => `agent:${e.nodeId}:${e.endpointId}` === handle,
      );
      if (match) {
        return {
          handle,
          displayName: match.displayName,
          agent: match.agent,
          workspace: match.workspace,
        };
      }
    }
    return null;
  }

  async run(req: TurnRequest, signal: AbortSignal, onActivity?: () => void): Promise<TurnResult> {
    // Sending to an archived session restores it (useSession clears `archived`), and
    // `/clear` (session.reset) recreates the transport session under the same alias — both
    // mutate the session row, but neither useSession nor the reset handler emits an event.
    // Capture the pre-turn state here so we can detect the transition afterwards and emit
    // `sessions-changed`, otherwise the dashboard keeps showing a stale archived badge /
    // transport+native binding on the row until the next unrelated refresh.
    let internalAlias: string | undefined;
    let wasArchived = false;
    let priorTransportSession: string | undefined;
    try {
      internalAlias =
        req.boundSessionAlias ??
        (await this.deps.sessions.resolveAliasForChat(req.chatKey, req.sessionAlias));
      const prior = await this.deps.sessions.getSession(internalAlias);
      wasArchived = prior?.archived === true;
      priorTransportSession = prior?.transportSession;
    } catch (error) {
      // Trusted Conversation execution must carry an exact resolved session
      // identity into the Router. A routing failure here cannot safely fall
      // back to the mutable chat current_session.
      if (req.conversation && !internalAlias) {
        return { ok: false, errorMessage: toErrorMessage(error) };
      }
      /* best-effort: a post-resolution detection failure just means no badge refresh */
    }
    if (req.allowRestoreArchived === false && wasArchived) {
      return { ok: false, errorMessage: "session-archived" };
    }
    if (!req.boundSessionAlias) {
      try {
        await this.deps.sessions.useSession(req.chatKey, req.sessionAlias);
      } catch (error) {
        // This turn never really started, but it still holds the concurrency slot in
        // ControlService. Just report the failure — the caller settles/advances the
        // queue around this call so a transient bind failure on a *drained* head does
        // not strand the items behind it.
        return { ok: false, errorMessage: toErrorMessage(error) };
      }
    }
    if (wasArchived) {
      this.deps.events.emit({ type: "sessions-changed" });
    }
    if (internalAlias && this.deps.sessionWarmth) {
      // This prompt is about to spawn (or reuse) the warm queue owner — correct
      // the tracker now so the cold indicator clears without waiting for a poll.
      const bound = await this.deps.sessions.getSession(internalAlias).catch(() => null);
      if (bound) this.deps.sessionWarmth.markWarm(bound);
    }

    // Node-fork identity: minted only when this daemon records turn nodes, and
    // carried to the hub so the web can name this exact prompt as a fork point.
    // A turn with no logical identity gets none, so no row ever offers an id
    // this core cannot resolve. Media prompts get none either: the acpx record
    // interleaves image markers into the user text, so the recorded digest
    // could never match and the row would offer a fork that always fails.
    const nodeSessionId = this.deps.sessionForks && internalAlias
      ? this.deps.sessions.getLogicalSessionRecord?.(internalAlias)?.logical_session_id
      : undefined;
    const nodeId = nodeSessionId && (req.media?.length ?? 0) === 0 ? randomUUID() : undefined;
    this.deps.events.emit({
      type: "turn-started",
      chatKey: req.chatKey,
      sessionAlias: req.sessionAlias,
      ...(req.turnStarted?.prompt ? { prompt: req.turnStarted.prompt } : {}),
      ...(req.turnStarted?.scheduled ? { scheduled: req.turnStarted.scheduled } : {}),
      ...(req.turnStarted?.queueItemId ? { queueItemId: req.turnStarted.queueItemId } : {}),
      ...(req.turnStarted?.promptRequestId ? { promptRequestId: req.turnStarted.promptRequestId } : {}),
      ...(nodeId ? { nodeId } : {}),
      ...(req.peerOrigin ? { peerOrigin: req.peerOrigin } : {}),
      ...(req.conversation ? { conversation: req.conversation } : {}),
    });
    // Stream-mode sessions (replyMode "stream") get raw token streaming: the transport
    // forwards chunks verbatim (paragraph breaks intact), so we concatenate as-is.
    // Batched sessions get pre-split, trimmed paragraph segments instead — there the
    // original "\n\n" is gone, and both turn-output consumers (web live view + hub
    // history buffer) simply concatenate, running paragraphs together on one line. For
    // those we re-insert the break between segments so live and history stay identical.
    const streamMode = await this.resolveStreamMode(req.chatKey, req.sessionAlias);
    let emittedChunk = false;
    // Accumulate the ACTUAL normalized chunks sent on the wire. A streaming adapter
    // often leaves `response.text` undefined (or partial), so the relay hub's
    // no-buffer fallback must not depend on it — turn-finished.text is this full
    // concatenation, exactly what a live-view consumer accumulated from turn-output.
    let finalText = "";
    // Raw reply chunks, concatenated with NO reconstructed separator. This is the
    // only honest baseline for "what has the transport already sent": finalText
    // carries the batched "\n\n" above, so comparing a trailing response against
    // it would miss a re-sent answer and duplicate it.
    let sentText = "";
    // Verbatim chunks continue streamed text: no batched "\n\n" separator.
    const emitChunk = (chunk: string, verbatim = false) => {
      if (!chunk) return;
      const output = !verbatim && !streamMode && emittedChunk ? `\n\n${chunk}` : chunk;
      finalText += output;
      this.deps.events.emit({
        type: "turn-output",
        chatKey: req.chatKey,
        sessionAlias: req.sessionAlias,
        chunk: output,
        ...(req.conversation ? { conversation: req.conversation } : {}),
      });
      emittedChunk = true;
    };
    // Defense-in-depth: the two-phase upload sandbox is meant to be the only source of
    // attachment bytes (the web flow echoes back the path control.upload returned, which
    // lives under the sandbox root). Drop any media ref whose resolved filePath escapes
    // that root so a caller cannot point the agent at an arbitrary absolute path. Only
    // touch the upload store when a turn actually carries media — a plain prompt turn
    // has no attachments and must not depend on the store being present.
    const incomingMedia = req.media ?? [];
    const sandboxedMedia = incomingMedia.length
      ? (() => {
          const uploadRoot = path.resolve(this.deps.uploadStore.root);
          const kept = incomingMedia.filter((ref) => {
            const resolved = path.resolve(ref.filePath);
            return resolved === uploadRoot || resolved.startsWith(uploadRoot + path.sep);
          });
          const dropped = incomingMedia.length - kept.length;
          if (dropped > 0) {
            console.warn(
              `[control] dropped ${dropped} media ref(s) with filePath outside the upload sandbox`,
            );
          }
          return kept;
        })()
      : incomingMedia;
    const chatMedia = sandboxedMedia.map((ref) => ({
      kind: ref.kind,
      filePath: ref.filePath,
      mimeType: ref.mimeType,
      ...(ref.fileName ? { fileName: ref.fileName } : {}),
      sizeBytes: ref.size,
      source: {
        channelId: "relay",
        accountId: req.accountId ?? "control",
        chatKey: req.chatKey,
        messageId: ref.id,
      },
    }));
    const disarmedUserText = disarmUserDirectiveTags(req.text);
    let chatText = disarmedUserText;
    if (req.agentMentions && req.agentMentions.length > 0) {
      const resolvedTargets: Array<{
        handle: string;
        displayName?: string;
        agent: string;
        workspace?: string;
      }> = [];
      const seen = new Set<string>();
      for (const mention of req.agentMentions) {
        if (!mention.handle || seen.has(mention.handle)) continue;
        seen.add(mention.handle);
        try {
          const target = req.directMentionContext !== undefined
            ? req.directMentionContext.find(m => m.handle === mention.handle)
            : await this.resolveMentionTarget(mention.handle);
          if (target) {
            resolvedTargets.push(target);
          }
        } catch {
          // ignore lookup errors gracefully
        }
      }
      if (resolvedTargets.length > 0) {
        const directive = buildCollaborationDirective(resolvedTargets);
        chatText = disarmedUserText
          ? `${directive}\n\n<user-prompt>\n${disarmedUserText}\n</user-prompt>`
          : directive;
        // Human @ mentions of sessions keep their own roster: the directive
        // above routes the model, this block preserves session identity for
        // the orchestration layer. Bot-only mentions leave text untouched.
        const sessionMentions = (req.directMentionContext ?? []).filter((m) => m.sessionAlias !== undefined);
        if (sessionMentions.length > 0) {
          chatText = `${chatText}\n\n${renderDirectMentionsBlock(sessionMentions)}`;
        }
      }
    }
    // v0.3 trusted completion envelope: composed HERE, after user text was
    // disarmed, so the server-owned wrapper keeps its provenance (user-typed
    // <xacpx-*> tags were escaped above and can never produce this shape).
    if (req.trustedPeerCompletion) {
      const envelope = buildPeerCompletionPrompt(req.trustedPeerCompletion);
      chatText = chatText ? `${chatText}\n\n${envelope}` : envelope;
    }
    if (req.trustedPeerEnvelope) {
      chatText = `${req.trustedPeerEnvelope.prefix}${chatText}${req.trustedPeerEnvelope.suffix}`;
    }
    // P2-1: coalesce high-frequency tool frames at the turn boundary. The batcher
    // preserves arrival order and flushes before turn-finished on every exit path,
    // so no step is lost or reordered relative to the unbatched stream.
    const toolBatcher = new ToolEventBatcher<ToolUseEvent>({
      emit: (event) => {
        this.deps.events.emit({
          type: "tool-event",
          chatKey: req.chatKey,
          sessionAlias: req.sessionAlias,
          event,
          ...(req.conversation ? { conversation: req.conversation } : {}),
        });
      },
    }, (event) => event.toolCallId, (event) => event.status, (event) => toolEventPayloadSize(event));
    const advertisementIdentity=req.conversation?.botId ? {conversationId:req.conversation.conversationId,topicId:req.conversation.topicId,botId:req.conversation.botId} : undefined;
    const advertisementEpoch=advertisementIdentity ? commandEpoch(advertisementIdentity) : undefined;
    let releaseGroupMetadata: (() => void) | undefined;
    try {
      const metadata = {
        ...buildControlMetadata(req.senderId, req.isOwner, req.boundSessionAlias ?? (req.conversation ? internalAlias : undefined), req.preserveCoordinatorRoute, req.turnOrigin),
        ...(req.permissionChatKey ? { permissionChatKey: req.permissionChatKey } : {}),
        ...(req.senderName ? { senderName: req.senderName } : {}),
        ...(req.directExecutionToken ? { directExecutionToken: req.directExecutionToken } : {}),
        ...(req.groupExecutionToken ? { groupExecutionToken: req.groupExecutionToken } : {}),
      };
      if (req.directExecutionToken && req.conversation && req.boundSessionAlias) {
        const owned = this.deps.sessions.getLogicalSessionRecord?.(req.boundSessionAlias);
        if (!owned?.logical_session_id) throw new Error("Direct execution lost logical identity");
        releaseGroupMetadata = bindDirectExecutionMetadata(metadata, {...req.conversation, sessionAlias: req.boundSessionAlias, logicalSessionId: owned.logical_session_id, executionToken: req.directExecutionToken});
      }
      if (req.groupExecutionToken && req.conversation && req.boundSessionAlias) {
        const owned = this.deps.sessions.getLogicalSessionRecord?.(req.boundSessionAlias);
        if (!owned?.logical_session_id) throw new Error("Group execution lost its logical session identity");
        releaseGroupMetadata = bindGroupExecutionMetadata(metadata, { ...req.conversation, sessionAlias: req.boundSessionAlias,
          logicalSessionId: owned.logical_session_id, executionToken: req.groupExecutionToken });
      }
      const chatRequest: ChatRequest = {
        accountId: req.accountId ?? "control",
        conversationId: req.chatKey,
        text: chatText,
        metadata,
        abortSignal: signal,
        ...(chatMedia.length > 0 ? { media: chatMedia } : {}),
        reply: async (chunk) => {
          onActivity?.();
          sentText += chunk;
          emitChunk(chunk);
        },
        onToolEvent: (event) => {
          onActivity?.();
          toolBatcher.offer(event);
        },
        onThought: (chunk) => {
          onActivity?.();
          this.deps.events.emit({
            type: "turn-thought",
            chatKey: req.chatKey,
            sessionAlias: req.sessionAlias,
            chunk,
            ...(req.conversation ? { conversation: req.conversation } : {}),
          });
        },
        onPlan: (entries) => {
          onActivity?.();
          this.deps.events.emit({
            type: "plan",
            chatKey: req.chatKey,
            sessionAlias: req.sessionAlias,
            entries,
            ...(req.conversation ? { conversation: req.conversation } : {}),
          });
        },
        onUsage: (usage) => {
          onActivity?.();
          this.deps.events.emit({
            type: "turn-usage",
            chatKey: req.chatKey,
            sessionAlias: req.sessionAlias,
            used: usage.used,
            size: usage.size,
            ...(usage.cost ? { cost: usage.cost } : {}),
            ...(usage.breakdown ? { breakdown: usage.breakdown } : {}),
            ...(req.conversation ? { conversation: req.conversation } : {}),
          });
        },
        onCommands: (commands) => {
          if(signal.aborted || advertisementIdentity && commandEpoch(advertisementIdentity)!==advertisementEpoch)return;
          onActivity?.();
          const correlation = req.conversation;
          if (correlation?.botId) {
            rememberAdvertisedCommands({
              conversationId: correlation.conversationId,
              topicId: correlation.topicId,
              botId: correlation.botId,
            }, commands);
          }
          this.deps.events.emit({
            type: "agent-commands",
            chatKey: req.chatKey,
            sessionAlias: req.sessionAlias,
            commands,
            ...(req.conversation ? { conversation: req.conversation } : {}),
          });
        },
      };
      if (req.conversation) {
        markTrustedConversationAgentRequest(chatRequest, req.conversation);
      }
      const forkHandoff = this.takeForkHandoff(req, internalAlias, disarmedUserText);
      if (forkHandoff) chatRequest.text = `${forkHandoff}\n\n${chatRequest.text}`;
      if (nodeId && nodeSessionId) {
        // Recorded AFTER every server-side prompt transformation (mentions,
        // handoff injection) so the digest is of the exact text the acpx record
        // stores. `nodeId` is only minted for text prompts, so the media skip
        // lives in one place.
        try {
          this.deps.sessionForks?.recordTurnNode({
            nodeId,
            sessionId: nodeSessionId,
            promptDigest: sessionForkPromptDigest(chatRequest.text),
            createdAt: new Date().toISOString(),
          });
        } catch {
          /* node fork stays unavailable for this turn; the head fork still works */
        }
      }
      const response = await this.deps.agent.chat(chatRequest);
      if (response.text && !response.silent) {
        // Transports may stream the answer and return it again: emit only the unsent
        // suffix. `sentText` (raw chunks) is the comparison baseline — finalText holds
        // the reconstructed display separators and would hide a re-sent answer.
        const suffix = dedupeStreamedSuffix(sentText, response.text);
        if (suffix) {
          // The suffix continues the on-screen text only when the tail begins with
          // what was already sent (whitespace-insensitive: batched segments lose
          // their breaks). A summary prefix does not, so it gets its own paragraph.
          const continues = squeezeWhitespace(response.text)
            .startsWith(squeezeWhitespace(sentText));
          emitChunk(suffix, continues);
        }
      }
      // Flush any held tool frames BEFORE turn-finished so the hub's persisted row
      // and the web's live transcript end with the complete, ordered step list.
      toolBatcher.flush();
      this.deps.events.emit({
        type: "turn-finished",
        chatKey: req.chatKey,
        sessionAlias: req.sessionAlias,
        ok: true,
        // Carry the accumulated reply text (all emitted chunks + the trailing
        // response.text) so a relay hub that missed the streamed chunks can still
        // persist the FULL answer — response.text alone is unreliable for streaming
        // adapters (often undefined or the last segment only).
        // Silent overflow tips omit text when nothing was streamed so the hub
        // does not persist a blank out row.
        ...(finalText !== "" || !response.silent ? { text: finalText } : {}),
        ...(response.silent ? { silent: true } : {}),
        ...(req.peerOrigin ? { peerOrigin: req.peerOrigin } : {}),
        ...(req.conversation ? { conversation: req.conversation } : {}),
      });
      return {
        ok: true,
        // Conversation settlement persists this result as the public Bot reply.
        // Streaming transports have already delivered their answer via reply(),
        // leaving response.text empty; preserve the same full text as the events.
        text: req.conversation ? finalText : response.text,
        ...(internalAlias && priorTransportSession
          ? { postTurnDetection: { internalAlias, priorTransportSession } }
          : {}),
      };
    } catch (error) {
      // A watchdog inactivity-timeout abort (controller.abort(TURN_IDLE_TIMEOUT_REASON)) surfaces
      // as an error with a fixed timeout message and is NOT flagged `cancelled` — that keeps
      // it distinct from a user Stop (which aborts with no reason → cancelled:true).
      const timedOut = signal.reason === TURN_IDLE_TIMEOUT_REASON;
      const errorMessage = timedOut ? "Turn timed out due to inactivity" : toErrorMessage(error);
      // A provider's typed permission failure is evidence of a blocked
      // non-human step. It does not prove that a human would be allowed, so
      // preserve that uncertainty rather than guessing from error text.
      const code = error && typeof error === "object" && "code" in error ? error.code : undefined;
      const cancelled = !timedOut && (signal.aborted
        || (!!req.groupExecutionToken && code === "RUNTIME_TURN_CANCELLED"));
      const blockedReason = req.conversation && req.turnOrigin !== "human" && !signal.aborted
        && (code === "RUNTIME_PERMISSION_DENIED" || code === "PERMISSION_DENIED")
        ? "human-authority-unknown" as const : undefined;
      toolBatcher.flush();
      this.deps.events.emit({
        type: "turn-finished",
        chatKey: req.chatKey,
        sessionAlias: req.sessionAlias,
        ok: false,
        errorMessage,
        ...(cancelled ? { cancelled: true } : {}),
        ...(req.peerOrigin ? { peerOrigin: req.peerOrigin } : {}),
        ...(req.conversation ? { conversation: req.conversation } : {}),
      });
      return {
        ok: false,
        errorMessage,
        ...(error instanceof GroupExecutionOutcomeUnknownError ? { unknown: true } : {}),
        ...(blockedReason ? { blockedReason } : {}),
        ...(cancelled ? { cancelled: true } : {}),
        ...(internalAlias && priorTransportSession
          ? { postTurnDetection: { internalAlias, priorTransportSession } }
          : {}),
      };
    } finally {
      releaseGroupMetadata?.();
    }
    // NB: no `finally` doing the post-turn `sessions-changed` getSession here — that compare
    // is deliberately the caller's job (see TurnResult.postTurnDetection), so it runs after
    // `draining` is set and the await window stays guarded.
  }

  /** Resolve a chat-scoped display alias to its ResolvedSession and read whether it is
   *  in stream reply mode. Best-effort: any resolution failure falls back to batched
   *  paragraph reconstruction (the pre-existing default). */
  private async resolveStreamMode(chatKey: string, sessionAlias: string): Promise<boolean> {
    try {
      const internalAlias = await this.deps.sessions.resolveAliasForChat(chatKey, sessionAlias);
      const resolved = await this.deps.sessions.getSession(internalAlias);
      return (resolved?.effectiveReplyMode ?? resolved?.replyMode) === "stream";
    } catch {
      return false;
    }
  }
}
