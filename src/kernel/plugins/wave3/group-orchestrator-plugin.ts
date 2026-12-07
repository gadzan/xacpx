import { RpcError, defineRpc, s } from "@ganglion/xacpx-relay-protocol";

import type { DbService } from "../../../threads/db.js";
import { appendEvent, recordValue, turn } from "../../../threads/plugin/store.js";
import type { Thread } from "../../../threads/types.js";
import type { Context } from "../../context.js";
import type { KernelExtensionRegistry } from "../../extensions.js";
import { assertLocalInstance, type KernelPlugin } from "../shared.js";
import {
  childTopicCount, dbOf, instanceOf, requireKind, requireThread, settingsOf,
  type Wave3PluginOptions,
} from "./shared.js";

export interface GroupOrchestratorPluginOptions extends Wave3PluginOptions {}

const roundMember = s.object({
  round: s.number().int().min(1),
  memberId: s.string().min(1).max(200),
  name: s.string().max(500),
  role: s.string().max(40),
  status: s.enum("queued", "blocked", "running", "completed", "failed", "cancelled", "indeterminate"),
});

const updateRpc = defineRpc(
  "plugin.groups.update",
  "groups",
  s.object({
    instanceId: s.string().min(1).max(200),
    threadId: s.string().min(1).max(200),
    description: s.string().max(2_000).optional(),
    members: s.array(s.object({
      participantId: s.string().min(1).max(200),
      enabled: s.boolean().optional(),
      role: s.enum("lead", "member", "observer").optional(),
    })).max(100).optional(),
    roundtable: s.object({
      enabled: s.boolean().optional(),
      rounds: s.number().int().min(1).max(3).optional(),
    }).optional(),
  }),
  s.object({
    description: s.string().max(2_000).optional(),
    collaboration: s.enum("none", "roundtable", "dispatch"),
    rounds: s.number().int().min(1).max(3),
    members: s.array(s.object({
      memberId: s.string().min(1).max(200),
      name: s.string().max(500),
      role: s.string().max(40),
      enabled: s.boolean(),
    })).max(100),
    revision: s.number().int().min(1),
  }),
);

const stopMemberRpc = defineRpc(
  "plugin.groups.stopMember",
  "groups",
  s.object({
    instanceId: s.string().min(1).max(200),
    threadId: s.string().min(1).max(200),
    participantId: s.string().min(1).max(200),
  }),
  s.object({ cancelled: s.number().int().min(0) }),
);

const stopAllRpc = defineRpc(
  "plugin.groups.stopAll",
  "groups",
  s.object({
    instanceId: s.string().min(1).max(200),
    threadId: s.string().min(1).max(200),
  }),
  s.object({ cancelled: s.number().int().min(0) }),
);

const impactRpc = defineRpc(
  "plugin.groups.removeImpact",
  "groups",
  s.object({
    instanceId: s.string().min(1).max(200),
    threadId: s.string().min(1).max(200),
  }),
  s.object({
    topicCount: s.number().int().min(0),
    activeMemberCount: s.number().int().min(0),
    activeTurnCount: s.number().int().min(0),
    worktreeCount: s.number().int().min(0),
  }),
);

const roundStateRpc = defineRpc(
  "plugin.groups.roundState",
  "groups",
  s.object({
    instanceId: s.string().min(1).max(200),
    threadId: s.string().min(1).max(200),
    turnId: s.string().min(1).max(200).optional(),
  }),
  s.object({
    roundtable: s.boolean(),
    rounds: s.number().int().min(0).max(3),
    currentRound: s.number().int().min(1).max(3).optional(),
    state: s.enum("idle", "running", "completed", "cancelled", "failed"),
    turnId: s.string().min(1).max(200).optional(),
    members: s.array(roundMember).max(300),
  }),
);

interface SchedulerPort {
  cancel?(turnId: string): Promise<unknown>;
  cancelWorkItem?(turnId: string, workItemId: string): Promise<boolean>;
  kick?(): void;
}

function schedulerOf(ctx: Context): SchedulerPort | undefined {
  return (ctx.threads as unknown as { scheduler?: SchedulerPort } | undefined)?.scheduler;
}

function groupMembers(db: DbService, threadId: string): Array<{ memberId: string; name: string; role: string; enabled: boolean }> {
  return db.transaction((session) => session.all<{ id: string; name: string; role: string; enabled: number }>(
    `SELECT m.id, p.name, m.role, m.enabled FROM members m JOIN profiles p ON p.id = m.profile_id
     WHERE m.thread_id = ? ORDER BY CASE m.role WHEN 'lead' THEN 0 ELSE 1 END, m.id`, [threadId],
  ), "deferred").map((row) => ({ memberId: row.id, name: row.name, role: row.role, enabled: row.enabled === 1 }));
}

function roundEventsFor(db: DbService, turnId: string, kind: string): Array<Record<string, unknown>> {
  return db.transaction((session) => session.all<{ payload_json: string }>(
    "SELECT payload_json FROM events WHERE turn_id = ? AND kind = ? ORDER BY seq", [turnId, kind],
  ), "deferred").flatMap((row) => {
    try { return [recordValue(JSON.parse(row.payload_json))]; } catch { return []; }
  });
}

export const groupOrchestratorPlugin: KernelPlugin<GroupOrchestratorPluginOptions> = (ctx, options) => {
  const db = dbOf(ctx);
  const local = () => instanceOf(ctx, options);
  const requireGroup = (instanceId: string, threadId: string): Thread => {
    assertLocalInstance(instanceId, local());
    const thread = requireThread(db, instanceId, threadId, local());
    requireKind(thread, "group");
    return thread;
  };
  const scheduler = schedulerOf(ctx);
  const extensions = ctx.get("kernelExtensions", false) as KernelExtensionRegistry | undefined;
  if (extensions) {
    ctx.effect(() => extensions.registerRoundtablePlanner({
      id: "core:group-roundtable",
      priority: -1000,
      plan(input) { return { rounds: input.requestedRounds }; },
    }), "group-roundtable-planner");
  }

  ctx.rpc.register(updateRpc, async (input) => {
    let thread = requireGroup(input.instanceId, input.threadId);
    if (input.description === undefined && input.members === undefined && input.roundtable === undefined) {
      throw new RpcError("invalid-group", "group update is empty");
    }
    const settings = { ...settingsOf(thread) };
    if (input.description !== undefined) settings.description = input.description;
    const rounds = input.roundtable?.rounds;
    if (rounds !== undefined) settings.rounds = rounds;
    const collaboration = input.roundtable?.enabled === undefined
      ? thread.policy.collaboration ?? "none"
      : input.roundtable.enabled ? "roundtable" : "none";
    const timestamp = new Date().toISOString();
    thread = db.transaction((session) => {
      if (input.members) {
        for (const change of input.members) {
          const member = session.get<{ id: string; role: string; enabled: number }>(
            "SELECT id, role, enabled FROM members WHERE id = ? AND thread_id = ?", [change.participantId, thread.id],
          );
          if (!member) throw new RpcError("not-found", "group member not found");
          if (change.enabled === false) {
            const active = session.get<{ id: string }>(
              `SELECT w.id FROM work_items w JOIN turns t ON t.id = w.turn_id
               WHERE w.member_id = ? AND w.status NOT IN ('completed', 'failed', 'cancelled', 'indeterminate')
                 AND t.status NOT IN ('completed', 'failed', 'cancelled', 'indeterminate') LIMIT 1`,
              [member.id],
            );
            if (active) throw new RpcError("conflict", "group member has active work");
          }
          session.run("UPDATE members SET role = ?, enabled = ? WHERE id = ? AND thread_id = ?", [
            change.role ?? member.role,
            change.enabled === undefined ? member.enabled : change.enabled ? 1 : 0,
            member.id,
            thread.id,
          ]);
        }
      }
      const changed = session.run(
        `UPDATE threads SET policy_json = ?, revision = revision + 1, updated_at = ?
         WHERE id = ? AND revision = ?`,
        [JSON.stringify({ ...thread.policy, collaboration, settings }), timestamp, thread.id, thread.revision],
      );
      if (Number(changed.changes) !== 1) throw new RpcError("revision-conflict", "thread revision changed");
      appendEvent(session, thread.id, {
        kind: "group.updated", actor: "human",
        payload: { action: "group.updated", description: settings.description ?? null, rounds: settings.rounds ?? null, collaboration },
      });
      return {
        ...thread, policy: { ...thread.policy, collaboration, settings }, revision: thread.revision + 1, updatedAt: timestamp,
      };
    }, "immediate");
    return {
      ...(typeof settings.description === "string" ? { description: settings.description } : {}),
      collaboration: collaboration as "none" | "roundtable" | "dispatch",
      rounds: typeof settings.rounds === "number" ? settings.rounds : 1,
      members: groupMembers(db, thread.id),
      revision: thread.revision,
    };
  });

  ctx.rpc.register(stopMemberRpc, async (input) => {
    const thread = requireGroup(input.instanceId, input.threadId);
    const member = db.transaction((session) => session.get<{ id: string }>(
      "SELECT id FROM members WHERE id = ? AND thread_id = ?", [input.participantId, thread.id],
    ), "deferred");
    if (!member) throw new RpcError("not-found", "group member not found");
    const rows = db.transaction((session) => session.all<{ id: string; turn_id: string }>(
      `SELECT w.id, w.turn_id FROM work_items w JOIN turns t ON t.id = w.turn_id
       WHERE w.thread_id = ? AND w.member_id = ?
         AND w.status NOT IN ('completed', 'failed', 'cancelled', 'indeterminate')
         AND t.status NOT IN ('completed', 'failed', 'cancelled', 'indeterminate')`,
      [thread.id, member.id],
    ), "deferred");
    let cancelled = 0;
    for (const row of rows) {
      if (scheduler?.cancelWorkItem) {
        if (await scheduler.cancelWorkItem(row.turn_id, row.id)) cancelled += 1;
      } else {
        await ctx.rpc.dispatch("turns.queue.cancel", {
          instanceId: input.instanceId, threadId: thread.id, queueItemId: row.id,
        }).then(() => { cancelled += 1; }).catch(() => {});
      }
    }
    scheduler?.kick?.();
    return { cancelled };
  });

  ctx.rpc.register(stopAllRpc, async (input) => {
    const thread = requireGroup(input.instanceId, input.threadId);
    const turns = db.transaction((session) => session.all<{ id: string }>(
      `SELECT id FROM turns WHERE thread_id = ?
       AND status NOT IN ('completed', 'failed', 'cancelled', 'indeterminate') ORDER BY created_at, id`,
      [thread.id],
    ), "deferred");
    for (const row of turns) {
      if (scheduler?.cancel) await scheduler.cancel(row.id);
      else await ctx.rpc.dispatch("turns.cancel", { instanceId: input.instanceId, threadId: thread.id, runId: row.id });
    }
    return { cancelled: turns.length };
  });

  ctx.rpc.register(impactRpc, async (input) => {
    const thread = requireGroup(input.instanceId, input.threadId);
    const active = db.transaction((session) => ({
      members: session.get<{ count: number }>(
        `SELECT COUNT(DISTINCT w.member_id) AS count FROM work_items w JOIN turns t ON t.id = w.turn_id
         WHERE w.thread_id = ? AND w.status NOT IN ('completed', 'failed', 'cancelled', 'indeterminate')
           AND t.status NOT IN ('completed', 'failed', 'cancelled', 'indeterminate')`,
        [thread.id],
      )?.count ?? 0,
      turns: session.get<{ count: number }>(
        `SELECT COUNT(*) AS count FROM turns WHERE thread_id = ?
         AND status NOT IN ('completed', 'failed', 'cancelled', 'indeterminate')`, [thread.id],
      )?.count ?? 0,
      worktrees: session.all<{ policy_json: string }>(
        "SELECT policy_json FROM threads WHERE id = ? OR parent_thread_id = ?", [thread.id, thread.id],
      ).filter((row) => {
        try { return typeof recordValue(recordValue(JSON.parse(row.policy_json)).worktree).path === "string"; } catch { return false; }
      }).length,
    }), "deferred");
    return {
      topicCount: childTopicCount(db, thread.id),
      activeMemberCount: active.members,
      activeTurnCount: active.turns,
      worktreeCount: active.worktrees,
    };
  });

  ctx.rpc.register(roundStateRpc, async (input) => {
    const thread = requireGroup(input.instanceId, input.threadId);
    const latestId = input.turnId ?? db.transaction((session) => session.get<{ id: string }>(
      "SELECT id FROM turns WHERE thread_id = ? ORDER BY created_at DESC, id DESC LIMIT 1", [thread.id],
    )?.id, "deferred");
    const turnRow = latestId ? db.transaction((session) => turn(session, latestId), "deferred") : undefined;
    if (input.turnId && (!turnRow || turnRow.threadId !== thread.id)) throw new RpcError("not-found", "turn not found");
    const settings = settingsOf(thread);
    const configuredRounds = typeof settings.rounds === "number" && Number.isSafeInteger(settings.rounds)
      ? Math.min(3, Math.max(1, settings.rounds)) : 1;
    const rows = turnRow
      ? db.transaction((session) => session.all<{ round: number; member_id: string; status: string; created_at: string; updated_at: string; name: string; role: string }>(
          `SELECT w.round, w.member_id, w.status, w.created_at, w.updated_at, p.name, m.role
           FROM work_items w JOIN members m ON m.id = w.member_id JOIN profiles p ON p.id = m.profile_id
           WHERE w.turn_id = ? ORDER BY w.round, w.created_at, w.id`, [turnRow.id],
        ), "deferred")
      : [];
    const roundtable = thread.policy.collaboration === "roundtable" || rows.some((row) => row.round > 1)
      || roundEventsFor(db, turnRow?.id ?? "", "round.started").length > 0;
    const maximumRound = rows.reduce((max, row) => Math.max(max, row.round), 0);
    const rounds = roundtable ? Math.min(3, Math.max(configuredRounds, maximumRound || 1)) : 0;
    const terminal = new Set(["completed", "failed", "cancelled", "indeterminate"]);
    const current = rows.find((row) => !terminal.has(row.status));
    const allTerminal = rows.length > 0 && rows.every((row) => terminal.has(row.status));
    const failed = allTerminal && (turnRow?.status === "failed" || turnRow?.status === "indeterminate");
    const cancelled = allTerminal && turnRow?.status === "cancelled";
    return {
      roundtable,
      rounds,
      ...(current ? { currentRound: current.round } : {}),
      state: rows.length === 0 ? "idle" as const
        : failed ? "failed" as const
          : allTerminal ? (cancelled ? "cancelled" as const : "completed" as const) : "running" as const,
      ...(turnRow ? { turnId: turnRow.id } : {}),
      members: rows.map((row) => ({
        round: row.round, memberId: row.member_id, name: row.name, role: row.role, status: row.status as never,
      })),
    };
  });

  // Round traces are projected from durable work-item state, so a restart keeps them.
  ctx.on("thread/turn.before", (event) => {
    const data = recordValue(event);
    if (typeof data.threadId !== "string" || typeof data.turnId !== "string" || typeof data.workItemId !== "string") return;
    const threadId = data.threadId;
    const turnId = data.turnId;
    const workItemId = data.workItemId;
    const memberId = typeof data.memberId === "string" ? data.memberId : undefined;
    const state = db.transaction((session) => {
      const thread = session.get<{ kind: string; policy_json: string }>("SELECT kind, policy_json FROM threads WHERE id = ?", [threadId]);
      if (!thread || thread.kind !== "group") return undefined;
      let policy: Record<string, unknown>;
      try { policy = recordValue(JSON.parse(thread.policy_json)); } catch { return undefined; }
      if (policy.collaboration !== "roundtable") return undefined;
      const item = session.get<{ round: number }>("SELECT round FROM work_items WHERE id = ? AND turn_id = ?", [workItemId, turnId]);
      if (!item) return undefined;
      const existing = session.all<{ payload_json: string }>(
        "SELECT payload_json FROM events WHERE turn_id = ? AND kind = 'round.started'", [turnId],
      );
      if (existing.some((row) => {
        try { return recordValue(JSON.parse(row.payload_json)).round === item.round; } catch { return false; }
      })) return undefined;
      const settings = recordValue(policy.settings);
      const configured = typeof settings.rounds === "number" && Number.isSafeInteger(settings.rounds)
        ? Math.min(3, Math.max(1, settings.rounds)) : 1;
      const planned = session.get<{ rounds: number }>(
        "SELECT MAX(round) AS rounds FROM work_items WHERE turn_id = ?", [turnId],
      )?.rounds ?? configured;
      const rounds = Math.min(3, Math.max(configured, planned));
      appendEvent(session, threadId, {
        turnId, workItemId, kind: "round.started", actor: "system",
        payload: { round: item.round, rounds, memberId },
      });
      return { round: item.round, rounds };
    }, "immediate");
    void state;
  });

  const recordRoundStep = (event: unknown) => {
    const data = recordValue(event);
    if (typeof data.threadId !== "string" || typeof data.turnId !== "string" || typeof data.workItemId !== "string") return;
    const threadId = data.threadId;
    const turnId = data.turnId;
    const workItemId = data.workItemId;
    db.transaction((session) => {
      const thread = session.get<{ kind: string; policy_json: string }>("SELECT kind, policy_json FROM threads WHERE id = ?", [threadId]);
      if (!thread || thread.kind !== "group") return;
      let policy: Record<string, unknown>;
      try { policy = recordValue(JSON.parse(thread.policy_json)); } catch { return; }
      if (policy.collaboration !== "roundtable") return;
      const item = session.get<{ round: number; status: string; member_id: string }>(
        "SELECT round, status, member_id FROM work_items WHERE id = ? AND turn_id = ?", [workItemId, turnId],
      );
      if (!item) return;
      const steps = session.all<{ payload_json: string }>(
        "SELECT payload_json FROM events WHERE turn_id = ? AND kind = 'round.step'", [turnId],
      );
      const already = steps.some((row) => {
        try {
          const payload = recordValue(JSON.parse(row.payload_json));
          return payload.round === item.round && payload.memberId === item.member_id;
        } catch { return false; }
      });
      if (!already) {
        appendEvent(session, threadId, {
          turnId, workItemId, kind: "round.step", actor: "system",
          payload: { round: item.round, memberId: item.member_id, status: item.status },
        });
      }
      const statuses = session.all<{ status: string }>(
        "SELECT status FROM work_items WHERE turn_id = ? AND round = ?", [turnId, item.round],
      ).map((row) => row.status);
      if (!statuses.every((status) => ["completed", "failed", "cancelled", "indeterminate"].includes(status))) return;
      const completed = session.all<{ payload_json: string }>(
        "SELECT payload_json FROM events WHERE turn_id = ? AND kind = 'round.completed'", [turnId],
      );
      if (completed.some((row) => {
        try { return recordValue(JSON.parse(row.payload_json)).round === item.round; } catch { return false; }
      })) return;
      appendEvent(session, threadId, {
        turnId, kind: "round.completed", actor: "system",
        payload: {
          round: item.round, statuses,
          status: statuses.every((status) => status === "completed") ? "completed"
            : statuses.some((status) => status === "failed" || status === "indeterminate") ? "failed"
              : "cancelled",
        },
      });
    }, "immediate");
  };
  ctx.on("thread/work-item.settled", recordRoundStep);
  ctx.on("thread/after-turn", recordRoundStep);
};

groupOrchestratorPlugin.inject = ["rpc", "db", "threads"];
