import type { DbService } from "./db";
import { toEvent, type AttemptRow, type EventRow, type MemberRow, type ThreadRow, type WorkItemRow } from "./rows";
import type {
  PluginTurnScope,
  ThreadMemoryAdvanceInput,
  ThreadMemoryPort,
  ThreadMemorySnapshot,
} from "./types";

const MAX_SNAPSHOT_EVENTS = 200;

/**
 * `ctx.threads.memory`: a bounded, per-member read cursor over committed events.
 * `advance` is a monotonic CAS, so a stale scope or a failed attempt can never
 * move a cursor backwards or skip a clear.
 */
export class SqliteThreadMemory implements ThreadMemoryPort {
  constructor(private readonly db: DbService) {}

  snapshot(scope: PluginTurnScope, limit: number): ThreadMemorySnapshot {
    const bounded = Number.isSafeInteger(limit) && limit > 0 ? Math.min(limit, MAX_SNAPSHOT_EVENTS) : MAX_SNAPSHOT_EVENTS;
    return this.db.transaction((session) => {
      const member = session.get<MemberRow>("SELECT * FROM members WHERE id = ?", [scope.memberId]);
      if (!member || member.thread_id !== scope.threadId) throw new Error("memory scope does not match a member of this thread");
      const thread = session.get<ThreadRow>("SELECT * FROM threads WHERE id = ?", [scope.threadId]);
      if (!thread) throw new Error(`thread not found: ${scope.threadId}`);
      if (thread.clear_epoch !== scope.clearEpoch) throw new Error("memory scope is stale: the thread was cleared");
      const cursor = member.memory_cursor;
      const latestClearSeq = session.get<{ seq: number | null }>(
        "SELECT MAX(seq) AS seq FROM events WHERE thread_id = ? AND kind = 'thread.cleared'",
        [scope.threadId],
      )?.seq ?? 0;
      const effectiveFloor = Math.max(cursor, latestClearSeq);
      const events = session.all<EventRow>(
        "SELECT * FROM events WHERE thread_id = ? AND seq > ? ORDER BY seq LIMIT ?",
        [scope.threadId, effectiveFloor, bounded],
      ).map(toEvent);
      return { cursor: effectiveFloor, throughSeq: events.at(-1)?.seq ?? effectiveFloor, events };
    }, "deferred");
  }

  advance(input: ThreadMemoryAdvanceInput): "advanced" | "unchanged" | "stale" {
    const scope = input.scope;
    return this.db.transaction((session) => {
      const member = session.get<MemberRow>("SELECT * FROM members WHERE id = ?", [scope.memberId]);
      if (!member || member.thread_id !== scope.threadId) return "stale";
      const thread = session.get<ThreadRow>("SELECT * FROM threads WHERE id = ?", [scope.threadId]);
      if (!thread || thread.clear_epoch !== scope.clearEpoch) return "stale";
      const attempt = session.get<AttemptRow>("SELECT * FROM attempts WHERE id = ?", [scope.attemptId]);
      if (!attempt || attempt.status !== "completed" || attempt.generation !== scope.attemptGeneration) return "stale";
      const workItem = session.get<WorkItemRow>("SELECT * FROM work_items WHERE id = ?", [attempt.work_item_id]);
      if (
        !workItem
        || workItem.id !== scope.workItemId
        || workItem.turn_id !== scope.turnId
        || workItem.thread_id !== scope.threadId
        || workItem.member_id !== scope.memberId
      ) return "stale";
      if (!Number.isSafeInteger(input.throughSeq) || input.throughSeq < 0 || input.throughSeq > thread.next_seq) return "stale";
      const current = member.memory_cursor;
      const latestClearSeq = session.get<{ seq: number | null }>(
        "SELECT MAX(seq) AS seq FROM events WHERE thread_id = ? AND kind = 'thread.cleared'",
        [scope.threadId],
      )?.seq ?? 0;
      const effectiveCurrent = Math.max(current, latestClearSeq);
      if (input.throughSeq === effectiveCurrent) return "unchanged";
      if (input.throughSeq < effectiveCurrent || effectiveCurrent !== input.expectedCursor) return "stale";
      const boundary = session.get<{ seq: number }>(
        "SELECT seq FROM events WHERE thread_id = ? AND seq = ?",
        [scope.threadId, input.throughSeq],
      );
      if (!boundary) return "stale";
      const changed = session.run(
        "UPDATE members SET memory_cursor = ? WHERE id = ? AND memory_cursor = ?",
        [input.throughSeq, member.id, current],
      );
      return Number(changed.changes) === 1 ? "advanced" : "stale";
    }, "immediate");
  }
}
