import { createHash } from "node:crypto";

import { RpcError, defineRpc, s } from "@ganglion/xacpx-relay-protocol";

import type { DbService } from "../../../threads/db.js";
import { toThread, type ThreadRow } from "../../../threads/rows.js";
import type { Thread, ThreadService } from "../../../threads/types.js";
import type { Context } from "../../context.js";
import { assertLocalInstance, type KernelPlugin } from "../shared.js";
import {
  MAX_TEAM_ROLES,
  TEAM_INTERNAL_USAGE,
  type TeamGoal,
  type TeamRole,
  type TeamRoleInput,
} from "./ids.js";
import { TeamStore } from "./team-store.js";

export interface TeamPluginOptions {
  instanceId?: string;
  getInstanceId?: () => string;
}

const idField = s.string().min(1).max(200);
const executionSchema = s.object({
  agent: s.string().min(1).max(200).optional(),
  model: s.string().min(1).max(200).optional(),
  effort: s.string().min(1).max(100).optional(),
});

const roleSchema = s.object({
  id: idField,
  goalId: idField,
  key: s.string().min(1).max(200),
  title: s.string().min(1).max(200),
  memberId: idField.optional(),
  executionThreadId: idField.optional(),
  execution: executionSchema.optional(),
  createdAt: s.string(),
  updatedAt: s.string(),
});

const goalSchema = s.object({
  id: idField,
  instanceId: idField,
  leadThreadId: idField,
  goalKey: s.string().min(1).max(200),
  title: s.string().min(1).max(500),
  executionWorkspaceId: idField,
  roles: s.array(roleSchema).max(MAX_TEAM_ROLES),
  createdAt: s.string(),
  updatedAt: s.string(),
});

const roleInputSchema = s.object({
  key: s.string().min(1).max(200),
  title: s.string().min(1).max(200).optional(),
  memberId: idField.optional(),
  agent: s.string().min(1).max(200).optional(),
  model: s.string().min(1).max(200).optional(),
  effort: s.string().min(1).max(100).optional(),
});

const ensureRpc = defineRpc(
  "plugin.team.goal.ensure",
  "team",
  s.object({
    instanceId: idField,
    leadThreadId: idField,
    goalKey: s.string().min(1).max(200),
    title: s.string().min(1).max(500).optional(),
    /** Explicit public project for a private Bot Lead; omitted means inherit the Lead workspace. */
    workspaceId: idField.optional(),
    roles: s.array(roleInputSchema).max(MAX_TEAM_ROLES).optional(),
  }),
  s.object({ goal: goalSchema, created: s.boolean() }),
);

const getRpc = defineRpc(
  "plugin.team.goal.get",
  "team",
  s.object({ instanceId: idField, goalId: idField }),
  s.object({ goal: goalSchema }),
);

const listRpc = defineRpc(
  "plugin.team.goal.list",
  "team",
  s.object({
    instanceId: idField,
    leadThreadId: idField.optional(),
    limit: s.number().int().min(1).max(200).optional(),
  }),
  s.object({ goals: s.array(goalSchema).max(200) }),
);

const now = (): string => new Date().toISOString();

function digest(...parts: string[]): string {
  return createHash("sha256").update(parts.join("\u0000")).digest("hex");
}

const goalIdFor = (instanceId: string, leadThreadId: string, goalKey: string): string =>
  `tgoal_${digest("goal", instanceId, leadThreadId, goalKey).slice(0, 24)}`;
const roleIdFor = (goalId: string, key: string): string =>
  `trole_${digest("role", goalId, key).slice(0, 24)}`;
const executionThreadIdFor = (roleId: string): string =>
  `th_team_${digest("thread", roleId).slice(0, 24)}`;

function executionOf(input: TeamRoleInput): TeamRole["execution"] {
  const execution = {
    ...(input.agent ? { agent: input.agent } : {}),
    ...(input.model ? { model: input.model } : {}),
    ...(input.effort ? { effort: input.effort } : {}),
  };
  return Object.keys(execution).length > 0 ? execution : undefined;
}

export const teamPlugin: KernelPlugin<TeamPluginOptions> = (ctx, options) => {
  const db = ctx.db as unknown as DbService;
  const threads = (ctx.threads as unknown as { core: ThreadService }).core;
  const local = (): string => options.getInstanceId?.() ?? options.instanceId ?? "local";
  if (!ctx.storage) throw new RpcError("plugin-storage-unavailable", "team mode requires plugin storage");
  const store = new TeamStore(ctx.storage.openSqlite("team"));

  const readLeadThread = (instanceId: string, threadId: string): Thread => {
    assertLocalInstance(instanceId, local());
    const row = db.transaction((session) => session.get<ThreadRow>(
      "SELECT * FROM threads WHERE id = ?", [threadId],
    ), "deferred");
    if (!row) throw new RpcError("not-found", `lead thread not found: ${threadId}`);
    const thread = toThread(row);
    const policyInstance = typeof thread.policy.instanceId === "string" ? thread.policy.instanceId : undefined;
    if (policyInstance && policyInstance !== "local" && policyInstance !== instanceId) {
      throw new RpcError("not-found", `lead thread not found: ${threadId}`);
    }
    if (thread.archived || thread.policy.status === "deleting") {
      throw new RpcError("thread-unavailable", `lead thread is not usable: ${threadId}`);
    }
    return thread;
  };

  const withExecutionWorkspace = (goal: TeamGoal): TeamGoal => {
    if (goal.executionWorkspaceId) return goal;
    const lead = readLeadThread(goal.instanceId, goal.leadThreadId);
    const timestamp = now();
    store.setExecutionWorkspace(goal.id, lead.workspaceId, timestamp);
    return { ...goal, executionWorkspaceId: lead.workspaceId, updatedAt: timestamp };
  };

  const requireGoal = (instanceId: string, goalId: string): TeamGoal => {
    assertLocalInstance(instanceId, local());
    const goal = store.get(instanceId, goalId);
    if (!goal) throw new RpcError("not-found", `team goal not found: ${goalId}`);
    return withExecutionWorkspace(goal);
  };

  const assertProjectWorkspace = (workspaceId: string): void => {
    try {
      threads.assertThreadCreatable({ kind: "session", workspaceId });
    } catch (error) {
      const code = (error as { code?: unknown }).code;
      if (typeof code === "string") throw error;
      const message = error instanceof Error ? error.message : String(error);
      if (message.startsWith("workspace not found")) {
        throw new RpcError("workspace-not-found", message);
      }
      throw error;
    }
  };

  const assertMember = (leadThreadId: string, memberId: string): void => {
    const member = db.transaction((session) => session.get<{
      id: string;
      role: string;
      enabled: number;
    }>("SELECT id, role, enabled FROM members WHERE id = ? AND thread_id = ?", [memberId, leadThreadId]), "deferred");
    if (!member || member.enabled !== 1 || member.role === "observer") {
      throw new RpcError(
        "member-not-qualified",
        `member ${memberId} is not an enabled participant of lead thread ${leadThreadId}`,
      );
    }
  };

  const threadExists = (threadId: string): boolean => {
    const row = db.transaction((session) => session.get<{ id: string }>(
      "SELECT id FROM threads WHERE id = ?", [threadId],
    ), "deferred");
    return Boolean(row);
  };

  /**
   * Auto-filled roles get one internal execution session each. The session is
   * deliberately inert: no turn is dispatched here, so this slice only records
   * the team and its division. Later dispatch binds a target and sends a turn
   * through the existing authorized runtime path using this thread id.
   */
  const ensureExecutionThread = (goal: TeamGoal, role: TeamRole, lead: Thread): TeamRole => {
    if (role.memberId || role.executionThreadId) return role;
    const threadId = executionThreadIdFor(role.id);
    if (!threadExists(threadId)) {
      threads.createThread({
        id: threadId,
        kind: "session",
        usage: TEAM_INTERNAL_USAGE,
        title: role.title.slice(0, 500),
        workspaceId: goal.executionWorkspaceId,
        policy: {
          instanceId: local(),
          settings: { teamGoalId: goal.id, teamRoleKey: role.key },
        },
        ...(lead.executionInstanceId ? { executionInstanceId: lead.executionInstanceId } : {}),
      });
    }
    const timestamp = now();
    store.setExecutionThread(goal.id, role.id, threadId, timestamp);
    return { ...role, executionThreadId: threadId, updatedAt: timestamp };
  };

  const redrawExecutionThreads = (goal: TeamGoal): TeamGoal => {
    const lead = readLeadThread(goal.instanceId, goal.leadThreadId);
    const roles = goal.roles.map((role) => ensureExecutionThread(goal, role, lead));
    return { ...goal, roles: store.get(goal.instanceId, goal.id)?.roles ?? roles };
  };

  ctx.rpc.register(ensureRpc, async (input) => {
    assertLocalInstance(input.instanceId, local());
    const instanceId = local();
    const lead = readLeadThread(instanceId, input.leadThreadId);

    const existing = store.find(instanceId, lead.id, input.goalKey);
    if (existing) {
      const goal = withExecutionWorkspace(existing);
      if (input.workspaceId !== undefined && input.workspaceId !== goal.executionWorkspaceId) {
        throw new RpcError(
          "goal-project-conflict",
          `goal ${goal.id} is bound to workspace ${goal.executionWorkspaceId}`,
        );
      }
      return { goal: redrawExecutionThreads(goal), created: false };
    }

    const seen = new Set<string>();
    const specs = input.roles ?? [];
    for (const spec of specs) {
      if (seen.has(spec.key)) throw new RpcError("duplicate-role-key", `duplicate role key: ${spec.key}`);
      seen.add(spec.key);
      if (spec.memberId) assertMember(lead.id, spec.memberId);
    }

    // An explicit project must exist and be usable by a normal session under the
    // original permission rules; otherwise inherit the Lead's own workspace.
    const executionWorkspaceId = input.workspaceId ?? lead.workspaceId;
    if (input.workspaceId !== undefined) {
      assertProjectWorkspace(input.workspaceId);
    }
    // Fail before any team record exists when an auto-filled role cannot get an
    // execution session in the execution project. All auto roles share one
    // workspace, so the session preflight runs once.
    if (specs.some((spec) => !spec.memberId)) {
      threads.assertThreadCreatable({ kind: "session", workspaceId: executionWorkspaceId });
    }

    const goalId = goalIdFor(instanceId, lead.id, input.goalKey);
    const timestamp = now();
    const roles: TeamRole[] = specs.map((spec) => {
      const execution = executionOf(spec);
      return {
        id: roleIdFor(goalId, spec.key),
        goalId,
        key: spec.key,
        title: spec.title ?? spec.key,
        ...(spec.memberId ? { memberId: spec.memberId } : {}),
        ...(execution ? { execution } : {}),
        createdAt: timestamp,
        updatedAt: timestamp,
      };
    });

    let inserted: TeamGoal;
    try {
      inserted = store.insert({
        goal: {
          id: goalId,
          instanceId,
          leadThreadId: lead.id,
          goalKey: input.goalKey,
          title: input.title ?? input.goalKey,
          executionWorkspaceId,
          createdAt: timestamp,
          updatedAt: timestamp,
        },
        roles,
      });
    } catch (error) {
      const raced = store.find(instanceId, lead.id, input.goalKey);
      if (!raced) throw error;
      const goal = withExecutionWorkspace(raced);
      if (input.workspaceId !== undefined && input.workspaceId !== goal.executionWorkspaceId) {
        throw new RpcError(
          "goal-project-conflict",
          `goal ${goal.id} is bound to workspace ${goal.executionWorkspaceId}`,
        );
      }
      return { goal: redrawExecutionThreads(goal), created: false };
    }
    try {
      return { goal: redrawExecutionThreads(inserted), created: true };
    } catch (error) {
      // Never leave a visible goal whose roles have no execution session.
      store.delete(goalId);
      throw error;
    }
  });

  ctx.rpc.register(getRpc, async (input) => ({ goal: requireGoal(input.instanceId, input.goalId) }));

  ctx.rpc.register(listRpc, async (input) => {
    assertLocalInstance(input.instanceId, local());
    return {
      goals: store.list(local(), input.leadThreadId, input.limit ?? 50).map(withExecutionWorkspace),
    };
  });
};

teamPlugin.inject = ["rpc", "db", "threads"];
