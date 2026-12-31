import { Service } from "cordis";
import type { AppConfig } from "../../config/types";
import type { Context } from "../../kernel/context";
import type { KernelExtensionRegistry } from "../../kernel/extensions";
import type { RuntimeService } from "../../kernel/runtime-service";
import type { DbService } from "../db";
import { SqliteThreadMemory } from "../memory";
import { SqliteThreadRouting, fallbackRouteMembers, legacyRouteEvent } from "../routing";
import { SqliteThreadService } from "../thread-service";
import type {
  AfterTurnInput,
  BeforeTurnInput,
  BeforeTurnDecision,
  CreateThreadBundleInput,
  CreateThreadBundleResult,
  PluginTurnScope,
  RouteDecision,
  RouteInput,
  Thread,
  ThreadAfterTurnEvent,
  ThreadCreationPort,
  ThreadDirectedDeliveryPort,
  ThreadHooks,
  TeamProvider,
  ThreadMemoryPort,
  ThreadRouteDecision,
  ThreadRouteSnapshot,
  ThreadService,
  ThreadTurnBeforeEvent,
  Turn,
  TurnStatus,
  WorkItem,
} from "../types";
import { MAX_HOOK_INPUT_CHARS } from "./limits";
import { ThreadRpcHandlers } from "./rpc-handlers";
import { memberProfile, messagePayload, recordValue } from "./store";
import { TurnScheduler, type SchedulerRuntime, type TurnSchedulerConfig } from "./turn-scheduler";
import type { RemoteSessionTransport } from "../../remote-agent/remote-agent-contract";
import type { ClaudePluginsResolver } from "./claude-plugins-wiring";

export { MAX_HOOK_INPUT_CHARS };

export interface ThreadsPluginConfig {
  instanceId?: string;
  /** Live identity after relay pairing; `instanceId` remains the boot-time fallback. */
  getInstanceId?: () => string;
  config?: AppConfig;
  runtimeRoot?: string;
  dedicatedWorkspaceRoot?: string;
  scheduler?: boolean | TurnSchedulerConfig;
  /** A-side Relay transport used for explicit non-local execution targets. */
  getRemoteTransport?: () => RemoteSessionTransport | undefined;
  /** CP-014 seam forwarded to the scheduler; absent keeps the store-backed default. */
  resolveClaudePlugins?: ClaudePluginsResolver;
}

const TERMINAL_TURN_STATUSES: readonly TurnStatus[] = ["completed", "failed", "cancelled", "indeterminate"];
const MAX_HANDOFF_CHARS = 32_000;
const HANDOFF_TRUNCATED_NOTE = "[Earlier conversation omitted to fit the context limit]";

function trimUtf16Tail(text: string, maxLength: number): string {
  if (text.length <= maxLength) return text;
  let end = Math.max(0, maxLength);
  if (end > 0 && end < text.length) {
    const last = text.charCodeAt(end - 1);
    if (last >= 0xD800 && last <= 0xDBFF) end -= 1;
  }
  return text.slice(0, end);
}

/** Keep whole role-labelled entries from newest backwards within the handoff
 *  budget, never splitting a prefix or a UTF-16 surrogate pair. */
function handoffContext(entries: readonly string[], mode: "summary" | "full"): string {
  const selected = mode === "full" ? entries : entries.slice(-3);
  const joined = selected.join("\n\n");
  if (joined.length <= MAX_HANDOFF_CHARS) return joined;
  const prefix = `${HANDOFF_TRUNCATED_NOTE}\n\n`;
  let budget = MAX_HANDOFF_CHARS - prefix.length;
  const kept: string[] = [];
  for (let index = selected.length - 1; index >= 0; index -= 1) {
    const entry = selected[index]!;
    const cost = entry.length + (kept.length > 0 ? 2 : 0);
    if (cost <= budget) {
      kept.unshift(entry);
      budget -= cost;
      continue;
    }
    if (kept.length === 0) {
      const suffix = "\n…[truncated]";
      const available = Math.max(0, budget - suffix.length);
      kept.push(`${trimUtf16Tail(entry, available)}${suffix}`);
    }
    break;
  }
  return `${prefix}${kept.join("\n\n")}`;
}

/** `ctx.threads` owns the durable kernel RPCs, hook contracts, ports and scheduler timer. */
export class ThreadsPlugin extends Service {
  static inject = ["db", "rpc"] as const;
  readonly core: ThreadService;
  readonly db: DbService;
  readonly getInstanceId: () => string;
  get instanceId(): string { return this.getInstanceId(); }
  readonly routing: SqliteThreadRouting;
  readonly creation: ThreadCreationPort;
  readonly memory: ThreadMemoryPort;
  /** Host-only entry for a verified single-member target; not an RPC. */
  readonly directedDelivery: ThreadDirectedDeliveryPort;
  readonly scheduler?: TurnScheduler;
  private readonly lifecycleHooks: Array<{
    beforeDelete?: (threadId: string, mode: "detach" | "delete") => Promise<void> | void;
    beforeArchive?: (threadId: string, archived: boolean) => Promise<void> | void;
  }> = [];
  constructor(ctx: Context, config: ThreadsPluginConfig = {}) {
    super(ctx, "threads");
    this.db = ctx.db as unknown as DbService;
    const bootInstanceId = config.instanceId ?? "local";
    this.getInstanceId = config.getInstanceId ?? (() => bootInstanceId);
    this.routing = new SqliteThreadRouting(this.db);
    this.memory = new SqliteThreadMemory(this.db);
    const hooks: ThreadHooks = {
      isTeamMemberThread: (threadId) => this.teamProviderInstance?.isMemberThread(threadId),
      ...(config.dedicatedWorkspaceRoot ? { dedicatedWorkspaceRoot: config.dedicatedWorkspaceRoot } : {}),
      beforeTurn: (input) => this.beforeTurn(input),
      route: (input) => this.route(input),
      afterTurn: (input) => this.afterTurn(input),
    };
    this.core = new SqliteThreadService(this.db, hooks);
    this.creation = { createBundle: (input: CreateThreadBundleInput): CreateThreadBundleResult => this.core.createBundle(input) };
    const disposeLegacyRoute = this.routing.register((snapshot) => this.legacyRoute(snapshot), { pluginId: "core:legacy" });
    ctx.effect(() => () => disposeLegacyRoute(), "threads-routing");
    const runtime = this.runtimeEngine(ctx);
    if (runtime && config.scheduler !== false) {
      const schedulerConfig = typeof config.scheduler === "object" ? config.scheduler : {};
      this.scheduler = new TurnScheduler({
        ctx, db: this.db, threads: this.core, runtime, instanceId: this.instanceId,
        teamProvider: () => this.teamProviderInstance,
        getInstanceId: () => this.instanceId, ...schedulerConfig,
        ...(config.config ? { config: config.config } : {}),
        ...(config.runtimeRoot ? { runtimeRoot: config.runtimeRoot } : {}),
        ...(config.getRemoteTransport ? { getRemoteTransport: config.getRemoteTransport } : {}),
        ...(config.resolveClaudePlugins ? { resolveClaudePlugins: config.resolveClaudePlugins } : {}),
      });
    }
    const handlers = new ThreadRpcHandlers({
      ctx, db: this.db, threads: this.core, instanceId: this.instanceId,
      getInstanceId: () => this.instanceId,
      ...(config.config ? { config: config.config } : {}),
      ...(runtime ? { runtime } : {}),
      ...(this.scheduler ? { scheduler: this.scheduler } : {}),
      beforeThreadDelete: async (threadId, mode) => {
        for (const hook of [...this.lifecycleHooks]) await hook.beforeDelete?.(threadId, mode);
      },
      beforeThreadArchive: async (threadId, archived) => {
        for (const hook of [...this.lifecycleHooks]) await hook.beforeArchive?.(threadId, archived);
      },
    });
    handlers.registerAll();
    this.directedDelivery = {
      deliver: (input) => handlers.deliverDirectedMember(input),
    };
    ctx.effect(() => () => this.scheduler?.stop(), "threads-scheduler");
    this.scheduler?.start();
  }

  private teamProviderInstance?: TeamProvider;

  /** Register (or replace) the live team-facts provider owned by plugin-team
   *  (Wave 2B). Returns a disposer that only clears its own registration. */
  registerTeamProvider(provider: TeamProvider): () => void {
    this.teamProviderInstance = provider;
    return () => {
      if (this.teamProviderInstance === provider) this.teamProviderInstance = undefined;
    };
  }

  /** Register a narrow pre-delete/pre-archive hook (team membership cleanup). */
  registerLifecycleHook(hook: {
    beforeDelete?: (threadId: string, mode: "detach" | "delete") => Promise<void> | void;
    beforeArchive?: (threadId: string, archived: boolean) => Promise<void> | void;
  }): () => void {
    this.lifecycleHooks.push(hook);
    return () => {
      const index = this.lifecycleHooks.indexOf(hook);
      if (index >= 0) this.lifecycleHooks.splice(index, 1);
    };
  }

  private runtimeEngine(ctx: Context): SchedulerRuntime | undefined {
    const engine = (ctx.get("runtimeEngine", false) as RuntimeService | undefined)?.engine as SchedulerRuntime | undefined;
    return engine && typeof engine.prompt === "function" ? engine : undefined;
  }
  private scopeOf(thread: Thread, turn: Turn, workItem: WorkItem, attemptId: string, generation: number): PluginTurnScope {
    return {
      threadId: thread.id,
      turnId: turn.id,
      workItemId: workItem.id,
      attemptId,
      memberId: workItem.memberId,
      clearEpoch: turn.clearEpoch,
      attemptGeneration: generation,
    };
  }
  private async beforeTurn(input: BeforeTurnInput): Promise<BeforeTurnDecision> {
    const read = this.db.transaction((db) => ({
      payload: messagePayload(db, input.turn.id),
      member: memberProfile(db, input.workItem.memberId),
    }), "deferred");
    if (!read.member) throw new Error("before-turn profile is unavailable");
    const original = typeof read.payload.text === "string" ? read.payload.text : "";
    const event: ThreadTurnBeforeEvent = {
      ...this.scopeOf(input.thread, input.turn, input.workItem, input.claim.attemptId, input.claim.generation),
      input: { text: this.deliveredText(input, original) },
      profile: {
        id: read.member.profile.id,
        name: read.member.profile.name,
        agent: read.member.profile.agent,
        ...(read.member.profile.persona ? { persona: read.member.profile.persona } : {}),
        ...(read.member.profile.instructions ? { instructions: read.member.profile.instructions } : {}),
      },
      annotations: {},
    };
    await this.ctx.serial("thread/turn.before", event);
    const text = event.input.text;
    if (typeof text !== "string") throw new Error("before-turn text must be a string");
    if (text.length > MAX_HOOK_INPUT_CHARS) throw new Error(`before-turn text exceeds ${MAX_HOOK_INPUT_CHARS} characters`);
    // The persisted run snapshot always carries the text the provider will see;
    // the original user message stays untouched in its `message` event.
    return {
      ...(event.veto ? { veto: event.veto } : {}),
      annotations: { ...event.annotations, text },
    };
  }
  /** One-shot fork handoff folded into the provider input, never into the stored message.
   *  It carries the source conversation's ordered user prompts and settled
   *  assistant replies through the fork boundary, role-labelled so the first
   *  turn has the full Q&A context. */
  private deliveredText(input: BeforeTurnInput, original: string): string {
    const handoff = recordValue(input.thread.policy.handoff);
    const mode = handoff.mode;
    if ((mode !== "none" && mode !== "summary" && mode !== "full") || handoff.consumed === true) return original;
    if (mode === "none") return original;
    const context = this.db.transaction((db) => {
      const current = db.get<{ seq: number }>(
        "SELECT seq FROM events WHERE turn_id = ? AND kind = 'message' ORDER BY seq LIMIT 1",
        [input.turn.id],
      );
      const boundary = typeof handoff.throughSeq === "number" ? handoff.throughSeq : current?.seq ?? Number.MAX_SAFE_INTEGER;
      const rows = db.all<{ kind: string; payload_json: string }>(
        "SELECT kind, payload_json FROM events WHERE thread_id = ? AND seq <= ? AND kind IN ('message', 'turn.settled', 'lifecycle') ORDER BY seq",
        [input.thread.id, boundary],
      );
      const entries = rows.flatMap((row) => {
        const payload = recordValue(JSON.parse(row.payload_json));
        if (row.kind === "message") {
          const text = typeof payload.text === "string" ? payload.text : "";
          return text.trim().length > 0 ? [`User: ${text}`] : [];
        }
        if (row.kind !== "turn.settled" && payload.action !== "turn.settled") return [];
        const result = recordValue(payload.result);
        const text = typeof result.text === "string" ? result.text : "";
        return text.trim().length > 0 ? [`Assistant: ${text}`] : [];
      });
      return handoffContext(entries, mode);
    }, "deferred");
    return context
      ? `Fork handoff (${mode}) from ${String(handoff.sourceThreadId ?? "source")}:\n${context}\n\n${original}`
      : original;
  }
  private async route(input: RouteInput): Promise<RouteDecision> {
    const snapshot = this.routing.build(input.turn.id, input.requestedMemberIds);
    const candidateMemberIds = snapshot.candidates.map((candidate) => candidate.memberId);
    const decision = await this.routing.decide(snapshot);
    if (decision.kind === "reject") throw new Error(`routing rejected the turn: ${decision.reason}`);
    if (decision.kind === "select") {
      const memberIds = [...decision.memberIds];
      if (snapshot.policy.collaboration !== "roundtable") return { memberIds, candidateMemberIds };
      const settings = recordValue(snapshot.policy.settings);
      const configured = typeof settings.rounds === "number" ? settings.rounds : 1;
      const requestedRounds = Number.isSafeInteger(configured) ? Math.min(3, Math.max(1, configured)) : 1;
      const extensions = this.ctx.get("kernelExtensions", false) as KernelExtensionRegistry | undefined;
      const plan = await extensions?.planRoundtable({
        threadId: snapshot.threadId, turnId: snapshot.turnId, memberIds, requestedRounds,
      });
      const planned = plan?.memberIds ? [...plan.memberIds] : memberIds;
      const rounds = plan?.rounds ?? requestedRounds;
      if (!Number.isSafeInteger(rounds) || rounds < 1 || rounds > 3) throw new Error("roundtable plan rounds must be between 1 and 3");
      if (planned.length === 0 || new Set(planned).size !== planned.length
        || planned.some((memberId) => !candidateMemberIds.includes(memberId))) {
        throw new Error("roundtable plan selected an invalid member set");
      }
      return { memberIds: planned, rounds, candidateMemberIds };
    }
    const fallback = snapshot.requestedMemberIds.length > 0
      ? [...snapshot.requestedMemberIds]
      : fallbackRouteMembers(snapshot.candidates);
    return { memberIds: fallback, candidateMemberIds };
  }
  private legacyRoute(snapshot: ThreadRouteSnapshot): Promise<ThreadRouteDecision | void> {
    return this.ctx.bail("thread/route", legacyRouteEvent(snapshot)) as Promise<ThreadRouteDecision | void>;
  }
  private async afterTurn(input: AfterTurnInput): Promise<void> {
    if (!TERMINAL_TURN_STATUSES.includes(input.turn.status)) return;
    const handoff = recordValue(input.thread.policy.handoff);
    if (handoff.deliveredTurnId === input.turn.id) {
      if (input.turn.status === "completed") {
        if (handoff.consumed !== true) {
          this.db.transaction((db) => db.run(
            "UPDATE threads SET policy_json = ? WHERE id = ?",
            [JSON.stringify({ ...input.thread.policy, handoff: { ...handoff, consumed: true } }), input.thread.id],
          ), "immediate");
        }
      } else {
        const remaining = { ...handoff };
        delete remaining.deliveredTurnId;
        this.db.transaction((db) => db.run(
          "UPDATE threads SET policy_json = ? WHERE id = ?",
          [JSON.stringify({ ...input.thread.policy, handoff: { ...remaining, consumed: false } }), input.thread.id],
        ), "immediate");
      }
    }
    const result = recordValue(input.attempt.result);
    const text = typeof result.result === "object" && result.result !== null ? recordValue(result.result).text : undefined;
    const event: ThreadAfterTurnEvent = {
      ...this.scopeOf(input.thread, input.turn, input.workItem, input.attempt.id, input.attempt.generation),
      status: input.turn.status as ThreadAfterTurnEvent["status"],
      ...(typeof text === "string" ? { text } : {}),
    };
    await this.ctx.parallel("thread/after-turn", event);
  }
}
