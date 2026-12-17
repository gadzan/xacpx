import { randomUUID } from "node:crypto";
import { isAbsolute, resolve as resolvePath } from "node:path";
import type { EngineCompactOptions, EngineCompactResult, EnginePromptInput, EngineSessionInput } from "../../bridge/engine/runtime-engine-contract";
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
import type { Attempt, Claim, Thread, ThreadService, Turn, WorkItem, ThreadWorkItemSettledEvent } from "../types";
import { emitInteractionUpdated, emitThreadEvent, threadEventWasEmitted } from "./realtime";
import { appendEvent, attempt, eventsAfterSeq, memberProfile, messagePayload, recordValue, threadOfTurn, turn, workspace } from "./store";
import { toRpcEvent, toRpcInteraction, type InteractionPayload, type OfferedPermissionOutcome } from "./protocol";
const PERMISSION_OUTCOMES = ["allow_once", "allow_always", "reject_once", "reject_always", "cancel"] as const;
const OFFERED_PERMISSION_KINDS = ["allow_once", "allow_always", "reject_once", "reject_always"] as const;

/** The offered decisions the runtime reported. Only an explicit array reports
 *  an offer; a payload without it knows nothing, and must never be read as
 *  "this request offers nothing". */
function offeredPermissionKinds(value: unknown): OfferedPermissionOutcome[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return OFFERED_PERMISSION_KINDS.filter((kind) => value.includes(kind));
}
export type ThreadPermissionModeId = "default" | "acceptEdits" | "plan" | "bypassPermissions";

/** Map a per-thread UI permission mode onto xacpx's native permission resolver tuple. */
export function resolveThreadPermissionOverride(
  settings: Record<string, unknown> | undefined,
): Pick<EngineSessionInput, "permissionMode" | "permissionPolicy"> | undefined {
  const mode = settings?.permissionMode;
  if (mode === "default") return { permissionMode: "approve-reads" };
  if (mode === "acceptEdits") {
    return {
      permissionMode: "approve-reads",
      permissionPolicy: { autoApprove: ["read", "search", "edit", "write"] },
    };
  }
  if (mode === "plan") {
    return {
      permissionMode: "approve-reads",
      permissionPolicy: { autoApprove: ["read", "search"], defaultAction: "deny" },
    };
  }
  if (mode === "bypassPermissions") return { permissionMode: "approve-all" };
  return undefined;
}
function permissionOutcome(answer: unknown): typeof PERMISSION_OUTCOMES[number] {
  const value = typeof answer === "string" ? answer : recordValue(answer).outcome;
  return PERMISSION_OUTCOMES.includes(value as never) ? value as typeof PERMISSION_OUTCOMES[number] : "reject_once";
}
function elicitationDecision(answer: unknown): { action: "accept"; content?: Record<string, unknown> | null } | { action: "decline" } | { action: "cancel" } {
  if (typeof answer === "string") return { action: "accept", content: { value: answer } };
  const value = recordValue(answer);
  if (value.action === "decline" || value.action === "cancel") return { action: value.action };
  if (value.action === "accept") return { action: "accept", content: recordValue(value.content) };
  if (typeof answer === "object" && answer !== null) return { action: "accept", content: value };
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
  /** Live owner identity; the constructor-time `instanceId` is the fallback. */
  getInstanceId?: () => string;
  config?: AppConfig;
  runtimeRoot?: string;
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
  private readonly pending = new Map<string, { threadId: string; turnId: string; payload: InteractionPayload; resolve: (answer: unknown) => void }>();
  private timer?: ReturnType<typeof setInterval>;
  private stopped = false;
  private ticking = false;
  constructor(private readonly options: SchedulerOptions) {
    this.ownerId = `threads-scheduler:${options.instanceId}`;
    this.intervalMs = options.intervalMs ?? 200;
    this.leaseMs = options.leaseMs ?? 30_000;
    this.maxConcurrent = options.maxConcurrent ?? 4;
    this.bridgeInteractions(options.runtime);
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
    await Promise.allSettled([...this.claims.values()].map(async (claim) => { this.options.threads.cancel(claim.turnId); }));
    await Promise.allSettled([...this.contexts.values()].map(async (info) => {
      this.options.threads.cancel(info.turn.id);
      this.resolvePending(info.thread.id, info.turn.id, "cancel");
      await this.cancelRuntime(info);
    }));
    await Promise.allSettled([...this.compactions.values()].map((operation) => this.cancelCompaction(operation)));
    await Promise.race([
      Promise.allSettled([...this.active]),
      new Promise<void>((resolve) => { const timer = setTimeout(resolve, 250); timer.unref?.(); }),
    ]);
  }
  kick(): void { void this.tick(); }

  /** Read-only lookup for the in-process team-plan host; never exposes credentials. */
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
    this.options.threads.cancel(turnId);
    for (const info of infos) {
      this.resolvePending(info.thread.id, turnId, "cancel");
      await this.cancelRuntime(info);
      await this.notifyWorkItem(info, "cancelled").catch((error) => this.options.ctx.logger.debug(error));
    }
    this.emitPending(thread, before);
    return this.options.db.transaction((db) => turn(db, turnId), "deferred");
  }
  async cancelActiveThread(threadId: string, olderThanEpoch: number): Promise<void> {
    for (const info of [...this.contexts.values()]) {
      if (info.thread.id !== threadId || info.turn.clearEpoch >= olderThanEpoch) continue;
      this.resolvePending(threadId, info.turn.id, "cancel");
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
      this.resolvePending(info.thread.id, turnId, "cancel");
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
          managedRoot: pluginHost?.storageDir("plugin-attachments"),
        });
      }
      if (info.nativeAgentSessionId && info.runtime.resumeAgentSession) {
        await info.runtime.resumeAgentSession({ ...info.input, agentSessionId: info.nativeAgentSessionId });
      } else {
        await info.runtime.ensureSession?.(info.input);
      }
      if (!this.stillActive(claim)) return;
      this.markHandoffDelivered(info.thread.id, info.turn.id);
      const result = await info.runtime.prompt(info.input, (event) => this.recordStream(info, event));
      await this.settle(claim, info, "completed", { text: result.text });
    } catch (error) {
      await this.settleFailure(claim, { error: error instanceof Error ? error.message : String(error) });
    } finally {
      stopHeartbeat();
      this.contexts.delete(key);
    }
  }
  private stillActive(claim: Claim): boolean {
    return this.options.db.transaction((db) => {
      const row = db.get<{ attempt_status: string; turn_status: string; turn_epoch: number; thread_epoch: number }>(
        `SELECT a.status AS attempt_status, t.status AS turn_status, t.clear_epoch AS turn_epoch, th.clear_epoch AS thread_epoch
         FROM attempts a JOIN work_items w ON w.id = a.work_item_id JOIN turns t ON t.id = w.turn_id
         JOIN threads th ON th.id = t.thread_id WHERE a.id = ?`,
        [claim.attemptId],
      );
      return !!row && row.attempt_status === "started" && row.turn_status !== "cancelled"
        && row.turn_epoch === row.thread_epoch && claim.clearEpoch === row.thread_epoch;
    }, "deferred");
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
      await this.notifyWorkItem(info, status).catch((error) => this.options.ctx.logger.debug(error));
      this.emitPending(info.thread, before);
    } catch (error) { this.options.ctx.logger.debug(error); }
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
      const target: Record<string, unknown> = directed
        ? {
            ...(member.profile.agent ? { agent: member.profile.agent } : {}),
            ...(member.profile.model ? { model: member.profile.model } : {}),
            ...(member.profile.effort ? { effort: member.profile.effort } : {}),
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
      const permissionOverride = resolveThreadPermissionOverride(recordValue(thread.policy.settings));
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
      const answer = await this.openInteraction(info, "permission", String(payload.title ?? payload.kind ?? "Permission required"), String(payload.requestId ?? payload.interactionId ?? ""), permissionTimeout, offered);
      return { outcome: permissionOutcome(answer) };
    };
    options.onElicitationRequest = async (payload: Record<string, unknown>) => {
      const info = this.contextFor(String(payload.logicalSessionId), typeof payload.interactionId === "string" ? payload.interactionId : undefined);
      if (!info) return typeof elicitation === "function" ? elicitation(payload) : { action: "cancel" };
      const answer = await this.openInteraction(info, "question", "Agent requested input", String(payload.elicitationRequestId ?? payload.interactionId ?? ""), elicitationTimeout);
      return elicitationDecision(answer);
    };
  }
  private openInteraction(info: ExecutionContext, kind: InteractionPayload["kind"], prompt: string, id: string, timeoutMs: number, availableOutcomes?: OfferedPermissionOutcome[]): Promise<unknown> {
    const payload = this.interactionPayload(info, {
      id: id && !this.pending.has(id) ? id : `${id || "in"}:${randomUUID()}`, kind, prompt,
      ...(availableOutcomes !== undefined ? { availableOutcomes } : {}),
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
        finish("cancel");
      }, timeoutMs);
      timer.unref?.();
      this.pending.set(payload.id, { threadId: info.thread.id, turnId: info.turn.id, payload, resolve: finish });
      emitInteractionUpdated(this.options.ctx, toRpcInteraction(payload));
    });
  }
  private resolvePending(threadId: string, turnId: string, answer: unknown): void {
    for (const [id, entry] of this.pending) {
      if (entry.threadId !== threadId || entry.turnId !== turnId) continue;
      const cancelled = { ...entry.payload, status: "cancelled" as const };
      const event = this.options.db.transaction((db) => appendEvent(db, threadId, {
        turnId, workItemId: entry.payload.workItemId, kind: "interaction", actor: "system", payload: cancelled,
      }), "deferred");
      emitThreadEvent(this.options.ctx, entry.payload.instanceId, toRpcEvent(event));
      emitInteractionUpdated(this.options.ctx, toRpcInteraction(cancelled));
      this.pending.delete(id);
      entry.resolve(answer);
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
    return this.options.db.transaction((db) => {
      const row = db.get<{ attempt_status: string; turn_status: string; turn_epoch: number; thread_epoch: number }>(
        `SELECT a.status AS attempt_status, t.status AS turn_status, t.clear_epoch AS turn_epoch, th.clear_epoch AS thread_epoch
         FROM attempts a JOIN work_items w ON w.id = a.work_item_id JOIN turns t ON t.id = w.turn_id
         JOIN threads th ON th.id = t.thread_id WHERE a.id = ?`,
        [info.attempt.id],
      );
      return !!row && row.attempt_status === "started" && row.turn_status !== "cancelled"
        && row.turn_epoch === row.thread_epoch && info.turn.clearEpoch === row.thread_epoch;
    }, "deferred");
  }
  private interactionPayload(info: ExecutionContext, raw: Record<string, unknown>): InteractionPayload {
    const offered = offeredPermissionKinds(raw.availableOutcomes);
    return {
      id: typeof raw.id === "string" && raw.id.length > 0 ? raw.id : `in_${randomUUID()}`,
      instanceId: info.instanceId, threadId: info.thread.id, turnId: info.turn.id, workItemId: info.workItem.id,
      kind: raw.kind === "permission" || raw.kind === "approval" ? raw.kind : "question", status: "open",
      prompt: typeof raw.prompt === "string" ? raw.prompt : "Runtime input required",
      ...(offered !== undefined ? { availableOutcomes: offered } : {}),
      createdAt: new Date().toISOString(), ...(typeof raw.expiresAt === "string" ? { expiresAt: raw.expiresAt } : {}),
    };
  }
  private async cancelRuntime(info: ExecutionContext | { thread: Thread; memberId?: string; profileAgent?: string; driver?: string; cwd?: string }): Promise<void> {
    if (!this.options.runtime?.cancel) return;
    try {
      if ("input" in info) {
        await this.options.runtime.cancel(info.input);
        return;
      }
      const plain = info as { thread: Thread; memberId?: string; profileAgent?: string; driver?: string; cwd?: string };
      const base = plain.memberId ? `${info.thread.id}:${plain.memberId}` : info.thread.id;
      const sessionId = info.thread.clearEpoch > 0 ? `${base}:clear:${info.thread.clearEpoch}` : base;
      await this.options.runtime.cancel({
        agent: plain.profileAgent ?? "codex", driver: plain.driver, cwd: plain.cwd ?? process.cwd(),
        name: sessionId,
        logicalSessionId: sessionId,
      });
    } catch (error) { this.options.ctx.logger.debug(error); }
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
