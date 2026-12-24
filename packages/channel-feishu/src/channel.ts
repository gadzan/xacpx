import path from "node:path";
import { createConversationExecutor, resolveTurnLane, toDisplaySessionAlias } from "xacpx/plugin-api";
import type {
  ChannelStartInput,
  ChannelElicitationDecision,
  ChannelElicitationRequest,
  ConversationExecutor,
  SessionService,
  ActiveTurnRegistry,
  CoordinatorMessageInput,
  CreateChannelDeps,
  ScheduledChannelMessageInput,
  MessageChannelRuntime,
  OrchestrationDeliveryCallbacks,
  ChannelRuntimeStatusFact,
  ChannelVerifyOutcome,
} from "xacpx/plugin-api";
import type { FeishuChannelConfig, FeishuResolvedAccountConfig } from "./config.js";
import { parseFeishuChannelConfig } from "./config.js";
import type { FeishuMessageEvent, FeishuResourceDescriptor } from "./types.js";
import { createFeishuLarkClient, type FeishuLarkClient } from "./lark-client.js";
import { MessageDedup } from "./message-dedup.js";
import { buildFeishuQueueKey, clearFeishuQueueForAccount } from "./chat-queue.js";
import { buildFeishuCompletionNotice } from "./completion-notice.js";
import { buildFeishuConversationId, buildFeishuRouteMetadata, evaluateFeishuAccessPolicy, parseFeishuConversationId, shouldHandleFeishuMessage } from "./inbound.js";
import { isMessageExpired } from "./message-dedup.js";
import {
  startFeishuCardActionHost,
  type FeishuCardActionCallback,
  type FeishuCardActionRuntime,
} from "./card-action-host.js";
import type { ChannelElicitationMode } from "xacpx/plugin-api";
import { buildCardMessageContent } from "./card/card-builder.js";
import {
  FeishuElicitationRenderer,
  type FeishuCardTransport,
} from "./elicitation-renderer.js";
import type { PendingFeishuElicitation } from "./elicitation-state.js";
import { sendTextFeishu, sendMediaFeishu } from "./send.js";
import type { FeishuMessageClient } from "./send.js";
import { addTypingIndicator, removeTypingIndicator, type FeishuReactionClient, type TypingIndicatorState } from "./typing.js";
import { extractRawTextFromFeishuEvent, isLikelyAbortText } from "./abort-detect.js";
import { clearMessageUnavailableForAccount, isMessageUnavailable, markIfUnavailableError } from "./message-unavailable.js";
import { PermissionNotifier, extractPermissionError, formatPermissionNotice } from "./permission-error.js";
import { t as getMessages, setChannelLocale } from "./i18n/index.js";
import { StreamingCardController, type StreamingCardClient } from "./card/streaming-card-controller.js";
import { RuntimeMediaStore, DEFAULT_ATTACHMENT_MAX_BYTES, DEFAULT_IMAGE_MAX_BYTES, DEFAULT_MAX_ATTACHMENTS_PER_MESSAGE } from "./media-store.js";
import { resolveSafeOutboundMediaPath } from "./outbound-media-safety.js";
import { normalizeMediaArray, type ChannelMediaAttachment } from "./media-types.js";
import { convertFeishuMessageContent, hasFeishuInboundMedia } from "./content-converters.js";
import { downloadFeishuMessageResource } from "./media.js";

// Group-owner lookups cache for 5 minutes: long enough that a busy group
// costs one API call per window, short enough that an ownership transfer
// converges without a restart.
const GROUP_OWNER_CACHE_TTL_MS = 5 * 60 * 1000;
// Failed or ownerless lookups cache a fail-closed sentinel for a much shorter
// window: a misconfigured scope must not cost one REST call per group message,
// while a freshly granted permission still takes effect within seconds.
const GROUP_OWNER_FAILURE_CACHE_TTL_MS = 30 * 1000;

type OrchestrationTaskRecord = Parameters<MessageChannelRuntime["notifyTaskCompletion"]>[0];

interface FeishuChannelDeps extends CreateChannelDeps {
  createClient?: (account: FeishuResolvedAccountConfig) => FeishuLarkClient;
  /**
   * Test seam: replaces the card-callback listener so no socket is opened.
   * Mirrors `createClient`, which does the same for the WS path.
   */
  createCardHost?: (options: {
    config: Extract<FeishuResolvedAccountConfig["cardActions"], object>;
    onAction: (callback: FeishuCardActionCallback) => Promise<{ ok: true } | { ok: false; reason: "unauthorized" | "malformed" | "unsupported" | "internal" }>;
    log?: (event: string, message: string, fields?: Record<string, string | number | boolean | undefined>) => void;
  }) => Promise<FeishuCardActionRuntime>;
}

interface AccountRuntime {
  account: FeishuResolvedAccountConfig;
  client: FeishuLarkClient;
  botOpenId?: string;
  /** IM-018: last COMPLETED ping verdict for this account (in-memory only).
   *  Cancelled probes never write here, so a previous verdict survives. */
  lastVerification?: { result: "verified"; at: number } | { result: "failed"; at: number; errorCode: string };
  /**
   * Card-callback listener, present only when the account configures
   * `cardActions`. Stopped on logout alongside the WS client.
   */
  cardHost?: FeishuCardActionRuntime;
  /**
   * Form renderer for this account, and its pending map. Both are per-account
   * so one account's in-flight form can never be answered through another
   * account's callback channel.
   */
  elicitation?: {
    renderer: FeishuElicitationRenderer;
    pending: Map<string, PendingFeishuElicitation>;
    transport: FeishuCardTransport;
  };
}

interface ActiveTask {
  executionDomain: "session" | "conversation";
  accountId: string;
  chatId: string;
  messageId: string;
  // Open ID of the user who triggered this turn. Used to authorize abort -
  // only the originator (or, in DMs, the only conversation participant) may
  // stop a turn, preventing one user in a shared group from cancelling
  // another's running task.
  senderOpenId: string | undefined;
  chatType: string | undefined;
  // Positive group-owner assertion for this sender (opt-in trustGroupOwner).
  // undefined = not resolved (feature off, non-group chat, or lookup failure);
  // false = resolved and NOT the owner. Only `true` upgrades the turn's
  // metadata to isOwner, mirroring the host's fail-closed contract.
  senderIsOwner: boolean | undefined;
  // INTERNAL session alias this turn was dispatch-bound to (undefined for slash
  // commands or when the sessions service is unavailable). Lets a later
  // `/cancel <alias>` target this in-flight turn and lets completion tracking
  // attribute the turn to its session.
  boundAlias: string | undefined;
  typingState: TypingIndicatorState;
  abortController: AbortController;
  humanStopController: AbortController;
  rootAbortCleanup: (() => void) | null;
  suppressed: boolean;
  cardController: StreamingCardController | null;
}

/**
 * Live accounts that can receive an inbound human turn but CANNOT render a form.
 *
 * `elicitationModes` is CHANNEL-scoped (one answer for the whole plugin) while
 * `requestElicitation` is ACCOUNT-scoped: it resolves the account from the
 * chatKey and throws when that account has no card-callback listener. An account
 * without `cardActions` still starts its WebSocket and still receives messages,
 * so a mixed configuration would advertise a capability that fails on every
 * request routed to the account that lacks a listener.
 *
 * Returns the accounts that create exactly that gap, so the caller can decide
 * capability truthfully rather than advertising `some()`.
 */
/**
 * IM-018: classify a failed bot ping to a desensitized code. A numeric
 * HTTP status on the error wins (401/403 auth, 429/5xx network);
 * otherwise fall back to message shape. Raw messages (which may embed
 * credentials) never leave this function.
 */
function classifyFeishuVerifyError(error: unknown): string {
  const record = error && typeof error === "object" ? (error as Record<string, unknown>) : {};
  const status = typeof record.status === "number" ? record.status : typeof record.code === "number" ? record.code : undefined;
  if (status === 401 || status === 403) return "auth_rejected";
  if (status === 429 || (status !== undefined && status >= 500)) return "network_unreachable";
  const message = error instanceof Error ? error.message : String(error);
  if (/timeout|timed out|etimedout/i.test(message)) return "timeout";
  if (/401|403|unauthor|invalid.*(secret|token|app)|forbidden|access denied/i.test(message)) return "auth_rejected";
  return "network_unreachable";
}

function inboundOnlyAccounts(
  accounts: readonly FeishuResolvedAccountConfig[],
): readonly FeishuResolvedAccountConfig[] {
  return accounts.filter(
    (account) => account.enabled && account.configured && account.cardActions === undefined,
  );
}

export class FeishuChannel implements MessageChannelRuntime {
  readonly id = "feishu";
  /**
   * Declares form support ONLY when at least one account can actually deliver
   * it, because core advertises the mode from this value plus the presence of
   * `requestElicitation()`.
   *
   * The renderer itself needs the card-callback channel (Stage 1): without
   * `cardActions` configured there is no way for a human's answer to arrive, so
   * every request would fail closed at "no card-callback channel". Declaring
   * unconditionally told agents "form works here" and then cancelled every
   * single request — a capability lie the agent pays for.
   *
   * `multi-select` is refused by the renderability gate because Feishu cards
   * have no multi-select component, so a form containing one cancels rather than
   * being reshaped. URL mode is deliberately absent — the M1 plugin contract is
   * form-only and there is no URL dispatch.
   *
   * Assigned in the constructor rather than as a field initializer: a parameter
   * property is not readable from a field initializer.
   */
  readonly elicitationModes: readonly ChannelElicitationMode[];
  private readonly accounts: Map<string, AccountRuntime> = new Map();
  private dedup: MessageDedup;
  private markDelivered: OrchestrationDeliveryCallbacks["markTaskNoticeDelivered"] | null = null;
  private markFailed: OrchestrationDeliveryCallbacks["markTaskNoticeFailed"] | null = null;
  private agent: ChannelStartInput["agent"] | null = null;
  private routeConversation: ChannelStartInput["routeConversation"];
  private abortSignal: AbortSignal | null = null;
  private quota: ChannelStartInput["quota"] | null = null;
  private logger: ChannelStartInput["logger"] | null = null;
  private sessions: SessionService | null = null;
  private activeTurns: ActiveTurnRegistry | null = null;
  private readonly executor: ConversationExecutor = createConversationExecutor();
  private readonly conversationExecutor: ConversationExecutor = createConversationExecutor();
  // Stack per chat: when a second turn races into the queue before the first
  // body runs, both are tracked so an inbound stop message can suppress all
  // pending entries. Push on registration, splice on cleanup.
  private readonly activeTasks: Map<string, ActiveTask[]> = new Map();
  // Group-owner resolution (opt-in trustGroupOwner): chat_id -> owner open_id
  // (undefined = fail-closed sentinel) with a TTL so ownership transfers
  // eventually converge, plus in-flight dedup so a burst of messages makes at
  // most one API call per chat. ownerLookupEpoch invalidates lookups that
  // straddle a logout: an answer from a previous lifecycle may serve its own
  // turn but must never repopulate the new lifecycle's cache.
  private readonly chatOwnerCache: Map<string, { ownerId: string | undefined; expiresAt: number }> = new Map();
  private readonly chatOwnerLookups: Map<string, Promise<string | undefined>> = new Map();
  private ownerLookupEpoch = 0;
  private readonly permissionNotifier: PermissionNotifier;
  private readonly config: FeishuChannelConfig;

  constructor(
    options: Record<string, unknown> | undefined,
    private readonly deps: FeishuChannelDeps = {},
  ) {
    this.config = parseFeishuChannelConfig(options);
    // Declared from CONFIG, not unconditionally: without an account's
    // `cardActions` the card-callback listener never starts and no answer can
    // arrive, so this build cannot render a form.
    //
    // ALL inbound-capable accounts, not ANY. The plugin contract has no
    // route-scoped capability — `elicitationModes` is one answer for the whole
    // channel — so a mixed configuration cannot be described truthfully: an
    // account without `cardActions` still starts its WebSocket and still
    // receives human turns, and `requestElicitation` resolves the account from
    // the chatKey and throws for it. Declaring form support for such a channel
    // therefore means the bridge and the agent see a capability that fails on
    // every request routed to the account that lacks a listener.
    //
    // So the channel only claims the capability when NO live account is
    // inbound-only. A mixed configuration declares nothing, which is honest and
    // still fully usable for messaging.
    const inboundOnly = inboundOnlyAccounts(this.config.accounts);
    this.elicitationModes = inboundOnly.length === 0 && this.config.accounts.length > 0
      ? ["form"]
      : [];
    this.dedup = new MessageDedup({ ttlMs: this.config.dedupTtlMs, maxEntries: this.config.dedupMaxEntries });
    this.permissionNotifier = new PermissionNotifier(this.config.tuning.permissionNotifyCooldownMs);
  }

  isLoggedIn(): boolean {
    return this.config.accounts.some((account) => account.enabled && account.configured);
  }

  /**
   * IM-018 observed-status sample: synchronous, per account, no I/O.
   * Feishu has NO observable WS-ready event in this SDK surface, so
   * `connection` is deliberately never reported — a successful ping
   * proves credentials, never a live connection (row stays `unknown`).
   * After stop/logout the runtime is gone and the row reads unverified.
   */
  getStatusFact(accountId: string | null): ChannelRuntimeStatusFact | undefined {
    const account = this.config.accounts.find((candidate) => candidate.accountId === (accountId ?? this.config.defaultAccount));
    if (!account) return undefined;
    const runtime = this.accounts.get(account.accountId);
    if (!runtime?.lastVerification) return undefined;
    return { lastVerification: runtime.lastVerification };
  }

  /**
   * IM-018 explicit verification: re-run the SAME bot ping the startup
   * path uses, against this account's stored app credentials (the SDK
   * exchanges the tenant token itself). Sends no message, opens no new
   * WS connection, and changes no start/stop state. Completed probes
   * record a verdict; a caller abort records NOTHING (previous verdict
   * survives) while our own deadline records failed/timeout. A missing
   * `cardActions` callback channel never fails verification — it is a
   * separate capability, honestly degraded elsewhere.
   */
  async verifyAccount(accountId: string | null, opts: { signal: AbortSignal; timeoutMs: number }): Promise<ChannelVerifyOutcome> {
    const account = this.config.accounts.find((candidate) => candidate.accountId === (accountId ?? this.config.defaultAccount));
    if (!account) return { status: "failed", errorCode: "network_unreachable" };
    const record = (errorCode: string): ChannelVerifyOutcome => {
      const runtime = this.accounts.get(account.accountId);
      if (runtime) runtime.lastVerification = { result: "failed", at: Date.now(), errorCode };
      return { status: "failed", errorCode };
    };
    if (opts.signal.aborted) return { status: "cancelled" };
    const deadline = new AbortController();
    const timer = setTimeout(() => deadline.abort(), Math.max(1, opts.timeoutMs));
    if (typeof timer.unref === "function") timer.unref();
    const onCallerAbort = () => deadline.abort();
    opts.signal.addEventListener("abort", onCallerAbort, { once: true });
    try {
      const runtime = this.accounts.get(account.accountId);
      const probePromise = runtime
        ? runtime.client.probeBot()
        : createFeishuLarkClient({ appId: account.appId, appSecret: account.appSecret, domain: account.domain }).probeBot();
      const cancelled = new Promise<never>((_resolve, reject) => {
        deadline.signal.addEventListener("abort", () => reject(new DOMException("verification aborted", "AbortError")), { once: true });
      });
      const probe = await Promise.race([probePromise, cancelled]);
      if (opts.signal.aborted) return { status: "cancelled" };
      if (!probe.botOpenId) return record("network_unreachable");
      if (runtime) runtime.lastVerification = { result: "verified", at: Date.now() };
      return { status: "verified" };
    } catch (error) {
      if (opts.signal.aborted) return { status: "cancelled" };
      if (deadline.signal.aborted) return record("timeout");
      return record(classifyFeishuVerifyError(error));
    } finally {
      clearTimeout(timer);
      opts.signal.removeEventListener("abort", onCallerAbort);
    }
  }

  async login(): Promise<string> {
    if (this.isLoggedIn()) return "feishu credentials configured";
    throw new Error("Feishu uses channel.options.appId and channel.options.appSecret; configure them instead of QR login.");
  }
  /**
   * Shutdown path, explicitly separate from `logout()`.
   *
   * `logout()` is a credential reset and predates elicitation; the registry's
   * shutdown falls back to it for channels with no `stop()`, which used to mean
   * a form left open when the daemon stopped had no drain at all: the card stayed
   * interactive until the HTTP listener died underneath it, and the awaiting turn
   * only settled if some other path happened to abort its signal.
   *
   * The ORDER is the contract: drain every pending form (cards inert, promises
   * rejected) BEFORE the callback channel and clients go away, so no click can
   * arrive into a torn-down runtime and no user is left staring at a form that
   * silently never answers.
   */
  async stop(reason: "shutdown" | "disabled" | "removed" | "logout" = "shutdown"): Promise<void> {
    this.abortAllActiveTasks();
    await this.drainPendingElicitations(reason);
    this.logout();
  }

  /**
   * Withdraw every pending form on every account.
   *
   * Rejects rather than resolves: a shutdown is not a user decision, so no
   * responderId may be invented for it. Each entry is withdrawn by the renderer
   * that owns it, so the card's terminal state and its promise settle together.
   */
  private async drainPendingElicitations(
    reason: "shutdown" | "disabled" | "removed" | "logout",
  ): Promise<void> {
    const drains: Array<Promise<void>> = [];
    for (const [accountId, runtime] of this.accounts) {
      if (!runtime.elicitation) continue;
      const elicitation = runtime.elicitation;
      for (const entry of [...elicitation.pending.values()]) {
        // `withdrawPending` settles the AWAITING TURN synchronously and only then
        // makes a best-effort `card.update`. That update is a network round trip,
        // and awaiting it here would let one hung CardKit request hold the whole
        // daemon shutdown open behind a cosmetic change — so it is bounded below.
        drains.push(
          elicitation.renderer.withdrawPending(entry, `feishu elicitation channel stopped (${reason})`),
        );
      }
      // Stop the listener only once its forms are inert: a live endpoint after
      // this would still authenticate and dispatch into a drained renderer.
      if (runtime.cardHost) {
        const host = runtime.cardHost;
        runtime.cardHost = undefined;
        drains.push(Promise.resolve(host.stop()).catch(() => {}));
      }
      void accountId;
    }
    // BOUND the wait: every turn has already been settled synchronously, so what
    // is left is cosmetic card work. A refused or hung `card.update` must not be
    // able to keep the daemon from shutting down. 2s is generous for one HTTP
    // round trip per form and still bounded.
    await Promise.race([
      Promise.all(drains).then(() => undefined, () => undefined),
      new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, 2_000);
        if (typeof timer.unref === "function") timer.unref();
      }),
    ]);
  }

  /**
   * Stop one account's inbound surfaces and drop it from the registry.
   *
   * The card listener goes first, and that order is the contract: a live
   * endpoint after the client is gone would still authenticate and dispatch
   * card actions into a torn-down renderer.
   *
   * The listener's shutdown promise is returned rather than swallowed so each
   * caller decides its own policy: `logout()` is synchronous and has nobody
   * left to tell, so it ignores the promise; the failed-start rollback awaits
   * it, because there "probably not listening" is not good enough — see
   * `rollbackFailedStart()`.
   */
  private stopAccountInbound(accountId: string, runtime: AccountRuntime): Promise<void> | null {
    let listenerStopped: Promise<void> | null = null;
    if (runtime.cardHost) {
      const host = runtime.cardHost;
      runtime.cardHost = undefined;
      listenerStopped = Promise.resolve(host.stop()).catch(() => {});
    }
    runtime.client.stop();
    clearMessageUnavailableForAccount(accountId);
    clearFeishuQueueForAccount(accountId);
    this.accounts.delete(accountId);
    return listenerStopped;
  }

  logout(): void {
    this.abortAllActiveTasks();
    this.abortSignal = null;
    // Snapshot the entries: `stopAccountInbound` deletes as it goes, which also
    // leaves the registry empty here. The listener shutdown is intentionally
    // left unawaited — logout is synchronous and has nobody left to tell.
    for (const [accountId, runtime] of [...this.accounts]) {
      void this.stopAccountInbound(accountId, runtime);
    }
    // Owner assertions are per-account, per-membership; drop them so a
    // reconfigured restart never trusts a previous login's chat roster. The
    // epoch bump also rejects lookups still in flight from the old lifecycle
    // when they settle: their answers may serve their own straggler turn but
    // can never repopulate this cache or evict a new lifecycle's registration.
    this.ownerLookupEpoch += 1;
    this.chatOwnerCache.clear();
    this.chatOwnerLookups.clear();
    this.permissionNotifier.reset();
    this.dedup.dispose();
  }

  /**
   * Start the card-callback listener for one account.
   *
   * Throws when the listener cannot be created, and the caller lets that fail
   * the channel start: `elicitationModes` is decided at construction time from
   * the config, so once an account is configured with `cardActions` the channel
   * has already told core it can render a form. A bind failure that is swallowed
   * leaves that advertised capability backed by nothing, and every elicitation
   * request cancels for a reason the operator was never shown.
   */
  private async startCardActions(account: FeishuResolvedAccountConfig): Promise<FeishuCardActionRuntime> {
    const cardActions = account.cardActions;
    if (!cardActions) throw new Error(`feishu account "${account.accountId}" has no cardActions to start`);
    // Card transport built from the account's own client, so a card is always
    // sent and updated through the credentials of the account that owns it.
    const transport: FeishuCardTransport = {
      sendCard: async ({ card, chatId, replyToMessageId }) => {
        const client = this.cardClientFor(account.accountId);
        const createResp = await client.cardkit.v1.card.create({
          data: { type: "card_json", data: JSON.stringify(card) },
        });
        const cardId = createResp.data?.card_id;
        if (!cardId) throw new Error("Feishu card.create returned no card_id");
        const content = buildCardMessageContent(cardId);
        let messageId: string | undefined;
        if (replyToMessageId && !isMessageUnavailable(replyToMessageId, account.accountId)) {
          try {
            const replied = await client.im.message.reply({
              path: { message_id: replyToMessageId },
              data: { msg_type: "interactive", content },
            });
            messageId = replied.data?.message_id;
          } catch (error) {
            markIfUnavailableError(replyToMessageId, error, account.accountId);
          }
        }
        if (!messageId) {
          const created = await client.im.message.create({
            params: { receive_id_type: "chat_id" },
            data: { receive_id: chatId, msg_type: "interactive", content },
          });
          messageId = created.data?.message_id;
        }
        if (!messageId) throw new Error("Feishu interactive message send returned no message_id");
        return { cardId, messageId };
      },
      updateCard: async ({ cardId, sequence, card }) => {
        const client = this.cardClientFor(account.accountId);
        await client.cardkit.v1.card.update({
          path: { card_id: cardId },
          data: { card: { type: "card_json", data: JSON.stringify(card) }, sequence },
        });
      },
    };
    const pending = new Map<string, PendingFeishuElicitation>();
    const renderer = new FeishuElicitationRenderer({
      transport,
      pending,
      log: (event, message, fields) => {
        void this.logger?.warn(event, message, fields);
      },
    });
    const createHost = this.deps.createCardHost ?? startFeishuCardActionHost;
    try {
      const host = await createHost({
        config: cardActions,
        onAction: (callback) => this.handleCardAction(account.accountId, callback),
        log: (event, message, fields) => {
          void this.logger?.warn(event, message, fields);
        },
      });
      // The renderer is installed only once the listener exists: a card click
      // that arrives with no listener is never dispatched, and a listener with
      // no renderer would be the Stage 1 lie.
      const runtime = this.accounts.get(account.accountId);
      if (runtime) runtime.elicitation = { renderer, pending, transport };
      return host;
    } catch (error) {
      this.logger?.error("feishu.card_actions_failed", "failed to start feishu card callback channel", {
        accountId: account.accountId,
        port: cardActions.port,
        message: error instanceof Error ? error.message : String(error),
      });
      throw error;
    }
  }

  /**
   * Render a form Elicitation for the authenticated initiator and resolve the
   * exact prompt turn.
   *
   * Resolves to only one of the three terminal decisions, each carrying the
   * platform-asserted responder identity. External causes (timeout, turn
   * disposal, channel stop) reject instead of resolving, so no responderId is
   * ever invented for a cancellation the user did not cause.
   *
   * The account is chosen from the chatKey: a form is rendered by the account
   * that owns the conversation, so its card is sent with that account's
   * credentials and its callback channel.
   */
  async requestElicitation(request: ChannelElicitationRequest): Promise<ChannelElicitationDecision> {
    const route = parseFeishuConversationId(request.chatKey);
    const accountId = request.accountId ?? route?.accountId ?? this.config.defaultAccount;
    const runtime = this.accounts.get(accountId);
    if (!runtime?.elicitation) {
      throw new Error(`feishu account "${accountId}" cannot render elicitation: no card-callback channel is configured`);
    }
    const chatId = route?.chatId ?? request.chatKey;
    const promise = runtime.elicitation.renderer.requestElicitation(request, chatId);

    // The abort subscription lives here rather than in the renderer because the
    // renderer is a pure interaction handler, while `request.signal` is a
    // daemon-owned lifecycle: this is also the hook channel stop drains through.
    const onAbort = (): void => {
      const entry = [...runtime.elicitation!.pending.values()].find((candidate) => candidate.requestId === request.requestId);
      if (entry) void runtime.elicitation!.renderer.withdrawPending(entry, "elicitation request aborted");
    };
    if (request.signal.aborted) {
      onAbort();
    } else {
      request.signal.addEventListener("abort", onAbort, { once: true });
    }
    try {
      return await promise;
    } finally {
      request.signal.removeEventListener("abort", onAbort);
    }
  }

  /**
   * The account's Feishu SDK client, or a thrown error.
   *
   * Fails closed rather than returning undefined: a card send/update with no
   * runtime would otherwise become a runtime `undefined.cardkit` instead of an
   * explicit, logged failure on the request that asked for it.
   */
  private cardClientFor(accountId: string): FeishuMessageClient {
    const runtime = this.accounts.get(accountId);
    if (!runtime) throw new Error(`feishu account "${accountId}" is not started`);
    return runtime.client.sdk;
  }

  /**
   * Dispatch a verified card action to the form renderer.
   *
   * The renderer owns authorization and the accept path; the channel's job is
   * to hand it a callback it has already proven came from Feishu, and to keep
   * the renderer alive across the channel's lifetime.
   */
  private async handleCardAction(
    accountId: string,
    callback: FeishuCardActionCallback,
  ): Promise<{ ok: true } | { ok: false; reason: "unauthorized" | "malformed" | "unsupported" | "internal" }> {
    const runtime = this.accounts.get(accountId);
    const renderer = runtime?.elicitation?.renderer;
    if (!renderer) return { ok: false, reason: "unsupported" };
    // The operator is logged truncated, and no answer value is logged at all:
    // `formValues` may contain exactly the data the elicitation asked for.
    await this.logger?.info("feishu.card.action", "received feishu card action", {
      operatorPrefix: callback.openId.slice(0, 8),
    });
    try {
      const outcome = await renderer.handleAction({
        openId: callback.openId,
        value: callback.value,
        formValues: callback.formValues,
      });
      // An unhandled callback is not an error the caller can act on: it belongs
      // to some other feature, or is a late duplicate. Feishu only needs a 200.
      if (!outcome.handled) return { ok: true };
      return { ok: true };
    } catch (error) {
      await this.logger?.error("feishu.elicitation.dispatch_failed", "failed to dispatch elicitation action", {
        message: error instanceof Error ? error.message : String(error),
      });
      return { ok: false, reason: "internal" };
    }
  }

  configureOrchestration(callbacks: OrchestrationDeliveryCallbacks): void {
    this.markDelivered = callbacks.markTaskNoticeDelivered;
    this.markFailed = callbacks.markTaskNoticeFailed;
  }

  async start(input: ChannelStartInput): Promise<void> {
    // Pin the channel's locale from the daemon-provided value before producing
    // any output. The plugin bundle's getLocale() can't see the daemon's
    // setLocale(), so input.locale is the only instance-independent source.
    setChannelLocale(input.locale ?? "en");
    this.agent = input.agent;
    this.routeConversation = input.routeConversation;
    this.abortSignal = input.abortSignal;
    this.quota = input.quota;
    this.logger = input.logger;
    this.sessions = input.sessions ?? null;
    this.activeTurns = input.activeTurns ?? null;

    const eligible = this.config.accounts.filter((account) => account.enabled && account.configured);
    await input.logger.info("feishu.start", "starting feishu channel", {
      accountCount: eligible.length,
      accounts: eligible.map((account) => account.accountId),
    });

    // Runtimes THIS call installs, against a snapshot of what was already
    // installed. Rolled back if any account fails, and deliberately NOT just
    // `new Set(this.accounts.keys())`: a previous successful start (the same
    // channel instance re-started after a failed one, or after a hot-reload)
    // left live receivers in that map, and tearing those down on a later
    // failure would take a working channel down with the broken one.
    const priorAccounts = new Map(this.accounts);
    const installedByThisStart = new Set<string>();

    // ATTEMPT-SCOPED LIFECYCLE.
    //
    // The daemon signal is forwarded into a controller this start() owns, so a
    // failure here can cancel the siblings WITHOUT touching the daemon's signal:
    // aborting the caller's signal would tear down every other channel too.
    //
    // A healthy account's `startWS()` does NOT settle — `createFeishuLarkClient`
    // awaits until its signal aborts, so the promise spans the whole process
    // lifetime. That is why neither `Promise.all` nor `Promise.allSettled` over
    // the raw startups can work:
    //
    //   Promise.all      -> rejects the instant beta fails, while alpha is
    //                       still mid-install; rolling back then races alpha's
    //                       suspended startWS/startCardActions, which resume
    //                       AFTER the rollback and install a receiver on a
    //                       runtime object we already dropped.
    //   Promise.allSettled-> waits for alpha, which never settles, so beta's
    //                       error never surfaces and start() never rejects.
    //
    // The correct sequence is fail-fast -> cancel siblings -> drain -> rollback,
    // which is what follows.
    const attempt = new AbortController();
    const forwardDaemonAbort = (): void => attempt.abort(input.abortSignal.reason);
    if (input.abortSignal.aborted) {
      attempt.abort(input.abortSignal.reason);
    } else {
      input.abortSignal.addEventListener("abort", forwardDaemonAbort, { once: true });
    }
    // Monotonic per attempt, captured by every startup task. A task that resumes
    // after the attempt moved on (a `probeBot` or a bind that ignored the abort
    // and resolved late) must install NOTHING. This is the fence: it turns "a
    // late response might re-install a runtime" into a check instead of a race.
    //
    // Bumped ONCE, when the attempt is cancelled — never per task. Bumping per
    // task would make every concurrent sibling stale the moment a later sibling
    // resumed, which fences out healthy accounts for no reason.
    let attemptGeneration = 0;

    try {
      const startups = eligible.map(async (account) => {
        // The attempt's generation, captured ONCE when this task is created and
        // re-checked after every await. A task superseded while its probe or
        // bind was in flight finds a newer generation and installs nothing, so a
        // late response cannot resurrect a runtime the rollback is dropping.
        const generation = attemptGeneration;
        const client = this.deps.createClient?.(account) ?? createFeishuLarkClient({
          appId: account.appId,
          appSecret: account.appSecret,
          domain: account.domain,
        });
        // IM-018: the startup ping's verdict is recorded per account
        // (success -> verified, classified failure -> failed/<code>).
        // Failure still degrades to an empty identity exactly as before —
        // it must never block the account from starting.
        let probeError: unknown = null;
        const probe = await client.probeBot().catch((error) => {
          probeError = error;
          void input.logger.error("feishu.probe_failed", "failed to probe feishu bot identity", {
            accountId: account.accountId,
            message: error instanceof Error ? error.message : String(error),
          });
          return {} as { botOpenId?: string; botName?: string };
        });
        if (attemptGeneration !== generation || attempt.signal.aborted) return;
        const runtime: AccountRuntime = {
          account,
          client,
          ...(probe.botOpenId ? { botOpenId: probe.botOpenId } : {}),
          lastVerification: probeError !== null
            ? { result: "failed", at: Date.now(), errorCode: classifyFeishuVerifyError(probeError) }
            : probe.botOpenId
              ? { result: "verified", at: Date.now() }
              : { result: "failed", at: Date.now(), errorCode: "network_unreachable" },
        };
        this.accounts.set(account.accountId, runtime);
        installedByThisStart.add(account.accountId);
        // Card-callback listener, only when the account opted in. Without
        // `cardActions` the account simply never receives card interactions.
        if (account.cardActions) {
          // A failed bind throws, and that propagates out of this startup to
          // fail the whole channel start. Swallowing it here is what produced a
          // lie: `elicitationModes` is decided at CONSTRUCTION time from the
          // config, so core had already been told "form", and every request
          // would then cancel at "no card-callback channel" with the operator
          // never told why.
          runtime.cardHost = await this.startCardActions(account);
          await input.logger.info("feishu.card_actions", "feishu card callback channel listening", {
            accountId: account.accountId,
            port: runtime.cardHost.port(),
            path: account.cardActions.path,
          });
        }
        // Re-fence after the listener bind: a bind that ignored the abort and
        // resolved late would otherwise proceed to open a receiver for a runtime
        // the rollback is already tearing down.
        if (attemptGeneration !== generation || attempt.signal.aborted) return;
        await client.startWS({
          handlers: {
            "im.message.receive_v1": (data) => this.handleMessageEvent(account.accountId, data),
          },
          // The ATTEMPT signal, not the daemon's: cancelling a failed start must
          // not close a sibling's receiver that a successful start still owns.
          abortSignal: attempt.signal,
        });
      });

      // Fail-fast on the first rejection, then stop the siblings and drain.
      let firstError: unknown;
      let firstFailure = false;
      // Each startup reports its own outcome. `Promise.race` yields the first
      // SETTLED one, which is not necessarily the first FAILED one, so a
      // successful outcome is dropped from the race rather than re-raced (it
      // would resolve again immediately and spin the loop). Only a failure
      // breaks out, because that is the point at which the remaining siblings
      // must be CANCELLED instead of waited for — a healthy one never settles
      // on its own, so waiting is not an option.
      const unsettled = new Set(startups.map((promise, index) => ({ promise, index })));
      while (unsettled.size > 0) {
        const settled = await Promise.race(
          [...unsettled].map(({ promise, index }) =>
            promise.then(
              (): { index: number; failed: false } => ({ index, failed: false }),
              (error: unknown): { index: number; failed: true; error: unknown } => ({ index, failed: true, error }),
            ),
          ),
        );
        // Drop this entry whichever way it went: the race re-resolves an
        // already-settled promise immediately, so leaving it in would spin.
        for (const entry of [...unsettled]) {
          if (entry.index === settled.index) unsettled.delete(entry);
        }
        if (!settled.failed) continue;
        firstFailure = true;
        firstError = settled.error;
        break;
      }
      if (firstFailure) {
        // Cancel everything this attempt started. A healthy sibling parked in
        // `startWS()` resolves on this, so the drain below terminates. The
        // generation bump also invalidates any task that is still between its
        // awaits, so it cannot install a runtime after the rollback.
        attemptGeneration += 1;
        attempt.abort(firstError);
      }
      // DRAIN: nothing may still be in flight when the rollback runs, or a late
      // install can land on a runtime we are about to drop. Every startup is
      // settled here — cancelled ones resolve, failures are already recorded —
      // so the rollback sees a quiescent channel.
      await Promise.allSettled([...unsettled].map((entry) => entry.promise));
      if (firstFailure) throw firstError;
    } catch (error) {
      await this.rollbackFailedStart(installedByThisStart, priorAccounts);
      throw error;
    } finally {
      input.abortSignal.removeEventListener("abort", forwardDaemonAbort);
    }
  }

  /**
   * Undo the installations of a failed `start()` call, then let the caller
   * rethrow.
   *
   * WHY THIS EXISTS: a channel-level startup failure used to leave the
   * accounts that had already come up installed. The registry marked feishu
   * failed and dropped it from the advertised form capability, while its live
   * WebSocket receiver and card listener kept delivering events into a channel
   * nobody was watching — a logically failed channel still processing messages.
   *
   * Each teardown is best-effort and awaited: a throw from one teardown must
   * not skip the rest, so the rollback is sequential and individually guarded.
   * When `start()` rejects, no feishu inbound receiver survives it.
   *
   * @param installed - Account ids installed by the failed call. Ids missing
   *   from `this.accounts` are skipped, so rollback can never delete a runtime
   *   from an earlier, still-valid start.
   * @param priorAccounts - The registry snapshot taken before the failed call.
   *   An account it already held keeps its previous runtime restored after the
   *   failed call's replacement is torn down.
   */
  private async rollbackFailedStart(
    installed: ReadonlySet<string>,
    priorAccounts: ReadonlyMap<string, AccountRuntime>,
  ): Promise<void> {
    for (const accountId of [...installed]) {
      const runtime = this.accounts.get(accountId);
      if (!runtime) continue;
      try {
        // `stopAccountInbound` is synchronous up to the listener shutdown
        // promise, so the runtime leaves the map before any await settles.
        await this.stopAccountInbound(accountId, runtime);
      } catch {
        // Best-effort by design: the WS client is already stopped and the
        // entry already deleted at this point, so there is nothing left to
        // defend and the original start error is preserved as the cause.
      }
      // A successful earlier start (same instance, rolled back hot-reload) had
      // installed this account; rollback must not turn its failure into an
      // outage for the survivor. The old runtime was never touched — only its
      // slot in the map was overwritten — so restoring it keeps that channel
      // exactly as live as it was.
      const previous = priorAccounts.get(accountId);
      if (previous && !this.accounts.has(accountId)) {
        this.accounts.set(accountId, previous);
      }
    }
  }

  async notifyTaskCompletion(task: OrchestrationTaskRecord): Promise<void> {
    if (!task.chatKey) return;
    try {
      await this.sendRouteText(task.chatKey, task.replyContextToken, task.resultText || task.summary || getMessages().taskCompleted);
      if (this.markDelivered) await this.markDelivered(task.taskId, task.accountId || this.config.defaultAccount);
    } catch (error) {
      if (this.markFailed) {
        await this.markFailed(task.taskId, error instanceof Error ? error.message : String(error));
        return;
      }
      throw error;
    }
  }

  async notifyTaskProgress(task: OrchestrationTaskRecord, text: string): Promise<void> {
    if (!task.chatKey) return;
    await this.sendRouteText(task.chatKey, task.replyContextToken, text);
  }

  async sendCoordinatorMessage(input: CoordinatorMessageInput): Promise<void> {
    await this.sendRouteText(input.chatKey, input.replyContextToken, input.text);
  }

  async sendScheduledMessage(input: ScheduledChannelMessageInput): Promise<void> {
    if (!this.agent || !this.logger) {
      throw new Error("FeishuChannel.start() must be called before scheduled message delivery");
    }
    const route = parseFeishuConversationId(input.chatKey);
    if (!route) throw new Error(`cannot deliver Feishu scheduled message to non-Feishu chatKey: ${input.chatKey}`);
    if (input.accountId && input.accountId !== route.accountId) {
      throw new Error(`scheduled Feishu accountId "${input.accountId}" does not match chatKey account "${route.accountId}"`);
    }
    const runtime = this.accounts.get(route.accountId);
    if (!runtime) {
      throw new Error(`feishu account "${route.accountId}" is not started; check channel.options.accounts and enabled flags`);
    }

    const deliverText = async (text: string | undefined): Promise<void> => {
      if (input.abortSignal?.aborted) return;
      const trimmed = text?.trim() ?? "";
      if (trimmed.length === 0) return;
      await this.sendRouteText(input.chatKey, input.replyContextToken, trimmed);
    };

    // The trigger notice stays a plain-text message so the user always sees the
    // task fired, even when the agent turn renders into an interactive card.
    await this.sendRouteText(input.chatKey, input.replyContextToken, input.noticeText);

    // Mirror normal-message rendering: drive a streaming card when the account
    // is in streaming mode. Scheduled turns carry no chatType, so "auto" resolves
    // to streaming; static accounts (and card seed failures) fall back to plain text.
    const effectiveReplyMode = resolveEffectiveReplyMode(runtime.account.replyMode, undefined);
    const cardController = effectiveReplyMode === "streaming"
      ? await this.trySeedStreamingCard({
          runtime,
          accountId: route.accountId,
          chatId: route.chatId,
          ...(input.replyContextToken ? { replyToMessageId: input.replyContextToken } : {}),
        })
      : null;

    const deliverReply = async (text: string): Promise<void> => {
      if (input.abortSignal?.aborted) return;
      if (cardController) {
        cardController.appendStream(text);
        return;
      }
      await deliverText(text);
    };

    try {
      const response = await this.agent.chat({
        accountId: route.accountId,
        conversationId: input.chatKey,
        text: input.promptText,
        ...(input.replyContextToken ? { replyContextToken: input.replyContextToken } : {}),
        ...(input.abortSignal ? { abortSignal: input.abortSignal } : {}),
        metadata: { channel: "feishu", scheduledSessionAlias: input.sessionAlias, origin: "scheduled" as const },
        reply: deliverReply,
        ...(cardController ? {
          onToolEvent: (event) => {
            if (input.abortSignal?.aborted) return;
            cardController.recordToolEvent(event);
          },
          onThought: (chunk) => {
            if (input.abortSignal?.aborted) return;
            cardController.appendReasoning(chunk);
          },
          onPlan: (entries) => {
            if (input.abortSignal?.aborted) return;
            cardController.recordPlan(entries);
          },
          onUsage: (usage) => {
            if (input.abortSignal?.aborted) return;
            cardController.recordUsage(usage);
          },
        } : {}),
      });

      if (input.abortSignal?.aborted) {
        if (cardController && !cardController.isTerminated()) {
          await cardController.abort(getMessages().abortAck).catch(() => {});
        }
        return;
      }

      const media = normalizeMediaArray(response.media);
      if (media.length > 0) {
        await this.logger.error("feishu.scheduled.media_unsupported", "scheduled feishu media responses are not supported", {
          accountId: route.accountId,
          chatKey: input.chatKey,
          taskId: input.taskId,
          sessionAlias: input.sessionAlias,
          count: media.length,
        });
      }

      if (cardController) {
        const responseText = response.text?.trim() ?? "";
        await cardController.complete(responseText.length > 0 ? response.text : undefined);
        // If the card subsystem degraded mid-turn, deliver the answer as plain text.
        if (cardController.isDegraded() && responseText.length > 0) {
          await deliverText(response.text);
        }
      } else if ((response.text?.trim() ?? "").length > 0) {
        await deliverText(response.text);
      }
    } catch (error) {
      if (cardController && !cardController.isTerminated()) {
        await cardController.fail(error instanceof Error ? error.message : String(error)).catch(() => {});
      } else {
        try {
          await deliverText(formatScheduledFailureText(input, error));
        } catch {
          // Best-effort failure notice only; preserve the agent error for scheduler handling.
        }
      }
      throw error;
    }
  }

  private async sendRouteText(chatKey: string, replyContextToken: string | undefined, text: string): Promise<void> {
    const route = parseFeishuConversationId(chatKey);
    if (!route) throw new Error(`cannot deliver Feishu message to non-Feishu chatKey: ${chatKey}`);
    const runtime = this.accounts.get(route.accountId);
    if (!runtime) throw new Error(`feishu account "${route.accountId}" is not started; check channel.options.accounts and enabled flags`);
    const replyTarget = replyContextToken && !isMessageUnavailable(replyContextToken, route.accountId) ? replyContextToken : undefined;
    try {
      await sendTextFeishu({ client: runtime.client.sdk, to: route.chatId, text, replyToMessageId: replyTarget });
    } catch (error) {
      if (replyTarget && markIfUnavailableError(replyTarget, error, route.accountId)) {
        await sendTextFeishu({ client: runtime.client.sdk, to: route.chatId, text });
        return;
      }
      if (await this.maybeNotifyPermissionError({ runtime, chatId: route.chatId, error })) return;
      throw error;
    }
  }

  private async handleMessageEvent(accountId: string, data: unknown): Promise<void> {
    const runtime = this.accounts.get(accountId);
    if (!runtime || !this.agent || !this.quota || !this.logger) {
      throw new Error("FeishuChannel.start() must initialize runtime before handling messages");
    }
    const event = data as FeishuMessageEvent;
    const messageId = event.message?.message_id;
    const chatId = event.message?.chat_id;
    if (!messageId || !chatId) return;

    if (!this.dedup.tryRecord(messageId, accountId)) {
      await this.logger.info("feishu.message.duplicate", "skipping duplicate feishu message", { messageId, accountId });
      return;
    }
    if (isMessageExpired(event.message.create_time)) {
      await this.logger.info("feishu.message.expired", "skipping expired feishu message", { messageId, accountId });
      return;
    }

    const policy = evaluateFeishuAccessPolicy({ event, account: runtime.account });
    if (!policy.allow) {
      await this.logger.info("feishu.message.policy_denied", "feishu message blocked by access policy", {
        accountId,
        messageId,
        chatId,
        chatType: event.message.chat_type,
        senderOpenId: event.sender?.sender_id?.open_id,
        reason: policy.reason,
      });
      return;
    }

    const threadId = event.message.thread_id || event.message.root_id || undefined;
    const chatKey = buildFeishuConversationId(accountId, chatId, threadId);
    const queueKey = buildFeishuQueueKey(accountId, chatId, threadId);

    const converted = await convertFeishuMessageContent({
      messageType: event.message.message_type,
      content: event.message.content,
      messageId,
      mentions: event.message.mentions,
      botOpenId: runtime.botOpenId,
      stripBotMentions: runtime.account.requireMention,
    });
    const decision = shouldHandleFeishuMessage({
      event,
      botOpenId: runtime.botOpenId,
      requireMention: runtime.account.requireMention,
      parsedText: converted.text,
      allowMediaOnly: converted.resources.length > 0,
    });
    if (!decision.handle) return;

    this.quota.onInbound(chatKey);

    const hadInboundMedia = hasFeishuInboundMedia(event.message.message_type, event.message.content);
    const conversationAgent = this.routeConversation?.({ accountId, conversationId: chatKey, text: decision.text,
      metadata: { channel: "feishu", channelMessageId: messageId, senderId: event.sender?.sender_id?.open_id,
        hadInboundMedia, humanStopRequested: isLikelyAbortText(decision.text),
        authenticatedHuman: event.sender.sender_type === "user",
        ...(event.sender.sender_type === "user" ? { origin: "human" as const } : {}) } });
    const conversationStopTasks = conversationAgent && isLikelyAbortText(decision.text)
      ? this.activeTasks.get(queueKey)?.filter((task) => !task.suppressed
        && task.executionDomain === "conversation" && task.senderOpenId === event.sender.sender_id?.open_id) ?? [] : [];
    if (!conversationAgent && await this.tryHandleAbortTrigger({ event, runtime, queueKey, accountId, chatId, messageId })) return;
    const { media, skipped } = conversationAgent ? { media: [], skipped: [] } : await this.downloadInboundAttachments({
      runtime,
      accountId,
      chatKey,
      messageId,
      resources: converted.resources,
      initialSkipped: converted.skippedNotes,
    });
    const requestText = appendSkippedAttachmentNotes(decision.text, skipped);

    // Dispatch-time session binding. Capture the chat's current session the
    // moment the message arrives; the prompt then runs against that session even
    // if the user switches away while it waits on its per-session lane. Slash
    // commands never bind — they act on whatever the chat resolves to when they
    // run (and switch/cancel commands take the control lane so they preempt a
    // running prompt for real-time switching).
    const isSlash = requestText.trim().startsWith("/");
    const boundAlias = conversationAgent || isSlash ? undefined : (this.sessions?.peekCurrentSessionAlias(chatKey) ?? undefined);
    const lane = resolveTurnLane(requestText);

    const senderOpenId = event.sender?.sender_id?.open_id;
    const { active, abortController } = this.registerActiveTask({
      executionDomain: conversationAgent ? "conversation" : "session",
      accountId,
      chatId,
      messageId,
      queueKey,
      senderOpenId,
      chatType: event.message.chat_type,
      senderIsOwner: undefined,
      boundAlias,
    });
    if (boundAlias) this.activeTurns?.markActive(chatKey, boundAlias);

    // Opt-in owner assertion runs AFTER task registration + markActive: the
    // bound session must enjoy active-turn protection (archive refusal,
    // running-state reporting) and abort tracking even while this turn is
    // blocked on a (possibly uncached) REST lookup. Conversation ingress uses
    // only unexpired cached facts here so durable preparation never waits on
    // that RPC. A miss stays fail-closed for the accepted turn.
    if (event.message.chat_type === "group" && runtime.account.trustGroupOwner && senderOpenId) {
      active.senderIsOwner = conversationAgent
        ? this.cachedSenderIsGroupOwner(accountId, chatId, senderOpenId)
        : await this.resolveSenderIsGroupOwner({ runtime, accountId, chatId, senderOpenId });
    }

    await (conversationAgent ? this.conversationExecutor : this.executor).run(
      chatKey,
      conversationAgent ? "control" : lane,
      () => this.runTurn({
        runtime,
        accountId,
        chatId,
        chatType: event.message.chat_type,
        authenticatedHuman: event.sender.sender_type === "user",
        chatKey,
        queueKey,
        messageId,
        requestText,
        media,
        hadInboundMedia,
        conversationStopTasks,
        active,
        abortController,
        boundAlias,
        agent: conversationAgent,
      }),
      boundAlias,
    );
  }

  /**
   * Detect a stop-word inbound and short-circuit to the abort fast-path.
   * Returns true if the message was handled as an abort (caller should
   * stop processing), false if the message should continue down the
   * normal handling path.
   *
   * Authorization:
   * - In a group with `requireMention`, the abort word must be addressed
   *   to the bot. Without this, anyone in the group can drop "stop" and
   *   cancel another user's turn.
   * - The sender must own at least one live task in this chat/thread —
   *   you can only stop your own work.
   */
  private async tryHandleAbortTrigger(input: {
    event: FeishuMessageEvent;
    runtime: AccountRuntime;
    queueKey: string;
    accountId: string;
    chatId: string;
    messageId: string;
  }): Promise<boolean> {
    const { event, runtime, queueKey, accountId, chatId, messageId } = input;
    const rawText = extractRawTextFromFeishuEvent(event);
    if (!rawText || !isLikelyAbortText(rawText)) return false;

    const isGroup = event.message.chat_type === "group";
    if (isGroup && runtime.account.requireMention) {
      const mentioned = event.message.mentions?.some(
        (m) => runtime.botOpenId !== undefined && m.id.open_id === runtime.botOpenId,
      );
      if (!mentioned) return false;
    }

    const senderOpenId = event.sender?.sender_id?.open_id;
    const stack = this.activeTasks.get(queueKey);
    const liveTasks = stack?.filter((t) => !t.suppressed) ?? [];
    // Only the task's originator may stop it. In DMs there's only one
    // participant; in groups this prevents cross-user cancellation. If
    // senderOpenId is missing on either side, refuse rather than allow.
    const owned = liveTasks.filter(
      (t) => senderOpenId !== undefined && t.senderOpenId === senderOpenId,
    );
    if (owned.length > 0) {
      // Select the domain only after sender ownership has been established.
      // Queued Conversation turns are registered here too.
      const conversations = owned.filter((t) => t.executionDomain === "conversation");
      await this.handleAbortFastPath({
        runtime,
        activeTasks: conversations.length > 0 ? conversations : owned,
        abortRequestMessageId: messageId,
        chatId,
        accountId,
      });
      return true;
    }
    if (liveTasks.length > 0) {
      // Stop arrived from a different user — log and fall through so the
      // message is handled as a normal turn (agent decides what it means).
      await this.logger!.info(
        "feishu.abort.unauthorized",
        "abort trigger from non-owner; falling through",
        { accountId, chatId, messageId, senderOpenId, activeCount: liveTasks.length },
      );
      return false;
    }
    await this.logger!.info(
      "feishu.abort.no_active",
      "abort trigger received but no active task",
      { accountId, chatId, messageId },
    );
    return false;
  }

  /**
   * Pre-register the active task BEFORE the chat-queue body runs so an
   * abort message arriving while the turn is queued can still find it and
   * mark it suppressed.
   */
  private registerActiveTask(input: {
    executionDomain: ActiveTask["executionDomain"];
    accountId: string;
    chatId: string;
    messageId: string;
    queueKey: string;
    senderOpenId: string | undefined;
    chatType: string | undefined;
    senderIsOwner: boolean | undefined;
    boundAlias: string | undefined;
  }): { active: ActiveTask; abortController: AbortController } {
    const { accountId, chatId, messageId, queueKey, senderOpenId, chatType, senderIsOwner, boundAlias } = input;
    const abortController = new AbortController();
    const active: ActiveTask = {
      executionDomain: input.executionDomain,
      accountId,
      chatId,
      messageId,
      senderOpenId,
      chatType,
      senderIsOwner,
      boundAlias,
      typingState: { messageId, reactionId: null },
      abortController,
      humanStopController: new AbortController(),
      rootAbortCleanup: null,
      suppressed: false,
      cardController: null,
    };
    const stack = this.activeTasks.get(queueKey) ?? [];
    stack.push(active);
    this.activeTasks.set(queueKey, stack);
    const rootSignal = this.abortSignal;
    const onRootAbort = () => { active.suppressed = true; abortController.abort(); };
    if (rootSignal?.aborted) onRootAbort();
    else if (rootSignal) {
      rootSignal.addEventListener("abort", onRootAbort, { once: true });
      active.rootAbortCleanup = () => rootSignal.removeEventListener("abort", onRootAbort);
    }
    return { active, abortController };
  }

  private abortAllActiveTasks(): void {
    for (const task of [...this.activeTasks.values()].flat()) {
      task.suppressed = true;
      task.abortController.abort();
      task.rootAbortCleanup?.();
      task.rootAbortCleanup = null;
    }
    this.activeTasks.clear();
  }

  /**
   * Resolves whether the sender is the Feishu group owner, via a TTL-cached
   * GET /im/v1/chats lookup with in-flight dedup. Every failure path fails
   * closed (never asserts owner): an API error, a malformed response, or a
   * missing owner_id all cache a fail-closed sentinel for a short window - a
   * misconfigured `im:chat:readonly` scope must not cost one REST call per
   * group message - and degrade to the host's fail-closed owner gate. A
   * lookup that straddles a logout() never writes the new lifecycle's cache:
   * the epoch check drops it, and the identity-checked finally can never
   * evict a newer lifecycle's in-flight registration.
   */
  private cachedSenderIsGroupOwner(accountId: string, chatId: string, senderOpenId: string): boolean | undefined {
    const cached = this.chatOwnerCache.get(`${accountId}:${chatId}`);
    return cached && cached.expiresAt > Date.now() ? cached.ownerId === senderOpenId : undefined;
  }

  private async resolveSenderIsGroupOwner(input: {
    runtime: AccountRuntime;
    accountId: string;
    chatId: string;
    senderOpenId: string;
  }): Promise<boolean | undefined> {
    const { runtime, accountId, chatId, senderOpenId } = input;
    const cacheKey = `${accountId}:${chatId}`;
    const cached = this.chatOwnerCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      // A fail-closed sentinel (ownerId undefined) resolves to false.
      return cached.ownerId === senderOpenId;
    }
    const epoch = this.ownerLookupEpoch;
    let lookup = this.chatOwnerLookups.get(cacheKey);
    if (!lookup) {
      const request = runtime.client.getChatOwner(chatId);
      lookup = request.finally(() => {
        if (this.chatOwnerLookups.get(cacheKey) === lookup) {
          this.chatOwnerLookups.delete(cacheKey);
        }
      });
      this.chatOwnerLookups.set(cacheKey, lookup);
    }
    let ownerId: string | undefined;
    let failure: { message: string } | undefined;
    try {
      ownerId = await lookup;
    } catch (error) {
      failure = { message: error instanceof Error ? error.message : String(error) };
    }
    if (failure) {
      await this.logger?.warn("feishu.chat_owner.lookup_failed", "failed to look up feishu chat owner; owner assertion skipped (fail closed)", {
        accountId,
        chatId,
        message: failure.message,
      });
    }
    if (epoch !== this.ownerLookupEpoch) {
      // A logout restarted the lifecycle mid-lookup: this answer belongs to
      // the previous one, so serve it to this turn only - never the cache.
      return ownerId === senderOpenId;
    }
    this.chatOwnerCache.set(cacheKey, failure || !ownerId
      ? { ownerId: undefined, expiresAt: Date.now() + GROUP_OWNER_FAILURE_CACHE_TTL_MS }
      : { ownerId, expiresAt: Date.now() + GROUP_OWNER_CACHE_TTL_MS });
    return ownerId === senderOpenId;
  }

  private async sendBackgroundCompletionNotice(input: {
    runtime: AccountRuntime;
    chatId: string;
    messageId: string;
    boundAlias: string;
    status: "done" | "error";
  }): Promise<void> {
    const text = buildFeishuCompletionNotice(toDisplaySessionAlias(input.boundAlias), input.status);
    try {
      await this.sendReplyWithGuard({
        runtime: input.runtime,
        chatId: input.chatId,
        replyToMessageId: input.messageId,
        text,
      });
    } catch (error) {
      await this.logger?.error("feishu.bg_notice.failed", "failed to send background completion notice", {
        chatId: input.chatId,
        boundAlias: input.boundAlias,
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }

  private async runTurn(input: {
    agent?: NonNullable<ReturnType<NonNullable<ChannelStartInput["routeConversation"]>>>;
    runtime: AccountRuntime;
    accountId: string;
    chatId: string;
    chatType: string | undefined;
    authenticatedHuman: boolean;
    chatKey: string;
    queueKey: string;
    messageId: string;
    requestText: string;
    media: ChannelMediaAttachment[];
    hadInboundMedia: boolean;
    conversationStopTasks: ActiveTask[];
    active: ActiveTask;
    abortController: AbortController;
    boundAlias: string | undefined;
  }): Promise<void> {
    const { runtime, accountId, chatId, chatType, chatKey, queueKey, messageId, requestText, media, active, abortController, boundAlias } = input;
    // "skipped" is the initial state: a turn that early-returns (no agent, or
    // suppressed/aborted before it produced output) NEVER ran, so it must not
    // be recorded as a completion. Only a real outcome flips this to done/error.
    let turnStatus: "done" | "error" | "skipped" = "skipped";
    try {
      if (!this.agent) return;
      if (active.suppressed) return;
      const ingress = {
        accountId, conversationId: chatKey, text: requestText, replyContextToken: messageId,
        ...(media.length > 0 ? { media } : {}),
        metadata: { ...buildFeishuRouteMetadata({ chatType, senderOpenId: active.senderOpenId, chatId, senderIsOwner: active.senderIsOwner }),
          channelMessageId: messageId, hadInboundMedia: input.hadInboundMedia, authenticatedHuman: input.authenticatedHuman,
          ...(boundAlias ? { boundSessionAlias: boundAlias } : {}), ...(input.authenticatedHuman ? { origin: "human" as const } : {}) },
        abortSignal: abortController.signal,
        ...(input.agent ? { humanStopSignal: active.humanStopController.signal } : {}),
      };
      const preparation = await input.agent?.prepareConversation?.(ingress);
      if (preparation?.stopPendingAcceptance) {
        const owned = input.conversationStopTasks.filter((task) => !task.suppressed);
        if (owned.length) await this.handleAbortFastPath({ runtime, activeTasks: owned, abortRequestMessageId: messageId,
          chatId, accountId, acknowledge: false });
      }
      // Accepted authority is immutable. A cache miss fails closed for this
      // turn; refresh asynchronously for later ingress without delaying it.
      if (input.agent && chatType === "group" && runtime.account.trustGroupOwner && active.senderOpenId) {
        void this.resolveSenderIsGroupOwner({ runtime, accountId, chatId, senderOpenId: active.senderOpenId }).catch(() => {});
      }
      active.typingState = await addTypingIndicator({
        client: runtime.client.sdk as unknown as FeishuReactionClient,
        messageId,
        accountId,
      });
      if (active.suppressed) return;

      // Try to set up streaming card if the account opted in. Any failure
      // (permission, SDK missing CardKit, network) falls back to static.
      const effectiveReplyMode = resolveEffectiveReplyMode(runtime.account.replyMode, chatType);
      if (effectiveReplyMode === "streaming") {
        active.cardController = await this.trySeedStreamingCard({ runtime, accountId, chatId, replyToMessageId: messageId });
      }
      // Abort can race the card seed: handleAbortFastPath may have flipped
      // suppressed while we were awaiting card.create / message.reply. In
      // that case the fast-path delivered a plain-text ack but had no card
      // to drive — so we must terminate the freshly-seeded card here, and
      // skip agent.chat entirely (its signal is already aborted).
      if (active.suppressed) {
        if (active.cardController && !active.cardController.isTerminated()) {
          try {
            await active.cardController.abort(getMessages().abortAck);
          } catch (error) {
            await this.logger!.error("feishu.abort.card_update_failed", "failed to render aborted card after seed-race", {
              accountId,
              chatId,
              message: error instanceof Error ? error.message : String(error),
            });
          }
        }
        return;
      }

      const safeReply = async (text: string): Promise<void> => {
        if (active.suppressed) return;
        if (active.cardController) {
          active.cardController.appendStream(text);
          return;
        }
        await this.sendReplyWithGuard({ runtime, chatId, replyToMessageId: messageId, text });
      };

      try {
        const response = await (input.agent ?? this.agent).chat({
          ...ingress,
          reply: safeReply,
          // Only consume the structured tool-event side-channel when we actually
          // have a card to render into. Without this gate, static-mode turns would
          // silently drop tool events because the transport's parser would route
          // them to `onToolEvent` instead of folding them into the text reply
          // stream — and our `cardController?.recordToolEvent` becomes a no-op when
          // the controller is null.
          ...(active.cardController ? {
            onToolEvent: (event) => {
              if (active.suppressed) return;
              active.cardController?.recordToolEvent(event);
            },
            onThought: (chunk) => {
              if (active.suppressed) return;
              active.cardController?.appendReasoning(chunk);
            },
            onPlan: (entries) => {
              if (active.suppressed) return;
              active.cardController?.recordPlan(entries);
            },
            onUsage: (usage) => {
              if (active.suppressed) return;
              active.cardController?.recordUsage(usage);
            },
          } : {}),
        });
        if (active.suppressed) return;
        await this.deliverResponse({ runtime, accountId, chatId, messageId, active, response });
        turnStatus = "done";
      } catch (error) {
        if (active.cardController && !active.cardController.isTerminated()) {
          await active.cardController.fail(error instanceof Error ? error.message : String(error));
        }
        turnStatus = "error";
        throw error;
      }
    } finally {
      active.rootAbortCleanup?.();
      active.rootAbortCleanup = null;
      if (boundAlias) {
        // markInactive always mirrors the markActive in handleMessageEvent,
        // regardless of outcome (including skipped turns).
        this.activeTurns?.markInactive(chatKey, boundAlias);
        // B-semantics completion awareness: if this turn produced a real
        // outcome (done/error) AND its session is no longer the chat's
        // foreground session, its streaming card already ran to completion in
        // the timeline. Record a completion SIGNAL (empty text — switch-back
        // does NOT replay) so /sessions shows ●, and send a short ping into the
        // chat (chatId, replying to the original message). The Feishu chat is
        // fixed — session switching is logical within it — so chatId is exactly
        // where the user now is. A "skipped" turn never ran, so it records nothing.
        if (turnStatus !== "skipped" && this.sessions && this.sessions.peekCurrentSessionAlias(chatKey) !== boundAlias) {
          await this.sessions.setBackgroundResult(chatKey, boundAlias, {
            text: "",
            status: turnStatus,
            finished_at: new Date().toISOString(),
          });
          await this.sendBackgroundCompletionNotice({ runtime, chatId, messageId, boundAlias, status: turnStatus });
        }
      }
      const stack = this.activeTasks.get(queueKey);
      if (stack) {
        const i = stack.indexOf(active);
        if (i >= 0) stack.splice(i, 1);
        if (stack.length === 0) this.activeTasks.delete(queueKey);
      }
      await removeTypingIndicator({
        client: runtime.client.sdk as unknown as FeishuReactionClient,
        state: active.typingState,
        accountId,
      });
    }
  }

  private async trySeedStreamingCard(input: {
    runtime: AccountRuntime;
    accountId: string;
    chatId: string;
    replyToMessageId?: string;
  }): Promise<StreamingCardController | null> {
    const { runtime, accountId, chatId } = input;
    try {
      const controller = new StreamingCardController({
        client: runtime.client.sdk as unknown as StreamingCardClient,
        accountId,
        flushIntervalMs: this.config.tuning.cardFlushIntervalMs,
        failureThreshold: this.config.tuning.cardFailureThreshold,
        cardBodyMaxChars: this.config.tuning.cardBodyMaxChars,
        imageResolveTimeoutMs: this.config.tuning.imageResolveTimeoutMs,
        imageMaxBytes: this.config.tuning.imageMaxBytes,
        imageCacheCap: this.config.tuning.imageCacheCap,
        onCardDegraded: ({ buffer, consecutiveFailures }) => {
          void this.logger?.error(
            "feishu.card.degraded",
            "streaming card updates failing; will deliver answer via plain reply",
            { accountId, chatId, consecutiveFailures, bufferChars: buffer.length },
          );
        },
      });
      await controller.seed({ to: chatId, ...(input.replyToMessageId ? { replyToMessageId: input.replyToMessageId } : {}) });
      return controller;
    } catch (error) {
      const permErr = extractPermissionError(error);
      await this.logger!.info("feishu.streaming.fallback", "streaming card seed failed; falling back to static", {
        accountId,
        chatId,
        reason: permErr ? "permission" : "seed_error",
        message: error instanceof Error ? error.message : String(error),
      });
      if (permErr) await this.maybeNotifyPermissionError({ runtime, chatId, error });
      return null;
    }
  }

  private async deliverResponse(input: {
    runtime: AccountRuntime;
    accountId: string;
    chatId: string;
    messageId: string;
    active: ActiveTask;
    response: Awaited<ReturnType<NonNullable<FeishuChannel["agent"]>["chat"]>>;
  }): Promise<void> {
    const { runtime, accountId, chatId, messageId, active, response } = input;
    const responseText = response.text?.trim() ?? "";
    if (active.cardController) {
      // Always terminate the card — even if the agent returned no text,
      // otherwise the user sees "Processing..." forever.
      await active.cardController.complete(responseText.length > 0 ? response.text : undefined);
      // If the card subsystem gave up (N consecutive update failures),
      // deliver the answer as a plain reply so the user still sees it.
      if (active.cardController.isDegraded() && responseText.length > 0) {
        await this.sendReplyWithGuard({ runtime, chatId, replyToMessageId: messageId, text: response.text! });
      }
    } else if (responseText.length > 0) {
      await this.sendReplyWithGuard({ runtime, chatId, replyToMessageId: messageId, text: response.text! });
    }
    for (const item of normalizeMediaArray(response.media)) {
      if (active.suppressed) return;
      const safePath = await resolveSafeOutboundMediaPath(
        item.filePath,
        [this.deps.mediaStore?.rootDir, ...(this.deps.allowedMediaRoots ?? [])].filter((x): x is string => typeof x === "string"),
      );
      if (!safePath) {
        await this.logger!.error("feishu.media.rejected", "outbound media path rejected", { filePath: item.filePath, accountId });
        continue;
      }
      try {
        const mediaReplyTarget = isMessageUnavailable(messageId, accountId) ? undefined : messageId;
        await sendMediaFeishu({
          client: runtime.client.sdk as never,
          to: chatId,
          media: { ...item, filePath: safePath },
          ...(mediaReplyTarget ? { replyToMessageId: mediaReplyTarget } : {}),
        });
      } catch (error) {
        markIfUnavailableError(messageId, error, accountId);
        if (await this.maybeNotifyPermissionError({ runtime, chatId, error })) continue;
        await this.logger!.error("feishu.media.send_failed", "failed to send feishu media", {
          message: error instanceof Error ? error.message : String(error),
          accountId,
        });
      }
    }
  }

  private async downloadInboundAttachments(input: {
    runtime: AccountRuntime;
    accountId: string;
    chatKey: string;
    messageId: string;
    resources: FeishuResourceDescriptor[];
    initialSkipped: string[];
  }): Promise<{ media: ChannelMediaAttachment[]; skipped: string[] }> {
    const { runtime, accountId, chatKey, messageId, resources, initialSkipped } = input;
    const mediaStore = this.deps.mediaStore ?? new RuntimeMediaStore({ rootDir: path.join(process.cwd(), ".weacpx-media") });
    const media: ChannelMediaAttachment[] = [];
    const skipped = [...initialSkipped];
    for (const resource of resources.slice(0, DEFAULT_MAX_ATTACHMENTS_PER_MESSAGE)) {
      try {
        const downloaded = await downloadFeishuMessageResource({
          client: runtime.client.sdk as never,
          messageId,
          fileKey: resource.fileKey,
          resourceType: resource.kind === "image" ? "image" : "file",
          maxBytes: resource.kind === "image" ? DEFAULT_IMAGE_MAX_BYTES : DEFAULT_ATTACHMENT_MAX_BYTES,
        });
        media.push(
          await mediaStore.saveMediaBuffer({
            channelId: "feishu",
            accountId,
            chatKey,
            messageId,
            fileName: downloaded.fileName ?? resource.fileName,
            mimeType: downloaded.contentType ?? defaultMimeForKind(resource.kind),
            kind: resource.kind,
            buffer: downloaded.buffer,
            sourceResourceId: resource.fileKey,
            maxBytes: resource.kind === "image" ? DEFAULT_IMAGE_MAX_BYTES : DEFAULT_ATTACHMENT_MAX_BYTES,
          }),
        );
      } catch (error) {
        skipped.push(`Skipped ${resource.kind} ${resource.fileKey}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    return { media, skipped };
  }

  private async handleAbortFastPath(input: {
    runtime: AccountRuntime;
    activeTasks: ActiveTask[];
    abortRequestMessageId: string;
    chatId: string;
    accountId: string;
    acknowledge?: boolean;
  }): Promise<void> {
    const { runtime, activeTasks, abortRequestMessageId, chatId, accountId } = input;
    // Suppress and signal every pending entry in the selected execution domain.
    // The most-recent entry decides whether the ack lands as a card update vs
    // plain reply.
    for (const t of activeTasks) {
      t.suppressed = true;
      try {
        t.humanStopController.abort();
        t.abortController.abort();
      } catch {
        // AbortController.abort() never throws in practice; defensive
      }
    }
    const target = activeTasks[activeTasks.length - 1]!;
    await this.logger!.info("feishu.abort.triggered", "abort fast-path triggered for active task", {
      accountId,
      chatId,
      activeMessageId: target.messageId,
      abortRequestMessageId,
      suppressedCount: activeTasks.length,
      mode: target.cardController ? "streaming" : "static",
    });
    // Clear typing indicators for all suppressed turns.
    await Promise.all(activeTasks.map((t) => removeTypingIndicator({
      client: runtime.client.sdk as unknown as FeishuReactionClient,
      state: t.typingState,
      accountId,
    })));
    // Drive every live card to the aborted state. If we only drove the most
    // recent one, older queued cards that were already seeded would stay
    // showing "Processing..." forever (suppressed → agent body short-circuits
    // before reaching complete()).
    const cardTasks = activeTasks.filter(
      (t) => t.cardController && !t.cardController.isTerminated(),
    );
    let cardAcked = false;
    for (const t of cardTasks) {
      try {
        await t.cardController!.abort(getMessages().abortAck);
        cardAcked = true;
      } catch (error) {
        await this.logger!.error("feishu.abort.card_update_failed", "failed to render aborted card", {
          accountId,
          chatId,
          activeMessageId: t.messageId,
          message: error instanceof Error ? error.message : String(error),
        });
      }
    }
    if (cardAcked || input.acknowledge === false) return;
    try {
      await this.sendReplyWithGuard({
        runtime,
        chatId,
        replyToMessageId: abortRequestMessageId,
        text: getMessages().abortAck,
      });
    } catch (error) {
      await this.logger!.error("feishu.abort.ack_failed", "failed to send abort acknowledgement", {
        accountId,
        chatId,
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }

  private async sendReplyWithGuard(input: {
    runtime: AccountRuntime;
    chatId: string;
    replyToMessageId: string;
    text: string;
  }): Promise<void> {
    const { runtime, chatId, replyToMessageId, text } = input;
    const accountId = runtime.account.accountId;
    const replyTarget = isMessageUnavailable(replyToMessageId, accountId) ? undefined : replyToMessageId;
    try {
      await sendTextFeishu({
        client: runtime.client.sdk,
        to: chatId,
        text,
        ...(replyTarget ? { replyToMessageId: replyTarget } : {}),
      });
    } catch (error) {
      if (replyTarget && markIfUnavailableError(replyToMessageId, error, accountId)) {
        await sendTextFeishu({ client: runtime.client.sdk, to: chatId, text });
        return;
      }
      if (await this.maybeNotifyPermissionError({ runtime, chatId, error })) return;
      throw error;
    }
  }

  private async maybeNotifyPermissionError(input: {
    runtime: AccountRuntime;
    chatId: string;
    error: unknown;
  }): Promise<boolean> {
    const permErr = extractPermissionError(input.error);
    if (!permErr) return false;
    const cooldownKey = `${input.runtime.account.accountId}:${input.chatId}:${permErr.code}`;
    if (!this.permissionNotifier.tryReserve(cooldownKey)) {
      await this.logger?.info("feishu.permission.suppressed", "permission notification suppressed by cooldown", {
        accountId: input.runtime.account.accountId,
        chatId: input.chatId,
        code: permErr.code,
      });
      return true;
    }
    await this.logger?.info("feishu.permission.notify", "surfacing feishu permission error to user", {
      accountId: input.runtime.account.accountId,
      chatId: input.chatId,
      code: permErr.code,
      grantUrl: permErr.grantUrl,
    });
    try {
      await sendTextFeishu({
        client: input.runtime.client.sdk,
        to: input.chatId,
        text: formatPermissionNotice(permErr),
      });
      this.permissionNotifier.commit(cooldownKey);
    } catch (notifyError) {
      // Don't burn the cooldown on a failed delivery — the user got nothing.
      this.permissionNotifier.rollback(cooldownKey);
      await this.logger?.error("feishu.permission.notify_failed", "failed to deliver permission notification", {
        accountId: input.runtime.account.accountId,
        chatId: input.chatId,
        message: notifyError instanceof Error ? notifyError.message : String(notifyError),
      });
    }
    return true;
  }
}


function formatScheduledFailureText(input: ScheduledChannelMessageInput, error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return input.taskId
    ? getMessages().scheduledFailureWithId(String(input.taskId), message)
    : getMessages().scheduledFailure(message);
}

function defaultMimeForKind(kind: "image" | "file" | "audio" | "video"): string {
  if (kind === "image") return "image/*";
  if (kind === "audio") return "audio/opus";
  if (kind === "video") return "video/mp4";
  return "application/octet-stream";
}

function appendSkippedAttachmentNotes(text: string, notes: string[]): string {
  if (notes.length === 0) return text;
  return [text, "", "Attachment notes:", ...notes.map((note) => `- ${note}`)].filter(Boolean).join("\n");
}

/**
 * `auto` resolves to streaming for direct chats and static for groups, since
 * cards in group chats are visually heavier and the multi-message static path
 * is fine when group members aren't watching a single conversation.
 */
function resolveEffectiveReplyMode(
  configured: "static" | "streaming" | "auto",
  chatType: string | undefined,
): "static" | "streaming" {
  if (configured !== "auto") return configured;
  return chatType === "group" ? "static" : "streaming";
}
