import { randomUUID } from "node:crypto";
import { isAbsolute, resolve as resolvePath } from "node:path";
import type { EngineCompactOptions, EngineCompactResult, EnginePromptInput, EngineSessionInput, ThreadPermissionModeId } from "../../bridge/engine/runtime-engine-contract";
import { rememberAgentCommands } from "../../kernel/agent-command-cache";
import { validateTurnAttachmentPaths } from "../attachment-guard";
import { getAgentTemplate } from "../../config/agent-templates";
import { resolveConfiguredAgentLaunch } from "../../config/resolve-agent-command";
import type { AppConfig } from "../../config/types";
import type { AgentCommand } from "../../transport/types";
import type { Context } from "../../kernel/context";
import type { KernelExtensionRegistry } from "../../kernel/extensions";
import type { DbService } from "../db";
import { aggregateTurnStatus, assertTurnTransition, isTurnTerminal } from "../transitions";
import type { Attempt, Claim, TeamProvider, Thread, ThreadService, Turn, WorkItem, ThreadWorkItemSettledEvent } from "../types";
import { emitInteractionUpdated, emitThreadEvent, threadEventWasEmitted } from "./realtime";
import { appendEvent, attempt, eventsAfterSeq, memberProfile, messagePayload, recordValue, threadOfTurn, turn, workspace } from "./store";
import { isTeamMemberThread } from "../team-membership";
import { applyTeamRolePermission, READ_ONLY_PERMISSION } from "../../kernel/team/team-roles";
import { toRpcEvent, toRpcInteraction, type InteractionPayload, type OfferedPermissionOutcome } from "./protocol";
import { RemoteExecutionRouter } from "../../remote-agent/remote-execution-router";
import type { RemoteSessionTransport } from "../../remote-agent/remote-agent-contract";
import { evaluateRemotePermission, type RemotePermissionPolicyConfig } from "../../remote-agent/remote-interaction-authority";
import { buildInteractionElicitationRequest, isAgentInteractionQuestion, readInteractionOfferedOptions, readInteractionQuestionText } from "../../bridge/engine/runtime/agent-interaction-question";
import type { RuntimePermissionInteractionRequest } from "../../permissions/permission-types";
import { deriveRequesterAuthority } from "../../bridge/engine/runtime/auto-review-intent";
import type { ResolvedSession, SessionTransport } from "../../transport/types";
import {
  botBindingIdForThread,
  defaultClaudePluginsResolver,
  isReadOnlyClaudeResolution,
  type ClaudePluginsResolver,
} from "./claude-plugins-wiring";
const PERMISSION_OUTCOMES = ["allow_once", "allow_always", "reject_once", "reject_always", "cancel"] as const;
const OFFERED_PERMISSION_KINDS = ["allow_once", "allow_always", "reject_once", "reject_always"] as const;

/** The offered decisions the runtime reported. Only an explicit array reports
 *  an offer; a payload without it knows nothing, and must never be read as
 *  "this request offers nothing". */
function offeredPermissionKinds(value: unknown): OfferedPermissionOutcome[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return OFFERED_PERMISSION_KINDS.filter((kind) => value.includes(kind));
}
export type { ThreadPermissionModeId } from "../../bridge/engine/runtime-engine-contract";

/** Map a per-thread UI permission mode onto xacpx's native permission resolver tuple. */
export function resolveThreadPermissionOverride(
  settings: Record<string, unknown> | undefined,
): Pick<EngineSessionInput, "permissionMode" | "permissionPolicy" | "threadPermissionMode"> | undefined {
  const mode = settings?.permissionMode;
  if (mode === "default") return { permissionMode: "approve-reads" };
  if (mode === "acceptEdits") {
    return {
      permissionMode: "approve-reads",
      permissionPolicy: { autoApprove: ["read", "search", "edit", "write"] },
    };
  }
  if (mode === "plan") return READ_ONLY_PERMISSION;
  if (mode === "auto") return { permissionMode: "approve-reads", threadPermissionMode: "auto" };
  if (mode === "bypassPermissions") return { permissionMode: "approve-all" };
  return undefined;
}
function permissionOutcome(answer: unknown): typeof PERMISSION_OUTCOMES[number] {
  if (typeof answer === "string") {
    return PERMISSION_OUTCOMES.includes(answer as never) ? answer as typeof PERMISSION_OUTCOMES[number] : "reject_once";
  }
  const value = recordValue(answer);
  if (PERMISSION_OUTCOMES.includes(value.outcome as never)) return value.outcome as typeof PERMISSION_OUTCOMES[number];
  return value.action === "cancel" ? "cancel" : "reject_once";
}
function selectedOptionId(answer: unknown): string | undefined {
  if (typeof answer === "string" && answer.length > 0) return answer;
  const value = recordValue(answer);
  if (value.action === "decline" || value.action === "cancel") return undefined;
  if (typeof value.answer === "string" && value.answer.length > 0) return value.answer;
  const content = recordValue(value.content);
  if (typeof content.answer === "string" && content.answer.length > 0) return content.answer;
  if (typeof content.value === "string" && content.value.length > 0) return content.value;
  return undefined;
}
function elicitationDecision(answer: unknown): { action: "accept"; content?: Record<string, unknown> | null } | { action: "decline" } | { action: "cancel" } {
  if (typeof answer === "string") return { action: "accept", content: { value: answer } };
  const value = recordValue(answer);
  if (value.action === "decline" || value.action === "cancel") return { action: value.action };
  if (value.action === "accept") return { action: "accept", content: recordValue(value.content) };
  if (typeof answer === "object" && answer !== null) return { action: "accept", content: value };
  return { action: "cancel" };
}
/** Only a single plain string field can be rendered by the existing question UI. */
function singleStringFormField(value: unknown): { key: string; message: string } | undefined {
  const request = recordValue(value);
  if (request.mode !== "form") return undefined;
  const schema = recordValue(request.requestedSchema);
  if (schema.type !== "object") return undefined;
  const properties = recordValue(schema.properties);
  const keys = Object.keys(properties);
  if (keys.length !== 1) return undefined;
  const key = keys[0]!;
  const field = recordValue(properties[key]);
  if (field.type !== "string" || field.oneOf !== undefined || field.enum !== undefined) return undefined;
  const message = typeof request.message === "string" && request.message.trim().length > 0
    ? request.message.trim()
    : "Agent requested input";
  return { key, message };
}
function singleStringFormDecision(key: string, answer: unknown): { action: "accept"; content: Record<string, unknown> } | { action: "decline" } | { action: "cancel" } {
  if (typeof answer === "string") return { action: "accept", content: { [key]: answer } };
  const value = recordValue(answer);
  if (value.action === "decline" || value.action === "cancel") return { action: value.action };
  if (typeof value.answer === "string") return { action: "accept", content: { [key]: value.answer } };
  if (typeof value.value === "string") return { action: "accept", content: { [key]: value.value } };
  return { action: "cancel" };
}
export interface SchedulerRuntime {
  ensureSession?(input: EngineSessionInput): Promise<unknown>;
  resumeAgentSession?(input: EngineSessionInput & { agentSessionId: string }): Promise<unknown>;
  prompt(input: EnginePromptInput, onEvent?: (event: unknown) => void): Promise<{ text: string }>;
  compact?(input: EngineSessionInput, options?: EngineCompactOptions): Promise<EngineCompactResult>;
  resolveWarmSession?(query: import("../../bridge/engine/runtime-engine-contract").EngineWarmSessionQuery): Promise<{ matches: EngineSessionInput[] }>;
  inspectCompact?(input: EngineSessionInput): Promise<import("../../bridge/engine/runtime-engine-contract").EngineCompactInspection>;
  cancel?(input: EngineSessionInput): Promise<unknown>;
  respondInteraction?(interactionId: string, answer: unknown): Promise<unknown> | unknown;
  /** Current engine-level default permission mode; optional for fake engines. */
  currentPermissionMode?(): import("../../config/types").PermissionMode;
}

/** In-memory identity of one live scheduler execution; never persisted or exposed over RPC. */
export interface ActiveExecutionSnapshot {
  sessionKey: string;
  instanceId: string;
  threadId: string;
  memberId: string;
  turnId: string;
  workItemId: string;
  attemptId: string;
  attemptGeneration: number;
  clearEpoch: number;
  /** Member profile agent name (host-facing). */
  agent: string;
  /** Runtime launch agent identity passed to ACP ensure/host resolution. */
  runtimeAgent: string;
  /** Effective execution is local under this turn's scheduler resolution. */
  localExecution: boolean;
  effectiveExecutionInstanceId: string;
}
export interface TurnSchedulerConfig { intervalMs?: number; leaseMs?: number; maxConcurrent?: number }
export interface SchedulerOptions extends TurnSchedulerConfig {
  ctx: Context; db: DbService; threads: ThreadService; runtime?: SchedulerRuntime; instanceId: string;
  /** CP-014 seam: resolves Claude plugins for local Claude turns. Default = store-backed helper. */
  resolveClaudePlugins?: ClaudePluginsResolver;
  /** Live owner identity; the constructor-time `instanceId` is the fallback. */
  getInstanceId?: () => string;
  config?: AppConfig;
  runtimeRoot?: string;
  /** A-side Relay transport for explicit remote targets; absent fails closed. */
  getRemoteTransport?: () => RemoteSessionTransport | undefined;
  /** Wave 2B: live team provider from plugin-team (membership + read-only
   *  role permission). Absent = plain-thread degradation. */
  teamProvider?: () => TeamProvider | undefined;
}
interface ExecutionContext {
  thread: Thread;
  turn: Turn;
  workItem: WorkItem;
  attempt: Attempt;
  runtime: SchedulerRuntime;
  input: EnginePromptInput;
  instanceId: string;
  nativeAgentSessionId?: string;
  member: { profile: { id: string }; member: { role: string } };
  sessionKey: string;
  localExecution: boolean;
  effectiveExecutionInstanceId: string;
  abortController: AbortController;
  deferredTurnCancel?: boolean;
  cancelOutcome?: Promise<{ ok: true; delivered: boolean } | { ok: false; error: unknown }>;
}
/** Drains the physical `attempts` queue; route/start settle all invariants in `ctx.threads`. */
export class TurnScheduler {
  private readonly ownerId: string;
  private readonly intervalMs: number;
  private readonly leaseMs: number;
  private readonly maxConcurrent: number;
  private readonly active = new Set<Promise<void>>();
  private readonly claims = new Map<string, Claim>();
  private readonly contexts = new Map<string, ExecutionContext>();
  private readonly compactions = new Map<string, { threadId: string; clearEpoch: number; memberId: string; input: EngineSessionInput; controller: AbortController }>();
  private compactionSeq = 0;
  private readonly pending = new Map<string, {
    threadId: string;
    turnId: string;
    attemptId: string;
    attemptGeneration: number;
    payload: InteractionPayload;
    resolve: (answer: unknown) => void;
  }>();
  private timer?: ReturnType<typeof setInterval>;
  private stopped = false;
  private ticking = false;
  private remoteRouter?: RemoteExecutionRouter;
  private readonly remoteLeases = new Map<string, { sessionKey: string; targetInstanceId: string }>();
  private readonly localRemoteRouterTransport: SessionTransport = {
    ensureSession: async () => { throw new Error("local transport must not be used for a remote target"); },
    tailSessionHistory: async () => ({ text: "" }),
    prompt: async () => { throw new Error("local transport must not be used for a remote target"); },
    setMode: async () => {},
    cancel: async () => ({ cancelled: false, message: "local transport must not be used for a remote target" }),
    hasSession: async () => false,
    dispose: async () => {},
  };
  constructor(private readonly options: SchedulerOptions) {
    this.ownerId = `threads-scheduler:${options.instanceId}`;
    this.intervalMs = options.intervalMs ?? 200;
    this.leaseMs = options.leaseMs ?? 30_000;
    this.maxConcurrent = options.maxConcurrent ?? 4;
    this.bridgeInteractions(options.runtime);
  }

  /** Context owning the scheduler's emitted-seq ledger. */
  get eventContext(): Context {
    return this.options.ctx;
  }
  start(): void {
    if (this.timer || this.stopped) return;
    this.timer = setInterval(() => void this.tick(), this.intervalMs);
    this.timer.unref?.();
    void this.tick();
  }
  async stop(): Promise<void> {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    await Promise.allSettled([...this.claims.values()].map(async (claim) => {
      const thread = this.threadForTurn(claim.turnId);
      const before = thread ? this.latestSeq(thread.id) : 0;
      this.options.threads.cancel(claim.turnId);
      this.emitPending(thread, before);
    }));
    await Promise.allSettled([...this.contexts.values()].map(async (info) => {
      const before = this.latestSeq(info.thread.id);
      this.options.threads.cancel(info.turn.id);
      this.resolvePending(info.thread.id, info.turn.id);
      this.emitPending(info.thread, before);
      await this.notifyWorkItem(info, "cancelled").catch((error) => this.options.ctx.logger.debug(error));
      await this.cancelRuntime(info);
    }));
    await Promise.allSettled([...this.compactions.values()].map((operation) => this.cancelCompaction(operation)));
    await Promise.race([
      Promise.allSettled([...this.active]),
      new Promise<void>((resolve) => { const timer = setTimeout(resolve, 250); timer.unref?.(); }),
    ]);
  }
  kick(): void { void this.tick(); }

  /** Read-only lookup for the in-process team host; never exposes credentials. */
  activeExecution(sessionKey: string): ActiveExecutionSnapshot | undefined {
    const matches = [...this.contexts.values()].filter((info) => info.sessionKey === sessionKey);
    if (matches.length !== 1) return undefined;
    const info = matches[0]!;
    return {
      sessionKey,
      instanceId: this.normalizeInstance(info.instanceId),
      threadId: info.thread.id,
      memberId: info.workItem.memberId,
      turnId: info.turn.id,
      workItemId: info.workItem.id,
      attemptId: info.attempt.id,
      attemptGeneration: info.attempt.generation,
      clearEpoch: info.turn.clearEpoch,
      agent: info.input.agent,
      runtimeAgent: info.input.acpxAgent ?? info.input.agent,
      localExecution: info.localExecution,
      effectiveExecutionInstanceId: info.effectiveExecutionInstanceId,
    };
  }
  async tick(): Promise<void> {
    if (this.stopped || this.ticking) return;
    this.ticking = true;
    try {
      const rows = this.options.db.transaction((db) => db.all<{ id: string }>(
        "SELECT id FROM turns WHERE status = 'accepted' ORDER BY created_at, id LIMIT 20",
      ), "deferred");
      for (const row of rows) {
        const threadBefore = this.threadForTurn(row.id);
        const before = threadBefore ? this.latestSeq(threadBefore.id) : 0;
        try { await this.options.threads.route(row.id); } catch (error) {
          this.options.ctx.logger.warn(error);
          this.options.threads.cancel(row.id, error instanceof Error ? error.message : String(error));
          this.emitPending(this.threadForTurn(row.id), before);
        }
      }
      while (!this.stopped && this.active.size < this.maxConcurrent) {
        const claim = this.options.threads.claim(this.ownerId, this.leaseMs);
        if (!claim) break;
        if (this.sessionBusy(claim)) { this.release(claim); break; }
        this.track(this.execute(claim));
        if (this.options.runtime === undefined) break;
      }
    } finally { this.ticking = false; }
  }
  async cancel(turnId: string): Promise<Turn | undefined> {
    const infos = [...this.contexts.values()].filter((info) => info.turn.id === turnId);
    const thread = infos[0]?.thread ?? this.threadForTurn(turnId);
    const before = thread ? this.latestSeq(thread.id) : 0;
    const hasRemote = infos.some((info) =>
      this.remoteTargetFor(info.input) !== undefined && this.options.getRemoteTransport?.() !== undefined);
    let deferredRemoteCancel = false;
    if (hasRemote) {
      for (const info of infos) this.resolvePending(info.thread.id, turnId);
      let failure: unknown;
      for (const info of infos) {
        try {
          const delivered = await this.cancelRuntime(info);
          if (!delivered) {
            info.deferredTurnCancel = true;
            deferredRemoteCancel = true;
          }
        } catch (error) {
          failure ??= error;
          this.options.ctx.logger.debug(error);
        }
      }
      if (failure) {
        this.emitPending(thread, before);
        throw failure;
      }
      if (deferredRemoteCancel) {
        this.emitPending(thread, before);
        return this.options.db.transaction((db) => turn(db, turnId), "deferred");
      }
    }
    this.options.threads.cancel(turnId);
    for (const info of infos) {
      if (!hasRemote) this.resolvePending(info.thread.id, turnId);
      if (!hasRemote) await this.cancelRuntime(info);
      await this.notifyWorkItem(info, "cancelled").catch((error) => this.options.ctx.logger.debug(error));
    }
    this.emitPending(thread, before);
    return this.options.db.transaction((db) => turn(db, turnId), "deferred");
  }
  async cancelActiveThread(threadId: string, olderThanEpoch: number): Promise<void> {
    for (const info of [...this.contexts.values()]) {
      if (info.thread.id !== threadId || info.turn.clearEpoch >= olderThanEpoch) continue;
      this.resolvePending(threadId, info.turn.id);
      await this.cancelRuntime(info);
      await this.notifyWorkItem(info, "cancelled").catch((error) => this.options.ctx.logger.debug(error));
    }
    await Promise.allSettled([...this.compactions.values()]
      .filter((operation) => operation.threadId === threadId && operation.clearEpoch < olderThanEpoch)
      .map((operation) => this.cancelCompaction(operation)));
  }

  /** Register a compaction so existing clear/archive cancellation can reach its session and dispatch gate. */
  registerCompaction(input: { threadId: string; clearEpoch: number; memberId: string; input: EngineSessionInput }): { signal: AbortSignal; unregister: () => void } {
    const token = `${input.threadId}:${++this.compactionSeq}`;
    const controller = new AbortController();
    this.compactions.set(token, { ...input, controller });
    return { signal: controller.signal, unregister: () => { this.compactions.delete(token); } };
  }

  async cancelThreadCompactions(threadId: string): Promise<void> {
    await Promise.allSettled([...this.compactions.values()]
      .filter((operation) => operation.threadId === threadId)
      .map((operation) => this.cancelCompaction(operation)));
  }

  private async cancelCompaction(operation: { input: EngineSessionInput; controller: AbortController }): Promise<void> {
    if (!operation.controller.signal.aborted) {
      operation.controller.abort(new Error("compaction cancelled by thread lifecycle"));
    }
    if (!this.options.runtime?.cancel) return;
    try {
      await this.options.runtime.cancel(operation.input);
    } catch (error) {
      this.options.ctx.logger.debug(error);
    }
  }
  /** Publish the settlement hook for a queued work item cancelled before execution. */
  async notifyWorkItemCancelled(event: Omit<ThreadWorkItemSettledEvent, "status">): Promise<void> {
    await this.options.ctx.parallel("thread/work-item.settled", { ...event, status: "cancelled" });
  }
  /** Cancel one member's work without cancelling sibling members of the same turn. */
  async cancelWorkItem(turnId: string, workItemId: string): Promise<boolean> {
    const info = [...this.contexts.values()].find((entry) => entry.turn.id === turnId && entry.workItem.id === workItemId);
    const thread = info?.thread ?? this.threadForTurn(turnId);
    const before = thread ? this.latestSeq(thread.id) : 0;
    const applied = this.options.db.transaction((db) => {
      const foundTurn = turn(db, turnId);
      if (!foundTurn) return false;
      const thread = threadOfTurn(db, foundTurn.id);
      const item = db.get<{ id: string; status: string; thread_id: string }>(
        "SELECT id, status, thread_id FROM work_items WHERE id = ? AND turn_id = ?", [workItemId, turnId],
      );
      if (!thread || !item || item.thread_id !== thread.id || ["completed", "failed", "cancelled", "indeterminate"].includes(item.status)) return false;
      const timestamp = new Date().toISOString();
      db.run("UPDATE attempts SET status = 'cancelled', owner_id = NULL, lease_expires_at = NULL, updated_at = ? WHERE work_item_id = ? AND status NOT IN ('completed', 'failed', 'cancelled', 'indeterminate')", [timestamp, workItemId]);
      db.run("UPDATE work_items SET status = 'cancelled', updated_at = ? WHERE id = ?", [timestamp, workItemId]);
      const statuses = db.all<{ status: Parameters<typeof aggregateTurnStatus>[0][number] }>(
        "SELECT status FROM work_items WHERE turn_id = ?", [turnId],
      ).map((row) => row.status);
      const turnStatus = aggregateTurnStatus(statuses);
      if (isTurnTerminal(turnStatus) && foundTurn.status !== turnStatus) {
        assertTurnTransition(foundTurn.status, turnStatus);
        db.run("UPDATE turns SET status = ?, revision = revision + 1, updated_at = ? WHERE id = ? AND status = ?",
          [turnStatus, timestamp, turnId, foundTurn.status]);
      }
      appendEvent(db, thread.id, {
        turnId, workItemId, kind: "work.cancelled", actor: "system", payload: { action: "work.cancelled", workItemId },
      });
      return true;
    }, "immediate");
    if (!applied) return false;
    if (info) {
      this.resolvePending(info.thread.id, turnId, { workItemId: info.workItem.id });
      await this.cancelRuntime(info);
      await this.notifyWorkItem(info, "cancelled").catch((error) => this.options.ctx.logger.debug(error));
    }
    this.emitPending(info?.thread ?? this.threadForTurn(turnId), before);
    return true;
  }
  private async notifyWorkItem(
    info: ExecutionContext,
    status: ThreadWorkItemSettledEvent["status"],
  ): Promise<void> {
    const event: ThreadWorkItemSettledEvent = {
      threadId: info.thread.id, turnId: info.turn.id, workItemId: info.workItem.id,
      attemptId: info.attempt.id, memberId: info.workItem.memberId,
      clearEpoch: info.turn.clearEpoch, attemptGeneration: info.attempt.generation, status,
    };
    await this.options.ctx.parallel("thread/work-item.settled", event);
  }
  private threadForTurn(turnId: string): Thread | undefined {
    return this.options.db.transaction((db) => { const found = turn(db, turnId); return found ? threadOfTurn(db, found.id) : undefined; }, "deferred");
  }
  async respondInteraction(interactionId: string, answer: unknown): Promise<void> {
    const pending = this.pending.get(interactionId);
    if (pending) {
      this.pending.delete(interactionId);
      pending.resolve(answer);
    }
    await this.options.runtime?.respondInteraction?.(interactionId, answer);
  }
  private track(task: Promise<void>): void {
    this.active.add(task);
    void task.catch((error) => this.options.ctx.logger.warn(error)).finally(() => this.active.delete(task));
  }
  private sessionBusy(claim: Claim): boolean {
    const identity = this.sessionIdentity(claim);
    if (!identity) return false;
    const { key, threadId, memberId } = identity;
    return [...this.claims.values()].some((entry) => this.sessionIdentity(entry)?.key === key)
      || [...this.contexts.values()].some((entry) =>
        `${entry.workItem.threadId}:${entry.workItem.memberId}` === key
        || entry.input.logicalSessionId === key)
      || [...this.compactions.values()].some((operation) =>
        operation.threadId === threadId
        && operation.memberId === memberId
        && operation.clearEpoch === claim.clearEpoch);
  }
  private sessionIdentity(claim: Claim): { threadId: string; memberId: string; key: string } | undefined {
    return this.options.db.transaction((db) => {
      const row = db.get<{ thread_id: string; member_id: string }>("SELECT thread_id, member_id FROM work_items WHERE id = ?", [claim.workItemId]);
      return row ? { threadId: row.thread_id, memberId: row.member_id, key: `${row.thread_id}:${row.member_id}` } : undefined;
    }, "deferred");
  }
  private release(claim: Claim): void {
    this.options.db.transaction((db) => db.run(
      "UPDATE attempts SET status = 'pending', owner_id = NULL, lease_expires_at = NULL, generation = generation + 1, updated_at = ? WHERE id = ? AND status = 'claimed' AND owner_id = ? AND generation = ?",
      [new Date().toISOString(), claim.attemptId, claim.ownerId, claim.generation],
    ), "immediate");
  }
  private async execute(claim: Claim): Promise<void> {
    this.claims.set(claim.attemptId, claim);
    const beforeStart = this.latestSeq(claim.threadId);
    let started: Attempt;
    try { started = await this.options.threads.start(claim); } catch (error) {
      this.claims.delete(claim.attemptId);
      this.options.ctx.logger.debug(error);
      this.emitPending(this.threadForTurn(claim.turnId), beforeStart);
      return;
    }
    this.claims.delete(claim.attemptId);
    const info = this.executionContext(claim, started);
    if (!info) { await this.settleFailure(claim, { error: "execution context is unavailable" }); return; }
    if (info.turn.directedMemberId !== undefined && info.member.member.role === "observer") {
      await this.settleFailure(claim, {
        error: "directed target is not a qualified working member (observer)",
        code: "member-not-qualified",
      });
      return;
    }
    const extensions = this.options.ctx.get("kernelExtensions", false) as KernelExtensionRegistry | undefined;
    try {
      await extensions?.validateThreadMemberDispatch({
        instanceId: info.instanceId, threadId: info.thread.id, kind: info.thread.kind,
        ...(info.thread.parentThreadId ? { parentThreadId: info.thread.parentThreadId } : {}),
        memberId: info.workItem.memberId, profileId: info.member.profile.id,
        turnId: info.turn.id, workItemId: info.workItem.id,
      });
    } catch (error) {
      const failure = error as { code?: unknown };
      await this.settleFailure(claim, {
        error: error instanceof Error ? error.message : String(error),
        ...(typeof failure.code === "string" ? { code: failure.code } : {}),
      });
      return;
    }
    const key = this.contextKey(info);
    this.contexts.set(key, info);
    const stopHeartbeat = this.heartbeat(claim);
    this.emitPending(info.thread, beforeStart);
    try {
      const media = info.input.media === undefined ? [] : Array.isArray(info.input.media) ? info.input.media : [info.input.media];
      if (media.length > 0) {
        const pluginHost = this.options.ctx.get("plugins", false) as { storageDir(id: string): string } | undefined;
        await validateTurnAttachmentPaths({
          attachments: media.map((item) => ({
            filePath: item.filePath,
            ...(item.fileName ? { filename: item.fileName } : {}),
            mimeType: item.mimeType,
            kind: item.type,
          })),
          threadId: info.thread.id,
          workspaceCwd: info.input.cwd,
          managedRoot: pluginHost?.storageDir("plugin-files"),
        });
      }
      await this.ensureExecution(info);
      if (!this.stillActive(claim)) return;
      this.markHandoffDelivered(info.thread.id, info.turn.id);
      const result = await this.promptExecution(info);
      if (info.abortController.signal.aborted) {
        if (!info.deferredTurnCancel && info.cancelOutcome) {
          const outcome = await info.cancelOutcome;
          if (!outcome.ok) {
            await this.settleFailure(claim, { error: outcome.error instanceof Error ? outcome.error.message : String(outcome.error) });
            return;
          }
        }
        if (info.deferredTurnCancel) {
          const beforeCancel = this.latestSeq(info.thread.id);
          this.options.threads.cancel(info.turn.id);
          this.emitPending(info.thread, beforeCancel);
          await this.notifyWorkItem(info, "cancelled").catch((error) => this.options.ctx.logger.debug(error));
        }
        return;
      }
      await this.settle(claim, info, "completed", { text: result.text });
    } catch (error) {
      await this.settleFailure(claim, { error: error instanceof Error ? error.message : String(error) });
    } finally {
      stopHeartbeat();
      this.contexts.delete(key);
      // This execution is over for good, including when the settlement above
      // was refused (a recovered/requeued attempt) or the turn was cancelled:
      // its own interaction can no longer be answered. The exact
      // workItem/attempt/generation identity keeps a replacement attempt of the
      // same work item and the turn's other members untouched.
      this.resolvePending(info.thread.id, info.turn.id, {
        workItemId: info.workItem.id,
        attemptId: info.attempt.id,
        attemptGeneration: info.attempt.generation,
      });
    }
  }
  private remoteTargetFor(input: { executionInstanceId?: string }): string | undefined {
    if (!input.executionInstanceId) return undefined;
    const target = this.normalizeInstance(input.executionInstanceId);
    return target === this.normalizeInstance(this.currentInstanceId()) ? undefined : target;
  }
  private remoteRouterFor(): RemoteExecutionRouter {
    if (!this.remoteRouter) {
      const promptTimeoutMs = this.remoteIdleTimeoutMs();
      this.remoteRouter = new RemoteExecutionRouter({
        localTransport: this.localRemoteRouterTransport,
        getRemoteTransport: () => this.options.getRemoteTransport?.(),
        getLocalInstanceId: () => this.currentInstanceId(),
        onRemoteInteraction: (request) => this.resolveRemoteInteraction(request),
        authorizeReverseCall: (request) => this.authorizeRemoteReverseCall(request),
        onRemoteLease: (event) => this.bindRemoteLease(event),
        ...(promptTimeoutMs !== undefined ? { promptTimeoutMs } : {}),
      });
    }
    return this.remoteRouter;
  }
  private remoteIdleTimeoutMs(): number | undefined {
    const seconds = this.options.config?.transport?.turnIdleTimeoutSeconds ?? 600;
    if (typeof seconds !== "number" || !Number.isFinite(seconds) || seconds <= 0) return undefined;
    return Math.round(seconds * 1000);
  }
  private bindRemoteLease(event: { state: "active" | "released"; leaseId: string; targetInstanceId: string; sessionKey: string }): void {
    if (event.state === "released") {
      const existing = this.remoteLeases.get(event.leaseId);
      if (existing && existing.sessionKey === event.sessionKey && existing.targetInstanceId === event.targetInstanceId) {
        this.remoteLeases.delete(event.leaseId);
      }
      return;
    }
    for (const [leaseId, binding] of this.remoteLeases) {
      if (binding.sessionKey === event.sessionKey) this.remoteLeases.delete(leaseId);
    }
    this.remoteLeases.set(event.leaseId, { sessionKey: event.sessionKey, targetInstanceId: event.targetInstanceId });
  }
  private remoteResolvedSession(input: EngineSessionInput, target: string): ResolvedSession {
    const sessionId = input.logicalSessionId ?? input.name;
    return {
      alias: sessionId,
      agent: input.agent,
      workspace: input.cwd,
      transportSession: sessionId,
      cwd: input.cwd,
      executionInstanceId: target,
      ...(input.model ? { model: input.model } : {}),
      ...(input.effort ? { effort: input.effort } : {}),
    };
  }
  /**
   * CP-014 wiring: resolve Claude plugins OUTSIDE any DB transaction and
   * stamp them onto the prompt input before ensure. Remote targets and
   * read-only executions resolve to nothing (fail-closed); a missing
   * plugin home is a zero-cost no-op, so existing identities are stable.
   */
  private async applyClaudePlugins(info: ExecutionContext): Promise<void> {
    if (info.input.claudePlugins) return;
    const remote = this.remoteTargetFor(info.input) !== undefined;
    // CP-014 R2 P2-1: fall back to the engine default, same verdict as
    // RuntimeEngine.effectiveClaudePlugins, so a thread without an explicit
    // override still strips under an approve-reads/deny-all engine default.
    const effectivePermissionMode = info.input.permissionMode ?? this.options.runtime?.currentPermissionMode?.();
    const readOnly = isReadOnlyClaudeResolution({
      permissionMode: effectivePermissionMode,
      threadPermissionMode: info.input.threadPermissionMode,
      autoReviewSession: info.input.autoReviewSession,
      ...(info.input.executionPolicy ? { executionPolicy: info.input.executionPolicy } : {}),
    });
    const driver = info.input.driver ?? info.input.agent;
    const resolver = this.options.resolveClaudePlugins ?? defaultClaudePluginsResolver;
    const resolved = await resolver({
      driver,
      agent: info.input.agent,
      workspaceId: info.thread.workspaceId,
      botId: botBindingIdForThread(info.thread),
      readOnly,
      remoteExecution: remote,
      ...(this.options.runtimeRoot ? { runtimeRoot: this.options.runtimeRoot } : {}),
      ctx: this.options.ctx,
    });
    if (!resolved.claudePlugins || resolved.claudePlugins.length === 0) return;
    info.input.claudePlugins = resolved.claudePlugins;
    if (resolved.claudePluginsFingerprint) info.input.claudePluginsFingerprint = resolved.claudePluginsFingerprint;
    if (resolved.claudePluginStateRoot) info.input.claudePluginStateRoot = resolved.claudePluginStateRoot;
  }

  private async ensureExecution(info: ExecutionContext): Promise<void> {
    await this.applyClaudePlugins(info);
    const target = this.remoteTargetFor(info.input);
    if (target && this.options.getRemoteTransport?.()) {
      // The remote host owns its own physical session. Never resume an A-side
      // native session id against another machine or bounce back to A.
      await this.remoteRouterFor().ensureSession(this.remoteResolvedSession(info.input, target));
      return;
    }
    if (info.nativeAgentSessionId && info.runtime.resumeAgentSession) {
      await info.runtime.resumeAgentSession({ ...info.input, agentSessionId: info.nativeAgentSessionId });
    } else {
      await info.runtime.ensureSession?.(info.input);
    }
  }
  private async promptExecution(info: ExecutionContext): Promise<{ text: string }> {
    const target = this.remoteTargetFor(info.input);
    if (target && this.options.getRemoteTransport?.()) {
      return await this.remoteRouterFor().prompt(
        this.remoteResolvedSession(info.input, target),
        info.input.text,
        undefined,
        undefined,
        {
          ...(info.input.interactionId ? { interactionId: info.input.interactionId } : {}),
          ...(info.input.toolEventMode ? { toolEventMode: info.input.toolEventMode } : {}),
          ...(info.input.toolEvents !== undefined ? { toolEvents: info.input.toolEvents } : {}),
          signal: info.abortController.signal,
          onSegment: (text) => { this.recordStream(info, { type: "prompt.segment", text }); },
          onToolEvent: (event) => { this.recordStream(info, { type: "prompt.tool_event", event }); },
          onThought: (text) => { this.recordStream(info, { type: "prompt.thought", text }); },
          onPlan: (entries) => { this.recordStream(info, { type: "prompt.plan", entries }); },
          onUsage: (usage) => { this.recordStream(info, { type: "prompt.usage", used: usage.used, size: usage.size, ...(usage.cost ? { cost: usage.cost } : {}), ...(usage.breakdown ? { breakdown: usage.breakdown } : {}) }); },
          onCommands: (commands) => { this.recordStream(info, { type: "prompt.commands", commands }); },
        },
      );
    }
    return await info.runtime.prompt(info.input, (event) => this.recordStream(info, event));
  }
  private remotePermissionConfig(info: ExecutionContext): RemotePermissionPolicyConfig {
    const options = (info.runtime as { options?: Record<string, unknown> } | undefined)?.options ?? {};
    // AUTO-012: the thread gear must never rewrite the host tuple for
    // remote authority. resolveThreadPermissionOverride maps `auto` onto
    // an approve-reads baseline for the LOCAL session; carrying that
    // baseline into this config silently widened deny-all owners and
    // narrowed approve-all owners. The host tuple (or an explicit
    // non-auto per-session override) stays authoritative; Tier-1 only
    // arbitrates when the effective tuple is approve-reads.
    const gearOnly = info.input.threadPermissionMode === "auto";
    const mode = gearOnly ? options.permissionMode : (info.input.permissionMode ?? options.permissionMode);
    const permissionMode = mode === "approve-all" || mode === "approve-reads" || mode === "deny-all" ? mode : "deny-all";
    const permissionPolicy = !gearOnly && info.input.permissionMode !== undefined ? info.input.permissionPolicy : options.permissionPolicy;
    return {
      permissionMode,
      nonInteractivePermissions: options.nonInteractivePermissions === "fail" ? "fail" : "deny",
      ...(permissionPolicy !== undefined ? { permissionPolicy } : {}),
      ...(info.input.threadPermissionMode ? { threadPermissionMode: info.input.threadPermissionMode } : {}),
    };
  }
  private remoteContextForLease(
    request: { leaseId: string; targetInstanceId: string },
    interactionId?: string,
  ): ExecutionContext | undefined {
    const binding = this.remoteLeases.get(request.leaseId);
    if (!binding || binding.targetInstanceId !== request.targetInstanceId) return undefined;
    const candidates = [...this.contexts.values()].filter((info) =>
      info.input.logicalSessionId === binding.sessionKey
      && !info.localExecution
      && info.effectiveExecutionInstanceId === request.targetInstanceId
      && this.remoteTargetFor(info.input) === request.targetInstanceId);
    if (candidates.length !== 1) return undefined;
    const info = candidates[0]!;
    if (this.contexts.get(this.contextKey(info)) !== info) return undefined;
    if (interactionId !== undefined && info.input.interactionId !== interactionId) return undefined;
    return info;
  }
  private attemptStillActive(attemptId: string, clearEpoch: number, generation: number): boolean {
    return this.options.db.transaction((db) => {
      const row = db.get<{
        attempt_status: string; attempt_generation: number;
        turn_status: string; turn_epoch: number; thread_epoch: number;
      }>(
        `SELECT a.status AS attempt_status, a.generation AS attempt_generation,
                t.status AS turn_status, t.clear_epoch AS turn_epoch, th.clear_epoch AS thread_epoch
         FROM attempts a JOIN work_items w ON w.id = a.work_item_id JOIN turns t ON t.id = w.turn_id
         JOIN threads th ON th.id = t.thread_id WHERE a.id = ?`,
        [attemptId],
      );
      return !!row && row.attempt_status === "started" && row.attempt_generation === generation
        && row.turn_status !== "cancelled" && row.turn_epoch === row.thread_epoch && row.thread_epoch === clearEpoch;
    }, "deferred");
  }
  private remoteContextStillActive(info: ExecutionContext): boolean {
    return this.attemptStillActive(info.attempt.id, info.turn.clearEpoch, info.attempt.generation);
  }
  private async authorizeRemoteReverseCall(request: {
    leaseId: string;
    targetInstanceId: string;
    method: string;
    params: Record<string, unknown>;
  }): Promise<void> {
    const info = this.remoteContextForLease(request);
    if (!info || !this.remoteContextStillActive(info)) {
      throw new Error("REMOTE_REVERSE_EXECUTION_DENIED: remote lease is not owned by an active local turn");
    }
    if (!["fs/read_text_file", "fs/write_text_file", "terminal/create", "terminal/output", "terminal/wait_for_exit", "terminal/kill", "terminal/release"].includes(request.method)) {
      throw new Error(`REMOTE_REVERSE_EXECUTION_DENIED: unsupported reverse method ${request.method}`);
    }
    const params = request.params ?? {};
    const method = request.method;
    const toolCallId = `reverse-${method}`;
    let kind: string;
    let title: string;
    let rawInput: unknown;
    if (method === "fs/read_text_file") {
      kind = "read";
      title = `Read file: ${String(params.path ?? "")}`;
      rawInput = { path: params.path, ...(typeof params.line === "number" ? { line: params.line } : {}), ...(typeof params.limit === "number" ? { limit: params.limit } : {}) };
    } else if (method === "fs/write_text_file") {
      kind = "edit";
      title = `Write file: ${String(params.path ?? "")}`;
      rawInput = { path: params.path, content: params.content };
    } else if (method === "terminal/create") {
      const command = typeof params.command === "string" ? params.command : "";
      const args = Array.isArray(params.args) ? params.args.map(String) : [];
      kind = "execute";
      title = `Run command: ${[command, ...args].join(" ")}`;
      rawInput = { command, args, ...(params.cwd !== undefined ? { cwd: params.cwd } : {}) };
    } else {
      kind = "execute";
      title = `Terminal ${method.slice("terminal/".length)}`;
      rawInput = { terminalId: params.terminalId };
    }
    let decision: ReturnType<typeof evaluateRemotePermission>;
    try {
      decision = evaluateRemotePermission(this.remotePermissionConfig(info), {
        logicalSessionId: info.input.logicalSessionId ?? info.input.name,
        sessionKey: info.input.logicalSessionId ?? info.input.name,
        requestId: `reverse-${method}-${randomUUID()}`,
        toolCallId,
        title,
        kind,
        rawInput,
        raw: { toolCall: { toolCallId, title, kind, rawInput } },
        policyGeneration: 0,
        workerGeneration: "remote",
      });
    } catch {
      throw new Error("REMOTE_REVERSE_EXECUTION_DENIED: owner permission policy could not evaluate the request");
    }
    if (decision.outcome !== "allow_once") {
      throw new Error(`REMOTE_REVERSE_EXECUTION_DENIED: owner permission policy rejected ${method}`);
    }
  }
  private async resolveRemoteInteraction(request: { leaseId: string; targetInstanceId: string; method: string; params: Record<string, unknown> }): Promise<unknown> {
    const params = request.params ?? {};
    const method = request.method;
    const reject = method === "resolveElicitationRequest" ? { action: "cancel" as const } : { outcome: "reject_once" as const };
    if (method !== "resolveElicitationRequest" && method !== "resolvePermissionRequest") return { outcome: "reject_once" };
    const interactionId = typeof params.interactionId === "string" && params.interactionId.length > 0 ? params.interactionId : undefined;
    if (!interactionId) return reject;
    const info = this.remoteContextForLease(request, interactionId);
    if (!info || !this.remoteContextStillActive(info)) return reject;
    const options = (info.runtime as { options?: Record<string, unknown> } | undefined)?.options ?? {};
    const permissionTimeout = Number(options.permissionRequestTimeoutMs) || 125_000;
    const elicitationTimeout = Number(options.elicitationRequestTimeoutMs) || 305_000;
    if (method === "resolveElicitationRequest") {
      const form = singleStringFormField(params.request);
      if (!form) return { action: "cancel" };
      const answer = await this.openInteraction(
        info,
        "question",
        form.message,
        String(params.elicitationRequestId ?? interactionId),
        elicitationTimeout,
      );
      return singleStringFormDecision(form.key, answer);
    }
    const permissionRequest = params as unknown as RuntimePermissionInteractionRequest;
    if (isAgentInteractionQuestion(permissionRequest.raw)) {
      const synthesized = buildInteractionElicitationRequest(permissionRequest.raw);
      if (!synthesized.ok) return { outcome: "cancel" };
      const offered = readInteractionOfferedOptions(permissionRequest.raw);
      if (!offered.ok) return { outcome: "cancel" };
      const message = recordValue(synthesized.request).message;
      const question = typeof message === "string" && message.length > 0 ? message : readInteractionQuestionText(permissionRequest.raw);
      const choices = offered.options.map((option) => `${option.name ?? option.optionId} (${option.optionId})`).join("\n");
      const answer = await this.openInteraction(
        info,
        "question",
        `${question}\n\n${choices}`,
        String(permissionRequest.requestId ?? interactionId),
        elicitationTimeout,
      );
      const optionId = selectedOptionId(answer);
      if (optionId === undefined || !offered.options.some((option) => option.optionId === optionId)) {
        return { outcome: "cancel" };
      }
      return { outcome: "selected", optionId };
    }
    let decision: ReturnType<typeof evaluateRemotePermission>;
    try {
      decision = evaluateRemotePermission(this.remotePermissionConfig(info), permissionRequest);
    } catch {
      return { outcome: "reject_once" };
    }
    if (decision.outcome === "allow_once") return { outcome: "allow_once" };
    if (decision.outcome === "reject_once") return { outcome: "reject_once" };
    // `needs_auto_review` gray zone (PR-1, no Tier-2 delegate yet) fails
    // closed into the same human card as `needs_interaction`; red lines
    // (`prompt-each-time`) additionally lose the `allow_always` shortcut.
    const redLine = decision.outcome === "needs_interaction" && decision.autoReviewVerdict === "prompt-each-time";
    const offered = offeredPermissionKinds(permissionRequest.availableOutcomes);
    const answer = await this.openInteraction(
      info,
      "permission",
      String(permissionRequest.title ?? permissionRequest.kind ?? "Permission required"),
      String(permissionRequest.requestId ?? interactionId),
      permissionTimeout,
      redLine && offered ? offered.filter((kind) => kind !== "allow_always") : offered,
      {
        ...(permissionRequest.autoReviewReason ? { autoReviewReason: permissionRequest.autoReviewReason } : {}),
        ...(permissionRequest.autoReviewUnavailable ? { autoReviewUnavailable: true as const } : {}),
        ...(permissionRequest.autoReviewUnavailableReason ? { autoReviewUnavailableReason: permissionRequest.autoReviewUnavailableReason } : {}),
      },
    );
    return { outcome: permissionOutcome(answer) };
  }
  private stillActive(claim: Claim): boolean {
    return this.attemptStillActive(claim.attemptId, claim.clearEpoch, claim.generation);
  }
  private contextKey(info: ExecutionContext): string { return `${info.thread.id}:${info.turn.id}:${info.workItem.id}`; }
  private contextFor(logicalSessionId: string, interactionId?: string): ExecutionContext | undefined {
    if (interactionId) {
      const direct = this.contexts.get(interactionId);
      if (direct) return direct;
    }
    const candidates = [...this.contexts.values()].filter((info) => info.input.logicalSessionId === logicalSessionId || info.thread.id === logicalSessionId);
    return candidates.length === 1 ? candidates[0] : undefined;
  }
  private heartbeat(claim: Claim): () => void {
    const timer = setInterval(() => {
      const now = new Date().toISOString();
      try {
        this.options.db.transaction((db) => db.run(
          "UPDATE attempts SET lease_expires_at = ?, updated_at = ? WHERE id = ? AND status = 'started' AND owner_id = ? AND generation = ?",
          [new Date(Date.now() + this.leaseMs).toISOString(), now, claim.attemptId, claim.ownerId, claim.generation],
        ));
      } catch (error) { this.options.ctx.logger.debug(error); }
    }, Math.max(5, Math.floor(this.leaseMs / 3)));
    timer.unref?.();
    return () => clearInterval(timer);
  }
  private async settleFailure(claim: Claim, result: unknown): Promise<void> {
    const info = this.executionContext(claim);
    if (info) await this.settle(claim, info, "failed", result);
  }
  private async settle(claim: Claim, info: ExecutionContext, status: "completed" | "failed", result: unknown): Promise<void> {
    const current = this.options.db.transaction((db) => ({
      turn: turn(db, claim.turnId), attempt: attempt(db, claim.attemptId),
    }), "deferred");
    if (!current.turn || !current.attempt || current.attempt.status === "cancelled" || current.turn.status === "cancelled") return;
    const before = this.latestSeq(info.thread.id);
    try {
      await this.options.threads.settle({ claim, status, result });
    } catch (error) {
      // Refused (stale claim, recovered/requeued attempt): nothing was settled,
      // so this path must not withdraw any interaction. The execution teardown
      // still closes the interactions this attempt itself opened.
      this.options.ctx.logger.debug(error);
      return;
    }
    // The authoritative settle just committed a terminal state, so this
    // attempt's own questions can no longer be answered. Closing here, with no
    // await in between, keeps a late answer from being accepted after the turn
    // finished; the cancelled frames ride the same publish window as
    // `turn.settled` because they land before `emitPending` below.
    this.resolvePending(info.thread.id, info.turn.id, {
      workItemId: claim.workItemId,
      attemptId: claim.attemptId,
      attemptGeneration: claim.generation,
    });
    await this.notifyWorkItem(info, status).catch((error) => this.options.ctx.logger.debug(error));
    this.emitPending(info.thread, before);
  }
  private executionContext(claim: Claim, started?: Attempt): ExecutionContext | undefined {
    const runtime = this.options.runtime;
    if (!runtime) return undefined;
    return this.options.db.transaction((db) => {
      const work = db.get<{
        id: string; turn_id: string; thread_id: string; member_id: string; status: WorkItem["status"];
        depends_on_json: string; round: number; created_at: string; updated_at: string;
      }>("SELECT * FROM work_items WHERE id = ?", [claim.workItemId]);
      if (!work) return undefined;
      const foundTurn = turn(db, work.turn_id);
      const thread = foundTurn ? threadOfTurn(db, foundTurn.id) : undefined;
      const foundAttempt = started ?? attempt(db, claim.attemptId);
      const member = memberProfile(db, work.member_id);
      if (!foundTurn || !thread || !foundAttempt || !member) return undefined;
      const ws = workspace(db, thread.workspaceId);
      const boundWorktree = recordValue(thread.policy.worktree);
      const boundPath = typeof boundWorktree.path === "string" && isAbsolute(boundWorktree.path) && !boundWorktree.path.includes("\0")
        ? boundWorktree.path : undefined;
      const annotations = recordValue(recordValue(foundAttempt.result).annotations);
      const payload = messagePayload(db, foundTurn.id);
      const metadata = recordValue(payload.metadata);
      const switchTarget = recordValue(thread.switchTarget);
      // A host-directed turn belongs to its persisted target member. Its
      // runtime identity (agent/model/effort) comes from that member's profile,
      // while the thread's execution location (and restrictive permissions
      // resolved below) stays in force rather than silently becoming local.
      const directed = foundTurn.directedMemberId !== undefined;
      if (directed && foundTurn.directedMemberId !== work.member_id) {
        throw new Error("directed work item does not match its persisted target member");
      }
      const directedModel = member.profile.model?.trim()
        || (typeof switchTarget.model === "string" && switchTarget.model.trim().length > 0 ? switchTarget.model : undefined);
      const directedEffort = member.profile.effort?.trim()
        || (typeof switchTarget.effort === "string" && switchTarget.effort.trim().length > 0 ? switchTarget.effort : undefined);
      const target: Record<string, unknown> = directed
        ? {
            ...(member.profile.agent ? { agent: member.profile.agent } : {}),
            ...(directedModel ? { model: directedModel } : {}),
            ...(directedEffort ? { effort: directedEffort } : {}),
            ...(typeof switchTarget.executionInstanceId === "string"
              ? { executionInstanceId: switchTarget.executionInstanceId }
              : {}),
          }
        : { ...switchTarget, ...recordValue(metadata.target) };
      const sessionId = thread.clearEpoch > 0
        ? `${thread.id}:${work.member_id}:clear:${thread.clearEpoch}`
        : `${thread.id}:${work.member_id}`;
      const media = (Array.isArray(metadata.attachments) ? metadata.attachments : []).flatMap((value) => {
        const attachment = recordValue(value);
        if (typeof attachment.filePath !== "string" || typeof attachment.mimeType !== "string") return [];
        const kind: "image" | "audio" | "video" | "file" = attachment.kind === "image" || attachment.kind === "audio" || attachment.kind === "video" ? attachment.kind : "file";
        return [{ type: kind, filePath: attachment.filePath, mimeType: attachment.mimeType, ...(typeof attachment.filename === "string" ? { fileName: attachment.filename } : {}) }];
      });
      const targetInstanceId = typeof target.executionInstanceId === "string"
        ? target.executionInstanceId
        : thread.executionInstanceId;
      const currentInstanceId = this.currentInstanceId();
      const normalizedTargetInstanceId = targetInstanceId === "local" ? currentInstanceId : targetInstanceId;
      const remoteExecution = normalizedTargetInstanceId !== undefined && normalizedTargetInstanceId !== currentInstanceId;
      const agentName = typeof target.agent === "string" ? target.agent : member.profile.agent;
      const agentConfig = this.options.config?.agents?.[agentName];
      const template = agentConfig ?? getAgentTemplate(agentName);
      const driver = remoteExecution ? undefined : agentConfig?.driver ?? template?.driver ?? member.profile.driver ?? thread.executionDriver ?? agentName;
      const launch = remoteExecution
        ? undefined
        : resolveConfiguredAgentLaunch(template ?? { driver: driver ?? agentName }, this.options.config?.transport, {
            ...(this.options.runtimeRoot ? { runtimeRoot: this.options.runtimeRoot } : {}),
          });
      const cwd = boundPath ? resolvePath(boundPath) : ws?.path ?? process.cwd();
      const nativePolicy = recordValue(thread.policy.nativeSession);
      const nativeAgentSessionId = typeof nativePolicy.sessionId === "string"
        && nativePolicy.agent === agentName
        && typeof nativePolicy.cwd === "string"
        && resolvePath(nativePolicy.cwd) === resolvePath(cwd)
        ? nativePolicy.sessionId
        : undefined;
      const runtimePermissionMode = this.options.runtime?.currentPermissionMode?.();
      const basePermissionOverride = resolveThreadPermissionOverride(recordValue(thread.policy.settings));
      const permissionOverride = (this.options.teamProvider?.()?.applyRolePermission(
        thread.id,
        basePermissionOverride,
        runtimePermissionMode ? { permissionMode: runtimePermissionMode } : undefined,
      ) as ReturnType<typeof applyTeamRolePermission> | undefined) ?? applyTeamRolePermission(
        db,
        thread.id,
        basePermissionOverride,
        runtimePermissionMode ? { permissionMode: runtimePermissionMode } : undefined,
      );
      const annotatedLogicalSessionId = typeof annotations.logicalSessionId === "string" && annotations.logicalSessionId.length > 0
        && annotations.logicalSessionId.startsWith(`${thread.id}:`)
        ? annotations.logicalSessionId
        : undefined;
      const effectiveSessionId = annotatedLogicalSessionId ?? sessionId;
      return {
        thread, turn: foundTurn, attempt: foundAttempt, runtime, member,
        sessionKey: effectiveSessionId,
        localExecution: !remoteExecution,
        effectiveExecutionInstanceId: normalizedTargetInstanceId ?? currentInstanceId,
        abortController: new AbortController(),
        instanceId: this.normalizeInstance(
          typeof thread.policy.instanceId === "string" ? thread.policy.instanceId : currentInstanceId,
        ),
        ...(nativeAgentSessionId ? { nativeAgentSessionId } : {}),
        workItem: {
          id: work.id, turnId: work.turn_id, threadId: work.thread_id, memberId: work.member_id,
          status: work.status, dependsOn: JSON.parse(work.depends_on_json) as string[],
          round: work.round, createdAt: work.created_at, updatedAt: work.updated_at,
        },
        input: {
          agent: agentName,
          driver,
          ...(launch?.agentCommand ? { agentCommand: launch.agentCommand } : {}),
          ...(launch?.acpxAgent ? { acpxAgent: launch.acpxAgent } : {}),
          ...(launch?.rawCommand ? { rawCommand: launch.rawCommand } : {}),
          ...(launch?.agentArgv ? { agentArgv: [...launch.agentArgv] } : {}),
          ...(template?.env && Object.keys(template.env).length > 0 ? { agentEnv: { ...template.env } } : {}),
          ...(template?.settingsPolicy ? { settingsPolicy: template.settingsPolicy } : {}),
          ...(permissionOverride ?? {}),
          cwd,
          name: effectiveSessionId, logicalSessionId: effectiveSessionId,
          ...(typeof target.model === "string" ? { model: target.model } : member.profile.model ? { model: member.profile.model } : {}),
          ...(typeof target.effort === "string" ? { effort: target.effort } : member.profile.effort ? { effort: member.profile.effort } : {}),
          ...(media.length > 0 ? { media } : {}),
          ...(remoteExecution && normalizedTargetInstanceId ? { executionInstanceId: normalizedTargetInstanceId } : {}),
          interactionId: `${thread.id}:${foundTurn.id}:${work.id}`,
          // PR-2: intent-projection identity + authority for Tier-2 review.
          threadId: thread.id,
          turnId: foundTurn.id,
          requesterAuthority: deriveRequesterAuthority({
            ...(typeof metadata.isOwner === "boolean" ? { isOwner: metadata.isOwner } : {}),
            ...(typeof metadata.origin === "string" ? { origin: metadata.origin } : {}),
            threadKind: thread.kind,
          }),
          requesterSource: thread.kind === "group" ? "group" : "direct",
          toolEventMode: "structured",
          toolEvents: true,
          text: typeof annotations.text === "string" ? annotations.text : typeof payload.text === "string" ? payload.text : "",
        },
      };
    }, "deferred");
  }
  private markHandoffDelivered(threadId: string, turnId: string): void {
    const thread = this.options.threads.getThread(threadId);
    const handoff = recordValue(thread.policy.handoff);
    if (handoff.consumed === true || handoff.deliveredTurnId === turnId) return;
    this.options.db.transaction((db) => db.run(
      "UPDATE threads SET policy_json = ? WHERE id = ?",
      [JSON.stringify({ ...thread.policy, handoff: { ...handoff, deliveredTurnId: turnId } }), threadId],
    ), "immediate");
  }
  private bridgeInteractions(runtime?: SchedulerRuntime): void {
    const options = (runtime as { options?: Record<string, unknown> } | undefined)?.options;
    if (!options) return;
    const permission = options.onPermissionRequest;
    const elicitation = options.onElicitationRequest;
    const permissionTimeout = Number(options.permissionRequestTimeoutMs) || 125_000;
    const elicitationTimeout = Number(options.elicitationRequestTimeoutMs) || 305_000;
    options.onPermissionRequest = async (payload: Record<string, unknown>) => {
      const info = this.contextFor(String(payload.logicalSessionId), typeof payload.interactionId === "string" ? payload.interactionId : undefined);
      if (!info) return typeof permission === "function" ? permission(payload) : { outcome: "reject_once" };
      const offered = offeredPermissionKinds(payload.availableOutcomes);
      const answer = await this.openInteraction(info, "permission", String(payload.title ?? payload.kind ?? "Permission required"), String(payload.requestId ?? payload.interactionId ?? ""), permissionTimeout, offered, {
        ...(typeof payload.autoReviewReason === "string" ? { autoReviewReason: payload.autoReviewReason } : {}),
        ...(payload.autoReviewUnavailable === true ? { autoReviewUnavailable: true as const } : {}),
        ...(typeof payload.autoReviewUnavailableReason === "string" ? { autoReviewUnavailableReason: payload.autoReviewUnavailableReason as "no_available_model" | "quota_exhausted" | "timeout" | "configuration_unavailable" } : {}),
      });
      return { outcome: permissionOutcome(answer) };
    };
    options.onElicitationRequest = async (payload: Record<string, unknown>) => {
      const info = this.contextFor(String(payload.logicalSessionId), typeof payload.interactionId === "string" ? payload.interactionId : undefined);
      if (!info) return typeof elicitation === "function" ? elicitation(payload) : { action: "cancel" };
      const answer = await this.openInteraction(info, "question", "Agent requested input", String(payload.elicitationRequestId ?? payload.interactionId ?? ""), elicitationTimeout);
      return elicitationDecision(answer);
    };
  }
  private openInteraction(info: ExecutionContext, kind: InteractionPayload["kind"], prompt: string, id: string, timeoutMs: number, availableOutcomes?: OfferedPermissionOutcome[], autoReview?: { autoReviewReason?: string; autoReviewUnavailable?: true; autoReviewUnavailableReason?: "no_available_model" | "quota_exhausted" | "timeout" | "configuration_unavailable" }): Promise<unknown> {
    const payload = this.interactionPayload(info, {
      id: id && !this.pending.has(id) ? id : `${id || "in"}:${randomUUID()}`, kind, prompt,
      ...(availableOutcomes !== undefined ? { availableOutcomes } : {}),
      // PR-2: Tier-2 metadata rides the interaction event (forward-only).
      ...(autoReview?.autoReviewReason ? { autoReviewReason: autoReview.autoReviewReason } : {}),
      ...(autoReview?.autoReviewUnavailable ? { autoReviewUnavailable: true as const } : {}),
      ...(autoReview?.autoReviewUnavailableReason ? { autoReviewUnavailableReason: autoReview.autoReviewUnavailableReason } : {}),
    });
    this.options.db.transaction((db) => appendEvent(db, info.thread.id, {
      turnId: info.turn.id, workItemId: info.workItem.id, kind: "interaction", actor: "runtime", payload,
    }), "deferred");
    return new Promise<unknown>((resolve) => {
      const finish = (answer: unknown): void => {
        clearTimeout(timer);
        if (this.pending.get(payload.id)?.resolve === finish) this.pending.delete(payload.id);
        resolve(answer);
      };
      const timer = setTimeout(() => {
        const expired = { ...payload, status: "expired" as const };
        this.options.db.transaction((db) => appendEvent(db, info.thread.id, {
          turnId: info.turn.id, workItemId: info.workItem.id, kind: "interaction", actor: "system", payload: expired,
        }), "deferred");
        emitInteractionUpdated(this.options.ctx, toRpcInteraction(expired));
        finish({ action: "cancel" });
      }, timeoutMs);
      timer.unref?.();
      this.pending.set(payload.id, {
        threadId: info.thread.id,
        turnId: info.turn.id,
        attemptId: info.attempt.id,
        attemptGeneration: info.attempt.generation,
        payload,
        resolve: finish,
      });
      emitInteractionUpdated(this.options.ctx, toRpcInteraction(payload));
    });
  }
  private resolvePending(
    threadId: string,
    turnId: string,
    filter?: { workItemId?: string; attemptId?: string; attemptGeneration?: number },
  ): void {
    for (const [id, entry] of this.pending) {
      if (entry.threadId !== threadId || entry.turnId !== turnId) continue;
      if (filter?.workItemId !== undefined && entry.payload.workItemId !== filter.workItemId) continue;
      if (filter?.attemptId !== undefined && entry.attemptId !== filter.attemptId) continue;
      if (filter?.attemptGeneration !== undefined && entry.attemptGeneration !== filter.attemptGeneration) continue;
      const cancelled = { ...entry.payload, status: "cancelled" as const };
      const event = this.options.db.transaction((db) => appendEvent(db, threadId, {
        turnId, workItemId: entry.payload.workItemId, kind: "interaction", actor: "system", payload: cancelled,
      }), "deferred");
      emitThreadEvent(this.options.ctx, entry.payload.instanceId, toRpcEvent(event));
      emitInteractionUpdated(this.options.ctx, toRpcInteraction(cancelled));
      this.pending.delete(id);
      entry.resolve({ action: "cancel" });
    }
  }
  private recordStream(info: ExecutionContext, event: unknown): void {
    if (!this.streamStillActive(info)) return;
    const stream = recordValue(event);
    if (stream.type === "prompt.commands" && Array.isArray(stream.commands)) {
      rememberAgentCommands(info.instanceId, info.input.agent, info.input.cwd, stream.commands as AgentCommand[]);
    }
    if (stream.type === "interaction") {
      const payload = this.interactionPayload(info, recordValue(stream.interaction));
      const inserted = this.options.db.transaction((db) => appendEvent(db, info.thread.id, {
        turnId: info.turn.id, workItemId: info.workItem.id, kind: "interaction", actor: "runtime", payload,
      }), "deferred");
      this.emitEvent(info.instanceId, inserted);
      emitInteractionUpdated(this.options.ctx, toRpcInteraction(payload));
      return;
    }
    const inserted = this.options.db.transaction((db) => appendEvent(db, info.thread.id, {
      turnId: info.turn.id, workItemId: info.workItem.id, kind: "trace", actor: "runtime",
      payload: { stream: event, memberId: info.workItem.memberId },
    }), "deferred");
    this.emitEvent(info.instanceId, inserted);
  }
  private streamStillActive(info: ExecutionContext): boolean {
    return this.attemptStillActive(info.attempt.id, info.turn.clearEpoch, info.attempt.generation);
  }
  private interactionPayload(info: ExecutionContext, raw: Record<string, unknown>): InteractionPayload {
    const offered = offeredPermissionKinds(raw.availableOutcomes);
    return {
      id: typeof raw.id === "string" && raw.id.length > 0 ? raw.id : `in_${randomUUID()}`,
      instanceId: info.instanceId, threadId: info.thread.id, turnId: info.turn.id, workItemId: info.workItem.id,
      kind: raw.kind === "permission" || raw.kind === "approval" ? raw.kind : "question", status: "open",
      prompt: typeof raw.prompt === "string" ? raw.prompt : "Runtime input required",
      ...(offered !== undefined ? { availableOutcomes: offered } : {}),
      ...((this.options.teamProvider?.()?.isMemberThread(info.thread.id)
        ?? this.options.db.transaction((db) => isTeamMemberThread(db, info.thread.id), "deferred")) ? { teamMember: true } : {}),
      createdAt: new Date().toISOString(), ...(typeof raw.expiresAt === "string" ? { expiresAt: raw.expiresAt } : {}),
    };
  }
  private async cancelRuntime(info: ExecutionContext | { thread: Thread; memberId?: string; profileAgent?: string; driver?: string; cwd?: string }): Promise<boolean> {
    const exec: ExecutionContext | undefined = "input" in info ? info : undefined;
    const plain = exec ? undefined : (info as { thread: Thread; memberId?: string; profileAgent?: string; driver?: string; cwd?: string });
    const base = plain?.memberId ? `${info.thread.id}:${plain.memberId}` : info.thread.id;
    const sessionId = exec?.input.logicalSessionId
      ? exec.input.logicalSessionId
      : info.thread.clearEpoch > 0 ? `${base}:clear:${info.thread.clearEpoch}` : base;
    const profileAgent = exec ? exec.input.agent : plain?.profileAgent;
    const driver = exec ? exec.input.driver : plain?.driver;
    const cwd = exec ? exec.input.cwd : plain?.cwd;
    const input: EngineSessionInput = {
      agent: profileAgent ?? "codex", driver, cwd: cwd ?? process.cwd(),
      name: sessionId,
      logicalSessionId: sessionId,
      ...(exec?.input.executionInstanceId ? { executionInstanceId: exec.input.executionInstanceId } : {}),
    };
    if (exec?.abortController) exec.abortController.abort();
    const target = this.remoteTargetFor(input);
    if (target && this.options.getRemoteTransport?.()) {
      const cancelPromise = this.remoteRouterFor().cancel(this.remoteResolvedSession(input, target));
      if (exec) {
        exec.cancelOutcome ??= cancelPromise.then(
          (result) => {
            if (!result.cancelled) exec.deferredTurnCancel = true;
            return { ok: true as const, delivered: result.cancelled };
          },
          (error) => ({ ok: false as const, error }),
        );
      }
      const result = await cancelPromise;
      if (!result.cancelled && exec) exec.deferredTurnCancel = true;
      return result.cancelled;
    }
    try {
      if (!this.options.runtime?.cancel) return true;
      // Local cancellation keeps the full launch identity (model/effort/driver/cwd)
      // so warm-session resolution and compact matching are not erased by partial cancel input.
      await this.options.runtime.cancel(exec ? exec.input : input);
    } catch (error) { this.options.ctx.logger.debug(error); }
    return true;
  }
  /** Highest durable seq for a thread, used as the start of a publish window. */
  private latestSeq(threadId: string): number {
    return this.options.db.transaction((db) => db.get<{ seq: number | null }>(
      "SELECT MAX(seq) AS seq FROM events WHERE thread_id = ?", [threadId],
    )?.seq ?? 0, "deferred");
  }
  /** Publish every event written after `afterSeq`, in seq order. Concurrent
   *  writers may finish out of order, so a single `latestEvent` read can be
   *  overtaken by a sibling's write and drop a lifecycle frame; this window
   *  covers all of them, and the emitted-seq registry skips frames an earlier
   *  publisher (another member, a direct RPC emit, or a trace write) sent. */
  private emitPending(thread: Thread | undefined, afterSeq: number): void {
    if (!thread) return;
    const events = this.options.db.transaction((db) => eventsAfterSeq(db, thread.id, afterSeq), "deferred");
    if (events.length === 0) return;
    const instanceId = typeof thread.policy.instanceId === "string"
      ? thread.policy.instanceId
      : this.currentInstanceId();
    const normalized = this.normalizeInstance(instanceId);
    for (const event of events) {
      if (threadEventWasEmitted(this.options.ctx, thread.id, event.seq)) continue;
      this.emitEvent(normalized, event);
    }
  }
  private emitEvent(instanceId: string, event: Parameters<typeof toRpcEvent>[0]): void {
    emitThreadEvent(this.options.ctx, instanceId, toRpcEvent(event));
  }
  private currentInstanceId(): string {
    return this.options.getInstanceId?.() ?? this.options.instanceId;
  }
  private normalizeInstance(instanceId: string): string {
    return instanceId === "local" ? this.currentInstanceId() : instanceId;
  }
}
