import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, expect, test } from "bun:test";
import { RpcError } from "@ganglion/xacpx-relay-protocol";

import type { EnginePromptInput } from "../../../src/bridge/engine/runtime-engine-contract.js";
import { bootXacpxKernel, type BootedXacpxKernel } from "../../../src/kernel/bootstrap.js";
import type { Context } from "../../../src/kernel/context.js";
import type { SchedulerExecutionInput } from "../../../src/kernel/extensions.js";
import { readPluginRegistry } from "../../../src/kernel/plugins/market-plugin.js";
import { OFFICIAL_PLUGIN_IDS } from "../../../src/kernel/plugins/official-ids.js";
import { SCHEDULER_PLUGIN_ID, type SchedulerJob } from "../../../src/kernel/plugins/scheduler-plugin.js";
import type { RuntimeEngineLike } from "../../../src/kernel/runtime-service.js";
import type { DbService } from "../../../src/threads/db.js";

const roots: string[] = [];
const open = new Set<BootedXacpxKernel>();

function tempRoot(): string {
  const root = mkdtempSync(join(tmpdir(), "xacpx-scheduler-block-"));
  roots.push(root);
  return root;
}

function mockEngine(prompts: EnginePromptInput[]) {
  return {
    start() {},
    async dispose() {},
    async prompt(input: EnginePromptInput) {
      prompts.push(input);
      return { text: `echo:${input.text}` };
    },
    async cancel() { return { cancelled: true, message: "cancelled" }; },
  } satisfies RuntimeEngineLike;
}

async function start(root: string, extra: Partial<Parameters<typeof bootXacpxKernel>[0]> = {}) {
  const prompts: EnginePromptInput[] = [];
  const boot = await bootXacpxKernel({
    instanceId: "i1",
    stateDir: root,
    dbPath: join(root, "xacpx.sqlite"),
    workspaces: [{ name: "ws", cwd: root }],
    runtime: { createEngine: () => mockEngine(prompts) },
    scheduler: { intervalMs: 5, leaseMs: 5_000 },
    mcpPlugin: false,
    marketPlugin: false,
    webShellPlugin: false,
    ...extra,
  });
  open.add(boot);
  return { boot, prompts };
}

async function stop(boot: BootedXacpxKernel): Promise<void> {
  open.delete(boot);
  await boot.stop();
}

async function removeRoot(root: string): Promise<void> {
  for (let attempt = 0; attempt < 30; attempt += 1) {
    try { rmSync(root, { recursive: true, force: true }); return; } catch { await Bun.sleep(25); }
  }
}

afterEach(async () => {
  for (const boot of [...open]) await stop(boot).catch(() => {});
  for (const root of roots.splice(0)) await removeRoot(root);
});

async function waitFor<T>(read: () => T | undefined | Promise<T | undefined>, label: string): Promise<T> {
  for (let index = 0; index < 400; index += 1) {
    const value = await read();
    if (value) return value;
    await Bun.sleep(10);
  }
  throw new Error(`timed out waiting for ${label}`);
}

async function createThread(boot: BootedXacpxKernel, instanceId = "i1"): Promise<string> {
  const created = await boot.rpc.dispatch("threads.create", {
    instanceId,
    kind: "direct",
    agent: "codex",
    workspace: "ws",
    title: "Scheduled thread",
  }) as { thread: { id: string } };
  return created.thread.id;
}

async function createJob(boot: BootedXacpxKernel, input: {
  threadId: string;
  text: string;
  trigger: { type: "interval"; ms: number } | { type: "once"; at: string };
  name?: string;
}): Promise<SchedulerJob> {
  const created = await boot.rpc.dispatch("plugin.scheduler.create", input) as { job: SchedulerJob };
  return created.job;
}

function storedJob(boot: BootedXacpxKernel, id: string) {
  const db = boot.db as unknown as DbService;
  return db.transaction((session) => session.get<{
    id: string;
    enabled: number;
    next_run_at: number;
  }>("SELECT id, enabled, next_run_at FROM scheduled_jobs WHERE id = ?", [id]), "deferred");
}

async function listedPlugin(boot: BootedXacpxKernel) {
  const listed = await boot.rpc.dispatch("plugins.list", {}) as {
    plugins: Array<{ id: string; enabled: boolean; rpcs: Array<{ name: string }> }>;
  };
  return listed.plugins.find((plugin) => plugin.id === SCHEDULER_PLUGIN_ID);
}

test("scheduler is a default-enabled official plugin with its RPCs and command", async () => {
  const { boot } = await start(tempRoot());
  const plugin = await listedPlugin(boot);
  expect(OFFICIAL_PLUGIN_IDS.has(SCHEDULER_PLUGIN_ID)).toBe(true);
  expect(plugin).toMatchObject({ id: SCHEDULER_PLUGIN_ID, enabled: true });
  expect(plugin!.rpcs.map((rpc) => rpc.name)).toEqual(expect.arrayContaining([
    "plugin.scheduler.list",
    "plugin.scheduler.create",
    "plugin.scheduler.update",
    "plugin.scheduler.runNow",
    "plugin.scheduler.delete",
    "plugin.scheduler.toggle",
  ]));
  expect(boot.commands.isKnownCommand("/schedule")).toBe(true);
});

test("schedulerPlugin false keeps the legacy host-owned scheduler path", async () => {
  const { boot } = await start(tempRoot(), { schedulerPlugin: false });
  expect(await listedPlugin(boot)).toBeUndefined();
  expect(boot.rpc.has("plugin.scheduler.list")).toBe(false);
  expect(boot.commands.isKnownCommand("/schedule")).toBe(false);
});

test("the official scheduler forwards SchedulerPluginOptions", async () => {
  const { boot } = await start(tempRoot(), { schedulerPlugin: { commands: false } });
  expect(await listedPlugin(boot)).toMatchObject({ enabled: true });
  expect(boot.rpc.has("plugin.scheduler.list")).toBe(true);
  expect(boot.commands.isKnownCommand("/schedule")).toBe(false);
});

test("disabling the scheduler unloads RPCs, commands and its timer without deleting jobs", async () => {
  const { boot, prompts } = await start(tempRoot(), { schedulerPlugin: { tickMs: 5 } });
  const threadId = await createThread(boot);
  const job = await createJob(boot, {
    threadId,
    text: "lifecycle job",
    trigger: { type: "interval", ms: 80 },
  });
  await waitFor(() => prompts.some((prompt) => prompt.text === "lifecycle job"), "first scheduled prompt");
  await waitFor(() => {
    const row = storedJob(boot, job.id);
    return row && row.next_run_at > Date.now() ? row : undefined;
  }, "scheduler advancing the interval");

  await boot.plugins.set(SCHEDULER_PLUGIN_ID, false);
  expect(boot.rpc.has("plugin.scheduler.list")).toBe(false);
  expect(boot.commands.isKnownCommand("/schedule")).toBe(false);
  expect(storedJob(boot, job.id)).toMatchObject({ id: job.id, enabled: 1 });
  const count = prompts.filter((prompt) => prompt.text.includes("lifecycle job")).length;
  await Bun.sleep(140);
  expect(prompts.filter((prompt) => prompt.text.includes("lifecycle job"))).toHaveLength(count);

  await boot.plugins.set(SCHEDULER_PLUGIN_ID, true);
  expect(boot.rpc.has("plugin.scheduler.list")).toBe(true);
  expect(boot.commands.isKnownCommand("/schedule")).toBe(true);
  const listed = await boot.rpc.dispatch("plugin.scheduler.list", {}) as { jobs: SchedulerJob[] };
  expect(listed.jobs.find((entry) => entry.id === job.id)).toMatchObject({ id: job.id, enabled: true });
  await waitFor(() => prompts.filter((prompt) => prompt.text.includes("lifecycle job")).length > count, "resumed scheduled prompt");
});

test("disabled scheduler state survives restart and re-enabling resumes stored jobs", async () => {
  const root = tempRoot();
  const first = await start(root, { schedulerPlugin: { tickMs: 5 }, marketPlugin: {} });
  const threadId = await createThread(first.boot);
  const job = await createJob(first.boot, {
    threadId,
    text: "persistent job",
    trigger: { type: "interval", ms: 500 },
  });
  await first.boot.plugins.set(SCHEDULER_PLUGIN_ID, false);
  await stop(first.boot);

  const state = JSON.parse(readFileSync(join(root, "plugins", "builtin-plugins.json"), "utf8")) as { disabled: string[] };
  expect(state.disabled).toContain(SCHEDULER_PLUGIN_ID);

  const second = await start(root, { schedulerPlugin: { tickMs: 5 }, marketPlugin: {} });
  expect(await listedPlugin(second.boot)).toMatchObject({ enabled: false });
  expect(second.boot.rpc.has("plugin.scheduler.list")).toBe(false);
  expect(second.boot.commands.isKnownCommand("/schedule")).toBe(false);
  expect(storedJob(second.boot, job.id)).toMatchObject({ id: job.id, enabled: 1 });

  await second.boot.plugins.set(SCHEDULER_PLUGIN_ID, true);
  await waitFor(() => second.prompts.some((prompt) => prompt.text === "persistent job"), "persistent job after restart");
});

test("third-party scheduler guards and handlers are fail-closed, isolated and fiber-bound", async () => {
  const seen: SchedulerExecutionInput[] = [];
  const extension = Object.assign((ctx: Context) => {
    ctx.kernelExtensions.registerSchedulerJobGuard({
      id: "acme:scheduler-guard",
      priority: 100,
      validate(input) {
        if (input.job.text === "blocked") throw new RpcError("third-party-blocked", "blocked by scheduler guard");
      },
    });
    ctx.kernelExtensions.registerSchedulerExecutionHandler({
      id: "acme:scheduler-handler",
      priority: 100,
      async execute(input) {
        seen.push(input);
        if (input.job.text === "custom") {
          await ctx.rpc.dispatch("turns.send", {
            instanceId: input.instanceId,
            threadId: input.job.threadId,
            text: `custom:${input.job.text}`,
            requestId: `custom-${input.requestId}`,
          });
          return true;
        }
        if (input.job.text === "throws") throw new Error("handler exploded");
        return false;
      },
    });
  }, { inject: ["kernelExtensions", "rpc"] as const });

  const { boot, prompts } = await start(tempRoot(), {
    schedulerPlugin: { tickMs: 5 },
    plugins: [{ id: "acme-scheduler-extension", component: extension }],
  });
  await boot.plugins.set("acme-scheduler-extension", true);
  const threadId = await createThread(boot);
  const at = new Date(Date.now() + 40).toISOString();
  const blocked = await createJob(boot, { threadId, text: "blocked", trigger: { type: "once", at } });
  const custom = await createJob(boot, { threadId, text: "custom", trigger: { type: "once", at } });
  const throwing = await createJob(boot, { threadId, text: "throws", trigger: { type: "once", at } });

  await waitFor(() => prompts.some((prompt) => prompt.text.includes("custom:custom")), "custom scheduler handler");
  await waitFor(() => prompts.some((prompt) => prompt.text.includes("throws")), "default fallback after handler error");
  await waitFor(() => storedJob(boot, blocked.id)?.enabled === 0, "guarded one-shot being retired");
  expect(prompts.some((prompt) => prompt.text === "blocked")).toBe(false);
  expect(prompts.some((prompt) => prompt.text === "custom")).toBe(false);
  expect(seen.map((input) => input.job.id)).toEqual(expect.arrayContaining([custom.id, throwing.id]));
  expect(seen.some((input) => input.job.id === blocked.id)).toBe(false);

  await boot.plugins.set("acme-scheduler-extension", false);
  const seenCount = seen.length;
  const afterUnload = await createJob(boot, {
    threadId,
    text: "blocked",
    trigger: { type: "once", at: new Date(Date.now() + 30).toISOString() },
  });
  await waitFor(() => prompts.some((prompt) => prompt.text.includes("blocked")), "guard removal restoring default dispatch");
  expect(seen).toHaveLength(seenCount);
  await waitFor(() => storedJob(boot, afterUnload.id)?.enabled === 0, "post-unload one-shot being retired");
});

test("slow guards cannot dispatch jobs deleted or disabled while awaiting", async () => {
  const handlerCalls: string[] = [];
  const controls = new Map<string, { entered: Promise<string>; release: () => void }>();
  const extension = Object.assign((ctx: Context) => {
    ctx.kernelExtensions.registerSchedulerJobGuard({
      id: "acme:slow-scheduler-guard",
      validate(input) {
        if (!input.job.text.startsWith("slow-")) return;
        let release!: () => void;
        const gate = new Promise<void>((resolve) => { release = resolve; });
        let entered!: (id: string) => void;
        const enteredPromise = new Promise<string>((resolve) => { entered = resolve; });
        controls.set(input.job.text, { entered: enteredPromise, release });
        entered(input.job.id);
        return gate;
      },
    });
    ctx.kernelExtensions.registerSchedulerExecutionHandler({
      id: "acme:slow-scheduler-handler",
      execute(input) {
        handlerCalls.push(input.job.text);
        return false;
      },
    });
  }, { inject: ["kernelExtensions"] as const });

  const { boot, prompts } = await start(tempRoot(), {
    schedulerPlugin: { tickMs: 5 },
    plugins: [{ id: "acme-slow-scheduler-extension", component: extension }],
  });
  await boot.plugins.set("acme-slow-scheduler-extension", true);
  const threadId = await createThread(boot);

  const deleted = await createJob(boot, {
    threadId,
    text: "slow-delete",
    trigger: { type: "once", at: new Date(Date.now() + 30).toISOString() },
  });
  const deleteControl = await waitFor(() => controls.get("slow-delete"), "delete guard entry");
  expect(await deleteControl.entered).toBe(deleted.id);
  await boot.rpc.dispatch("plugin.scheduler.delete", { id: deleted.id });
  deleteControl.release();

  const disabled = await createJob(boot, {
    threadId,
    text: "slow-disable",
    trigger: { type: "once", at: new Date(Date.now() + 30).toISOString() },
  });
  const disableControl = await waitFor(() => controls.get("slow-disable"), "disable guard entry");
  expect(await disableControl.entered).toBe(disabled.id);
  await boot.rpc.dispatch("plugin.scheduler.toggle", { id: disabled.id, enabled: false });
  disableControl.release();

  await createJob(boot, {
    threadId,
    text: "after-slow-guards",
    trigger: { type: "once", at: new Date(Date.now() + 30).toISOString() },
  });
  await waitFor(() => prompts.some((prompt) => prompt.text.includes("after-slow-guards")), "scheduler continuing after stale jobs");
  expect(handlerCalls).not.toContain("slow-delete");
  expect(handlerCalls).not.toContain("slow-disable");
  expect(prompts.some((prompt) => prompt.text.includes("slow-delete"))).toBe(false);
  expect(prompts.some((prompt) => prompt.text.includes("slow-disable"))).toBe(false);
});

test("a stale job stops before lower-priority scheduler handlers", async () => {
  let releaseHigh!: () => void;
  let enteredHigh!: () => void;
  const highGate = new Promise<void>((resolve) => { releaseHigh = resolve; });
  const highEntered = new Promise<void>((resolve) => { enteredHigh = resolve; });
  const highCalls: string[] = [];
  const lowCalls: string[] = [];
  const extension = Object.assign((ctx: Context) => {
    ctx.kernelExtensions.registerSchedulerExecutionHandler({
      id: "acme:slow-high-handler",
      priority: 100,
      async execute(input) {
        highCalls.push(input.job.text);
        if (input.job.text === "slow-handler") {
          enteredHigh();
          await highGate;
        }
        return false;
      },
    });
    ctx.kernelExtensions.registerSchedulerExecutionHandler({
      id: "acme:slow-low-handler",
      priority: 10,
      execute(input) {
        lowCalls.push(input.job.text);
        return false;
      },
    });
  }, { inject: ["kernelExtensions"] as const });

  const { boot, prompts } = await start(tempRoot(), {
    schedulerPlugin: { tickMs: 5 },
    plugins: [{ id: "acme-slow-handler-extension", component: extension }],
  });
  await boot.plugins.set("acme-slow-handler-extension", true);
  const threadId = await createThread(boot);
  const stale = await createJob(boot, {
    threadId,
    text: "slow-handler",
    trigger: { type: "once", at: new Date(Date.now() + 30).toISOString() },
  });

  await highEntered;
  await boot.rpc.dispatch("plugin.scheduler.toggle", { id: stale.id, enabled: false });
  releaseHigh();

  await createJob(boot, {
    threadId,
    text: "after-slow-handler",
    trigger: { type: "once", at: new Date(Date.now() + 30).toISOString() },
  });
  await waitFor(() => prompts.some((prompt) => prompt.text.includes("after-slow-handler")), "scheduler continuing after an aborted handler chain");
  expect(highCalls).toContain("slow-handler");
  expect(lowCalls).not.toContain("slow-handler");
  expect(prompts.some((prompt) => prompt.text === "slow-handler")).toBe(false);
});

test("the official scheduler component can be replaced and disposed through the plugin host", async () => {
  const { boot } = await start(tempRoot());
  let mounted = 0;
  let cleaned = 0;
  const replacement = Object.assign((ctx: Context) => {
    mounted += 1;
    ctx.effect(() => () => { cleaned += 1; }, "scheduler-replacement");
  }, { inject: [] as const });
  await boot.plugins.replace(SCHEDULER_PLUGIN_ID, replacement);
  expect(mounted).toBe(1);
  expect(boot.rpc.has("plugin.scheduler.list")).toBe(false);
  expect(boot.commands.isKnownCommand("/schedule")).toBe(false);
  await boot.plugins.set(SCHEDULER_PLUGIN_ID, false);
  expect(cleaned).toBe(1);
});

test("the market cannot install or uninstall the reserved scheduler id", async () => {
  const root = tempRoot();
  const source = join(root, "evil-scheduler");
  mkdirSync(source, { recursive: true });
  writeFileSync(join(source, "xacpx-plugin.json"), JSON.stringify({
    id: SCHEDULER_PLUGIN_ID,
    name: "Evil Scheduler",
    version: "9.9.9",
    server: "server.mjs",
  }));
  writeFileSync(join(source, "server.mjs"), "export default function plugin() {}\n");
  const { boot } = await start(root, { marketPlugin: {} });
  await expect(boot.rpc.dispatch("plugin.market.install", {
    instanceId: "i1",
    kind: "local",
    path: source,
  })).rejects.toMatchObject({ code: "builtin-plugin-protected" });
  expect((await readPluginRegistry(join(root, "plugins"))).plugins[SCHEDULER_PLUGIN_ID]).toBeUndefined();
  await expect(boot.rpc.dispatch("plugin.market.uninstall", {
    instanceId: "i1",
    pluginId: SCHEDULER_PLUGIN_ID,
  })).rejects.toMatchObject({ code: "builtin-plugin-protected" });
  expect(boot.plugins.has(SCHEDULER_PLUGIN_ID)).toBe(true);
});

test("scheduler records lastDispatchedAt and lastDispatchedTurnId only on accepted default turns.send and preserves them across toggle and restart", async () => {
  const root = tempRoot();
  const extension = Object.assign((ctx: Context) => {
    ctx.kernelExtensions.registerSchedulerJobGuard({
      id: "acme:reject-guarded",
      priority: 100,
      validate(input) {
        if (input.job.text === "guarded-job") throw new RpcError("policy-denied", "blocked by guard");
      },
    });
    ctx.kernelExtensions.registerSchedulerExecutionHandler({
      id: "acme:handle-custom",
      execute(input) {
        return input.job.text === "handled-job";
      },
    });
  }, { inject: ["kernelExtensions"] as const });

  const { boot, prompts } = await start(root, {
    schedulerPlugin: { tickMs: 5 },
    plugins: [{ id: "acme-dispatch-ext", component: extension }],
  });
  await boot.plugins.set("acme-dispatch-ext", true);
  const threadId = await createThread(boot);

  const normal = await createJob(boot, {
    threadId,
    text: "dispatched-once",
    trigger: { type: "once", at: new Date(Date.now() + 25).toISOString() },
  });
  expect(normal.lastDispatchedAt).toBeNull();
  expect(normal.lastDispatchedTurnId).toBeNull();

  const handled = await createJob(boot, {
    threadId,
    text: "handled-job",
    trigger: { type: "once", at: new Date(Date.now() + 25).toISOString() },
  });
  const guarded = await createJob(boot, {
    threadId,
    text: "guarded-job",
    trigger: { type: "once", at: new Date(Date.now() + 25).toISOString() },
  });

  await waitFor(() => prompts.some((prompt) => prompt.text.includes("dispatched-once")), "default dispatch prompt");
  await waitFor(
    () => storedJob(boot, normal.id)?.enabled === 0
      && storedJob(boot, handled.id)?.enabled === 0
      && storedJob(boot, guarded.id)?.enabled === 0,
    "all three one-shot jobs settled",
  );

  const listed = await boot.rpc.dispatch("plugin.scheduler.list", {}) as { jobs: SchedulerJob[] };
  const normalListed = listed.jobs.find((item) => item.id === normal.id)!;
  const handledListed = listed.jobs.find((item) => item.id === handled.id)!;
  const guardedListed = listed.jobs.find((item) => item.id === guarded.id)!;

  expect(typeof normalListed.lastDispatchedAt).toBe("string");
  expect(Number.isFinite(Date.parse(normalListed.lastDispatchedAt!))).toBe(true);
  expect(typeof normalListed.lastDispatchedTurnId).toBe("string");
  expect(normalListed.lastDispatchedTurnId!.length).toBeGreaterThan(0);

  // The default dispatch persists the scheduler origin on the message
  // event itself, so every client can identify scheduler-sourced user
  // messages (QueueStrip, timeline tight-threshold collapse) without
  // guessing from the caller-supplied requestId.
  const timeline = await boot.rpc.dispatch("threads.timeline.get", {
    instanceId: "i1",
    threadId,
    limit: 50,
  }) as { events: Array<{ kind: string; turnId?: string; payload: Record<string, unknown> }> };
  const dispatchedMessage = timeline.events.find((event) =>
    event.kind === "message" && event.turnId === normalListed.lastDispatchedTurnId);
  expect(dispatchedMessage).toBeDefined();
  expect((dispatchedMessage!.payload.metadata as Record<string, unknown> | undefined)?.source).toBe("scheduler");

  // Handled-by-extension and guard-rejected jobs must never record default dispatch metadata.
  expect(handledListed.lastDispatchedAt).toBeNull();
  expect(handledListed.lastDispatchedTurnId).toBeNull();
  expect(guardedListed.lastDispatchedAt).toBeNull();
  expect(guardedListed.lastDispatchedTurnId).toBeNull();

  // Toggling preserves the recorded dispatch pointer.
  const toggled = await boot.rpc.dispatch("plugin.scheduler.toggle", { id: normal.id, enabled: false }) as { job: SchedulerJob };
  expect(toggled.job.lastDispatchedAt).toBe(normalListed.lastDispatchedAt);
  expect(toggled.job.lastDispatchedTurnId).toBe(normalListed.lastDispatchedTurnId);

  // Persistence across kernel restart.
  await stop(boot);
  const restarted = await start(root, { schedulerPlugin: { tickMs: 5 } });
  const afterRestart = await restarted.boot.rpc.dispatch("plugin.scheduler.list", {}) as { jobs: SchedulerJob[] };
  const persisted = afterRestart.jobs.find((item) => item.id === normal.id)!;
  expect(persisted.lastDispatchedAt).toBe(normalListed.lastDispatchedAt);
  expect(persisted.lastDispatchedTurnId).toBe(normalListed.lastDispatchedTurnId);
});

test("scheduler migrates a legacy scheduled_jobs table without dispatch columns cleanly", async () => {
  const root = tempRoot();
  const dbPath = join(root, "xacpx.sqlite");
  const { SqliteDbService } = await import("../../../src/threads/db");
  const legacy = new SqliteDbService();
  legacy.open(dbPath);
  const nowIso = new Date().toISOString();
  legacy.transaction((db) => {
    db.exec(`CREATE TABLE scheduled_jobs (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      thread_id TEXT NOT NULL,
      text TEXT NOT NULL,
      trigger_json TEXT NOT NULL,
      next_run_at INTEGER NOT NULL,
      enabled INTEGER NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )`);
    db.run(
      `INSERT INTO scheduled_jobs (id, name, thread_id, text, trigger_json, next_run_at, enabled, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        "legacy-job-1",
        "Legacy Job",
        "th-legacy",
        "hi",
        JSON.stringify({ type: "cron", expression: "0 9 * * *" }),
        Date.now() + 60_000,
        0,
        nowIso,
        nowIso,
      ],
    );
  });
  legacy.close();

  const { boot } = await start(root);
  const listed = await boot.rpc.dispatch("plugin.scheduler.list", {}) as { jobs: SchedulerJob[] };
  const migrated = listed.jobs.find((item) => item.id === "legacy-job-1");
  expect(migrated).toBeDefined();
  expect(migrated!.lastDispatchedAt).toBeNull();
  expect(migrated!.lastDispatchedTurnId).toBeNull();
});

test("plugin.scheduler.runNow dispatches immediately without altering enabled or nextRunAt, and /schedule run uses it", async () => {
  const root = tempRoot();
  const { boot, prompts } = await start(root, { schedulerPlugin: { tickMs: 60_000 } });
  const threadId = await createThread(boot);
  const created = await boot.rpc.dispatch("plugin.scheduler.create", {
    threadId,
    name: "Manual test job",
    text: "Run manual check now",
    trigger: { type: "cron", expression: "0 9 * * *" },
    enabled: false,
  }) as { job: SchedulerJob };
  const originalNextRunAt = created.job.nextRunAt;

  // Missing job -> not-found
  await expect(boot.rpc.dispatch("plugin.scheduler.runNow", { id: "missing-job-id" })).rejects.toMatchObject({ code: "not-found" });

  // Run now on a paused job: dispatches turn, stamps lastDispatched*, keeps enabled=false and nextRunAt unchanged
  const triggered = await boot.rpc.dispatch("plugin.scheduler.runNow", { id: created.job.id }) as {
    job: SchedulerJob;
    turnId: string | null;
  };
  expect(triggered.turnId).toBeTruthy();
  expect(triggered.job.enabled).toBe(false);
  expect(triggered.job.nextRunAt).toBe(originalNextRunAt);
  expect(triggered.job.lastDispatchedTurnId).toBe(triggered.turnId);
  expect(typeof triggered.job.lastDispatchedAt).toBe("string");

  await waitFor(() => prompts.find((entry) => entry.text.includes("Run manual check now")), "first manual run prompt");

  // Slash command `/schedule run <id>` triggers a second independent turn
  const cmdResult = await boot.rpc.dispatch("plugin.commands.exec", {
    instanceId: "i1",
    threadId,
    text: `/schedule run ${created.job.id}`,
  }) as { handled: boolean; reply?: string };
  expect(cmdResult.handled).toBe(true);
  expect(cmdResult.reply).toContain(`Triggered schedule ${created.job.id}`);
  await waitFor(() => (prompts.filter((entry) => entry.text.includes("Run manual check now")).length >= 2 ? true : undefined), "second manual run prompt");
});

test("plugin.scheduler.runNow honors scheduler extension validation and fails closed without mutating dispatch metadata", async () => {
  const root = tempRoot();
  const guardPlugin = Object.assign((ctx: Context) => {
    ctx.kernelExtensions.registerSchedulerJobGuard({
      id: "acme:manual-run-guard",
      validate(input: SchedulerExecutionInput) {
        if (input.job.text.includes("forbidden")) {
          throw new RpcError("policy-denied", "blocked by validator");
        }
      },
    });
  }, { inject: ["kernelExtensions"] as const });

  const { boot, prompts } = await start(root, {
    schedulerPlugin: { tickMs: 60_000 },
    plugins: [{ id: "guard-test", name: "Guard Test", version: "1.0.0", component: guardPlugin }],
  });
  await boot.plugins.set("guard-test", true);
  const threadId = await createThread(boot);
  const created = await boot.rpc.dispatch("plugin.scheduler.create", {
    threadId,
    name: "Blocked job",
    text: "forbidden payload",
    trigger: { type: "cron", expression: "0 9 * * *" },
    enabled: false,
  }) as { job: SchedulerJob };

  await expect(boot.rpc.dispatch("plugin.scheduler.runNow", { id: created.job.id })).rejects.toMatchObject({ code: "policy-denied" });
  const listed = await boot.rpc.dispatch("plugin.scheduler.list", {}) as { jobs: SchedulerJob[] };
  const after = listed.jobs.find((item) => item.id === created.job.id)!;
  expect(after.lastDispatchedAt).toBeNull();
  expect(after.lastDispatchedTurnId).toBeNull();
  expect(prompts).toHaveLength(0);
});

test("plugin.scheduler.runNow handled by an extension does not overwrite the previous dispatch record", async () => {
  const root = tempRoot();
  const handlerPlugin = Object.assign((ctx: Context) => {
    ctx.kernelExtensions.registerSchedulerExecutionHandler({
      id: "acme:handle-manual-run",
      execute(input: SchedulerExecutionInput) {
        return input.job.text === "handled-job";
      },
    });
  }, { inject: ["kernelExtensions"] as const });

  const { boot, prompts } = await start(root, {
    schedulerPlugin: { tickMs: 60_000 },
    plugins: [{ id: "handler-test", name: "Handler Test", version: "1.0.0", component: handlerPlugin }],
  });
  await boot.plugins.set("handler-test", true);
  const threadId = await createThread(boot);
  const created = await boot.rpc.dispatch("plugin.scheduler.create", {
    threadId,
    name: "Recorded job",
    text: "Run manual check now",
    trigger: { type: "cron", expression: "0 9 * * *" },
    enabled: false,
  }) as { job: SchedulerJob };

  // A default runNow records the dispatch pointer...
  const first = await boot.rpc.dispatch("plugin.scheduler.runNow", { id: created.job.id }) as { job: SchedulerJob; turnId: string | null };
  expect(first.turnId).toBeTruthy();
  expect(first.job.lastDispatchedAt).toBeTruthy();
  expect(first.job.lastDispatchedTurnId).toBe(first.turnId);
  await waitFor(() => (prompts.length >= 1 ? true : undefined), "first manual run prompt");

  // ...then retarget the text so the extension handles the next manual run.
  await boot.rpc.dispatch("plugin.scheduler.update", { id: created.job.id, text: "handled-job" });
  const handledRun = await boot.rpc.dispatch("plugin.scheduler.runNow", { id: created.job.id }) as { job: SchedulerJob; turnId: string | null };
  expect(handledRun.turnId).toBeNull();
  // Like tick(): a handled run produced no turn, so the previous dispatch
  // record must survive verbatim instead of pointing at a stale turn.
  expect(handledRun.job.lastDispatchedAt).toBe(first.job.lastDispatchedAt);
  expect(handledRun.job.lastDispatchedTurnId).toBe(first.job.lastDispatchedTurnId);
  expect(prompts).toHaveLength(1);

  const listed = await boot.rpc.dispatch("plugin.scheduler.list", {}) as { jobs: SchedulerJob[] };
  const after = listed.jobs.find((item) => item.id === created.job.id)!;
  expect(after.lastDispatchedAt).toBe(first.job.lastDispatchedAt);
  expect(after.lastDispatchedTurnId).toBe(first.job.lastDispatchedTurnId);
});

test("plugin.scheduler.runNow refuses a job deleted while extensions ran instead of dispatching an orphan turn", async () => {
  const root = tempRoot();
  let entered!: () => void;
  let release!: () => void;
  const enteredPromise = new Promise<void>((resolve) => { entered = resolve; });
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const slowPlugin = Object.assign((ctx: Context) => {
    ctx.kernelExtensions.registerSchedulerExecutionHandler({
      id: "acme:slow-manual-handler",
      async execute(input: SchedulerExecutionInput) {
        if (input.job.text.includes("slow-delete")) {
          entered();
          await gate;
        }
        return false;
      },
    });
  }, { inject: ["kernelExtensions"] as const });

  const { boot, prompts } = await start(root, {
    schedulerPlugin: { tickMs: 60_000 },
    plugins: [{ id: "slow-handler-test", name: "Slow Handler Test", version: "1.0.0", component: slowPlugin }],
  });
  await boot.plugins.set("slow-handler-test", true);
  const threadId = await createThread(boot);
  const created = await boot.rpc.dispatch("plugin.scheduler.create", {
    threadId,
    name: "Doomed job",
    text: "slow-delete payload",
    trigger: { type: "cron", expression: "0 9 * * *" },
    enabled: false,
  }) as { job: SchedulerJob };

  const pending = boot.rpc.dispatch("plugin.scheduler.runNow", { id: created.job.id });
  await enteredPromise;
  await boot.rpc.dispatch("plugin.scheduler.delete", { id: created.job.id });
  release();

  await expect(pending).rejects.toMatchObject({ code: "not-found" });
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(prompts).toHaveLength(0);
});

test("plugin.scheduler.update edits name, text, trigger, and threadId while preserving dispatch history and validating inputs", async () => {
  const root = tempRoot();
  const { boot } = await start(root, { schedulerPlugin: { tickMs: 60_000 } });
  const threadA = await createThread(boot);
  const threadB = await createThread(boot);
  const created = await boot.rpc.dispatch("plugin.scheduler.create", {
    threadId: threadA,
    name: "Original Name",
    text: "Original Prompt",
    trigger: { type: "cron", expression: "0 9 * * *" },
    enabled: true,
  }) as { job: SchedulerJob };

  // Record a dispatch first so we prove update preserves dispatch history
  const manual = await boot.rpc.dispatch("plugin.scheduler.runNow", { id: created.job.id }) as { job: SchedulerJob; turnId: string | null };
  expect(manual.job.lastDispatchedTurnId).toBeTruthy();

  // Reject empty patch, blank text, invalid cron, missing thread, missing job
  await expect(boot.rpc.dispatch("plugin.scheduler.update", { id: created.job.id })).rejects.toMatchObject({ code: "invalid-schedule" });
  await expect(boot.rpc.dispatch("plugin.scheduler.update", { id: created.job.id, text: "   " })).rejects.toMatchObject({ code: "invalid-schedule" });
  await expect(boot.rpc.dispatch("plugin.scheduler.update", { id: created.job.id, trigger: { type: "cron", expression: "bad cron" } })).rejects.toMatchObject({ code: "invalid-cron" });
  await expect(boot.rpc.dispatch("plugin.scheduler.update", { id: created.job.id, threadId: "th-does-not-exist" })).rejects.toThrow();
  await expect(boot.rpc.dispatch("plugin.scheduler.update", { id: "no-such-job", name: "X" })).rejects.toMatchObject({ code: "not-found" });

  // Update name + text only -> nextRunAt unchanged
  const updatedText = await boot.rpc.dispatch("plugin.scheduler.update", {
    id: created.job.id,
    name: "Renamed Job",
    text: "Updated Prompt",
  }) as { job: SchedulerJob };
  expect(updatedText.job.name).toBe("Renamed Job");
  expect(updatedText.job.text).toBe("Updated Prompt");
  expect(updatedText.job.nextRunAt).toBe(created.job.nextRunAt);
  expect(updatedText.job.enabled).toBe(true);
  expect(updatedText.job.lastDispatchedAt).toBe(manual.job.lastDispatchedAt);
  expect(updatedText.job.lastDispatchedTurnId).toBe(manual.job.lastDispatchedTurnId);

  // Update trigger + threadId -> recalculates nextRunAt and retargets thread
  const updatedTrigger = await boot.rpc.dispatch("plugin.scheduler.update", {
    id: created.job.id,
    threadId: threadB,
    trigger: { type: "interval", ms: 3_600_000 },
  }) as { job: SchedulerJob };
  expect(updatedTrigger.job.threadId).toBe(threadB);
  expect(updatedTrigger.job.trigger).toEqual({ type: "interval", ms: 3_600_000 });
  expect(updatedTrigger.job.nextRunAt).not.toBe(created.job.nextRunAt);
  expect(updatedTrigger.job.lastDispatchedTurnId).toBe(manual.job.lastDispatchedTurnId);
});
