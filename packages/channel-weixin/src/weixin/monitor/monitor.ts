import type { Agent } from "xacpx/plugin-api";
import { getUpdates } from "../api/api.js";
import { WeixinConfigManager } from "../api/config-cache.js";
import { SESSION_EXPIRED_ERRCODE, getRemainingPauseMs, pauseSession } from "../api/session-guard.js";
import { createConversationExecutor } from "../../conversation-executor.js";
import {
  buildWeixinChatKey,
  buildWeixinConversationChatKey,
  getWeixinMessageTurnLane,
  handleWeixinMessageTurn,
} from "../messaging/handle-weixin-message-turn.js";
import type { PendingFinalChunk } from "../messaging/quota-manager.js";
import type { ActiveTurnRegistry } from "xacpx/plugin-api";
import type { RuntimeMediaStore } from "../../media-store.js";
import type { PerfTracer } from "xacpx/plugin-api";
import { MessageItemType, type MessageItem } from "../api/types.js";
import { getSyncBufFilePath, loadGetUpdatesBuf, saveGetUpdatesBuf } from "../storage/sync-buf.js";
import { weixinLog } from "../util/weixin-log";
import { resolveWeixinAccount, listWeixinAccountIds } from "../auth/accounts.js";
import { resetSessionPause } from "../api/session-guard.js";
import { activateWeixinAccount, clearWeixinStatus, deactivateWeixinAccount, markWeixinConnected, markWeixinPaused, markWeixinReconnecting } from "../runtime-status.js";
import { clearContextTokensForAccount, restoreContextTokens, hasWeixinInboundMedia } from "../messaging/inbound.js";
import { isConversationIngressRejection } from "xacpx/plugin-api";

const DEFAULT_LONG_POLL_TIMEOUT_MS = 35_000;
const MAX_CONSECUTIVE_FAILURES = 3;
const BACKOFF_DELAY_MS = 30_000;
const RETRY_DELAY_MS = 2_000;
const CREDENTIAL_RECOVERY_POLL_INTERVAL_MS = 30_000;


export type MonitorWeixinOpts = {
  baseUrl: string;
  cdnBaseUrl: string;
  token?: string;
  accountId: string;
  agent: Agent;
  routeConversation?: import("xacpx/plugin-api").ChannelStartInput["routeConversation"];
  abortSignal?: AbortSignal;
  longPollTimeoutMs?: number;
  /** Test seams only; production defaults keep the original retry/backoff semantics. */
  retryDelayMs?: number;
  backoffDelayMs?: number;
  credentialRecoveryPollIntervalMs?: number;
  log?: (msg: string) => void;
  onInbound?: (chatKey: string) => void;
  reserveFinal?: (chatKey: string) => boolean;
  // v1.4: pending-final pagination wiring. `dropPendingFinal` is fired
  // alongside `onInbound` when the inbound is anything OTHER than `/jx` —
  // this enforces the "user moved on, drop unfinished pages" policy.
  // `finalRemaining`, `hasPendingFinal`, `drainPendingFinal`, and
  // `enqueuePendingFinal` are forwarded into the message turn / slash command
  // pipeline so wave-sending and `/jx` drain can happen.
  finalRemaining?: (chatKey: string) => number;
  hasPendingFinal?: (chatKey: string) => boolean;
  drainPendingFinal?: (chatKey: string, available: number) => PendingFinalChunk[];
  prependPendingFinal?: (chatKey: string, chunks: PendingFinalChunk[]) => void;
  enqueuePendingFinal?: (chatKey: string, chunks: PendingFinalChunk[]) => void;
  dropPendingFinal?: (chatKey: string) => void;
  mediaStore?: RuntimeMediaStore;
  allowedMediaRoots?: string[];
  perfTracer?: PerfTracer;
  // Dispatch-time session binding: read the chat's current session synchronously
  // so prompts bind to the session that was current when the message arrived.
  peekCurrentSessionAlias?: (chatKey: string) => string | undefined;
  // Persist a background turn's final result for later replay when the chat has
  // since switched away from the session that produced it.
  setBackgroundResult?: (
    chatKey: string,
    alias: string,
    result: { text: string; status: "done" | "error"; finished_at: string },
  ) => Promise<void>;
  // Shared registry of in-flight (chatKey, alias) turns.
  activeTurns?: ActiveTurnRegistry;
};

function extractInboundText(itemList?: MessageItem[]): string {
  if (!itemList?.length) return "";
  for (const item of itemList) {
    if (item.type === MessageItemType.TEXT && item.text_item?.text != null) {
      return String(item.text_item.text);
    }
  }
  return "";
}

function parseSlashCommand(textBody: string): string | null {
  const trimmed = textBody.trim();
  if (!trimmed.startsWith("/")) return null;
  const spaceIdx = trimmed.indexOf(" ");
  return spaceIdx === -1 ? trimmed.toLowerCase() : trimmed.slice(0, spaceIdx).toLowerCase();
}

function shouldFetchTypingConfig(textBody: string): boolean {
  const command = parseSlashCommand(textBody);
  if (!command) return true;

  // These commands are fast local/control paths and intentionally do not show
  // typing. Skipping getConfig keeps control commands (especially /cancel and
  // /stop) from being blocked by a typing-ticket fetch before lane dispatch.
  //
  // /clear is deliberately NOT listed here: resetting/recreating a session can
  // take noticeable time, so handleWeixinMessageTurn wraps /clear with typing.
  return !["/cancel", "/stop", "/jx", "/echo", "/toggle-debug"].includes(command);
}

/**
 * Long-poll loop: getUpdates → process message → call agent → send reply.
 * Runs until aborted.
 */
export async function monitorWeixinProvider(opts: MonitorWeixinOpts): Promise<void> {
  const {
    agent,
    abortSignal,
    longPollTimeoutMs,
  } = opts;
  let baseUrl = opts.baseUrl;
  let cdnBaseUrl = opts.cdnBaseUrl;
  let token = opts.token;
  let accountId = opts.accountId;
  const log = opts.log ?? ((msg: string) => console.log(msg));
  const errLog = (msg: string) => {
    log(msg);
    weixinLog.error("weixin.monitor.error", msg, { accountId });
  };

  log(`[weixin] monitor started (${baseUrl}, account=${accountId})`);
  weixinLog.info("weixin.monitor.started", "monitor started", { accountId, baseUrl });

  const retryDelayMs = opts.retryDelayMs ?? RETRY_DELAY_MS;
  const backoffDelayMs = opts.backoffDelayMs ?? BACKOFF_DELAY_MS;
  const touchedAccounts = new Set<string>();
  const trackAccount = (id: string) => {
    if (!id.trim()) return;
    touchedAccounts.add(id);
    // A new start is not evidence of a connection; only a real getUpdates
    // response may create a fact for this account.
    activateWeixinAccount(id);
  };
  trackAccount(accountId);

  let syncFilePath = getSyncBufFilePath(accountId);
  const previousGetUpdatesBuf = loadGetUpdatesBuf(syncFilePath);
  let getUpdatesBuf = previousGetUpdatesBuf ?? "";
  let checkpointTail = Promise.resolve();
  let checkpointEpoch = 0;
  let checkpointFailed = false;
  let pendingOrdinary: Array<() => Promise<void>> = [];
  let ordinaryDispatchTail = Promise.resolve();
  let pendingBatch: { reject(error: unknown): void } | undefined;

  if (previousGetUpdatesBuf) {
    log(`[weixin] resuming from previous sync buf (${getUpdatesBuf.length} bytes)`);
  } else {
    log(`[weixin] no previous sync buf, starting fresh`);
  }

  let configManager = new WeixinConfigManager({ baseUrl, token }, log);
  const conversationExecutor = createConversationExecutor();
  const boundConversationExecutor = createConversationExecutor();
  const boundTurns = new Map<string, Set<{ controller: AbortController; humanStop: AbortController }>>();

  const seenMessageIds = new Set<number>();
  const messageIdOrder: number[] = [];
  const DEDUP_WINDOW = 100;

  let nextTimeoutMs = longPollTimeoutMs ?? DEFAULT_LONG_POLL_TIMEOUT_MS;
  let consecutiveFailures = 0;

  try {
  while (!abortSignal?.aborted) {
    try {
      const resp = await getUpdates({
        baseUrl,
        token,
        get_updates_buf: getUpdatesBuf,
        timeoutMs: nextTimeoutMs,
        abortSignal,
      });
      if (abortSignal?.aborted) break;

      if (resp.longpolling_timeout_ms != null && resp.longpolling_timeout_ms > 0) {
        nextTimeoutMs = resp.longpolling_timeout_ms;
      }

      const isApiError =
        (resp.ret !== undefined && resp.ret !== 0) ||
        (resp.errcode !== undefined && resp.errcode !== 0);

      if (isApiError) {
        const isSessionExpired =
          resp.errcode === SESSION_EXPIRED_ERRCODE || resp.ret === SESSION_EXPIRED_ERRCODE;

        if (isSessionExpired) {
          const staleToken = token;
          const staleAccountId = accountId;
          errLog(
            `[weixin] session expired (errcode ${SESSION_EXPIRED_ERRCODE}), entering credential recovery. Please run \`xacpx login\` to re-login.`,
          );
          pauseSession(accountId);
          consecutiveFailures = 0;
          const pauseRemaining = getRemainingPauseMs(accountId);
          markWeixinPaused(
            accountId,
            "auth_rejected",
            Date.now() + (pauseRemaining > 0 ? pauseRemaining : 60 * 60 * 1000),
          );

          const recovered = await pollForFreshCredentials(
            staleAccountId,
            staleToken,
            log,
            abortSignal,
            opts.credentialRecoveryPollIntervalMs ?? CREDENTIAL_RECOVERY_POLL_INTERVAL_MS,
          );

          if (recovered === null) {
            weixinLog.info(
              "weixin.monitor.stopped",
              "monitor stopped (aborted during credential recovery)",
              { accountId },
            );
            return;
          }

          // Hot-swap credentials and reset all dependent state.
          const oldAccountId = accountId;
          accountId = recovered.accountId;
          baseUrl = recovered.baseUrl;
          cdnBaseUrl = recovered.cdnBaseUrl;
          token = recovered.token;
          syncFilePath = getSyncBufFilePath(accountId);
          const previousBuf = loadGetUpdatesBuf(syncFilePath);
          getUpdatesBuf = previousBuf ?? "";
          checkpointEpoch++;
          checkpointTail = Promise.resolve();
          checkpointFailed = false;
          pendingOrdinary = [];
          ordinaryDispatchTail = Promise.resolve();
          configManager = new WeixinConfigManager({ baseUrl, token }, log);
          seenMessageIds.clear();
          messageIdOrder.length = 0;
          consecutiveFailures = 0;
          nextTimeoutMs = longPollTimeoutMs ?? DEFAULT_LONG_POLL_TIMEOUT_MS;
          resetSessionPause(oldAccountId);
          resetSessionPause(accountId);
          deactivateWeixinAccount(oldAccountId);
          trackAccount(accountId);
          if (oldAccountId !== accountId) {
            clearContextTokensForAccount(oldAccountId);
            restoreContextTokens(accountId);
          }
          log(`[weixin] credential recovered, resuming monitor with account=${accountId}`);
          continue;
        }

        consecutiveFailures += 1;
        errLog(
          `[weixin] getUpdates failed: ret=${resp.ret} errcode=${resp.errcode} errmsg=${resp.errmsg ?? ""} (${consecutiveFailures}/${MAX_CONSECUTIVE_FAILURES})`,
        );
        const delay = consecutiveFailures >= MAX_CONSECUTIVE_FAILURES ? backoffDelayMs : retryDelayMs;
        markWeixinReconnecting(accountId, "disconnected", Date.now() + delay);
        if (consecutiveFailures >= MAX_CONSECUTIVE_FAILURES) {
          errLog(`[weixin] ${MAX_CONSECUTIVE_FAILURES} consecutive failures, backing off 30s`);
          consecutiveFailures = 0;
        }
        await sleep(delay, abortSignal);
        continue;
      }

      consecutiveFailures = 0;
      if (resp.client_timeout !== true) {
        markWeixinConnected(accountId);
      }

      const preparations: Promise<void>[] = [];
      const ordinary: Array<() => Promise<void>> = [];
      const enumerated = Promise.withResolvers<void>();
      pendingBatch = enumerated;
      enumerated.promise.catch(() => {});
      const nextBuf = resp.get_updates_buf;
      const epoch = checkpointEpoch;
      const checkpointPath = syncFilePath;
      checkpointTail = checkpointTail.then(() => enumerated.promise)
        .then(() => Promise.all(preparations)).then(() => {
          if (abortSignal?.aborted || epoch !== checkpointEpoch) return;
          pendingOrdinary.push(...ordinary);
          // A later cursor must cover responses that did not supply one.
          if (!nextBuf) return;
          saveGetUpdatesBuf(checkpointPath, nextBuf);
          const ready = pendingOrdinary;
          pendingOrdinary = [];
          for (const dispatch of ready) {
            // Serialize dispatch setup, not Agent settlement. Ordinary control
            // lanes can still preempt an ordinary prompt after checkpointing.
            ordinaryDispatchTail = ordinaryDispatchTail.then(dispatch).catch((error) => {
              errLog(`[weixin] ordinary dispatch failed: ${String(error)}`);
            });
          }
        });
      checkpointTail.catch((error) => {
        if (epoch === checkpointEpoch && !checkpointFailed && !abortSignal?.aborted) {
          checkpointFailed = true;
          errLog(`[weixin] durable cursor held until restart: ${String(error)}`);
        }
      });
      const list = resp.msgs ?? [];
      for (const full of list) {
        if (abortSignal?.aborted) break;
        const msgId = full.message_id;
        if (msgId != null) {
          if (seenMessageIds.has(msgId)) {
            weixinLog.info("weixin.monitor.duplicate_message_skipped", "duplicate message skipped", {
              accountId,
              messageId: msgId,
            });
            continue;
          }
          seenMessageIds.add(msgId);
          messageIdOrder.push(msgId);
          if (messageIdOrder.length > DEDUP_WINDOW) {
            seenMessageIds.delete(messageIdOrder.shift()!);
          }
        }

        weixinLog.info("weixin.monitor.inbound", "inbound message received", {
          accountId,
          from: full.from_user_id,
          types: full.item_list?.map((i) => i.type).join(",") ?? "none",
        });

        const fromUserId = full.from_user_id ?? "";
        const inboundText = extractInboundText(full.item_list);

        const conversationChatKey = buildWeixinConversationChatKey(accountId, fromUserId, full.group_id);
        const isSlash = inboundText.trim().startsWith("/");
        const hadInboundMedia = hasWeixinInboundMedia(full.item_list);
        const conversationAgent = opts.routeConversation?.({
          accountId, conversationId: conversationChatKey, text: inboundText,
          metadata: { channel: "weixin", senderId: fromUserId, origin: "human", authenticatedHuman: Boolean(fromUserId),
            chatType: full.group_id ? "group" : "direct", ...(full.group_id ? { groupId: full.group_id } : {}),
            hadInboundMedia,
            ...(full.message_id != null ? { channelMessageId: String(full.message_id) } : {}) },
        });
        const chatKey = conversationAgent ? conversationChatKey : buildWeixinChatKey(accountId, fromUserId);
        const dispatch = async () => {
          if (abortSignal?.aborted || epoch !== checkpointEpoch) return;
          // Fire onInbound before lane queueing: a user reply during a long-running
          // prompt would otherwise sit behind the in-flight turn on the normal
          // lane, delaying quota reset until the prior task finishes — defeating
          // the heads-up "reply to continue" UX.
          //
          // v1.4: also drop pending paginated-final chunks unless the inbound is
          // `/jx` (the only command that drains pending). Doing this here in the
          // monitor — alongside onInbound, before lane queueing — keeps the
          // policy consistent with onInbound's "reset window immediately" intent.
          if (fromUserId) {
            opts.onInbound?.(fromUserId);
            if (opts.dropPendingFinal) {
              if (inboundText.trim().toLowerCase() !== "/jx") {
                opts.dropPendingFinal(fromUserId);
              }
            }
          }

          // Bound durability and Stop must not wait for a typing-ticket RPC.
          const cachedConfig = !conversationAgent && fromUserId && shouldFetchTypingConfig(inboundText)
            ? await configManager.getForUser(fromUserId, full.context_token) : { typingTicket: "" };
          if (abortSignal?.aborted || epoch !== checkpointEpoch) return;
          const stopTurns = conversationAgent && /^(?:\/(?:stop|cancel|abort)|stop|abort|interrupt)$/i.test(inboundText.trim())
            ? [...(boundTurns.get(chatKey) ?? [])] : [];
          const controller = conversationAgent ? new AbortController() : undefined;
          const preparation = conversationAgent ? Promise.withResolvers<void>() : undefined;
          if (preparation) { preparations.push(preparation.promise); preparation.promise.catch(() => {}); }
          const turn = controller ? { controller, humanStop: new AbortController() } : undefined;
          const abortBound = () => controller?.abort();
          if (controller) {
            const turns = boundTurns.get(chatKey) ?? new Set<NonNullable<typeof turn>>();
            turns.add(turn!); boundTurns.set(chatKey, turns);
            abortSignal?.addEventListener("abort", abortBound, { once: true });
            if (abortSignal?.aborted) controller.abort();
          }
          // Capture the current Session at actual dispatch, after checkpoint and
          // typing setup, before it waits on a per-session execution lane. Slash
          // commands resolve their chat context when they execute.
          const boundAlias = conversationAgent || isSlash ? undefined : opts.peekCurrentSessionAlias?.(chatKey);
          // Serialize prompts per bound session; slash/unbound turns share the
          // chat-level lane.
          const sessionKey = boundAlias ?? "__chat__";
          // Foreground gate: this turn is foreground only while its bound session
          // is still the chat's current session at send time.
          const isForeground = boundAlias
            ? () => opts.peekCurrentSessionAlias?.(chatKey) === boundAlias
            : undefined;

          if (boundAlias) {
            opts.activeTurns?.markActive(chatKey, boundAlias);
          }

          const runPromise = (conversationAgent ? boundConversationExecutor : conversationExecutor).run(
            full.from_user_id ?? "",
            conversationAgent ? "control" : getWeixinMessageTurnLane(full),
            () => controller?.signal.aborted || abortSignal?.aborted || epoch !== checkpointEpoch ? Promise.resolve() : handleWeixinMessageTurn(full, {
                accountId,
                agent: conversationAgent ?? agent,
                ...(controller ? { abortSignal: controller.signal } : {}),
                ...(turn ? { humanStopSignal: turn.humanStop.signal } : {}),
                conversationBound: Boolean(conversationAgent),
                onConversationPrepared: () => preparation?.resolve(),
                onConversationStop: () => {
                  for (const other of stopTurns) { other.humanStop.abort(); other.controller.abort(); }
                },
                baseUrl,
                cdnBaseUrl,
                token,
                typingTicket: cachedConfig.typingTicket,
                log,
                errLog,
                ...(opts.onInbound ? { onInbound: opts.onInbound } : {}),
                ...(opts.reserveFinal ? { reserveFinal: opts.reserveFinal } : {}),
                ...(opts.finalRemaining ? { finalRemaining: opts.finalRemaining } : {}),
                ...(opts.enqueuePendingFinal
                  ? { enqueuePendingFinal: opts.enqueuePendingFinal }
                  : {}),
                ...(opts.hasPendingFinal ? { hasPendingFinal: opts.hasPendingFinal } : {}),
                ...(opts.drainPendingFinal ? { drainPendingFinal: opts.drainPendingFinal } : {}),
                ...(opts.prependPendingFinal
                  ? { prependPendingFinal: opts.prependPendingFinal }
                  : {}),
                ...(opts.mediaStore ? { mediaStore: opts.mediaStore } : {}),
                ...(opts.allowedMediaRoots ? { allowedMediaRoots: opts.allowedMediaRoots } : {}),
                ...(opts.perfTracer ? { perfTracer: opts.perfTracer } : {}),
                ...(boundAlias ? { boundSessionAlias: boundAlias } : {}),
                ...(isForeground ? { isForeground } : {}),
                ...(!conversationAgent && opts.setBackgroundResult
                  ? {
                      onBackgroundFinal: async (
                        alias: string,
                        text: string,
                        status: "done" | "error",
                      ) => {
                        await opts.setBackgroundResult!(chatKey, alias, {
                          text,
                          status,
                          finished_at: new Date().toISOString(),
                        });
                      },
                    }
                  : {}),
              }),
            sessionKey,
          );

          void runPromise.then(() => {
            // A skipped/aborted task that never prepared must not advance a cursor.
            preparation?.reject(new Error("bound message ended before preparation"));
          }, (error) => {
            if (isConversationIngressRejection(error)) preparation?.resolve();
            else preparation?.reject(error);
          });
          void runPromise
            .catch((err) => {
              errLog(`[weixin] message turn failed: ${String(err)}`);
            })
            .finally(() => {
              if (controller) {
                abortSignal?.removeEventListener("abort", abortBound);
                const turns = boundTurns.get(chatKey)!;
                turns.delete(turn!);
                if (turns.size === 0) boundTurns.delete(chatKey);
              }
              if (boundAlias) {
                opts.activeTurns?.markInactive(chatKey, boundAlias);
              }
            });
        };
        if (conversationAgent) await dispatch();
        else ordinary.push(dispatch);
      }
      if (abortSignal?.aborted) enumerated.reject(new Error("poll batch ended before dispatch completed"));
      else {
        if (nextBuf) getUpdatesBuf = nextBuf;
        enumerated.resolve();
      }
      pendingBatch = undefined;
    } catch (err) {
      pendingBatch?.reject(err);
      pendingBatch = undefined;
      if (abortSignal?.aborted) {
        weixinLog.info("weixin.monitor.stopped", "monitor stopped (aborted)", { accountId });
        return;
      }
      consecutiveFailures += 1;
      errLog(
        `[weixin] getUpdates error (${consecutiveFailures}/${MAX_CONSECUTIVE_FAILURES}): ${String(err)}`,
      );
      const delay = consecutiveFailures >= MAX_CONSECUTIVE_FAILURES ? backoffDelayMs : retryDelayMs;
      markWeixinReconnecting(accountId, "network_unreachable", Date.now() + delay);
      if (consecutiveFailures >= MAX_CONSECUTIVE_FAILURES) {
        consecutiveFailures = 0;
      }
      await sleep(delay, abortSignal);
    }
  }
  } finally {
    for (const id of touchedAccounts) deactivateWeixinAccount(id);
  }
  weixinLog.info("weixin.monitor.ended", "monitor ended", { accountId });
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(resolve, ms);
    signal?.addEventListener(
      "abort",
      () => {
        clearTimeout(t);
        reject(new Error("aborted"));
      },
      { once: true },
    );
  });
}

type FreshCredentials = {
  accountId: string;
  baseUrl: string;
  cdnBaseUrl: string;
  token: string;
};

/**
 * Poll the account credential store for a fresh token every 30 seconds.
 * Checks two paths:
 *   1. The original accountId got a new token on disk (re-login refreshed same account).
 *   2. A new accountId was registered with a valid token (fresh QR login).
 * Returns the fresh credentials when found, or null if abortSignal fires.
 */
async function pollForFreshCredentials(
  staleAccountId: string,
  staleToken: string | undefined,
  log: (msg: string) => void,
  abortSignal?: AbortSignal,
  pollIntervalMs = CREDENTIAL_RECOVERY_POLL_INTERVAL_MS,
): Promise<FreshCredentials | null> {
  let attempt = 0;
  while (!abortSignal?.aborted) {
    attempt += 1;

    // Priority 1: same accountId, fresh token on disk.
    const currentAccount = resolveWeixinAccount(staleAccountId);
    if (currentAccount.token && currentAccount.token !== staleToken) {
      log(`[weixin] credential recovery: fresh token detected for account=${staleAccountId}`);
      return {
        accountId: currentAccount.accountId,
        baseUrl: currentAccount.baseUrl,
        cdnBaseUrl: currentAccount.cdnBaseUrl,
        token: currentAccount.token,
      };
    }

    // Priority 2: a new accountId was registered with a valid token.
    const ids = listWeixinAccountIds();
    for (const id of ids) {
      if (id === staleAccountId) continue;
      const account = resolveWeixinAccount(id);
      if (account.configured && account.token) {
        log(`[weixin] credential recovery: new account detected, switching to account=${id}`);
        return {
          accountId: account.accountId,
          baseUrl: account.baseUrl,
          cdnBaseUrl: account.cdnBaseUrl,
          token: account.token,
        };
      }
    }

    if (attempt % 10 === 0) {
      log(`[weixin] credential recovery: still waiting for fresh credentials (checked ${attempt} times)`);
    }

    await sleep(pollIntervalMs, abortSignal);
  }
  return null;
}
