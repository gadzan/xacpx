import type { DbService } from "./db";
import { toThread, toTurn, type ThreadRow, type TurnRow } from "./rows";
import {
  type ThreadRouteCandidate,
  type ThreadRouteDecision,
  type ThreadRouteEvent,
  type ThreadRouteHandler,
  type ThreadRouteRegistration,
  type ThreadRouteSnapshot,
  type ThreadRouteTarget,
  type ThreadRoutingPort,
} from "./types";
import { messagePayload, recordValue } from "./plugin/store";

/** Providers run before the core fallback; only the default router sits below it. */
export const DEFAULT_ROUTE_PRIORITY = 0;
export const FALLBACK_ROUTE_PRIORITY = -1_000;

interface Registration {
  handler: ThreadRouteHandler;
  priority: number;
  pluginId: string;
  order: number;
  active: boolean;
}

function routeTarget(thread: { switchTarget?: unknown }, metadata: Record<string, unknown>): ThreadRouteTarget | undefined {
  const merged = { ...recordValue(thread.switchTarget), ...recordValue(metadata.target) };
  if (typeof merged.agent !== "string") return undefined;
  return {
    agent: merged.agent,
    ...(typeof merged.model === "string" ? { model: merged.model } : {}),
    ...(typeof merged.effort === "string" ? { effort: merged.effort } : {}),
    ...(typeof merged.executionInstanceId === "string" ? { executionInstanceId: merged.executionInstanceId } : {}),
  };
}

function stringIds(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === "string") : [];
}

/**
 * Normalizes both the formal decision and the pre-port shapes a provider may
 * still return: `{ memberIds }` and `{ agent }`. Anything else keeps looking.
 */
export function normalizeRouteDecision(raw: unknown, snapshot: ThreadRouteSnapshot): ThreadRouteDecision {
  const value = recordValue(raw);
  if (value.kind === "pass") return { kind: "pass" };
  if (value.kind === "reject") {
    return { kind: "reject", reason: typeof value.reason === "string" && value.reason.length > 0 ? value.reason : "routing rejected" };
  }
  if (value.kind === "select") return { kind: "select", memberIds: stringIds(value.memberIds) };
  if (Array.isArray(value.memberIds)) return { kind: "select", memberIds: stringIds(value.memberIds) };
  if (typeof value.agent === "string") {
    const candidate = snapshot.candidates.find((entry) => entry.agent === value.agent);
    return candidate ? { kind: "select", memberIds: [candidate.memberId] } : { kind: "pass" };
  }
  return { kind: "pass" };
}

/**
 * `ctx.threads.routing`: read-only snapshots plus an ordered provider list.
 * Priority descends, then plugin id, then registration order — so one plugin's
 * own handlers stay a stable sequence.
 */
export class SqliteThreadRouting implements ThreadRoutingPort {
  private readonly registrations: Registration[] = [];
  private sequence = 0;

  constructor(private readonly db: DbService) {}

  snapshot(turnId: string): ThreadRouteSnapshot {
    return this.build(turnId);
  }

  build(turnId: string, requestedMemberIds?: readonly string[]): ThreadRouteSnapshot {
    return this.db.transaction((session) => {
      const turnRow = session.get<TurnRow>("SELECT * FROM turns WHERE id = ?", [turnId]);
      if (!turnRow) throw new Error(`turn not found: ${turnId}`);
      const threadRow = session.get<ThreadRow>("SELECT * FROM threads WHERE id = ?", [turnRow.thread_id]);
      if (!threadRow) throw new Error(`thread not found: ${turnRow.thread_id}`);
      const turn = toTurn(turnRow);
      const thread = toThread(threadRow);
      const message = messagePayload(session, turnId);
      const candidates = session.all<{ id: string; profile_id: string; role: string; name: string; agent: string }>(
        `SELECT m.id, m.profile_id, m.role, p.name, p.agent
         FROM members m JOIN profiles p ON p.id = m.profile_id
         WHERE m.thread_id = ? AND m.enabled = 1
         ORDER BY m.id`,
        [thread.id],
      ).map((row) => ({ memberId: row.id, profileId: row.profile_id, name: row.name, agent: row.agent, role: row.role }));
      const live = session.all<{ member_id: string }>(
        `SELECT member_id FROM work_items WHERE turn_id = ?
           AND status NOT IN ('completed', 'failed', 'cancelled', 'indeterminate')
         ORDER BY created_at, id`,
        [turnId],
      ).map((row) => row.member_id);
      const target = routeTarget(thread, recordValue(message.metadata));
      return {
        threadId: thread.id,
        turnId: turn.id,
        kind: thread.kind,
        clearEpoch: thread.clearEpoch,
        threadRevision: thread.revision,
        turnRevision: turn.revision,
        text: typeof message.text === "string" ? message.text : "",
        policy: thread.policy,
        ...(target ? { target } : {}),
        requestedMemberIds: requestedMemberIds ?? live,
        candidates,
      } satisfies ThreadRouteSnapshot;
    }, "deferred");
  }

  register(handler: ThreadRouteHandler, options: ThreadRouteRegistration = {}): () => void {
    const entry: Registration = {
      handler,
      priority: options.priority ?? DEFAULT_ROUTE_PRIORITY,
      pluginId: options.pluginId ?? "",
      order: this.sequence++,
      active: true,
    };
    this.registrations.push(entry);
    this.registrations.sort((left, right) => right.priority - left.priority
      || left.pluginId.localeCompare(right.pluginId)
      || left.order - right.order);
    return () => {
      if (!entry.active) return;
      entry.active = false;
      const index = this.registrations.indexOf(entry);
      if (index >= 0) this.registrations.splice(index, 1);
    };
  }

  /** First `select` or `reject` wins; `pass` and `void` fall through. */
  async decide(snapshot: ThreadRouteSnapshot): Promise<ThreadRouteDecision> {
    for (const entry of [...this.registrations]) {
      if (!entry.active) continue;
      const decision = normalizeRouteDecision(await entry.handler(snapshot), snapshot);
      if (decision.kind !== "pass") return decision;
    }
    return { kind: "pass" };
  }
}

/** Builds the payload the legacy `thread/route` listeners still receive. */
export function legacyRouteEvent(snapshot: ThreadRouteSnapshot): ThreadRouteEvent {
  return {
    threadId: snapshot.threadId,
    turnId: snapshot.turnId,
    ...(snapshot.target ? { target: snapshot.target } : {}),
  };
}

/** Lead first, then stable member id order: the last-resort plan for a chattable thread. */
export function fallbackRouteMembers(candidates: readonly ThreadRouteCandidate[]): string[] {
  const lead = (entry: ThreadRouteCandidate): number => entry.role === "lead" ? 0 : 1;
  return [...candidates]
    .sort((left, right) => lead(left) - lead(right) || left.memberId.localeCompare(right.memberId))
    .map((entry) => entry.memberId);
}
