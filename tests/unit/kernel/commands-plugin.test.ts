import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, test } from "bun:test";

import { bootXacpxKernel } from "../../../src/kernel/bootstrap.js";
import { splitChannelText, type BridgeRuntime } from "../../../src/kernel/channel-bridge.js";
import type { Agent } from "../../../src/channels/chat-agent.js";
import type { RuntimeEngineLike } from "../../../src/kernel/runtime-service.js";

function engine() {
  const prompts: Array<{ text: string }> = [];
  return {
    prompts,
    start() {},
    async dispose() {},
    async prompt(input: { text: string }) {
      prompts.push(input);
      return { text: `echo:${input.text}` };
    },
    async cancel() { return { cancelled: true, message: "cancelled" }; },
  } satisfies RuntimeEngineLike & { prompt(input: { text: string }): Promise<{ text: string }> };
}

test("CommandsPlugin runs built-ins through ChannelBridge and scopes third-party commands to their fiber", async () => {
  const root = mkdtempSync(join(tmpdir(), "xacpx-commands-"));
  const scratch = join(root, "scratch");
  mkdirSync(scratch);
  const runtime = engine();
  const replies: string[] = [];
  let agent: Agent | undefined;
  const fake: BridgeRuntime = {
    id: "fake",
    async start(input) { agent = input.agent; },
  };
  const boot = await bootXacpxKernel({
    dbPath: join(root, "xacpx.sqlite"),
    stateDir: root,
    instanceId: "i1",
    workspaces: [{ name: "ws", cwd: root }],
    runtime: { createEngine: () => runtime },
    config: { agents: { alpha: { driver: "codex" } }, workspaces: {}, channel: { ownerIds: [] } } as never,
    channelRuntimes: [fake],
    channelBridge: { agent: "claude", turnTimeoutMs: 5_000 },
    remote: {
      instances: () => [{ instanceId: "remote-1", online: true, capabilities: [] }],
      agents: () => [{ name: "alpha", driver: "codex" }],
    },
  });

  const run = async (text: string, messageId?: string): Promise<string> => {
    const result = await agent!.chat({
      accountId: "account-1",
      conversationId: "chat-1",
      text,
      reply: async (chunk) => { replies.push(chunk); },
      metadata: { channel: "fake", ...(messageId ? { channelMessageId: messageId } : {}) },
    });
    expect(result.silent).toBe(true);
    return replies.at(-1) ?? "";
  };
  const direct = (text: string, threadId?: string) => boot.commands.execute(text, { instanceId: "i1", threadId, workspace: "ws" });

  try {
    expect(boot.commands.list().map((command) => command.name)).toEqual(expect.arrayContaining([
      "/help", "/status", "/thread", "/model", "/effort", "/switch", "/cancel", "/ws", "/agents", "/plugins",
    ]));
    expect(agent!.isKnownCommand?.("/help")).toBe(true);
    expect(agent!.isKnownCommand?.("/unknown")).toBe(true);
    expect(splitChannelText("😀", 1)).toEqual(["😀"]);
    expect(await run("/status")).toContain("Thread: none");

    const created = await run("/thread new direct Demo", "command-1");
    expect(created).toContain("Created direct thread");
    expect(await run("/thread new direct Demo", "command-1")).toBe(created);
    const threads = await boot.rpc.dispatch("threads.list", { instanceId: "i1" }) as { items: Array<{ id: string; title: string }> };
    const directThread = threads.items.find((thread) => thread.title === "Demo")!;
    expect(directThread).toBeDefined();
    expect(threads.items.filter((thread) => thread.title === "Demo")).toHaveLength(1);
    expect((await boot.rpc.dispatch("participants.list", { instanceId: "i1", threadId: directThread.id }) as { members: unknown[] }).members).toHaveLength(1);
    const other = await boot.rpc.dispatch("threads.create", { instanceId: "i1", kind: "direct", agent: "codex", workspace: "ws", title: "Other" }) as { thread: { id: string } };
    expect(await run("/thread list")).not.toContain("Other");
    expect(await run("/thread use " + other.thread.id)).toContain("not bound to this chat");
    expect(await run("/model model-2")).toContain("Model set to model-2");
    const switched = await boot.rpc.dispatch("threads.get", { instanceId: "i1", threadId: directThread.id }) as { thread: { switchTarget?: { agent?: string } } };
    expect(switched.thread.switchTarget?.agent).toBe("claude");
    expect(await run("/status")).toContain("Model: model-2");
    expect(await run("/cancel")).toBe("No active run.");
    expect(await run("/plugins")).toContain("plugin-router  enabled");
    expect(runtime.prompts).toHaveLength(0);

    expect(await direct("/thread rename Renamed", directThread.id)).toMatchObject({ text: expect.stringContaining("Renamed thread") });
    expect(await direct("/effort high", directThread.id)).toMatchObject({ text: "Effort set to high." });
    expect(await direct("/switch codex model-3 high", directThread.id)).toMatchObject({ text: "Switched to codex model-3" });
    const forked = await direct("/thread fork", directThread.id);
    expect(forked?.threadId).toBeDefined();
    expect(await direct("/thread use " + forked!.threadId)).toMatchObject({ threadId: forked!.threadId });
    expect(await direct("/session list")).toMatchObject({ text: expect.stringContaining("Renamed") });
    expect(await direct("/thread clear", forked!.threadId)).toMatchObject({ text: expect.stringContaining("Cleared thread history") });
    expect(await direct("/thread archive", forked!.threadId)).toMatchObject({ text: expect.stringContaining("Archived thread") });
    expect(await direct("/thread delete", forked!.threadId)).toMatchObject({ text: expect.stringContaining("confirm") });
    expect(await direct("/thread delete confirm", forked!.threadId)).toMatchObject({ text: expect.stringContaining("Deleted thread") });
    expect(await direct("/stop", directThread.id)).toMatchObject({ text: "No active run." });

    expect(await direct("/workspace list")).toMatchObject({ text: expect.stringContaining(root) });
    expect(await direct("/ws create scratch " + scratch)).toMatchObject({ text: "Created workspace scratch." });
    expect(await direct("/ws rename scratch scratch2")).toMatchObject({ text: expect.stringContaining("Renamed workspace") });
    expect(await direct("/ws remove scratch2")).toMatchObject({ text: "Removed workspace scratch2." });
    expect(await direct("/agents")).toMatchObject({ text: expect.stringContaining("alpha (codex)") });

    const acme = (ctx: import("cordis").Context) => {
      ctx.commands.register(
        { name: "/acme", description: "Third-party command", args: [{ name: "value", required: true }] },
        (command) => `acme:${command.args[0]}`,
      );
    };
    acme.inject = ["commands"];
    boot.plugins.register({ id: "acme", version: "1.0.0", component: acme });
    expect(await run("/plugins enable acme")).toContain("enabled");
    expect(await direct("/help")).toMatchObject({ text: expect.stringContaining("/acme") });
    expect(await direct('/acme "hello world"')).toEqual({ text: "acme:hello world" });
    expect(await run("/plugins disable acme")).toContain("disabled");
    expect(await direct("/help")).toMatchObject({ text: expect.not.stringContaining("/acme") });
    expect(await direct("/acme hello")).toBeUndefined();

    await run("/thread new direct First", "command-a");
    await run("/thread new direct Second", "command-b");
    await run("/thread new direct First", "command-a");
    expect(await run("/status")).toContain("Second");
    expect(await run("/thread archive")).toContain("Archived thread");
    expect(await run("/status")).toContain("Thread: none");

    const unknown = await agent!.chat({ accountId: "account-1", conversationId: "chat-1", text: "/unknown" });
    expect(unknown.text).toBe("echo:/unknown");
    const ordinary = await agent!.chat({ accountId: "account-1", conversationId: "chat-1", text: "hello" });
    expect(ordinary.text.endsWith("hello")).toBe(true);
    expect(runtime.prompts).toHaveLength(2);
  } finally {
    await boot.stop();
    for (let attempt = 0; attempt < 20; attempt += 1) {
      try { rmSync(root, { recursive: true, force: true }); break; } catch { await Bun.sleep(25); }
    }
  }
});

test("/model and /effort keep the current execution machine", async () => {
  const root = mkdtempSync(join(tmpdir(), "xacpx-commands-machine-"));
  const runtime = engine();
  const boot = await bootXacpxKernel({
    dbPath: join(root, "xacpx.sqlite"),
    stateDir: root,
    instanceId: "i1",
    workspaces: [{ name: "ws", cwd: root }],
    runtime: { createEngine: () => runtime },
    config: { agents: { alpha: { driver: "codex" } }, workspaces: {}, channel: { ownerIds: [] } } as never,
    schedulerPlugin: false,
    mcpPlugin: false,
    marketPlugin: false,
    webShellPlugin: false,
    autoUpdate: false,
  });
  try {
    const created = await boot.rpc.dispatch("threads.create", {
      instanceId: "i1", kind: "session", agent: "alpha", workspace: "ws", title: "Remote model",
    }) as { thread: { id: string; revision: number } };
    const switched = await boot.rpc.dispatch("threads.switch.set", {
      instanceId: "i1",
      threadId: created.thread.id,
      expectedRevision: created.thread.revision,
      target: { agent: "alpha", executionInstanceId: "remote-1" },
    }) as { thread: { revision: number } };
    expect(await boot.commands.execute("/model model-2", { instanceId: "i1", threadId: created.thread.id }))
      .toMatchObject({ text: "Model set to model-2." });
    const afterModel = await boot.rpc.dispatch("threads.get", {
      instanceId: "i1", threadId: created.thread.id,
    }) as { thread: { switchTarget?: { agent?: string; model?: string; executionInstanceId?: string } } };
    expect(afterModel.thread.switchTarget).toEqual({
      agent: "alpha",
      model: "model-2",
      executionInstanceId: "remote-1",
    });
    expect(await boot.commands.execute("/effort high", { instanceId: "i1", threadId: created.thread.id }))
      .toMatchObject({ text: "Effort set to high." });
    const afterEffort = await boot.rpc.dispatch("threads.get", {
      instanceId: "i1", threadId: created.thread.id,
    }) as { thread: { switchTarget?: { agent?: string; model?: string; effort?: string; executionInstanceId?: string } } };
    expect(afterEffort.thread.switchTarget).toEqual({
      agent: "alpha",
      model: "model-2",
      effort: "high",
      executionInstanceId: "remote-1",
    });
    expect(switched.thread.revision).toBe(created.thread.revision + 1);
  } finally {
    await boot.stop();
    for (let attempt = 0; attempt < 20; attempt += 1) {
      try { rmSync(root, { recursive: true, force: true }); break; } catch { await Bun.sleep(25); }
    }
  }
});
