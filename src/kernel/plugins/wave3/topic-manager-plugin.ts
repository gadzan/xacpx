import { existsSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { join } from "node:path";

import { RpcError, defineRpc, s } from "@ganglion/xacpx-relay-protocol";

import type { DbService } from "../../../threads/db.js";
import { interactionEvents, recordValue, workspace } from "../../../threads/plugin/store.js";
import type { Thread } from "../../../threads/types.js";
import type { ThreadRow } from "../../../threads/rows.js";
import type { Context } from "../../context.js";
import { assertLocalInstance, type KernelPlugin } from "../shared.js";
import type { SettingsStore } from "../settings-plugin.js";
import {
  activeTurnCount, childTopicCount, dbOf, instanceOf, pluginStorageDir, requireKind, requireThread,
  type Wave3PluginOptions,
} from "./shared.js";
import { createTopicAutoTitle, type TopicAutoTitleOptions } from "./topic-auto-title.js";

export interface TopicManagerPluginOptions extends Wave3PluginOptions {
  /** Settings store backing the shared lightweight direct-model config. */
  store?: SettingsStore;
  /** TOPIC-004 auto-title seams (timeouts, transport, config resolution). */
  autoTitle?: TopicAutoTitleOptions;
}

const topicItem = s.object({
  threadId: s.string().min(1).max(200),
  title: s.string().max(500),
  archived: s.boolean(),
  workspaceId: s.string().min(1).max(200),
  activeTurnCount: s.number().int().min(0),
  pendingApprovals: s.number().int().min(0),
  lastActiveAt: s.string().min(1).max(64),
  latestTurnState: s.string().max(40).optional(),
  revision: s.number().int().min(0).optional(),
  autoTitlePending: s.boolean().optional(),
  autoTitleUntitled: s.boolean().optional(),
});

const listRpc = defineRpc(
  "plugin.topics.list",
  "topics",
  s.object({
    instanceId: s.string().min(1).max(200),
    parentThreadId: s.string().min(1).max(200),
    includeArchived: s.boolean().optional(),
  }),
  s.object({ topics: s.array(topicItem).max(200) }),
);

const impactRpc = defineRpc(
  "plugin.topics.impact",
  "topics",
  s.object({
    instanceId: s.string().min(1).max(200),
    threadId: s.string().min(1).max(200),
    action: s.enum("clear", "delete"),
  }),
  s.object({
    activeTurnCount: s.number().int().min(0),
    eventCount: s.number().int().min(0),
    messageCount: s.number().int().min(0),
    childTopicCount: s.number().int().min(0),
    attachmentCount: s.number().int().min(0),
    worktree: s.object({
      bound: s.boolean(),
      path: s.string().max(4_096).optional(),
      exists: s.boolean(),
      workspaceKind: s.string().max(40).optional(),
    }),
  }),
);

const deleteRpc = defineRpc(
  "plugin.topics.delete",
  "topics",
  s.object({
    instanceId: s.string().min(1).max(200),
    threadId: s.string().min(1).max(200),
  }),
  s.object({
    deleted: s.boolean(),
    cancelledTurns: s.number().int().min(0),
  }),
);

function pendingApprovalCounts(db: DbService, instanceId: string): Map<string, number> {
  const counts = new Map<string, number>();
  for (const interaction of db.transaction((session) => interactionEvents(session, instanceId), "deferred")) {
    if (interaction.status !== "open") continue;
    counts.set(interaction.threadId, (counts.get(interaction.threadId) ?? 0) + 1);
  }
  return counts;
}

async function attachmentCount(options: TopicManagerPluginOptions, threadId: string): Promise<number> {
  const root = join(pluginStorageDir(options, "plugin-files"), "threads", threadId);
  try {
    return (await readdir(root)).filter((entry) => entry.endsWith(".json")).length;
  } catch {
    return 0;
  }
}

export const topicManagerPlugin: KernelPlugin<TopicManagerPluginOptions> = (ctx, options) => {
  const db = dbOf(ctx);
  const local = () => instanceOf(ctx, options);
  const requireThreadFor = (instanceId: string, threadId: string, kind?: "topic"): Thread => {
    assertLocalInstance(instanceId, local());
    const thread = requireThread(db, instanceId, threadId, local());
    if (kind) requireKind(thread, kind);
    return thread;
  };

  ctx.rpc.register(listRpc, async (input) => {
    assertLocalInstance(input.instanceId, local());
    const parent = requireThread(db, input.instanceId, input.parentThreadId, local());
    if (parent.kind !== "direct" && parent.kind !== "group") {
      throw new RpcError("conflict", "topics belong to a bot or group parent");
    }
    const rows = db.transaction((session) => session.all<ThreadRow & {
      active_turn_count: number;
      latest_turn_state: string | null;
    }>(
      `SELECT t.*, COALESCE(active.count, 0) AS active_turn_count, latest.status AS latest_turn_state
       FROM threads t
       LEFT JOIN (
         SELECT thread_id, COUNT(*) AS count FROM turns
         WHERE status NOT IN ('completed', 'failed', 'cancelled', 'indeterminate')
         GROUP BY thread_id
       ) active ON active.thread_id = t.id
       LEFT JOIN (
         SELECT u.thread_id, u.status FROM turns u
         WHERE u.id = (SELECT u2.id FROM turns u2 WHERE u2.thread_id = u.thread_id ORDER BY u2.created_at DESC, u2.id DESC LIMIT 1)
       ) latest ON latest.thread_id = t.id
       WHERE t.parent_thread_id = ? AND t.kind = 'topic'${input.includeArchived ? "" : " AND t.archived = 0"}
       ORDER BY t.updated_at DESC, t.id DESC LIMIT 200`,
      [parent.id],
    ), "deferred");
    const approvals = pendingApprovalCounts(db, input.instanceId);
    return {
      topics: rows.map((row) => {
        const autoTitle = recordValue(recordValue(JSON.parse(row.policy_json) as unknown).autoTitle);
        return {
          threadId: row.id,
          title: row.title,
          archived: row.archived === 1,
          workspaceId: row.workspace_id,
          activeTurnCount: row.active_turn_count,
          pendingApprovals: approvals.get(row.id) ?? 0,
          lastActiveAt: row.updated_at,
          ...(row.latest_turn_state ? { latestTurnState: row.latest_turn_state } : {}),
          revision: row.revision,
          autoTitlePending: autoTitle.pending === true,
          autoTitleUntitled: autoTitle.untitled === true,
        };
      }),
    };
  });

  ctx.rpc.register(impactRpc, async (input) => {
    const thread = requireThreadFor(input.instanceId, input.threadId);
    if (thread.kind !== "topic") throw new RpcError("conflict", "impact is only available for a topic");
    const counts = db.transaction((session) => ({
      events: session.get<{ count: number }>("SELECT COUNT(*) AS count FROM events WHERE thread_id = ?", [thread.id])?.count ?? 0,
      messages: session.get<{ count: number }>("SELECT COUNT(*) AS count FROM events WHERE thread_id = ? AND kind = 'message'", [thread.id])?.count ?? 0,
    }), "deferred");
    const bound = recordValue(thread.policy.worktree);
    const boundPath = typeof bound.path === "string" ? bound.path : undefined;
    const currentWorkspace = db.transaction((session) => workspace(session, thread.workspaceId), "deferred");
    return {
      activeTurnCount: activeTurnCount(db, thread.id),
      eventCount: counts.events,
      messageCount: counts.messages,
      childTopicCount: childTopicCount(db, thread.id),
      attachmentCount: await attachmentCount(options, thread.id),
      worktree: {
        bound: boundPath !== undefined,
        ...(boundPath ? { path: boundPath } : {}),
        exists: boundPath ? existsSync(boundPath) : false,
        ...(currentWorkspace ? { workspaceKind: currentWorkspace.kind } : {}),
      },
    };
  });

  ctx.rpc.register(deleteRpc, async (input) => {
    const thread = requireThreadFor(input.instanceId, input.threadId, "topic");
    const active = db.transaction((session) => session.all<{ id: string }>(
      `SELECT id FROM turns WHERE thread_id = ?
       AND status NOT IN ('completed', 'failed', 'cancelled', 'indeterminate') ORDER BY created_at, id`,
      [thread.id],
    ), "deferred");
    for (const row of active) {
      await ctx.rpc.dispatch("turns.cancel", { instanceId: input.instanceId, threadId: thread.id, runId: row.id });
    }
    const bound = recordValue(thread.policy.worktree);
    if (typeof bound.path === "string") {
      await ctx.rpc.dispatch("plugin.worktree.cleanup", { instanceId: input.instanceId, threadId: thread.id });
    }
    await ctx.rpc.dispatch("threads.delete", { instanceId: input.instanceId, threadId: thread.id, mode: "delete" });
    return { deleted: true, cancelledTurns: active.length };
  });

  const autoTitle = createTopicAutoTitle({
    ctx,
    db,
    instanceId: local,
    ...(options.store ? { store: options.store } : {}),
    ...(options.autoTitle ? { options: options.autoTitle } : {}),
  });
  ctx.on("thread/after-turn", (event) => {
    autoTitle.onAfterTurn(event);
  });
  ctx.effect(() => () => {
    autoTitle.dispose();
  });
};

topicManagerPlugin.inject = ["rpc", "db"];
