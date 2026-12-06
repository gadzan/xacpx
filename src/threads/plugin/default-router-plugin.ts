import type { Context } from "../../kernel/context";
import { FALLBACK_ROUTE_PRIORITY } from "../routing";
import type { ThreadRouteCandidate, ThreadRouteDecision, ThreadRouteSnapshot } from "../types";
import type { ThreadsPlugin } from "./threads-plugin";

function matches(candidate: ThreadRouteCandidate, handle: string): boolean {
  const normalized = handle.toLowerCase();
  return candidate.name.toLowerCase() === normalized || candidate.agent.toLowerCase() === normalized;
}

function leadOrFirst(candidates: readonly ThreadRouteCandidate[]): string[] {
  const leads = candidates.filter((candidate) => candidate.role === "lead");
  return (leads.length > 0 ? leads : candidates.slice(0, 1)).map((candidate) => candidate.memberId);
}

export function defaultRoute(snapshot: ThreadRouteSnapshot): ThreadRouteDecision {
  const candidates = snapshot.candidates;
  if (candidates.length === 0) return { kind: "pass" };
  const targetAgent = snapshot.target?.agent;
  if (snapshot.kind !== "group") {
    const selected = targetAgent
      ? candidates.filter((candidate) => candidate.agent === targetAgent)
      : candidates.filter((candidate) => candidate.role === "lead");
    return { kind: "select", memberIds: [(selected.length > 0 ? selected : candidates)[0]!.memberId] };
  }
  const mentions = [...snapshot.text.matchAll(/@([^\s@]+)/g)]
    .map((match) => match[1] ?? "")
    .filter(Boolean);
  if (mentions.length > 0) {
    const selected = candidates.filter((candidate) => mentions.some((handle) => matches(candidate, handle)));
    if (selected.length > 0) return { kind: "select", memberIds: selected.map((candidate) => candidate.memberId) };
  }
  if (snapshot.policy.collaboration === "roundtable") {
    return { kind: "select", memberIds: candidates.map((candidate) => candidate.memberId) };
  }
  if (targetAgent) {
    const selected = candidates.filter((candidate) => candidate.agent === targetAgent);
    if (selected.length > 0) return { kind: "select", memberIds: selected.map((candidate) => candidate.memberId) };
  }
  return { kind: "select", memberIds: leadOrFirst(candidates) };
}

/**
 * Replaceable default routing block. It reads the routing snapshot and answers
 * with a decision — no database access, no host-only shortcuts — so a plugin
 * provider with a higher priority (or a legacy `thread/route` listener) simply
 * takes the turn first.
 */
export class DefaultRouterPlugin {
  static inject = ["threads"] as const;
  constructor(private readonly ctx: Context) {
    const threads = ctx.threads as unknown as ThreadsPlugin;
    const dispose = threads.routing.register((snapshot) => this.route(snapshot), {
      priority: FALLBACK_ROUTE_PRIORITY,
      pluginId: "core:default-router",
    });
    ctx.effect(() => () => dispose(), "default-router");
  }
  private route(snapshot: ThreadRouteSnapshot): ThreadRouteDecision {
    return defaultRoute(snapshot);
  }
}
