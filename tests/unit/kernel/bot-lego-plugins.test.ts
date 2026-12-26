import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, test } from "bun:test";
import { createRpcGateway } from "../../../packages/control-bridge/src/rpc-gateway.js";
import type { Context } from "cordis";

import type { EnginePromptInput } from "../../../src/bridge/engine/runtime-engine-contract.js";
import {
  bootXacpxKernel,
  type BootedXacpxKernel,
} from "../../../src/kernel/bootstrap.js";
import {
  OFFICIAL_BOT_PLUGIN_IDS,
} from "../../../src/kernel/plugins/bot-lego/index.js";
import type { RuntimeEngineLike } from "../../../src/kernel/runtime-service.js";
import type { ThreadsPlugin } from "../../../src/threads/plugin/threads-plugin.js";
import {
  type PluginTurnScope,
  type ThreadAfterTurnEvent,
  type ThreadRouteDecision,
  type ThreadRouteSnapshot,
  type ThreadTurnBeforeEvent,
} from "../../../src/threads/types.js";

interface MockEngine extends RuntimeEngineLike {
  options: Record<string, unknown>;
  prompts: EnginePromptInput[];
  start(): void;
  dispose(): Promise<void>;
  prompt(input: EnginePromptInput, onEvent?: (event: unknown) => void): Promise<{ text: string }>;
  cancel(): Promise<{ cancelled: boolean; message: string }>;
}

const roots: string[] = [];
const open = new Set<BootedXacpxKernel>();

function rootDir(): string {
  const root = mkdtempSync(join(tmpdir(), "xacpx-bot-lego-"));
  roots.push(root);
  return root;
}

function mockEngine(prompts: EnginePromptInput[]): MockEngine {
  return {
    options: {},
    prompts,
    start() {},
    async dispose() {},
    async prompt(input) {
      prompts.push(input);
      if (input.text.includes("[[fail]]")) throw new Error("engine failed on purpose");
      return { text: `done:${input.text}` };
    },
    async cancel() { return { cancelled: true, message: "cancelled" }; },
  };
}

async function start(root = rootDir(), extra: Partial<Parameters<typeof bootXacpxKernel>[0]> = {}) {
  const prompts: EnginePromptInput[] = [];
  const boot = await bootXacpxKernel({
    instanceId: "i1",
    stateDir: root,
    dbPath: join(root, "db.sqlite"),
    workspaces: [{ name: "ws", cwd: root }],
    runtime: { createEngine: () => mockEngine(prompts) },
    scheduler: { intervalMs: 5, leaseMs: 5_000 },
    schedulerPlugin: false,
    mcpPlugin: false,
    marketPlugin: false,
    webShellPlugin: false,
    ...extra,
  });
  open.add(boot);
  return { boot, prompts, root };
}

async function stop(boot: BootedXacpxKernel): Promise<void> {
  open.delete(boot);
  await boot.stop();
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

afterEach(async () => {
  for (const boot of [...open]) await stop(boot).catch(() => {});
  for (const root of roots.splice(0)) await removeTemp(root);
});

async function waitTerminal(boot: BootedXacpxKernel, threadId: string, runId: string): Promise<void> {
  for (let index = 0; index < 400; index += 1) {
    const result = await boot.rpc.dispatch("turns.runs.get", { instanceId: "i1", threadId, runId }) as {
      turn: { state: string };
    };
    if (result.turn.state === "terminal") return;
    await Bun.sleep(5);
  }
  throw new Error("turn did not become terminal");
}

async function send(boot: BootedXacpxKernel, threadId: string, text: string, requestId: string): Promise<string> {
  const result = await boot.rpc.dispatch("turns.send", {
    instanceId: "i1",
    threadId,
    text,
    requestId,
  }) as { turn: { id: string } };
  const turnId = result.turn.id;
  await waitTerminal(boot, threadId, turnId);
  return turnId;
}

async function listMembers(boot: BootedXacpxKernel, threadId: string) {
  return (await boot.rpc.dispatch("participants.list", { instanceId: "i1", threadId }) as {
    members: Array<{ id: string; profileId: string; role: string; memoryCursor: string }>;
  }).members;
}

async function createDirect(boot: BootedXacpxKernel, title = "Direct") {
  return (await boot.rpc.dispatch("threads.create", {
    instanceId: "i1",
    kind: "direct",
    agent: "alpha",
    title,
  }) as { thread: { id: string } }).thread;
}

function routeCandidates() {
  return [
    { memberId: "m-alpha", profileId: "p-alpha", name: "Alpha", agent: "alpha", role: "lead" },
    { memberId: "m-beta", profileId: "p-beta", name: "Beta", agent: "beta", role: "member" },
  ];
}

function routeSnapshot(overrides: Partial<ThreadRouteSnapshot>): ThreadRouteSnapshot {
  return {
    threadId: "t-route",
    turnId: "u-route",
    kind: "group",
    clearEpoch: 0,
    threadRevision: 1,
    turnRevision: 1,
    text: "hello",
    policy: { routing: "automatic", collaboration: "roundtable" },
    requestedMemberIds: [],
    candidates: routeCandidates(),
    ...overrides,
  };
}

function routing(boot: BootedXacpxKernel) {
  return (boot as unknown as { threads: ThreadsPlugin }).threads.routing as ThreadsPlugin["routing"] & {
    decide(snapshot: ThreadRouteSnapshot): Promise<ThreadRouteDecision>;
  };
}

function manualScope(threadId: string, memberId: string, suffix: string): PluginTurnScope {
  return {
    threadId,
    turnId: `turn-${suffix}`,
    workItemId: `work-${suffix}`,
    attemptId: `attempt-${suffix}`,
    memberId,
    clearEpoch: 0,
    attemptGeneration: 1,
  };
}

function beforeEvent(scope: PluginTurnScope, text: string): ThreadTurnBeforeEvent {
  return {
    ...scope,
    input: { text },
    profile: { id: "manual-profile", name: "Manual", agent: "alpha" },
    annotations: {},
  };
}

async function emitBefore(boot: BootedXacpxKernel, event: ThreadTurnBeforeEvent): Promise<void> {
  await (boot as unknown as { parallel(name: string, value: unknown): Promise<void> }).parallel("thread/turn.before", event);
}

async function emitAfter(boot: BootedXacpxKernel, event: ThreadAfterTurnEvent): Promise<void> {
  await (boot as unknown as { parallel(name: string, value: unknown): Promise<void> }).parallel("thread/after-turn", event);
}

describe("official Bot Lego plugins", () => {
  test("router is the default provider and follows plugin enable/disable", async () => {
    const { boot } = await start();
    const port = routing(boot);
    const listed = await boot.rpc.dispatch("plugins.list", {}) as {
      plugins: Array<{ id: string; enabled: boolean; rpcs: Array<{ name: string }> }>;
    };
    const botPlugins = listed.plugins.filter((plugin) => OFFICIAL_BOT_PLUGIN_IDS.has(plugin.id));
    // Wave 4A: the six bot-lego fragments are one plugin-bots domain.
    expect(botPlugins).toHaveLength(0);
    expect(listed.plugins.find((plugin) => plugin.id === "plugin-bots")?.enabled).toBe(true);
    expect(listed.plugins.every((plugin) => plugin.enabled)).toBe(true);
    const rpcNames = (pluginId: string) => listed.plugins.find((plugin) => plugin.id === pluginId)
      ?.rpcs.map((rpc) => rpc.name) ?? [];
    expect(rpcNames("plugin-bots")).toEqual(expect.arrayContaining([
      "plugin.persona_bot.presets", "plugin.persona_bot.create",
    ]));
    expect(rpcNames("plugin-bots")).toEqual(expect.arrayContaining([
      "plugin.bot_caps.packs", "plugin.bot_caps.todos.list", "plugin.bot_caps.routines.upsert",
    ]));
    expect(rpcNames("plugin-bots")).toContain("plugin.memory.status");
    expect(rpcNames("plugin-bots")).toEqual(expect.arrayContaining([
      "plugin.group.templates", "plugin.group.create",
    ]));
    expect(rpcNames("plugin-bots")).toContain("plugin.topic.create");

    expect(await port.decide(routeSnapshot({ kind: "direct", target: { agent: "beta" } })))
      .toEqual({ kind: "select", memberIds: ["m-beta"] });
    expect(await port.decide(routeSnapshot({ text: "@beta please review" })))
      .toEqual({ kind: "select", memberIds: ["m-beta"] });
    expect(await port.decide(routeSnapshot({ text: "roundtable" })))
      .toEqual({ kind: "select", memberIds: ["m-alpha", "m-beta"] });
    expect(await port.decide(routeSnapshot({ text: "one lead", policy: { collaboration: "none" } })))
      .toEqual({ kind: "select", memberIds: ["m-alpha"] });

    const customRouter = (ctx: Context) => {
      const threads = ctx.threads as unknown as ThreadsPlugin;
      ctx.effect(() => threads.routing.register(
        () => ({ kind: "select", memberIds: ["m-alpha"] }),
        { priority: 0, pluginId: "custom-router" },
      ), "custom-router");
    };
    customRouter.inject = ["threads"] as const;
    boot.plugins.register({
      id: "custom-router",
      name: "Custom router",
      version: "1.0.0",
      component: customRouter,
    });
    await boot.plugins.set("custom-router", true);
    expect(await port.decide(routeSnapshot({ text: "@beta" })))
      .toEqual({ kind: "select", memberIds: ["m-alpha"] });
    await boot.plugins.set("custom-router", false);
    expect(await port.decide(routeSnapshot({ text: "@beta" })))
      .toEqual({ kind: "select", memberIds: ["m-beta"] });

    await boot.plugins.set("plugin-bots", false);
    expect(await port.decide(routeSnapshot({ text: "@beta" }))).toEqual({ kind: "pass" });
    await boot.plugins.set("plugin-bots", true);
    expect(await port.decide(routeSnapshot({ text: "@beta" })))
      .toEqual({ kind: "select", memberIds: ["m-beta"] });
  });

  test("persona instructions reach the provider prompt without rewriting history", async () => {
    const { boot, prompts } = await start();
    const created = await boot.rpc.dispatch("plugin.persona_bot.create", {
      name: "Pirate",
      agent: "alpha",
      instructions: "You are a concise pirate.",
      title: "Pirate bot",
    }) as { thread: { id: string; kind: string }; members: Array<{ profileId: string }> };
    expect(created.thread.kind).toBe("direct");
    expect(created.members).toHaveLength(1);
    await boot.rpc.dispatch("policies.update", { instanceId: "i1", threadId: created.thread.id, memory: "off" });

    await send(boot, created.thread.id, "hello", "persona-1");
    expect(prompts.at(-1)?.text).toContain("[BOT PERSONA");
    expect(prompts.at(-1)?.text).toContain("You are a concise pirate.");
    expect(prompts.at(-1)?.text).toContain("hello");

    const timeline = await boot.rpc.dispatch("threads.timeline.get", {
      instanceId: "i1",
      threadId: created.thread.id,
    }) as { events: Array<{ kind: string; payload: { text?: string } }> };
    expect(timeline.events.find((event) => event.kind === "message")?.payload.text).toBe("hello");

    await boot.plugins.set("plugin-bots", false);
    await send(boot, created.thread.id, "again", "persona-2");
    expect(prompts.at(-1)?.text).toBe("again");
  });

  test("thread settings persist in DTOs and drive the next turn", async () => {
    const { boot, prompts } = await start();
    const created = await boot.rpc.dispatch("plugin.persona_bot.create", {
      name: "Editable",
      agent: "alpha",
      instructions: "Old rule",
      avatar: "old-avatar",
      title: "Editable bot",
    }) as { thread: { id: string } };
    await boot.rpc.dispatch("policies.update", { instanceId: "i1", threadId: created.thread.id, memory: "off" });

    const current = await boot.rpc.dispatch("threads.get", { instanceId: "i1", threadId: created.thread.id }) as {
      thread: { revision: number };
    };
    const updated = await boot.rpc.dispatch("threads.update", {
      instanceId: "i1",
      threadId: created.thread.id,
      settings: { avatar: "new-avatar", instructions: "New rule" },
      expectedRevision: current.thread.revision,
    }) as { thread: { settings?: Record<string, unknown> } };
    expect(updated.thread.settings).toEqual({ avatar: "new-avatar", instructions: "New rule", permissionMode: "auto" });

    const listed = await boot.rpc.dispatch("threads.list", { instanceId: "i1" }) as {
      items: Array<{ id: string; settings?: Record<string, unknown> }>;
    };
    expect(listed.items.find((thread) => thread.id === created.thread.id)?.settings)
      .toEqual({ avatar: "new-avatar", instructions: "New rule", permissionMode: "auto" });
    const fetched = await boot.rpc.dispatch("threads.get", { instanceId: "i1", threadId: created.thread.id }) as {
      thread: { settings?: Record<string, unknown> };
    };
    expect(fetched.thread.settings).toEqual({ avatar: "new-avatar", instructions: "New rule", permissionMode: "auto" });

    await send(boot, created.thread.id, "hello", "settings-1");
    expect(prompts.at(-1)?.text).toContain("New rule");
    expect(prompts.at(-1)?.text).not.toContain("Old rule");
  });

  test("thread settings isolate instructions between direct bots sharing a profile", async () => {
    const { boot, prompts } = await start();
    const create = async (title: string) => (await boot.rpc.dispatch("threads.create", {
      instanceId: "i1", kind: "direct", agent: "codex", title,
    }) as { thread: { id: string } }).thread;
    const first = await create("Bot A");
    const second = await create("Bot B");
    const [firstMember, secondMember] = [
      (await listMembers(boot, first.id))[0]!,
      (await listMembers(boot, second.id))[0]!,
    ];
    expect(firstMember.profileId).toBe(secondMember.profileId);
    await boot.rpc.dispatch("policies.update", { instanceId: "i1", threadId: first.id, memory: "off" });
    await boot.rpc.dispatch("policies.update", { instanceId: "i1", threadId: second.id, memory: "off" });

    const current = await boot.rpc.dispatch("threads.get", { instanceId: "i1", threadId: first.id }) as {
      thread: { revision: number };
    };
    await boot.rpc.dispatch("threads.update", {
      instanceId: "i1",
      threadId: first.id,
      settings: { persona: "Only A", instructions: "ONLY_A" },
      expectedRevision: current.thread.revision,
    });

    await send(boot, first.id, "hello A", "shared-profile-a");
    expect(prompts.at(-1)?.text).toContain("ONLY_A");
    expect(prompts.at(-1)?.text).toContain("[BOT PERSONA — Only A]");

    await send(boot, second.id, "hello B", "shared-profile-b");
    expect(prompts.at(-1)?.text).toBe("hello B");
    expect(prompts.at(-1)?.text).not.toContain("ONLY_A");
  });

  test("group thread settings carry each enabled member's avatar and profile", async () => {
    const { boot } = await start();
    const first = await boot.rpc.dispatch("plugin.persona_bot.create", {
      name: "Bot A", agent: "codex", avatar: "profile-a", title: "Bot A",
    }) as { thread: { id: string }; members: Array<{ profileId: string }> };
    const second = await boot.rpc.dispatch("plugin.persona_bot.create", {
      name: "Bot B", agent: "codex", avatar: "profile-b", title: "Bot B",
    }) as { thread: { id: string }; members: Array<{ profileId: string }> };
    const current = await boot.rpc.dispatch("threads.get", { instanceId: "i1", threadId: first.thread.id }) as {
      thread: { revision: number };
    };
    await boot.rpc.dispatch("threads.update", {
      instanceId: "i1", threadId: first.thread.id, settings: { avatar: "thread-a" }, expectedRevision: current.thread.revision,
    });

    const group = await boot.rpc.dispatch("plugin.group.create", {
      title: "Avatar Group",
      members: [
        { profileId: first.members[0]!.profileId, role: "lead" },
        { profileId: second.members[0]!.profileId, role: "member" },
      ],
    }) as { thread: { id: string } };
    const groupCurrent = await boot.rpc.dispatch("threads.get", { instanceId: "i1", threadId: group.thread.id }) as {
      thread: { revision: number };
    };
    await boot.rpc.dispatch("threads.update", {
      instanceId: "i1", threadId: group.thread.id, settings: { custom: "keep" }, expectedRevision: groupCurrent.thread.revision,
    });
    const listed = await boot.rpc.dispatch("threads.list", { instanceId: "i1" }) as {
      items: Array<{ id: string; settings?: Record<string, unknown> }>;
    };
    const row = listed.items.find((thread) => thread.id === group.thread.id);
    expect(row?.settings?.custom).toBe("keep");
    expect(row?.settings?.members).toEqual([
      expect.objectContaining({ profileId: first.members[0]!.profileId, name: "Bot A", driver: "codex", role: "lead", avatar: "thread-a" }),
      expect.objectContaining({ profileId: second.members[0]!.profileId, name: "Bot B", driver: "codex", role: "member", avatar: "profile-b" }),
    ]);
    const fetched = await boot.rpc.dispatch("threads.get", { instanceId: "i1", threadId: group.thread.id }) as {
      thread: { settings?: Record<string, unknown> };
    };
    expect(fetched.thread.settings?.members).toEqual(row?.settings?.members);
  });

  test("persona create is atomic and its presets disappear with the plugin", async () => {
    const { boot } = await start();
    const presets = await boot.rpc.dispatch("plugin.persona_bot.presets", {}) as {
      presets: Array<{ id: string; name: string; instructions: string }>;
    };
    expect(presets.presets.map((preset) => preset.id)).toEqual(expect.arrayContaining([
      "architect", "reviewer", "researcher", "debugger",
    ]));
    expect(presets.presets.every((preset) => preset.instructions.length > 0)).toBe(true);

    const before = await boot.rpc.dispatch("threads.list", { instanceId: "i1" }) as { items: unknown[] };
    await expect(boot.rpc.dispatch("plugin.persona_bot.create", {
      name: "Broken",
      agent: "alpha",
      workspaceId: "ws_missing",
    })).rejects.toThrow();
    const after = await boot.rpc.dispatch("threads.list", { instanceId: "i1" }) as { items: unknown[] };
    expect(after.items).toHaveLength(before.items.length);

    await boot.plugins.set("plugin-bots", false);
    await expect(boot.rpc.dispatch("plugin.persona_bot.presets", {})).rejects.toMatchObject({ code: "unknown-rpc" });
    await boot.plugins.set("plugin-bots", true);
    await expect(boot.rpc.dispatch("plugin.persona_bot.presets", {})).resolves.toBeDefined();
  });

  test("memory defaults to on and advances only after a completed turn", async () => {
    const { boot, prompts } = await start();
    const thread = await createDirect(boot, "Memory");
    const member = (await listMembers(boot, thread.id))[0]!;
    const defaultStatus = await boot.rpc.dispatch("plugin.memory.status", { threadId: thread.id }) as { policy: string };
    expect(defaultStatus.policy).toBe("on");

    await send(boot, thread.id, "first", "memory-1");
    await send(boot, thread.id, "second", "memory-2");
    expect(prompts.at(-1)?.text).toContain("[Conversation memory]");
    expect(prompts.at(-1)?.text).toContain("first");
    expect(prompts.at(-1)?.text).toContain("second");
    const status = await boot.rpc.dispatch("plugin.memory.status", { threadId: thread.id }) as {
      memoryCursor: number;
      policy: string;
      pending: unknown[];
    };
    expect(status.policy).toBe("on");
    expect(status.memoryCursor).toBeGreaterThan(0);
    expect(status.pending).toHaveLength(0);

    const cursor = status.memoryCursor;
    for (const suffix of ["failed", "cancelled", "indeterminate"]) {
      const scope = manualScope(thread.id, member.id, suffix);
      await emitBefore(boot, beforeEvent(scope, "later"));
      await emitAfter(boot, { ...scope, status: suffix as "failed" | "cancelled" | "indeterminate" });
      const next = await boot.rpc.dispatch("plugin.memory.status", { threadId: thread.id }) as { memoryCursor: number };
      expect(next.memoryCursor).toBe(cursor);
    }

    const offThread = await createDirect(boot, "No memory");
    const offMember = (await listMembers(boot, offThread.id))[0]!;
    await boot.rpc.dispatch("policies.update", { instanceId: "i1", threadId: offThread.id, memory: "off" });
    await send(boot, offThread.id, "plain", "memory-off");
    expect(prompts.at(-1)?.text).toBe("plain");
    const offStatus = await boot.rpc.dispatch("plugin.memory.status", { threadId: offThread.id }) as { memoryCursor: number; policy: string };
    expect(offStatus).toEqual(expect.objectContaining({ policy: "off", memoryCursor: 0 }));
    const offBefore = beforeEvent(manualScope(offThread.id, offMember.id, "off"), "still plain");
    await emitBefore(boot, offBefore);
    expect(offBefore.input.text).toBe("still plain");
    expect(offBefore.annotations).toEqual({});
  });

  test("clearing a default-on thread never re-injects pre-clear history", async () => {
    const { boot, prompts } = await start();
    const thread = await createDirect(boot, "Cleared memory");
    const member = (await listMembers(boot, thread.id))[0]!;
    await send(boot, thread.id, "before-clear", "clear-1");
    expect(prompts.at(-1)?.text).toBe("before-clear");

    const current = await boot.rpc.dispatch("threads.get", { instanceId: "i1", threadId: thread.id }) as {
      thread: { revision: number };
    };
    const cleared = await boot.rpc.dispatch("threads.update", {
      instanceId: "i1",
      threadId: thread.id,
      settings: { clear: true },
      expectedRevision: current.thread.revision,
    }) as { thread: { clearEpoch: number } };

    await send(boot, thread.id, "after-clear", "clear-2");
    expect(prompts.at(-1)?.text).toBe("after-clear");
    const memory = (boot as unknown as { threads: ThreadsPlugin }).threads.memory;
    const page = memory.snapshot({
      ...manualScope(thread.id, member.id, "after-clear"),
      clearEpoch: cleared.thread.clearEpoch,
    }, 200);
    expect(page.events.every((event) => event.seq > page.cursor)).toBe(true);
    expect(page.events.some((event) => JSON.stringify(event.payload).includes("before-clear"))).toBe(false);
  });

  test("disabling memory stops injection and keeps the committed cursor", async () => {
    const { boot, prompts } = await start();
    const thread = await createDirect(boot, "Memory cursor");
    await boot.rpc.dispatch("policies.update", { instanceId: "i1", threadId: thread.id, memory: "on" });
    const member = (await listMembers(boot, thread.id))[0]!;
    await send(boot, thread.id, "first", "cursor-1");
    await send(boot, thread.id, "second", "cursor-2");
    const beforeDisable = Number((await listMembers(boot, thread.id))[0]!.memoryCursor);
    expect(beforeDisable).toBeGreaterThan(0);

    await boot.plugins.set("plugin-bots", false);
    await send(boot, thread.id, "third", "cursor-3");
    expect(prompts.at(-1)?.text).toBe("third");
    expect(Number((await listMembers(boot, thread.id))[0]!.memoryCursor)).toBe(beforeDisable);
    await boot.plugins.set("plugin-bots", true);
    const status = await boot.rpc.dispatch("plugin.memory.status", { threadId: thread.id, memberId: member.id }) as { memoryCursor: number };
    expect(status.memoryCursor).toBe(beforeDisable);
  });

  test("group and topic create atomically, then remain readable without their plugin RPCs", async () => {
    const { boot, prompts } = await start();
    const templates = await boot.rpc.dispatch("plugin.group.templates", {}) as { templates: Array<{ id: string }> };
    expect(templates.templates.map((template) => template.id)).toEqual(expect.arrayContaining(["code-review", "roundtable"]));

    const group = await boot.rpc.dispatch("plugin.group.create", {
      title: "Review group",
      policy: { routing: "automatic", collaboration: "roundtable", memory: "off" },
      members: [
        { name: "Author", agent: "alpha" },
        { name: "Reviewer", agent: "beta" },
      ],
    }) as { thread: { id: string; kind: string; parentThreadId?: string }; members: Array<{ profileId: string }> };
    expect(group.thread.kind).toBe("group");
    expect(group.members).toHaveLength(2);
    const roles = (await listMembers(boot, group.thread.id)).map((member) => member.role);
    expect(roles).toContain("lead");
    expect(roles).toContain("member");
    expect(roles).toHaveLength(2);

    const topic = await boot.rpc.dispatch("plugin.topic.create", {
      parentThreadId: group.thread.id,
      title: "Follow-up",
      handoffMode: "summary",
    }) as { thread: { id: string; kind: string; parentThreadId?: string }; members: Array<{ profileId: string }> };
    expect(topic.thread.kind).toBe("topic");
    expect(topic.thread.parentThreadId).toBe(group.thread.id);
    expect(topic.members).toHaveLength(2);
    const topicPolicy = (boot as unknown as { threads: ThreadsPlugin }).threads.core.getThread(topic.thread.id).policy.handoff;
    expect(topicPolicy).toMatchObject({ mode: "summary", sourceThreadId: group.thread.id });

    const countBefore = (await boot.rpc.dispatch("threads.list", { instanceId: "i1" }) as { items: unknown[] }).items.length;
    await expect(boot.rpc.dispatch("plugin.group.create", {
      title: "Duplicate",
      members: [
        { profileId: group.members[0]!.profileId },
        { profileId: group.members[0]!.profileId },
      ],
    })).rejects.toThrow();
    expect((await boot.rpc.dispatch("threads.list", { instanceId: "i1" }) as { items: unknown[] }).items.length).toBe(countBefore);

    await boot.plugins.set("plugin-bots", false);
    await expect(boot.rpc.dispatch("plugin.group.templates", {})).rejects.toMatchObject({ code: "unknown-rpc" });
    await expect(boot.rpc.dispatch("plugin.topic.create", { parentThreadId: group.thread.id }))
      .rejects.toMatchObject({ code: "unknown-rpc" });

    const stored = await boot.rpc.dispatch("threads.get", { instanceId: "i1", threadId: group.thread.id }) as {
      thread: { id: string; kind: string };
    };
    expect(stored.thread.kind).toBe("group");
    // Wave 4A: the whole bots domain is off, so group routing degraded to
    // the kernel default. The thread itself must stay fully usable.
    const before = prompts.length;
    await send(boot, group.thread.id, "still works", "group-1");
    expect(prompts.length).toBeGreaterThan(before);
  });

  test("disabling an official plugin survives a kernel restart and leaves thread data intact", async () => {
    const root = rootDir();
    const first = await start(root);
    const created = await first.boot.rpc.dispatch("plugin.persona_bot.create", {
      name: "Persistent",
      agent: "alpha",
      instructions: "Keep this profile.",
      title: "Persistent bot",
    }) as { thread: { id: string } };
    await first.boot.plugins.set("plugin-bots", false);
    await stop(first.boot);

    const state = JSON.parse(readFileSync(join(root, "plugins", "builtin-plugins.json"), "utf8")) as { disabled: string[] };
    expect(state.disabled).toContain("plugin-bots");

    const second = await start(root);
    const listed = await second.boot.rpc.dispatch("plugins.list", {}) as {
      plugins: Array<{ id: string; enabled: boolean }>;
    };
    expect(listed.plugins.find((plugin) => plugin.id === "plugin-bots")?.enabled).toBe(false);
    expect(listed.plugins.filter((plugin) => OFFICIAL_BOT_PLUGIN_IDS.has(plugin.id) && plugin.id !== "plugin-bots")
      .every((plugin) => plugin.enabled)).toBe(true);
    await expect(second.boot.rpc.dispatch("plugin.persona_bot.create", { name: "Nope", agent: "alpha" }))
      .rejects.toMatchObject({ code: "unknown-rpc" });
    const restored = await second.boot.rpc.dispatch("threads.get", { instanceId: "i1", threadId: created.thread.id }) as {
      thread: { id: string; title: string };
    };
    expect(restored.thread.title).toBe("Persistent bot");
  });

  test("the market block persists the same official plugin state", async () => {
    const root = rootDir();
    const first = await start(root, { marketPlugin: undefined });
    await first.boot.plugins.set("plugin-bots", false);
    await stop(first.boot);

    const second = await start(root, { marketPlugin: undefined });
    const listed = await second.boot.rpc.dispatch("plugins.list", {}) as {
      plugins: Array<{ id: string; enabled: boolean }>;
    };
    expect(listed.plugins.find((plugin) => plugin.id === "plugin-bots")?.enabled).toBe(false);
  });

  test("a memory database can keep official plugin state in memory", async () => {
    const root = rootDir();
    const { boot } = await start(root, { dbPath: ":memory:", persistBuiltinPlugins: false });
    await boot.plugins.set("plugin-bots", false);
    expect(existsSync(join(root, "plugins", "builtin-plugins.json"))).toBe(false);
  });

  test("plugin RPCs flow through local and relay-shaped gateways and disappear when disabled", async () => {
    const { boot } = await start();
    const relay = createRpcGateway({ rpc: boot.rpc });

    const local = await boot.rpcGateway.handle({ name: "plugin.persona_bot.presets", input: {} });
    expect(local.ok).toBe(true);
    const remote = await relay.handle({ name: "plugin.persona_bot.presets", input: {} });
    expect(remote.ok).toBe(true);
    const schema = boot.rpcGateway.listRpcSchema();
    expect(schema.rpcs.map((rpc) => rpc.name)).toContain("plugin.persona_bot.presets");

    await boot.plugins.set("plugin-bots", false);
    const disabledLocal = await boot.rpcGateway.handle({ name: "plugin.persona_bot.presets", input: {} });
    expect(disabledLocal).toMatchObject({ ok: false, code: "unknown-rpc" });
    const disabledRemote = await relay.handle({ name: "plugin.persona_bot.presets", input: {} });
    expect(disabledRemote).toMatchObject({ ok: false, code: "unknown-rpc" });
    expect(boot.rpcGateway.listRpcSchema().rpcs.map((rpc) => rpc.name)).not.toContain("plugin.persona_bot.presets");
  });

  test("bot capabilities MCP tools register on cold boot and disappear when disabled", async () => {
    const { boot } = await start(rootDir(), { mcpPlugin: undefined });
    const toolNames = async (): Promise<string[]> => {
      const listed = await boot.rpc.dispatch("plugin.mcp.list", {}) as { tools: Array<{ name: string }> };
      return listed.tools.map((tool) => tool.name);
    };
    const names = await toolNames();
    expect(names).toEqual(expect.arrayContaining([
      "bot.todo_list", "bot.todo_upsert", "bot.todo_complete", "bot.memory_search",
    ]));

    await boot.plugins.set("plugin-bots", false);
    const after = await toolNames();
    expect(after).not.toContain("bot.todo_list");
    expect(after).not.toContain("bot.todo_upsert");
    expect(after).not.toContain("bot.todo_complete");
    expect(after).not.toContain("bot.memory_search");
    await expect(boot.rpc.dispatch("plugin.bot_caps.packs", { instanceId: "i1" }))
      .rejects.toMatchObject({ code: "unknown-rpc" });
  });
});
