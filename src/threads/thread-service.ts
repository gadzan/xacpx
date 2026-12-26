import { createHash, randomUUID } from "node:crypto";
import { basename, isAbsolute, relative, resolve } from "node:path";

import { RpcError } from "@ganglion/xacpx-relay-protocol";

import type { DbService, DbSession } from "./db";
import { isTeamMemberThread } from "./team-membership";
import type {
  AcceptInput,
  AcceptResult,
  AddMemberInput,
  Attempt,
  Claim,
  CreateProfileInput,
  CreateThreadBundleInput,
  CreateThreadBundleResult,
  CreateThreadInput,
  CreateWorkspaceInput,
  ForkInput,
  ForkResult,
  Member,
  Profile,
  RouteResult,
  SettleInput,
  Thread,
  ThreadEvent,
  ThreadHooks,
  ThreadKind,
  ThreadPolicy,
  ThreadService,
  TimelineInput,
  TimelineResult,
  Turn,
  WorkItem,
  Workspace,
} from "./types";
import {
  toAttempt,
  toEvent,
  toMember,
  toProfile,
  toThread,
  toTurn,
  toWorkItem,
  toWorkspace,
  type AttemptRow,
  type EventRow,
  type MemberRow,
  type ProfileRow,
  type ThreadRow,
  type TurnRow,
  type WorkItemRow,
  type WorkspaceRow,
} from "./rows";
import {
  aggregateTurnStatus,
  assertAttemptTransition,
  assertTurnTransition,
  assertWorkItemTransition,
  isTurnTerminal,
  isWorkItemTerminal,
  recoveryAction,
} from "./transitions";

const now = (): string => new Date().toISOString();
const id = (prefix: string): string => `${prefix}_${randomUUID()}`;
const jsonText = (value: unknown): string | null => value === undefined ? null : JSON.stringify(value);

/** True when the thread has a message event after its latest clear boundary. */
export function threadHasConversation(db: DbSession, threadId: string): boolean {
  const cleared = db.get<{ seq: number | null }>(
    "SELECT MAX(seq) AS seq FROM events WHERE thread_id = ? AND kind = 'thread.cleared'",
    [threadId],
  )?.seq ?? 0;
  const message = db.get<{ id: number }>(
    "SELECT id FROM events WHERE thread_id = ? AND kind = 'message' AND seq > ? LIMIT 1",
    [threadId, cleared],
  );
  return Boolean(message);
}

function objectValue(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

function switchTargetValue(value: unknown): Record<string, unknown> | undefined {
  const record = objectValue(value);
  return Object.keys(record).length > 0 ? record : undefined;
}

export interface PendingSwitchState {
  pending: boolean;
  hasPrevious: boolean;
  previous?: Record<string, unknown>;
}

function latestMessageTarget(
  db: DbSession,
  threadId: string,
  afterSeq: number,
  beforeSeq?: number,
): Record<string, unknown> | undefined {
  const message = beforeSeq === undefined
    ? db.get<{ payload_json: string }>(
      "SELECT payload_json FROM events WHERE thread_id = ? AND kind = 'message' AND seq > ? ORDER BY seq DESC LIMIT 1",
      [threadId, afterSeq],
    )
    : db.get<{ payload_json: string }>(
      "SELECT payload_json FROM events WHERE thread_id = ? AND kind = 'message' AND seq > ? AND seq < ? ORDER BY seq DESC LIMIT 1",
      [threadId, afterSeq, beforeSeq],
    );
  const metadata = objectValue(metadataValue(message?.payload_json ?? null).metadata);
  return switchTargetValue(metadata.target);
}

/** Target in force at the latest applied boundary after the last clear. A
 *  legacy pending event has no previous field, so recover it from the event
 *  order without crossing clear, cancellation, or the pending chain itself. */
function appliedTargetAfterClear(
  db: DbSession,
  threadId: string,
  clearedSeq: number,
  boundary: { seq: number; kind: string; payload_json: string },
): Record<string, unknown> | undefined {
  if (boundary.kind === "message") {
    const own = switchTargetValue(objectValue(metadataValue(boundary.payload_json).metadata).target);
    if (own) return own;
  }
  const latestSwitch = db.get<{ seq: number; kind: string; payload_json: string }>(
    "SELECT seq, kind, payload_json FROM events WHERE thread_id = ? AND seq > ? AND seq < ? AND kind IN ('switch.set', 'switch.cancelled') ORDER BY seq DESC LIMIT 1",
    [threadId, clearedSeq, boundary.seq],
  );
  if (latestSwitch?.kind === "switch.set") {
    return switchTargetValue(metadataValue(latestSwitch.payload_json).target);
  }
  if (latestSwitch?.kind === "switch.cancelled") {
    return latestMessageTarget(db, threadId, latestSwitch.seq, boundary.seq);
  }
  return latestMessageTarget(db, threadId, clearedSeq, boundary.seq);
}

/** Derive pending-switch state from the existing switch events after the last
 *  clear boundary. A message or turn.started is the latest applied boundary;
 *  switch events after it form the pending chain, whose first event carries
 *  the effective base target. */
export function pendingSwitchState(db: DbSession, threadId: string): PendingSwitchState {
  const cleared = db.get<{ seq: number | null }>(
    "SELECT MAX(seq) AS seq FROM events WHERE thread_id = ? AND kind = 'thread.cleared'",
    [threadId],
  )?.seq ?? 0;
  const last = db.get<{ seq: number; kind: string; payload_json: string }>(
    "SELECT seq, kind, payload_json FROM events WHERE thread_id = ? AND seq > ? AND kind IN ('switch.set', 'switch.cancelled') ORDER BY seq DESC LIMIT 1",
    [threadId, cleared],
  );
  if (!last || last.kind !== "switch.set") return { pending: false, hasPrevious: false };
  const applied = db.get<{ seq: number; kind: string; payload_json: string }>(
    "SELECT seq, kind, payload_json FROM events WHERE thread_id = ? AND seq > ? AND (kind = 'message' OR kind = 'turn.started') ORDER BY seq DESC LIMIT 1",
    [threadId, cleared],
  );
  if (!applied || last.seq <= applied.seq) return { pending: false, hasPrevious: false };
  const payload = metadataValue(last.payload_json);
  if (Object.prototype.hasOwnProperty.call(payload, "previous")) {
    return { pending: true, hasPrevious: true, previous: switchTargetValue(payload.previous) };
  }
  const previous = appliedTargetAfterClear(db, threadId, cleared, applied);
  return { pending: true, hasPrevious: Boolean(previous), ...(previous ? { previous } : {}) };
}

function metadataValue(raw: string | null): Record<string, unknown> {
  if (!raw) return {};
  try {
    return objectValue(JSON.parse(raw));
  } catch {
    return {};
  }
}

/** Attribution metadata persisted on the accepted message, copied only for known keys. */
function attributionMetadata(db: DbSession, turnId: string): Record<string, unknown> {
  const messageRow = db.get<{ payload_json: string }>(
    "SELECT payload_json FROM events WHERE turn_id = ? AND kind = 'message' ORDER BY seq DESC LIMIT 1", [turnId],
  );
  const messageMetadata = objectValue(metadataValue(messageRow?.payload_json ?? null).metadata);
  const attribution: Record<string, unknown> = {};
  for (const key of ["team", "speaker", "fromLead"]) {
    if (Object.prototype.hasOwnProperty.call(messageMetadata, key)) attribution[key] = messageMetadata[key];
  }
  return attribution;
}

function inside(root: string, path: string): boolean {
  const rel = relative(resolve(root), resolve(path));
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

function privateWorkspaceLocation(root: string, workspace: Workspace): boolean {
  if (inside(root, workspace.path)) return true;
  const legacyRoot = resolve(root, "../../../plugins/plugin-bot-lifecycle/workspaces");
  const isBotName = workspace.name.startsWith("bot-") || basename(resolve(workspace.path)).startsWith("bot-");
  return isBotName && inside(legacyRoot, workspace.path);
}

function samePath(left: string, right: string): boolean {
  const a = resolve(left);
  const b = resolve(right);
  return process.platform === "win32" || process.platform === "darwin" ? a.toLowerCase() === b.toLowerCase() : a === b;
}

function fingerprint(input: AcceptInput): string {
  return createHash("sha256").update(JSON.stringify({
    threadId: input.threadId,
    memberId: input.memberId,
    text: input.text,
    kind: input.kind ?? "prompt",
    ...(input.directedMemberId !== undefined ? { directedMemberId: input.directedMemberId } : {}),
    sideEffectClass: input.sideEffectClass ?? "unknown",
    effectProvenance: input.effectProvenance,
    payload: input.payload,
  })).digest("hex");
}

export class SqliteThreadService implements ThreadService {
  private readonly routingTurns = new Set<string>();
  private readonly removalBarrierPhases = ["deleting", "indeterminate", "retired"];

  constructor(private readonly db: DbService, private readonly hooks: ThreadHooks = {}) {}

  /**
   * One transaction owns workspace resolution, the thread row, every member and
   * the creation event. A failure at any step leaves nothing behind, and the
   * caller publishes the returned event only after the commit.
   */
  createBundle(input: CreateThreadBundleInput): CreateThreadBundleResult {
    return this.db.transaction((db) => {
      const timestamp = now();
      if (!("id" in input.workspace) && input.workspace.ensure.kind === "dedicated") {
        throw new RpcError("dedicated-workspace-restricted", "dedicated workspaces are allocated by Bot lifecycle only");
      }
      const workspace = "id" in input.workspace
        ? this.requireWorkspace(db, input.workspace.id)
        : this.requireWorkspace(db, this.ensureWorkspace(db, input.workspace.ensure, timestamp));
      if (input.thread.kind === "topic" && !input.thread.parentThreadId) throw new Error("topic requires parentThreadId");
      if (input.thread.parentThreadId) this.assertThreadUsable(db, this.requireThread(db, input.thread.parentThreadId));
      this.assertWorkspaceAccess(db, workspace, {
        kind: input.thread.kind,
        ...(input.thread.id ? { threadId: input.thread.id } : {}),
        ...(input.thread.parentThreadId ? { parentThreadId: input.thread.parentThreadId } : {}),
      });
      const workspaceId = workspace.id;
      const threadId = input.thread.id ?? id("th");
      const policy: ThreadPolicy = { instanceId: input.ownerInstanceId, ...(input.thread.policy ?? {}) };
      // New interactive USER threads default to the `auto` permission
      // gear (AUTO-004 PR-1): direct kind only. Group leads, session-
      // kind worker threads (team members, remote hosts) and topic
      // threads inherit the host tuple plus role clamps instead —
      // injecting `auto` there silently rewrote their baseline and
      // stalled headless team/remote flows behind human cards that can
      // never arrive (AUTO-012 CI regression). Threads persisted before
      // this default keep their stored settings untouched.
      if ((input.thread.usage ?? "chat") === "chat" && input.thread.kind === "direct") {
        const settings = objectValue(policy.settings);
        if (typeof settings.permissionMode !== "string" || settings.permissionMode.length === 0) {
          policy.settings = { ...settings, permissionMode: "auto" };
        }
      }
      db.run(`INSERT INTO threads(
        id, kind, usage, parent_thread_id, title, workspace_id, policy_json, switch_target_json, execution_instance_id, execution_driver, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, [
        threadId,
        input.thread.kind,
        input.thread.usage ?? "chat",
        input.thread.parentThreadId ?? null,
        input.thread.title,
        workspaceId,
        JSON.stringify(policy),
        jsonText(policy.switch),
        input.thread.executionInstanceId ?? null,
        input.thread.executionDriver ?? null,
        timestamp,
        timestamp,
      ]);
      const members: Member[] = [];
      const claimed = new Set<string>();
      for (const spec of input.members) {
        if (typeof spec.role !== "string" || spec.role.length === 0) throw new Error("member role is required");
        const profileId = "profileId" in spec.profile
          ? this.requireProfile(db, spec.profile.profileId).id
          : this.ensureProfile(db, { ...spec.profile.ensure, workspaceId }, timestamp);
        const profile = this.requireProfile(db, profileId);
        if (this.removalBarrierPhases.includes(profile.removalPhase)) throw new Error("profile removal barrier");
        if (claimed.has(profileId)) throw new Error(`duplicate member profile: ${profileId}`);
        claimed.add(profileId);
        const memberId = id("mb");
        db.run(`INSERT INTO members(id, thread_id, profile_id, role, runtime_binding_json)
          VALUES (?, ?, ?, ?, ?)`, [memberId, threadId, profileId, spec.role, null]);
        members.push(this.requireMember(db, memberId));
      }
      const event = this.appendEvent(db, threadId, { kind: "thread.created", actor: "human", payload: { action: "thread.created" } });
      return { thread: this.requireThread(db, threadId), members, event };
    }, "immediate");
  }

  createThread(input: CreateThreadInput): Thread {
    return this.db.transaction((db) => {
      const timestamp = now();
      const threadId = input.id ?? id("th");
      const policy: ThreadPolicy = { ...(input.policy ?? {}) };
      // Parity with createBundle (AUTO-008/AUTO-012 R2): only a
      // directly-inserted direct-kind interactive user thread receives
      // the `auto` gear default. Group/session/topic kinds and
      // team-internal threads inherit the host tuple instead, and
      // explicit gears are untouched.
      if ((input.usage ?? "chat") === "chat" && input.kind === "direct") {
        const settings = objectValue(policy.settings);
        if (typeof settings.permissionMode !== "string" || settings.permissionMode.length === 0) {
          policy.settings = { ...settings, permissionMode: "auto" };
        }
      }
      if (input.kind === "topic" && !input.parentThreadId) throw new Error("topic requires parentThreadId");
      const workspace = this.requireWorkspace(db, input.workspaceId);
      if (input.parentThreadId) {
        const parent = this.requireThread(db, input.parentThreadId);
        this.assertThreadUsable(db, parent);
      }
      this.assertWorkspaceAccess(db, workspace, {
        kind: input.kind,
        ...(input.id ? { threadId: input.id } : {}),
        ...(input.parentThreadId ? { parentThreadId: input.parentThreadId } : {}),
      });
      db.run(`INSERT INTO threads(
        id, kind, usage, parent_thread_id, title, workspace_id, policy_json, switch_target_json, execution_instance_id, execution_driver, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, [
        threadId,
        input.kind,
        input.usage ?? "chat",
        input.parentThreadId ?? null,
        input.title,
        input.workspaceId,
        JSON.stringify(policy),
        jsonText(policy.switch),
        input.executionInstanceId ?? null,
        input.executionDriver ?? null,
        timestamp,
        timestamp,
      ]);
      return this.requireThread(db, threadId);
    });
  }

  assertThreadCreatable(input: {
    kind: ThreadKind;
    workspaceId: string;
    threadId?: string;
    parentThreadId?: string;
  }): void {
    this.db.transaction((db) => {
      const workspace = this.requireWorkspace(db, input.workspaceId);
      if (input.parentThreadId) this.assertThreadUsable(db, this.requireThread(db, input.parentThreadId));
      this.assertWorkspaceAccess(db, workspace, {
        kind: input.kind,
        ...(input.threadId ? { threadId: input.threadId } : {}),
        ...(input.parentThreadId ? { parentThreadId: input.parentThreadId } : {}),
      });
    }, "deferred");
  }

  createProfile(input: CreateProfileInput): Profile {
    return this.db.transaction((db) => {
      const timestamp = now();
      const profileId = input.id ?? id("pf");
      db.run(`INSERT INTO profiles(
        id, name, agent, driver, model, effort, persona, instructions, avatar, workspace_id, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, [
        profileId,
        input.name,
        input.agent,
        input.driver,
        input.model ?? null,
        input.effort ?? null,
        input.persona ?? null,
        input.instructions ?? null,
        jsonText(input.avatar),
        input.workspaceId,
        timestamp,
        timestamp,
      ]);
      return this.requireProfile(db, profileId);
    });
  }

  createWorkspace(input: CreateWorkspaceInput): Workspace {
    return this.db.transaction((db) => {
      const timestamp = now();
      const workspaceId = input.id ?? id("ws");
      db.run(`INSERT INTO workspaces(
        id, name, path, kind, parent_workspace_id, branch, execution_instance_id, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`, [
        workspaceId,
        input.name,
        input.path,
        input.kind ?? "registered",
        input.parentWorkspaceId ?? null,
        input.branch ?? null,
        input.executionInstanceId ?? null,
        timestamp,
        timestamp,
      ]);
      return this.requireWorkspace(db, workspaceId);
    });
  }

  addMember(input: AddMemberInput): Member {
    return this.db.transaction((db) => {
      const thread = this.requireThread(db, input.threadId);
      const profile = this.requireProfile(db, input.profileId);
      this.assertThreadUsable(db, thread);
      this.assertWorkspaceAccess(db, this.requireWorkspace(db, thread.workspaceId), {
        kind: thread.kind,
        threadId: thread.id,
        ...(thread.parentThreadId ? { parentThreadId: thread.parentThreadId } : {}),
      });
      if (this.removalBarrierPhases.includes(profile.removalPhase)) throw new Error("profile removal barrier");
      const memberId = input.id ?? id("mb");
      db.run(`INSERT INTO members(id, thread_id, profile_id, role, runtime_binding_json)
        VALUES (?, ?, ?, ?, ?)`, [
        memberId,
        input.threadId,
        input.profileId,
        input.role ?? "member",
        jsonText(input.runtimeBinding),
      ]);
      return this.requireMember(db, memberId);
    });
  }

  getThread(threadId: string): Thread {
    return this.db.transaction((db) => this.requireThread(db, threadId), "deferred");
  }

  accept(input: AcceptInput): AcceptResult {
    const contentFingerprint = fingerprint(input);
    const requestFingerprint = input.fingerprint !== undefined
      ? createHash("sha256").update(`${input.fingerprint}\0${contentFingerprint}`).digest("hex")
      : contentFingerprint;
    return this.db.transaction((db) => {
      const receipt = db.get<{ fingerprint: string; result_ref: string | null }>(
        "SELECT fingerprint, result_ref FROM receipts WHERE scope = ? AND source = ? AND request_id = ?",
        [input.scope, input.source, input.requestId],
      );
      if (receipt) {
        if (receipt.fingerprint !== requestFingerprint) throw new Error("request fingerprint conflict");
        if (!receipt.result_ref) throw new Error("receipt has no result");
        const existing = db.get<{ id: string }>("SELECT id FROM turns WHERE id = ?", [receipt.result_ref]);
        if (existing) return { turnId: receipt.result_ref, replayed: true };
        db.run("DELETE FROM receipts WHERE scope = ? AND source = ? AND request_id = ?", [input.scope, input.source, input.requestId]);
      }

      const thread = this.requireThread(db, input.threadId);
      const member = this.requireMember(db, input.memberId);
      if (member.threadId !== thread.id) throw new Error("member does not belong to thread");
      if (input.directedMemberId !== undefined && input.directedMemberId !== member.id) {
        throw new Error("directed member must match the accepted member");
      }
      this.assertUsable(db, thread, member);
      const timestamp = now();
      const turnId = id("tu");
      const workItemId = id("wi");
      const attemptId = id("at");
      const kind = input.kind ?? "prompt";
      db.run(`INSERT INTO turns(id, thread_id, kind, status, request_id, directed_member_id, clear_epoch, created_at, updated_at)
        VALUES (?, ?, ?, 'accepted', ?, ?, ?, ?, ?)`, [
        turnId,
        thread.id,
        kind,
        input.requestId,
        input.directedMemberId ?? null,
        thread.clearEpoch,
        timestamp,
        timestamp,
      ]);
      db.run(`INSERT INTO work_items(id, turn_id, thread_id, member_id, status, queue_order, created_at, updated_at)
        VALUES (?, ?, ?, ?, 'queued', ?, ?, ?)`, [workItemId, turnId, thread.id, member.id, this.nextQueueOrder(db, thread.id), timestamp, timestamp]);
      db.run(`INSERT INTO attempts(id, work_item_id, status, side_effect_class, result_json, created_at, updated_at)
        VALUES (?, ?, 'pending', ?, ?, ?, ?)`, [
        attemptId,
        workItemId,
        input.sideEffectClass ?? "unknown",
        JSON.stringify({ origin: "human", effectProvenance: input.effectProvenance }),
        timestamp,
        timestamp,
      ]);
      this.appendEvent(db, thread.id, {
        turnId,
        workItemId,
        kind: "message",
        actor: "human",
        payload: { text: input.text, metadata: input.payload },
      });
      db.run(`INSERT INTO receipts(scope, source, request_id, fingerprint, result_ref, created_at)
        VALUES (?, ?, ?, ?, ?, ?)`, [
        input.scope,
        input.source,
        input.requestId,
        requestFingerprint,
        turnId,
        timestamp,
      ]);
      return { turnId, replayed: false };
    });
  }

  async route(turnId: string, requestedMemberIds?: string[]): Promise<RouteResult> {
    if (this.routingTurns.has(turnId)) throw new Error("route already in progress");
    this.routingTurns.add(turnId);
    try {
      return await this.routeLocked(turnId, requestedMemberIds);
    } finally {
      this.routingTurns.delete(turnId);
    }
  }

  private async routeLocked(turnId: string, requestedMemberIds?: string[]): Promise<RouteResult> {
    const initial = this.db.transaction((db) => {
      const turn = this.requireTurn(db, turnId);
      const thread = this.requireThread(db, turn.threadId);
      const liveMemberIds = db.all<{ member_id: string; status: WorkItem["status"] }>(
        "SELECT member_id, status FROM work_items WHERE turn_id = ? ORDER BY created_at, id",
        [turnId],
      ).filter((row) => !isWorkItemTerminal(row.status)).map((row) => row.member_id);
      return { turn, thread, liveMemberIds };
    }, "deferred");
    // A host-directed turn is bound to the verified member persisted at accept
    // time. Mentions, roundtable policy, requested ids and route hooks never
    // get to widen or swap that target.
    const decision = initial.turn.directedMemberId
      ? { memberIds: [initial.turn.directedMemberId], candidateMemberIds: [initial.turn.directedMemberId], rounds: 1 }
      : this.hooks.route
        ? await this.hooks.route({ thread: initial.thread, turn: initial.turn, requestedMemberIds })
        : { memberIds: requestedMemberIds ?? initial.liveMemberIds };
    if (decision.memberIds.length === 0) throw new Error("route requires at least one member");
    const memberIds = [...new Set(decision.memberIds)];
    if (memberIds.length !== decision.memberIds.length) throw new Error("route decision repeats a member");
    const offered = decision.candidateMemberIds;
    if (offered && memberIds.some((memberId) => !offered.includes(memberId))) {
      throw new Error("route decision selects a member outside the snapshot");
    }
    const rounds = decision.rounds ?? 1;
    if (!Number.isSafeInteger(rounds) || rounds < 1 || rounds > 3) {
      throw new Error("route decision rounds must be between 1 and 3");
    }

    return this.db.transaction((db) => {
      const thread = this.requireThread(db, initial.thread.id);
      const turn = this.requireTurn(db, turnId);
      if (turn.status !== "accepted" && turn.status !== "routing") throw new Error("turn is not routable");
      if (turn.clearEpoch !== thread.clearEpoch) throw new Error("stale turn epoch");
      if (turn.revision !== initial.turn.revision) throw new Error("turn changed while routing");
      this.assertThreadUsable(db, thread);
      const existingRows = db.all<WorkItemRow>(
        "SELECT * FROM work_items WHERE turn_id = ? AND status != 'cancelled' ORDER BY created_at, id",
        [turnId],
      );
      const liveAttempt = db.get<{ id: string }>(`SELECT a.id FROM attempts a
        JOIN work_items w ON w.id = a.work_item_id
        WHERE w.turn_id = ? AND a.status IN ('claimed', 'started') LIMIT 1`, [turnId]);
      if (liveAttempt) throw new Error("cannot route started work");
      if (rounds > 1 && existingRows.some((row) => row.round > 1)) throw new Error("roundtable route cannot be replayed after work exists");
      const existing = new Map(existingRows
        .filter((row) => !isWorkItemTerminal(row.status))
        .map((row) => [row.member_id, row]));
      const terminal = new Map<string, WorkItemRow[]>();
      for (const row of existingRows) {
        if (!isWorkItemTerminal(row.status)) continue;
        terminal.set(row.member_id, [...(terminal.get(row.member_id) ?? []), row]);
      }
      const timestamp = now();
      const workItemIds: string[] = [];
      for (const row of existingRows) {
        if (isWorkItemTerminal(row.status) || memberIds.includes(row.member_id)) continue;
        db.run("UPDATE attempts SET status = 'cancelled', owner_id = NULL, lease_expires_at = NULL, updated_at = ? WHERE work_item_id = ? AND status = 'pending'", [timestamp, row.id]);
        db.run("UPDATE work_items SET status = 'cancelled', updated_at = ? WHERE id = ? AND status = ?", [timestamp, row.id, row.status]);
      }
      for (const memberId of memberIds) {
        const member = this.requireMember(db, memberId);
        if (member.threadId !== thread.id) throw new Error("route member does not belong to thread");
        this.assertUsable(db, thread, member);
        if (turn.directedMemberId !== undefined && member.role === "observer") {
          throw new Error("directed target is not a qualified working member (observer)");
        }
        const found = existing.get(memberId);
        if (found) {
          workItemIds.push(found.id);
          continue;
        }
        const prior = terminal.get(memberId) ?? [];
        if (prior.some((row) => row.status !== "failed")) throw new Error("cannot reroute member with terminal work");
        const workItemId = id("wi");
        db.run(`INSERT INTO work_items(id, turn_id, thread_id, member_id, status, queue_order, created_at, updated_at)
          VALUES (?, ?, ?, ?, 'queued', ?, ?, ?)`, [workItemId, turnId, thread.id, memberId, this.nextQueueOrder(db, thread.id), timestamp, timestamp]);
        db.run(`INSERT INTO attempts(id, work_item_id, status, result_json, created_at, updated_at)
          VALUES (?, ?, 'pending', ?, ?, ?)`, [id("at"), workItemId, JSON.stringify({ origin: "router" }), timestamp, timestamp]);
        workItemIds.push(workItemId);
      }
      for (let round = 2; round <= rounds; round += 1) {
        for (const memberId of memberIds) {
          const member = this.requireMember(db, memberId);
          if (member.threadId !== thread.id) throw new Error("route member does not belong to thread");
          this.assertUsable(db, thread, member);
          const workItemId = id("wi");
          db.run(`INSERT INTO work_items(id, turn_id, thread_id, member_id, status, round, queue_order, created_at, updated_at)
            VALUES (?, ?, ?, ?, 'queued', ?, ?, ?, ?)`, [workItemId, turnId, thread.id, memberId, round, this.nextQueueOrder(db, thread.id), timestamp, timestamp]);
          db.run(`INSERT INTO attempts(id, work_item_id, status, result_json, created_at, updated_at)
            VALUES (?, ?, 'pending', ?, ?, ?)`, [id("at"), workItemId, JSON.stringify({ origin: "router", round }), timestamp, timestamp]);
          workItemIds.push(workItemId);
        }
      }
      assertTurnTransition(turn.status, "routing");
      const changed = db.run("UPDATE turns SET status = 'routing', revision = revision + 1, updated_at = ? WHERE id = ? AND status = ?", [timestamp, turnId, turn.status]);
      if (Number(changed.changes) !== 1) throw new Error("route CAS failed");
      this.appendEvent(db, thread.id, { turnId, kind: "route", actor: "system", payload: { memberIds, rounds } });
      return { turnId, workItemIds };
    });
  }

  claim(ownerId: string, leaseMs = 30_000): Claim | undefined {
    if (!ownerId) throw new Error("ownerId is required");
    if (!Number.isFinite(leaseMs) || leaseMs <= 0) throw new Error("leaseMs must be positive");
    return this.db.transaction((db) => {
      this.recoverExpiredInTx(db, now());
      const rows = db.all<AttemptRow>(`SELECT a.* FROM attempts a
        JOIN work_items w ON w.id = a.work_item_id
        JOIN turns t ON t.id = w.turn_id
        JOIN threads th ON th.id = w.thread_id
        WHERE a.status = 'pending' AND w.status = 'queued'
          AND th.queue_paused = 0
          AND t.status IN ('accepted', 'routing', 'running')
        ORDER BY w.round, w.queue_order, w.created_at, w.id, a.created_at, a.id`);
      let selected: { row: AttemptRow; workItem: WorkItem; turn: Turn; thread: Thread; member: Member } | undefined;
      for (const row of rows) {
        const workItem = this.requireWorkItem(db, row.work_item_id);
        if (workItem.round > 1) {
          const earlier = db.get<{ id: string }>(
            `SELECT id FROM work_items WHERE turn_id = ? AND round < ?
             AND status NOT IN ('completed', 'failed', 'cancelled', 'indeterminate') LIMIT 1`,
            [workItem.turnId, workItem.round],
          );
          if (earlier) continue;
        }
        const turn = this.requireTurn(db, workItem.turnId);
        const thread = this.requireThread(db, turn.threadId);
        if (this.routingTurns.has(turn.id)) continue;
        if (turn.clearEpoch !== thread.clearEpoch) continue;
        const memberBusy = db.get<{ id: string }>(
          `SELECT a.id FROM attempts a
           JOIN work_items w ON w.id = a.work_item_id
           WHERE w.thread_id = ? AND w.member_id = ?
             AND a.status IN ('claimed', 'started')
           LIMIT 1`,
          [workItem.threadId, workItem.memberId],
        );
        if (memberBusy) continue;
        const member = this.requireMember(db, workItem.memberId);
        try {
          this.assertUsable(db, thread, member);
        } catch {
          continue;
        }
        selected = { row, workItem, turn, thread, member };
        break;
      }
      if (!selected) return undefined;
      const { row, turn, thread } = selected;
      const timestamp = now();
      const leaseExpiresAt = new Date(Date.parse(timestamp) + leaseMs).toISOString();
      const changed = db.run(`UPDATE attempts SET status = 'claimed', owner_id = ?, lease_expires_at = ?,
        generation = generation + 1, updated_at = ? WHERE id = ? AND status = 'pending'`, [
        ownerId,
        leaseExpiresAt,
        timestamp,
        row.id,
      ]);
      if (Number(changed.changes) !== 1) throw new Error("claim CAS failed");
      return {
        attemptId: row.id,
        workItemId: row.work_item_id,
        turnId: turn.id,
        threadId: thread.id,
        generation: row.generation + 1,
        ownerId,
        leaseExpiresAt,
        clearEpoch: thread.clearEpoch,
        sideEffectClass: row.side_effect_class,
      };
    });
  }

  async start(claim: Claim): Promise<Attempt> {
    const before = this.db.transaction((db) => {
      const attempt = this.requireAttempt(db, claim.attemptId);
      const workItem = this.requireWorkItem(db, attempt.workItemId);
      const turn = this.requireTurn(db, workItem.turnId);
      const thread = this.requireThread(db, turn.threadId);
      this.assertClaim(db, claim, attempt, workItem, turn, thread, now());
      this.assertUsable(db, thread, this.requireMember(db, workItem.memberId));
      if (isTurnTerminal(turn.status)) throw new Error("turn is terminal");
      return { attempt, workItem, turn, thread };
    }, "deferred");
    let decision: Awaited<ReturnType<NonNullable<ThreadHooks["beforeTurn"]>>>;
    try {
      decision = this.hooks.beforeTurn
        ? await this.hooks.beforeTurn({ claim, thread: before.thread, turn: before.turn, workItem: before.workItem })
        : undefined;
    } catch (error) {
      this.failClaim(claim, error instanceof Error ? error.message : String(error));
      throw error;
    }
    if (decision?.veto) {
      this.failClaim(claim, decision.veto);
      throw new Error(decision.veto);
    }
    return this.db.transaction((db) => {
      const timestamp = now();
      const attempt = this.requireAttempt(db, claim.attemptId);
      const workItem = this.requireWorkItem(db, attempt.workItemId);
      const turn = this.requireTurn(db, workItem.turnId);
      const thread = this.requireThread(db, turn.threadId);
      this.assertClaim(db, claim, attempt, workItem, turn, thread, timestamp);
      this.assertUsable(db, thread, this.requireMember(db, workItem.memberId));
      if (isTurnTerminal(turn.status)) throw new Error("turn is terminal");
      assertAttemptTransition(attempt.status, "started");
      assertWorkItemTransition(workItem.status, "running");
      assertTurnTransition(turn.status, "running");
      const result = {
        ...objectValue(attempt.result),
        annotations: {
          ...objectValue(objectValue(attempt.result).annotations),
          ...(decision?.annotations ?? {}),
        },
        startedAt: timestamp,
      };
      const attemptChanged = db.run(`UPDATE attempts SET status = 'started', result_json = ?, updated_at = ?
        WHERE id = ? AND status = 'claimed' AND generation = ? AND owner_id = ?`, [
        JSON.stringify(result),
        timestamp,
        attempt.id,
        claim.generation,
        claim.ownerId,
      ]);
      if (Number(attemptChanged.changes) !== 1) throw new Error("start CAS failed");
      const workChanged = db.run("UPDATE work_items SET status = 'running', updated_at = ? WHERE id = ? AND status = ?", [timestamp, workItem.id, workItem.status]);
      if (Number(workChanged.changes) !== 1) throw new Error("work item CAS failed");
      if (!isTurnTerminal(turn.status)) {
        const turnChanged = db.run("UPDATE turns SET status = 'running', revision = revision + 1, updated_at = ? WHERE id = ? AND status = ?", [timestamp, turn.id, turn.status]);
        if (Number(turnChanged.changes) !== 1) throw new Error("turn CAS failed");
      }      this.appendEvent(db, thread.id, {
        turnId: turn.id,
        workItemId: workItem.id,
        kind: "turn.started",
        actor: claim.ownerId,
        payload: { attemptId: attempt.id, generation: claim.generation },
      });
      return this.requireAttempt(db, attempt.id);
    });
  }

  async settle(input: SettleInput): Promise<void> {
    const settled = this.db.transaction((db) => {
      const timestamp = now();
      const attempt = this.requireAttempt(db, input.claim.attemptId);
      const workItem = this.requireWorkItem(db, attempt.workItemId);
      const turn = this.requireTurn(db, workItem.turnId);
      const thread = this.requireThread(db, turn.threadId);
      if (attempt.ownerId !== input.claim.ownerId || attempt.generation !== input.claim.generation) {
        throw new Error("stale claim");
      }
      if (attempt.workItemId !== input.claim.workItemId || workItem.turnId !== input.claim.turnId || turn.threadId !== input.claim.threadId) {
        throw new Error("claim identity mismatch");
      }
      if (turn.clearEpoch !== thread.clearEpoch || input.claim.clearEpoch !== thread.clearEpoch) throw new Error("stale turn epoch");
      if (!["claimed", "started", "indeterminate"].includes(attempt.status)) throw new Error("attempt is not settleable");
      assertAttemptTransition(attempt.status, input.status);
      assertWorkItemTransition(workItem.status, input.status);
      const result = { ...objectValue(attempt.result), result: input.result, settledAt: timestamp };
      const attemptChanged = db.run(`UPDATE attempts SET status = ?, owner_id = NULL, lease_expires_at = NULL, result_json = ?, updated_at = ?
        WHERE id = ? AND generation = ? AND owner_id = ? AND status IN ('claimed', 'started', 'indeterminate')`, [
        input.status,
        JSON.stringify(result),
        timestamp,
        attempt.id,
        input.claim.generation,
        input.claim.ownerId,
      ]);
      if (Number(attemptChanged.changes) !== 1) throw new Error("settle CAS failed");
      const workChanged = db.run("UPDATE work_items SET status = ?, updated_at = ? WHERE id = ? AND status = ?", [input.status, timestamp, workItem.id, workItem.status]);
      if (Number(workChanged.changes) !== 1) throw new Error("work item CAS failed");
      const statuses = db.all<{ status: WorkItem["status"] }>("SELECT status FROM work_items WHERE turn_id = ?", [turn.id])
        .map((row) => row.status);
      const turnStatus = aggregateTurnStatus(statuses);
      const attribution = attributionMetadata(db, turn.id);
      const internalThread = thread.usage === "team-internal";
      const teamMemberThread = this.hooks.isTeamMemberThread?.(thread.id) ?? isTeamMemberThread(db, thread.id);
      this.appendEvent(db, thread.id, {
        turnId: turn.id,
        workItemId: workItem.id,
        kind: "turn.settled",
        actor: input.claim.ownerId,
        payload: {
          status: input.status,
          result: input.result,
          turnStatus,
          turnTerminal: isTurnTerminal(turnStatus),
          ...(internalThread ? { threadInternal: true } : {}),
          ...(teamMemberThread ? { teamMember: true } : {}),
          ...(Object.keys(attribution).length > 0 ? { metadata: attribution } : {}),
        },
      });
      if (turnStatus !== turn.status && isTurnTerminal(turnStatus)) {
        assertTurnTransition(turn.status, turnStatus);
        db.run("UPDATE turns SET status = ?, revision = revision + 1, updated_at = ? WHERE id = ?", [turnStatus, timestamp, turn.id]);
      }
      return {
        thread: this.requireThread(db, thread.id),
        turn: this.requireTurn(db, turn.id),
        workItem: this.requireWorkItem(db, workItem.id),
        attempt: this.requireAttempt(db, attempt.id),
      };
    });
    try {
      await this.hooks.afterTurn?.(settled);
    } catch {
      // Settlement is already committed; post-commit observers cannot roll it back.
    }
  }

  cancel(turnId: string, reason?: string): void {
    this.db.transaction((db) => {
      const timestamp = now();
      const turn = this.requireTurn(db, turnId);
      if (isTurnTerminal(turn.status) && turn.status !== "indeterminate") return;
      assertTurnTransition(turn.status, "cancelled");
      db.run("UPDATE turns SET status = 'cancelled', revision = revision + 1, updated_at = ? WHERE id = ?", [timestamp, turnId]);
      const thread = this.requireThread(db, turn.threadId);
      const handoff = objectValue(thread.policy.handoff);
      if (handoff.deliveredTurnId === turnId) {
        const remaining = { ...handoff };
        delete remaining.deliveredTurnId;
        db.run("UPDATE threads SET policy_json = ? WHERE id = ?", [
          JSON.stringify({ ...thread.policy, handoff: { ...remaining, consumed: false } }),
          thread.id,
        ]);
      }
      db.run(`UPDATE work_items SET status = 'cancelled', updated_at = ?
        WHERE turn_id = ? AND status NOT IN ('completed', 'failed', 'cancelled')`, [timestamp, turnId]);
      db.run(`UPDATE attempts SET status = 'cancelled', owner_id = NULL, lease_expires_at = NULL, updated_at = ?
        WHERE work_item_id IN (SELECT id FROM work_items WHERE turn_id = ?)
          AND status NOT IN ('completed', 'failed', 'cancelled')`, [timestamp, turnId]);
      this.appendEvent(db, turn.threadId, { turnId, kind: "turn.cancelled", actor: "system", payload: { ...(reason ? { reason } : {}), turnStatus: "cancelled", turnTerminal: true } });
      // Same self-heal as turns.queue.cancel: an emptied queue must not stay silently paused.
      const remaining = db.get<{ count: number }>(
        "SELECT COUNT(*) AS count FROM work_items WHERE thread_id = ? AND status = 'queued'",
        [turn.threadId],
      );
      if (!remaining || Number(remaining.count) === 0) {
        db.run("UPDATE threads SET queue_paused = 0 WHERE id = ? AND queue_paused = 1", [turn.threadId]);
      }
    });
  }

  fork(input: ForkInput): ForkResult {
    return this.db.transaction((db) => {
      const source = this.requireThread(db, input.sourceThreadId);
      this.assertThreadUsable(db, source);
      const targetKind: ThreadKind = input.targetKind ?? source.kind;
      const inheritedParentThreadId = input.parentThreadId ?? source.parentThreadId ?? null;
      // Topics require a parent by schema invariant; every other kind can drop
      // an inherited edge so a sidebar fork survives its parent's lifecycle.
      const parentThreadId = input.detachParent && targetKind !== "topic" ? null : inheritedParentThreadId;
      if (targetKind === "topic" && !parentThreadId) throw new Error("topic fork requires parentThreadId");
      if (parentThreadId) this.assertThreadUsable(db, this.requireThread(db, parentThreadId));
      this.assertWorkspaceAccess(db, this.requireWorkspace(db, source.workspaceId), {
        kind: targetKind,
        ...(parentThreadId ? { parentThreadId } : {}),
      });
      const throughSeq = input.throughSeq ?? source.nextSeq;
      if (throughSeq < 0 || throughSeq > source.nextSeq) throw new Error("fork boundary is out of range");
      const timestamp = now();
      const threadId = id("th");
      const copiedMembers: MemberRow[] = [];
      const copiedProfiles = new Map<string, Profile>();
      const allMembers = db.all<MemberRow>("SELECT * FROM members WHERE thread_id = ? ORDER BY id", [source.id]);
      // A sidebar fork targeting a session is a standalone conversation: keep
      // only the source lead (when the source was another kind, e.g. group),
      // never the group's full member/roundtable roster.
      const sourceLeadRow = allMembers.find((member) => member.enabled && member.role === "lead")
        ?? allMembers.find((member) => member.enabled);
      const members = targetKind === "session" && source.kind !== "session"
        ? (sourceLeadRow ? [sourceLeadRow] : [])
        : allMembers;
      for (const member of members) {
        if (!member.enabled) continue;
        const profile = this.requireProfile(db, member.profile_id);
        if (this.removalBarrierPhases.includes(profile.removalPhase)) throw new Error("profile removal barrier");
        copiedMembers.push(member);
        copiedProfiles.set(member.id, profile);
      }
      const sourceLead = copiedMembers.find((member) => member.role === "lead") ?? copiedMembers[0];
      const sourceAgent = sourceLead ? copiedProfiles.get(sourceLead.id)?.agent : undefined;
      const executionInstanceId = input.executionInstanceId ?? source.executionInstanceId;
      const executionChanged = input.executionInstanceId !== undefined && input.executionInstanceId !== source.executionInstanceId;
      const agentChanged = input.targetAgent !== undefined && input.targetAgent !== sourceAgent;
      const executionDriver = executionChanged || agentChanged ? undefined : source.executionDriver;
      const handoffMode = input.handoffMode ?? "none";
      const sourceSwitchTarget = objectValue(source.switchTarget);
      const crossAgent = input.targetAgent !== undefined && input.targetAgent !== sourceSwitchTarget.agent;
      const switchTarget: Record<string, unknown> = crossAgent
        ? { agent: input.targetAgent }
        : { ...sourceSwitchTarget };
      if (!crossAgent && input.targetAgent !== undefined) switchTarget.agent = input.targetAgent;
      if (!crossAgent && input.executionInstanceId !== undefined && Object.hasOwn(switchTarget, "executionInstanceId")) {
        switchTarget.executionInstanceId = input.executionInstanceId;
      }
      const policy = {
        ...(typeof source.policy.instanceId === "string" ? { instanceId: source.policy.instanceId } : {}),
        forkedFrom: { threadId: source.id, throughSeq },
        ...(input.handoffMode !== undefined
          ? { handoff: { mode: handoffMode, sourceThreadId: source.id, throughSeq, consumed: false } }
          : {}),
      };
      db.run(`INSERT INTO threads(
        id, kind, usage, parent_thread_id, title, workspace_id, policy_json, switch_target_json, execution_instance_id, execution_driver, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, [
        threadId,
        targetKind,
        source.usage ?? "chat",
        parentThreadId,
        input.title ?? `${source.title} (fork)`,
        source.workspaceId,
        JSON.stringify(policy),
        Object.keys(switchTarget).length > 0 ? JSON.stringify(switchTarget) : null,
        executionInstanceId ?? null,
        executionDriver ?? null,
        timestamp,
        timestamp,
      ]);
      const memberSpecs: Array<{ profileId: string; role: string; memoryCursor: number; sourceMemberId?: string }> = copiedMembers.map((member) => ({
        profileId: member.profile_id,
        role: member.role,
        memoryCursor: member.memory_cursor,
        sourceMemberId: member.id,
      }));
      if (input.targetAgent) {
        let target = memberSpecs.find((member) => copiedProfiles.get(member.sourceMemberId ?? "")?.agent === input.targetAgent);
        if (!target) {
          const existing = db.get<{ id: string }>(
            "SELECT id FROM profiles WHERE agent = ? AND workspace_id = ? AND removal_phase = 'active' ORDER BY id LIMIT 1",
            [input.targetAgent, source.workspaceId],
          );
          let profile = existing ? this.requireProfile(db, existing.id) : undefined;
          if (!profile) {
            const profileId = id("pf");
            db.run(`INSERT INTO profiles(id, name, agent, driver, workspace_id, created_at, updated_at)
              VALUES (?, ?, ?, ?, ?, ?, ?)`, [
              profileId, input.targetAgent, input.targetAgent, input.targetAgent, source.workspaceId, timestamp, timestamp,
            ]);
            profile = this.requireProfile(db, profileId);
          }
          target = { profileId: profile.id, role: "member", memoryCursor: 0 };
          memberSpecs.push(target);
        }
        for (const member of memberSpecs) {
          if (member.role === "lead") member.role = "member";
        }
        target.role = "lead";
      }
      for (const member of memberSpecs) {
        db.run(`INSERT INTO members(id, thread_id, profile_id, role, memory_cursor, runtime_binding_json)
          VALUES (?, ?, ?, ?, ?, ?)`, [
          id("mb"),
          threadId,
          member.profileId,
          member.role,
          member.memoryCursor,
          null,
        ]);
      }
      const events = db.all<EventRow>("SELECT * FROM events WHERE thread_id = ? AND seq <= ? ORDER BY seq", [source.id, throughSeq]);
      for (const event of events) {
        this.appendEvent(db, threadId, {
          kind: event.kind,
          actor: event.actor,
          payload: JSON.parse(event.payload_json),
          createdAt: event.created_at,
        });
      }
      this.appendEvent(db, threadId, {
        kind: "handoff",
        actor: "system",
        payload: {
          mode: handoffMode,
          sourceThreadId: source.id,
          throughSeq,
          ...(input.targetAgent ? { targetAgent: input.targetAgent } : {}),
          ...(executionInstanceId ? { executionInstanceId } : {}),
        },
      });
      return { threadId, copiedEvents: events.length };
    });
  }

  clear(threadId: string): Thread {
    return this.db.transaction((db) => {
      const thread = this.requireThread(db, threadId);
      const timestamp = now();
      const policy = { ...thread.policy };
      delete policy.parked;
      delete policy.handoff;
      delete policy.switch;
      delete policy.nativeSession;
      const changed = db.run(`UPDATE threads SET clear_epoch = clear_epoch + 1, revision = revision + 1, queue_paused = 0,
        policy_json = ?, switch_target_json = NULL, updated_at = ? WHERE id = ? AND revision = ?`, [
        JSON.stringify(policy),
        timestamp,
        threadId,
        thread.revision,
      ]);
      if (Number(changed.changes) !== 1) throw new Error("clear CAS failed");
      db.run(`UPDATE attempts SET status = 'cancelled', owner_id = NULL, lease_expires_at = NULL, updated_at = ?
        WHERE status NOT IN ('completed', 'failed', 'cancelled') AND work_item_id IN (
          SELECT w.id FROM work_items w JOIN turns t ON t.id = w.turn_id WHERE t.thread_id = ?
        )`, [timestamp, threadId]);
      db.run(`UPDATE work_items SET status = 'cancelled', updated_at = ?
        WHERE thread_id = ? AND status NOT IN ('completed', 'failed', 'cancelled')`, [timestamp, threadId]);
      db.run(`UPDATE turns SET status = 'cancelled', revision = revision + 1, updated_at = ?
        WHERE thread_id = ? AND status NOT IN ('completed', 'failed', 'cancelled')`, [timestamp, threadId]);
      this.appendEvent(db, threadId, { kind: "thread.cleared", actor: "system", payload: { clearEpoch: thread.clearEpoch + 1 } });
      const cleared = this.requireThread(db, threadId);
      db.run("UPDATE members SET memory_cursor = MAX(memory_cursor, ?) WHERE thread_id = ?", [cleared.nextSeq, threadId]);
      return cleared;
    });
  }

  switchSet(threadId: string, target: unknown): Thread {
    return this.db.transaction((db) => {
      const thread = this.requireThread(db, threadId);
      const timestamp = now();
      const policy = { ...thread.policy, switch: target };
      const changed = db.run(`UPDATE threads SET switch_target_json = ?, policy_json = ?, revision = revision + 1, updated_at = ?
        WHERE id = ? AND revision = ?`, [JSON.stringify(target), JSON.stringify(policy), timestamp, threadId, thread.revision]);
      if (Number(changed.changes) !== 1) throw new Error("switch CAS failed");
      if (threadHasConversation(db, threadId)) {
        const pending = pendingSwitchState(db, threadId);
        const previous = pending.pending
          ? (pending.hasPrevious ? pending.previous : undefined)
          : switchTargetValue(thread.switchTarget);
        this.appendEvent(db, threadId, {
          kind: "switch.set",
          actor: "system",
          payload: { target, previous: previous ?? null },
        });
      }
      return this.requireThread(db, threadId);
    });
  }

  switchCancel(threadId: string): Thread {
    return this.db.transaction((db) => {
      const thread = this.requireThread(db, threadId);
      const timestamp = now();
      const pending = pendingSwitchState(db, threadId);
      const restored = pending.pending && pending.hasPrevious ? pending.previous : undefined;
      const policy = { ...thread.policy };
      if (restored) policy.switch = restored;
      else delete policy.switch;
      const changed = db.run(`UPDATE threads SET switch_target_json = ?, policy_json = ?, revision = revision + 1, updated_at = ?
        WHERE id = ? AND revision = ?`, [restored ? JSON.stringify(restored) : null, JSON.stringify(policy), timestamp, threadId, thread.revision]);
      if (Number(changed.changes) !== 1) throw new Error("switch CAS failed");
      this.appendEvent(db, threadId, { kind: "switch.cancelled", actor: "system", payload: {} });
      return this.requireThread(db, threadId);
    });
  }

  assertArchiveAllowed(threadId: string, archived = true): void {
    this.db.transaction((db) => {
      const thread = this.requireThread(db, threadId);
      if (archived) this.assertNoActiveWork(db, thread.id);
    }, "deferred");
  }

  archive(threadId: string, archived = true): Thread {
    return this.db.transaction((db) => {
      const thread = this.requireThread(db, threadId);
      if (archived) this.assertNoActiveWork(db, thread.id);
      const timestamp = now();
      db.run("UPDATE threads SET archived = ?, revision = revision + 1, updated_at = ? WHERE id = ?", [archived ? 1 : 0, timestamp, threadId]);
      this.appendEvent(db, threadId, { kind: archived ? "thread.archived" : "thread.restored", actor: "system", payload: {} });
      return this.requireThread(db, threadId);
    });
  }

  assertDeleteAllowed(threadId: string, mode: "detach" | "delete"): void {
    this.db.transaction((db) => {
      const thread = this.requireThread(db, threadId);
      if (mode !== "detach") this.assertNoActiveWork(db, thread.id);
    }, "deferred");
  }

  delete(threadId: string, mode: "detach" | "delete"): void {
    this.db.transaction((db) => {
      const thread = this.requireThread(db, threadId);
      if (mode === "detach") {
        db.run("UPDATE threads SET parent_thread_id = NULL, revision = revision + 1, updated_at = ? WHERE id = ?", [now(), threadId]);
        return;
      }
      this.assertNoActiveWork(db, thread.id);
      db.run(`DELETE FROM receipts WHERE result_ref IN (
        WITH RECURSIVE subtree(id) AS (
          SELECT id FROM threads WHERE id = ?
          UNION ALL
          SELECT t.id FROM threads t JOIN subtree s ON t.parent_thread_id = s.id
        )
        SELECT id FROM turns WHERE thread_id IN (SELECT id FROM subtree)
      )`, [thread.id]);
      db.run("DELETE FROM threads WHERE id = ?", [thread.id]);
    });
  }

  removeMember(threadId: string, memberId: string): void {
    this.db.transaction((db) => {
      const member = this.requireMember(db, memberId);
      if (member.threadId !== threadId) throw new Error("member does not belong to thread");
      const active = db.get<{ id: string }>(`SELECT w.id FROM work_items w
        JOIN turns t ON t.id = w.turn_id
        WHERE w.member_id = ? AND w.status NOT IN ('completed', 'failed', 'cancelled')
          AND t.status NOT IN ('completed', 'failed', 'cancelled') LIMIT 1`, [memberId]);
      if (active) throw new Error("member has active work");
      db.run("UPDATE members SET enabled = 0 WHERE id = ?", [memberId]);
    });
  }

  timeline(input: TimelineInput): TimelineResult {
    return this.db.transaction((db) => {
      this.requireThread(db, input.threadId);
      const afterSeq = input.afterSeq ?? 0;
      const limit = input.limit ?? 50;
      if (!Number.isSafeInteger(afterSeq) || afterSeq < 0) throw new Error("afterSeq must be a non-negative integer");
      if (!Number.isSafeInteger(limit) || limit < 1) throw new Error("limit must be a positive integer");
      const boundedLimit = Math.min(200, limit);
      const rows = db.all<EventRow>(`SELECT * FROM events WHERE thread_id = ? AND seq > ?
        ORDER BY seq LIMIT ?`, [input.threadId, afterSeq, boundedLimit + 1]);
      const hasMore = rows.length > boundedLimit;
      const events = rows.slice(0, boundedLimit).map(toEvent);
      return { events, ...(hasMore ? { nextCursor: events.at(-1)?.seq } : {}) };
    }, "deferred");
  }

  recoverExpired(currentTime?: string): { requeued: number; indeterminate: number } {
    return this.db.transaction((db) => this.recoverExpiredInTx(db, currentTime ?? now()));
  }

  close(): void {
    this.db.close();
  }

  private recoverExpiredInTx(db: DbSession, currentTime: string): { requeued: number; indeterminate: number } {
    const rows = db.all<AttemptRow>(`SELECT * FROM attempts
      WHERE status IN ('claimed', 'started') AND lease_expires_at IS NOT NULL AND lease_expires_at <= ?`, [currentTime]);
    let requeued = 0;
    let indeterminate = 0;
    for (const row of rows) {
      const workItem = this.requireWorkItem(db, row.work_item_id);
      const turn = this.requireTurn(db, workItem.turnId);
      const thread = this.requireThread(db, turn.threadId);
      if (isTurnTerminal(turn.status) || ["completed", "failed", "cancelled", "indeterminate"].includes(workItem.status)) continue;
      const timestamp = now();
      if (turn.clearEpoch !== thread.clearEpoch) {
        const status = row.status === "started" ? "indeterminate" : "cancelled";
        assertAttemptTransition(row.status, status);
        assertWorkItemTransition(workItem.status, status);
        db.run(`UPDATE attempts SET status = ?, owner_id = NULL, lease_expires_at = NULL, result_json = ?, updated_at = ?
          WHERE id = ?`, [
          status,
          JSON.stringify({ origin: "recovery", reason: "stale_clear_epoch", recoveredAt: timestamp }),
          timestamp,
          row.id,
        ]);
        db.run("UPDATE work_items SET status = ?, updated_at = ? WHERE id = ?", [status, timestamp, workItem.id]);
        const statuses = db.all<{ status: WorkItem["status"] }>("SELECT status FROM work_items WHERE turn_id = ?", [turn.id])
          .map((item) => item.status);
        const turnStatus = aggregateTurnStatus(statuses);
        if (isTurnTerminal(turnStatus)) {
          assertTurnTransition(turn.status, turnStatus);
          db.run("UPDATE turns SET status = ?, revision = revision + 1, updated_at = ? WHERE id = ? AND status = ?", [turnStatus, timestamp, turn.id, turn.status]);
        }
        if (status === "indeterminate") indeterminate++;
        continue;
      }
      const metadata = metadataValue(row.result_json);
      const startedAttempts = db.get<{ count: number }>(
        "SELECT COUNT(*) AS count FROM events WHERE work_item_id = ? AND kind = 'turn.started'",
        [workItem.id],
      )?.count ?? 0;
      const action = recoveryAction({
        status: row.status,
        started: row.status === "started",
        sideEffectClass: row.side_effect_class,
        provenance: typeof metadata.effectProvenance === "string" ? metadata.effectProvenance : undefined,
        startedAttempts,
      });
      if (action === "indeterminate") {
        assertAttemptTransition(row.status, "indeterminate");
        assertWorkItemTransition(workItem.status, "indeterminate");
        db.run(`UPDATE attempts SET status = 'indeterminate', lease_expires_at = NULL,
          result_json = ?, updated_at = ? WHERE id = ?`, [
          JSON.stringify({ ...metadata, origin: "recovery", recoveredAt: timestamp }),
          timestamp,
          row.id,
        ]);
        db.run("UPDATE work_items SET status = 'indeterminate', updated_at = ? WHERE id = ?", [timestamp, workItem.id]);
        const statuses = db.all<{ status: WorkItem["status"] }>("SELECT status FROM work_items WHERE turn_id = ?", [turn.id])
          .map((item) => item.status);
        const status = aggregateTurnStatus(statuses);
        if (isTurnTerminal(status)) {
          db.run("UPDATE turns SET status = ?, revision = revision + 1, updated_at = ? WHERE id = ?", [status, timestamp, turn.id]);
        }
        indeterminate++;
      } else {
        assertAttemptTransition(row.status, "pending");
        assertWorkItemTransition(workItem.status, "queued");
        db.run(`UPDATE attempts SET status = 'pending', owner_id = NULL, lease_expires_at = NULL,
          generation = generation + 1, result_json = ?, updated_at = ? WHERE id = ?`, [
          JSON.stringify({ ...metadata, origin: "recovery", recoveredAt: timestamp }),
          timestamp,
          row.id,
        ]);
        db.run("UPDATE work_items SET status = 'queued', updated_at = ? WHERE id = ?", [timestamp, workItem.id]);
        if (turn.status === "accepted") {
          assertTurnTransition(turn.status, "routing");
          db.run("UPDATE turns SET status = 'routing', revision = revision + 1, updated_at = ? WHERE id = ?", [timestamp, turn.id]);
        }
        requeued++;
      }
    }
    return { requeued, indeterminate };
  }

  private failClaim(claim: Claim, reason: string): void {
    this.db.transaction((db) => {
      const timestamp = now();
      const attempt = this.requireAttempt(db, claim.attemptId);
      const workItem = this.requireWorkItem(db, attempt.workItemId);
      const turn = this.requireTurn(db, workItem.turnId);
      const thread = this.requireThread(db, turn.threadId);
      this.assertClaim(db, claim, attempt, workItem, turn, thread, timestamp);
      this.assertUsable(db, thread, this.requireMember(db, workItem.memberId));
      assertAttemptTransition(attempt.status, "failed");
      assertWorkItemTransition(workItem.status, "failed");
      const attemptChanged = db.run(`UPDATE attempts SET status = 'failed', owner_id = NULL, lease_expires_at = NULL, result_json = ?, updated_at = ?
        WHERE id = ? AND status = 'claimed' AND generation = ? AND owner_id = ?`, [
        JSON.stringify({ error: reason }),
        timestamp,
        attempt.id,
        claim.generation,
        claim.ownerId,
      ]);
      if (Number(attemptChanged.changes) !== 1) throw new Error("fail claim CAS failed");
      const workChanged = db.run("UPDATE work_items SET status = 'failed', updated_at = ? WHERE id = ? AND status = ?", [timestamp, workItem.id, workItem.status]);
      if (Number(workChanged.changes) !== 1) throw new Error("work item CAS failed");
      const statuses = db.all<{ status: WorkItem["status"] }>("SELECT status FROM work_items WHERE turn_id = ?", [turn.id])
        .map((row) => row.status);
      const status = aggregateTurnStatus(statuses);
      if (isTurnTerminal(status)) {
        assertTurnTransition(turn.status, status);
        db.run("UPDATE turns SET status = ?, revision = revision + 1, updated_at = ? WHERE id = ? AND status = ?", [status, timestamp, turn.id, turn.status]);
      }
      const attribution = attributionMetadata(db, turn.id);
      const teamMemberThread = this.hooks.isTeamMemberThread?.(thread.id) ?? isTeamMemberThread(db, thread.id);
      this.appendEvent(db, turn.threadId, {
        turnId: turn.id,
        workItemId: workItem.id,
        kind: "turn.failed",
        actor: claim.ownerId,
        payload: {
          reason,
          turnStatus: status,
          turnTerminal: isTurnTerminal(status),
          ...(thread.usage === "team-internal" ? { threadInternal: true } : {}),
          ...(teamMemberThread ? { teamMember: true } : {}),
          ...(Object.keys(attribution).length > 0 ? { metadata: attribution } : {}),
        },
      });
    });
  }

  private assertClaim(
    db: DbSession,
    claim: Claim,
    attempt: Attempt,
    workItem: WorkItem,
    turn: Turn,
    thread: Thread,
    timestamp: string,
  ): void {
    if (attempt.workItemId !== claim.workItemId || workItem.turnId !== claim.turnId || turn.threadId !== claim.threadId) {
      throw new Error("claim identity mismatch");
    }
    if (turn.clearEpoch !== thread.clearEpoch || claim.clearEpoch !== thread.clearEpoch) throw new Error("stale claim epoch");
    if (this.routingTurns.has(turn.id)) throw new Error("turn is routing");
    if (attempt.status !== "claimed" || attempt.ownerId !== claim.ownerId || attempt.generation !== claim.generation) {
      throw new Error("stale claim");
    }
    if (!attempt.leaseExpiresAt || Date.parse(attempt.leaseExpiresAt) <= Date.parse(timestamp)) throw new Error("claim lease expired");
  }

  private assertNoActiveWork(db: DbSession, threadId: string): void {
    const active = db.get<{ active: number }>(`WITH RECURSIVE subtree(id) AS (
        SELECT id FROM threads WHERE id = ?
        UNION ALL
        SELECT t.id FROM threads t JOIN subtree s ON t.parent_thread_id = s.id
      )
      SELECT 1 AS active FROM (
        SELECT id FROM turns WHERE thread_id IN (SELECT id FROM subtree)
          AND status NOT IN ('completed', 'failed', 'cancelled')
        UNION ALL
        SELECT id FROM work_items WHERE thread_id IN (SELECT id FROM subtree)
          AND status NOT IN ('completed', 'failed', 'cancelled')
        UNION ALL
        SELECT a.id FROM attempts a JOIN work_items w ON w.id = a.work_item_id
          WHERE w.thread_id IN (SELECT id FROM subtree) AND a.status IN ('pending', 'claimed', 'started')
      ) LIMIT 1`, [threadId]);
    if (active) throw new Error("thread has active work");
  }

  private assertThreadUsable(db: DbSession, thread: Thread): void {
    let current: Thread | undefined = thread;
    while (current) {
      if (current.archived) throw new Error("thread is archived");
      if (current.policy.status === "deleting") throw new Error("thread is deleting");
      current = current.parentThreadId ? this.requireThread(db, current.parentThreadId) : undefined;
    }
  }

  private assertUsable(db: DbSession, thread: Thread, member: Member): void {
    this.assertThreadUsable(db, thread);
    if (!member.enabled) throw new Error("member is disabled");
    const profile = this.requireProfile(db, member.profileId);
    if (this.removalBarrierPhases.includes(profile.removalPhase)) throw new Error("profile removal barrier");
  }

  private appendEvent(
    db: DbSession,
    threadId: string,
    input: { turnId?: string; workItemId?: string; kind: string; actor: string; payload: unknown; createdAt?: string },
  ): ThreadEvent {
    const timestamp = now();
    const eventCreatedAt = input.createdAt ?? timestamp;
    const payload = JSON.parse(JSON.stringify(input.payload ?? {})) as unknown;
    const row = db.get<{ next_seq: number }>(
      "UPDATE threads SET next_seq = next_seq + 1, updated_at = ? WHERE id = ? RETURNING next_seq",
      [timestamp, threadId],
    );
    if (!row) throw new Error("thread not found while appending event");
    const inserted = db.run(`INSERT INTO events(seq, thread_id, turn_id, work_item_id, kind, actor, payload_json, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`, [
      row.next_seq,
      threadId,
      input.turnId ?? null,
      input.workItemId ?? null,
      input.kind,
      input.actor,
      JSON.stringify(payload),
      eventCreatedAt,
    ]);
    return {
      id: Number(inserted.lastInsertRowid),
      seq: row.next_seq,
      threadId,
      ...(input.turnId ? { turnId: input.turnId } : {}),
      ...(input.workItemId ? { workItemId: input.workItemId } : {}),
      kind: input.kind,
      actor: input.actor,
      payload,
      createdAt: eventCreatedAt,
    };
  }

  private ensureWorkspace(db: DbSession, input: CreateWorkspaceInput, timestamp: string): string {
    const workspaceId = input.id ?? id("ws");
    if (db.get<{ id: string }>("SELECT id FROM workspaces WHERE id = ?", [workspaceId])) return workspaceId;
    db.run(`INSERT INTO workspaces(
      id, name, path, kind, parent_workspace_id, branch, execution_instance_id, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`, [
      workspaceId,
      input.name,
      input.path,
      input.kind ?? "registered",
      input.parentWorkspaceId ?? null,
      input.branch ?? null,
      input.executionInstanceId ?? null,
      timestamp,
      timestamp,
    ]);
    return workspaceId;
  }

  /** The bundle owns the workspace, so an ensured profile is anchored to it. */
  private ensureProfile(db: DbSession, input: CreateProfileInput, timestamp: string): string {
    const profileId = input.id ?? id("pf");
    if (db.get<{ id: string }>("SELECT id FROM profiles WHERE id = ?", [profileId])) return profileId;
    db.run(`INSERT INTO profiles(
      id, name, agent, driver, model, effort, persona, instructions, avatar, workspace_id, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, [
      profileId,
      input.name,
      input.agent,
      input.driver,
      input.model ?? null,
      input.effort ?? null,
      input.persona ?? null,
      input.instructions ?? null,
      jsonText(input.avatar),
      input.workspaceId,
      timestamp,
      timestamp,
    ]);
    return profileId;
  }

  private requireThread(db: DbSession, threadId: string): Thread {
    const row = db.get<ThreadRow>("SELECT * FROM threads WHERE id = ?", [threadId]);
    if (!row) throw new Error(`thread not found: ${threadId}`);
    return toThread(row);
  }

  /** Next monotonic queue position for this thread (same-millisecond FIFO + user reorder). */
  private nextQueueOrder(db: DbSession, threadId: string): number {
    const row = db.get<{ next: number | null }>(
      "SELECT COALESCE(MAX(queue_order), 0) + 1 AS next FROM work_items WHERE thread_id = ?",
      [threadId],
    );
    return Number(row?.next ?? 1);
  }

  private requireProfile(db: DbSession, profileId: string): Profile {
    const row = db.get<ProfileRow>("SELECT * FROM profiles WHERE id = ?", [profileId]);
    if (!row) throw new Error(`profile not found: ${profileId}`);
    return toProfile(row);
  }

  private requireMember(db: DbSession, memberId: string): Member {
    const row = db.get<MemberRow>("SELECT * FROM members WHERE id = ?", [memberId]);
    if (!row) throw new Error(`member not found: ${memberId}`);
    return toMember(row);
  }

  private requireWorkspace(db: DbSession, workspaceId: string): Workspace {
    const row = db.get<WorkspaceRow>("SELECT * FROM workspaces WHERE id = ?", [workspaceId]);
    if (!row) throw new Error(`workspace not found: ${workspaceId}`);
    return toWorkspace(row);
  }

  /** A Bot-private workspace is reachable only by its owning Bot and that Bot's direct child topics. */
  private assertWorkspaceAccess(
    db: DbSession,
    workspace: Workspace,
    input: { kind: Thread["kind"]; threadId?: string; parentThreadId?: string },
  ): void {
    const owners = new Set<string>();
    for (const row of db.all<{ id: string; workspace_id: string; policy_json: string }>(
      "SELECT id, workspace_id, policy_json FROM threads WHERE kind = 'direct'",
    )) {
      const botWorkspace = objectValue(objectValue(metadataValue(row.policy_json).settings).botWorkspace);
      if (botWorkspace.managed !== true || row.workspace_id !== workspace.id) continue;
      const managedId = typeof botWorkspace.workspaceId === "string" ? botWorkspace.workspaceId : undefined;
      const managedPath = typeof botWorkspace.path === "string" ? botWorkspace.path : undefined;
      if (managedId === workspace.id || (managedPath !== undefined && samePath(managedPath, workspace.path))) {
        owners.add(row.id);
      }
    }
    if (workspace.kind !== "dedicated" && owners.size === 0
      && !(this.hooks.dedicatedWorkspaceRoot && privateWorkspaceLocation(this.hooks.dedicatedWorkspaceRoot, workspace))) return;
    if (input.kind === "direct" && input.threadId !== undefined && owners.has(input.threadId)) return;
    if (input.kind === "topic" && input.parentThreadId !== undefined && owners.has(input.parentThreadId)) return;
    throw new RpcError(
      "dedicated-workspace-restricted",
      `workspace is private to its owning Bot: ${workspace.id}`,
    );
  }

  private requireTurn(db: DbSession, turnId: string): Turn {
    const row = db.get<TurnRow>("SELECT * FROM turns WHERE id = ?", [turnId]);
    if (!row) throw new Error(`turn not found: ${turnId}`);
    return toTurn(row);
  }

  private requireWorkItem(db: DbSession, workItemId: string): WorkItem {
    const row = db.get<WorkItemRow>("SELECT * FROM work_items WHERE id = ?", [workItemId]);
    if (!row) throw new Error(`work item not found: ${workItemId}`);
    return toWorkItem(row);
  }

  private requireAttempt(db: DbSession, attemptId: string): Attempt {
    const row = db.get<AttemptRow>("SELECT * FROM attempts WHERE id = ?", [attemptId]);
    if (!row) throw new Error(`attempt not found: ${attemptId}`);
    return toAttempt(row);
  }
}
