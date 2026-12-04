import { createHash, randomUUID } from "node:crypto";
import { basename } from "node:path";

import type { Interaction as RpcInteraction, RealtimeEvent } from "@ganglion/xacpx-relay-protocol";
import { Service } from "cordis";

import type { Agent, ChatRequest, ChatResponse } from "../channels/chat-agent";
import type { ChannelMediaAttachment } from "../channels/media-types";
import type { OutboundQuota } from "../channels/outbound-quota";
import type { ChannelStartInput, ChannelStopReason, MessageChannelRuntime } from "../channels/types";
import { createNoopAppLogger } from "../logging/app-logger";
import type { Context } from "./context";
import type { CommandResult } from "./commands-plugin";
import type { DbService } from "../threads/db";
import type { ThreadService } from "../threads/types";

declare module "cordis" {
  interface Context {
    channelBridge: ChannelBridge;
  }
}

export interface ChannelOutbound {
  type: "text" | "interaction";
  threadId: string;
  text: string;
  turnId?: string;
  interactionId?: string;
}

export interface ChannelBridgeChannel {
  id: string;
  accountId?: string;
  send?(chatKey: string, message: ChannelOutbound): Promise<void> | void;
  /** Observe every outbound thread/interaction envelope for a structured channel. */
  onEvent?(event: RealtimeEvent): void;
  outboundQuota?(chatKey: string): OutboundQuota | undefined;
}

export type BridgeRuntime = Pick<MessageChannelRuntime, "id" | "start"> & {
  accountId?: string;
  stop?(reason?: ChannelStopReason): Promise<void> | void;
  outboundQuota?(chatKey: string): OutboundQuota | undefined;
};

export interface ChannelBridgeOptions {
  instanceId: string;
  workspace: { id: string; name: string; cwd: string };
  agent?: string;
  driver?: string;
  logger?: ReturnType<typeof createNoopAppLogger>;
  turnTimeoutMs?: number;
  maxTextChars?: number;
  channels?: readonly ChannelBridgeChannel[];
  runtimes?: readonly BridgeRuntime[];
}

interface Waiter {
  turnId?: string;
  reply?: (text: string) => Promise<void>;
  streamed: boolean;
  delivery: Promise<void>;
  resolve?: (result: { status: string; text?: string }) => void;
  settled?: { status: string; text?: string };
}

const BINDINGS = `CREATE TABLE IF NOT EXISTS channel_threads (
  channel_id TEXT NOT NULL,
  account_id TEXT NOT NULL,
  chat_key TEXT NOT NULL,
  thread_id TEXT NOT NULL,
  PRIMARY KEY (channel_id, account_id, chat_key)
);
CREATE TABLE IF NOT EXISTS channel_command_receipts (
  request_id TEXT PRIMARY KEY,
  result_json TEXT NOT NULL
)`;

function record(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown> : {};
}

/** Split long replies at a visible boundary without breaking a surrogate pair. */
export function splitChannelText(text: string, maxChars: number): string[] {
  const chunks: string[] = [];
  const limit = Math.max(2, maxChars);
  let rest = text;
  while (rest.length > limit) {
    let cut = rest.lastIndexOf("\n", limit);
    if (cut < limit / 2) cut = rest.lastIndexOf(" ", limit);
    if (cut < limit / 2) cut = limit;
    if (/[\uD800-\uDBFF]/.test(rest[cut - 1] ?? "")) cut = Math.max(2, cut - 1);
    chunks.push(rest.slice(0, cut).trimEnd());
    rest = rest.slice(cut).replace(/^\s+/, "");
  }
  if (rest.length > 0) chunks.push(rest);
  return chunks;
}

/**
 * `ctx.channels` connects legacy channel runtimes to durable threads: inbound
 * Agent.chat becomes turns.send, streamed text goes back through reply, and
 * interactions are surfaced to the channel that owns the thread.
 */
export class ChannelBridge extends Service {
  static inject = ["db", "rpc", "threads", "commands"] as const;

  private readonly db: DbService;
  private readonly threads: ThreadService;
  private readonly targets = new Map<string, ChannelBridgeChannel>();
  private readonly runtimes = new Map<string, { runtime: BridgeRuntime; controller: AbortController }>();
  private readonly byThread = new Map<string, { channel: ChannelBridgeChannel; chatKey: string }>();
  private readonly sessions = new Map<string, Waiter>();
  private readonly lanes = new Map<string, Promise<void>>();
  private stopped = false;

  constructor(private readonly kernel: Context, private readonly options: ChannelBridgeOptions) {
    super(kernel, "channelBridge");
    const plugin = kernel.threads as unknown as { core: ThreadService };
    this.threads = plugin.core;
    this.db = kernel.db as unknown as DbService;
    this.db.transaction((session) => session.exec(BINDINGS), "immediate");

    kernel.on("thread.event", (event) => this.onThreadEvent(event));
    kernel.on("interaction.updated", (interaction) => this.onInteraction(interaction));
    kernel.on("thread/after-turn", (event) => this.onAfterTurn(event));
    kernel.effect(() => () => this.stop(), "channel-bridge");
  }

  async start(): Promise<void> {
    for (const channel of this.options.channels ?? []) this.addTarget(channel);
    for (const runtime of this.options.runtimes ?? []) await this.attachRuntime(runtime);
  }

  /** Expose the legacy Agent seam to one already-started channel runtime. */
  agentFor(channelId: string): Agent {
    const channel = this.targets.get(channelId);
    if (!channel) throw new Error(`channel is not attached: ${channelId}`);
    return {
      chat: (request) => this.chat(channel, request),
      isKnownCommand: (text) => text.trim().startsWith("/") || this.kernel.commands.isKnownCommand(text),
    };
  }

  async attachRuntime(runtime: BridgeRuntime): Promise<void> {
    if (this.stopped) throw new Error("channel bridge is stopped");
    const target: ChannelBridgeChannel = {
      id: runtime.id,
      ...(runtime.accountId ? { accountId: runtime.accountId } : {}),
      ...(runtime.outboundQuota ? { outboundQuota: (chatKey) => runtime.outboundQuota!(chatKey) } : {}),
    };
    this.addTarget(target);
    const controller = new AbortController();
    this.runtimes.set(runtime.id, { runtime, controller });
    try {
      await runtime.start({
        agent: this.agentFor(runtime.id),
        abortSignal: controller.signal,
        logger: this.options.logger ?? createNoopAppLogger(),
      } satisfies ChannelStartInput);
    } catch (error) {
      this.runtimes.delete(runtime.id);
      controller.abort();
      throw error;
    }
  }

  async chat(channel: ChannelBridgeChannel, request: ChatRequest): Promise<ChatResponse> {
    if (this.stopped) throw new Error("channel bridge is stopped");
    const key = `${channel.id}\0${request.accountId}\0${request.conversationId}`;
    const previous = this.lanes.get(key) ?? Promise.resolve();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const tail = previous.then(() => gate);
    this.lanes.set(key, tail);
    await previous;
    try {
      return await this.chatBound(channel, request);
    } finally {
      release();
      if (this.lanes.get(key) === tail) this.lanes.delete(key);
    }
  }

  private async chatBound(channel: ChannelBridgeChannel, request: ChatRequest): Promise<ChatResponse> {
    const chatKey = request.conversationId;
    const accountId = request.accountId;
    const quota = channel.outboundQuota?.(chatKey);
    quota?.onInbound(chatKey);
    const messageId = request.metadata?.channelMessageId;
    const requestId = messageId
      ? createHash("sha256").update([channel.id, accountId, chatKey, messageId].join("\0")).digest("hex")
      : randomUUID();
    if (messageId) {
      const cached = this.commandReceipt(requestId);
      if (cached) {
        if (cached.threadId && !this.boundThread(channel.id, accountId, chatKey)) {
          this.bindThread(channel.id, accountId, chatKey, cached.threadId, channel);
        }
        return this.commandReply(cached, request);
      }
    }
    const command = await this.kernel.commands.execute(request.text, {
      instanceId: this.options.instanceId,
      threadId: this.boundThread(channel.id, accountId, chatKey),
      workspace: this.options.workspace.name,
      channelId: channel.id,
      accountId,
      chatKey,
      agent: this.options.agent ?? "codex",
      ...(request.metadata?.senderId ? { senderId: request.metadata.senderId } : {}),
      bindThread: (threadId) => this.bindThread(channel.id, accountId, chatKey, threadId, channel),
    });
    if (command) {
      if (messageId) this.rememberCommand(requestId, command);
      if (command.threadId) this.bindThread(channel.id, accountId, chatKey, command.threadId, channel);
      return this.commandReply(command, request);
    }

    const threadId = this.binding(channel, accountId, chatKey, request.text, request.metadata?.chatType === "group");

    const waiter: Waiter = {
      ...(request.reply ? { reply: request.reply } : {}),
      streamed: false,
      delivery: Promise.resolve(),
    };
    this.sessions.set(threadId, waiter);
    this.byThread.set(threadId, { channel, chatKey });

    try {
      const sent = await this.kernel.rpc.dispatch("turns.send", {
        instanceId: this.options.instanceId,
        threadId,
        text: request.text,
        requestId,
        ...(this.attachments(request.media).length > 0 ? { attachments: this.attachments(request.media) } : {}),
      }) as { turn: { id: string } };
      waiter.turnId = sent.turn.id;
      const replayed = this.replayResult(sent.turn.id);
      if (replayed) {
        await waiter.delivery;
        return replayed.status === "completed" && replayed.text && !waiter.streamed
          ? { text: replayed.text } : { silent: true };
      }

      const result = await this.wait(waiter, threadId);
      await waiter.delivery;
      if (result.status !== "completed") return { silent: true };
      if (waiter.streamed || !result.text) return { silent: true };
      return { text: result.text };
    } finally {
      if (this.sessions.get(threadId) === waiter) this.sessions.delete(threadId);
    }
  }

  async stop(): Promise<void> {
    if (this.stopped) return;
    this.stopped = true;
    for (const waiter of this.sessions.values()) waiter.resolve?.({ status: "cancelled" });
    this.sessions.clear();
    for (const { runtime, controller } of this.runtimes.values()) {
      controller.abort();
      try {
        await runtime.stop?.("shutdown");
      } catch {
        // Channel teardown is best-effort; one bad plugin must not block kernel stop.
      }
    }
    this.runtimes.clear();
  }

  private async commandReply(result: CommandResult, request: ChatRequest): Promise<ChatResponse> {
    if (result.silent) return { silent: true };
    const chunks = splitChannelText(result.text, Math.max(1, this.options.maxTextChars ?? 3_500));
    if (request.reply) {
      for (const chunk of chunks) await request.reply(chunk);
      return { silent: true };
    }
    return { text: result.text };
  }

  private wait(waiter: Waiter, threadId: string): Promise<{ status: string; text?: string }> {
    if (waiter.settled) return Promise.resolve(waiter.settled);
    const timeoutMs = this.options.turnTimeoutMs ?? 120_000;
    return new Promise((resolve, reject) => {
      waiter.resolve = resolve;
      const timer = setTimeout(() => {
        if (waiter.turnId) {
          void this.kernel.rpc.dispatch("turns.cancel", {
            instanceId: this.options.instanceId, threadId, runId: waiter.turnId,
          }).catch(() => {});
        }
        reject(new Error("channel turn timed out"));
      }, timeoutMs);
      timer.unref?.();
      const settle = waiter.resolve;
      waiter.resolve = (result) => { clearTimeout(timer); settle(result); };
    });
  }

  private onAfterTurn(event: { threadId: string; turnId: string; status: string; text?: string }): void {
    const waiter = this.sessions.get(event.threadId);
    if (waiter && (!waiter.turnId || waiter.turnId === event.turnId)) {
      waiter.turnId = event.turnId;
      const result = { status: event.status, ...(event.text ? { text: event.text } : {}) };
      if (waiter.resolve) waiter.resolve(result); else waiter.settled = result;
      return;
    }
    const target = this.targetForThread(event.threadId);
    if (target && event.text && event.status === "completed") {
      void this.sendText(target.channel, target.chatKey, event.threadId, event.text)
        .catch((error) => this.kernel.logger.debug(error));
    }
  }

  private replayResult(turnId: string): { status: string; text?: string } | undefined {
    const row = this.db.transaction((session) => session.get<{ status: string; result_json: string | null }>(
      `SELECT t.status, a.result_json FROM turns t
       LEFT JOIN work_items w ON w.turn_id = t.id LEFT JOIN attempts a ON a.work_item_id = w.id
       WHERE t.id = ? ORDER BY a.created_at DESC LIMIT 1`, [turnId],
    ), "deferred");
    if (!row || !["completed", "failed", "cancelled"].includes(row.status)) return undefined;
    const result = record(record(JSON.parse(row.result_json ?? "{}")).result);
    return { status: row.status, ...(typeof result.text === "string" ? { text: result.text } : {}) };
  }

  private onThreadEvent(event: RealtimeEvent): void {
    if (event.type !== "thread.event") return;
    const target = this.targetForThread(event.threadId);
    target?.channel.onEvent?.(event);
    const stream = record(record(event.event.payload).stream);
    const waiter = this.sessions.get(event.threadId);
    if (!waiter?.reply) return;
    if (waiter.turnId && waiter.turnId !== event.event.turnId) return;
    if (stream.type !== "text_delta" || stream.stream === "thought" || typeof stream.text !== "string") return;
    if (stream.text.length === 0) return;
    const text = stream.text;
    waiter.delivery = waiter.delivery
      .then(async () => { await waiter.reply!(text); waiter.streamed = true; })
      .catch((error) => this.kernel.logger.debug(error));
  }

  private onInteraction(interaction: RpcInteraction): void {
    const target = this.targetForThread(interaction.threadId);
    if (!target) return;
    target.channel.onEvent?.({ type: "interaction.updated", interaction });
    if (interaction.status === "open") {
      void Promise.resolve(target.channel.send?.(target.chatKey, {
        type: "interaction",
        threadId: interaction.threadId,
        text: interaction.prompt,
        interactionId: interaction.id,
        ...(interaction.turnId ? { turnId: interaction.turnId } : {}),
      })).catch((error) => this.kernel.logger.debug(error));
    }
  }

  private async sendText(
    channel: ChannelBridgeChannel,
    chatKey: string,
    threadId: string,
    text: string,
  ): Promise<void> {
    if (!channel.send) return;
    const chunks = splitChannelText(text, Math.max(1, this.options.maxTextChars ?? 3_500));
    const quota = channel.outboundQuota?.(chatKey);
    for (let index = 0; index < chunks.length; index += 1) {
      if (quota && !quota.reserveFinal(chatKey)) {
        quota.enqueuePendingFinal(chatKey, chunks.slice(index).map((chunk, offset) => ({
          text: chunk, seq: index + offset + 1, total: chunks.length,
        })));
        return;
      }
      await channel.send(chatKey, { type: "text", threadId, text: chunks[index]! });
    }
  }

  private addTarget(channel: ChannelBridgeChannel): void {
    const current = this.targets.get(channel.id);
    this.targets.set(channel.id, current ? { ...current, ...channel } : channel);
  }

  private targetForThread(threadId: string): { channel: ChannelBridgeChannel; chatKey: string } | undefined {
    const cached = this.byThread.get(threadId);
    if (cached) return cached;
    const row = this.db.transaction((session) => session.get<{
      channel_id: string;
      account_id: string;
      chat_key: string;
    }>("SELECT channel_id, account_id, chat_key FROM channel_threads WHERE thread_id = ?", [threadId]), "deferred");
    if (!row) return undefined;
    const channel = this.targets.get(row.channel_id);
    if (!channel) return undefined;
    const value = { channel, chatKey: row.chat_key };
    this.byThread.set(threadId, value);
    return value;
  }

  private commandReceipt(requestId: string): CommandResult | undefined {
    const row = this.db.transaction((session) => session.get<{ result_json: string }>(
      "SELECT result_json FROM channel_command_receipts WHERE request_id = ?", [requestId],
    ), "deferred");
    return row ? JSON.parse(row.result_json) as CommandResult : undefined;
  }

  private rememberCommand(requestId: string, result: CommandResult): void {
    this.db.transaction((session) => session.run(
      "INSERT OR REPLACE INTO channel_command_receipts (request_id, result_json) VALUES (?, ?)",
      [requestId, JSON.stringify(result)],
    ), "immediate");
  }

  private bindThread(
    channelId: string,
    accountId: string,
    chatKey: string,
    threadId: string,
    channel?: ChannelBridgeChannel,
  ): void {
    this.db.transaction((session) => session.run(
      `INSERT INTO channel_threads (channel_id, account_id, chat_key, thread_id) VALUES (?, ?, ?, ?)
       ON CONFLICT(channel_id, account_id, chat_key) DO UPDATE SET thread_id = excluded.thread_id`,
      [channelId, accountId, chatKey, threadId],
    ), "immediate");
    const target = channel ?? this.targets.get(channelId);
    if (target) this.byThread.set(threadId, { channel: target, chatKey });
  }

  private boundThread(channelId: string, accountId: string, chatKey: string): string | undefined {
    const threadId = this.db.transaction((session) => session.get<{ thread_id: string }>(
      "SELECT thread_id FROM channel_threads WHERE channel_id = ? AND account_id = ? AND chat_key = ?",
      [channelId, accountId, chatKey],
    )?.thread_id, "deferred");
    if (!threadId) return undefined;
    try {
      const current = this.threads.getThread(threadId);
      if (current.archived) return undefined;
      return threadId;
    } catch {
      return undefined;
    }
  }

  private binding(
    channel: ChannelBridgeChannel,
    accountId: string,
    chatKey: string,
    text: string,
    group: boolean,
  ): string {
    const existing = this.db.transaction((session) => session.get<{ thread_id: string }>(
      "SELECT thread_id FROM channel_threads WHERE channel_id = ? AND account_id = ? AND chat_key = ?",
      [channel.id, accountId, chatKey],
    ), "deferred");
    if (existing) {
      try {
        const current = this.threads.getThread(existing.thread_id);
        if (current.archived) throw new Error("thread is archived");
        const memberId = this.db.transaction((session) => session.get<{ id: string }>(
          `SELECT m.id FROM members m JOIN profiles p ON p.id = m.profile_id
           WHERE m.thread_id = ? AND m.enabled = 1 ORDER BY CASE m.role WHEN 'lead' THEN 0 ELSE 1 END, m.id LIMIT 1`,
          [existing.thread_id],
        )?.id, "deferred");
        if (memberId) return existing.thread_id;
      } catch {
        // The bound thread was deleted; create a fresh one below.
      }
    }

    const workspaceId = this.ensureWorkspace();
    const thread = this.threads.createThread({
      kind: group ? "group" : "direct",
      title: (text.trim() || `${channel.id} ${chatKey}`).slice(0, 120),
      workspaceId,
      policy: {
        instanceId: this.options.instanceId,
        settings: { channel: { id: channel.id, accountId, chatKey } },
      },
    });
    const profileId = `channel:${channel.id}:${accountId}`;
    const profile = this.db.transaction((session) => session.get<{ id: string }>(
      "SELECT id FROM profiles WHERE id = ?", [profileId],
    ), "deferred") ?? this.threads.createProfile({
      id: profileId,
      name: channel.id,
      agent: this.options.agent ?? "codex",
      driver: this.options.driver ?? "codex",
      workspaceId,
    });
    this.threads.addMember({ threadId: thread.id, profileId: profile.id, role: "lead" });
    this.bindThread(channel.id, accountId, chatKey, thread.id, channel);
    return thread.id;
  }

  private ensureWorkspace(): string {
    const existing = this.db.transaction((session) => session.get<{ id: string }>(
      "SELECT id FROM workspaces WHERE id = ?", [this.options.workspace.id],
    ), "deferred");
    if (!existing) {
      this.threads.createWorkspace({
        id: this.options.workspace.id,
        name: this.options.workspace.name,
        path: this.options.workspace.cwd,
        kind: "registered",
        executionInstanceId: this.options.instanceId,
      });
    }
    return this.options.workspace.id;
  }

  private attachments(media: ChatRequest["media"]): Array<{
    id: string; filename: string; mimeType: string; size: number;
    kind: "image" | "file" | "audio" | "video"; filePath: string;
  }> {
    const values = media === undefined ? [] : Array.isArray(media) ? media : [media];
    return values.slice(0, 20).flatMap((value: ChannelMediaAttachment) => {
      if (!value.filePath) return [];
      return [{
        id: value.source.messageId,
        filename: value.fileName ?? basename(value.filePath),
        mimeType: value.mimeType,
        size: value.sizeBytes,
        kind: value.kind,
        filePath: value.filePath,
      }];
    });
  }
}
