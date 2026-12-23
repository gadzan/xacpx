import type { DbSession } from "./db";

/** True when the thread is a member of a transparent team. Reads the host's
 *  authoritative team_members relation (Lead side) or team_remote_links
 *  relation (member side on the executing instance), not a client cache.
 *
 *  Wave 2B: those tables live in plugin-team's own SQLite file, so a core
 *  session has no team tables at all. A missing table means plugin-team is
 *  not installed/enabled here — the thread degrades to a plain Thread
 *  (still readable/chattable) instead of throwing `no such table`. The
 *  enabled path goes through the provider registered on ThreadsPlugin. */
export function isTeamMemberThread(db: Pick<DbSession, "get">, threadId: string): boolean {
  try {
    return Boolean(
      db.get<{ id: string }>("SELECT id FROM team_members WHERE member_thread_id = ? LIMIT 1", [threadId])
      ?? db.get<{ id: string }>("SELECT id FROM team_remote_links WHERE member_thread_id = ? LIMIT 1", [threadId]),
    );
  } catch {
    return false;
  }
}
