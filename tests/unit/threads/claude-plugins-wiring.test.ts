import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { EnginePromptInput } from "../../../src/bridge/engine/runtime-engine-contract";
import { createXacpxKernel, type CreateXacpxKernelOptions } from "../../../src/kernel/index";
import type { XacpxKernel } from "../../../src/kernel/context";
import { DbPlugin } from "../../../src/threads/plugin/db-plugin";
import { DefaultRouterPlugin } from "../../../src/threads/plugin/default-router-plugin";
import { ThreadsPlugin } from "../../../src/threads/plugin/threads-plugin";
import {
  botBindingIdForThread,
  resolveClaudePluginsForSession,
} from "../../../src/threads/plugin/claude-plugins-wiring";
import { ClaudePluginStore } from "../../../src/claude-plugins/index";

const openKernels: XacpxKernel[] = [];
const tempRoots: string[] = [];
afterEach(async () => {
  await Promise.all(openKernels.splice(0).map((kernel) => kernel.stop()));
  for (const root of tempRoots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function makeHome(): string {
  const root = mkdtempSync(join(tmpdir(), "xacpx-cp014-"));
  tempRoots.push(root);
  return root;
}

async function seedStore(home: string): Promise<string> {
  const store = new ClaudePluginStore({ xacpxHome: home });
  await store.ensureLayout();
  const pluginDir = join(home, "fixtures", "demo-plugin");
  mkdirSync(join(pluginDir, ".claude-plugin"), { recursive: true });
  writeFileSync(join(pluginDir, ".claude-plugin", "plugin.json"), JSON.stringify({ name: "demo", version: "1.0.0" }));
  const installed = await store.installFromLocalDir(pluginDir, { instanceEnabled: true });
  return installed.key;
}

async function setupKernel(engine: Record<string, unknown>, resolveClaudePlugins?: unknown) {
  let plugin!: ThreadsPlugin;
  const options: CreateXacpxKernelOptions = {
    runtime: { createEngine: () => engine as never },
    setup: async (ctx) => {
      await ctx.plugin(DbPlugin);
      plugin = await ctx.plugin(ThreadsPlugin, {
        instanceId: "i1",
        scheduler: { intervalMs: 5, leaseMs: 20, maxConcurrent: 2 },
        ...(resolveClaudePlugins ? { resolveClaudePlugins } : {}),
      });
      await ctx.plugin(DefaultRouterPlugin);
    },
  };
  const kernel = await createXacpxKernel(options);
  openKernels.push(kernel);
  return { kernel, plugin };
}

async function sendAndWait(kernel: XacpxKernel, threadId: string, requestId: string) {
  const sent = await kernel.rpc.dispatch("turns.send", { instanceId: "i1", threadId, text: "hello", requestId }) as { turn: { id: string } };
  for (let i = 0; i < 400; i += 1) {
    const run = await kernel.rpc.dispatch("turns.runs.get", { instanceId: "i1", threadId, runId: sent.turn.id }) as { turn: { state: string } };
    if (run.turn.state === "terminal") return;
    await Bun.sleep(5);
  }
  throw new Error("turn did not become terminal");
}

test("CP-014: local Claude turn receives bot>workspace>instance plugins through the engine input", async () => {
  const prompts: EnginePromptInput[] = [];
  const engine = {
    start: () => {},
    dispose: async () => {},
    ensureSession: async () => {},
    prompt: async (input: EnginePromptInput) => { prompts.push(input); return { text: "ok" }; },
    cancel: async () => ({ cancelled: true, message: "cancelled" }),
  };
  const home = makeHome();
  const key = await seedStore(home);
  const store = new ClaudePluginStore({ xacpxHome: home });
  await store.setBinding(key, { scope: "instance", enabled: false });
  const { kernel } = await setupKernel(engine, (input: { driver?: string; botId?: string; readOnly?: boolean }) =>
    resolveClaudePluginsForSession({ ...input, coreHome: home }));
  const created = await kernel.rpc.dispatch("threads.create", { instanceId: "i1", kind: "direct", agent: "claude" }) as { thread: { id: string } };
  await kernel.rpc.dispatch("threads.update", { instanceId: "i1", threadId: created.thread.id, settings: { permissionMode: "bypassPermissions" } });
  await store.setBinding(key, { scope: "bot", botId: created.thread.id, enabled: true });
  await sendAndWait(kernel, created.thread.id, "cp014-1");
  expect(prompts).toHaveLength(1);
  expect(prompts[0]!.claudePlugins?.[0]?.path).toContain("demo@local");
  expect(prompts[0]!.claudePluginsFingerprint).toBeTruthy();
  expect(prompts[0]!.claudePluginStateRoot).toBe(join(home, "claude-plugins"));
});

test("CP-014 helper: missing plugin home resolves empty without creating directories", async () => {
  const home = makeHome();
  const result = await resolveClaudePluginsForSession({ driver: "claude", agent: "claude", coreHome: home });
  expect(result).toEqual({});
  expect(existsSync(join(home, "claude-plugins"))).toBe(false);
});

test("CP-014 helper: readOnly, remote and non-Claude resolve empty", async () => {
  const home = makeHome();
  const key = await seedStore(home);
  const store = new ClaudePluginStore({ xacpxHome: home });
  await store.setBinding(key, { scope: "instance", enabled: true });
  expect(await resolveClaudePluginsForSession({ driver: "claude", coreHome: home, readOnly: true })).toEqual({});
  expect(await resolveClaudePluginsForSession({ driver: "claude", coreHome: home, remoteExecution: true })).toEqual({});
  expect(await resolveClaudePluginsForSession({ driver: "codex", coreHome: home })).toEqual({});
  const ok = await resolveClaudePluginsForSession({ driver: "claude", coreHome: home });
  expect(ok.claudePlugins?.[0]?.path).toContain("demo@local");
});

test("CP-014 helper: topic threads inherit the parent Bot binding id", () => {
  expect(botBindingIdForThread({ id: "topic-1", parentThreadId: "bot-1" })).toBe("bot-1");
  expect(botBindingIdForThread({ id: "bot-1" })).toBe("bot-1");
  expect(botBindingIdForThread({ id: "bot-1", parentThreadId: "" })).toBe("bot-1");
});

test("CP-014 helper: disabled plugin-claude-plugins domain stops injection", async () => {
  const home = makeHome();
  const key = await seedStore(home);
  const store = new ClaudePluginStore({ xacpxHome: home });
  await store.setBinding(key, { scope: "instance", enabled: true });
  const disabledCtx = { get: (_name: string, _required: boolean) => ({ has: () => true, list: () => [{ id: "plugin-claude-plugins", enabled: false }] }) };
  expect(await resolveClaudePluginsForSession({ driver: "claude", coreHome: home, ctx: disabledCtx })).toEqual({});
  const enabledCtx = { get: (_name: string, _required: boolean) => ({ has: () => true, list: () => [{ id: "plugin-claude-plugins", enabled: true }] }) };
  const on = await resolveClaudePluginsForSession({ driver: "claude", coreHome: home, ctx: enabledCtx });
  expect(on.claudePlugins?.length).toBe(1);
});

test("CP-014 R2 P1-1: default resolver with only runtimeRoot=stateDir loads real plugins", async () => {
  const home = makeHome();
  const key = await seedStore(home);
  const store = new ClaudePluginStore({ xacpxHome: home });
  await store.setBinding(key, { scope: "instance", enabled: true });
  // No coreHome, no custom seams: runtimeRoot is stateDir itself
  // (bootstrap.ts passes runtimeRoot: stateDir), never its dirname.
  const result = await resolveClaudePluginsForSession({ driver: "claude", runtimeRoot: home });
  expect(result.claudePlugins?.[0]?.path).toContain("demo@local");
  expect(result.claudePluginStateRoot).toBe(join(home, "claude-plugins"));
});

test("CP-014 R2 P3: throwing plugins host fail-closes the domain check", async () => {
  const home = makeHome();
  const key = await seedStore(home);
  const store = new ClaudePluginStore({ xacpxHome: home });
  await store.setBinding(key, { scope: "instance", enabled: true });
  const throwingCtx = { get: () => { throw new Error("host gone"); } };
  expect(await resolveClaudePluginsForSession({ driver: "claude", coreHome: home, ctx: throwingCtx })).toEqual({});
});

test("CP-014 R2 P2-1: engine-default approve-reads strips when thread has no override", async () => {
  const prompts: EnginePromptInput[] = [];
  const seenReadOnly: unknown[] = [];
  const engine = {
    start: () => {},
    dispose: async () => {},
    currentPermissionMode: () => "approve-reads",
    ensureSession: async () => {},
    prompt: async (input: EnginePromptInput) => { prompts.push(input); return { text: "ok" }; },
    cancel: async () => ({ cancelled: true, message: "cancelled" }),
  };
  const home = makeHome();
  const key = await seedStore(home);
  const store = new ClaudePluginStore({ xacpxHome: home });
  await store.setBinding(key, { scope: "instance", enabled: true });
  const { kernel } = await setupKernel(engine, (input: { driver?: string; readOnly?: boolean }) => {
    seenReadOnly.push(input.readOnly);
    return resolveClaudePluginsForSession({ ...input, coreHome: home });
  });
  const created = await kernel.rpc.dispatch("threads.create", { instanceId: "i1", kind: "direct", agent: "claude" }) as { thread: { id: string } };
  await sendAndWait(kernel, created.thread.id, "cp014-r2-p21");
  expect(seenReadOnly).toContain(true);
  expect(prompts[0]!.claudePlugins).toBeUndefined();
  expect(prompts[0]!.claudePluginStateRoot).toBeUndefined();
});
