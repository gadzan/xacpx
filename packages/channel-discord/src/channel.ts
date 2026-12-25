import path from "node:path";
import { ActiveConsumerLockError, coreHomeDir, createConversationExecutor, resolveTurnLane, toDisplaySessionAlias } from "xacpx/plugin-api";
import type {
  ChannelStartInput,
  ChannelPermissionDecision,
  ChannelPermissionRequest,
  ChannelElicitationDecision,
  ChannelElicitationRequest,
  ConversationExecutor,
  CoordinatorMessageInput,
  CreateChannelDeps,
  ScheduledChannelMessageInput,
  MessageChannelRuntime,
  OrchestrationDeliveryCallbacks,
  ChannelRuntimeStatusFact,
  ChannelVerifyOutcome,
  ConsumerLock,
  ConsumerLockOptions,
  ConsumerLockMetadata,
  PermissionOutcome,
  ToolUseEvent,
} from "xacpx/plugin-api";
import { homedir } from "node:os";
import { join, dirname } from "node:path";
import { mkdir, open, readFile, rm, stat } from "node:fs/promises";
import { createHash, randomUUID } from "node:crypto";
import type { DiscordChannelConfig, DiscordResolvedAccountConfig } from "./config.js";
import { parseDiscordChannelConfig } from "./config.js";
import type {
  DeliveryTarget,
  DiscordActionRow,
  DiscordButtonInteraction,
  DiscordInboundMessage,
  DiscordModalSubmitInteraction,
  DiscordRoute,
  DiscordSelectActionRow,
  DiscordSelectInteraction,
} from "./types.js";
import type { DiscordBotIdentity, DiscordClientLike } from "./discord-client.js";
import {
  buildPermissionComponents,
  buildPermissionContent,
  createPermissionToken,
  handlePermissionButtonClick,
  terminalPermissionText,
  type PendingDiscordPermission,
} from "./permission-ui.js";
import { checkElicitationRenderability } from "./elicitation-limits.js";
import {
  authorizeElicitationClick,
  buildElicitationFieldCard,
  buildElicitationOpening,
  buildElicitationModal,
  buildElicitationReviewCard,
  createElicitationToken,
  ELICITATION_CUSTOM_ID_PREFIX,
  handleElicitationClick,
  parseElicitationCustomId,
  parseElicitationFieldCustomId,
  parseElicitationModalCustomId,
  parseModalAnswer,
  type ElicitationClickOutcome,
  type ElicitationUiAction,
} from "./elicitation-ui.js";
import type { PendingDiscordElicitation } from "./elicitation-state.js";
import {
  createAnswerMap,
  nextUnresolvedKey,
  recordAnswer,
  trySettle,
} from "./elicitation-state.js";
import { createDiscordClient } from "./discord-client.js";
import { MessageDedup, isMessageExpired } from "./message-dedup.js";
import {
  buildDiscordChatKey,
  buildDiscordQueueKey,
  buildDiscordRoute,
  evaluateDiscordAccessPolicy,
  isDiscordReplyToBot,
  parseDiscordChatKey,
  resolveChannelRequireMention,
  shouldHandleDiscordMessage,
  cleanDiscordMention,
} from "./inbound.js";
import { isLikelyAbortText } from "./abort-detect.js";
import { t as getMessages, setChannelLocale } from "./i18n/index.js";
import { RuntimeMediaStore, DEFAULT_MAX_ATTACHMENTS_PER_MESSAGE } from "./media-store.js";
import { resolveSafeOutboundMediaPath } from "./outbound-media-safety.js";
import { normalizeMediaArray, type ChannelMediaAttachment } from "./media-types.js";
import { downloadDiscordAttachment, extractDiscordAttachments, inferMediaKind } from "./media.js";
import { chunkDiscordText } from "./chunk.js";
import { renderDiscordMarkdown } from "./markdown.js";
import { createDiscordPreviewStream, type DiscordPreviewStream } from "./preview-stream.js";
import { sendWithThreadFallback } from "./outbound.js";
import { buildXacpxSlashCommands, registerDiscordCommands } from "./discord-commands.js";
type OrchestrationTaskRecord = Parameters<MessageChannelRuntime["notifyTaskCompletion"]>[0];

const ACCOUNT_IDENTIFY_STAGGER_MS = 5500;

interface DiscordChannelDeps extends CreateChannelDeps {
  createClient?: (account: DiscordResolvedAccountConfig) => DiscordClientLike;
  fetchImpl?: typeof fetch;
  /** Override the inter-account identify stagger (test hook). */
  identifyStaggerMs?: number;
}

interface AccountRuntime {
  account: DiscordResolvedAccountConfig;
  client: DiscordClientLike;
  botUserId: string;
  botTag?: string;
  /** IM-018: last COMPLETED auth verdict for this account (in-memory only).
   *  Cancelled probes never write here, so a previous verdict survives. */
  lastVerification?: { result: "verified"; at: number } | { result: "failed"; at: number; errorCode: string };
}

interface ActiveTask {
  executionDomain: "session" | "conversation";
  accountId: string;
  channelId: string;
  guildId?: string;
  /**
   * Parent channel of a thread turn, taken from the inbound message. The
   * archived-thread fallback uses this instead of a REST lookup, so the parent
   * of a dead thread is known without asking Discord about it.
   */
  parentChannelId: string | null;
  messageId: string;
  senderId?: string;
  chatKind?: string;
  queueKey: string;
  boundAlias?: string;
  abortController: AbortController;
  humanStopController: AbortController;
  /** Releases this turn's listener on the channel-level abort signal. Cleared in
   *  runTurn's finally so a long-lived daemon does not accumulate one listener
   *  per handled message. */
  rootAbortCleanup: (() => void) | null;
  suppressed: boolean;
  previewStream: DiscordPreviewStream | null;
  stopTyping: (() => void) | null;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function defaultMimeForKind(kind: "image" | "file" | "audio" | "video"): string {
  if (kind === "image") return "image/png";
  if (kind === "audio") return "audio/ogg";
  if (kind === "video") return "video/mp4";
  return "application/octet-stream";
}

function appendSkippedAttachmentNotes(text: string, notes: string[]): string {
  if (notes.length === 0) return text;
  const suffix = notes.map((n) => `[${n}]`).join("\n");
  return text ? `${text}\n${suffix}` : suffix;
}

function resolveEffectiveReplyMode(
  configured: "static" | "streaming" | "auto",
): "static" | "streaming" {
  if (configured === "auto") return "streaming";
  return configured;
}

/**
 * Whether a Discord error means "that message is already gone".
 *
 * `deleteMessage` on an id the platform no longer knows returns 404 /
 * "Unknown Message", which is the outcome the caller wanted — retrying it can
 * only fail again. Every other error is a real failure and must propagate, or a
 * stale continuation would be forgotten while still being visible.
 */
function isUnknownMessageError(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const record = error as { code?: unknown; status?: unknown; message?: unknown };
  if (record.code === 10008) return true;
  if (record.code === "UNKNOWN_MESSAGE") return true;
  if (record.status === 404) return true;
  if (typeof record.message === "string" && /unknown message/i.test(record.message)) return true;
  return false;
}

function formatScheduledFailureText(input: ScheduledChannelMessageInput, error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return input.taskId
    ? getMessages().scheduledFailureWithId(input.taskId, message)
    : getMessages().scheduledFailure(message);
}

function buildDiscordCompletionNotice(displayAlias: string, status: "done" | "error"): string {
  return status === "done" ? getMessages().completionDone(displayAlias) : getMessages().completionError(displayAlias);
}

/**
 * The terminal wording for a recorded terminal state.
 *
 * Every terminal path funnels through here so a card always names the outcome the
 * daemon actually settled with. Before this existed the send-race terminal render
 * hard-coded "cancelled", which told a user who pressed Decline that they had
 * cancelled — the same card-contradicts-decision class the decline and cancel
 * render paths already fixed.
 */
function terminalTextFor(state: NonNullable<PendingDiscordElicitation["terminalState"]>): string {
  const messages = getMessages();
  switch (state) {
    case "expired": return messages.elicitationExpired;
    case "declined": return messages.elicitationDeclined;
    case "accepted": return messages.elicitationAccepted;
    default: return messages.elicitationCancelled;
  }
}

export class DiscordChannel implements MessageChannelRuntime {
  readonly id = "discord";
  readonly nativeSessionListFormat: "cards" | "table" = "cards";
  /**
   * Form renderer only, declared because it is implemented (see
   * `requestElicitation` below). Core advertises elicitation support only when
   * a channel both declares a mode and implements the method, so a missing
   * implementation would advertise a capability the broker then fails on.
   *
   * URL mode is deliberately absent: this renderer collects form values and
   * has no URL dispatch, and `ChannelElicitationRequest` carries form data only.
   */
  readonly elicitationModes = ["form"] as const;

  private readonly accounts: Map<string, AccountRuntime> = new Map();
  private dedup: MessageDedup;
  private markDelivered: OrchestrationDeliveryCallbacks["markTaskNoticeDelivered"] | null = null;
  private markFailed: OrchestrationDeliveryCallbacks["markTaskNoticeFailed"] | null = null;
  private agent: ChannelStartInput["agent"] | null = null;
  private routeConversation: ChannelStartInput["routeConversation"];
  private quota: ChannelStartInput["quota"] | null = null;
  private logger: ChannelStartInput["logger"] | null = null;
  private sessions: ChannelStartInput["sessions"] | null = null;
  private activeTurns: ChannelStartInput["activeTurns"] | null = null;
  private abortSignal: AbortSignal | null = null;
  private readonly executor: ConversationExecutor = createConversationExecutor();
  private readonly conversationExecutor: ConversationExecutor = createConversationExecutor();
  private readonly activeTasks: Map<string, ActiveTask[]> = new Map();
  private readonly pendingPermissions: Map<string, PendingDiscordPermission> = new Map();
  private readonly pendingElicitations: Map<string, PendingDiscordElicitation> = new Map();
  /**
   * Per-elicitation serialization for non-terminal UI transitions.
   *
   * `interactionCreate` dispatches fire-and-forget, so two button interactions
   * for the SAME pending elicitation can run concurrently. A boolean
   * `submitGateClosed` on shared entry state is then not a lock: transition A
   * closes the gate and reopens it after its own continuation sync, while
   * transition B is still editing or deleting the review's continuations —
   * leaving a live Submit over a mixed review. Both also write
   * `entry.reviewPage`, so whichever async completion lands last wins.
   *
   * Queueing makes "one UI transition at a time" a structural property: the
   * gate's close/reopen, the continuation mutation, and the primary publish are
   * one uninterrupted sequence. A generation counter alone would not be enough,
   * because two transactions could still edit the same continuation messages in
   * place and the final UI would depend on completion order.
   */
  private readonly elicitationRenderQueues: Map<string, Promise<void>> = new Map();
  private readonly config: DiscordChannelConfig;
  private readonly deps: DiscordChannelDeps;

  constructor(
    options: Record<string, unknown> | undefined,
    deps: DiscordChannelDeps = {},
  ) {
    this.config = parseDiscordChannelConfig(options);
    this.deps = deps;
    // Dedup defaults come from config top-level (first account's values are used for sizing;
    // per-account dedup is not needed — dedup is scoped by accountId anyway via tryRecord).
    this.dedup = new MessageDedup({ ttlMs: this.config.dedupTtlMs, maxEntries: this.config.dedupMaxEntries });
  }

  isLoggedIn(): boolean {
    return this.config.accounts.some((account) => account.enabled && account.configured);
  }

  async login(): Promise<string> {
    if (this.isLoggedIn()) return "discord credentials configured";
    throw new Error("Discord uses channel.options.token; configure it via xacpx channel add discord --token <bot-token>");
  }

  /**
   * IM-018 observed-status sample: synchronous, per account, no I/O.
   * `connection` lights ONLY from the live client's `isReady()` — a
   * verified credential alone never reads as connected. After stop/logout
   * the runtime is gone, so the row falls back to unknown/unverified.
   */
  getStatusFact(accountId: string | null): ChannelRuntimeStatusFact | undefined {
    const account = this.config.accounts.find((candidate) => candidate.accountId === (accountId ?? this.config.defaultAccount));
    if (!account) return undefined;
    const runtime = this.accounts.get(account.accountId);
    if (!runtime) return undefined;
    let ready = false;
    try {
      ready = typeof runtime.client.isReady === "function" ? runtime.client.isReady() === true : false;
    } catch {
      ready = false;
    }
    return {
      connection: ready ? { state: "connected" } : { state: "disconnected" },
      ...(runtime.lastVerification ? { lastVerification: runtime.lastVerification } : {}),
    };
  }

  /**
   * IM-018 explicit verification with the account's STORED token (REST
   * identity read; no Gateway session, no message, no start/stop change).
   * Completed probes record a verdict; a caller abort records NOTHING so
   * the previous verdict survives, while our own deadline records
   * failed/timeout. Failures are classified to desensitized codes only.
   */
  async verifyAccount(accountId: string | null, opts: { signal: AbortSignal; timeoutMs: number }): Promise<ChannelVerifyOutcome> {
    const account = this.config.accounts.find((candidate) => candidate.accountId === (accountId ?? this.config.defaultAccount));
    if (!account) return { status: "failed", errorCode: "network_unreachable" };
    const callVerify = async (signal: AbortSignal) => {
      const runtime = this.accounts.get(account.accountId);
      if (runtime && typeof runtime.client.verifyWithToken === "function") {
        return await runtime.client.verifyWithToken(account.token, { signal });
      }
      if (runtime) return { botUserId: runtime.botUserId };
      const probe = createDiscordClient({
        token: account.token,
        applicationId: account.applicationId || undefined,
        intentsMessageContent: account.intents.messageContent,
        intentsGuildMembers: account.intents.guildMembers,
      });
      if (typeof probe.verifyWithToken !== "function") return { botUserId: "" };
      return await probe.verifyWithToken(account.token, { signal });
    };
    const record = (errorCode: string) => {
      const runtime = this.accounts.get(account.accountId);
      if (runtime) runtime.lastVerification = { result: "failed", at: Date.now(), errorCode };
      return { status: "failed" as const, errorCode };
    };
    if (opts.signal.aborted) return { status: "cancelled" };
    const deadline = new AbortController();
    const timer = setTimeout(() => deadline.abort(), Math.max(1, opts.timeoutMs));
    if (typeof timer.unref === "function") timer.unref();
    const onCallerAbort = () => deadline.abort();
    opts.signal.addEventListener("abort", onCallerAbort, { once: true });
    try {
      const identity = await callVerify(deadline.signal);
      if (opts.signal.aborted) return { status: "cancelled" };
      if (!identity.botUserId) return record("network_unreachable");
      const runtime = this.accounts.get(account.accountId);
      if (runtime) runtime.lastVerification = { result: "verified", at: Date.now() };
      return { status: "verified" };
    } catch (error) {
      if (opts.signal.aborted) return { status: "cancelled" };
      if (deadline.signal.aborted) return record("timeout");
      return record(classifyDiscordVerifyError(error));
    } finally {
      clearTimeout(timer);
      opts.signal.removeEventListener("abort", onCallerAbort);
    }
  }

  async logout(): Promise<void> {
    this.invalidateAllPendingPermissions("cancelled");
    // Awaited: the terminal renders are queued behind any in-flight UI
    // transition, and `client.destroy()` below must not win that race. Draining
    // is what leaves every card inert rather than interactive-with-no-handler.
    await this.invalidateAllPendingElicitations("cancelled");
    await this.abortAllActiveTasks();
    for (const runtime of this.accounts.values()) {
      try {
        await runtime.client.destroy();
      } catch {
        // ignore
      }
    }
    this.accounts.clear();
    this.dedup.dispose();
  }

  async stop(_reason?: string): Promise<void> {
    // Abort in-flight turns while the clients are still alive, so a preview
    // message can still be deleted; the turns themselves are not awaited.
    // Pending permission UI and elicitation wizards are invalidated first so no
    // stale button can resolve after shutdown. For elicitation this also means
    // no stale wizard step can commit an answer after the turn is gone.
    this.invalidateAllPendingPermissions("cancelled");
    // Drained before the clients are destroyed — see `logout()`.
    await this.invalidateAllPendingElicitations("cancelled");
    await this.abortAllActiveTasks();
    for (const runtime of this.accounts.values()) {
      try {
        await runtime.client.destroy();
      } catch {
        // ignore
      }
    }
    this.accounts.clear();
    this.dedup.dispose();
    this.agent = null;
    this.quota = null;
    this.logger = null;
    this.abortSignal = null;
  }

  createConsumerLock(options?: ConsumerLockOptions): ConsumerLock {
    // One lock file per enabled token (F6: a Discord token allows exactly one
    // Gateway session). Files are named by sha256(token) alone — accountId is
    // NOT part of the name, so re-homing a token under a different accountId
    // still contends, and two processes whose token sets intersect at all
    // cannot both start that shared token. A process holding N distinct tokens
    // acquires N locks and rolls them back if any one conflicts.
    //
    // Core's injected lockFilePath is config-scoped (it lives under the
    // XACPX_CONFIG runtime dir) and therefore cannot anchor a token-global
    // Discord Gateway lock: two config roots on one machine would each get
    // their own file and start the same token twice. The token namespace is
    // always the user-global core home, so only `onDiagnostic` is forwarded.
    const dir = join(discordCoreHomeDir(), "runtime");
    const lockPaths = [...new Set(
      this.config.accounts
        .filter((account) => account.enabled && account.configured)
        .map((account) => account.token),
    )]
      .map((token) => join(dir, `discord-consumer-${discordTokenLockFingerprint(token)}.lock.json`))
      .sort();
    return composeConsumerLocks(
      lockPaths.map((lockFilePath) => createDiscordConsumerLock({ onDiagnostic: options?.onDiagnostic, lockFilePath })),
    );
  }

  configureOrchestration(callbacks: OrchestrationDeliveryCallbacks): void {
    this.markDelivered = callbacks.markTaskNoticeDelivered;
    this.markFailed = callbacks.markTaskNoticeFailed;
  }

  async start(input: ChannelStartInput): Promise<void> {
    setChannelLocale(input.locale ?? "en");
    this.agent = input.agent;
    this.routeConversation = input.routeConversation;
    this.quota = input.quota;
    this.logger = input.logger;
    this.sessions = input.sessions ?? null;
    this.activeTurns = input.activeTurns ?? null;
    this.abortSignal = input.abortSignal;

    const eligible = this.config.accounts.filter((account) => account.enabled && account.configured);
    await input.logger.info("discord.start", "starting discord channel", {
      accountCount: eligible.length,
      accounts: eligible.map((a) => a.accountId),
    });

    // Stagger identify to avoid 5s window clash (D8). Each account's
    // initial Gateway login must succeed for that account to be considered
    // started. Failures are isolated per-account, but if every enabled
    // account fails we must reject so MessageChannelRegistry.startAll can
    // record the channel startup failure (review #3).
    let startedCount = 0;
    let lastError: unknown = null;
    const staggerMs = this.deps.identifyStaggerMs ?? ACCOUNT_IDENTIFY_STAGGER_MS;
    for (let i = 0; i < eligible.length; i++) {
      const account = eligible[i]!;
      if (i > 0) await sleep(staggerMs);
      if (input.abortSignal.aborted) break;
      try {
        await this.startAccount(account, input);
        startedCount++;
      } catch (error) {
        lastError = error;
        // startAccount already logged and cleaned up the runtime entry;
        // continue to next account so a single bad token does not block others.
      }
    }

    if (eligible.length > 0 && startedCount === 0 && !input.abortSignal.aborted) {
      const message = lastError instanceof Error ? lastError.message : String(lastError ?? "unknown error");
      await input.logger.error("discord.start.all_failed", "all discord accounts failed to start", {
        accountCount: eligible.length,
        message,
      });
      throw new Error(`all ${eligible.length} discord account(s) failed to start; last error: ${message}`);
    }

    // Keep alive until abort.
    if (eligible.length > 0) {
      await new Promise<void>((resolve) => {
        if (input.abortSignal.aborted) {
          resolve();
          return;
        }
        input.abortSignal.addEventListener("abort", () => resolve(), { once: true });
      });
    }
  }

  private async startAccount(account: DiscordResolvedAccountConfig, input: ChannelStartInput): Promise<void> {
    const client = this.deps.createClient?.(account) ??
      createDiscordClient({
        token: account.token,
        applicationId: account.applicationId || undefined,
        intentsMessageContent: account.intents.messageContent,
        intentsGuildMembers: account.intents.guildMembers,
      });

    // Identity comes from the Gateway session itself. A REST probe can return
    // an empty botUserId while login still succeeds, and every guard keyed on
    let identity: DiscordBotIdentity;
    try {
      identity = await client.start({
        handlers: {
          onMessage: (msg) => {
            void this.handleMessageEvent(account.accountId, msg).catch(async (err) => {
              await input.logger.error("discord.message.handle_failed", "failed to handle discord message", {
                accountId: account.accountId,
                messageId: msg.id,
                message: err instanceof Error ? err.message : String(err),
              });
            });
          },
          onButton: (interaction) => {
            // Routed by custom-id namespace so the two interaction families
            // cannot collide: an elicitation id must never reach the permission
            // handler (whose `allowed` outcomes would reject it) and vice versa.
            if (interaction.customId.startsWith(ELICITATION_CUSTOM_ID_PREFIX)) {
              // A field control on a text-like field opens a modal; every other
              // elicitation control drives the wizard state machine.
              const parsed = parseElicitationCustomId(interaction.customId);
              if (parsed && parsed.action === "field" && parsed.fieldIndex !== undefined) {
                void this.handleElicitationAnswerPrompt(interaction, parsed.fieldIndex, parsed.revision).catch(() => {});
                return;
              }
              void this.handleElicitationButton(interaction).catch(() => {});
              return;
            }
            void this.handlePermissionButton(interaction).catch(() => {});
          },
          onSelect: (interaction) => {
            if (!interaction.customId.startsWith(ELICITATION_CUSTOM_ID_PREFIX)) return;
            void this.handleElicitationSelect(interaction).catch(() => {});
          },
          onModalSubmit: (interaction) => {
            if (!interaction.customId.startsWith(ELICITATION_CUSTOM_ID_PREFIX)) return;
            void this.handleElicitationModalSubmit(interaction).catch(() => {});
          },
        },
        abortSignal: input.abortSignal,
      });
    } catch (error) {
      // Initial Gateway login failed — this account is not started. Propagate
      // so start() can decide whether all accounts failed (review #3).
      try {
        await client.destroy();
      } catch {}
      await input.logger.error("discord.client.start_failed", "discord client start failed", {
        accountId: account.accountId,
        message: error instanceof Error ? error.message : String(error),
      });
      throw error;
    }
    if (!identity.botUserId) {
      try {
        await client.destroy();
      } catch {}
      await input.logger.error("discord.client.start_failed", "discord client started without bot identity", {
        accountId: account.accountId,
      });
      throw new Error(`discord account "${account.accountId}" became ready without a bot identity`);
    }

    const shouldRegisterAutocomplete = account.enableAutocomplete !== false;
    const effectiveAppId = account.applicationId || identity.botUserId;
    if (shouldRegisterAutocomplete && effectiveAppId) {
      const commands = buildXacpxSlashCommands();
      try {
        await registerDiscordCommands({
          token: account.token,
          applicationId: effectiveAppId,
          commands,
        });
        await input.logger.info("discord.commands.registered", "registered discord application commands (global)", {
          accountId: account.accountId,
          count: commands.length,
          applicationId: effectiveAppId,
        });
      } catch (error) {
        await input.logger.warn("discord.commands.register_failed", "failed to register discord application commands (global)", {
          accountId: account.accountId,
          message: error instanceof Error ? error.message : String(error),
        });
      }
      const guildIds = new Set<string>();
      for (const gid of Object.keys(account.guilds ?? {})) guildIds.add(gid);
      const anyClient = client as unknown as { guilds?: { cache?: Map<string, unknown> | { keys(): Iterable<string> } } };
      try {
        const cache = anyClient.guilds?.cache as unknown as Map<string, unknown> | undefined;
        if (cache && typeof (cache as Map<string, unknown>).keys === "function") {
          for (const gid of (cache as Map<string, unknown>).keys()) guildIds.add(gid as string);
        }
      } catch {}
      for (const guildId of guildIds) {
        try {
          await registerDiscordCommands({ token: account.token, applicationId: effectiveAppId, guildId, commands });
          await input.logger.info("discord.commands.registered_guild", "registered discord guild commands", { accountId: account.accountId, guildId });
        } catch (error) {
          await input.logger.warn("discord.commands.register_failed_guild", "failed to register guild commands", { accountId: account.accountId, guildId, message: error instanceof Error ? error.message : String(error) });
        }
      }
    } else if (shouldRegisterAutocomplete && !effectiveAppId) {
      await input.logger.warn("discord.commands.register_skipped", "autocomplete enabled but no applicationId or botUserId available", {
        accountId: account.accountId,
      });
    }

    // IM-018 follow-up: a resolved login is a CONNECTION fact (read back
    // live via isReady()), never a verification verdict. Only an explicit
    // verifyAccount probe may set lastVerification — startup records none,
    // so `verification` stays unverified until the user actually verifies
    // (IM-013: explicit verification is independent of connection).
    this.accounts.set(account.accountId, {
      account,
      client,
      botUserId: identity.botUserId,
      ...(identity.botTag ? { botTag: identity.botTag } : {}),
    });
  }

  async notifyTaskCompletion(task: OrchestrationTaskRecord): Promise<void> {
    if (!task.chatKey || !task.chatKey.startsWith("discord:")) return;
    try {
      await this.sendRouteText(task.chatKey, task.resultText || task.summary || getMessages().taskCompleted);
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
    if (!task.chatKey || !task.chatKey.startsWith("discord:")) return;
    await this.sendRouteText(task.chatKey, text);
  }

  async sendCoordinatorMessage(input: CoordinatorMessageInput): Promise<void> {
    if (!input.chatKey.startsWith("discord:")) return;
    await this.sendRouteText(input.chatKey, input.text);
  }

  async requestPermission(request: ChannelPermissionRequest): Promise<ChannelPermissionDecision> {
    const route = parseDiscordChatKey(request.chatKey);
    if (!route) throw new Error(`cannot route Discord permission to non-Discord chatKey: ${request.chatKey}`);
    const runtime = this.accounts.get(route.accountId);
    if (!runtime) throw new Error(`discord account "${route.accountId}" is not started`);
    const target: DeliveryTarget = { channelId: route.channelId, ...(route.guildId ? { guildId: route.guildId } : {}) };
    const token = createPermissionToken();
    const content = buildPermissionContent(request);
    const components = buildPermissionComponents(token, request.availableOutcomes);
    let settle: (decision: ChannelPermissionDecision) => void = () => {};
    let rejectPromise: (error: Error) => void = () => {};
    const done = new Promise<ChannelPermissionDecision>((resolve, reject) => {
      settle = resolve;
      rejectPromise = reject;
    });
    // Eagerly observe rejections: abort/expiry/stop may reject `done` while
    // the code below is still awaiting `sendMessage()`. Without an attached
    // handler the rejection is unobserved until `await done` runs — a real
    // unhandled-rejection under a slow send. This changes nothing about
    // settlement: `await done` still throws the same error.
    void done.catch(() => {});
    const entry: PendingDiscordPermission = {
      token,
      requestId: request.requestId,
      requesterId: request.requester.senderId,
      allowed: [...request.availableOutcomes],
      target,
      accountId: route.accountId,
      content,
      settled: false,
      resolve: settle,
      reject: rejectPromise,
    };
    this.pendingPermissions.set(token, entry);
    const editTerminal = async (text: string): Promise<void> => {
      const messageId = entry.messageId;
      if (!messageId) return;
      try {
        await runtime.client.editMessage(target, messageId, {
          content: `${content}\n\n${text}`,
          allowedMentions: { parse: [] },
          // Strip the buttons: a terminal card must be visibly inert.
          components: [],
        });
      } catch (error) {
        await this.logger?.warn("discord.permission.edit_failed", "failed to update permission message", {
          requestId: request.requestId,
          message: error instanceof Error ? error.message : String(error),
        });
      }
    };
    const cleanup = (): void => {
      this.pendingPermissions.delete(token);
      clearTimeout(expiryTimer);
      request.signal.removeEventListener("abort", onAbort);
    };
    const onAbort = (): void => {
      if (entry.settled) return;
      entry.settled = true;
      entry.terminalState = "cancelled";
      cleanup();
      void editTerminal(terminalPermissionText("cancelled"));
      rejectPromise(new Error("permission request aborted"));
    };
    const msUntilExpiry = Math.max(0, request.expiresAt - Date.now());
    const expiryTimer = setTimeout(() => {
      if (entry.settled) return;
      entry.settled = true;
      entry.terminalState = "expired";
      cleanup();
      void editTerminal(terminalPermissionText("expired"));
      // Reject, don't resolve: only a real user click may produce a decision
      // (which must carry responderId). The broker fails closed on throw.
      rejectPromise(new Error("permission request expired"));
    }, msUntilExpiry);
    if (typeof expiryTimer.unref === "function") expiryTimer.unref();
    if (request.signal.aborted) {
      // Already dead on arrival: settle (via onAbort) and return WITHOUT
      // posting a card that would be born cancelled.
      onAbort();
      throw new Error("permission request aborted");
    }
    request.signal.addEventListener("abort", onAbort, { once: true });
    try {
      const sent = await runtime.client.sendMessage(target, {
        content,
        allowedMentions: { parse: [] },
        components,
      });
      entry.messageId = sent.messageId;
      // Send race: the turn may have settled (abort/expiry/stop) while the
      // send was in flight, in which case the terminal edit above was a
      // no-op for lack of a message id. Settle the card now that it exists.
      if (entry.settled && entry.terminalState) {
        void editTerminal(terminalPermissionText(entry.terminalState));
      }
      // Fire-and-forget: observability must not sit on the permission
      // critical path (send → await user decision → return decision). The
      // logger swallows errors but a stalled I/O chain has no timeout, and
      // awaiting it here would delay delivery past the broker deadline after
      // a legal click already committed.
      void this.logger?.info("discord.permission.sent", "sent discord permission request", {
        requestId: request.requestId,
      });
    } catch (error) {
      if (!entry.settled) {
        entry.settled = true;
        cleanup();
      } else {
        cleanup();
      }
      await this.logger?.warn("discord.permission.send_failed", "failed to send permission request", {
        requestId: request.requestId,
        message: error instanceof Error ? error.message : String(error),
      });
      throw error;
    }
    try {
      const decision = await done;
      void this.logger?.info("discord.permission.resolved", "discord permission resolved", {
        requestId: request.requestId,
        outcome: decision.outcome,
      });
      return decision;
    } finally {
      cleanup();
    }
  }

  /**
   * Render a form Elicitation for the authenticated initiator and resolve the
   * exact prompt turn.
   *
   * The wizard is: opening card (agent identity + message + Start / Decline /
   * Cancel), one card per field, then a mandatory review page where Edit /
   * Submit / Decline / Cancel decide. `Submit` is the only path to `accept`,
   * so no value the user never saw is committed.
   *
   * Cancel sources are kept apart, exactly as the plugin contract requires:
   * a human clicking Decline or Cancel produces an authenticated user decision;
   * everything external (timeout, `request.signal` abort, channel stop,
   * unrenderable form) rejects and lets core settle the terminal `cancel`
   * itself. None of them invents a `responderId`.
   */
  async requestElicitation(request: ChannelElicitationRequest): Promise<ChannelElicitationDecision> {
    const route = parseDiscordChatKey(request.chatKey);
    if (!route) throw new Error(`cannot route Discord elicitation to non-Discord chatKey: ${request.chatKey}`);
    const runtime = this.accounts.get(route.accountId);
    if (!runtime) throw new Error(`discord account "${route.accountId}" is not started`);

    // Renderability is decided before anything is posted: a form Discord cannot
    // show faithfully cancels with no partial card on screen.
    //
    // A form is PRIVATE TO ITS REQUESTER, and the destination has to prove it.
    // The card carries the agent's question AND the user's answers, and in a
    // guild or thread every member reads both — so an elicitation asked in a
    // group publishes what the user told the agent. Authorising who may CLICK
    // never limited who may SEE, which is a different (and wider) audience.
    //
    // `chatType` is the channel's own ingress fact rather than a guess made here.
    // Anything other than `"direct"`, including a channel that reports nothing,
    // fails closed: only a provably 1:1 destination may render a form. The gate
    // runs before the opening is built, so nothing is posted and no answer can
    // land in a group message.
    //
    // `elicitationModes` stays `["form"]` at channel scope — the plugin
    // capability contract has no route-scoped notion — so the per-turn refusal is
    // what closes the gap.
    //
    // The REQUEST is handed to the gate as well as the fields: the field budget
    // is measured over the text `buildElicitationFieldCard` actually builds, and
    // only the request carries the `chatType` that decides whether a form may be
    // shown at all.
    const verdict = checkElicitationRenderability(request.fields, request);
    if (!verdict.renderable) {
      await this.logger?.warn("discord.elicitation.unsupported", "cancelled unrenderable elicitation", {
        requestId: request.requestId,
        reason: verdict.reason ?? "unknown",
        detail: verdict.detail ?? "",
      });
      throw new Error(`elicitation form is not renderable on Discord: ${verdict.reason ?? "unknown"}`);
    }

    const target: DeliveryTarget = { channelId: route.channelId, ...(route.guildId ? { guildId: route.guildId } : {}) };
    const token = createElicitationToken();
    // Revision 1: the entry's initial `renderRevision`, so the first navigation
    // interaction names the card that is actually on screen. Not `undefined` —
    // an unversioned Start control could be replayed after the wizard has already
    // moved on, and no fence would see it.
    const opening = buildElicitationOpening(request, token, 1);

    let settle: (decision: ChannelElicitationDecision) => void = () => {};
    let rejectPromise: (error: Error) => void = () => {};
    const done = new Promise<ChannelElicitationDecision>((resolve, reject) => {
      settle = resolve;
      rejectPromise = reject;
    });
    // Same reasoning as requestPermission: abort/expiry/stop may reject while
    // the send is still in flight, so the rejection needs a handler attached.
    void done.catch(() => {});

    const entry: PendingDiscordElicitation = {
      token,
      requestId: request.requestId,
      requesterId: request.requester.senderId,
      accountId: route.accountId,
      target,
      request,
      values: createAnswerMap(),
      skipped: new Set<string>(),
      continuationMessageIds: [],
      submitGateClosed: false,
      visitedReview: false,
      reviewPage: 0,
      // The opening card is revision 1, so the first field/review card is 2 and a
      // control that never carried a revision is distinguishable from one that did.
      //
      // `claimedRevision` starts equal to `renderRevision`: nothing is in flight,
      // so nothing is spent. A handler that claims one moves it forward while the
      // visible card still names `renderRevision`.
      renderRevision: 1,
      claimedRevision: 1,
      settled: false,
      resolve: settle,
      reject: rejectPromise,
    };
    this.pendingElicitations.set(token, entry);

    const cleanup = (): void => {
      this.pendingElicitations.delete(token);
      clearTimeout(expiryTimer);
      request.signal.removeEventListener("abort", onAbort);
    };
    const onAbort = (): void => {
      if (!trySettle(entry)) return;
      entry.terminalState = "cancelled";
      cleanup();
      // On the same queue as every UI transition. A rerender already in flight
      // can be parked mid-`syncElicitationContinuations`; publishing the Cancelled
      // card outside the queue lets that rerender resume and repaint the terminal
      // state back into an interactive-looking card, which for a form containing
      // answers also re-displays text the terminal card had withdrawn.
      void this.enqueueElicitationRender(entry.token, () =>
        this.renderElicitationInert(entry, terminalTextFor("cancelled"))).catch(() => {});
      // Reject, never resolve: an external abort is not a user decision and
      // must not carry a responderId.
      entry.reject(new Error("elicitation request aborted"));
    };
    const eagerSettle = (terminal: "expired" | "cancelled", reason: string): void => {
      if (!trySettle(entry)) return;
      entry.terminalState = terminal;
      cleanup();
      // Same serialization domain as `onAbort`: expiry and send failure are
      // terminal states too, and a running rerender must not outlive them.
      //
      // The wording comes from the RECORDED state, not from a literal here. An
      // expiry hard-coded to "cancelled" rendered one of two different outcomes
      // depending only on whether the opening had finished landing in time, so
      // the same request showed "Request cancelled." normally and "Request
      // expired." when the send raced the timer.
      void this.enqueueElicitationRender(entry.token, () =>
        this.renderElicitationInert(entry, terminalTextFor(terminal))).catch(() => {});
      entry.reject(new Error(reason));
    };
    const msUntilExpiry = Math.max(0, request.expiresAt - Date.now());
    const expiryTimer = setTimeout(() => {
      eagerSettle("expired", "elicitation request expired");
    }, msUntilExpiry);
    if (typeof expiryTimer.unref === "function") expiryTimer.unref();

    if (request.signal.aborted) {
      // Dead on arrival: settle without ever posting a card.
      onAbort();
      throw new Error("elicitation request aborted");
    }
    request.signal.addEventListener("abort", onAbort, { once: true });

    try {
      // A long agent message is split across messages rather than cut: the
      // question the user is answering must be readable in full. Only the LAST
      // chunk carries the controls, and its message is the one edited in place
      // for the rest of the wizard, so the earlier ones are plain text and are
      // tracked so they can be edited (review) or removed (terminal) later.
      let sent: { messageId: string } | undefined;
      // Continuations are tracked as they are sent rather than afterwards: a
      // mid-way `sendMessage` failure must roll them back, and by then
      // `entry.messageId` is still unset — the terminal renderer keys off it and
      // would return immediately, leaving these messages in the chat as a
      // fragment of the question with no controls and no handler.
      for (let index = 0; index < opening.contents.length; index += 1) {
        if (entry.settled) break;
        const isLast = index === opening.contents.length - 1;
        const chunk = await runtime.client.sendMessage(target, {
          content: opening.contents[index]!,
          // Pings are disabled at send time: agent-controlled text is not trusted
          // to be mention-free, and the card is a private form for one user.
          allowedMentions: { parse: [] },
          ...(isLast ? { components: opening.components } : {}),
        });
        // TAKE OWNERSHIP OF THE SEND FIRST, THEN CHECK SETTLEMENT.
        //
        // A successful `sendMessage` is an external fact: the message is in the
        // channel and the daemon now owns it. Checking `settled` before recording
        // it loses that message in both directions, which is exactly what the
        // previous ordering did:
        //
        //   - a non-final chunk that lands during an abort was never pushed to
        //     `continuationMessageIds`, so the rollback deleted the earlier ones
        //     and left it orphaned forever;
        //   - the FINAL chunk landing during an explicit Decline/Cancel left
        //     `sent` undefined, so the opening threw "aborted" and a legitimate
        //     user decision was reported as a rejection. That is the CI failure.
        //
        // With the record first, the rollback below can see and delete every
        // message this opening published, and the send-race branch at the end can
        // turn a freshly-published primary inert through the normal queue.
        // ONLY the last chunk is a candidate primary. Assigning `sent` for every
        // chunk meant an abort between two of them left the last SUCCESSFUL
        // non-final chunk as the primary — the same message id sitting in both
        // `entry.messageId` and `continuationMessageIds`. The terminal render
        // then edited that id into a Cancelled card and immediately deleted it
        // as a continuation, so the only thing the user was left with was gone.
        if (isLast) sent = chunk;
        else entry.continuationMessageIds.push(chunk.messageId);
        // Now that the message is accounted for, stop: continuing would publish
        // controls onto a turn the user has already decided. The top-of-loop
        // guard only catches a settle BETWEEN iterations, not during one.
        if (entry.settled) break;
      }
      // An aborted opening keeps whatever continuations it published and never
      // claims a primary: the terminal render has no id to edit, and
      // `discardElicitationContinuations` below removes the fragments instead.
      if (!sent) {
        await this.discardElicitationContinuations(entry, runtime).catch(() => {});
        throw new Error("elicitation opening was aborted before its controls were sent");
      }
      entry.messageId = sent.messageId;
      // Send race: the request may have settled while the send was in flight,
      // in which case the terminal edit happened before a message id existed.
      // Queued for the same reason as `onAbort`: a settled entry must end inert,
      // and nothing later may repaint it.
      //
      // The card must show what the user actually chose, so the recorded terminal
      // state supplies the wording. A generic "cancelled" here would tell a user
      // who pressed Decline that they cancelled it — the same contradiction the
      // decline/cancel paths already fixed elsewhere.
      if (entry.settled && entry.terminalState) {
        const terminal = entry.terminalState;
        void this.enqueueElicitationRender(entry.token, () =>
          this.renderElicitationInert(entry, terminalTextFor(terminal))).catch(() => {});
      }
      void this.logger?.info("discord.elicitation.sent", "sent discord elicitation request", {
        requestId: request.requestId,
      });
    } catch (error) {
      eagerSettle("cancelled", "elicitation send failed");
      // Roll back anything this opening already published. A multi-message
      // opening is a partial transaction: the chunks before the failure are
      // already in the chat, `entry.messageId` is still unset (it is assigned
      // only after every chunk succeeds), and `renderElicitationInert` returns
      // immediately without a primary id — so those chunks would stay behind as
      // a fragment of the question with no controls and no handler, forever.
      await this.discardElicitationContinuations(entry, runtime).catch(() => {});
      await this.logger?.warn("discord.elicitation.send_failed", "failed to send elicitation request", {
        requestId: request.requestId,
        message: error instanceof Error ? error.message : String(error),
      });
      throw error;
    }

    try {
      const decision = await done;
      void this.logger?.info("discord.elicitation.resolved", "discord elicitation resolved", {
        requestId: request.requestId,
        action: decision.action,
      });
      return decision;
    } finally {
      cleanup();
    }
  }

  /**
   * Advance the wizard for one interaction and re-render the card in place.
   *
   * Kept separate from `requestElicitation` because it must never settle the
   * request: only a control that produced an authenticated terminal decision
   * (Submit / Decline / Cancel) resolves, and those go through
   * `handleElicitationClick` with the responder id attached.
   */
  private async handleElicitationButton(interaction: DiscordButtonInteraction): Promise<void> {
    const parsed = parseElicitationCustomId(interaction.customId);
    if (!parsed) return;
    const entry = this.pendingElicitations.get(parsed.token);
    if (!entry) return;
    // AUTHORIZE BEFORE ANYTHING ELSE.
    //
    // Every guard keyed on the initiator identity must run before a claim is made,
    // because a claim has a cost beyond the counter: it retires a card revision.
    // An intruder's click that claimed a number would burn it, and the very next
    // legitimate interaction would then be delivered against a card that no
    // longer works — the initiator's own Start, on the opening card, was dropped
    // for exactly that reason.
    //
    // `handleElicitationClick` re-runs this same authorization below; the check is
    // cheap and the ordering is what matters, so it is done twice deliberately
    // rather than being skinned into a claim that a rejected interaction can reach.
    const denial = authorizeElicitationClick(entry, interaction.userId);
    if (denial === "settled") {
      await interaction.replyEphemeral(getMessages().elicitationAlreadyResolved);
      return;
    }
    if (denial === "not-initiator") {
      await this.logger?.warn("discord.elicitation.unauthorized", "unauthorized elicitation control", {
        requestId: entry.requestId,
      });
      await interaction.replyEphemeral(getMessages().elicitationUnauthorized);
      // Drop WITHOUT settling: the initiator must still be able to answer.
      return;
    }
    // STATE-WRITE FENCE, BEFORE ANY CLAIM.
    //
    // Skip is not only navigation: `markSkipped` DELETES an answer, and value ->
    // omitted is a real state write. So it is judged against `claimedRevision` —
    // the number the app has already spent — and not against `renderRevision`,
    // the number of the card currently on screen.
    //
    // The two differ exactly when a transition was applied remotely but its
    // confirmation was lost, which is the case `claimedRevision` exists to
    // express. `editMessage` throwing does not prove the update did not land; if
    // it DID land, the user is looking at a newer card than the one they think
    // they are on, and a control naming the older number must not be allowed to
    // write.
    //
    //   field card rev=2 with answer "staging"
    //   -> user clicks Review, claim=3, remote applies rev=3, ACK lost
    //   -> renderRevision still 2, claimedRevision 3
    //   -> a duplicate or delayed Skip naming rev=2 arrives
    //
    // Judging that against `renderRevision` accepts it, `markSkipped` runs, and
    // the answer disappears behind the user's back. Judging it against
    // `claimedRevision` drops it.
    //
    // It has to run BEFORE the claim below, or this handler's own number would
    // retire the one it is about to be tested against and every legitimate Skip
    // would drop itself. A duplicate Skip delivered twice still works: the first
    // claims and writes, the second now finds its number already spent and drops.
    if (
      parsed.action === "skip"
      && parsed.revision !== undefined
      && parsed.revision < entry.claimedRevision
    ) {
      await this.logger?.warn("discord.elicitation.stale_skip", "dropped a Skip from a superseded card revision", {
        requestId: entry.requestId,
        interactionRevision: parsed.revision,
        claimedRevision: entry.claimedRevision,
        action: parsed.action,
      });
      await interaction.acknowledge();
      return;
    }
    // CLAIM THE NEXT REVISION BEFORE THE FIRST AWAIT.
    //
    // `handleElicitationClick` mutates wizard state, and only afterwards does the
    // channel enqueue the rerender. Between those two points sits the Discord ACK
    // — a network call that can hang. During that window a control from the
    // PREVIOUS card is still valid: it names the same revision the user saw, and
    // no successor has been allocated yet. `Edit(in flight) -> Submit(old card)`
    // therefore reached `submitAnswers` with the answers as they were before the
    // edit and accepted them.
    //
    // So the revision is retired synchronously, the way a single-threaded renderer
    // would: the interaction's own control is claimed, and nothing that arrives
    // after this point can still name it. The ACK then hangs harmlessly, because
    // even a delivery that beats it has already been made stale.
    //
    // Only a navigation interaction claims one. The terminal outcomes do not go
    // through here at all (they settle inside `handleElicitationClick`), and a
    // handler that decided nothing leaves the card untouched — there is no new
    // card to name.
    const claimsRevision =
      parsed.action === "start" || parsed.action === "field" || parsed.action === "edit"
      || parsed.action === "next" || parsed.action === "page" || parsed.action === "review"
      || parsed.action === "skip";
    // What the new card will wear. Held here, before any await, so the claim and
    // the number the queued render stamps are the same one.
    let claimedRevision: number | undefined;
    if (claimsRevision && !entry.settled) {
      claimedRevision = entry.claimedRevision + 1;
      entry.claimedRevision = claimedRevision;
    }
    const outcome: ElicitationClickOutcome = await handleElicitationClick({
      interaction,
      pending: this.pendingElicitations,
      // The number claimed for THIS interaction, so a Submit can tell its own
      // claim from one another handler is still holding.
      claim: claimedRevision,
      onSettled: (settledEntry, decision) => {
        // Record the terminal state the card must end in, BEFORE anything can
        // observe it missing. A send-race terminal render runs when the opening
        // finishes landing after this point, and it needs the word for what the
        // user actually chose — not the generic "cancelled" an external abort
        // would use, which would have rendered their Decline as a cancellation.
        settledEntry.terminalState =
          decision.action === "accept"
            ? "accepted"
            : decision.action === "decline"
              ? "declined"
              : "cancelled";
        settledEntry.resolve(decision);
        // Also serialized: a terminal render must not interleave with a queued
        // UI transition for the same card, or the inert card would land under a
        // continuation that a still-running transition is editing.
        void this.enqueueElicitationRender(settledEntry.token, () =>
          this.renderElicitationTerminal(settledEntry, decision)).catch(() => {});
      },
      log: (event, message, fields) => {
        void this.logger?.warn(event, message, fields);
      },
    });
    if (outcome.decided) return;
    if (!outcome.rerender) return;
    // Serialized per elicitation: see `elicitationRenderQueues`. The token (not
    // the requestId) is the key because it is the correlation handle for one
    // pending card, and a request never has two.
    //
    // The revision was already claimed synchronously above, before the ACK, so
    // the number this render stamps is the one the claim retired. Allocating here
    // instead would burn a second number and — worse — leave the card wearing a
    // revision that no control has ever seen, so every control on the newly
    // published card would be instantly stale on arrival.
    await this.enqueueElicitationTransition(entry, parsed.action, parsed.fieldIndex, claimedRevision);
  }

  /**
   * Run `run` after every previously queued UI transition for `key` finishes.
   *
   * A queued item is attached with both handlers so a failing rerender does not
   * break the chain and block every later transition for that elicitation.
   */
  private enqueueElicitationRender(key: string, run: () => Promise<void>): Promise<void> {
    const previous = this.elicitationRenderQueues.get(key) ?? Promise.resolve();
    const next = previous.then(run, run).finally(() => {
      // Only clear the slot if it is still ours: a queued successor has already
      // installed its own promise by the time this finally runs.
      if (this.elicitationRenderQueues.get(key) === next) {
        this.elicitationRenderQueues.delete(key);
      }
    });
    this.elicitationRenderQueues.set(key, next);
    return next;
  }

  /** Resolve the account runtime that owns this entry's card. */
  private elicitationRuntime(entry: PendingDiscordElicitation): AccountRuntime {
    return (entry.accountId ? this.accounts.get(entry.accountId) : undefined)
      ?? [...this.accounts.values()][0]!;
  }

  /**
   * Allocate a card revision at ENQUEUE time, and return the render to queue.
   *
   * Allocating when the transition RUNS cannot work: a transition that was queued
   * first has already been overtaken by later interactions by the time it is
   * allowed to run, so it would allocate the newest number and publish stale card
   * text over the newer card. Allocating here — while the interaction that caused
   * it is still the newest thing that happened — is what makes the queue order and
   * the revision order agree.
   *
   * The card the transition draws therefore names the revision of the interaction
   * it came from, and the supersede guard inside `rerenderElicitationCard` lets
   * only the newest revision publish.
   */
  private enqueueElicitationTransition(
    entry: PendingDiscordElicitation,
    action: ElicitationUiAction,
    fieldIndex?: number,
    /**
     * Already claimed by the interaction, before its ACK. `undefined` means no
     * claim was made (a handler that decided nothing, or one whose entry settled
     * first), in which case this path owns the allocation.
     */
    claimed?: number,
  ): Promise<void> {
    // CAPTURE, do not re-read. The closure runs later, after any successor has
    // had the chance to allocate its own number: reading `entry.renderRevision`
    // at run time therefore hands the earlier transition the LATER revision, and
    // its supersede guard compares a number against itself and never fires. A
    // queued transition then publishes stale answer text over the newer card.
    //
    // Allocate from `claimedRevision`, the spent counter, so an unclaimed path
    // (a send-race or abort requeue with no interaction behind it) takes a number
    // no handler has ever claimed — leaving alone any pre-claim card revision,
    // which is what the state-write paths keep alive.
    const revision = claimed ?? (entry.claimedRevision += 1);
    return this.enqueueElicitationRender(entry.token, () =>
      this.rerenderElicitationCard(entry, this.elicitationRuntime(entry), action, fieldIndex, revision));
  }

  /**
   * Re-render the current wizard step in place, without settling.
   *
   * `fieldIndex` is the field position a `field`/`edit` control named, when it
   * named one: review-page Edit buttons carry the field they jump to, and a field
   * card's Answer control carries its own field. Either way the navigation target
   * is explicit rather than inferred from "wherever the wizard happens to be".
   *
   * A `page` control carries a review-page number in the same slot.
   */
  private async rerenderElicitationCard(
    entry: PendingDiscordElicitation,
    runtime: AccountRuntime,
    action: ElicitationUiAction,
    fieldIndex?: number,
    /** Allocated at ENQUEUE time by the caller; see `enqueueElicitationTransition`. */
    revision?: number,
  ): Promise<void> {
    const messageId = entry.messageId;
    if (!messageId || entry.settled) return;
    // A transition whose revision was superseded before it could run publishes
    // nothing. This is the guard that keeps a queued transition from painting a
    // stale answer over the newer card the user is looking at.
    //
    // Compared against CLAIMED, and for the same reason the fences are: the claim
    // is the only number that moves the instant an interaction starts being
    // handled, so it is the one that describes "a newer thing has happened". A
    // transition that was queued first and overtaken by a later handler finds its
    // number already spent and stops.
    if (revision !== undefined && revision < entry.claimedRevision) return;
    // A settled entry ends inert. Every step below re-checks, because a terminal
    // render may land WHILE this transition is parked on a transport `await`:
    // by the time it resumes, the card on screen is already Cancelled, and
    // repainting it would restore interactive content that was just withdrawn —
    // including any answers the review was showing.
    const live = (): boolean => !entry.settled;
    // The revision the NEW card will be drawn at. Held in a local, and NOT
    // written to `entry.renderRevision` yet: the controls on it name this number,
    // so the number only becomes valid once they are actually on screen. A
    // revision published before its edit succeeded is a number the user has no
    // way to reach — see the commit at the end of the success path.
    const cardRevision = revision ?? entry.claimedRevision;
    let card: {
      content: string;
      /** Extra chunks past the first; empty when the card fits in one message. */
      contents?: string[];
      components: DiscordActionRow[];
      selectRows?: DiscordSelectActionRow[];
    };
    const fieldCard = (key: string): {
      content: string;
      components: DiscordActionRow[];
      selectRows?: DiscordSelectActionRow[];
      contents?: string[];
    } => {
      const field = entry.request.fields.find((f) => f.key === key);
      if (!field) throw new Error(`wizard field ${JSON.stringify(key)} is not in the request`);
      return buildElicitationFieldCard(entry.request, entry.token, field, entry.request.fields.indexOf(field) + 1, entry.values[field.key], cardRevision);
    };
    switch (action) {
      case "start": {
        entry.currentField = entry.request.fields[0]?.key;
        if (entry.currentField === undefined) {
          // A zero-field form has nothing to ask, but it is NOT a dead end: M1
          // keeps `accept` + `content: null` precisely for this, so Start goes
          // straight to the review page where Submit is the only way to accept.
          // Returning here left the user with Decline/Cancel and no way to
          // confirm, which turned a legal form into a timeout.
          entry.visitedReview = true;
          card = buildElicitationReviewCard(entry.request, entry.token, entry.values, 0, { revision: cardRevision });
          break;
        }
        card = fieldCard(entry.currentField);
        break;
      }
      case "field":
      case "edit":
      case "next": {
        // Routed by POSITION, resolved against the frozen field list. A schema key
        // is not a valid routing id — core allows `env.prod`, `a/b`, and keys of
        // any bounded length, so a cleaned-up key would not match the original.
        if (fieldIndex !== undefined && entry.request.fields[fieldIndex]) {
          entry.currentField = entry.request.fields[fieldIndex]!.key;
        } else if (entry.currentField === undefined) {
          entry.currentField = entry.request.fields[0]?.key;
        }
        if (entry.currentField === undefined) return;
        card = fieldCard(entry.currentField);
        break;
      }
      case "page": {
        // Review paging: a form wider than one action row is a navigable list
        // rather than a truncated one.
        if (fieldIndex !== undefined) {
          entry.reviewPage = fieldIndex;
          card = buildElicitationReviewCard(entry.request, entry.token, entry.values, fieldIndex, { revision: cardRevision });
        } else {
          card = buildElicitationReviewCard(entry.request, entry.token, entry.values, entry.reviewPage, { revision: cardRevision });
        }
        break;
      }
      case "skip": {
        // The click already marked the field skipped and advanced; this only
        // re-renders whatever the wizard moved to.
        const next = entry.currentField ?? nextUnresolvedKey(entry);
        if (next === undefined) {
          entry.visitedReview = true;
          card = buildElicitationReviewCard(entry.request, entry.token, entry.values, entry.reviewPage, { revision: cardRevision });
          break;
        }
        entry.currentField = next;
        card = fieldCard(next);
        break;
      }
      case "review": {
        // The field card's Next. Navigation back to a field is the review card's
        // own `edit`/`page` controls, so this is a one-way forward step.
        entry.visitedReview = true;
        card = buildElicitationReviewCard(entry.request, entry.token, entry.values, entry.reviewPage, { revision: cardRevision });
        break;
      }
      default:
        return;
    }
    try {
      // MULTI-MESSAGE REVIEWS ARE TRANSACTIONAL, and the gate is the primary's
      // Submit.
      //
      // The condition is NOT about the shape of the card being built. It is about
      // the card CURRENTLY on screen and what is about to happen to it:
      //
      //   the primary may only carry a live Submit if it is a review, and that
      //   review's continuations may only be mutated behind a closed gate.
      //
      // `edit` and `page` exist ONLY on a review card, so any `edit`/`page`
      // rerender starts from a primary whose Submit was live and whose
      // continuations are about to be edited, trimmed, or deleted. Gating only
      // when the TARGET was multi-chunk left two holes: review -> field card
      // (the target has no continuations at all) and review -> single-chunk page
      // (the target has fewer). Both drove continuation deletes — destroying the
      // text the live Submit was approving — with the gate still open.
      //
      // `visitedReview` is the state that says the primary currently IS a review,
      // which is the only situation in which the gate-close edit publishes
      // sensible content. Every path that sets it does so while rendering a
      // review, so the two cannot disagree.
      const canMutateCurrentReview =
        action === "review"
        || action === "start"
        || action === "page"
        || action === "skip"
        || action === "edit";
      if (entry.settled) return;
      if (entry.visitedReview && canMutateCurrentReview && !entry.submitGateClosed) {
        // Publish the CURRENT review's text with Submit disabled. Same content
        // the user is looking at, so this is not a visual step: it only removes
        // the ability to submit while the text underneath is in flux.
        const gated = buildElicitationReviewCard(
          entry.request,
          entry.token,
          entry.values,
          entry.reviewPage,
          { submitDisabled: true, revision: cardRevision },
        );
        await runtime.client.editMessage(entry.target, messageId, {
          content: gated.content,
          allowedMentions: { parse: [] },
          components: gated.components,
        });
        entry.submitGateClosed = true;
        // COMMIT POINT. This edit just put controls bearing `cardRevision` on
        // screen — the same review the user was reading, with Submit disabled — so
        // the number is now reachable and may become the published revision.
        // Committing here rather than only at the primary keeps the addressable
        // card and the visible card in step across a multi-message review, where
        // several edits succeed in sequence.
        entry.renderRevision = cardRevision;
      }

      // Continuations FIRST, primary LAST.
      //
      // The primary carries Submit. If it is edited to the review while a
      // continuation send/edit is still in flight and that send fails, the user
      // sees an incomplete review with a live Submit — they can approve content
      // they never fully saw. Layering in the other order means a failure leaves
      // the previous card up, and the user can retry.
      if (!live()) return;
      await this.syncElicitationContinuations(entry, runtime, card.contents);

      // A terminal render cannot have landed during the continuation sync 2014 it
      // was queued behind this transition 2014 but the guard makes the invariant
      // local rather than dependent on the queue staying correct.
      if (!live()) return;
      await runtime.client.editMessage(entry.target, messageId, {
        content: card.content,
        allowedMentions: { parse: [] },
        components: card.components,
        ...(card.selectRows && card.selectRows.length > 0 ? { selectRows: card.selectRows } : {}),
      });
      entry.submitGateClosed = false;
      // COMMIT POINT. The control-bearing primary is on screen, so its revision is
      // now the one a user can actually click. This is the commit for every path
      // that did not take the gate edit above — and it deliberately happens AFTER
      // the transport call, because a revision advanced before its edit landed is
      // one the visible card can never name.
      entry.renderRevision = cardRevision;
    } catch (error) {
      // The gate CLOSES on failure rather than reopening: a failure here means
      // the channel may still hold a mixed review, so the submit gate stays
      // disabled until a later rerender completes. The user can retry the same
      // control; Decline/Cancel remain available, and no partial content can be
      // submitted.
      //
      // That claim now actually holds. `entry.renderRevision` was NOT advanced
      // above — it is committed only once a control-bearing edit succeeds — so
      // the card on screen still names the revision the user is clicking, and
      // both the retry and the terminal controls pass their fences. Advancing it
      // before the edit (the earlier behaviour) made every one of those controls
      // unreachable: the screen showed revision 1 while the app answered to
      // revision 2, and a single transport failure wedged the whole request until
      // the timeout.
      //
      // The CLAIM is not rolled back, and must not be. It is a high-water mark:
      // retrying re-claims a fresh number, and the allocator never reuses one that
      // was already spent — which is what stops a late duplicate from a previous
      // attempt being mistaken for the live card.
      await this.logger?.warn("discord.elicitation.edit_failed", "failed to update elicitation message", {
        requestId: entry.requestId,
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /**
   * Bring this request's continuation messages in line with `contents`.
   *
   * The primary message shows `contents[0]`; each further chunk is a separate
   * message. Three cases, all of which have to be handled or the channel shows
   * the user a mixture of two answers:
   *
   *   - shorter than what exists → edit the survivors, DELETE the tail. Only
   *     handling the survivors left the old ones showing the previous answer's
   *     fragments directly under the current review.
   *   - longer → edit the ones that exist, create the rest.
   *   - none → a field card fits in one message, so any leftover continuation is
   *     stale text under a different card.
   *
   * Continuation ids are reused rather than accumulated: creating a message per
   * rerender would flood the channel after a few edits.
   *
   * REJECTS when a stale tail cannot be deleted. The caller keeps this
   * transactional on purpose: the primary carries Submit, and switching it to the
   * new review while the old answer's tail is still live would show the user both
   * answers at once with no way to tell which one is being submitted — the exact
   * ambiguity the trim exists to remove. Throwing leaves the previous card up and
   * the stale ids still tracked, so a retry can finish the job.
   */
  private async syncElicitationContinuations(
    entry: PendingDiscordElicitation,
    runtime: AccountRuntime,
    contents: readonly string[] | undefined,
  ): Promise<void> {
    if (!contents || contents.length <= 1) {
      // A single-chunk card (field card, or a review that now fits) must not
      // leave continuations from a previous, longer review behind.
      await this.discardElicitationContinuations(entry, runtime, { strict: true });
      return;
    }
    const extras = contents.slice(1);
    for (let index = 0; index < extras.length; index += 1) {
      if (entry.settled) return;
      const existing = entry.continuationMessageIds[index];
      if (existing) {
        await runtime.client.editMessage(entry.target, existing, {
          content: extras[index]!,
          allowedMentions: { parse: [] },
        });
        continue;
      }
      const created = await runtime.client.sendMessage(entry.target, {
        content: extras[index]!,
        allowedMentions: { parse: [] },
      });
      entry.continuationMessageIds.push(created.messageId);
    }
    // The review GREW or SHRANK: drop the ones past the new length. Their
    // content is from an older answer, so leaving them would show the user both
    // answers at once with no way to tell which one Submit will send. The tracked
    // list is only truncated once each id is actually gone, so a failure leaves
    // them retryable rather than orphaned from bookkeeping.
    if (entry.continuationMessageIds.length > extras.length) {
      const stale = entry.continuationMessageIds.slice(extras.length);
      for (const id of stale) {
        try {
          await runtime.client.deleteMessage(entry.target, id);
        } catch (error) {
          if (isUnknownMessageError(error)) {
            // Already gone, which is the outcome we wanted.
            continue;
          }
          // A real failure: stop, and do NOT forget the ids we could not remove.
          // `stale` past this point plus `id` are still live on Discord, so the
          // caller must not swap the primary out from under them.
          throw error instanceof Error ? error : new Error(String(error));
        }
      }
      entry.continuationMessageIds = entry.continuationMessageIds.slice(0, extras.length);
    }
  }

  /**
   * Open a modal for the pending field when the initiator asks to answer it.
   *
   * Authorization happens before anything is shown: the interaction user must
   * already be the recorded initiator, because Discord shows a modal only to
   * the person who triggered the interaction and we must not open one for a
   * form somebody else started.
   */
  private async handleElicitationAnswerPrompt(
    interaction: DiscordButtonInteraction,
    fieldIndex: number,
    /** The revision the triggering control named. */
    revision?: number,
  ): Promise<void> {
    const entry = this.findElicitationByToken(interaction.customId);
    if (!entry) return;
    if (authorizeElicitationClick(entry, interaction.userId) !== null) {
      await interaction.replyEphemeral(getMessages().elicitationUnauthorized);
      return;
    }
    // The control that opened this modal must name the card it came from.
    //
    // An unversioned Answer control used to be stamped with the CURRENT revision
    // at modal-build time, which laundered a stale interaction into a fresh modal:
    // a click from an old card opened a modal that every later fence would accept.
    // The modal now carries the revision of the card the user actually clicked,
    // and an interaction that named no revision at all is refused rather than
    // granted one.
    if (revision === undefined || revision < entry.claimedRevision) {
      await this.logger?.warn("discord.elicitation.stale_answer_prompt", "dropped an Answer control from an earlier card revision", {
        requestId: entry.requestId,
        interactionRevision: revision ?? -1,
        currentRevision: entry.renderRevision,
      });
      await interaction.acknowledge();
      return;
    }
    // Position-resolved: a schema key is not a valid routing id (core allows
    // `env.prod`, `a/b`, arbitrarily long bounded keys).
    const field = entry.request.fields[fieldIndex];
    if (!field) return;
    if (field.kind === "single-select" || field.kind === "multi-select" || field.kind === "boolean") {
      // Select kinds are answered in place; there is nothing to open a modal for.
      return;
    }
    const modal = buildElicitationModal(entry.token, field, entry.values[field.key], fieldIndex, revision);
    try {
      await interaction.showModal(modal);
    } catch (error) {
      // A modal must be shown inside its interaction response; a missed
      // response window is a Discord transport fact, not a decision, so the
      // wizard stays live and the user can retry.
      await this.logger?.warn("discord.elicitation.show_modal_failed", "failed to show elicitation modal", {
        requestId: entry.requestId,
        message: error instanceof Error ? error.message : String(error),
      });
      await interaction.replyEphemeral(getMessages().elicitationTextHint);
    }
  }

  /**
   * Record a String Select answer and advance to the review page.
   *
   * The values are option VALUES (what core validates), not labels. A single
   * select that arrives with zero values is ignored rather than stored as an
   * empty answer: Discord can deliver an empty selection when the user clears a
   * multi-select, and treating that as an answer would submit a form the user
   * never completed.
   */
  private async handleElicitationSelect(interaction: DiscordSelectInteraction): Promise<void> {
    const parsed = parseElicitationCustomId(interaction.customId);
    if (!parsed || parsed.fieldIndex === undefined) return;
    const entry = this.pendingElicitations.get(parsed.token);
    if (!entry) return;
    if (authorizeElicitationClick(entry, interaction.userId) !== null) {
      await interaction.replyEphemeral(getMessages().elicitationUnauthorized);
      return;
    }
    if (parsed.revision === undefined) {
      // No revision, no write. An unversioned select cannot be placed on any
      // card, so honouring it would write an answer that no visible control
      // ever asked for.
      await this.logger?.warn("discord.elicitation.unversioned_select", "dropped a select that named no card revision", {
        requestId: entry.requestId,
      });
      await interaction.acknowledge();
      return;
    }
    // CARD REVISION FENCE. A select is a STATE WRITE, not a rerender trigger: it
    // records an answer directly and the render queue does not serialise it. A
    // select delivered after the wizard moved on would therefore record a value
    // the user is no longer looking at — `prod -> Review -> Edit -> staging ->
    // Review -> delayed old select(prod)` left memory at prod while the Review on
    // screen showed staging, and the next Submit sent the value the user had
    // already replaced. Dropping it is the honest outcome: the card the user is
    // on still has its own live select.
    //
    // NO CLAIM HERE, unlike the navigation paths. A select does not publish a new
    // card, so bumping the revision would retire the control the user is still
    // looking at and the very next selection from the same card would be dropped.
    // The protection comes from the other side instead: every navigation handler
    // claims its revision synchronously, before its ACK, so an interaction that
    // raced ahead of it arrives against a retired number and is dropped there.
    if (parsed.revision < entry.claimedRevision) {
      await this.logger?.warn("discord.elicitation.stale_select", "dropped a select from an earlier card revision", {
        requestId: entry.requestId,
        interactionRevision: parsed.revision,
        currentRevision: entry.renderRevision,
        claimedRevision: entry.claimedRevision,
      });
      await interaction.acknowledge();
      return;
    }
    const field = entry.request.fields[parsed.fieldIndex];
    if (!field) return;
    // The field identity also proves the answer's kind, so it is used below by
    // the branch that writes the value.
    //
    // An EMPTY selection is a LEGAL ANSWER for a multi-select, not a non-answer:
    // core's validator accepts `[]` and only limits its length when the schema
    // declares `minItems`. Discord delivers an empty selection when the user
    // clears the control, so treating it as "no answer" merged two distinct
    // things — an explicit empty array and an omitted field — and made a
    // `minItems: 0` answer impossible to express at all.
    //
    // For a SINGLE select an empty delivery is still not an answer: there is
    // exactly one legal value, and clearing it says nothing the schema asked for.
    if (interaction.values.length === 0 && field.kind !== "multi-select") {
      await interaction.replyEphemeral(getMessages().elicitationFieldHint);
      return;
    }
    if (field.kind === "multi-select") {
      recordAnswer(entry, field.key, [...interaction.values]);
    } else if (field.kind === "boolean") {
      const truthy = interaction.values[0] === "true";
      recordAnswer(entry, field.key, truthy);
    } else {
      // Single select: exactly one value. A payload with more is not something
      // this renderer asked for, so it is not coerced into a single answer.
      if (interaction.values.length !== 1) {
        await interaction.replyEphemeral(getMessages().elicitationAlreadyResolved);
        return;
      }
      recordAnswer(entry, field.key, interaction.values[0]!);
    }
    await interaction.acknowledge();
  }

  /**
   * Record a modal answer and advance to the review page.
   *
   * Parsing is type-directed and non-coercing: `parseModalAnswer` leaves a
   * field unanswered rather than storing `NaN` or a guessed boolean, so the
   * submit gate still blocks on missing required values and the user can fix
   * the input instead of silently sending a corrupted answer.
   */
  private async handleElicitationModalSubmit(interaction: DiscordModalSubmitInteraction): Promise<void> {
    const parsed = parseElicitationModalCustomId(interaction.customId);
    if (!parsed) return;
    const entry = this.pendingElicitations.get(parsed.token);
    if (!entry) return;
    if (authorizeElicitationClick(entry, interaction.userId) !== null) {
      await interaction.replyEphemeral(getMessages().elicitationUnauthorized);
      return;
    }
    // CARD REVISION FENCE, for the same reason as the select: a modal submit is a
    // STATE WRITE. A modal left open across an Edit can be submitted after the
    // wizard has moved on, and honouring it would overwrite the newer answer with
    // whatever the old modal was showing.
    //
    // MANDATORY, so `parsed.revision === undefined` falls into this branch and is
    // dropped: an Answer control without a revision is refused before it can open
    // a modal, so a modal that names no revision was never produced by this
    // renderer.
    //
    // NO CLAIM HERE either, and for the same reason as the select — the submit
    // does not publish a card, so retiring a number would kill the control the
    // user is still looking at.
    if (parsed.revision === undefined || parsed.revision < entry.claimedRevision) {
      await this.logger?.warn("discord.elicitation.stale_modal", "dropped a modal submit from an earlier card revision", {
        requestId: entry.requestId,
        modalRevision: parsed.revision ?? -1,
        currentRevision: entry.renderRevision,
      });
      await interaction.replyEphemeral(getMessages().elicitationReviewUpdating);
      return;
    }
    // A modal custom id is `<prefix><token>:modal`, so the field identity comes
    // from the Text Input ids in the payload, never from the modal id. Those ids
    // are POSITIONAL (`f:<index>`), because core allows a 128-character schema
    // key and Discord caps component custom ids at 100 — carrying the key made
    // a legal form's modal unopenable.
    const answered = new Set<string>();
    for (const [customId, raw] of Object.entries(interaction.fields)) {
      const index = parseElicitationFieldCustomId(customId);
      if (index === null) continue;
      const field = entry.request.fields[index];
      if (!field) continue;
      const value = parseModalAnswer(field, raw);
      if (value === undefined) continue;
      recordAnswer(entry, field.key, value);
      answered.add(field.key);
    }
    await interaction.replyEphemeral(answered.size > 0 ? getMessages().elicitationAnswerSaved : getMessages().elicitationNoAnswer);
  }

  /** Resolve the pending entry a custom id refers to, or undefined. */
  private findElicitationByToken(customId: string): PendingDiscordElicitation | undefined {
    const parsed = parseElicitationCustomId(customId);
    if (!parsed) return undefined;
    return this.pendingElicitations.get(parsed.token);
  }

  /** Show the inert terminal card after a user decision. */
  private async renderElicitationTerminal(
    entry: PendingDiscordElicitation,
    decision: ChannelElicitationDecision,
  ): Promise<void> {
    // Routed through the same mapping as every other terminal path, so there is
    // exactly one place where a settled outcome becomes card text. Mapping the
    // decision to its state here (rather than duplicating the wording) is what
    // keeps a Decline from ever rendering as a cancellation, on this path or on
    // the send-race replay.
    const state = decision.action === "accept"
      ? "accepted"
      : decision.action === "decline"
        ? "declined"
        : "cancelled";
    await this.renderElicitationInert(entry, terminalTextFor(state));
  }

  /**
   * Delete this request's continuation messages, if any.
   *
   * Two modes, because two callers have different obligations:
   *
   *   - default (`strict: false`) — the terminal/teardown path. A continuation
   *     left behind after the request is decided is cosmetic, and failing to
   *     delete one must not take the request down with it. The list is cleared
   *     either way so the ids are not retried forever.
   *   - `strict: true` — the in-wizard trim, where a message still showing the
   *     PREVIOUS answer directly under the current review is an ambiguity the
   *     user cannot resolve. There, a failed delete must reach the caller so the
   *     primary is not switched out from under it.
   *
   * Either way a Discord "Unknown Message" is treated as success: that is the
   * outcome being asked for, however it got there.
   */
  private async discardElicitationContinuations(
    entry: PendingDiscordElicitation,
    runtime: AccountRuntime,
    options: { strict?: boolean } = {},
  ): Promise<void> {
    const ids = entry.continuationMessageIds;
    if (ids.length === 0) return;
    const survivors: string[] = [];
    let lastError: unknown;
    for (const id of ids) {
      try {
        await runtime.client.deleteMessage(entry.target, id);
      } catch (error) {
        if (isUnknownMessageError(error)) continue;
        if (options.strict) {
          // Keep the ids we could not remove: they are still live, so the caller
          // has to know and has to be able to retry them.
          survivors.push(id);
          lastError = error;
          continue;
        }
        // Best-effort teardown: already gone, or not deletable. Neither is
        // actionable on a message the user has stopped looking at.
      }
    }
    entry.continuationMessageIds = survivors;
    if (options.strict && lastError !== undefined) {
      // Reject AFTER the whole sweep so a long tail does not stop at the first
      // failure: every removable id is gone when the caller hears about it, and
      // the ones that remain are exactly the tracked survivors.
      throw lastError instanceof Error ? lastError : new Error(String(lastError));
    }
  }

  /** Disable the controls and show a bounded terminal line. */
  private async renderElicitationInert(
    entry: PendingDiscordElicitation,
    text: string,
  ): Promise<void> {
    const messageId = entry.messageId;
    if (!messageId) return;
    const runtime = (entry.accountId ? this.accounts.get(entry.accountId) : undefined)
      ?? [...this.accounts.values()][0];
    if (!runtime) return;
    try {
      await runtime.client.editMessage(entry.target, messageId, {
        content: `${getMessages().elicitationTitle}\n\n${text}`,
        allowedMentions: { parse: [] },
        // Strip controls: a terminal card must be visibly inert.
        components: [],
      });
      // The continuation messages carried the rest of the review the user was
      // reading. Leaving them after the decision would show a stale, still
      // interactive-looking form fragment with no controls to act on.
      await this.discardElicitationContinuations(entry, runtime);
    } catch (error) {
      await this.logger?.warn("discord.elicitation.edit_failed", "failed to update elicitation message", {
        requestId: entry.requestId,
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /**
   * Terminal-render every pending elicitation, and return a promise that settles
   * once their queued UI work has run.
   *
   * The caller is `stop()`/`logout()`, which destroys the client right after.
   * Enqueueing the terminal renders without waiting would let the destroy win
   * the race and leave every card interactive with no controls removed, so the
   * returned promise is what makes "drain, then destroy" real.
   */
  private invalidateAllPendingElicitations(terminal: "expired" | "cancelled"): Promise<void> {
    if (this.pendingElicitations.size === 0) return Promise.resolve();
    const entries = [...this.pendingElicitations.values()];
    this.pendingElicitations.clear();
    const drains: Array<Promise<void>> = [];
    for (const entry of entries) {
      if (!trySettle(entry)) continue;
      entry.terminalState = terminal;
      try {
        entry.reject(new Error("elicitation channel stopped"));
      } catch {}
      // Rendered through the same queue as everything else, and rendered as the
      // entry's terminal state rather than through the decision renderer: a
      // channel stop is not a user action, so there is no responderId to carry.
      // The wording comes from the same one mapping every terminal path uses, so
      // a stop cannot label an expiry as a cancellation either.
      drains.push(
        this.enqueueElicitationRender(entry.token, () =>
          this.renderElicitationInert(entry, terminalTextFor(terminal))),
      );
    }
    return Promise.all(drains).then(() => undefined, () => undefined);
  }

  private async handlePermissionButton(interaction: DiscordButtonInteraction): Promise<void> {
    await handlePermissionButtonClick({
      interaction,
      pending: this.pendingPermissions,
      onResolved: (entry, outcome, responderId) => {
        entry.resolve({ outcome, responderId });
        void this.editPermissionResolved(entry, outcome);
      },
      log: (event, message, fields) => {
        void this.logger?.warn(event, message, fields);
      },
    });
  }

  private async editPermissionResolved(entry: PendingDiscordPermission, outcome: PermissionOutcome): Promise<void> {
    const messageId = entry.messageId;
    if (!messageId) return;
    const runtime = (entry.accountId ? this.accounts.get(entry.accountId) : undefined)
      ?? [...this.accounts.values()][0];
    if (!runtime) return;
    const terminal = terminalPermissionText(outcome);
    const content = entry.content ? `${entry.content}\n\n${terminal}` : terminal;
    try {
      await runtime.client.editMessage(entry.target, messageId, {
        content,
        allowedMentions: { parse: [] },
        // Strip the buttons: a terminal card must be visibly inert.
        components: [],
      });
    } catch (error) {
      await this.logger?.warn("discord.permission.edit_failed", "failed to update permission message", {
        requestId: entry.requestId,
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }

  private invalidateAllPendingPermissions(terminal: "expired" | "cancelled"): void {
    if (this.pendingPermissions.size === 0) return;
    const entries = [...this.pendingPermissions.values()];
    this.pendingPermissions.clear();
    for (const entry of entries) {
      if (entry.settled) continue;
      entry.settled = true;
      entry.terminalState = terminal;
      try {
        // Reject, don't resolve: only a real user click may produce a decision.
        entry.reject(new Error("permission channel stopped"));
      } catch {}
      void this.editPermissionResolved(entry, terminal === "expired" ? "reject_once" : "cancel").catch(() => {});
    }
  }

  async sendScheduledMessage(input: ScheduledChannelMessageInput): Promise<void> {
    if (!this.agent || !this.logger) {
      throw new Error("DiscordChannel.start() must be called before scheduled message delivery");
    }
    if (!input.chatKey.startsWith("discord:")) {
      throw new Error(`cannot deliver Discord scheduled message to non-Discord chatKey: ${input.chatKey}`);
    }
    const route = parseDiscordChatKey(input.chatKey);
    if (!route) throw new Error(`cannot parse Discord chatKey: ${input.chatKey}`);
    if (input.accountId && input.accountId !== route.accountId) {
      throw new Error(`scheduled Discord accountId "${input.accountId}" does not match chatKey account "${route.accountId}"`);
    }
    const runtime = this.accounts.get(route.accountId);
    if (!runtime) {
      throw new Error(`discord account "${route.accountId}" is not started; check channel.options.accounts and enabled flags`);
    }

    const deliverText = async (text: string | undefined): Promise<void> => {
      if (input.abortSignal?.aborted) return;
      const trimmed = text?.trim() ?? "";
      if (!trimmed) return;
      await this.sendRouteText(input.chatKey, trimmed);
    };

    await this.sendRouteText(input.chatKey, input.noticeText);

    // Scheduled turns have no direct chat type; auto resolves to streaming.
    // We reuse same streaming path as normal turns but without preview complexity if not needed.
    // For now, scheduled turns go through agent.chat with reply handler that sends chunked text.
    // Streaming preview for scheduled is not critical; we just deliver via agent chat.

    try {
      const response = await this.agent.chat({
        accountId: route.accountId,
        conversationId: input.chatKey,
        text: input.promptText,
        ...(input.replyContextToken ? { replyContextToken: input.replyContextToken } : {}),
        ...(input.abortSignal ? { abortSignal: input.abortSignal } : {}),
        metadata: { channel: "discord", scheduledSessionAlias: input.sessionAlias, origin: "scheduled" as const },
        reply: async (delta) => {
          if (input.abortSignal?.aborted) return;
          // Scheduled streaming: we could pipe through preview, but keep static for simplicity.
          // deltas are incremental; we ignore them and wait for final text to avoid double-send.
          // To keep behavior consistent, we just no-op here.
          void delta;
        },
      });

      if (input.abortSignal?.aborted) return;

      const media = normalizeMediaArray(response.media);
      if (media.length > 0) {
        await this.logger.error("discord.scheduled.media_unsupported", "scheduled discord media responses are not supported", {
          accountId: route.accountId,
          chatKey: input.chatKey,
          taskId: input.taskId,
          sessionAlias: input.sessionAlias,
          count: media.length,
        });
      }

      await deliverText(response.text);
    } catch (error) {
      try {
        await deliverText(formatScheduledFailureText(input, error));
      } catch {
        // best-effort
      }
      throw error;
    }
  }

  private async sendRouteText(chatKey: string, text: string): Promise<void> {
    const parsed = parseDiscordChatKey(chatKey);
    if (!parsed) throw new Error(`cannot deliver Discord message to non-Discord chatKey: ${chatKey}`);
    const runtime = this.accounts.get(parsed.accountId);
    if (!runtime) throw new Error(`discord account "${parsed.accountId}" is not started; check channel.options.accounts and enabled flags`);
    const target: DeliveryTarget = { channelId: parsed.channelId, ...(parsed.guildId ? { guildId: parsed.guildId } : {}) };
    const rendered = renderDiscordMarkdown(text, runtime.account.tableMode);
    const chunks = chunkDiscordText(rendered, { maxChars: 2000, maxLines: runtime.account.maxLinesPerMessage });
    const resolveParentTarget =
      parsed.kind === "thread" ? () => this.resolveThreadParentTarget(runtime, parsed.channelId) : undefined;
    for (const chunk of chunks) {
      await sendWithThreadFallback({
        client: runtime.client,
        target,
        resolveParentTarget,
        body: { content: chunk, allowedMentions: { parse: [] } },
        loggerWarn: (msg, fields) => {
          void this.logger?.warn(msg, String(fields?.from ?? msg), fields);
        },
      });
    }
  }

  /** Parent target for a thread turn: the parent the inbound message already
   *  named, and only if it did not, the REST lookup for the thread. */
  private async resolveFinalThreadParentTarget(
    runtime: AccountRuntime,
    active: ActiveTask,
    target: DeliveryTarget,
  ): Promise<DeliveryTarget | null> {
    if (active.parentChannelId) return { channelId: active.parentChannelId };
    return this.resolveThreadParentTarget(runtime, target.channelId);
  }

  private async resolveThreadParentTarget(runtime: AccountRuntime, threadId: string): Promise<DeliveryTarget | null> {
    try {
      const anyClient = runtime.client as unknown as { getParentChannelId?: (id: string) => Promise<string | null> };
      if (anyClient.getParentChannelId) {
        const parentId = await anyClient.getParentChannelId(threadId);
        if (parentId) return { channelId: parentId };
      }
      const anyRaw = runtime.client as unknown as { client?: { channels?: { fetch?: (id: string) => Promise<unknown> } } };
      const rawClient = (anyRaw as { client?: unknown }).client as { channels?: { fetch?: (id: string) => Promise<{ parentId?: string | null }> } } | undefined;
      if (rawClient?.channels?.fetch) {
        const ch = (await rawClient.channels.fetch(threadId)) as { parentId?: string | null };
        if (ch?.parentId) return { channelId: ch.parentId };
      }
    } catch {
      // ignore
    }
    return null;
  }

  private async handleMessageEvent(accountId: string, msg: DiscordInboundMessage): Promise<void> {
    const runtime = this.accounts.get(accountId);
    if (!runtime || !this.agent || !this.quota || !this.logger) {
      throw new Error("DiscordChannel.start() must initialize runtime before handling messages");
    }

    const messageId = msg.id;
    const channelId = msg.channelId;
    if (!messageId || !channelId) return;

    // Self check first, before dedup and the allowBots policy: Discord echoes
    // our own MESSAGE_CREATE back through the Gateway, and an allowBots (or
    // requireMention:false / DM) path would feed it straight back into the
    // agent, self-looping. Own messages are always dropped; allowBots only
    // governs messages from OTHER bots.
    if (runtime.botUserId && msg.author.id === runtime.botUserId) {
      await this.logger.debug("discord.message.self_ignored", "ignoring own discord message echo", { messageId, accountId });
      return;
    }

    if (!this.dedup.tryRecord(messageId, accountId)) {
      await this.logger.info("discord.message.duplicate", "skipping duplicate discord message", { messageId, accountId });
      return;
    }
    if (isMessageExpired(msg.createdTimestamp, runtime.account.inboundExpiryMs)) {
      await this.logger.info("discord.message.expired", "skipping expired discord message", { messageId, accountId });
      return;
    }

    // Bot check: ignore other bots unless allowBots.
    if (msg.author.bot && !runtime.account.allowBots) {
      await this.logger.info("discord.message.bot_ignored", "ignoring bot message", { messageId, accountId, authorId: msg.author.id });
      return;
    }

    const route = buildDiscordRoute({ accountId, message: msg });
    const policy = evaluateDiscordAccessPolicy({
      route,
      account: runtime.account,
      senderId: msg.author.id,
      senderRoleIds: msg.senderRoleIds,
    });
    if (!policy.allow) {
      await this.logger.info("discord.message.policy_denied", "discord message blocked by access policy", {
        accountId,
        messageId,
        channelId,
        guildId: msg.guildId,
        senderId: msg.author.id,
        reason: policy.reason,
      });
      return;
    }

    const chatKey = buildDiscordChatKey({ accountId, route });
    const queueKey = buildDiscordQueueKey(accountId, channelId, route.kind);

    // One mention decision per message. The abort fast path used to read
    // account.requireMention while this gate read the channel override, so a
    // channel that waived the mention still required "@bot stop" (and vice
    // versa). Both paths now share the computed value.
    const isDM = route.kind === "dm";
    const effectiveChannelIdForMention = msg.parentChannelId ?? channelId;
    const channelRequireMention = resolveChannelRequireMention(runtime.account, route.guildId, effectiveChannelIdForMention);
    const effectiveRequireMention = channelRequireMention ?? runtime.account.requireMention;

    // Mention cleaning and gate
    const decision = shouldHandleDiscordMessage({
      message: msg,
      botUserId: runtime.botUserId,
      requireMention: effectiveRequireMention,
      accountRequireMention: runtime.account.requireMention,
      channelRequireMention,
      guildId: msg.guildId,
      isDM,
    });
    if (!decision.handle) {
      await this.logger.info("discord.message.no_mention", "skipping discord message without required mention", {
        accountId,
        messageId,
        channelId,
      });
      return;
    }

    // Outbound budget reset: fires once the message is accepted, before the
    // attachment fetch, so a slow download cannot delay the reset.
    this.quota.onInbound(chatKey);

    let requestText = decision.text;

    const hadInboundMedia = Boolean(msg.attachments?.length);
    const conversationAgent = this.routeConversation?.({ accountId, conversationId: chatKey, text: requestText,
      metadata: { channel: "discord", channelMessageId: messageId, senderId: msg.author.id, hadInboundMedia,
        humanStopRequested: isLikelyAbortText(requestText),
        authenticatedHuman: msg.author.bot === false, origin: msg.author.bot === false ? "human" : "peer" } });
    const conversationStopTasks = conversationAgent && isLikelyAbortText(requestText)
      ? this.activeTasks.get(queueKey)?.filter((task) => !task.suppressed
        && task.executionDomain === "conversation" && task.senderId === msg.author.id) ?? [] : [];
    if (!conversationAgent && await this.tryHandleAbortTrigger({ runtime, queueKey, accountId, channelId, messageId, msg,
      chatKey, isDM, requireMention: effectiveRequireMention })) return;
    const { media, skipped } = conversationAgent ? { media: [], skipped: [] } : await this.downloadInboundAttachments({
      runtime,
      accountId,
      chatKey,
      messageId,
      msg,
    });
    requestText = appendSkippedAttachmentNotes(requestText, skipped);

    // Allow empty text if there are attachments (media-only message)
    if (!conversationAgent && !requestText.trim() && media.length === 0) return;
    const isSlash = requestText.trim().startsWith("/");
    const boundAlias = conversationAgent || isSlash ? undefined : (this.sessions?.peekCurrentSessionAlias(chatKey) ?? undefined);
    const lane = resolveTurnLane(requestText);

    const { active, abortController } = this.registerActiveTask({
      executionDomain: conversationAgent ? "conversation" : "session",
      accountId,
      channelId,
      guildId: route.guildId,
      parentChannelId: msg.parentChannelId ?? null,
      messageId,
      senderId: msg.author.id,
      chatKind: route.kind,
      queueKey,
      boundAlias,
    });
    if (boundAlias) this.activeTurns?.markActive(chatKey, boundAlias);

    await (conversationAgent ? this.conversationExecutor : this.executor).run(
      chatKey,
      conversationAgent ? "control" : lane,
      () =>
        this.runTurn({
          runtime,
          accountId,
          channelId,
          guildId: route.guildId,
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
          route,
          authenticatedHuman: msg.author.bot === false,
          agent: conversationAgent,
        }),
      boundAlias,
    );
  }

  private async tryHandleAbortTrigger(input: {
    runtime: AccountRuntime;
    queueKey: string;
    accountId: string;
    channelId: string;
    messageId: string;
    msg: DiscordInboundMessage;
    chatKey: string;
    isDM: boolean;
    requireMention: boolean;
  }): Promise<boolean> {
    const { runtime, queueKey, accountId, channelId, messageId, msg, chatKey, isDM } = input;
    const rawText = (msg.content ?? "").trim();
    // Only consider abort if message is directly addressed (for guild with requireMention, it must mention bot)
    // For DM, any abort word counts.
    // For guild, check mention similar to normal handling: if requireMention true, abort must mention bot.
    if (!isDM && input.requireMention) {
      const mentionedViaUsers = msg.mentions?.users?.some((u) => u.id === runtime.botUserId) ?? false;
      const mentionsBot = mentionedViaUsers || msg.content.includes(`<@${runtime.botUserId}>`) || msg.content.includes(`<@!${runtime.botUserId}>`);
      const repliesToBot = isDiscordReplyToBot(msg, runtime.botUserId);
      const hasTag = rawText.includes(`<@${runtime.botUserId}>`) || rawText.includes(`<@!${runtime.botUserId}>`);
      if (!mentionsBot && !repliesToBot && !hasTag) return false;
    }
    const cleaned = cleanDiscordMention(rawText, runtime.botUserId).trim() || rawText.trim();
    if (!isLikelyAbortText(cleaned)) return false;

    const stack = this.activeTasks.get(queueKey);
    if (!stack || stack.length === 0) return false;

    const senderId = msg.author.id;
    // If requireMention and group, sender must be the same as task sender? Spec says abort fast path
    // should check sender owns live task. We implement: senderId must match active senderId if present.
    const owned = stack.filter((t) => !t.suppressed && (!t.senderId || t.senderId === senderId));
    // Independent Conversation turns must not cancel the sender's Session
    // work. Include queued turns, which are registered before lane admission.
    const conversations = owned.filter((t) => t.executionDomain === "conversation");
    const activeTasks = conversations.length > 0 ? conversations : owned;
    if (activeTasks.length === 0) return false;

    await this.handleAbortFastPath({ runtime, activeTasks, abortRequestMessageId: messageId, channelId, accountId, chatKey });
    return true;
  }

  private registerActiveTask(input: {
    executionDomain: ActiveTask["executionDomain"];
    accountId: string;
    channelId: string;
    guildId?: string;
    parentChannelId?: string | null;
    messageId: string;
    senderId?: string;
    chatKind?: string;
    queueKey: string;
    boundAlias?: string;
  }): { active: ActiveTask; abortController: AbortController } {
    const { accountId, channelId, guildId, parentChannelId, messageId, senderId, chatKind, queueKey, boundAlias } = input;
    const abortController = new AbortController();
    const active: ActiveTask = {
      executionDomain: input.executionDomain,
      accountId,
      channelId,
      guildId,
      parentChannelId: parentChannelId ?? null,
      messageId,
      senderId,
      chatKind,
      queueKey,
      boundAlias,
      abortController,
      humanStopController: new AbortController(),
      rootAbortCleanup: null,
      suppressed: false,
      previewStream: null,
      stopTyping: null,
    };
    const stack = this.activeTasks.get(queueKey) ?? [];
    stack.push(active);
    this.activeTasks.set(queueKey, stack);

    // Bind the turn to the channel-level abort signal. Without this the claim
    // that "in-flight turns settle via abortSignal" was false: nothing ever
    // forwarded that signal, so xacpx stop/logout left the agent turn running
    // and it could still post its answer. Suppression is set alongside the
    // abort because an agent is free to ignore its signal.
    const rootSignal = this.abortSignal;
    if (rootSignal) {
      if (rootSignal.aborted) {
        active.suppressed = true;
        try {
          abortController.abort();
        } catch {
          // ignore
        }
      } else {
        const onRootAbort = (): void => {
          active.suppressed = true;
          try {
            abortController.abort();
          } catch {
            // ignore
          }
        };
        rootSignal.addEventListener("abort", onRootAbort, { once: true });
        active.rootAbortCleanup = () => rootSignal.removeEventListener("abort", onRootAbort);
      }
    }
    return { active, abortController };
  }

  /**
   * Suppress and abort every in-flight turn. Used by stop()/logout() before the
   * Gateway clients are destroyed, so a preview message can still be cleaned
   * up. The agent turn itself is never awaited — shutdown must not block on it
   * — and the suppressed flag keeps the abandoned turn from delivering output
   * afterwards.
   */
  private async abortAllActiveTasks(): Promise<void> {
    const tasks = [...this.activeTasks.values()].flat();
    for (const task of tasks) {
      task.suppressed = true;
      try {
        task.abortController.abort();
      } catch {
        // ignore
      }
    }
    for (const task of tasks) {
      try {
        task.rootAbortCleanup?.();
      } catch {
        // ignore
      }
      task.rootAbortCleanup = null;
      try {
        task.stopTyping?.();
      } catch {
        // ignore
      }
      task.stopTyping = null;
      const preview = task.previewStream;
      task.previewStream = null;
      if (preview) {
        try {
          await preview.cleanup();
        } catch {
          // Best effort: a dead Gateway must not block shutdown.
        }
      }
    }
    this.activeTasks.clear();
  }

  private async handleAbortFastPath(input: {
    runtime: AccountRuntime;
    activeTasks: ActiveTask[];
    abortRequestMessageId: string;
    channelId: string;
    accountId: string;
    chatKey: string;
    acknowledge?: boolean;
  }): Promise<void> {
    const { runtime, activeTasks, abortRequestMessageId, channelId, accountId, chatKey } = input;
    for (const t of activeTasks) {
      t.suppressed = true;
      try {
        t.humanStopController.abort();
        t.abortController.abort();
      } catch {
        // ignore
      }
    }
    const target: DeliveryTarget = { channelId, ...(activeTasks[0]?.guildId ? { guildId: activeTasks[0]!.guildId } : {}) };
    await this.logger!.info("discord.abort.triggered", "abort fast-path triggered for active task", {
      accountId,
      channelId,
      activeMessageId: activeTasks[activeTasks.length - 1]!.messageId,
      abortRequestMessageId,
      suppressedCount: activeTasks.length,
    });
    // Stop typing
    for (const t of activeTasks) {
      try {
        t.stopTyping?.();
      } catch {
        // ignore
      }
      t.stopTyping = null;
    }
    // Cleanup preview streams
    let previewCleaned = false;
    for (const t of activeTasks) {
      if (t.previewStream) {
        try {
          await t.previewStream.cleanup();
          previewCleaned = true;
        } catch (error) {
          await this.logger!.error("discord.abort.preview_cleanup_failed", "failed to cleanup preview on abort", {
            accountId,
            channelId,
            message: error instanceof Error ? error.message : String(error),
          });
        }
        t.previewStream = null;
      }
    }
    if (previewCleaned) {
      // Preview already covered visual feedback; no need for extra ack if we cleaned preview?
      // Still send ack to confirm.
    }
    if (input.acknowledge === false) return;
    try {
      const targetForAck: DeliveryTarget = target;
      await runtime.client.sendMessage(targetForAck, { content: getMessages().abortAck, allowedMentions: { parse: [] } });
      // Remove from queue mapping? The still-queued executor normal tasks will short-circuit via suppressed check.
    } catch (error) {
      await this.logger!.error("discord.abort.ack_failed", "failed to send abort acknowledgement", {
        accountId,
        channelId,
        message: error instanceof Error ? error.message : String(error),
      });
    }
    void abortRequestMessageId;
    void chatKey;
  }

  private async downloadInboundAttachments(input: {
    runtime: AccountRuntime;
    accountId: string;
    chatKey: string;
    messageId: string;
    msg: DiscordInboundMessage;
  }): Promise<{ media: ChannelMediaAttachment[]; skipped: string[] }> {
    const { runtime, accountId, chatKey, messageId, msg } = input;
    const attachments = extractDiscordAttachments(msg);
    if (attachments.length === 0) return { media: [], skipped: [] };
    const mediaStore = (this.deps as { mediaStore?: RuntimeMediaStore }).mediaStore ?? new RuntimeMediaStore({ rootDir: path.join(process.cwd(), ".xacpx-media") });
    const media: ChannelMediaAttachment[] = [];
    const skipped: string[] = [];
    const maxAttachments = runtime.account.media.maxAttachments ?? DEFAULT_MAX_ATTACHMENTS_PER_MESSAGE;
    const maxBytes = runtime.account.media.maxBytes ?? 8 * 1024 * 1024; // config default 8MiB (conservative, F7)
    const fetchImpl = this.deps.fetchImpl ?? fetch;
    for (const att of attachments.slice(0, maxAttachments)) {
      try {
        const downloaded = await downloadDiscordAttachment({ url: att.url, maxBytes, fetchImpl });
        const kind = inferMediaKind(downloaded.contentType ?? att.contentType ?? null, att.name ?? downloaded.fileName);
        const saved = await mediaStore.saveMediaBuffer({
          channelId: "discord",
          accountId,
          chatKey,
          messageId,
          fileName: downloaded.fileName ?? att.name,
          mimeType: downloaded.contentType ?? att.contentType ?? defaultMimeForKind(kind),
          kind,
          buffer: downloaded.buffer,
          maxBytes,
        });
        media.push(saved);
      } catch (error) {
        skipped.push(`Skipped attachment ${att.name ?? att.url}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    if (attachments.length > maxAttachments) {
      skipped.push(`${attachments.length - maxAttachments} attachment(s) omitted: exceeds limit`);
    }
    return { media, skipped };
  }

  private async runTurn(input: {
    agent?: NonNullable<ReturnType<NonNullable<ChannelStartInput["routeConversation"]>>>;
    runtime: AccountRuntime;
    accountId: string;
    channelId: string;
    guildId?: string;
    chatKey: string;
    queueKey: string;
    messageId: string;
    requestText: string;
    media: ChannelMediaAttachment[];
    hadInboundMedia: boolean;
    conversationStopTasks: ActiveTask[];
    active: ActiveTask;
    abortController: AbortController;
    boundAlias?: string;
    route: DiscordRoute;
    authenticatedHuman: boolean;
  }): Promise<void> {
    const { runtime, accountId, channelId, guildId, chatKey, queueKey, messageId, requestText, media, active, abortController, boundAlias } = input;
    let turnStatus: "done" | "error" | "skipped" = "skipped";
    const target: DeliveryTarget = { channelId, ...(guildId ? { guildId } : {}) };
    try {
      if (!this.agent) return;
      if (active.suppressed) return;
      const ingress = {
        accountId, conversationId: chatKey, text: requestText,
        ...(media.length > 0 ? { media } : {}), replyContextToken: messageId,
        metadata: { channel: "discord", channelMessageId: messageId, hadInboundMedia: input.hadInboundMedia,
          authenticatedHuman: input.authenticatedHuman, chatType: input.route.kind === "dm" ? "direct" as const : "group" as const,
          senderId: active.senderId, groupId: guildId, ...(boundAlias ? { boundSessionAlias: boundAlias } : {}),
          origin: input.authenticatedHuman ? "human" as const : "peer" as const },
        abortSignal: abortController.signal,
        ...(input.agent ? { humanStopSignal: active.humanStopController.signal } : {}),
      };
      const preparation = await input.agent?.prepareConversation?.(ingress);
      if (preparation?.stopPendingAcceptance) {
        const owned = input.conversationStopTasks.filter((task) => !task.suppressed);
        if (owned.length) await this.handleAbortFastPath({ runtime, activeTasks: owned, abortRequestMessageId: messageId,
          channelId, accountId, chatKey, acknowledge: false });
      }

      // Typing indicator
      if (runtime.account.typingIndicator) {
        try {
          active.stopTyping = await runtime.client.startTyping(channelId);
        } catch {
          active.stopTyping = null;
        }
      }
      if (active.suppressed) return;

      // Ack reaction
      if (runtime.account.ackReaction) {
        void runtime.client.addReaction(channelId, messageId, runtime.account.ackReaction).catch(() => {});
      }

      const effectiveReplyMode = resolveEffectiveReplyMode(runtime.account.replyMode);
      if (effectiveReplyMode === "streaming") {
        active.previewStream = createDiscordPreviewStream({
          client: runtime.client,
          target,
          maxChars: 2000,
          throttleMs: runtime.account.previewThrottleMs,
          minInitialChars: 1,
          onWarn: (msg) => {
            void this.logger?.warn("discord.preview.warn", msg, { accountId, channelId });
          },
        });
      }
      if (active.suppressed) {
        if (active.previewStream) {
          try {
            await active.previewStream.cleanup();
          } catch {}
          active.previewStream = null;
        }
        return;
      }

      let accumulated = "";
      const toolRenderState = { emittedToolCallIds: new Set<string>() } as { emittedToolCallIds: Set<string> };
      const safeReply = async (delta: string): Promise<void> => {
        if (active.suppressed || !delta) return;
        const trimmed = delta.trimStart();
        const isProgress = /^[🚀🔧⏳ℹ️📦🔩🔄⚠️🧰]/.test(trimmed);
        if (accumulated.length > 0 && isProgress) {
          if (!accumulated.endsWith("\n")) accumulated += "\n";
        } else if (accumulated.length > 0 && trimmed.length > 0) {
          const lastLine = accumulated.split("\n").pop() ?? "";
          const lastWasTool = /^[📖🔍🔧✏️💭🧰⚠️🗑️📦🌐]/.test(lastLine.trimStart());
          if (lastWasTool && !isProgress) {
            if (!accumulated.endsWith("\n\n") && !accumulated.endsWith("\n")) accumulated += "\n\n";
            else if (accumulated.endsWith("\n") && !accumulated.endsWith("\n\n")) accumulated += "\n";
          }
        }
        accumulated += delta;
        active.previewStream?.update(accumulated);
      };
      const onToolEvent = async (event: ToolUseEvent): Promise<void> => {
        if (active.suppressed) return;
        const toolName = event.toolName?.trim();
        if (!toolName) return;
        if (event.toolCallId && toolRenderState.emittedToolCallIds.has(event.toolCallId)) return;
        if (event.toolCallId) toolRenderState.emittedToolCallIds.add(event.toolCallId);
        const summary = event.summary && event.summary !== toolName ? event.summary : "";
        const display = summary ? `${toolName}: ${summary}` : toolName;
        const truncated = display.length > 60 ? `${display.slice(0, 57)}…` : display;
        const emojiMap: Record<string, string> = { read: "📖", search: "🔍", execute: "🔧", edit: "✏️", delete: "🗑️", move: "📦", fetch: "🌐", think: "💭", other: "🔧" };
        const emoji = emojiMap[event.kind] ?? "🔧";
        const line = `${emoji} ${truncated} (${event.status})`;
        // dedup identical consecutive truncated lines (e.g. repeated git log)
        const lines = accumulated.split("\n");
        const lastLine = lines[lines.length - 1] ?? "";
        if (lastLine === line) return;
        accumulated += (accumulated ? "\n" : "") + line;
        active.previewStream?.update(accumulated);
      };
      const onThought = async (chunk: string): Promise<void> => {
        if (active.suppressed || !chunk) return;
        accumulated += chunk;
        active.previewStream?.update(accumulated);
      };

      try {
        const response = await (input.agent ?? this.agent).chat({
          ...ingress,
          reply: safeReply,
          onToolEvent,
          onThought,
        });
        if (active.suppressed) return;

        // Cleanup preview: delete preview message (content duplicated with final answer)
        if (active.previewStream) {
          try {
            await active.previewStream.cleanup();
          } catch (error) {
            await this.logger!.warn("discord.preview.cleanup_failed", "failed to cleanup preview stream", {
              accountId,
              channelId,
              message: error instanceof Error ? error.message : String(error),
            });
          }
          active.previewStream = null;
        }

        const trimmedAcc = accumulated.trim();
        const trimmedResp = (response.text ?? "").trim();
        let finalText: string;
        if (!trimmedAcc) finalText = trimmedResp;
        else if (!trimmedResp) finalText = trimmedAcc;
        else if (trimmedAcc.includes(trimmedResp)) finalText = trimmedAcc;
        else finalText = `${trimmedAcc}\n\n${trimmedResp}`;
        if (!finalText) finalText = response.text ?? accumulated;
        await this.deliverFinalResponse({
          runtime,
          target,
          finalText,
          responseMedia: normalizeMediaArray(response.media),
          messageId,
          active,
        });
        turnStatus = "done";
      } catch (error) {
        if (active.previewStream) {
          try {
            await active.previewStream.cleanup();
          } catch {}
          active.previewStream = null;
        }
        turnStatus = "error";
        throw error;
      }
    } finally {
      try {
        active.rootAbortCleanup?.();
      } catch {
        // ignore
      }
      active.rootAbortCleanup = null;
      try {
        active.stopTyping?.();
      } catch {
        // ignore
      }
      active.stopTyping = null;
      if (active.previewStream) {
        try {
          await active.previewStream.cleanup();
        } catch {}
        active.previewStream = null;
      }
      if (boundAlias) {
        this.activeTurns?.markInactive(chatKey, boundAlias);
        // A suppressed turn was aborted (abort fast path, channel stop or
        // logout): its answer, and therefore its completion notice, is void.
        if (!active.suppressed && turnStatus !== "skipped" && this.sessions && this.sessions.peekCurrentSessionAlias(chatKey) !== boundAlias) {
          await this.sessions.setBackgroundResult(chatKey, boundAlias, {
            text: "",
            status: turnStatus,
            finished_at: new Date().toISOString(),
          });
          await this.sendBackgroundCompletionNotice({
            runtime,
            channelId,
            guildId,
            messageId,
            boundAlias,
            status: turnStatus,
            active,
          });
        }
      }
      const stack = this.activeTasks.get(queueKey);
      if (stack) {
        const idx = stack.indexOf(active);
        if (idx >= 0) stack.splice(idx, 1);
        if (stack.length === 0) this.activeTasks.delete(queueKey);
      }
    }
  }

  private async deliverFinalResponse(input: {
    runtime: AccountRuntime;
    target: DeliveryTarget;
    finalText: string;
    responseMedia: ChannelMediaAttachment[] | Array<{ filePath: string; mimeType?: string; kind?: string }>;
    messageId: string;
    active: ActiveTask;
  }): Promise<void> {
    const { runtime, target, finalText, responseMedia, active } = input;
    const trimmed = finalText.trim();
    const resolveParentTarget =
      active.chatKind === "thread"
        ? () => this.resolveFinalThreadParentTarget(runtime, active, target)
        : undefined;
    if (trimmed.length > 0) {
      const rendered = renderDiscordMarkdown(trimmed, runtime.account.tableMode);
      const chunks = chunkDiscordText(rendered, { maxChars: 2000, maxLines: runtime.account.maxLinesPerMessage });
      for (const chunk of chunks) {
        if (active.suppressed) return;
        await sendWithThreadFallback({
          client: runtime.client,
          target,
          resolveParentTarget,
          body: { content: chunk, allowedMentions: { parse: [] } },
          loggerWarn: (msg, fields) => {
            void this.logger?.warn(msg, String(fields?.from ?? msg), fields);
          },
        });
      }
    }
    for (const item of responseMedia) {
      if (active.suppressed) return;
      const filePath = (item as { filePath: string }).filePath;
      if (!filePath) continue;
      const allowedRoots = [this.deps.mediaStore?.rootDir, ...(this.deps.allowedMediaRoots ?? [])].filter((x): x is string => typeof x === "string");
      const safePath = await resolveSafeOutboundMediaPath(filePath, allowedRoots);
      if (!safePath) {
        await this.logger!.error("discord.media.rejected", "outbound media path rejected", { filePath, accountId: runtime.account.accountId });
        continue;
      }
      try {
        const buffer = await readFile(safePath);
        const name = (item as { fileName?: string }).fileName ?? path.basename(safePath);
        await sendWithThreadFallback({
          client: runtime.client,
          target,
          resolveParentTarget,
          body: {
            content: (item as { caption?: string }).caption ?? undefined,
            files: [{ attachment: buffer, name }],
            allowedMentions: { parse: [] },
          },
          loggerWarn: (msg, fields) => {
            void this.logger?.warn(msg, String(fields?.from ?? msg), fields);
          },
        });
      } catch (error) {
        await this.logger!.error("discord.media.send_failed", "failed to send discord media", {
          message: error instanceof Error ? error.message : String(error),
          accountId: runtime.account.accountId,
        });
      }
    }
  }

  private async sendBackgroundCompletionNotice(input: {
    runtime: AccountRuntime;
    channelId: string;
    guildId?: string;
    messageId: string;
    boundAlias: string;
    status: "done" | "error";
    active: ActiveTask;
  }): Promise<void> {
    const text = buildDiscordCompletionNotice(toDisplaySessionAlias(input.boundAlias), input.status);
    const target: DeliveryTarget = { channelId: input.channelId, ...(input.guildId ? { guildId: input.guildId } : {}) };
    const resolveParentTarget =
      input.active.chatKind === "thread"
        ? () => this.resolveFinalThreadParentTarget(input.runtime, input.active, target)
        : undefined;
    try {
      await sendWithThreadFallback({
        client: input.runtime.client,
        target,
        resolveParentTarget,
        body: { content: text, allowedMentions: { parse: [] } },
        loggerWarn: (msg, fields) => {
          void this.logger?.warn(msg, String(fields?.from ?? msg), fields);
        },
      });
    } catch (error) {
      await this.logger?.error("discord.bg_notice.failed", "failed to send background completion notice", {
        channelId: input.channelId,
        boundAlias: input.boundAlias,
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }
}

// Minimal consumer lock for Discord: one Gateway session per token (F6).
// createConsumerLock() maps each distinct enabled token to its own lock file
// (named by sha256(token), never the token or accountId) and composes them.
// Each lock is lockId-gated and PID-reuse hardened, so a live holder is never
// mistaken for a stale one.
/**
 * IM-018: classify a failed REST identity probe to a desensitized code.
 * A numeric HTTP status on the error wins (401/403 auth, 429/5xx network);
 * otherwise fall back to message shape — timeout/abort-shaped failures are
 * `timeout`, everything else `network_unreachable`. Raw messages (which
 * may embed the token) never leave this function.
 */
function classifyDiscordVerifyError(error: unknown): string {
  const record = error && typeof error === "object" ? (error as Record<string, unknown>) : {};
  const status = typeof record.status === "number" ? record.status : typeof record.code === "number" ? record.code : undefined;
  if (status === 401 || status === 403) return "auth_rejected";
  if (status === 429 || (status !== undefined && status >= 500)) return "network_unreachable";
  const message = error instanceof Error ? error.message : String(error);
  if (/timeout|timed out|aborterror|etimedout/i.test(message) || record.name === "AbortError") return "timeout";
  if (/401|403|unauthor|invalid.token|forbidden/i.test(message)) return "auth_rejected";
  return "network_unreachable";
}

function discordTokenLockFingerprint(token: string): string {
  return createHash("sha256").update(token).digest("hex").slice(0, 16);
}

/**
 * The user-global core home, deliberately independent of `XACPX_CONFIG`. Same
 * resolution `src/config/config-path.ts` uses for its default config path, minus
 * that env override — a token fence must not move with the config it guards.
 */
function discordCoreHomeDir(): string {
  return coreHomeDir(process.env.HOME ?? homedir());
}

/**
 * Aggregate several single-file locks behind the ConsumerLock contract:
 * acquire runs them in order and releases every lock already held when one
 * conflicts (then rethrows), so a rejected start never leaves a partial token
 * set locked; release drops all held locks. With zero locks this is a no-op —
 * no enabled token means there is no Gateway session to guard.
 */
function composeConsumerLocks(locks: ConsumerLock[]): ConsumerLock {
  let held: ConsumerLock[] = [];
  return {
    async acquire(meta: ConsumerLockMetadata): Promise<void> {
      held = [];
      for (const lock of locks) {
        try {
          await lock.acquire(meta);
        } catch (error) {
          const acquired = held;
          held = [];
          for (const done of acquired) {
            try {
              await done.release();
            } catch {
              // Rollback must not mask the original conflict.
            }
          }
          throw error;
        }
        held.push(lock);
      }
    },
    async release(): Promise<void> {
      const acquired = held;
      held = [];
      let releaseError: unknown;
      for (const done of acquired) {
        try {
          await done.release();
        } catch (error) {
          releaseError ??= error;
        }
      }
      if (releaseError) throw releaseError;
    },
  };
}

function createDiscordConsumerLock(options: ConsumerLockOptions = {}): ConsumerLock {
  const lockFilePath = options.lockFilePath ?? join(discordCoreHomeDir(), "runtime", "discord-consumer.lock.json");
  const onDiagnostic = options.onDiagnostic;
  let lockId: string | undefined;

  const emit = async (event: string, context: Record<string, string | number | boolean | undefined>): Promise<void> => {
    if (onDiagnostic) await onDiagnostic(event, context);
  };

  return {
    async acquire(meta: ConsumerLockMetadata): Promise<void> {
      await mkdir(dirname(lockFilePath), { recursive: true, mode: 0o700 });
      const requested: ConsumerLockMetadata & { lockId: string } = {
        ...meta,
        lockId: lockId ?? randomUUID(),
      };
      lockId = requested.lockId;

      while (true) {
        try {
          const handle = await open(lockFilePath, "wx");
          try {
            await handle.writeFile(`${JSON.stringify(requested, null, 2)}\n`, "utf8");
          } finally {
            await handle.close();
          }
          await emit("lock_acquired", { lockFilePath, pid: meta.pid, mode: meta.mode });
          return;
        } catch (error) {
          const code = (error as NodeJS.ErrnoException).code;
          if (code !== "EEXIST") throw error;
          await emit("lock_exists", { lockFilePath, pid: meta.pid, mode: meta.mode });
          const existingLock = await readExistingLock(lockFilePath);
          if (existingLock.state === "absent") {
            // Its holder released between our EEXIST and our read. Retrying the
            // exclusive create is safe precisely because nothing was deleted.
            continue;
          }
          if (existingLock.state === "unreadable") {
            await emit("lock_invalid_conflict", {
              lockFilePath,
              reason: "existing_lock_metadata_unreadable",
            });
            throw new Error(
              `Discord consumer lock exists but its metadata is unreadable: ${lockFilePath}; `
              + "refusing to delete it, because its holder may still be writing it",
            );
          }
          const existing = existingLock.metadata;
          const same = await isSameProcess(existing);
          if (!same) {
            await rm(lockFilePath, { force: true });
            await emit("lock_stale_removed", {
              lockFilePath,
              stalePid: existing.pid,
              staleMode: existing.mode,
              reason: "owner_process_missing_or_identity_changed",
            });
            continue;
          }
          await emit("lock_active_conflict", {
            lockFilePath,
            activePid: existing.pid,
            activeMode: existing.mode,
            requestedPid: meta.pid,
            requestedMode: meta.mode,
          });
          throw new ActiveConsumerLockError(
            `Discord consumer lock held by pid ${existing.pid} (${existing.mode})`,
            lockFilePath,
            existing,
          );
        }
      }
    },
    async release(): Promise<void> {
      const metadata = await loadLockMetadata(lockFilePath);
      if (metadata && (metadata as unknown as { lockId?: string }).lockId === lockId) {
        await rm(lockFilePath, { force: true });
      } else if (!metadata) {
        // already gone
      } else if (!lockId) {
        // no lockId remembered — try to remove if we are the owner by pid
      }
      lockId = undefined;
      await emit("lock_released", { lockFilePath });
    },
  };
}

/** A holder creates the lock with "wx" and writes its JSON afterwards, so a
 *  competing reader can catch an empty or half-written file. Re-read briefly to
 *  absorb that publication window, then fail closed: a lock we cannot read is
 *  never deleted, because deleting it can steal a live holder's ownership. */
const UNREADABLE_LOCK_REREAD_ATTEMPTS = 5;
const UNREADABLE_LOCK_REREAD_DELAY_MS = 20;

type ExistingLock =
  | { state: "absent" }
  | { state: "unreadable" }
  | { state: "owned"; metadata: ConsumerLockMetadata };

async function readExistingLock(lockFilePath: string): Promise<ExistingLock> {
  for (let attempt = 1; attempt <= UNREADABLE_LOCK_REREAD_ATTEMPTS; attempt++) {
    if (!(await lockFileExists(lockFilePath))) return { state: "absent" };
    const metadata = await loadLockMetadata(lockFilePath);
    if (metadata) return { state: "owned", metadata };
    if (attempt < UNREADABLE_LOCK_REREAD_ATTEMPTS) await sleep(UNREADABLE_LOCK_REREAD_DELAY_MS);
  }
  return { state: "unreadable" };
}

async function lockFileExists(filePath: string): Promise<boolean> {
  try {
    await stat(filePath);
    return true;
  } catch {
    return false;
  }
}

async function loadLockMetadata(path: string): Promise<ConsumerLockMetadata | null> {
  try {
    const raw = await readFile(path, "utf8");
    const parsed = JSON.parse(raw) as ConsumerLockMetadata;
    if (typeof parsed.pid !== "number") return null;
    return parsed;
  } catch {
    return null;
  }
}

async function isSameProcess(metadata: ConsumerLockMetadata): Promise<boolean> {
  // Prefer start-time check to defeat PID reuse; fall back to kill(0) without ps.
  const probe = await probeProcessStartTime(metadata.pid);
  if (probe.found) {
    const metaStart = (metadata as ConsumerLockMetadata & { processStartedAtMs?: number }).processStartedAtMs;
    if (typeof metaStart === "number" && Number.isFinite(metaStart)) {
      return probe.startedAtMs === metaStart;
    }
    // No start time in existing lock -> conservatively treat as same (fail-closed).
    return true;
  }
  if (probe.unavailable) return true;
  return false;
}

async function probeProcessStartTime(pid: number): Promise<{ found: boolean; startedAtMs?: number; unavailable?: boolean }> {
  // POSIX ps path; on Windows fall back to kill(0)
  if (process.platform === "win32") {
    try {
      process.kill(pid, 0);
      return { found: true, unavailable: true };
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "ESRCH") return { found: false };
      return { found: true, unavailable: true };
    }
  }
  try {
    const { execFile } = await import("node:child_process");
    const { promisify } = await import("node:util");
    const execFileAsync = promisify(execFile);
    const { stdout } = await execFileAsync("ps", ["-p", String(pid), "-o", "lstart="], { timeout: 5000 });
    const out = stdout.trim();
    if (!out) return { found: false };
    const ms = Date.parse(out);
    if (!Number.isFinite(ms)) return { found: true, unavailable: true };
    return { found: true, startedAtMs: ms };
  } catch (error) {
    const code = (error as { code?: unknown }).code;
    if (code === 1 || code === "1") return { found: false };
    return { found: true, unavailable: true };
  }
}
