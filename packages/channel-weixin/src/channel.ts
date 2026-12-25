import type {
  MessageChannelRuntime,
  ChannelStartInput,
  ChannelStopReason,
  CoordinatorMessageInput,
  OutboundQuota,
  OrchestrationDeliveryCallbacks,
  ConsumerLock,
  ConsumerLockOptions,
  ScheduledChannelMessageInput,
  AppLogger,
  OrchestrationTaskRecord,
  ChatAgent,
} from "xacpx/plugin-api";
import { t, setChannelLocale } from "./i18n/index.js";
import type { RuntimeMediaStore } from "./media-store.js";
import { QuotaManager } from "./weixin/messaging/quota-manager.js";
import { setWeixinLog } from "./weixin/util/weixin-log.js";
import {
  login as weixinLogin,
  logout as weixinLogout,
  isLoggedIn as weixinIsLoggedIn,
  start as weixinStart,
  listWeixinAccountIds,
  resolveWeixinAccount,
  sendMessageWeixin,
} from "./weixin/index.js";
import { getContextToken, normalizeWeixinUserIdFromChatKey } from "./weixin/messaging/inbound.js";
import { deliverOrchestrationTaskNotice } from "./weixin/messaging/deliver-orchestration-task-notice.js";
import { deliverOrchestrationTaskProgress } from "./weixin/messaging/deliver-orchestration-task-progress.js";
import { deliverCoordinatorMessage } from "./weixin/messaging/deliver-coordinator-message.js";
import { executeScheduledTurn } from "./weixin/messaging/scheduled-turn.js";
import { createWeixinConsumerLock } from "./weixin/monitor/consumer-lock.js";
import { isLocalWeixinSlashCommand } from "./weixin/messaging/slash-commands.js";
import {
  clearAllWeixinStatus,
  getWeixinStatusFact,
  type WeixinStatusFact,
} from "./weixin/runtime-status.js";

export class WeixinChannel implements MessageChannelRuntime {
  readonly id = "weixin";
  // WeChat renders markdown tables poorly; native session lists use cards here.
  readonly nativeSessionListFormat: "cards" | "table" = "cards";

  private agent: ChatAgent | null = null;
  private quota: OutboundQuota | null = null;
  private logger: AppLogger | null = null;
  private markDelivered: OrchestrationDeliveryCallbacks["markTaskNoticeDelivered"] | null = null;
  private markFailed: OrchestrationDeliveryCallbacks["markTaskNoticeFailed"] | null = null;
  private mediaStore: RuntimeMediaStore | null;
  private allowedMediaRoots: string[];
  private lifecycle: AbortController | undefined;

  constructor(mediaStore?: RuntimeMediaStore, allowedMediaRoots?: string[]) {
    this.mediaStore = mediaStore ?? null;
    this.allowedMediaRoots = allowedMediaRoots ?? [];
  }

  isLoggedIn(): boolean {
    return weixinIsLoggedIn();
  }

  getStatusFact(accountId: string | null): WeixinStatusFact | undefined {
    return getWeixinStatusFact(accountId);
  }

  outboundQuota(_chatKey: string): OutboundQuota | undefined {
    return this.quota ?? undefined;
  }

  isLocalSlashCommand(text: string): boolean {
    return isLocalWeixinSlashCommand(text);
  }

  async login(): Promise<string> {
    return weixinLogin();
  }

  logout(): void {
    this.stop("logout");
    clearAllWeixinStatus();
    weixinLogout();
  }

  /**
   * Non-destructive shutdown. Abort this start's local monitor and
   * drop runtime references, even when the daemon remains alive. This
   * MUST NOT touch the credential files on disk (a graceful daemon stop or
   * restart must not force a QR re-login). Destructive credential removal
   * happens only through logout() (the explicit `xacpx channel logout weixin` CLI path).
   */
  stop(_reason?: ChannelStopReason): void {
    this.lifecycle?.abort();
    clearAllWeixinStatus();
    this.lifecycle = undefined;
    this.agent = null;
    this.quota = null;
    this.logger = null;
    this.markDelivered = null;
    this.markFailed = null;
  }

  createConsumerLock(options?: ConsumerLockOptions): ConsumerLock {
    return createWeixinConsumerLock({
      ...(options?.lockFilePath ? { lockFilePath: options.lockFilePath } : {}),
      ...(options?.onDiagnostic ? { onDiagnostic: options.onDiagnostic } : {}),
    });
  }

  configureOrchestration(callbacks: OrchestrationDeliveryCallbacks): void {
    this.markDelivered = callbacks.markTaskNoticeDelivered;
    this.markFailed = callbacks.markTaskNoticeFailed;
  }

  async start(input: ChannelStartInput): Promise<void> {
    if (input.locale) setChannelLocale(input.locale);
    this.lifecycle?.abort();
    clearAllWeixinStatus();
    const lifecycle = new AbortController();
    this.lifecycle = lifecycle;
    const abortSignal = AbortSignal.any([lifecycle.signal, input.abortSignal]);
    this.agent = input.agent;
    this.logger = input.logger;
    setWeixinLog(input.logger);
    this.quota = new QuotaManager(
      {
        onInbound: (chatKey) => {
          void input.logger.info("weixin.quota.inbound_reset", "inbound message reset quota window", { chatKey });
        },
        onMidReserved: (chatKey, snap) => {
          void input.logger.info("weixin.quota.mid_reserved", "mid-segment quota reserved", { chatKey, mid_used: snap.midUsed, remaining: snap.remaining });
        },
        onMidRejected: (chatKey, snap) => {
          void input.logger.info("weixin.quota.mid_rejected", "mid-segment quota exhausted; segment dropped/deferred", { chatKey, mid_used: snap.midUsed, remaining: snap.remaining });
        },
        onFinalReserved: (chatKey, snap) => {
          void input.logger.info("weixin.quota.final_reserved", "final-tier quota reserved", { chatKey, mid_used: snap.midUsed, final_used: snap.finalUsed, remaining: snap.remaining });
        },
        onFinalRejected: (chatKey, snap) => {
          void input.logger.error("weixin.quota.final_rejected", "final-tier quota exhausted; final message dropped", { chatKey, mid_used: snap.midUsed, final_used: snap.finalUsed });
        },
      },
      (key) => key.startsWith("weixin:") ? normalizeWeixinUserIdFromChatKey(key) : key,
    );

    if (!this.isLoggedIn()) {
      // IM-012 (B3a): start() must never launch interactive QR pairing — in a
      // non-interactive daemon it blocks forever waiting for a scan. Fail
      // this channel fast with the explicit CLI remedy; the registry records
      // the start failure per channel and sibling channels keep running.
      // Pairing stays available only through `xacpx channel login weixin`
      // (login() below), never implicitly from daemon startup.
      throw new Error(t().misc.weixinNoCredentials);
    }
    if (abortSignal.aborted) return;

    const sessions = input.sessions;

    await weixinStart(input.agent, {
      ...(input.routeConversation ? { routeConversation: input.routeConversation } : {}),
      abortSignal,
      ...(this.mediaStore ? { mediaStore: this.mediaStore } : {}),
      ...(this.allowedMediaRoots.length > 0 ? { allowedMediaRoots: this.allowedMediaRoots } : {}),
      onInbound: (chatKey) => this.quota!.onInbound(chatKey),
      reserveFinal: (chatKey) => this.quota!.reserveFinal(chatKey),
      finalRemaining: (chatKey) => this.quota!.finalRemaining(chatKey),
      hasPendingFinal: (chatKey) => this.quota!.hasPendingFinal(chatKey),
      drainPendingFinal: (chatKey, available) =>
        this.quota!.drainPendingFinalUpToBudget(chatKey, available),
      prependPendingFinal: (chatKey, chunks) =>
        this.quota!.prependPendingFinal(chatKey, chunks),
      enqueuePendingFinal: (chatKey, chunks) =>
        this.quota!.enqueuePendingFinal(chatKey, chunks),
      dropPendingFinal: (chatKey) => this.quota!.clearPendingFinal(chatKey),
      ...(input.perfTracer ? { perfTracer: input.perfTracer } : {}),
      // Dispatch-time session binding: read the chat's current alias synchronously
      // and persist background turn results for later replay.
      ...(sessions
        ? {
            peekCurrentSessionAlias: (chatKey: string) =>
              sessions.peekCurrentSessionAlias(chatKey),
            setBackgroundResult: (chatKey, alias, result) =>
              sessions.setBackgroundResult(chatKey, alias, result),
          }
        : {}),
      ...(input.activeTurns ? { activeTurns: input.activeTurns } : {}),
    });
  }

  async notifyTaskCompletion(task: OrchestrationTaskRecord): Promise<void> {
    if (!this.quota || !this.logger) {
      throw new Error("WeixinChannel.start() must be called before orchestration delivery");
    }
    await deliverOrchestrationTaskNotice(task, {
      listAccountIds: () => listWeixinAccountIds(),
      resolveAccount: (accountId) => resolveWeixinAccount(accountId),
      getContextToken: (accountId, userId) => getContextToken(accountId, userId),
      markDelivered: this.markDelivered ?? (async () => {}),
      markFailed: this.markFailed ?? (async () => {}),
      reserveFinal: (chatKey) => this.quota!.reserveFinal(chatKey),
      logger: this.logger,
    });
  }

  async notifyTaskProgress(task: OrchestrationTaskRecord, text: string): Promise<void> {
    if (!this.quota || !this.logger) {
      throw new Error("WeixinChannel.start() must be called before orchestration delivery");
    }
    await deliverOrchestrationTaskProgress(task, text, {
      listAccountIds: () => listWeixinAccountIds(),
      resolveAccount: (accountId) => resolveWeixinAccount(accountId),
      getContextToken: (accountId, userId) => getContextToken(accountId, userId),
      reserveMidSegment: (chatKey) => this.quota!.reserveMidSegment(chatKey),
      logger: this.logger,
    });
  }

  async sendCoordinatorMessage(input: CoordinatorMessageInput): Promise<void> {
    if (!this.quota || !this.logger) {
      throw new Error("WeixinChannel.start() must be called before orchestration delivery");
    }
    await deliverCoordinatorMessage(input, {
      listAccountIds: () => listWeixinAccountIds(),
      resolveAccount: (accountId) => resolveWeixinAccount(accountId),
      getContextToken: (accountId, userId) => getContextToken(accountId, userId),
      sendMessage: sendMessageWeixin,
      reserveMidSegment: (chatKey) => this.quota!.reserveMidSegment(chatKey),
      logger: this.logger,
    });
  }

  async sendScheduledMessage(input: ScheduledChannelMessageInput): Promise<void> {
    if (!this.agent || !this.quota || !this.logger) {
      throw new Error("WeixinChannel.start() must be called before scheduled message delivery");
    }
    await executeScheduledTurn(input, {
      agent: this.agent,
      listAccountIds: () => listWeixinAccountIds(),
      resolveAccount: (accountId) => resolveWeixinAccount(accountId),
      getContextToken: (accountId, userId) => getContextToken(accountId, userId),
      reserveMidSegment: (chatKey) => this.quota!.reserveMidSegment(chatKey),
      reserveFinal: (chatKey) => this.quota!.reserveFinal(chatKey),
      finalRemaining: (chatKey) => this.quota!.finalRemaining(chatKey),
      enqueuePendingFinal: (chatKey, chunks) => this.quota!.enqueuePendingFinal(chatKey, chunks),
      sendMessage: sendMessageWeixin,
      logger: this.logger,
    });
  }
}
