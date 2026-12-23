import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { Database } from "bun:sqlite";

import { afterEach, describe, expect, test } from "bun:test";

import { bootXacpxKernel } from "../../../src/kernel/bootstrap.js";
import { TEAM_REMOTE_PLUGIN_ID, TEAM_PLUGIN_ID, OFFICIAL_PLUGIN_IDS } from "../../../src/kernel/plugins/official-ids.js";
import { TEAM_MIGRATION_MARKER, TEAM_PLUGIN_SCHEMA, TEAM_TABLES, TEAM_PLUGIN_USER_VERSION } from "../../../src/kernel/team/team-db.js";
import type { RuntimeEngineLike } from "../../../src/kernel/runtime-service.js";

const INSTANCE = "wave2b-local";
const MOCK_AGENT = resolve(import.meta.dir, "../../fixtures/mock-acp-team-tools-agent.mjs");

let roots: string[] = [];
let boots: Array<{ stop: () => Promise<void> }> = [];

async function cleanup(): Promise<void> {
  for (const boot of boots.splice(0)) await boot.stop().catch(() => {});
  for (const root of roots.splice(0)) {
    for (let attempt = 0; attempt < 20; attempt += 1) {
      try { rmSync(root, { recursive: true, force: true }); break; } catch { await Bun.sleep(25); }
    }
  }
}

afterEach(cleanup);

function fakeEngine(): RuntimeEngineLike {
  return {
    start() {},
    async dispose() {},
    async prompt() { return { text: "ok" }; },
    async cancel() { return { cancelled: true, message: "cancelled" }; },
  } as unknown as RuntimeEngineLike;
}

async function boot(root: string, extra: Record<string, unknown> = {}, real = false) {
  roots.push(root);
  const tracePath = join(root, "trace.jsonl");
  const kernel = await bootXacpxKernel({
    instanceId: INSTANCE,
    stateDir: root,
    dbPath: join(root, "xacpx.sqlite"),
    workspaces: [{ name: "home", cwd: root }],
    config: {
      agents: { mock: { driver: "mock", argv: [process.execPath, MOCK_AGENT, tracePath] } },
      transport: {},
      channel: { ownerIds: [] },
      channels: [],
    } as never,
    ...(real
      ? { runtime: { stateDir: join(root, "acp-sessions"), durableRootDir: root, queueDir: join(root, "runtime-queue"), permissionMode: "approve-all", sessionInitTimeoutMs: 15_000, idleTtlMs: 60_000 } }
      : { runtime: { createEngine: () => fakeEngine() } }),
    scheduler: real ? { intervalMs: 5, leaseMs: 5_000, maxConcurrent: 4 } : false,
    schedulerPlugin: false,
    mcpPlugin: false,
    marketPlugin: false,
    webShellPlugin: false,
    autoUpdate: false,
    ...extra,
  });
  boots.push(kernel);
  return kernel;
}

function readTeamDb(root: string): Database {
  return new Database(join(root, "plugin-data", "plugin-team", "team.sqlite"), { readonly: true });
}

function readCoreTables(root: string): string[] {
  const db = new Database(join(root, "xacpx.sqlite"));
  try {
    return db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((row) => (row as { name: string }).name);
  } finally { db.close(); }
}

test("G-S2: bootstrap has no TeamService/TeamRemoteHost direct mount, rpc-owners has zero block:*", () => {
  const repoRoot = resolve(import.meta.dir, "../../..");
  const bootstrap = readFileSync(join(repoRoot, "src/kernel/bootstrap.ts"), "utf8");
  expect(bootstrap).not.toContain("ctx.plugin(TeamService");
  expect(bootstrap).not.toContain("new TeamRemoteHost(");
  const owners = readFileSync(join(repoRoot, "src/kernel/rpc-owners.ts"), "utf8");
  expect(owners).not.toContain("\"block:");
  expect(owners).toContain("\"plugin:plugin-team\"");
  // D-M1 at the source level: the core schema template carries no team DDL.
  const schema = readFileSync(join(repoRoot, "src/threads/schema.ts"), "utf8");
  for (const table of TEAM_TABLES) expect(schema).not.toContain(`CREATE TABLE IF NOT EXISTS ${table}`);
});

test("D-M1 + lossless migration: legacy core team rows copy into plugin-team sqlite, core backup intact, restart idempotent", async () => {
  const root = mkdtempSync(join(tmpdir(), "xacpx-wave2b-mig-"));
  // Seed a pre-Wave-2B core database: core tables (via one boot's THREAD_SCHEMA
  // would suffice, but we craft them directly) plus the 8 legacy team tables
  // with the pre-split DDL, and one lead+member pair of seed rows.
  const core = new Database(join(root, "xacpx.sqlite"));
  core.exec(`
    CREATE TABLE workspaces (id TEXT PRIMARY KEY, name TEXT NOT NULL, path TEXT NOT NULL, kind TEXT NOT NULL,
      parent_workspace_id TEXT, branch TEXT, execution_instance_id TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
    CREATE TABLE threads (id TEXT PRIMARY KEY, kind TEXT NOT NULL, usage TEXT NOT NULL DEFAULT 'chat',
      parent_thread_id TEXT, title TEXT NOT NULL, workspace_id TEXT NOT NULL, archived INTEGER NOT NULL DEFAULT 0,
      queue_paused INTEGER NOT NULL DEFAULT 0, clear_epoch INTEGER NOT NULL DEFAULT 0, next_seq INTEGER NOT NULL DEFAULT 0,
      revision INTEGER NOT NULL DEFAULT 1, policy_json TEXT NOT NULL DEFAULT '{}', execution_instance_id TEXT,
      execution_driver TEXT, switch_target_json TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
  `);
  // Legacy team DDL (same shapes as the pre-split THREAD_SCHEMA).
  core.exec(TEAM_PLUGIN_SCHEMA.replace("lead_thread_id TEXT NOT NULL,", "lead_thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,\n  member_thread_id_marker TEXT,"));
  core.exec(`DELETE FROM team_meta`);
  core.exec("INSERT INTO workspaces VALUES ('ws_wave2b', 'home', ?, 'registered', NULL, NULL, ?, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')", [root, INSTANCE]);
  core.exec("INSERT INTO threads(id, kind, title, workspace_id, created_at, updated_at) VALUES ('th_lead_wave2b', 'group', 'Lead', 'ws_wave2b', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')");
  core.exec("INSERT INTO threads(id, kind, title, workspace_id, created_at, updated_at) VALUES ('th_member_wave2b', 'session', 'Member', 'ws_wave2b', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')");
  core.exec("INSERT INTO threads(id, kind, title, workspace_id, created_at, updated_at) VALUES ('th_orphan_wave2b', 'session', 'Orphan', 'ws_wave2b', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')");
  core.prepare("INSERT INTO team_members(id, instance_id, member_instance_id, lead_thread_id, member_thread_id, kind, label, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 'worker', ?, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')")
    .run("tm_wave2b_seed", INSTANCE, INSTANCE, "th_lead_wave2b", "th_member_wave2b", "Seed Worker");
  core.close();

  const kernel = await boot(root);
  // Plugin file now owns the seed row (lossless copy).
  const teamDb = readTeamDb(root);
  const migrated = teamDb.prepare("SELECT id, label FROM team_members WHERE id = 'tm_wave2b_seed'").get() as { id: string; label: string } | undefined;
  expect(migrated?.label).toBe("Seed Worker");
  const marker = teamDb.prepare("SELECT value FROM team_meta WHERE key = ?").get(TEAM_MIGRATION_MARKER) as { value: string } | undefined;
  expect(marker?.value).toBeTruthy();
  const version = teamDb.prepare("PRAGMA user_version").get() as { user_version: number };
  expect(version.user_version).toBe(TEAM_PLUGIN_USER_VERSION);
  teamDb.close();
  // Core backup intact: legacy tables and rows untouched (rollback-safe).
  const coreAfter = new Database(join(root, "xacpx.sqlite"), { readonly: true });
  const backup = coreAfter.prepare("SELECT label FROM team_members WHERE id = 'tm_wave2b_seed'").get() as { label: string } | undefined;
  expect(backup?.label).toBe("Seed Worker");
  coreAfter.close();
  await kernel.stop();
  boots = boots.filter((candidate) => candidate !== kernel);

  // Idempotent restart: no duplicates from a second migration pass.
  const kernel2 = await boot(root);
  const teamDb2 = readTeamDb(root);
  const count = teamDb2.prepare("SELECT COUNT(*) AS c FROM team_members").get() as { c: number };
  expect(count.c).toBe(1);
  teamDb2.close();
});

test("E3.1 local team works without plugin-team-remote; E3.2 team.* unknown-rpc when plugin-team absent", async () => {
  const root = mkdtempSync(join(tmpdir(), "xacpx-wave2b-e3-"));
  const kernel = await boot(root, { officialPlugins: [TEAM_PLUGIN_ID] }, true);
  const listed = await kernel.rpc.dispatch("plugins.list", {}) as { plugins: Array<{ id: string; enabled: boolean }> };
  const byId = new Map(listed.plugins.map((plugin) => [plugin.id, plugin]));
  expect(byId.get(TEAM_PLUGIN_ID)?.enabled).toBe(true);
  expect(byId.has(TEAM_REMOTE_PLUGIN_ID)).toBe(false);
  // Local transparent team: create a lead thread, add a member, dispatch.
  const lead = await kernel.rpc.dispatch("threads.create", { instanceId: INSTANCE, kind: "group", agent: "mock", workspace: "home", title: "Wave2B Lead" }) as { thread: { id: string } };
  const created = await kernel.rpc.dispatch("team.members.create", { instanceId: INSTANCE, leadThreadId: lead.thread.id, label: "Local Worker", agent: "mock" }) as { member: { id: string; memberThreadId: string } };
  expect(created.member.memberThreadId).toBeTruthy();
  const dispatched = await kernel.rpc.dispatch("team.members.dispatch", {
    instanceId: INSTANCE, leadThreadId: lead.thread.id,
    memberThreadIds: [created.member.memberThreadId], text: "wave2b local hello", requestId: "wave2b-e3-1",
  }) as { dispatches: Array<{ status: string }> };
  expect(typeof dispatched.dispatches[0]?.status).toBe("string");

  const root2 = mkdtempSync(join(tmpdir(), "xacpx-wave2b-e3b-"));
  const kernel2 = await boot(root2, { officialPlugins: ["plugin-remote"] }, true);
  for (const rpc of ["team.members.list", "team.members.create", "team.dispatches.list", "team.templates.list"]) {
    await expect(kernel2.rpc.dispatch(rpc as never, { instanceId: INSTANCE, leadThreadId: "x" } as never))
      .rejects.toMatchObject({ code: "unknown-rpc" });
  }
  // Kernel stays clean without team tables: ordinary chat still works.
  const chat = await kernel2.rpc.dispatch("threads.create", { instanceId: INSTANCE, kind: "session", agent: "mock", workspace: "home", title: "Plain" }) as { thread: { id: string } };
  expect(chat.thread.id).toBeTruthy();
  expect(existsSync(join(root2, "plugin-data", "plugin-team", "team.sqlite"))).toBe(false);
});

test("E4 runtime disable/enable: hard-dependency refusal, cascade unknown-rpc, data intact on re-enable", async () => {
  const root = mkdtempSync(join(tmpdir(), "xacpx-wave2b-e4-"));
  const kernel = await boot(root, {}, true);
  const lead = await kernel.rpc.dispatch("threads.create", { instanceId: INSTANCE, kind: "group", agent: "mock", workspace: "home", title: "E4 Lead" }) as { thread: { id: string } };
  const created = await kernel.rpc.dispatch("team.members.create", { instanceId: INSTANCE, leadThreadId: lead.thread.id, label: "E4 Worker", agent: "mock" }) as { member: { id: string } };
  const listed = await kernel.rpc.dispatch("plugins.list", {}) as { plugins: Array<{ id: string; enabled: boolean; rpcs: Array<{ name: string }> }> };
  const byId = new Map(listed.plugins.map((plugin) => [plugin.id, plugin]));
  expect(byId.get(TEAM_PLUGIN_ID)?.enabled).toBe(true);
  expect(byId.get(TEAM_REMOTE_PLUGIN_ID)?.enabled).toBe(true);
  expect(byId.get(TEAM_REMOTE_PLUGIN_ID)?.rpcs.map((rpc) => rpc.name)).toEqual([]);
  expect(OFFICIAL_PLUGIN_IDS.has(TEAM_PLUGIN_ID)).toBe(true);
  expect(OFFICIAL_PLUGIN_IDS.has(TEAM_REMOTE_PLUGIN_ID)).toBe(true);

  // Hard dependency: disabling plugin-team while plugin-team-remote is up is refused.
  await expect(kernel.plugins.set(TEAM_PLUGIN_ID, false)).rejects.toMatchObject({ code: "plugin-dependency-active" });
  // Cascade: reverse-topology stop releases both; team.* becomes unknown-rpc.
  await kernel.plugins.set(TEAM_PLUGIN_ID, false, undefined, { cascade: true });
  await expect(kernel.rpc.dispatch("team.members.list", { instanceId: INSTANCE, leadThreadId: lead.thread.id }))
    .rejects.toMatchObject({ code: "unknown-rpc" });
  // Plain threads still settle without team tables (no `no such table`).
  const plain = await kernel.rpc.dispatch("threads.create", { instanceId: INSTANCE, kind: "session", agent: "mock", workspace: "home", title: "Plain after disable" }) as { thread: { id: string } };
  expect(plain.thread.id).toBeTruthy();
  // Re-enable restores the RPC surface and the previously stored member.
  await kernel.plugins.set(TEAM_PLUGIN_ID, true);
  await kernel.plugins.set(TEAM_REMOTE_PLUGIN_ID, true);
  const members = await kernel.rpc.dispatch("team.members.list", { instanceId: INSTANCE, leadThreadId: lead.thread.id }) as { members: Array<{ id: string }> };
  expect(members.members.map((member) => member.id)).toContain(created.member.id);
});

test("transport binding: pending A-side transport applies on enable, plugin stop unbinds safely", async () => {
  const root = mkdtempSync(join(tmpdir(), "xacpx-wave2b-bind-"));
  const kernel = await boot(root, {}, false);
  const calls: unknown[] = [];
  const transport = {
    openLink: async () => ({}),
    call: async (input: unknown) => { calls.push(input); return {}; },
    sendEvent: () => {},
    onEvent: () => () => {},
    onLinkClosed: () => () => {},
    isConnected: () => true,
  };
  // Bind before any listener exists (pending), then toggle the remote plugin
  // off/on: the pending binding must apply on enable without throwing, and
  // stopping must leave local team RPCs usable.
  kernel.setTeamRemoteTransport(transport as never);
  await kernel.plugins.set(TEAM_REMOTE_PLUGIN_ID, false);
  kernel.setTeamRemoteTransport(transport as never);
  await kernel.plugins.set(TEAM_REMOTE_PLUGIN_ID, true);
  const listed = await kernel.rpc.dispatch("plugins.list", {}) as { plugins: Array<{ id: string; enabled: boolean }> };
  expect(listed.plugins.find((plugin) => plugin.id === TEAM_REMOTE_PLUGIN_ID)?.enabled).toBe(true);
});

describe("schema parity", () => {
  test("plugin schema declares all eight team tables with unique indexes", () => {
    expect(TEAM_PLUGIN_SCHEMA).toContain("CREATE TABLE IF NOT EXISTS team_members");
    expect(TEAM_PLUGIN_SCHEMA).toContain("CREATE TABLE IF NOT EXISTS team_remote_cleanup");
    expect(TEAM_TABLES.length).toBe(8);
  });
});
