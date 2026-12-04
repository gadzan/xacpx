import type { ThreadRouteDecision, ThreadRouteEvent } from "../../kernel/context";
import type { Context } from "../../kernel/context";
import type { DbService } from "../db";
import { messageText, memberProfileRows, recordValue } from "./store";
import type { ThreadsPlugin } from "./threads-plugin";
interface Candidate {
  id: string;
  name: string;
  agent: string;
  role: string;
}
function matches(candidate: Candidate, handle: string): boolean {
  const normalized = handle.toLowerCase();
  return candidate.name.toLowerCase() === normalized || candidate.agent.toLowerCase() === normalized;
}
/**
 * Replaceable default routing block. Third-party plugins may either register a
 * higher-priority `thread/route` hook or hot-swap this component.
 */
export class DefaultRouterPlugin {
  static inject = ["threads", "db"] as const;
  constructor(private readonly ctx: Context) {
    ctx.on("thread/route", (event) => this.route(event));
  }
  private route(event: ThreadRouteEvent): ThreadRouteDecision | undefined {
    const threads = this.ctx.threads as unknown as ThreadsPlugin;
    const db = this.ctx.db as unknown as DbService;
    const thread = threads.core.getThread(event.threadId);
    const candidates = this.candidates(db, thread.id);
    if (candidates.length === 0) return undefined;
    const target = recordValue(thread.switchTarget);
    const targetAgent = event.target?.agent ?? (typeof target.agent === "string" ? target.agent : undefined);
    if (thread.kind !== "group") {
      const selected = targetAgent ? candidates.filter((entry) => entry.agent === targetAgent) : candidates.filter((entry) => entry.role === "lead");
      return this.decision(selected.slice(0, 1), candidates);
    }
    const text = db.transaction((session) => messageText(session, event.turnId), "deferred");
    const mentions = [...text.matchAll(/@([^\s@]+)/g)]
      .map((match) => match[1] ?? "")
      .filter(Boolean);
    if (mentions.length > 0) {
      const selected = candidates.filter((candidate) => mentions.some((handle) => matches(candidate, handle)));
      if (selected.length > 0) return { memberIds: selected.map((entry) => entry.id) } as unknown as ThreadRouteDecision;
    }
    if (thread.policy.collaboration === "roundtable") {
      return { memberIds: candidates.map((entry) => entry.id) } as unknown as ThreadRouteDecision;
    }
    if (targetAgent) {
      const selected = candidates.filter((entry) => entry.agent === targetAgent);
      if (selected.length > 0) return this.decision(selected, candidates);
    }
    return this.decision(candidates.filter((entry) => entry.role === "lead"), candidates);
  }
  private candidates(db: DbService, threadId: string): Candidate[] {
    return db.transaction((session) => memberProfileRows(session, threadId)
      .filter(({ member }) => member.enabled === 1)
      .map(({ member, profile }) => ({
        id: member.id,
        name: profile.name,
        agent: profile.agent,
        role: member.role,
      })), "deferred");
  }
  private decision(selected: Candidate[], all: Candidate[]): ThreadRouteDecision {
    const chosen = selected.length > 0 ? selected : all.slice(0, 1);
    return { memberIds: chosen.map((entry) => entry.id) } as unknown as ThreadRouteDecision;
  }
}
