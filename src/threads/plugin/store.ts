import type { DbSession } from "../db";
import { toAttempt, toEvent, toMember, toProfile, toThread, toTurn, toWorkItem, toWorkspace, type AttemptRow, type EventRow, type MemberRow, type ProfileRow, type ThreadRow, type TurnRow, type WorkItemRow, type WorkspaceRow } from "../rows";
import type { Attempt, Member, Profile, Thread, ThreadEvent, Turn, WorkItem, Workspace } from "../types";
import { isInteractionPayload, type InteractionPayload } from "./protocol";
export function recordValue(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return {};
  return value as Record<string, unknown>;
}
export function appendEvent(
  db: DbSession,
  threadId: string,
  input: {
    turnId?: string;
    workItemId?: string;
    kind: string;
    actor: string;
    payload: unknown;
    createdAt?: string;
  },
): ThreadEvent {
  const timestamp = new Date().toISOString();
  const seq = db.get<{ next_seq: number }>(
    "UPDATE threads SET next_seq = next_seq + 1, updated_at = ? WHERE id = ? RETURNING next_seq",
    [timestamp, threadId],
  )?.next_seq;
  if (seq === undefined) throw new Error(`thread not found: ${threadId}`);
  const payload = JSON.parse(JSON.stringify(input.payload ?? {})) as unknown;
  const inserted = db.run(
    `INSERT INTO events(seq, thread_id, turn_id, work_item_id, kind, actor, payload_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [seq, threadId, input.turnId ?? null, input.workItemId ?? null, input.kind, input.actor, JSON.stringify(payload), input.createdAt ?? timestamp],
  );
  return {
    id: Number(inserted.lastInsertRowid), seq, threadId,
    ...(input.turnId ? { turnId: input.turnId } : {}),
    ...(input.workItemId ? { workItemId: input.workItemId } : {}),
    kind: input.kind, actor: input.actor, payload, createdAt: input.createdAt ?? timestamp,
  };
}
export function latestEvent(db: DbSession, threadId: string, kind?: string): ThreadEvent | undefined {
  const row = kind
    ? db.get<EventRow>("SELECT * FROM events WHERE thread_id = ? AND kind = ? ORDER BY seq DESC LIMIT 1", [threadId, kind])
    : db.get<EventRow>("SELECT * FROM events WHERE thread_id = ? ORDER BY seq DESC LIMIT 1", [threadId]);
  return row ? eventFromRow(row) : undefined;
}
export function eventsAfterSeq(db: DbSession, threadId: string, afterSeq: number): ThreadEvent[] {
  return db.all<EventRow>("SELECT * FROM events WHERE thread_id = ? AND seq > ? ORDER BY seq ASC", [threadId, afterSeq])
    .map(eventFromRow);
}
export function latestTurnEvent(db: DbSession, turnId: string, kind?: string): ThreadEvent | undefined {
  const row = kind
    ? db.get<EventRow>("SELECT * FROM events WHERE turn_id = ? AND kind = ? ORDER BY seq DESC LIMIT 1", [turnId, kind])
    : db.get<EventRow>("SELECT * FROM events WHERE turn_id = ? ORDER BY seq DESC LIMIT 1", [turnId]);
  return row ? eventFromRow(row) : undefined;
}
export function countTurnEvents(db: DbSession, turnId: string, kind: string): number {
  const row = db.get<{ count: number }>("SELECT COUNT(*) AS count FROM events WHERE turn_id = ? AND kind = ?", [turnId, kind]);
  return Number(row?.count ?? 0);
}
export function eventById(db: DbSession, id: number): ThreadEvent | undefined {
  const row = db.get<EventRow>("SELECT * FROM events WHERE id = ?", [id]);
  return row ? eventFromRow(row) : undefined;
}
export function messageEvent(db: DbSession, turnId: string): ThreadEvent | undefined {
  return latestTurnEvent(db, turnId, "message");
}
export function latestRevisedMessageEvent(db: DbSession, turnId: string): ThreadEvent | undefined {
  return latestTurnEvent(db, turnId, "message.revised");
}
export function messageText(db: DbSession, turnId: string): string {
  const text = messagePayload(db, turnId).text;
  return typeof text === "string" ? text : "";
}
export function messagePayload(db: DbSession, turnId: string): Record<string, unknown> {
  const base = recordValue(messageEvent(db, turnId)?.payload);
  const revised = recordValue(latestRevisedMessageEvent(db, turnId)?.payload);
  return typeof revised.text === "string" && revised.text.length > 0
    ? { ...base, text: revised.text }
    : base;
}
export function listThreadEvents(
  db: DbSession,
  input: { threadId: string; beforeSeq?: number; afterSeq?: number; limit: number },
): { events: ThreadEvent[]; hasMore: boolean } {
  const rows = input.afterSeq !== undefined
    ? db.all<EventRow>(
      "SELECT * FROM events WHERE thread_id = ? AND seq > ? ORDER BY seq ASC LIMIT ?",
      [input.threadId, input.afterSeq, input.limit + 1],
    )
    : input.beforeSeq !== undefined
      ? db.all<EventRow>(
        "SELECT * FROM events WHERE thread_id = ? AND seq < ? ORDER BY seq DESC LIMIT ?",
        [input.threadId, input.beforeSeq, input.limit + 1],
      )
      : db.all<EventRow>(
        "SELECT * FROM events WHERE thread_id = ? ORDER BY seq DESC LIMIT ?",
        [input.threadId, input.limit + 1],
      );
  const hasMore = rows.length > input.limit;
  const page = rows.slice(0, input.limit);
  if (input.afterSeq === undefined) page.reverse();
  return { events: page.map(eventFromRow), hasMore };
}
export function listTraceEvents(
  db: DbSession,
  input: { turnId: string; workItemId?: string; afterSeq?: number; limit: number },
): { events: ThreadEvent[]; hasMore: boolean } {
  const rows = input.workItemId
    ? db.all<EventRow>(
      "SELECT * FROM events WHERE turn_id = ? AND work_item_id = ? AND seq > ? ORDER BY seq ASC LIMIT ?",
      [input.turnId, input.workItemId, input.afterSeq ?? 0, input.limit + 1],
    )
    : db.all<EventRow>(
      "SELECT * FROM events WHERE turn_id = ? AND seq > ? ORDER BY seq ASC LIMIT ?",
      [input.turnId, input.afterSeq ?? 0, input.limit + 1],
    );
  return {
    events: rows.slice(0, input.limit).map(eventFromRow),
    hasMore: rows.length > input.limit,
  };
}
export function firstProfileId(db: DbSession, threadId: string): string | undefined {
  return db.get<{ profile_id: string }>(
    "SELECT profile_id FROM members WHERE thread_id = ? AND enabled = 1 ORDER BY CASE role WHEN 'lead' THEN 0 ELSE 1 END, id LIMIT 1",
    [threadId],
  )?.profile_id;
}
export function members(db: DbSession, threadId: string): Member[] {
  return db.all<MemberRow>("SELECT * FROM members WHERE thread_id = ? ORDER BY id", [threadId]).map(toMember);
}
export function memberProfileRows(db: DbSession, threadId: string): Array<{ member: MemberRow; profile: ProfileRow }> {
  return db.all<MemberRow & ProfileRow>(
    `SELECT m.id, m.thread_id, m.profile_id, m.role, m.enabled, m.memory_cursor, m.runtime_binding_json,
            p.name, p.agent, p.driver, p.model, p.effort, p.persona, p.instructions, p.avatar,
            p.workspace_id, p.removal_phase, p.created_at, p.updated_at
     FROM members m JOIN profiles p ON p.id = m.profile_id
     WHERE m.thread_id = ? ORDER BY m.id`,
    [threadId],
  ).map((row) => ({
    member: {
      id: row.id,
      thread_id: row.thread_id,
      profile_id: row.profile_id,
      role: row.role,
      enabled: row.enabled,
      memory_cursor: row.memory_cursor,
      runtime_binding_json: row.runtime_binding_json,
    },
    profile: row,
  }));
}
export function profile(db: DbSession, profileId: string): Profile | undefined {
  const row = db.get<ProfileRow>("SELECT * FROM profiles WHERE id = ?", [profileId]);
  return row ? toProfile(row) : undefined;
}
export function memberProfile(db: DbSession, memberId: string): { member: Member; profile: Profile } | undefined {
  const row = db.get<MemberRow>("SELECT * FROM members WHERE id = ?", [memberId]);
  if (!row) return undefined;
  const found = profile(db, row.profile_id);
  return found ? { member: toMember(row), profile: found } : undefined;
}
export function workspace(db: DbSession, workspaceId: string): Workspace | undefined {
  const row = db.get<WorkspaceRow>("SELECT * FROM workspaces WHERE id = ?", [workspaceId]);
  return row ? toWorkspace(row) : undefined;
}
export function turn(db: DbSession, turnId: string): Turn | undefined {
  const row = db.get<TurnRow>("SELECT * FROM turns WHERE id = ?", [turnId]);
  return row ? toTurn(row) : undefined;
}
export function turnByRequest(db: DbSession, threadId: string, requestId: string): Turn | undefined {
  const row = db.get<TurnRow>("SELECT * FROM turns WHERE thread_id = ? AND request_id = ?", [threadId, requestId]);
  return row ? toTurn(row) : undefined;
}
export function workItems(db: DbSession, turnId: string): WorkItem[] {
  return db.all<WorkItemRow>("SELECT * FROM work_items WHERE turn_id = ? ORDER BY created_at, id", [turnId]).map(toWorkItem);
}
export function queueItems(db: DbSession, threadId: string): Array<WorkItem & { attemptGeneration: number }> {
  return db.all<WorkItemRow & { generation: number | null }>(
    `SELECT w.*, a.generation FROM work_items w
     LEFT JOIN attempts a ON a.work_item_id = w.id AND a.status IN ('pending', 'claimed', 'started')
     WHERE w.thread_id = ? AND w.status NOT IN ('completed', 'failed', 'cancelled', 'indeterminate')
     ORDER BY w.round, w.queue_order, w.created_at, w.id`,
    [threadId],
  ).map((row) => ({ ...toWorkItem(row), attemptGeneration: row.generation ?? 0 }));
}
export function attempts(db: DbSession, turnId: string): Attempt[] {
  return db.all<AttemptRow>(
    `SELECT a.* FROM attempts a JOIN work_items w ON w.id = a.work_item_id
     WHERE w.turn_id = ? ORDER BY a.created_at, a.id`,
    [turnId],
  ).map(toAttempt);
}
export function attempt(db: DbSession, attemptId: string): Attempt | undefined {
  const row = db.get<AttemptRow>("SELECT * FROM attempts WHERE id = ?", [attemptId]);
  return row ? toAttempt(row) : undefined;
}
export function interactionEvents(db: DbSession, instanceId?: string): InteractionPayload[] {
  const latest = new Map<string, InteractionPayload>();
  for (const row of db.all<EventRow>("SELECT * FROM events WHERE kind = 'interaction' ORDER BY id")) {
    try {
      const payload = JSON.parse(row.payload_json) as unknown;
      if (isInteractionPayload(payload) && (!instanceId || payload.instanceId === instanceId)) latest.set(payload.id, payload);
    } catch { /* corrupt payload remains visible as trace */ }
  }
  return [...latest.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}
export function interactionEvent(db: DbSession, interactionId: string): InteractionPayload | undefined {
  return interactionEvents(db).find((payload) => payload.id === interactionId);
}
export function eventFromRow(row: EventRow): ThreadEvent {
  return toEvent(row);
}
export function threadOfTurn(db: DbSession, turnId: string): Thread | undefined {
  const row = db.get<ThreadRow>(
    "SELECT t.* FROM threads t JOIN turns u ON u.thread_id = t.id WHERE u.id = ?",
    [turnId],
  );
  return row ? toThread(row) : undefined;
}
export function encodeTurnCursor(turn: Turn): string {
  return encodeURIComponent(`${turn.createdAt}|${turn.id}`);
}
export function decodeTurnCursor(cursor: string): { createdAt: string; id: string } | undefined {
  try {
    const [createdAt, id] = decodeURIComponent(cursor).split("|");
    return createdAt && id ? { createdAt, id } : undefined;
  } catch { return undefined; }
}
