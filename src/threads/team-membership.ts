import type { DbSession } from "./db";

/** True when the thread is a member of a transparent team. Reads the host's
 *  authoritative team_members relation (Lead side) or team_remote_links
 *  relation (member side on the executing instance), not a client cache. */
export function isTeamMemberThread(db: Pick<DbSession, "get">, threadId: string): boolean {
  return Boolean(
    db.get<{ id: string }>("SELECT id FROM team_members WHERE member_thread_id = ? LIMIT 1", [threadId])
    ?? db.get<{ id: string }>("SELECT id FROM team_remote_links WHERE member_thread_id = ? LIMIT 1", [threadId]),
  );
}
