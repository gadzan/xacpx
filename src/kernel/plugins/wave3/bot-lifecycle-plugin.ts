import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { lstat, mkdir, realpath, rm } from "node:fs/promises";
import { join, relative, resolve, isAbsolute } from "node:path";

import { RpcError, defineRpc, s, type JsonValue } from "@ganglion/xacpx-relay-protocol";

import { getAgentTemplate } from "../../../config/agent-templates.js";
import type { DbService, DbSession } from "../../../threads/db.js";
import { appendEvent, workspace } from "../../../threads/plugin/store.js";
import type { Thread } from "../../../threads/types.js";
import type { Context } from "../../context.js";
import type { KernelExtensionRegistry } from "../../extensions.js";
import { assertLocalInstance, type KernelPlugin } from "../shared.js";
import {
  activeTurnCount, childTopicCount, dbOf, instanceOf, pluginStorageDir, recordValue,
  requireKind, requireThread, SAFE_SEGMENT, settingsOf, type Wave3PluginOptions,
} from "./shared.js";

export interface BotLifecyclePluginOptions extends Wave3PluginOptions {}

const botSummary = s.object({
  threadId: s.string().min(1).max(200),
  profileId: s.string().min(1).max(200),
  name: s.string().min(1).max(500),
  agent: s.string().min(1).max(200),
  model: s.string().max(200).optional(),
  effort: s.string().max(200).optional(),
  persona: s.string().max(20_000).optional(),
  instructions: s.string().max(50_000).optional(),
  avatar: s.json().optional(),
  starterPrompts: s.array(s.string().max(500)).max(20).optional(),
  disabled: s.boolean(),
  workspaceId: s.string().min(1).max(200),
  workspaceName: s.string().min(1).max(500),
  workspacePath: s.string().min(1).max(4_096),
  revision: s.number().int().min(1),
});

const updateRpc = defineRpc(
  "plugin.bots.update",
  "bots",
  s.object({
    instanceId: s.string().min(1).max(200),
    threadId: s.string().min(1).max(200),
    name: s.string().min(1).max(200).optional(),
    avatar: s.json().optional(),
    persona: s.string().max(20_000).optional(),
    instructions: s.string().max(50_000).optional(),
    agent: s.string().min(1).max(200).optional(),
    model: s.string().max(200).optional(),
    effort: s.string().max(200).optional(),
    starterPrompts: s.array(s.string().max(500)).max(20).optional(),
  }),
  s.object({ bot: botSummary }),
);

const disabledRpc = defineRpc(
  "plugin.bots.setDisabled",
  "bots",
  s.object({
    instanceId: s.string().min(1).max(200),
    threadId: s.string().min(1).max(200),
    disabled: s.boolean(),
  }),
  s.object({ bot: botSummary }),
);

const allocateRpc = defineRpc(
  "plugin.bots.allocateWorkspace",
  "bots",
  s.object({
    instanceId: s.string().min(1).max(200),
    threadId: s.string().min(1).max(200),
  }),
  s.object({
    workspace: s.object({
      id: s.string().min(1).max(200),
      name: s.string().min(1).max(200),
      cwd: s.string().min(1).max(4_096),
    }),
    bot: botSummary,
  }),
);

const impactRpc = defineRpc(
  "plugin.bots.removeImpact",
  "bots",
  s.object({
    instanceId: s.string().min(1).max(200),
    threadId: s.string().min(1).max(200),
  }),
  s.object({
    topicCount: s.number().int().min(0),
    groups: s.array(s.object({ threadId: s.string().min(1).max(200), title: s.string().max(500) })).max(200),
    activeTurnCount: s.number().int().min(0),
    workspace: s.object({
      workspaceId: s.string().min(1).max(200),
      name: s.string().min(1).max(200),
      path: s.string().min(1).max(4_096),
      exists: s.boolean(),
      managed: s.boolean(),
      occupiedByThreads: s.number().int().min(0),
    }).optional(),
  }),
);

const removeRpc = defineRpc(
  "plugin.bots.remove",
  "bots",
  s.object({
    instanceId: s.string().min(1).max(200),
    threadId: s.string().min(1).max(200),
    topics: s.enum("keep", "archive", "delete").optional(),
    detachGroups: s.boolean().optional(),
    deleteWorkspace: s.boolean().optional(),
  }),
  s.object({
    removed: s.boolean(),
    archived: s.boolean(),
    topicsArchived: s.number().int().min(0),
    topicsDeleted: s.number().int().min(0),
    groupsDetached: s.number().int().min(0),
    workspaceDeleted: s.boolean(),
    warnings: s.array(s.string().max(500)).max(20),
  }),
);

interface LeadRow {
  member_id: string;
  profile_id: string;
  name: string;
  agent: string;
  driver: string;
  model: string | null;
  effort: string | null;
  persona: string | null;
  instructions: string | null;
  avatar: string | null;
}

function leadRowIn(session: DbSession, threadId: string): LeadRow | undefined {
  return session.get<LeadRow>(
    `SELECT m.id AS member_id, p.id AS profile_id, p.name, p.agent, p.driver, p.model, p.effort,
            p.persona, p.instructions, p.avatar
     FROM members m JOIN profiles p ON p.id = m.profile_id
     WHERE m.thread_id = ? AND m.role = 'lead' AND m.enabled = 1
     ORDER BY m.id LIMIT 1`,
    [threadId],
  );
}

function leadRow(db: DbService, threadId: string): LeadRow | undefined {
  return db.transaction((session) => leadRowIn(session, threadId), "deferred");
}

function botDisabled(db: DbService, threadId: string): boolean {
  const row = db.transaction((session) => session.get<{ policy_json: string }>(
    "SELECT policy_json FROM threads WHERE id = ?", [threadId],
  ), "deferred");
  if (!row) return false;
  try { return recordValue(recordValue(JSON.parse(row.policy_json)).settings).botDisabled === true; } catch { return false; }
}

function profileBotDisabled(db: DbService, profileId: string): boolean {
  const rows = db.transaction((session) => session.all<{ policy_json: string }>(
    `SELECT t.policy_json FROM threads t JOIN members m ON m.thread_id = t.id
     WHERE t.kind = 'direct' AND m.profile_id = ? AND m.enabled = 1`,
    [profileId],
  ), "deferred");
  if (rows.length === 0) return false;
  return rows.every((row) => {
    try { return recordValue(recordValue(JSON.parse(row.policy_json)).settings).botDisabled === true; } catch { return false; }
  });
}

function topicParentId(db: DbService, threadId: string): string | undefined {
  return db.transaction((session) => session.get<{ parent_thread_id: string | null }>(
    "SELECT parent_thread_id FROM threads WHERE id = ?", [threadId],
  ), "deferred")?.parent_thread_id ?? undefined;
}

function parseAvatar(raw: string | null): JsonValue | undefined {
  if (raw === null) return undefined;
  try { return JSON.parse(raw) as JsonValue; } catch { return undefined; }
}

function workspaceOf(db: DbService, workspaceId: string) {
  return db.transaction((session) => workspace(session, workspaceId), "deferred");
}

function botSummaryOf(db: DbService, thread: Thread) {
  const lead = leadRow(db, thread.id);
  if (!lead) throw new RpcError("bot-unavailable", "bot has no lead profile");
  const settings = settingsOf(thread);
  const currentWorkspace = workspaceOf(db, thread.workspaceId);
  const starterPrompts = Array.isArray(settings.starterPrompts)
    ? settings.starterPrompts.filter((entry): entry is string => typeof entry === "string")
    : undefined;
  const avatar = settings.avatar !== undefined ? settings.avatar as JsonValue : parseAvatar(lead.avatar);
  return {
    threadId: thread.id,
    profileId: lead.profile_id,
    name: thread.title,
    agent: lead.agent,
    ...(lead.model ? { model: lead.model } : {}),
    ...(lead.effort ? { effort: lead.effort } : {}),
    ...(lead.persona ? { persona: lead.persona } : {}),
    ...(lead.instructions ? { instructions: lead.instructions } : {}),
    ...(avatar !== undefined ? { avatar } : {}),
    ...(starterPrompts && starterPrompts.length > 0 ? { starterPrompts } : {}),
    disabled: settings.botDisabled === true,
    workspaceId: thread.workspaceId,
    workspaceName: currentWorkspace?.name ?? thread.workspaceId,
    workspacePath: currentWorkspace?.path ?? process.cwd(),
    revision: thread.revision,
  };
}

function managedWorkspaceRoot(options: BotLifecyclePluginOptions): string {
  return join(pluginStorageDir(options, "plugin-bot-lifecycle"), "workspaces");
}

function safeBotSegment(threadId: string): string {
  const value = threadId.replace(/[^A-Za-z0-9_-]/g, "-").replace(/^-+/, "").slice(0, 160);
  return value || `bot-${randomUUID()}`;
}

function inside(root: string, path: string): boolean {
  const rel = relative(resolve(root), resolve(path));
  return rel !== "" && !rel.startsWith("..") && !isAbsolute(rel);
}

function samePath(left: string, right: string): boolean {
  const a = resolve(left);
  const b = resolve(right);
  return process.platform === "win32" || process.platform === "darwin" ? a.toLowerCase() === b.toLowerCase() : a === b;
}

async function canonicalDirectory(path: string): Promise<string> {
  const stats = await lstat(path).catch(() => undefined);
  if (!stats || !stats.isDirectory() || stats.isSymbolicLink()) throw new RpcError("unsafe-workspace", "bot workspace path is not a plain directory");
  return await realpath(path);
}

async function allocateWorkspace(
  db: DbService,
  options: BotLifecyclePluginOptions,
  thread: Thread,
  instanceId: string,
): Promise<{ id: string; name: string; cwd: string }> {
  const root = managedWorkspaceRoot(options);
  await mkdir(root, { recursive: true, mode: 0o700 });
  const canonicalRoot = await canonicalDirectory(root);
  const segment = safeBotSegment(thread.id);
  if (!SAFE_SEGMENT.test(segment)) throw new RpcError("unsafe-workspace", "bot workspace segment is unsafe");
  const path = join(canonicalRoot, segment);
  await mkdir(path, { recursive: true, mode: 0o700 }).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "EEXIST") throw error;
  });
  const canonicalPath = await canonicalDirectory(path);
  if (!inside(canonicalRoot, canonicalPath)) throw new RpcError("unsafe-workspace", "bot workspace escapes the managed root");
  const name = `bot-${segment}`.slice(0, 200);
  const stored = recordValue(settingsOf(thread).botWorkspace);
  const storedId = typeof stored.workspaceId === "string" ? stored.workspaceId : undefined;
  const storedPath = typeof stored.path === "string" ? stored.path : undefined;
  const workspaceId = stored.managed === true
    && storedId !== undefined
    && storedPath !== undefined
    && inside(canonicalRoot, storedPath)
    && samePath(storedPath, canonicalPath)
    ? storedId
    : name;
  const timestamp = new Date().toISOString();
  return db.transaction((session) => {
    const rows = session.all<{ id: string; path: string }>(
      "SELECT id, path FROM workspaces WHERE id = ? OR name = ?",
      [workspaceId, workspaceId],
    );
    const conflicting = rows.find((row) => !samePath(row.path, canonicalPath));
    if (conflicting) {
      throw new RpcError("workspace-conflict", `workspace ${conflicting.id} already points at another directory`);
    }
    const existing = rows[0];
    if (existing) {
      session.run(
        `UPDATE workspaces SET name = ?, path = ?, kind = 'dedicated', execution_instance_id = ?, updated_at = ?
         WHERE id = ?`,
        [name, canonicalPath, instanceId, timestamp, existing.id],
      );
      return { id: existing.id, name, cwd: canonicalPath };
    }
    session.run(
      `INSERT INTO workspaces (id, name, path, kind, execution_instance_id, created_at, updated_at)
       VALUES (?, ?, ?, 'dedicated', ?, ?, ?)`,
      [workspaceId, name, canonicalPath, instanceId, timestamp, timestamp],
    );
    return { id: workspaceId, name, cwd: canonicalPath };
  }, "immediate");
}

function deleteDedicatedWorkspaceRecord(db: DbService, workspaceId: string): void {
  db.transaction((session) => {
    const profiles = session.all<{ id: string }>("SELECT id FROM profiles WHERE workspace_id = ?", [workspaceId]);
    for (const profile of profiles) {
      const fallback = session.get<{ workspace_id: string }>(
        `SELECT t.workspace_id FROM members m JOIN threads t ON t.id = m.thread_id
         WHERE m.profile_id = ? ORDER BY m.id LIMIT 1`,
        [profile.id],
      );
      if (fallback) {
        if (fallback.workspace_id === workspaceId) throw new Error("dedicated workspace is still referenced by a thread");
        session.run("UPDATE profiles SET workspace_id = ? WHERE id = ?", [fallback.workspace_id, profile.id]);
      } else {
        session.run("DELETE FROM profiles WHERE id = ?", [profile.id]);
      }
    }
    session.run("DELETE FROM workspaces WHERE id = ?", [workspaceId]);
  }, "immediate");
}

function updateThreadSettings(
  db: DbService,
  thread: Thread,
  mutate: (settings: Record<string, unknown>) => Record<string, unknown>,
  title = thread.title,
): Thread {
  const settings = mutate({ ...settingsOf(thread) });
  return db.transaction((session) => {
    const changed = session.run(
      `UPDATE threads SET title = ?, policy_json = ?, revision = revision + 1, updated_at = ?
       WHERE id = ? AND revision = ?`,
      [title, JSON.stringify({ ...thread.policy, settings }), new Date().toISOString(), thread.id, thread.revision],
    );
    if (Number(changed.changes) !== 1) throw new RpcError("revision-conflict", "thread revision changed");
    return {
      ...thread, title, policy: { ...thread.policy, settings }, revision: thread.revision + 1, updatedAt: new Date().toISOString(),
    };
  }, "immediate");
}

export const botLifecyclePlugin: KernelPlugin<BotLifecyclePluginOptions> = (ctx, options) => {
  const db = dbOf(ctx);
  const local = () => instanceOf(ctx, options);
  const requireBot = (instanceId: string, threadId: string): Thread => {
    assertLocalInstance(instanceId, local());
    const thread = requireThread(db, instanceId, threadId, local());
    requireKind(thread, "direct");
    return thread;
  };
  const extensions = ctx.get("kernelExtensions", false) as KernelExtensionRegistry | undefined;
  if (extensions) {
    ctx.effect(() => extensions.registerThreadDispatchGuard({
      id: "core:bot-lifecycle-disabled",
      priority: 100,
      validate(input) {
        if (input.kind === "direct" && recordValue(input.policy.settings).botDisabled === true) {
          throw new RpcError("bot-disabled", "bot is disabled; restore it before sending a new turn");
        }
        if (input.kind === "topic") {
          const parentId = topicParentId(db, input.threadId);
          if (parentId && botDisabled(db, parentId)) {
            throw new RpcError("bot-disabled", "the parent bot is disabled; restore it before sending a new turn");
          }
        }
      },
      validateMember(input) {
        if (input.kind === "direct") {
          if (botDisabled(db, input.threadId)) throw new RpcError("bot-disabled", "bot is disabled");
          return;
        }
        if (input.kind === "topic" && input.parentThreadId && botDisabled(db, input.parentThreadId)) {
          throw new RpcError("bot-disabled", "the parent bot is disabled");
        }
        if (profileBotDisabled(db, input.profileId)) {
          throw new RpcError("bot-disabled", "the bot for this group member is disabled");
        }
      },
    }), "bot-lifecycle-dispatch-guard");
  }

  ctx.rpc.register(updateRpc, async (input) => {
    let thread = requireBot(input.instanceId, input.threadId);
    if (input.name === undefined && input.avatar === undefined && input.persona === undefined && input.instructions === undefined
      && input.agent === undefined && input.model === undefined && input.effort === undefined && input.starterPrompts === undefined) {
      throw new RpcError("invalid-bot", "bot update is empty");
    }
    const profileFields = input.agent !== undefined || input.model !== undefined || input.effort !== undefined
      || input.persona !== undefined || input.instructions !== undefined || input.name !== undefined;
    const settings = { ...settingsOf(thread) };
    if (input.avatar !== undefined) settings.avatar = input.avatar;
    if (input.starterPrompts !== undefined) settings.starterPrompts = input.starterPrompts;
    const settingsChanged = input.name !== undefined || input.avatar !== undefined || input.starterPrompts !== undefined;
    const timestamp = new Date().toISOString();
    thread = db.transaction((session) => {
      const lead = leadRowIn(session, thread.id);
      if (!lead) throw new RpcError("bot-unavailable", "bot has no lead profile");
      if (profileFields) {
        const shared = (session.get<{ count: number }>(
          "SELECT COUNT(DISTINCT thread_id) AS count FROM members WHERE profile_id = ?", [lead.profile_id],
        )?.count ?? 0) > 1;
        let profileId = lead.profile_id;
        if (shared) {
          profileId = `pf_${randomUUID()}`;
          session.run(`INSERT INTO profiles(id, name, agent, driver, model, effort, persona, instructions, avatar,
            workspace_id, created_at, updated_at)
            SELECT ?, name, agent, driver, model, effort, persona, instructions, avatar, workspace_id, created_at, updated_at
            FROM profiles WHERE id = ?`, [profileId, lead.profile_id]);
          session.run("UPDATE members SET profile_id = ? WHERE id = ?", [profileId, lead.member_id]);
        }
        const driver = input.agent !== undefined ? getAgentTemplate(input.agent)?.driver ?? lead.driver : lead.driver;
        session.run(`UPDATE profiles SET name = ?, agent = ?, driver = ?, model = ?, effort = ?, persona = ?,
          instructions = ?, updated_at = ? WHERE id = ?`, [
          input.name ?? lead.name,
          input.agent ?? lead.agent,
          driver,
          input.model !== undefined ? input.model : lead.model,
          input.effort !== undefined ? input.effort : lead.effort,
          input.persona !== undefined ? input.persona : lead.persona,
          input.instructions !== undefined ? input.instructions : lead.instructions,
          timestamp,
          profileId,
        ]);
      }
      let updated = thread;
      if (settingsChanged) {
        const changed = session.run(
          `UPDATE threads SET title = ?, policy_json = ?, revision = revision + 1, updated_at = ?
           WHERE id = ? AND revision = ?`,
          [input.name ?? thread.title, JSON.stringify({ ...thread.policy, settings }), timestamp, thread.id, thread.revision],
        );
        if (Number(changed.changes) !== 1) throw new RpcError("revision-conflict", "thread revision changed");
        updated = {
          ...thread, title: input.name ?? thread.title, policy: { ...thread.policy, settings }, revision: thread.revision + 1, updatedAt: timestamp,
        };
      }
      appendEvent(session, thread.id, {
        kind: "bot.updated", actor: "human", payload: { action: "bot.updated" },
      });
      return updated;
    }, "immediate");
    return { bot: botSummaryOf(db, requireThread(db, input.instanceId, thread.id, local())) };
  });

  ctx.rpc.register(disabledRpc, async (input) => {
    let thread = requireBot(input.instanceId, input.threadId);
    thread = updateThreadSettings(db, thread, (settings) => ({ ...settings, botDisabled: input.disabled }));
    appendEvent(db.transaction((session) => session, "deferred"), thread.id, {
      kind: "bot.disabled", actor: "human", payload: { action: "bot.disabled", disabled: input.disabled },
    });
    return { bot: botSummaryOf(db, thread) };
  });

  ctx.rpc.register(allocateRpc, async (input) => {
    const thread = requireBot(input.instanceId, input.threadId);
    const workspace = await allocateWorkspace(db, options, thread, local());
    const settings = {
      ...settingsOf(thread),
      botWorkspace: { workspaceId: workspace.id, name: workspace.name, path: workspace.cwd, managed: true },
    };
    const timestamp = new Date().toISOString();
    const updated = db.transaction((session) => {
      const lead = leadRowIn(session, thread.id);
      if (!lead) throw new RpcError("bot-unavailable", "bot has no lead profile");
      const shared = (session.get<{ count: number }>(
        "SELECT COUNT(DISTINCT thread_id) AS count FROM members WHERE profile_id = ?", [lead.profile_id],
      )?.count ?? 0) > 1;
      let profileId = lead.profile_id;
      if (shared) {
        profileId = `pf_${randomUUID()}`;
        session.run(`INSERT INTO profiles(id, name, agent, driver, model, effort, persona, instructions, avatar,
          workspace_id, created_at, updated_at)
          SELECT ?, name, agent, driver, model, effort, persona, instructions, avatar, workspace_id, created_at, updated_at
          FROM profiles WHERE id = ?`, [profileId, lead.profile_id]);
        session.run("UPDATE members SET profile_id = ? WHERE id = ?", [profileId, lead.member_id]);
      }
      session.run("UPDATE profiles SET workspace_id = ?, updated_at = ? WHERE id = ?", [workspace.id, timestamp, profileId]);
      const changed = session.run(
        `UPDATE threads SET workspace_id = ?, policy_json = ?, revision = revision + 1, updated_at = ?
         WHERE id = ? AND revision = ?`,
        [workspace.id, JSON.stringify({ ...thread.policy, settings }), timestamp, thread.id, thread.revision],
      );
      if (Number(changed.changes) !== 1) throw new RpcError("revision-conflict", "thread revision changed");
      appendEvent(session, thread.id, {
        kind: "bot.workspace", actor: "human",
        payload: { action: "bot.workspace", workspaceId: workspace.id, path: workspace.cwd },
      });
      return {
        ...thread, workspaceId: workspace.id, policy: { ...thread.policy, settings },
        revision: thread.revision + 1, updatedAt: timestamp,
      };
    }, "immediate");
    return { workspace, bot: botSummaryOf(db, updated) };
  });

  ctx.rpc.register(impactRpc, async (input) => {
    const thread = requireBot(input.instanceId, input.threadId);
    const lead = leadRow(db, thread.id);
    const groups = db.transaction((session) => session.all<{ thread_id: string; title: string }>(
      `SELECT DISTINCT t.id AS thread_id, t.title
       FROM threads t JOIN members m ON m.thread_id = t.id
       WHERE t.kind = 'group' AND m.profile_id = ? AND m.enabled = 1
       ORDER BY t.updated_at DESC, t.id`,
      [lead?.profile_id ?? ""],
    ), "deferred");
    const settings = settingsOf(thread);
    const stored = recordValue(settings.botWorkspace);
    const storedWorkspaceId = typeof stored.workspaceId === "string" ? stored.workspaceId : undefined;
    const storedPath = typeof stored.path === "string" ? stored.path : undefined;
    const workspace = storedWorkspaceId && storedPath
      ? {
          workspaceId: storedWorkspaceId,
          name: typeof stored.name === "string" ? stored.name : storedWorkspaceId,
          path: storedPath,
          exists: existsSync(storedPath),
          managed: stored.managed === true && inside(managedWorkspaceRoot(options), storedPath),
          occupiedByThreads: db.transaction((session) => session.get<{ count: number }>(
            "SELECT COUNT(*) AS count FROM threads WHERE workspace_id = ? AND id <> ?", [storedWorkspaceId, thread.id],
          )?.count ?? 0, "deferred"),
        }
      : undefined;
    return {
      topicCount: childTopicCount(db, thread.id),
      groups: groups.map((group) => ({ threadId: group.thread_id, title: group.title })),
      activeTurnCount: activeTurnCount(db, thread.id),
      ...(workspace ? { workspace } : {}),
    };
  });

  ctx.rpc.register(removeRpc, async (input) => {
    let thread = requireBot(input.instanceId, input.threadId);
    if (activeTurnCount(db, thread.id) > 0) throw new RpcError("bot-busy", "stop the bot before removing it");
    const lead = leadRow(db, thread.id);
    const topicAction = input.topics ?? "archive";
    const topics = db.transaction((session) => session.all<{ id: string; archived: number; revision: number }>(
      "SELECT id, archived, revision FROM threads WHERE parent_thread_id = ? AND kind = 'topic' ORDER BY id", [thread.id],
    ), "deferred");
    let topicsArchived = 0;
    let topicsDeleted = 0;
    for (const topic of topics) {
      if (topicAction === "archive" && topic.archived === 0) {
        await ctx.rpc.dispatch("threads.archive", { instanceId: input.instanceId, threadId: topic.id, archived: true, expectedRevision: topic.revision });
        topicsArchived += 1;
      } else if (topicAction === "delete") {
        await ctx.rpc.dispatch("threads.delete", { instanceId: input.instanceId, threadId: topic.id, mode: "delete", expectedRevision: topic.revision });
        topicsDeleted += 1;
      }
    }
    let groupsDetached = 0;
    const warnings: string[] = [];
    if (input.detachGroups && lead) {
      const sharedByOtherBots = db.transaction((session) => session.get<{ count: number }>(
        `SELECT COUNT(DISTINCT m.thread_id) AS count FROM members m JOIN threads t ON t.id = m.thread_id
         WHERE t.kind = 'direct' AND t.id <> ? AND m.profile_id = ?`, [thread.id, lead.profile_id],
      )?.count ?? 0, "deferred");
      if (sharedByOtherBots > 0) {
        warnings.push("Group memberships were kept because another bot shares this profile");
      } else {
        groupsDetached = db.transaction((session) => {
          const groups = session.all<{ thread_id: string }>(
            `SELECT DISTINCT m.thread_id FROM members m JOIN threads t ON t.id = m.thread_id
             WHERE t.kind = 'group' AND m.profile_id = ? AND m.enabled = 1`, [lead.profile_id],
          );
          for (const group of groups) {
            session.run("UPDATE members SET enabled = 0 WHERE thread_id = ? AND profile_id = ?", [group.thread_id, lead.profile_id]);
            appendEvent(session, group.thread_id, {
              kind: "participant.removed", actor: "human", payload: { action: "participant.removed", profileId: lead.profile_id },
            });
          }
          return groups.length;
        }, "immediate");
      }
    }
    const remainingTopics = db.transaction((session) => session.get<{ count: number }>(
      "SELECT COUNT(*) AS count FROM threads WHERE parent_thread_id = ?", [thread.id],
    )?.count ?? 0, "deferred");
    let archived = false;
    let workspaceDeleted = false;
    if (remainingTopics > 0) {
      await ctx.rpc.dispatch("threads.archive", { instanceId: input.instanceId, threadId: thread.id, archived: true, expectedRevision: thread.revision });
      archived = true;
      warnings.push("Bot kept as archived because topics were retained");
    } else {
      await ctx.rpc.dispatch("threads.delete", { instanceId: input.instanceId, threadId: thread.id, mode: "delete", expectedRevision: thread.revision });
    }
    const stored = recordValue(settingsOf(thread).botWorkspace);
    if (input.deleteWorkspace) {
      const storedPath = typeof stored.path === "string" ? stored.path : undefined;
      const storedWorkspaceId = typeof stored.workspaceId === "string" ? stored.workspaceId : undefined;
      if (!stored.managed || !storedPath || !storedWorkspaceId) {
        warnings.push("Dedicated workspace was not managed by this plugin and was kept");
      } else if (!inside(managedWorkspaceRoot(options), storedPath)) {
        warnings.push("Dedicated workspace path is outside the managed root and was kept");
      } else {
        const occupied = db.transaction((session) => session.get<{ count: number }>(
          "SELECT COUNT(*) AS count FROM threads WHERE workspace_id = ?", [storedWorkspaceId],
        )?.count ?? 0, "deferred");
        if (occupied > 0) {
          warnings.push("Dedicated workspace is still used by another thread and was kept");
        } else {
          try {
            const stats = await lstat(storedPath).catch(() => undefined);
            if (!stats || !stats.isDirectory() || stats.isSymbolicLink()) {
              throw new Error("dedicated workspace is not a plain directory");
            }
            const root = await canonicalDirectory(managedWorkspaceRoot(options));
            const target = await realpath(storedPath);
            if (!inside(root, target)) throw new Error("outside the managed root");
            if (!samePath(join(root, safeBotSegment(thread.id)), target)) {
              throw new Error("not the bot's dedicated workspace directory");
            }
            await rm(target, { recursive: true, force: false });
            deleteDedicatedWorkspaceRecord(db, storedWorkspaceId);
            workspaceDeleted = true;
          } catch (error) {
            warnings.push(`Dedicated workspace cleanup failed: ${error instanceof Error ? error.message : String(error)}`);
          }
        }
      }
    }
    return { removed: true, archived, topicsArchived, topicsDeleted, groupsDetached, workspaceDeleted, warnings };
  });
};

botLifecyclePlugin.inject = ["rpc", "db"];
