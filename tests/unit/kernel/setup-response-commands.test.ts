import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { afterEach, expect, test } from "bun:test";

import { bootXacpxKernel, type BootedXacpxKernel, type BootXacpxKernelOptions } from "../../../src/kernel/bootstrap";
import { RuntimeEngine } from "../../../src/bridge/engine/runtime-engine";

const INSTANCE = "local-setup-commands";
const SETUP_COMMANDS_AGENT = resolve(import.meta.dir, "../../fixtures/mock-acp-setup-commands-agent.mjs");

let kernel: BootedXacpxKernel | undefined;
let root = "";

afterEach(async () => {
  if (kernel) {
    await kernel.stop();
    kernel = undefined;
  }
  if (root) {
    for (let attempt = 0; attempt < 20; attempt += 1) {
      try { rmSync(root, { recursive: true, force: true }); break; } catch { await Bun.sleep(25); }
    }
    root = "";
  }
});

async function boot(): Promise<BootedXacpxKernel> {
  root = mkdtempSync(join(tmpdir(), "xacpx-setup-commands-kernel-"));
  mkdirSync(join(root, "home"), { recursive: true });
  const options: BootXacpxKernelOptions = {
    instanceId: INSTANCE,
    stateDir: root,
    dbPath: join(root, "xacpx.sqlite"),
    workspaces: [{ name: "home", cwd: join(root, "home") }],
    config: {
      agents: { mock: { driver: "mock", argv: [process.execPath, SETUP_COMMANDS_AGENT] } },
      transport: {},
      channel: { ownerIds: [] },
      channels: [],
    } as never,
    runtime: {
      stateDir: join(root, "acp-sessions"),
      durableRootDir: root,
      queueDir: join(root, "runtime-queue"),
      permissionMode: "approve-all",
      sessionInitTimeoutMs: 20_000,
      idleTtlMs: 60_000,
    },
    scheduler: { intervalMs: 5, leaseMs: 5_000, maxConcurrent: 2 },
    capabilityProbe: async () => ({
      ok: true,
      models: [{ modelId: "mock-model", name: "Mock" }],
      efforts: [],
      effortKnown: false,
    }),
    schedulerPlugin: false,
    mcpPlugin: false,
    marketPlugin: false,
    webShellPlugin: false,
    autoUpdate: false,
  };
  return await bootXacpxKernel(options);
}

async function waitTerminal(threadId: string, runId: string): Promise<void> {
  for (let index = 0; index < 2000; index += 1) {
    const run = await kernel!.rpc.dispatch("turns.runs.get", { instanceId: INSTANCE, threadId, runId }) as { turn: { state: string } };
    if (run.turn.state === "terminal") return;
    await Bun.sleep(10);
  }
  throw new Error("turn did not become terminal");
}

test("setup-response commands reach the kernel command cache and runtime.capabilities.get", async () => {
  kernel = await boot();
  const created = await kernel.rpc.dispatch("threads.create", {
    instanceId: INSTANCE, kind: "session", agent: "mock", workspace: "home", title: "Setup commands",
  }) as { thread: { id: string } };
  const sent = await kernel.rpc.dispatch("turns.send", {
    instanceId: INSTANCE, threadId: created.thread.id, text: "hello", requestId: "setup-commands-1",
  }) as { turn: { id: string } };
  await waitTerminal(created.thread.id, sent.turn.id);

  const capabilities = await kernel.rpc.dispatch("runtime.capabilities.get", {
    instanceId: INSTANCE, agent: "mock", workspace: "home",
  }) as { commands: { items?: Array<Record<string, unknown>> } };
  expect(capabilities.commands.items).toEqual([
    { name: "deploy", description: "Deploy the current branch", hasInput: true, kind: "skill" },
    { name: "status-check", description: "Check the service status", hasInput: false, kind: "command" },
  ]);
}, 60_000);

test("a pre-built engine (main.ts createEngine shape) still receives the kernel's command sink", async () => {
  root = mkdtempSync(join(tmpdir(), "xacpx-setup-commands-prebuilt-"));
  mkdirSync(join(root, "home"), { recursive: true });
  // Mirrors `src/main.ts`: the daemon builds the engine itself, before the
  // kernel exists, and hands the kernel `createEngine: () => engine`.
  const engine = new RuntimeEngine({
    stateDir: join(root, "acp-sessions"),
    durableRootDir: root,
    queueDir: join(root, "runtime-queue"),
    permissionMode: "approve-all",
    sessionInitTimeoutMs: 20_000,
    turnIdleTimeoutSeconds: 60,
  });
  const options: BootXacpxKernelOptions = {
    instanceId: INSTANCE,
    stateDir: root,
    dbPath: join(root, "xacpx.sqlite"),
    workspaces: [{ name: "home", cwd: join(root, "home") }],
    config: {
      agents: { mock: { driver: "mock", argv: [process.execPath, SETUP_COMMANDS_AGENT] } },
      transport: {},
      channel: { ownerIds: [] },
      channels: [],
    } as never,
    runtime: {
      stateDir: join(root, "acp-sessions"),
      durableRootDir: root,
      queueDir: join(root, "runtime-queue"),
      permissionMode: "approve-all",
      sessionInitTimeoutMs: 20_000,
      idleTtlMs: 60_000,
      createEngine: () => engine,
    },
    scheduler: { intervalMs: 5, leaseMs: 5_000, maxConcurrent: 2 },
    capabilityProbe: async () => ({
      ok: true,
      models: [{ modelId: "mock-model", name: "Mock" }],
      efforts: [],
      effortKnown: false,
    }),
    schedulerPlugin: false,
    mcpPlugin: false,
    marketPlugin: false,
    webShellPlugin: false,
    autoUpdate: false,
  };
  kernel = await bootXacpxKernel(options);

  const created = await kernel.rpc.dispatch("threads.create", {
    instanceId: INSTANCE, kind: "session", agent: "mock", workspace: "home", title: "Prebuilt engine",
  }) as { thread: { id: string } };
  const sent = await kernel.rpc.dispatch("turns.send", {
    instanceId: INSTANCE, threadId: created.thread.id, text: "hello", requestId: "prebuilt-1",
  }) as { turn: { id: string } };
  await waitTerminal(created.thread.id, sent.turn.id);

  const capabilities = await kernel.rpc.dispatch("runtime.capabilities.get", {
    instanceId: INSTANCE, agent: "mock", workspace: "home",
  }) as { commands: { items?: Array<Record<string, unknown>> } };
  expect(capabilities.commands.items).toEqual([
    { name: "deploy", description: "Deploy the current branch", hasInput: true, kind: "skill" },
    { name: "status-check", description: "Check the service status", hasInput: false, kind: "command" },
  ]);
  const persisted = JSON.parse(readFileSync(join(root, "runtime", "agent-commands.json"), "utf8")) as {
    entries: Array<{ agent: string; cwd: string; commands: Array<{ name: string }> }>;
  };
  const entry = persisted.entries.find((item) => item.agent === "mock" && item.cwd === join(root, "home"));
  expect(entry?.commands.map((command) => command.name)).toEqual(["deploy", "status-check"]);
}, 60_000);
