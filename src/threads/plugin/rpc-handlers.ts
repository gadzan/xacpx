import { createHash } from "node:crypto";
import { isAbsolute, resolve as resolvePath } from "node:path";
import { CORE_RPCS, RpcError, type CoreRpcInput, type CoreRpcName, type CoreRpcOutput, type JsonValue, type Policy, type SwitchTarget } from "@ganglion/xacpx-relay-protocol";
import type { EngineSessionInput } from "../../bridge/engine/runtime-engine-contract";
import { getAgentTemplate } from "../../config/agent-templates";
import type { AppConfig } from "../../config/types";
import type { Context } from "../../kernel/context";
import type { KernelExtensionRegistry } from "../../kernel/extensions";
import type { DbService, DbSession } from "../db";
import { toThread, toTurn, type ThreadRow, type TurnRow } from "../rows";
import { aggregateTurnStatus, assertTurnTransition, isTurnTerminal } from "../transitions";
import { validateTurnAttachmentPaths } from "../attachment-guard";
import type { DirectedDeliveryInput, DirectedDeliveryResult, Thread, ThreadService } from "../types";
import { pendingSwitchState, threadHasConversation } from "../thread-service";
import { appendEvent, attempts, countTurnEvents, decodeTurnCursor, encodeTurnCursor, eventById, firstProfileId, interactionEvent, interactionEvents, latestEvent, listThreadEvents, listTraceEvents, memberProfile, memberProfileRows, messageEvent, messagePayload, messageText, profile, queueItems, turn, turnByRequest, workItems, members, recordValue, workspace } from "./store";
import { toRpcAttempt, toRpcEvent, toRpcInteraction, toRpcMember, toRpcPolicy, toRpcThread, toRpcTurn, toRpcWorkItem, threadInstance, type InteractionPayload } from "./protocol";
import { MAX_HOOK_INPUT_CHARS } from "./limits";
import { emitInteractionUpdated, emitThreadEvent } from "./realtime";
import { canonicalPermissionAnswer } from "./permission-answer";
import type { SchedulerRuntime, TurnScheduler } from "./turn-scheduler";
type Handler<K extends CoreRpcName> = (input: CoreRpcInput<K>) => CoreRpcOutput<K> | Promise<CoreRpcOutput<K>>;
export interface ThreadRpcDependencies {
  ctx: Context;
  db: DbService;
  threads: ThreadService;
  instanceId: string;
  getInstanceId?: () => string;
  config?: AppConfig;
  runtime?: SchedulerRuntime;
  scheduler?: TurnScheduler;
  beforeThreadDelete?: (threadId: string, mode: "detach" | "delete") => Promise<void> | void;
  beforeThreadArchive?: (threadId: string, archived: boolean) => Promise<void> | void;
}
const now = (): string => new Date().toISOString();
type CompactUnavailableReason =
  | "thread-unavailable"
  | "remote-unavailable"
  | "runtime-busy"
  | "pending-switch"
  | "ambiguous-target"
  | "no-warm-session"
  | "compact-unsupported";
interface CompactResolutionFailure {
  ok: false;
  reason: CompactUnavailableReason;
  message: string;
}
interface CompactSnapshot {
  ok: true;
  thread: Thread;
  clearEpoch: number;
  memberId: string;
  agent: string;
  model?: string;
  effort?: string;
  driver?: string;
  cwd: string;
  sessionPrefix: string;
}
type CompactResolution = CompactResolutionFailure | (CompactSnapshot & { sessionInput: EngineSessionInput });
function failureSummary(reason: CompactUnavailableReason): string {
  return reason;
}
export class ThreadRpcHandlers {
  constructor(private readonly deps: ThreadRpcDependencies) {}
  /**
   * Host-only port: deliver one prompt to an explicitly verified member.
   * No public RPC exposes this path; client input never chooses the member.
   */
  async deliverDirectedMember(input: DirectedDeliveryInput): Promise<DirectedDeliveryResult> {
    const thread = this.requireThread(input.threadId, input.instanceId);
    const target = this.deps.db.transaction((db) => {
      const member = db.get<{ id: string; profile_id: string; role: string; enabled: number }>(
        "SELECT id, profile_id, role, enabled FROM members WHERE id = ? AND thread_id = ?",
        [input.memberId, thread.id],
      );
      if (!member) return undefined;
      const targetProfile = db.get<{ removal_phase: string; agent: string }>(
        "SELECT removal_phase, agent FROM profiles WHERE id = ?", [member.profile_id],
      );
      return { member, profile: targetProfile };
    }, "deferred");
    if (!target || target.member.enabled !== 1) {
      throw new RpcError("invalid-target-member", "directed target is not an enabled member of this thread");
    }
    if (target.member.role !== "lead" && target.member.role !== "member") {
      throw new RpcError("member-not-qualified", "observer is not a qualified directed target");
    }
    if (!target.profile || ["deleting", "indeterminate", "retired"].includes(target.profile.removal_phase)) {
      throw new RpcError("invalid-target-member", "directed target profile is no longer usable");
    }
    if (!target.profile.agent || target.profile.agent.trim().length === 0) {
      throw new RpcError("invalid-target-member", "directed target profile has no agent identity");
    }
    const extensions = this.deps.ctx.get("kernelExtensions", false) as KernelExtensionRegistry | undefined;
    await extensions?.validateThreadDispatch({
      instanceId: input.instanceId, threadId: thread.id, kind: thread.kind,
      policy: thread.policy as Record<string, unknown>, text: input.text,
    });
    await extensions?.validateThreadMemberDispatch({
      instanceId: input.instanceId, threadId: thread.id, kind: thread.kind,
      ...(thread.parentThreadId ? { parentThreadId: thread.parentThreadId } : {}),
      memberId: target.member.id, profileId: target.member.profile_id,
    });
    let accepted: { turnId: string; replayed: boolean };
    try {
      accepted = this.deps.threads.accept({
        threadId: thread.id,
        memberId: target.member.id,
        text: input.text,
        kind: "prompt",
        scope: "host-directed",
        source: input.source ?? "host",
        requestId: input.requestId,
        directedMemberId: target.member.id,
        payload: { ...(input.metadata ?? {}), source: input.source ?? "host" },
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (message.includes("fingerprint conflict")) throw new RpcError("idempotency-conflict", message);
      if (message.includes("member is disabled") || message.includes("profile removal barrier")
        || message.includes("directed member must match")) {
        throw new RpcError("invalid-target-member", message);
      }
      if (message.includes("archived") || message.includes("deleting")) {
        throw new RpcError("thread-unavailable", message);
      }
      throw error;
    }
    const record = this.deps.db.transaction((db) => ({
      turn: turn(db, accepted.turnId),
      event: messageEvent(db, accepted.turnId),
      workItem: db.get<{ id: string }>(
        "SELECT id FROM work_items WHERE turn_id = ? AND member_id = ? ORDER BY round, created_at, id LIMIT 1",
        [accepted.turnId, target.member.id],
      ),
    }), "deferred");
    if (!record.turn || !record.event || !record.workItem) {
      throw new RpcError("directed-delivery-failed", "directed turn was not persisted for its target");
    }
    if (!accepted.replayed) {
      this.emitEvent(thread, record.event);
      this.deps.scheduler?.kick();
    }
    return {
      turnId: accepted.turnId,
      workItemId: record.workItem.id,
      memberId: target.member.id,
      replayed: accepted.replayed,
    };
  }

  registerAll(): void {
    this.register("threads.list", (input) => this.listThreads(input));
    this.register("threads.get", (input) => ({ thread: this.threadOutput(this.requireThread(input.threadId, input.instanceId)) }));
    this.register("threads.create", (input) => this.createThread(input));
    this.register("threads.update", (input) => this.updateThread(input));
    this.register("threads.archive", (input) => this.archiveThread(input));
    this.register("threads.delete", (input) => this.deleteThread(input));
    this.register("threads.fork", (input) => this.forkThread(input));
    this.register("threads.switch.set", (input) => this.setSwitch(input));
    this.register("threads.switch.cancel", (input) => this.cancelSwitch(input));
    this.register("threads.timeline.get", (input) => this.timeline(input));
    this.register("turns.send", (input) => this.sendTurn(input));
    this.register("turns.cancel", (input) => this.cancelTurn(input));
    this.register("turns.compact", (input) => this.compactTurn(input));
    this.register("turns.compact.status", (input) => this.compactStatus(input));
    this.register("turns.queue.list", (input) => this.turnsQueueList(input));
    this.register("turns.queue.cancel", (input) => this.cancelQueueItem(input));
    this.register("turns.queue.edit", (input) => this.editQueueItem(input));
    this.register("turns.queue.move", (input) => this.moveQueueItem(input));
    this.register("turns.queue.pause", (input) => this.setQueuePaused(input));
    this.register("turns.queue.merge", (input) => this.mergeQueueItems(input));
    this.register("turns.runs.list", (input) => this.listRuns(input));
    this.register("turns.runs.get", (input) => this.getRun(input));
    this.register("turns.trace.get", (input) => this.getTrace(input));
    this.register("interactions.list", (input) => this.listInteractions(input));
    this.register("interactions.respond", (input) => this.respondInteraction(input));
    this.register("participants.list", (input) => this.listParticipants(input));
    this.register("participants.mutate", (input) => this.mutateParticipant(input));
    this.register("participants.remove", (input) => this.removeParticipant(input));
    this.register("policies.get", (input) => ({ policy: toRpcPolicy(this.requireThread(input.threadId, input.instanceId).policy) }));
    this.register("policies.update", (input) => this.updatePolicy(input));
  }
  private register<K extends CoreRpcName>(name: K, handler: Handler<K>): void {
    this.deps.ctx.rpc.register(CORE_RPCS[name] as never, handler as never);
  }
  private listThreads(input: CoreRpcInput<"threads.list">): CoreRpcOutput<"threads.list"> {
    const cursor = input.cursor ? decodeTurnCursor(input.cursor) : undefined;
    const requestedInstanceId = this.normalizeInstance(input.instanceId);
    const all = this.deps.db.transaction((db) => db.all<Parameters<typeof toThread>[0]>(
      "SELECT * FROM threads ORDER BY updated_at DESC, id DESC",
    ).map(toThread), "deferred")
      .filter((thread) => {
        const policyInstanceId = typeof thread.policy.instanceId === "string" ? thread.policy.instanceId : undefined;
        return !requestedInstanceId || !policyInstanceId
          || this.normalizeInstance(policyInstanceId) === requestedInstanceId;
      })
      .filter((thread) => !input.kind || thread.kind === input.kind)
      .filter((thread) => (thread.usage ?? "chat") === (input.usage ?? "chat"));
    const filtered = cursor
      ? all.filter((thread) => thread.updatedAt < cursor.createdAt
        || (thread.updatedAt === cursor.createdAt && thread.id < cursor.id))
      : all;
    const limit = input.limit ?? 50;
    const page = filtered.slice(0, limit);
    return {
      items: page.map((thread) => this.threadOutput(thread, false)),
      ...(filtered.length > limit && page.length > 0 ? { nextCursor: encodeURIComponent(`${page[page.length - 1]!.updatedAt}|${page[page.length - 1]!.id}`) } : {}),
    };
  }
  private createThread(input: CoreRpcInput<"threads.create">): CoreRpcOutput<"threads.create"> {
    const instanceId = this.normalizeInstance(input.instanceId)!;
    const workspaceId = input.workspace ?? `ws_${instanceId}`;
    const normalizedTarget = this.normalizeTarget(input.target);
    // Only synthesize a target when no existing Bot profile could disagree
    // with input.agent; an explicit target always wins (Bot model/effort).
    const initialTarget: SwitchTarget | undefined = normalizedTarget
      ?? (!input.botId && input.agent && input.kind !== "group" ? { agent: input.agent } : undefined);
    const profileId = input.botId ?? input.agent ?? initialTarget?.agent;
    const agentName = input.agent ?? initialTarget?.agent ?? "codex";
    const driver = this.deps.config?.agents?.[agentName]?.driver ?? getAgentTemplate(agentName)?.driver ?? "codex";
    const executionInstanceId = input.executionInstanceId
      ? this.normalizeInstance(input.executionInstanceId)
      : initialTarget?.executionInstanceId;
    const bundle = this.deps.threads.createBundle({
      ownerInstanceId: instanceId,
      thread: {
        kind: input.kind,
        ...(input.parentThreadId ? { parentThreadId: input.parentThreadId } : {}),
        title: input.title ?? `${input.kind} thread`,
        ...(initialTarget ? { policy: { switch: initialTarget } } : {}),
        ...(executionInstanceId ? { executionInstanceId } : {}),
      },
      workspace: {
        ensure: {
          id: workspaceId,
          name: workspaceId,
          path: process.cwd(),
          kind: "registered",
          executionInstanceId: instanceId,
        },
      },
      members: profileId
        ? [{
          profile: {
            ensure: {
              id: profileId,
              name: profileId,
              agent: agentName,
              driver,
            },
          },
          role: "lead",
        }]
        : [],
    });
    this.emitEvent(bundle.thread, bundle.event);
    return { thread: this.threadOutput(bundle.thread) };
  }
  private async updateThread(input: CoreRpcInput<"threads.update">): Promise<CoreRpcOutput<"threads.update">> {
    let thread = this.requireThread(input.threadId, input.instanceId);
    this.assertRevision(thread, input.expectedRevision);
    const settings = recordValue(input.settings);
    const clear = Boolean(settings.clear);
    const rest = Object.fromEntries(Object.entries(settings).filter(([key]) => key !== "clear"));
    if (input.title !== undefined || Object.keys(rest).length > 0) {
      thread = this.deps.db.transaction((db) => {
        const timestamp = now();
        const nextSettings = { ...recordValue(thread.policy.settings), ...rest };
        // TOPIC-004: an explicit manual title closes any pending auto-title
        // marker; updates that omit `title` (policy/settings/workspace/agent)
        // must leave the pending marker untouched.
        const clearsAutoTitle = input.title !== undefined
          && Object.keys(recordValue(thread.policy.autoTitle)).length > 0;
        const policy = {
          ...thread.policy,
          ...(Object.keys(rest).length > 0 ? { settings: nextSettings } : {}),
          ...(clearsAutoTitle ? { autoTitle: { pending: false, untitled: false } } : {}),
        };
        const changed = db.run(
          `UPDATE threads SET title = ?, policy_json = ?, revision = revision + 1, updated_at = ?
           WHERE id = ? AND revision = ?`,
          [input.title ?? thread.title, JSON.stringify(policy), timestamp, thread.id, thread.revision],
        );
        if (Number(changed.changes) !== 1) throw new RpcError("revision-conflict", "thread revision changed");
        return { ...thread, title: input.title ?? thread.title, policy, revision: thread.revision + 1, updatedAt: timestamp };
      });
      thread = this.appendLifecycle(thread, "thread.updated", { title: input.title, settings: rest });
    }
    if (clear) {
      const expectedForClear = input.expectedRevision === undefined ? undefined : thread.revision;
      const latest = this.deps.threads.getThread(thread.id);
      this.assertRevision(latest, expectedForClear);
      thread = this.deps.threads.clear(latest.id);
      this.emitLatest(thread);
      await this.deps.scheduler?.cancelActiveThread(thread.id, thread.clearEpoch);
    }
    return { thread: this.threadOutput(thread) };
  }
  private async archiveThread(input: CoreRpcInput<"threads.archive">): Promise<CoreRpcOutput<"threads.archive">> {
    const thread = this.requireThread(input.threadId, input.instanceId);
    this.assertRevision(thread, input.expectedRevision);
    this.deps.threads.assertArchiveAllowed(thread.id, input.archived);
    await this.deps.beforeThreadArchive?.(thread.id, input.archived);
    const archived = this.deps.threads.archive(thread.id, input.archived);
    this.emitLatest(archived);
    if (input.archived) await this.deps.scheduler?.cancelThreadCompactions(thread.id);
    return { thread: this.threadOutput(archived) };
  }
  private async deleteThread(input: CoreRpcInput<"threads.delete">): Promise<CoreRpcOutput<"threads.delete">> {
    const thread = this.requireThread(input.threadId, input.instanceId);
    this.assertRevision(thread, input.expectedRevision);
    this.deps.threads.assertDeleteAllowed(thread.id, input.mode);
    await this.deps.beforeThreadDelete?.(thread.id, input.mode);
    this.deps.threads.delete(thread.id, input.mode);
    // Detach only clears parent_thread_id; the thread and its warm session identity stay unchanged.
    if (input.mode !== "detach") await this.deps.scheduler?.cancelThreadCompactions(thread.id);
    return { ok: true };
  }
  private forkThread(input: CoreRpcInput<"threads.fork">): CoreRpcOutput<"threads.fork"> {
    const source = this.requireThread(input.threadId, input.instanceId);
    const boundary = this.forkBoundary(source.id, input.atMessageId, input.atRunId);
    const title = (input.title?.trim() || `${source.title} (fork)`).slice(0, 500);
    const forked = this.deps.threads.fork({
      sourceThreadId: source.id,
      ...(boundary !== undefined ? { throughSeq: boundary } : {}),
      title,
      ...(input.executionInstanceId !== undefined
        ? { executionInstanceId: this.normalizeInstance(input.executionInstanceId) }
        : {}),
      ...(input.targetAgent !== undefined ? { targetAgent: input.targetAgent } : {}),
      ...(input.targetKind !== undefined ? { targetKind: input.targetKind } : {}),
      ...(input.handoffMode !== undefined ? { handoffMode: input.handoffMode } : {}),
      ...(input.detachParent !== undefined ? { detachParent: input.detachParent } : {}),
    });
    const thread = this.deps.threads.getThread(forked.threadId);
    this.emitLatest(thread);
    return { thread: this.threadOutput(thread) };
  }
  private setSwitch(input: CoreRpcInput<"threads.switch.set">): CoreRpcOutput<"threads.switch.set"> {
    const thread = this.requireThread(input.threadId, input.instanceId);
    this.assertRevision(thread, input.expectedRevision);
    const updated = this.deps.threads.switchSet(thread.id, this.normalizeTarget(input.target, thread));
    if (updated.nextSeq > thread.nextSeq) this.emitLatest(updated);
    return { thread: this.threadOutput(updated) };
  }
  private cancelSwitch(input: CoreRpcInput<"threads.switch.cancel">): CoreRpcOutput<"threads.switch.cancel"> {
    const thread = this.requireThread(input.threadId, input.instanceId);
    this.assertRevision(thread, input.revision);
    const updated = this.deps.threads.switchCancel(thread.id);
    this.emitLatest(updated);
    return { thread: this.threadOutput(updated) };
  }
  private timeline(input: CoreRpcInput<"threads.timeline.get">): CoreRpcOutput<"threads.timeline.get"> {
    const thread = this.requireThread(input.threadId, input.instanceId);
    const limit = input.limit ?? 50;
    const page = this.deps.db.transaction((db) => listThreadEvents(db, {
      threadId: thread.id,
      limit,
      ...(input.beforeSeq !== undefined ? { beforeSeq: input.beforeSeq } : {}),
      ...(input.afterSeq !== undefined ? { afterSeq: input.afterSeq } : {}),
    }), "deferred");
    const next = page.hasMore
      ? input.afterSeq !== undefined ? page.events.at(-1)?.seq : page.events[0]?.seq
      : undefined;
    return {
      events: page.events.map(toRpcEvent),
      ...(next !== undefined ? { nextSeq: next } : {}),
      hasMore: page.hasMore,
      clearEpoch: thread.clearEpoch,
      revision: thread.revision,
    };
  }
  private async sendTurn(input: CoreRpcInput<"turns.send">): Promise<CoreRpcOutput<"turns.send">> {
    const thread = this.requireThread(input.threadId, input.instanceId);
    const extensions = this.deps.ctx.get("kernelExtensions", false) as KernelExtensionRegistry | undefined;
    await extensions?.validateThreadDispatch({
      instanceId: input.instanceId, threadId: thread.id, kind: thread.kind,
      policy: thread.policy as Record<string, unknown>, text: input.text,
    });
    await this.validateAttachments(thread, input.attachments);
    const switchTarget = recordValue(thread.switchTarget);
    const target = this.normalizeTarget(input.target ?? (typeof switchTarget.agent === "string" ? switchTarget as SwitchTarget : undefined));
    const member = this.sendMember(thread, target);
    const accepted = this.deps.threads.accept({
      threadId: thread.id,
      memberId: member,
      text: input.text,
      kind: "prompt",
      scope: "rpc",
      source: "turns.send",
      requestId: input.requestId,
      payload: {
        ...(input.requestId?.startsWith("schedule:") ? { source: "scheduler" } : {}),
        ...(input.attachments ? { attachments: input.attachments } : {}),
        ...(input.mentions ? { mentions: input.mentions } : {}),
        ...(target ? { target } : {}),
      },
    });
    const foundTurn = this.deps.db.transaction((db) => turn(db, accepted.turnId), "deferred");
    if (!foundTurn) throw new RpcError("not-found", "turn was not created");
    const event = this.deps.db.transaction((db) => messageEvent(db, foundTurn.id), "deferred");
    if (!event) throw new RpcError("not-found", "message event was not created");
    this.emitEvent(thread, event);
    this.deps.scheduler?.kick();
    return {
      turn: toRpcTurn(foundTurn, event.id === undefined ? undefined : String(event.id)),
      event: toRpcEvent(event),
    };
  }
  private compactFailure(reason: CompactUnavailableReason, message: string): CompactResolutionFailure {
    return { ok: false, reason, message };
  }

  private compactError(failure: CompactResolutionFailure): RpcError {
    if (failure.reason === "thread-unavailable" || failure.reason === "remote-unavailable" || failure.reason === "runtime-busy") {
      return new RpcError(failure.reason, failure.message);
    }
    return new RpcError("compact-unsupported", failure.message);
  }

  private threadStillCurrent(db: DbSession, threadId: string, clearEpoch: number): Thread | undefined {
    const row = db.get<ThreadRow>("SELECT * FROM threads WHERE id = ?", [threadId]);
    if (!row) return undefined;
    const current = toThread(row);
    if (current.archived || current.policy.status === "deleting" || current.clearEpoch !== clearEpoch) return undefined;
    return current;
  }

  private async resolveCompactContext(threadId: string, instanceId: string): Promise<CompactResolution> {
    const thread = this.requireThread(threadId, instanceId);
    if (thread.archived || thread.policy.status === "deleting") {
      return this.compactFailure("thread-unavailable", "thread is not active");
    }
    const declaredTarget = recordValue(thread.switchTarget);
    const declaredRawInstance = typeof declaredTarget.executionInstanceId === "string"
      ? declaredTarget.executionInstanceId
      : thread.executionInstanceId;
    const declaredInstanceId = declaredRawInstance === "local" ? this.currentInstanceId() : declaredRawInstance;
    if (declaredInstanceId && declaredInstanceId !== this.currentInstanceId()) {
      return this.compactFailure("remote-unavailable", `context compaction is not available for remote execution target "${declaredInstanceId}"`);
    }
    const snapshot = this.deps.db.transaction((db): CompactResolutionFailure | CompactSnapshot => {
      if (pendingSwitchState(db, thread.id).pending) {
        return this.compactFailure("pending-switch", "apply or cancel the pending switch before compacting");
      }
      const active = db.all<{ status: string }>(
        "SELECT status FROM turns WHERE thread_id = ?", [thread.id],
      ).some((row) => !isTurnTerminal(row.status as never));
      if (active) {
        return this.compactFailure("runtime-busy", "cannot compact while a turn is queued or running");
      }
      const latestTurnRow = db.get<TurnRow>(
        "SELECT * FROM turns WHERE thread_id = ? AND clear_epoch = ? ORDER BY created_at DESC, rowid DESC LIMIT 1",
        [thread.id, thread.clearEpoch],
      );
      if (!latestTurnRow) {
        const rawInstance = thread.executionInstanceId;
        const targetInstance = rawInstance === "local" ? this.currentInstanceId() : rawInstance;
        if (targetInstance && targetInstance !== this.currentInstanceId()) {
          return this.compactFailure("remote-unavailable", `context compaction is not available for remote execution target "${targetInstance}"`);
        }
        return this.compactFailure("no-warm-session", "thread has no applied turn with a warm session");
      }
      const latestTurn = toTurn(latestTurnRow);
      const turnItems = workItems(db, latestTurn.id);
      if (turnItems.length !== 1) {
        return this.compactFailure("ambiguous-target", "current turn has multiple members; compaction target is ambiguous");
      }
      const item = turnItems[0]!;
      if (latestTurn.directedMemberId !== undefined && latestTurn.directedMemberId !== item.memberId) {
        return this.compactFailure("ambiguous-target", "directed turn target does not match its member");
      }
      const found = memberProfile(db, item.memberId);
      if (!found || !found.member.enabled) {
        return this.compactFailure("compact-unsupported", "current target member is unavailable");
      }
      const payload = messagePayload(db, latestTurn.id);
      const metadata = recordValue(payload.metadata);
      const switchTarget = recordValue(thread.switchTarget);
      const directed = latestTurn.directedMemberId !== undefined;
      const target: Record<string, unknown> = directed
        ? {
            ...(found.profile.agent ? { agent: found.profile.agent } : {}),
            ...(found.profile.model ? { model: found.profile.model } : {}),
            ...(found.profile.effort ? { effort: found.profile.effort } : {}),
            ...(typeof switchTarget.executionInstanceId === "string"
              ? { executionInstanceId: switchTarget.executionInstanceId }
              : {}),
          }
        : { ...switchTarget, ...recordValue(metadata.target) };
      const rawInstance = typeof target.executionInstanceId === "string"
        ? target.executionInstanceId
        : thread.executionInstanceId;
      const targetInstanceId = rawInstance === "local" ? this.currentInstanceId() : rawInstance;
      if (targetInstanceId && targetInstanceId !== this.currentInstanceId()) {
        return this.compactFailure("remote-unavailable", `context compaction is not available for remote execution target "${targetInstanceId}"`);
      }
      const agentName = typeof target.agent === "string" && target.agent.length > 0
        ? target.agent
        : found.profile.agent;
      const agentConfig = this.deps.config?.agents?.[agentName];
      const template = agentConfig ?? getAgentTemplate(agentName);
      const driver = agentConfig?.driver ?? template?.driver ?? found.profile.driver ?? thread.executionDriver ?? agentName;
      const model = typeof target.model === "string" ? target.model : found.profile.model;
      const effort = typeof target.effort === "string" ? target.effort : found.profile.effort;
      const boundWorktree = recordValue(thread.policy.worktree);
      const boundPath = typeof boundWorktree.path === "string" && isAbsolute(boundWorktree.path) && !boundWorktree.path.includes("\0")
        ? boundWorktree.path : undefined;
      const ws = workspace(db, thread.workspaceId);
      const cwd = boundPath ? resolvePath(boundPath) : ws?.path ?? process.cwd();
      const sessionPrefix = thread.clearEpoch > 0
        ? `${thread.id}:${item.memberId}:clear:${thread.clearEpoch}`
        : `${thread.id}:${item.memberId}`;
      return {
        ok: true as const,
        thread,
        clearEpoch: thread.clearEpoch,
        memberId: item.memberId,
        agent: agentName,
        ...(model !== undefined ? { model } : {}),
        ...(effort !== undefined ? { effort } : {}),
        driver,
        cwd,
        sessionPrefix,
      };
    }, "deferred");
    if (!snapshot.ok) return snapshot;
    const runtime = this.deps.runtime;
    if (!runtime?.resolveWarmSession || !runtime.inspectCompact) {
      return this.compactFailure("compact-unsupported", "this runtime cannot resolve the current warm session");
    }
    const resolved = await runtime.resolveWarmSession({
      sessionPrefix: snapshot.sessionPrefix,
      agent: snapshot.agent,
      ...(snapshot.driver !== undefined ? { driver: snapshot.driver } : {}),
      cwd: snapshot.cwd,
      ...(snapshot.model !== undefined ? { model: snapshot.model } : {}),
      ...(snapshot.effort !== undefined ? { effort: snapshot.effort } : {}),
    });
    if (resolved.matches.length === 0) {
      return this.compactFailure("no-warm-session", "the current target has no warm runtime session");
    }
    if (resolved.matches.length > 1) {
      return this.compactFailure("ambiguous-target", "multiple warm sessions match the current target");
    }
    const sessionInput = resolved.matches[0]!;
    const inspection = await runtime.inspectCompact(sessionInput);
    if (!inspection.available) {
      const reason: CompactUnavailableReason = inspection.reason === "remote-unavailable"
        ? "remote-unavailable"
        : inspection.reason === "runtime-busy"
          ? "runtime-busy"
          : inspection.reason === "no-warm-session"
            ? "no-warm-session"
            : "compact-unsupported";
      return this.compactFailure(reason, `current warm session cannot compact (${failureSummary(reason)})`);
    }
    const rechecked = this.deps.db.transaction((db): { ok: true; thread: Thread } | CompactResolutionFailure => {
      const current = this.threadStillCurrent(db, snapshot.thread.id, snapshot.clearEpoch);
      if (!current) {
        return this.compactFailure("thread-unavailable", "thread changed while resolving the warm session");
      }
      if (pendingSwitchState(db, current.id).pending) {
        return this.compactFailure("pending-switch", "apply or cancel the pending switch before compacting");
      }
      const active = db.all<{ status: string }>(
        "SELECT status FROM turns WHERE thread_id = ?", [current.id],
      ).some((row) => !isTurnTerminal(row.status as never));
      if (active) {
        return this.compactFailure("runtime-busy", "cannot compact while a turn is queued or running");
      }
      return { ok: true, thread: current };
    }, "deferred");
    if (!rechecked.ok) return rechecked;
    return { ...snapshot, thread: rechecked.thread, sessionInput };
  }

  private async compactStatus(input: CoreRpcInput<"turns.compact.status">): Promise<CoreRpcOutput<"turns.compact.status">> {
    let resolved: CompactResolution;
    try {
      resolved = await this.resolveCompactContext(input.threadId, input.instanceId);
    } catch (error) {
      if (error instanceof RpcError && error.code === "not-found") {
        return { available: false, reason: "thread-unavailable" };
      }
      throw error;
    }
    if (!resolved.ok) return { available: false, reason: resolved.reason };
    return { available: true };
  }

  private async compactTurn(input: CoreRpcInput<"turns.compact">): Promise<CoreRpcOutput<"turns.compact">> {
    const resolved = await this.resolveCompactContext(input.threadId, input.instanceId);
    if (!resolved.ok) throw this.compactError(resolved);
    const runtime = this.deps.runtime;
    if (!runtime?.compact) {
      throw new RpcError("compact-unsupported", "this runtime does not support native context compaction");
    }
    const fallbackController = new AbortController();
    const registration = this.deps.scheduler?.registerCompaction({
      threadId: resolved.thread.id,
      clearEpoch: resolved.clearEpoch,
      memberId: resolved.memberId,
      input: resolved.sessionInput,
    });
    let result;
    try {
      result = await runtime.compact(resolved.sessionInput, {
        signal: registration?.signal ?? fallbackController.signal,
      });
    } catch (error) {
      const stillCurrent = this.deps.db.transaction((db) => this.threadStillCurrent(db, resolved.thread.id, resolved.clearEpoch), "deferred");
      if (!stillCurrent) {
        throw new RpcError("thread-unavailable", "thread was cleared, archived, or removed while compaction was in progress");
      }
      const code = typeof (error as { code?: unknown } | null)?.code === "string"
        ? (error as { code: string }).code : "";
      const message = error instanceof Error ? error.message : String(error);
      if (code === "RUNTIME_COMPACT_UNSUPPORTED" || code === "RUNTIME_ENGINE_UNSUPPORTED") {
        throw new RpcError("compact-unsupported", message);
      }
      if (code === "RUNTIME_COMPACT_BUSY" || code === "RUNTIME_PERMISSION_BUSY" || code === "RUNTIME_TURN_CANCELLED") {
        throw new RpcError("runtime-busy", message);
      }
      throw new RpcError("compact-failed", message);
    } finally {
      registration?.unregister();
      this.deps.scheduler?.kick();
    }
    if (!result.usage) {
      const stillCurrent = this.deps.db.transaction((db) => this.threadStillCurrent(db, resolved.thread.id, resolved.clearEpoch), "deferred");
      if (!stillCurrent) {
        throw new RpcError("thread-unavailable", "thread was cleared, archived, or removed while compaction was in progress");
      }
      return { compacted: true as const };
    }
    const { used, size, cost, breakdown } = result.usage;
    const stream = {
      type: "prompt.usage",
      used,
      size,
      ...(cost ? { cost } : {}),
      ...(breakdown ? { breakdown } : {}),
    };
    const event = this.deps.db.transaction((db) => {
      if (!this.threadStillCurrent(db, resolved.thread.id, resolved.clearEpoch)) return undefined;
      return appendEvent(db, resolved.thread.id, {
        kind: "trace",
        actor: "runtime",
        payload: { stream, snapshotOnly: true },
      });
    }, "deferred");
    if (!event) {
      throw new RpcError("thread-unavailable", "thread was cleared, archived, or removed while compaction was in progress");
    }
    this.emitEvent(resolved.thread, event);
    return {
      compacted: true as const,
      usage: {
        contextTokens: used,
        contextWindow: size,
        percent: Math.min(100, Math.max(0, Math.round((used / size) * 1000) / 10)),
      },
    };
  }

  private async validateAttachments(thread: Thread, attachments: CoreRpcInput<"turns.send">["attachments"]): Promise<void> {
    if (!attachments || attachments.length === 0) return;
    const ws = this.deps.db.transaction((db) => workspace(db, thread.workspaceId), "deferred");
    if (!ws) throw new RpcError("invalid-attachment", "thread workspace is unavailable");
    await validateTurnAttachmentPaths({
      attachments: attachments.map((attachment) => ({
        ...(attachment.filePath ? { filePath: attachment.filePath } : {}),
        filename: attachment.filename,
        mimeType: attachment.mimeType,
        kind: attachment.kind,
        size: attachment.size,
      })),
      threadId: thread.id,
      workspaceCwd: ws.path,
      managedRoot: (this.deps.ctx.get("plugins", false) as { storageDir(id: string): string } | undefined)?.storageDir("plugin-files"),
    });
  }
  private async cancelTurn(input: CoreRpcInput<"turns.cancel">): Promise<CoreRpcOutput<"turns.cancel">> {
    const thread = this.requireThread(input.threadId, input.instanceId);
    const found = input.runId
      ? this.deps.db.transaction((db) => turn(db, input.runId!), "deferred")
      : this.deps.db.transaction((db) => turnByRequest(db, thread.id, input.requestId!), "deferred");
    if (!found || found.threadId !== thread.id) throw new RpcError("not-found", "turn not found");
    const updated = this.deps.scheduler
      ? await this.deps.scheduler.cancel(found.id)
      : (this.deps.threads.cancel(found.id), this.deps.db.transaction((db) => turn(db, found.id), "deferred"));
    if (!updated) throw new RpcError("not-found", "turn not found");
    return { turn: toRpcTurn(updated) };
  }
  private turnsQueueList(input: CoreRpcInput<"turns.queue.list">): CoreRpcOutput<"turns.queue.list"> {
    const thread = this.requireThread(input.threadId, input.instanceId);
    const items = this.deps.db.transaction((db) => queueItems(db, thread.id), "deferred");
    return { items: items.slice(0, 200).map((item) => toRpcWorkItem(item, item.attemptGeneration)), paused: Boolean(thread.queuePaused) };
  }
  private setQueuePaused(input: CoreRpcInput<"turns.queue.pause">): CoreRpcOutput<"turns.queue.pause"> {
    const thread = this.requireThread(input.threadId, input.instanceId);
    const outcome = this.deps.db.transaction((db) => {
      const timestamp = now();
      db.run("UPDATE threads SET queue_paused = ?, updated_at = ? WHERE id = ?", [input.paused ? 1 : 0, timestamp, thread.id]);
      const queued = db.get<{ turn_id: string | null }>(
        "SELECT turn_id FROM work_items WHERE thread_id = ? AND status = 'queued' ORDER BY round, queue_order, created_at, id LIMIT 1",
        [thread.id],
      );
      const emitted = appendEvent(db, thread.id, {
        turnId: queued?.turn_id ?? undefined,
        kind: "lifecycle",
        actor: "human",
        payload: { action: input.paused ? "queue.paused" : "queue.resumed", paused: input.paused },
      });
      return { emitted };
    }, "immediate");
    const items = this.deps.db.transaction((db) => queueItems(db, thread.id), "deferred");
    this.emitEvent(thread, outcome.emitted);
    if (!input.paused) this.deps.scheduler?.kick();
    return { paused: input.paused, items: items.slice(0, 200).map((entry) => toRpcWorkItem(entry, entry.attemptGeneration)) };
  }
  private async cancelQueueItem(input: CoreRpcInput<"turns.queue.cancel">): Promise<CoreRpcOutput<"turns.queue.cancel">> {
    const thread = this.requireThread(input.threadId, input.instanceId);
    const outcome = this.deps.db.transaction((db) => {
      const item = db.get<{ id: string; turn_id: string; status: string; member_id: string }>(
        "SELECT id, turn_id, status, member_id FROM work_items WHERE id = ? AND thread_id = ?",
        [input.queueItemId, input.threadId],
      );
      if (!item) throw new RpcError("not-found", "queue item not found");
      const attempt = db.get<{ id: string; status: string; generation: number }>(
        "SELECT id, status, generation FROM attempts WHERE work_item_id = ? ORDER BY created_at DESC, id DESC LIMIT 1",
        [item.id],
      );
      if (item.status === "running" || attempt?.status === "started") throw new RpcError("conflict", "running work cannot be cancelled from the queue");
      if (item.status === "completed" || item.status === "failed" || item.status === "cancelled" || item.status === "indeterminate") {
        return undefined;
      }
      const timestamp = now();
      db.run("UPDATE attempts SET status = 'cancelled', owner_id = NULL, lease_expires_at = NULL, updated_at = ? WHERE work_item_id = ? AND status IN ('pending', 'claimed')", [timestamp, item.id]);
      db.run("UPDATE work_items SET status = 'cancelled', updated_at = ? WHERE id = ?", [timestamp, item.id]);
      const statuses = db.all<{ status: Parameters<typeof aggregateTurnStatus>[0][number] }>(
        "SELECT status FROM work_items WHERE turn_id = ?",
        [item.turn_id],
      ).map((row) => row.status);
      const turnStatus = aggregateTurnStatus(statuses);
      const foundTurn = turn(db, item.turn_id);
      if (foundTurn && isTurnTerminal(turnStatus) && foundTurn.status !== turnStatus) {
        assertTurnTransition(foundTurn.status, turnStatus);
        db.run("UPDATE turns SET status = ?, revision = revision + 1, updated_at = ? WHERE id = ? AND status = ?", [turnStatus, timestamp, foundTurn.id, foundTurn.status]);
      }
      const emitted = appendEvent(db, input.threadId, {
        turnId: item.turn_id,
        workItemId: item.id,
        kind: "turn.queue.cancelled",
        actor: "human",
        payload: { workItemId: item.id },
      });
      // Self-heal: an emptied queue must not stay silently paused.
      const remaining = db.get<{ count: number }>(
        "SELECT COUNT(*) AS count FROM work_items WHERE thread_id = ? AND status = 'queued'",
        [input.threadId],
      );
      if (!remaining || Number(remaining.count) === 0) {
        db.run("UPDATE threads SET queue_paused = 0 WHERE id = ? AND queue_paused = 1", [input.threadId]);
      }
      return {
        emitted,
        scope: {
          threadId: input.threadId,
          turnId: item.turn_id,
          workItemId: item.id,
          memberId: item.member_id,
          clearEpoch: foundTurn?.clearEpoch ?? thread.clearEpoch,
          attemptId: attempt?.id ?? "",
          attemptGeneration: attempt?.generation ?? 0,
        },
      };
    }, "immediate");
    if (!outcome) return { ok: true };
    this.emitEvent(thread, outcome.emitted);
    this.deps.scheduler?.kick();
    try {
      if (this.deps.scheduler) {
        await this.deps.scheduler.notifyWorkItemCancelled(outcome.scope);
      } else {
        await this.deps.ctx.parallel("thread/work-item.settled", { ...outcome.scope, status: "cancelled" });
      }
    } catch (error) {
      this.deps.ctx.logger.debug(error);
    }
    return { ok: true };
  }
  private editQueueItem(input: CoreRpcInput<"turns.queue.edit">): CoreRpcOutput<"turns.queue.edit"> {
    const thread = this.requireThread(input.threadId, input.instanceId);
    const outcome = this.deps.db.transaction((db) => {
      const item = db.get<{ id: string; turn_id: string; status: string }>(
        "SELECT id, turn_id, status FROM work_items WHERE id = ? AND thread_id = ?",
        [input.queueItemId, thread.id],
      );
      if (!item) throw new RpcError("not-found", "queue item not found");
      const foundTurn = turn(db, item.turn_id);
      if (!foundTurn || foundTurn.threadId !== thread.id) throw new RpcError("not-found", "turn not found");
      if (foundTurn.kind !== "prompt") {
        throw new RpcError("conflict", "only prompt turns can be edited from the queue");
      }
      const baseMessage = messageEvent(db, item.turn_id);
      if (!baseMessage || baseMessage.actor !== "human") {
        throw new RpcError("conflict", "only human-authored queued messages can be edited");
      }
      const baseMeta = recordValue(recordValue(baseMessage.payload).metadata);
      if (foundTurn.requestId?.startsWith("schedule:") || baseMeta.source === "scheduler") {
        throw new RpcError("conflict", "scheduled turns cannot be edited from the queue");
      }

      const receiptScope = `queue.edit:${item.turn_id}`;
      const fingerprint = input.requestId
        ? createHash("sha256").update(`${item.turn_id}\0${input.text}`).digest("hex")
        : undefined;
      if (input.requestId) {
        const existing = db.get<{ fingerprint: string; result_ref: string | null }>(
          "SELECT fingerprint, result_ref FROM receipts WHERE scope = ? AND source = 'turns.queue.edit' AND request_id = ?",
          [receiptScope, input.requestId],
        );
        if (existing) {
          if (existing.fingerprint !== fingerprint) {
            throw new RpcError("conflict", "request fingerprint conflict");
          }
          let revision = countTurnEvents(db, item.turn_id, "message.revised");
          let replayEvent: ReturnType<typeof eventById> | undefined;
          if (existing.result_ref) {
            try {
              const parsed = JSON.parse(existing.result_ref) as { revision?: number; eventId?: number };
              if (typeof parsed.revision === "number") revision = parsed.revision;
              if (typeof parsed.eventId === "number") replayEvent = eventById(db, parsed.eventId);
            } catch { /* fallback to current revision */ }
          }
          return {
            emitted: undefined,
            response: {
              ok: true as const,
              turnId: item.turn_id,
              queueItemId: item.id,
              text: input.text,
              revision,
              ...(replayEvent ? { event: toRpcEvent(replayEvent) } : {}),
            },
          };
        }
      }

      if (item.status !== "queued") {
        throw new RpcError("conflict", "work has already started and cannot be edited");
      }
      const turnWorkItems = db.all<{ status: string }>("SELECT status FROM work_items WHERE turn_id = ?", [item.turn_id]);
      if (turnWorkItems.some((row) => row.status !== "queued")) {
        throw new RpcError("conflict", "work has already started and cannot be edited");
      }
      const turnAttempts = db.all<{ status: string }>(
        "SELECT a.status FROM attempts a JOIN work_items w ON w.id = a.work_item_id WHERE w.turn_id = ?",
        [item.turn_id],
      );
      if (turnAttempts.length === 0 || turnAttempts.some((row) => row.status !== "pending")) {
        throw new RpcError("conflict", "work has already started and cannot be edited");
      }

      const currentRevision = countTurnEvents(db, item.turn_id, "message.revised");
      const currentText = messageText(db, item.turn_id);
      if (currentText === input.text) {
        if (input.requestId && fingerprint) {
          db.run(
            "INSERT INTO receipts (scope, source, request_id, fingerprint, result_ref, created_at) VALUES (?, 'turns.queue.edit', ?, ?, ?, ?)",
            [receiptScope, input.requestId, fingerprint, JSON.stringify({ revision: currentRevision }), now()],
          );
        }
        return {
          emitted: undefined,
          response: {
            ok: true as const,
            turnId: item.turn_id,
            queueItemId: item.id,
            text: input.text,
            revision: currentRevision,
          },
        };
      }

      const nextRevision = currentRevision + 1;
      const revised = appendEvent(db, thread.id, {
        turnId: item.turn_id,
        workItemId: item.id,
        kind: "message.revised",
        actor: "human",
        payload: {
          text: input.text,
          supersedes: String(baseMessage.id),
          revision: nextRevision,
        },
      });
      if (input.requestId && fingerprint) {
        db.run(
          "INSERT INTO receipts (scope, source, request_id, fingerprint, result_ref, created_at) VALUES (?, 'turns.queue.edit', ?, ?, ?, ?)",
          [receiptScope, input.requestId, fingerprint, JSON.stringify({ revision: nextRevision, eventId: revised.id }), now()],
        );
      }
      return {
        emitted: revised,
        response: {
          ok: true as const,
          turnId: item.turn_id,
          queueItemId: item.id,
          text: input.text,
          revision: nextRevision,
          event: toRpcEvent(revised),
        },
      };
    }, "immediate");
    if (outcome.emitted) this.emitEvent(thread, outcome.emitted);
    return outcome.response;
  }
  private moveQueueItem(input: CoreRpcInput<"turns.queue.move">): CoreRpcOutput<"turns.queue.move"> {
    const thread = this.requireThread(input.threadId, input.instanceId);
    const queueItemId = input.queueItemId;
    const outcome = this.deps.db.transaction((db) => {
      const item = db.get<{ id: string; turn_id: string; status: string; round: number }>(
        "SELECT id, turn_id, status, round FROM work_items WHERE id = ? AND thread_id = ?",
        [queueItemId, thread.id],
      );
      if (!item) throw new RpcError("not-found", "queue item not found");
      if (item.status === "running") throw new RpcError("conflict", "running work cannot be moved");
      if (item.status === "completed" || item.status === "failed" || item.status === "cancelled" || item.status === "indeterminate") {
        throw new RpcError("conflict", "finished work cannot be moved");
      }
      if (item.status !== "queued" || item.round > 1) {
        throw new RpcError("conflict", "only queued first-round work can be moved");
      }
      const movable = db.all<{ id: string }>(
        `SELECT w.id FROM work_items w
         WHERE w.thread_id = ? AND w.status = 'queued' AND w.round = 1
           AND NOT EXISTS (
             SELECT 1 FROM attempts a WHERE a.work_item_id = w.id AND a.status IN ('claimed', 'started')
           )
         ORDER BY w.queue_order, w.created_at, w.id`,
        [thread.id],
      );
      const fromIndex = movable.findIndex((row) => row.id === item.id);
      if (fromIndex < 0) throw new RpcError("conflict", "work has already started and cannot be moved");
      const timestamp = now();
      const clampedIndex = Math.min(Math.max(input.targetIndex, 0), movable.length - 1);
      const [movedRow] = movable.splice(fromIndex, 1);
      movable.splice(clampedIndex, 0, movedRow!);
      // Renumber above every existing value in this thread so the new order
      // is strictly determined even against still-queued running/blocked rows.
      const base = db.get<{ maxOrder: number | null }>(
        "SELECT COALESCE(MAX(queue_order), 0) AS maxOrder FROM work_items WHERE thread_id = ?",
        [thread.id],
      );
      let nextOrder = Number(base?.maxOrder ?? 0) + 1;
      for (const row of movable) {
        db.run("UPDATE work_items SET queue_order = ?, updated_at = ? WHERE id = ?", [nextOrder, timestamp, row.id]);
        nextOrder += 1;
      }
      const emitted = appendEvent(db, thread.id, {
        turnId: item.turn_id,
        workItemId: item.id,
        kind: "lifecycle",
        actor: "human",
        payload: { action: "queue.reordered", queueItemId: item.id, fromIndex, toIndex: clampedIndex },
      });
      return { emitted };
    }, "immediate");
    const items = this.deps.db.transaction((db) => queueItems(db, thread.id), "deferred");
    this.emitEvent(thread, outcome.emitted);
    return { items: items.slice(0, 200).map((entry) => toRpcWorkItem(entry, entry.attemptGeneration)) };
  }
  private mergeQueueItems(input: CoreRpcInput<"turns.queue.merge">): CoreRpcOutput<"turns.queue.merge"> {
    const thread = this.requireThread(input.threadId, input.instanceId);
    if (new Set(input.queueItemIds).size !== input.queueItemIds.length) {
      throw new RpcError("invalid-argument", "queueItemIds must not contain duplicates");
    }
    const outcome = this.deps.db.transaction((db) => {
      const rowsById = new Map<string, { id: string; turn_id: string; status: string; round: number }>();
      for (const id of input.queueItemIds) {
        const row = db.get<{ id: string; turn_id: string; status: string; round: number }>(
          "SELECT id, turn_id, status, round FROM work_items WHERE id = ? AND thread_id = ?",
          [id, thread.id],
        );
        if (!row) throw new RpcError("not-found", "queue item not found");
        rowsById.set(id, row);
      }
      const movable = db.all<{ id: string }>(
        `SELECT w.id FROM work_items w
         WHERE w.thread_id = ? AND w.status = 'queued' AND w.round = 1
           AND NOT EXISTS (
             SELECT 1 FROM attempts a WHERE a.work_item_id = w.id AND a.status IN ('claimed', 'started')
           )
         ORDER BY w.queue_order, w.created_at, w.id`,
        [thread.id],
      );
      const indexById = new Map(movable.map((row, index) => [row.id, index]));
      const indices = input.queueItemIds.map((id) => indexById.get(id));
      if (indices.some((index) => index === undefined)) {
        throw new RpcError("conflict", "only queued first-round work that has not started can be merged");
      }
      const sortedIndices = [...indices].sort((a, b) => a! - b!);
      for (let i = 1; i < sortedIndices.length; i += 1) {
        if (sortedIndices[i] !== sortedIndices[0]! + i) {
          throw new RpcError("conflict", "queued messages to merge must be adjacent in the queue");
        }
      }
      // Merge in authoritative queue order, never in caller-supplied order.
      const selected = movable.slice(sortedIndices[0], sortedIndices[sortedIndices.length - 1]! + 1)
        .map((row) => rowsById.get(row.id)!);
      const texts: string[] = [];
      let keptBaseId: number | undefined;
      for (const [position, item] of selected.entries()) {
        const foundTurn = turn(db, item.turn_id);
        if (!foundTurn || foundTurn.threadId !== thread.id) throw new RpcError("not-found", "turn not found");
        if (foundTurn.kind !== "prompt") {
          throw new RpcError("conflict", "only prompt turns can be merged from the queue");
        }
        const turnWorkItems = db.all<{ id: string; status: string }>("SELECT id, status FROM work_items WHERE turn_id = ?", [item.turn_id]);
        if (turnWorkItems.length !== 1 || turnWorkItems[0]!.id !== item.id) {
          throw new RpcError("conflict", "only single-work queued messages can be merged");
        }
        const turnAttempts = db.all<{ status: string }>(
          "SELECT a.status FROM attempts a JOIN work_items w ON w.id = a.work_item_id WHERE w.turn_id = ?",
          [item.turn_id],
        );
        if (turnAttempts.length === 0 || turnAttempts.some((row) => row.status !== "pending")) {
          throw new RpcError("conflict", "work has already started and cannot be merged");
        }
        const baseMessage = messageEvent(db, item.turn_id);
        if (!baseMessage || baseMessage.actor !== "human") {
          throw new RpcError("conflict", "only human-authored queued messages can be merged");
        }
        const baseMeta = recordValue(recordValue(baseMessage.payload).metadata);
        if (foundTurn.requestId?.startsWith("schedule:") || baseMeta.source === "scheduler") {
          throw new RpcError("conflict", "scheduled turns cannot be merged from the queue");
        }
        const attachments = baseMeta.attachments;
        if (Array.isArray(attachments) && attachments.length > 0) {
          throw new RpcError("conflict", "queued messages with attachments cannot be merged");
        }
        if (position === 0) keptBaseId = baseMessage.id;
        texts.push(messageText(db, item.turn_id));
      }
      const kept = selected[0]!;
      const mergedText = texts.join("\n\n");
      if (mergedText.length > MAX_HOOK_INPUT_CHARS) {
        throw new RpcError(
          "invalid-argument",
          `merged text exceeds ${MAX_HOOK_INPUT_CHARS} characters`,
        );
      }
      const nextRevision = countTurnEvents(db, kept.turn_id, "message.revised") + 1;
      const revised = appendEvent(db, thread.id, {
        turnId: kept.turn_id,
        workItemId: kept.id,
        kind: "message.revised",
        actor: "human",
        payload: {
          text: mergedText,
          supersedes: String(keptBaseId),
          revision: nextRevision,
          mergedFrom: selected.map((item) => item.id),
        },
      });
      const timestamp = now();
      for (const item of selected.slice(1)) {
        db.run("UPDATE attempts SET status = 'cancelled', owner_id = NULL, lease_expires_at = NULL, updated_at = ? WHERE work_item_id = ? AND status IN ('pending', 'claimed')", [timestamp, item.id]);
        db.run("UPDATE work_items SET status = 'cancelled', updated_at = ? WHERE id = ?", [timestamp, item.id]);
        const statuses = db.all<{ status: Parameters<typeof aggregateTurnStatus>[0][number] }>(
          "SELECT status FROM work_items WHERE turn_id = ?",
          [item.turn_id],
        ).map((row) => row.status);
        const turnStatus = aggregateTurnStatus(statuses);
        const foundTurn = turn(db, item.turn_id);
        if (foundTurn && isTurnTerminal(turnStatus) && foundTurn.status !== turnStatus) {
          assertTurnTransition(foundTurn.status, turnStatus);
          db.run("UPDATE turns SET status = ?, revision = revision + 1, updated_at = ? WHERE id = ? AND status = ?", [turnStatus, timestamp, foundTurn.id, foundTurn.status]);
        }
      }
      const mergedEmit = appendEvent(db, thread.id, {
        turnId: kept.turn_id,
        workItemId: kept.id,
        kind: "lifecycle",
        actor: "human",
        payload: {
          action: "queue.merged",
          keptQueueItemId: kept.id,
          mergedQueueItemIds: selected.slice(1).map((item) => item.id),
          queueItemIds: selected.map((item) => item.id),
        },
      });
      return {
        revised,
        mergedEmit,
        keptQueueItemId: kept.id,
        keptTurnId: kept.turn_id,
        text: mergedText,
        revision: nextRevision,
      };
    }, "immediate");
    const items = this.deps.db.transaction((db) => queueItems(db, thread.id), "deferred");
    this.emitEvent(thread, outcome.revised);
    this.emitEvent(thread, outcome.mergedEmit);
    return {
      keptQueueItemId: outcome.keptQueueItemId,
      keptTurnId: outcome.keptTurnId,
      text: outcome.text,
      revision: outcome.revision,
      items: items.slice(0, 200).map((entry) => toRpcWorkItem(entry, entry.attemptGeneration)),
    };
  }
  private listRuns(input: CoreRpcInput<"turns.runs.list">): CoreRpcOutput<"turns.runs.list"> {
    this.requireThread(input.threadId, input.instanceId);
    const limit = input.limit ?? 50;
    const cursor = input.cursor ? decodeTurnCursor(input.cursor) : undefined;
    const rows = this.deps.db.transaction((db) => cursor
      ? db.all<TurnRow>(`SELECT * FROM turns WHERE thread_id = ? AND (created_at < ? OR (created_at = ? AND id < ?)) ORDER BY created_at DESC, id DESC LIMIT ?`, [input.threadId, cursor.createdAt, cursor.createdAt, cursor.id, limit + 1])
      : db.all<TurnRow>("SELECT * FROM turns WHERE thread_id = ? ORDER BY created_at DESC, id DESC LIMIT ?", [input.threadId, limit + 1]), "deferred").map(toTurn);
    const items = rows.slice(0, limit);
    const next = rows.length > limit && items.length > 0 ? encodeTurnCursor(items[items.length - 1]!) : undefined;
    return {
      items: items.map((entry) => toRpcTurn(entry)),
      ...(next ? { nextCursor: next } : {}),
    };
  }
  private getRun(input: CoreRpcInput<"turns.runs.get">): CoreRpcOutput<"turns.runs.get"> {
    const thread = this.requireThread(input.threadId, input.instanceId);
    const found = this.deps.db.transaction((db) => turn(db, input.runId), "deferred");
    if (!found || found.threadId !== thread.id) throw new RpcError("not-found", "run not found");
    const items = this.deps.db.transaction((db) => workItems(db, found.id), "deferred");
    const physical = this.deps.db.transaction((db) => attempts(db, found.id), "deferred");
    return {
      turn: toRpcTurn(found),
      workItems: items.slice(0, 200).map((item) => toRpcWorkItem(item)),
      attempts: physical.slice(0, 500).map((entry) => toRpcAttempt(entry, found.clearEpoch)),
    };
  }
  private getTrace(input: CoreRpcInput<"turns.trace.get">): CoreRpcOutput<"turns.trace.get"> {
    this.requireThread(input.threadId, input.instanceId);
    const found = this.deps.db.transaction((db) => turn(db, input.runId), "deferred");
    if (!found || found.threadId !== input.threadId) throw new RpcError("not-found", "run not found");
    const page = this.deps.db.transaction((db) => listTraceEvents(db, {
      turnId: found.id,
      limit: input.limit ?? 100,
      ...(input.memberTurnId ? { workItemId: input.memberTurnId } : {}),
      ...(input.cursor !== undefined ? { afterSeq: input.cursor } : {}),
    }), "deferred");
    const recordingState = found.status === "completed" || found.status === "failed" || found.status === "cancelled"
      ? "complete"
      : found.status === "indeterminate" ? "interrupted" : "recording";
    return {
      events: page.events.map(toRpcEvent),
      ...(page.hasMore && page.events.length > 0 ? { nextSeq: page.events.at(-1)!.seq } : {}),
      hasMore: page.hasMore,
      recordingState,
      ...(recordingState === "interrupted" ? { completenessReason: "execution result is indeterminate" } : {}),
    };
  }
  private listInteractions(input: CoreRpcInput<"interactions.list">): CoreRpcOutput<"interactions.list"> {
    const limit = input.limit ?? 50;
    const values = this.deps.db.transaction((db) => interactionEvents(db, input.instanceId), "deferred").slice(0, limit);
    return { interactions: values.map(toRpcInteraction) };
  }
  private async respondInteraction(input: CoreRpcInput<"interactions.respond">): Promise<CoreRpcOutput<"interactions.respond">> {
    const found = this.deps.db.transaction((db) => interactionEvent(db, input.interactionId), "deferred");
    if (!found) throw new RpcError("not-found", "interaction not found");
    if (found.status !== "open") {
      if (input.requestId !== undefined && found.requestId === input.requestId) {
        return { interaction: toRpcInteraction(found) };
      }
      throw new RpcError("interaction-closed", "interaction is no longer open");
    }
    // Settle only with the decision the agent offered. A refusal is not a
    // success: the question stays open, no event is written, and the reader
    // can pick again.
    const checked = canonicalPermissionAnswer(found, input.answer);
    if ("error" in checked) {
      throw new RpcError(checked.error, "the request did not offer that decision");
    }
    const answered: InteractionPayload = {
      ...found,
      status: "answered",
      answer: checked.answer,
      ...(input.requestId ? { requestId: input.requestId } : {}),
    };
    const thread = this.requireThread(answered.threadId, input.instanceId);
    const event = this.deps.db.transaction((db) => appendEvent(db, thread.id, {
      kind: "interaction",
      actor: "human",
      payload: answered,
      ...(answered.turnId ? { turnId: answered.turnId } : {}),
      ...(answered.workItemId ? { workItemId: answered.workItemId } : {}),
    }), "deferred");
    this.emitEvent(thread, event);
    await this.deps.scheduler?.respondInteraction(answered.id, checked.answer);
    const interaction = toRpcInteraction(answered);
    emitInteractionUpdated(this.deps.ctx, interaction);
    return { interaction };
  }
  private listParticipants(input: CoreRpcInput<"participants.list">): CoreRpcOutput<"participants.list"> {
    const thread = this.requireThread(input.threadId, input.instanceId);
    return { members: this.deps.db.transaction((db) => members(db, thread.id), "deferred").map(toRpcMember) };
  }
  private mutateParticipant(input: CoreRpcInput<"participants.mutate">): CoreRpcOutput<"participants.mutate"> {
    const thread = this.requireThread(input.threadId, input.instanceId);
    if (input.action === "add") {
      const profile = this.ensureProfile(input.botId, input.botId, thread.workspaceId);
      const existing = this.deps.db.transaction((db) => db.get<{ id: string }>(
        "SELECT id FROM members WHERE thread_id = ? AND profile_id = ?",
        [thread.id, profile.id],
      ), "deferred");
      if (existing) {
        this.deps.db.transaction((db) => db.run(
          "UPDATE members SET role = ?, enabled = 1 WHERE id = ?",
          [input.role ?? "member", existing.id],
        ), "deferred");
        const member = this.deps.db.transaction((db) => members(db, thread.id), "deferred")
          .find((entry) => entry.id === existing.id)!;
        this.appendLifecycle(thread, "participant.updated", { memberId: member.id, role: input.role ?? "member", enabled: true });
        return { member: toRpcMember(member) };
      }
      const member = this.deps.threads.addMember({
        threadId: thread.id,
        profileId: profile.id,
        role: input.role ?? "member",
      });
      this.appendLifecycle(thread, "participant.added", { memberId: member.id, profileId: profile.id });
      return { member: toRpcMember(member) };
    }
    const member = this.deps.db.transaction((db) => db.get<{
      id: string;
      thread_id: string;
      profile_id: string;
      role: string;
      enabled: number;
      memory_cursor: number;
      runtime_binding_json: string | null;
    }>("SELECT * FROM members WHERE id = ? AND thread_id = ?", [input.participantId, thread.id]), "deferred");
    if (!member) throw new RpcError("not-found", "participant not found");
    const role = input.role ?? member.role;
    const enabled = input.enabled === undefined ? member.enabled : input.enabled ? 1 : 0;
    this.deps.db.transaction((db) => db.run(
      "UPDATE members SET role = ?, enabled = ? WHERE id = ? AND thread_id = ?",
      [role, enabled, member.id, thread.id],
    ), "deferred");
    this.deps.scheduler?.kick();
    this.appendLifecycle(thread, "participant.updated", { memberId: member.id, role, enabled: enabled === 1 });
    return {
      member: toRpcMember({
        id: member.id,
        threadId: member.thread_id,
        profileId: member.profile_id,
        role,
        enabled: enabled === 1,
        memoryCursor: member.memory_cursor,
        ...(member.runtime_binding_json ? { runtimeBinding: JSON.parse(member.runtime_binding_json) as unknown } : {}),
      }),
    };
  }
  private removeParticipant(input: CoreRpcInput<"participants.remove">): CoreRpcOutput<"participants.remove"> {
    const thread = this.requireThread(input.threadId, input.instanceId);
    this.deps.threads.removeMember(thread.id, input.participantId);
    this.appendLifecycle(thread, "participant.removed", { memberId: input.participantId });
    return { ok: true };
  }
  private updatePolicy(input: CoreRpcInput<"policies.update">): CoreRpcOutput<"policies.update"> {
    const thread = this.requireThread(input.threadId, input.instanceId);
    this.assertRevision(thread, input.expectedRevision);
    const policy: Policy = {
      ...toRpcPolicy(thread.policy),
      ...(input.routing ? { routing: input.routing } : {}),
      ...(input.collaboration ? { collaboration: input.collaboration } : {}),
      ...(input.memory ? { memory: input.memory } : {}),
      ...(input.isolation ? { isolation: input.isolation } : {}),
    };
    const updated = this.deps.db.transaction((db) => {
      const changed = db.run(
        `UPDATE threads SET policy_json = ?, revision = revision + 1, updated_at = ?
         WHERE id = ? AND revision = ?`,
        [JSON.stringify({ ...thread.policy, ...policy }), now(), thread.id, thread.revision],
      );
      if (Number(changed.changes) !== 1) throw new RpcError("revision-conflict", "thread revision changed");
      return { ...thread, policy: { ...thread.policy, ...policy }, revision: thread.revision + 1, updatedAt: now() };
    });
    this.appendLifecycle(updated, "policy.updated", policy);
    return { policy: toRpcPolicy(updated.policy), revision: updated.revision };
  }
  private requireThread(threadId: string, instanceId: string): Thread {
    const thread = this.deps.threads.getThread(threadId);
    const policyInstanceId = typeof thread.policy.instanceId === "string" ? thread.policy.instanceId : undefined;
    if (policyInstanceId
      && this.normalizeInstance(policyInstanceId) !== this.normalizeInstance(instanceId)) {
      throw new RpcError("not-found", "thread not found");
    }
    return thread;
  }
  private currentInstanceId(): string {
    return this.deps.getInstanceId?.() ?? this.deps.instanceId;
  }
  private normalizeInstance(instanceId: string | undefined): string | undefined {
    if (!instanceId) return undefined;
    return instanceId === "local" ? this.currentInstanceId() : instanceId;
  }
  private normalizeTarget(target: SwitchTarget | undefined, thread?: Thread): SwitchTarget | undefined {
    if (!target) return target;
    const declared = typeof target.executionInstanceId === "string"
      ? this.normalizeInstance(target.executionInstanceId)
      : undefined;
    const current = recordValue(thread?.switchTarget);
    const preserved = declared
      ?? (typeof current.executionInstanceId === "string"
        ? this.normalizeInstance(current.executionInstanceId)
        : undefined)
      ?? (typeof thread?.executionInstanceId === "string"
        ? this.normalizeInstance(thread.executionInstanceId)
        : undefined);
    if (!preserved) return target;
    if (preserved === target.executionInstanceId) return target;
    return { ...target, executionInstanceId: preserved };
  }
  private threadOutput(thread: Thread, includeConversation = true) {
    return this.deps.db.transaction((db) => {
      const output = {
        ...toRpcThread(thread, firstProfileId(db, thread.id)),
        ...(includeConversation ? { hasConversation: threadHasConversation(db, thread.id) } : {}),
      };
      if (thread.kind !== "group") return output;
      return { ...output, settings: { ...recordValue(output.settings), members: this.groupMembers(db, thread.id) } };
    }, "deferred");
  }
  private groupMembers(db: DbSession, threadId: string): JsonValue[] {
    const rows = db.all<{ member_id: string; role: string; profile_id: string; name: string; driver: string; avatar: string | null }>(
      `SELECT m.id AS member_id, m.role, p.id AS profile_id, p.name, p.driver, p.avatar
       FROM members m JOIN profiles p ON p.id = m.profile_id
       WHERE m.thread_id = ? AND m.enabled = 1
       ORDER BY CASE m.role WHEN 'lead' THEN 0 ELSE 1 END, m.id`,
      [threadId],
    );
    if (rows.length === 0) return [];
    const profileIds = [...new Set(rows.map((row) => row.profile_id))];
    const direct = db.all<{ profile_id: string; policy_json: string }>(
      `SELECT m.profile_id, t.policy_json
       FROM threads t JOIN members m ON m.thread_id = t.id
       WHERE t.kind = 'direct' AND m.role = 'lead' AND m.enabled = 1
         AND m.profile_id IN (${profileIds.map(() => "?").join(",")})
       ORDER BY t.updated_at DESC, t.id DESC`,
      profileIds,
    );
    const directSettings = new Map<string, { found: boolean; avatar?: JsonValue }>();
    for (const row of direct) {
      if (directSettings.has(row.profile_id)) continue;
      const settings = recordValue(recordValue(JSON.parse(row.policy_json)).settings);
      directSettings.set(row.profile_id, Object.hasOwn(settings, "avatar")
        ? { found: true, avatar: settings.avatar as JsonValue }
        : { found: false });
    }
    return rows.map((row) => {
      const direct = directSettings.get(row.profile_id);
      const avatar = direct?.found
        ? direct.avatar
        : row.avatar === null ? undefined : JSON.parse(row.avatar) as JsonValue;
      return {
        id: row.member_id,
        profileId: row.profile_id,
        name: row.name,
        driver: row.driver,
        role: row.role,
        ...(avatar === undefined ? {} : { avatar }),
      };
    });
  }
  private assertRevision(thread: Thread, expected: number | undefined): void {
    if (expected !== undefined && expected !== thread.revision) {
      throw new RpcError("revision-conflict", `expected revision ${expected}, found ${thread.revision}`);
    }
  }
  private ensureProfile(id: string, agent: string, workspaceId: string) {
    const found = this.deps.db.transaction((db) => profile(db, id), "deferred");
    if (found) return found;
    return this.deps.threads.createProfile({
      id,
      name: id,
      agent,
      driver: "codex",
      workspaceId,
    });
  }
  private sendMember(thread: Thread, target: SwitchTarget | undefined): string {
    const rows = this.deps.db.transaction((db) => memberProfileRows(db, thread.id), "deferred")
      .filter(({ member }) => member.enabled === 1);
    const selected = target?.agent
      ? rows.find(({ profile }) => profile.agent === target.agent)
      : rows.find(({ member }) => member.role === "lead") ?? rows[0];
    if (selected) return selected.member.id;
    const profile = this.ensureProfile(target?.agent ?? thread.executionDriver ?? "codex", target?.agent ?? "codex", thread.workspaceId);
    return this.deps.threads.addMember({ threadId: thread.id, profileId: profile.id, role: "lead" }).id;
  }
  private forkBoundary(threadId: string, messageId?: string, runId?: string): number | undefined {
    return this.deps.db.transaction((db) => {
      if (messageId !== undefined) {
        const numeric = Number(messageId);
        const row = Number.isSafeInteger(numeric)
          ? db.get<{ seq: number }>("SELECT seq FROM events WHERE id = ? AND thread_id = ?", [numeric, threadId])
          : db.get<{ seq: number }>("SELECT seq FROM events WHERE seq = ? AND thread_id = ?", [numeric, threadId]);
        if (!row) throw new RpcError("not-found", "fork message not found");
        return row.seq;
      }
      if (runId !== undefined) {
        const row = db.get<{ seq: number | null }>(
          "SELECT MAX(seq) AS seq FROM events WHERE turn_id = ? AND thread_id = ?",
          [runId, threadId],
        );
        if (!row?.seq) throw new RpcError("not-found", "fork run has no events");
        return row.seq;
      }
      return undefined;
    }, "deferred");
  }
  private appendLifecycle(thread: Thread, action: string, detail?: unknown): Thread {
    const event = this.deps.db.transaction((db) => appendEvent(db, thread.id, {
      kind: action.startsWith("participant.") ? "lifecycle" : action.startsWith("policy.") ? "lifecycle" : "thread." + action.split(".")[1],
      actor: "human",
      payload: { action, detail },
    }), "deferred");
    this.emitEvent(thread, event);
    return this.deps.threads.getThread(thread.id);
  }
  private emitLatest(thread: Thread): void {
    const event = this.deps.db.transaction((db) => latestEvent(db, thread.id), "deferred");
    if (event) this.emitEvent(thread, event);
  }
  private emitEvent(thread: Thread, event: Parameters<typeof toRpcEvent>[0]): void {
    const instanceId = this.normalizeInstance(threadInstance(thread, this.currentInstanceId()))!;
    emitThreadEvent(this.deps.ctx, instanceId, toRpcEvent(event));
  }
}
