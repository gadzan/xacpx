import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, test } from "bun:test";
import {
  CORE_RPC_NAMES,
  createRpcClient,
  defineRpc,
  s,
  type RealtimeEvent,
} from "@ganglion/xacpx-relay-protocol";

import { bootXacpxKernel } from "../../../src/kernel/bootstrap.js";
import { createTerminalEventBus } from "../../../src/kernel/ports/terminal-service.js";
import type { TerminalService } from "../../../src/kernel/ports/terminal-service.js";
import type { ChannelOutbound, BridgeRuntime, ChannelBridgeChannel } from "../../../src/kernel/channel-bridge.js";
import type { OutboundQuota } from "../../../src/channels/outbound-quota.js";
import type { Agent } from "../../../src/channels/chat-agent.js";
import type { EnginePromptInput } from "../../../src/bridge/engine/runtime-engine-contract.js";
import type { RuntimeEngineLike } from "../../../src/kernel/runtime-service.js";

interface MockEngine extends RuntimeEngineLike {
  options: Record<string, unknown>;
  prompts: EnginePromptInput[];
  disposed: number;
  start(): void;
  dispose(): Promise<void>;
  prompt(input: EnginePromptInput, onEvent?: (event: unknown) => void): Promise<{ text: string }>;
  cancel(): Promise<{ cancelled: boolean; message: string }>;
}

function mockEngine(): MockEngine {
  let request = 0;
  const engine = {
    options: {} as Record<string, unknown>,
    prompts: [] as EnginePromptInput[],
    disposed: 0,
    start() {},
    async dispose() { engine.disposed += 1; },
    async prompt(input: EnginePromptInput, onEvent?: (event: unknown) => void) {
      engine.prompts.push(input);
      if (input.text.trim().endsWith("permission please")) {
        request += 1;
        await (engine.options.onPermissionRequest as (payload: unknown) => Promise<unknown>)({
          logicalSessionId: input.logicalSessionId,
          requestId: `permission-${request}`,
          title: "Approve the test action",
        });
      }
      onEvent?.({ type: "text_delta", text: `echo:${input.text}` });
      return { text: `echo:${input.text}` };
    },
    async cancel() { return { cancelled: true, message: "cancelled" }; },
  };
  return engine as MockEngine;
}

async function waitFor<T>(read: () => T | undefined | Promise<T | undefined>, label: string): Promise<T> {
  for (let index = 0; index < 300; index += 1) {
    const value = await read();
    if (value !== undefined) return value;
    await Bun.sleep(10);
  }
  throw new Error(`timed out waiting for ${label}`);
}

async function removeTemp(path: string): Promise<void> {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    try {
      rmSync(path, { recursive: true, force: true });
      return;
    } catch {
      await Bun.sleep(25);
    }
  }
}

test("bootstrap assembles all 56 RPCs, threads, plugins, channels, and a clean stop", async () => {
  const root = mkdtempSync(join(tmpdir(), "xacpx-kernel-e2e-"));
  const extra = join(root, "extra");
  mkdirSync(extra);
  const engine = mockEngine();
  const outbound: ChannelOutbound[] = [];
  const replies: string[] = [];
  const channelEvents: RealtimeEvent[] = [];
  let quotaInbound = 0;
  let agent: Agent | undefined;
  let runtimeStopped = 0;
  const quota = {
    onInbound() { quotaInbound += 1; },
    reserveMidSegment: () => true,
    reserveFinal: () => true,
    finalRemaining: () => 10,
    hasPendingFinal: () => false,
    drainPendingFinalUpToBudget: () => [],
    prependPendingFinal: () => {},
    enqueuePendingFinal: () => {},
    clearPendingFinal: () => {},
  } satisfies OutboundQuota;
  const channel: ChannelBridgeChannel = {
    id: "fake",
    accountId: "account-1",
    send: (chatKey, message) => { outbound.push(message); expect(chatKey).toBe("chat-1"); },
    onEvent: (event) => { channelEvents.push(event); },
    outboundQuota: () => quota,
  };
  const runtime: BridgeRuntime = {
    id: "fake",
    accountId: "account-1",
    async start(input) { agent = input.agent; },
    stop() { runtimeStopped += 1; },
    outboundQuota: () => quota,
  };
  const terminalBus = createTerminalEventBus();
  const terminalService: TerminalService = {
    create: () => ({ terminalId: "terminal-1" }),
    attach: () => ({ ok: false }),
    write: () => {},
    resize: () => {},
    close: () => {},
    disposeAll: () => {},
  };

  const boot = await bootXacpxKernel({
    dbPath: join(root, "xacpx.sqlite"),
    stateDir: root,
    instanceId: "i1",
    workspaces: [{ name: "ws", cwd: root }],
    terminal: { service: terminalService, bus: terminalBus },
    desktop: {
      host: {
        open: () => ({ streamId: "stream-1", wsPath: "/desktop", expiresAt: Date.now() + 60_000, security: "none" }),
        close: async () => {},
      },
    },
    remote: {
      instances: () => [{ instanceId: "i1", online: true, capabilities: [] }],
      agents: () => [{ name: "codex", driver: "codex" }],
    },
    channelBridge: { turnTimeoutMs: 5_000 },
    schedulerPlugin: { tickMs: 5 },
    channels: [channel],
    channelRuntimes: [runtime],
    runtime: { createEngine: (options) => { engine.options = options as unknown as Record<string, unknown>; return engine; } },
  });

  const flat = createRpcClient((name, input) => boot.rpcGateway.dispatch(name, input));
  const pathClient = (path: string[]): any => new Proxy(function () {}, {
    get: (_target, key) => typeof key === "string" ? pathClient([...path, key]) : undefined,
    apply: (_target, _thisArg, args: unknown[]) => (flat as any)[path.join(".")](args[0]),
  });
  const client = pathClient([]) as Record<string, any>;
  const events: RealtimeEvent[] = [];
  boot.rpcGateway.subscribe((event) => events.push(event));
  expect(await boot.rpcGateway.handle({ name: "runtime.health.get", input: { instanceId: "i1" } })).toMatchObject({ ok: true });
  terminalBus.emit({ type: "terminal-output", terminalId: "terminal-1", seq: 4, data: "hello" });
  expect(events).toContainEqual(expect.objectContaining({
    type: "terminal.output", terminalId: "terminal-1", sequence: 4, dataBase64: Buffer.from("hello").toString("base64"),
  }));

  try {
    const names = boot.rpc.listManifest().map((rpc) => rpc.name);
    const coreNames = names.filter((name) => (CORE_RPC_NAMES as readonly string[]).includes(name));
    expect(coreNames).toHaveLength(56);
    expect(new Set(coreNames)).toEqual(new Set(CORE_RPC_NAMES));
    expect(names).toEqual(expect.arrayContaining([
      "plugin.scheduler.list",
      "plugin.scheduler.create",
      "plugin.scheduler.update",
      "plugin.scheduler.runNow",
      "plugin.scheduler.delete",
      "plugin.scheduler.toggle",
      "plugin.mcp.list",
      "plugin.mcp.call",
      "plugin.commands.list",
      "plugin.commands.exec",
    ]));
    expect(boot.commands.isKnownCommand("/schedule")).toBe(true);
    expect(boot.mcp.listTools().map((tool) => tool.name)).toEqual(expect.arrayContaining([
      "threads.list", "threads.send", "workspaces.list", "files.read", "files.write",
    ]));
    expect(agent).toBeDefined();
    expect(boot.rpc.has("threads.list")).toBe(true);

    const direct = await client.threads.create({ instanceId: "i1", kind: "direct", agent: "codex", workspace: "ws", title: "direct" });
    const session = await client.threads.create({ instanceId: "i1", kind: "session", agent: "codex", workspace: "ws", title: "session" });
    const group = await client.threads.create({ instanceId: "i1", kind: "group", agent: "codex", workspace: "ws", title: "group" });
    expect([direct.thread.kind, session.thread.kind, group.thread.kind]).toEqual(["direct", "session", "group"]);
    await client.participants.mutate({ instanceId: "i1", threadId: group.thread.id, action: "add", botId: "beta" });
    expect((await client.participants.list({ instanceId: "i1", threadId: group.thread.id })).members).toHaveLength(2);
    await client.policies.update({ instanceId: "i1", threadId: group.thread.id, collaboration: "roundtable" });
    expect((await client.policies.get({ instanceId: "i1", threadId: group.thread.id })).policy.collaboration).toBe("roundtable");

    const first = await client.turns.send({ instanceId: "i1", threadId: direct.thread.id, text: "hello", requestId: "run-1" });
    const terminal = await waitFor(async () => {
      const run = await client.turns.runs.get({ instanceId: "i1", threadId: direct.thread.id, runId: first.turn.id });
      return run.turn.state === "terminal" ? run : undefined;
    }, "first turn");
    expect(terminal.workItems[0]?.state).toBe("terminal");
    expect(events.some((event) => event.type === "thread.event" && event.event.kind === "trace")).toBe(true);

    const permissionRun = await client.turns.send({ instanceId: "i1", threadId: direct.thread.id, text: "permission please", requestId: "run-2" });
    const open = await waitFor(async () => {
      const list = await client.interactions.list({ instanceId: "i1" });
      return list.interactions.find((interaction) => interaction.status === "open" && interaction.turnId === permissionRun.turn.id);
    }, "open interaction");
    expect(events.some((event) => event.type === "interaction.updated")).toBe(true);
    await client.interactions.respond({ instanceId: "i1", interactionId: open.id, answer: "allow_once" });
    await waitFor(async () => {
      const run = await client.turns.runs.get({ instanceId: "i1", threadId: direct.thread.id, runId: permissionRun.turn.id });
      return run.turn.state === "terminal" ? run : undefined;
    }, "permission turn");

    const switched = await client.threads.switch.set({
      instanceId: "i1", threadId: direct.thread.id, expectedRevision: direct.thread.revision,
      target: { agent: "codex", model: "model-2" },
    });
    const switchedRun = await client.turns.send({ instanceId: "i1", threadId: direct.thread.id, text: "switch", requestId: "run-3" });
    await waitFor(async () => {
      const run = await client.turns.runs.get({ instanceId: "i1", threadId: direct.thread.id, runId: switchedRun.turn.id });
      return run.turn.state === "terminal" ? run : undefined;
    }, "switched turn");
    expect(engine.prompts.at(-1)?.model).toBe("model-2");
    expect(switched.thread.switchTarget?.model).toBe("model-2");

    const forked = await client.threads.fork({ instanceId: "i1", threadId: direct.thread.id, atRunId: switchedRun.turn.id });
    expect(forked.thread.id).not.toBe(direct.thread.id);
    expect((await client.threads.timeline.get({ instanceId: "i1", threadId: forked.thread.id })).events.length).toBeGreaterThan(0);

    const createdWorkspace = await client.workspaces.mutate({ instanceId: "i1", action: "create", name: "extra", cwd: extra });
    expect(createdWorkspace.workspace.name).toBe("extra");
    const extraThread = await client.threads.create({ instanceId: "i1", kind: "direct", agent: "codex", workspace: "extra", title: "extra" });
    const extraRun = await client.turns.send({ instanceId: "i1", threadId: extraThread.thread.id, text: "cwd", requestId: "run-extra" });
    await waitFor(async () => {
      const run = await client.turns.runs.get({ instanceId: "i1", threadId: extraThread.thread.id, runId: extraRun.turn.id });
      return run.turn.state === "terminal" ? run : undefined;
    }, "extra workspace turn");
    expect(engine.prompts.at(-1)?.cwd).toBe(extra);
    const path = join(extra, "hello.txt");
    const written = await client.files.write({ instanceId: "i1", path, content: "hello file" });
    expect(written.revision).toBeGreaterThan(0);
    expect((await client.files.read({ instanceId: "i1", path })).content).toBe("hello file");

    const demo = (ctx: import("cordis").Context) => {
      ctx.rpc.register(
        defineRpc("plugin.acme.ping", "acme", s.object({}), s.object({ pong: s.boolean() })),
        () => ({ pong: true }),
      );
    };
    demo.inject = ["rpc"];
    boot.plugins.register({ id: "acme", version: "1.0.0", component: demo });
    expect((await client.plugins.list({})).plugins[0]?.enabled).toBe(false);
    await client.plugins.set({ pluginId: "acme", enabled: true });
    await expect(boot.rpcGateway.dispatch("plugin.acme.ping", {})).resolves.toEqual({ pong: true });
    expect(events.some((event) => event.type === "plugin.changed" && event.pluginId === "acme")).toBe(true);
    await client.plugins.set({ pluginId: "acme", enabled: false });
    expect(boot.rpc.has("plugin.acme.ping")).toBe(false);

    expect(agent).toBeDefined();
    const response = await agent!.chat({
      accountId: "account-1",
      conversationId: "chat-1",
      text: "from channel",
      reply: async (text) => { replies.push(text); },
      metadata: { channel: "fake", channelMessageId: "message-1" },
    });
    expect(response.silent).toBe(true);
    expect(replies.join("")).toBe("echo:from channel");
    const promptCount = engine.prompts.length;
    const replayed = await agent!.chat({
      accountId: "account-1",
      conversationId: "chat-1",
      text: "from channel",
      metadata: { channel: "fake", channelMessageId: "message-1" },
    });
    expect(replayed.text).toBe("echo:from channel");
    expect(engine.prompts).toHaveLength(promptCount);
    const concurrent = await Promise.all([
      agent!.chat({ accountId: "account-1", conversationId: "chat-1", text: "one", reply: async (text) => { replies.push(text); }, metadata: { channel: "fake", channelMessageId: "message-2" } }),
      agent!.chat({ accountId: "account-1", conversationId: "chat-1", text: "two", reply: async (text) => { replies.push(text); }, metadata: { channel: "fake", channelMessageId: "message-3" } }),
    ]);
    expect(concurrent.every((answer) => answer.silent === true)).toBe(true);
    expect(replies.some((reply) => reply.endsWith("one"))).toBe(true);
    expect(replies.some((reply) => reply.endsWith("two"))).toBe(true);
    expect(quotaInbound).toBe(4);
    expect((await client.threads.list({ instanceId: "i1" })).items.length).toBeGreaterThanOrEqual(4);
    expect(channelEvents.some((event) => event.type === "thread.event")).toBe(true);
    expect(outbound).toEqual([]);

    expect((await client.settings.update({ instanceId: "i1", scope: "user", key: "theme", value: "dark" })).revision).toBe(1);
    expect((await client.settings.get({ instanceId: "i1", scope: "user", key: "theme" })).value).toBe("dark");
    expect((await client.workspaces.list({ instanceId: "i1" })).workspaces.some((workspace) => workspace.name === "extra")).toBe(true);
    expect((await client.remote.agents.list({ executionInstanceId: "i1" })).agents[0]?.name).toBe("codex");
    expect((await client.runtime.health.get({ instanceId: "i1" })).status.online).toBe(true);
    expect((await client.desktop.open({ instanceId: "i1" })).streamId).toBe("stream-1");
    await client.desktop.close({ instanceId: "i1", streamId: "stream-1" });
    expect((await client.threads.archive({ instanceId: "i1", threadId: session.thread.id, archived: true })).thread.status).toBe("archived");

    const statusEventCount = events.length;
    await boot.setInstanceId("i2");
    expect(boot.getInstanceId()).toBe("i2");
    await expect(boot.setInstanceId("  ")).rejects.toThrow("instanceId must not be empty");
    expect(await boot.rpcGateway.handle({ name: "runtime.health.get", input: { instanceId: "i2" } })).toMatchObject({
      ok: true,
      data: { status: { instanceId: "i2", online: true } },
    });
    expect(await boot.rpcGateway.handle({ name: "runtime.health.get", input: { instanceId: "i1" } })).toMatchObject({ ok: false });
    expect(events.slice(statusEventCount)).toContainEqual(expect.objectContaining({
      type: "runtime.status",
      status: expect.objectContaining({ instanceId: "i2", online: true }),
    }));
    expect(boot.rpc.has("plugin.scheduler.list")).toBe(true);
    expect(boot.commands.isKnownCommand("/schedule")).toBe(true);

    const paired = await client.threads.create({ instanceId: "i2", kind: "direct", agent: "codex", workspace: "ws", title: "paired" });
    const scheduled = await boot.rpc.dispatch("plugin.scheduler.create", {
      threadId: paired.thread.id,
      text: "paired schedule",
      trigger: { type: "interval", ms: 20 },
    }) as { job: { id: string; nextRunAt: number } };
    await waitFor(async () => {
      const page = await client.turns.runs.list({ instanceId: "i2", threadId: paired.thread.id, limit: 20 }) as { items: Array<{ requestId: string; state: string }> };
      return page.items.find((item) => item.requestId === `schedule:${scheduled.job.id}:${scheduled.job.nextRunAt}` && item.state === "terminal");
    }, "paired schedule");
    await boot.rpc.dispatch("plugin.scheduler.delete", { id: scheduled.job.id });
    const pairedTools = await boot.mcp.callTool("threads.list", {}, { instanceId: "i2" });
    expect(pairedTools.isError).not.toBe(true);
    expect(JSON.parse(pairedTools.content[0]!.text).items.some((thread: { id: string }) => thread.id === paired.thread.id)).toBe(true);
    const defaultMcp = await boot.rpcGateway.handle({ name: "plugin.mcp.call", input: { name: "threads.list", input: {} } }) as { ok: true; data: { result: { content: Array<{ text: string }> } } };
    expect(JSON.parse(defaultMcp.data.result.content[0]!.text).items.some((thread: { id: string }) => thread.id === paired.thread.id)).toBe(true);
    expect((await client.workspaces.list({ instanceId: "i2" })).workspaces.length).toBeGreaterThan(0);
    const pairedPath = join(root, "paired.txt");
    await client.files.write({ instanceId: "i2", path: pairedPath, content: "paired" });
    expect((await client.files.read({ instanceId: "i2", path: pairedPath })).content).toBe("paired");
  } finally {
    await boot.stop();
    await boot.stop();
    expect(engine.disposed).toBe(1);
    expect(runtimeStopped).toBe(1);
    await removeTemp(root);
  }
});
