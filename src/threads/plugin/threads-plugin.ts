import { Service } from "cordis";
import type {
  Context, ThreadAfterTurnEvent, ThreadRouteDecision, ThreadRouteEvent, ThreadTurnBeforeEvent,
} from "../../kernel/context";
import type { RuntimeService } from "../../kernel/runtime-service";
import type { DbService } from "../db";
import { SqliteThreadService } from "../thread-service";
import type { AfterTurnInput, BeforeTurnInput, RouteInput, ThreadHooks, ThreadService } from "../types";
import { ThreadRpcHandlers } from "./rpc-handlers";
import { messagePayload, recordValue } from "./store";
import { TurnScheduler, type SchedulerRuntime, type TurnSchedulerConfig } from "./turn-scheduler";
export interface ThreadsPluginConfig { instanceId?: string; scheduler?: boolean | TurnSchedulerConfig }
interface MutableBeforeEvent extends ThreadTurnBeforeEvent { veto?: string; annotations?: Record<string, unknown> }
interface MutableRouteDecision extends ThreadRouteDecision { memberIds?: string[] }
/** `ctx.threads` owns the durable kernel RPCs, hooks and scheduler timer. */
export class ThreadsPlugin extends Service {
  static inject = ["db", "rpc"] as const;
  readonly core: ThreadService;
  readonly db: DbService;
  readonly instanceId: string;
  readonly scheduler?: TurnScheduler;
  constructor(ctx: Context, config: ThreadsPluginConfig = {}) {
    super(ctx, "threads");
    this.db = ctx.db as unknown as DbService;
    this.instanceId = config.instanceId ?? "local";
    const hooks: ThreadHooks = {
      beforeTurn: (input) => this.beforeTurn(input),
      route: (input) => this.route(input),
      afterTurn: (input) => this.afterTurn(input),
    };
    this.core = new SqliteThreadService(this.db, hooks);
    const runtime = this.runtimeEngine(ctx);
    if (runtime && config.scheduler !== false) {
      const schedulerConfig = typeof config.scheduler === "object" ? config.scheduler : {};
      this.scheduler = new TurnScheduler({ ctx, db: this.db, threads: this.core, runtime, instanceId: this.instanceId, ...schedulerConfig });
    }
    new ThreadRpcHandlers({
      ctx, db: this.db, threads: this.core, instanceId: this.instanceId,
      ...(this.scheduler ? { scheduler: this.scheduler } : {}),
    }).registerAll();
    ctx.effect(() => () => this.scheduler?.stop(), "threads-scheduler");
    this.scheduler?.start();
  }
  private runtimeEngine(ctx: Context): SchedulerRuntime | undefined {
    const engine = (ctx.get("runtimeEngine", false) as RuntimeService | undefined)?.engine as SchedulerRuntime | undefined;
    return engine && typeof engine.prompt === "function" ? engine : undefined;
  }
  private async beforeTurn(input: BeforeTurnInput): Promise<{ veto?: string; annotations?: Record<string, unknown> }> {
    const payload = this.db.transaction((db) => messagePayload(db, input.turn.id), "deferred");
    const original = typeof payload.text === "string" ? payload.text : "";
    const handoff = recordValue(input.thread.policy.handoff);
    const handoffMode = handoff.mode;
    let text = original;
    if ((handoffMode === "none" || handoffMode === "summary" || handoffMode === "full") && handoff.consumed !== true) {
      if (handoffMode === "summary" || handoffMode === "full") {
        const context = this.db.transaction((db) => {
          const current = db.get<{ seq: number }>(
            "SELECT seq FROM events WHERE turn_id = ? AND kind = 'message' ORDER BY seq LIMIT 1",
            [input.turn.id],
          );
          const boundary = typeof handoff.throughSeq === "number"
            ? handoff.throughSeq
            : current?.seq ?? Number.MAX_SAFE_INTEGER;
          const rows = db.all<{ payload_json: string }>(
            "SELECT payload_json FROM events WHERE thread_id = ? AND kind = 'message' AND seq <= ? ORDER BY seq",
            [input.thread.id, boundary],
          );
          const messages = rows.flatMap((row) => {
            const message = recordValue(JSON.parse(row.payload_json));
            return typeof message.text === "string" && message.text.length > 0 ? [message.text] : [];
          });
          return (handoffMode === "full" ? messages : messages.slice(-3)).join("\n\n").slice(-32_000);
        }, "deferred");
        if (context) text = `Fork handoff (${handoffMode}) from ${String(handoff.sourceThreadId ?? "source")}:\n${context}\n\n${text}`;
      }
    }
    const event: MutableBeforeEvent = { threadId: input.thread.id, turnId: input.turn.id, input: { text } };
    await this.ctx.serial("thread/turn.before", event);
    const annotations = { ...(event.annotations ?? {}), ...(event.input.text !== original ? { text: event.input.text } : {}) };
    return {
      ...(event.veto ? { veto: event.veto } : {}),
      ...(Object.keys(annotations).length > 0 ? { annotations } : {}),
    };
  }
  private async route(input: RouteInput): Promise<{ memberIds: string[] }> {
    const threadTarget = recordValue(input.thread.switchTarget);
    const metadata = recordValue(this.db.transaction((db) => messagePayload(db, input.turn.id).metadata, "deferred"));
    const target = { ...threadTarget, ...recordValue(metadata.target) };
    const routeTarget = typeof target.agent === "string" ? {
      agent: target.agent,
      ...(typeof target.model === "string" ? { model: target.model } : {}),
      ...(typeof target.effort === "string" ? { effort: target.effort } : {}),
      ...(typeof target.executionInstanceId === "string" ? { executionInstanceId: target.executionInstanceId } : {}),
    } : undefined;
    const event: ThreadRouteEvent = { threadId: input.thread.id, turnId: input.turn.id, ...(routeTarget ? { target: routeTarget } : {}) };
    const decision = await this.ctx.bail("thread/route", event) as MutableRouteDecision | undefined;
    if (decision?.memberIds?.length) return { memberIds: decision.memberIds };
    if (decision?.agent) {
      const matched = this.memberForAgent(input.thread.id, decision.agent);
      if (matched) return { memberIds: [matched] };
    }
    if (input.requestedMemberIds?.length) return { memberIds: input.requestedMemberIds };
    const live = this.db.transaction((db) => db.all<{ member_id: string }>(
      `SELECT DISTINCT w.member_id FROM work_items w JOIN turns t ON t.id = w.turn_id
       WHERE t.id = ? AND w.status NOT IN ('completed', 'failed', 'cancelled', 'indeterminate')`,
      [input.turn.id],
    ).map((row) => row.member_id), "deferred");
    if (live.length > 0) return { memberIds: live };
    return {
      memberIds: this.db.transaction((db) => db.all<{ id: string }>(
        "SELECT id FROM members WHERE thread_id = ? AND enabled = 1 ORDER BY CASE role WHEN 'lead' THEN 0 ELSE 1 END, id",
        [input.thread.id],
      ).map((row) => row.id), "deferred"),
    };
  }
  private async afterTurn(input: AfterTurnInput): Promise<void> {
    const status = input.turn.status === "completed" ? "completed" : input.turn.status === "cancelled" ? "cancelled" : input.turn.status === "failed" ? "failed" : undefined;
    if (!status) return;
    const handoff = recordValue(input.thread.policy.handoff);
    if (handoff.deliveredTurnId === input.turn.id && handoff.consumed !== true) {
      this.db.transaction((db) => db.run(
        "UPDATE threads SET policy_json = ? WHERE id = ?",
        [JSON.stringify({ ...input.thread.policy, handoff: { ...handoff, consumed: true } }), input.thread.id],
      ), "immediate");
    }
    const result = recordValue(input.attempt.result);
    const text = typeof result.result === "object" && result.result !== null ? recordValue(result.result).text : undefined;
    await this.ctx.parallel("thread/after-turn", {
      threadId: input.thread.id, turnId: input.turn.id, status, ...(typeof text === "string" ? { text } : {}),
    });
  }
  private memberForAgent(threadId: string, agent: string): string | undefined {
    return this.db.transaction((db) => db.get<{ id: string }>(
      `SELECT m.id FROM members m JOIN profiles p ON p.id = m.profile_id
       WHERE m.thread_id = ? AND m.enabled = 1 AND p.agent = ? ORDER BY m.id LIMIT 1`,
      [threadId, agent],
    )?.id, "deferred");
  }
}
