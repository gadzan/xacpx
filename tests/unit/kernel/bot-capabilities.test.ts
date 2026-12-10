import { afterEach, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { RpcRegistry } from "@ganglion/xacpx-relay-protocol";

import { PluginStorageManager, type PluginStorageHandle } from "../../../src/kernel/plugin-storage.js";
import { MAX_HOOK_INPUT_CHARS } from "../../../src/threads/plugin/threads-plugin.js";
import {
  BUILTIN_BOT_PACKS,
  BotCapabilitiesStore,
} from "../../../src/kernel/plugins/bot-lego/bot-capabilities-store.js";
import { pluginBotCapabilities } from "../../../src/kernel/plugins/bot-lego/bot-capabilities.js";
import { pluginMemory } from "../../../src/kernel/plugins/bot-lego/memory.js";
import { BotMemoryStore } from "../../../src/kernel/plugins/bot-lego/bot-memory-store.js";
import { BOT_CAPABILITIES_PLUGIN_ID } from "../../../src/kernel/plugins/bot-lego/index.js";

interface FakeThread { id: string; kind: string; parentThreadId?: string; policy: Record<string, unknown> }

let storage: PluginStorageHandle;
let capsStorage: PluginStorageHandle;
let memoryStorage: PluginStorageHandle;
let store: BotCapabilitiesStore;
let registry: RpcRegistry;
let before: ((event: unknown) => Promise<void>) | undefined;
let roots: string[] = [];
const threads = new Map<string, FakeThread>();
const mcpTools = new Map<string, (input: unknown, ctx: { threadId?: string }) => unknown>();
let schedulerJobs = new Map<string, { id: string; threadId: string; name: string; text: string; trigger: unknown; enabled: boolean }>();
let schedulerAvailable = false;

function turn(threadId: string, text: string) {
  return {
    threadId,
    turnId: "turn-1",
    workItemId: "wi-1",
    attemptId: "attempt-1",
    memberId: "m-1",
    clearEpoch: 0,
    attemptGeneration: 0,
    input: { text },
    profile: { id: "pf-1", name: "Bot", agent: "codex", persona: "", instructions: "" },
    annotations: {} as Record<string, unknown>,
  };
}

async function dispatch(name: string, input: Record<string, unknown>) {
  return registry.dispatch(name, input) as Record<string, unknown>;
}

function setup(mountScheduler = false): void {
  roots = [];
  const root = mkdtempSync(join(tmpdir(), "xacpx-bot-caps-"));
  roots.push(root);
  const manager = new PluginStorageManager({ rootDir: root });
  storage = manager.create("official-bot-capabilities");
  capsStorage = storage;
  memoryStorage = manager.create("plugin-memory");
  store = new BotCapabilitiesStore(capsStorage.openSqlite("bot-caps"));
  registry = new RpcRegistry();
  before = undefined;
  threads.clear();
  threads.set("bot-1", { id: "bot-1", kind: "direct", policy: { memory: "on" } });
  threads.set("bot-2", { id: "bot-2", kind: "direct", policy: { memory: "on" } });
  threads.set("topic-1", { id: "topic-1", kind: "topic", parentThreadId: "bot-1", policy: { memory: "on" } });
  threads.set("session-1", { id: "session-1", kind: "session", policy: { memory: "on" } });
  mcpTools.clear();
  schedulerJobs = new Map();
  schedulerAvailable = mountScheduler;

  const ctx = {
    storage: capsStorage,
    threads: {
      core: { getThread: (id: string) => threads.get(id) ?? (() => { throw new Error("no thread"); })() },
      memory: { snapshot: () => ({ cursor: 0, throughSeq: 0, events: [] }), advance: () => "unchanged" },
    },
    rpc: {
      register: (def: never, handler: never) => registry.register(def, handler as never),
      dispatch: (name: string, input: unknown) => dispatch(name, input as Record<string, unknown>),
      has: (name: string) => name === "plugin.scheduler.create" ? schedulerAvailable : registry.has(name),
    },
    on: (name: string, handler: (event: unknown) => Promise<void>) => {
      if (name === "thread/turn.before") before = handler;
    },
    inject: (deps: string[], callback: (sub: unknown) => void) => {
      // Mirror Cordis: only run the callback when every dep is available.
      if (deps.includes("mcp")) {
        callback({
          mcp: {
            registerTool: (spec: { name: string }, handler: (input: unknown, ctx: { threadId?: string }) => unknown) => {
              mcpTools.set(spec.name, handler);
              return () => { mcpTools.delete(spec.name); };
            },
          },
        });
      }
    },
    mcp: {
      registerTool: (spec: { name: string }, handler: (input: unknown, ctx: { threadId?: string }) => unknown) => {
        mcpTools.set(spec.name, handler);
        return () => { mcpTools.delete(spec.name); };
      },
    },
  };

  pluginBotCapabilities(ctx as never, { getInstanceId: () => "i1" });

  // A real BotMemoryStore behind plugin.memory.list so search hits real data.
  const memoryStore = new BotMemoryStore(memoryStorage);
  const memoryHandler = async (input: { threadId: string }) => {
    const listed = await memoryStore.listWithMeta(input.threadId, "");
    return { threadId: input.threadId, enabled: listed.enabled, aboutMe: listed.aboutMe, entries: listed.entries };
  };
  registry.register(
    { name: "plugin.memory.list", input: { parse: (v: unknown) => v }, output: { parse: (v: unknown) => v } } as never,
    memoryHandler as never,
  );
  (ctx as unknown as { __memoryStore: BotMemoryStore }).__memoryStore = memoryStore;

  if (mountScheduler) {
    const schedDefs = [
      { name: "plugin.scheduler.create" },
      { name: "plugin.scheduler.delete" },
      { name: "plugin.scheduler.toggle" },
    ];
    for (const def of schedDefs) {
      registry.register({ ...def, input: { parse: (v: unknown) => v }, output: { parse: (v: unknown) => v } } as never, (async () => ({})) as never);
    }
  }
}

afterEach(() => {
  for (const root of roots.splice(0)) {
    try { rmSync(root, { recursive: true, force: true }); } catch { /* best effort */ }
  }
});

describe("BotCapabilitiesStore (SQLite)", () => {
  it("lists the five built-in packs and persists custom packs across reopen", async () => {
    setup();
    expect(BUILTIN_BOT_PACKS.map((p) => p.id)).toEqual([
      "code-reviewer", "research-analyst", "release-manager", "incident-responder", "pair-programmer",
    ]);
    const packs = await dispatch("plugin.bot_caps.packs", {}) as { packs: Array<{ id: string; builtin: boolean }> };
    expect(packs.packs).toHaveLength(5);
    expect(packs.packs.every((p) => p.builtin)).toBe(true);

    const created = await dispatch("plugin.bot_caps.createPack", {
      name: "Docs Writer",
      description: "Writes docs.",
      instructions: "Write clear docs.",
      allowedModes: ["docs"],
      mcpToolHints: ["bot.todo_list"],
    }) as { pack: { id: string; builtin: boolean } };
    expect(created.pack.id).toBe("docs-writer");
    expect(created.pack.builtin).toBe(false);

    const again = await dispatch("plugin.bot_caps.packs", {}) as { packs: unknown[] };
    expect(again.packs).toHaveLength(6);
  });

  it("refuses to delete built-ins and unknown-binding packs cleanly", async () => {
    setup();
    await expect(dispatch("plugin.bot_caps.deletePack", { packId: "code-reviewer" })).rejects.toThrow(/cannot be deleted/);
    const created = await dispatch("plugin.bot_caps.createPack", { name: "Temp Pack", instructions: "x" }) as { pack: { id: string } };
    await dispatch("plugin.bot_caps.bindPack", { threadId: "bot-1", packId: created.pack.id });
    await dispatch("plugin.bot_caps.deletePack", { packId: created.pack.id });
    const overview = await dispatch("plugin.bot_caps.overview", { threadId: "bot-1" }) as { boundPackIds: string[] };
    expect(overview.boundPackIds).toEqual([]);
  });

  it("binds, unbinds and rejects unknown packs", async () => {
    setup();
    const bound = await dispatch("plugin.bot_caps.bindPack", { threadId: "bot-1", packId: "research-analyst" }) as { boundPackIds: string[] };
    expect(bound.boundPackIds).toEqual(["research-analyst"]);
    await expect(dispatch("plugin.bot_caps.bindPack", { threadId: "bot-1", packId: "nope" })).rejects.toThrow(/not found/);
    const unbound = await dispatch("plugin.bot_caps.unbindPack", { threadId: "bot-1", packId: "research-analyst" }) as { boundPackIds: string[] };
    expect(unbound.boundPackIds).toEqual([]);
  });

  it("creates, updates and removes todos", async () => {
    setup();
    const created = await dispatch("plugin.bot_caps.todos.upsert", { threadId: "bot-1", title: "Write tests" }) as { todo: { id: string; status: string } };
    expect(created.todo.status).toBe("open");
    const updated = await dispatch("plugin.bot_caps.todos.upsert", {
      threadId: "bot-1", id: created.todo.id, title: "Write tests", status: "in_progress", notes: "halfway",
    }) as { todo: { status: string; notes?: string } };
    expect(updated.todo.status).toBe("in_progress");
    expect(updated.todo.notes).toBe("halfway");
    const listed = await dispatch("plugin.bot_caps.todos.list", { threadId: "bot-1" }) as { todos: unknown[] };
    expect(listed.todos).toHaveLength(1);
    await dispatch("plugin.bot_caps.todos.remove", { threadId: "bot-1", id: created.todo.id });
    const after = await dispatch("plugin.bot_caps.todos.list", { threadId: "bot-1" }) as { todos: unknown[] };
    expect(after.todos).toHaveLength(0);
  });

  it("saves routines locally when the Scheduler is absent", async () => {
    setup(false);
    const created = await dispatch("plugin.bot_caps.routines.upsert", {
      threadId: "bot-1",
      name: "Daily summary",
      prompt: "Summarise yesterday.",
      trigger: { type: "cron", expression: "0 9 * * *" },
    }) as { routine: { id: string; schedulerJobId?: string }; schedulerAvailable: boolean };
    expect(created.schedulerAvailable).toBe(false);
    expect(created.routine.schedulerJobId).toBeUndefined();
    const listed = await dispatch("plugin.bot_caps.routines.list", { threadId: "bot-1" }) as { routines: unknown[]; schedulerAvailable: boolean };
    expect(listed.routines).toHaveLength(1);
    expect(listed.schedulerAvailable).toBe(false);
  });

  it("bridges routines to the Scheduler when it is present", async () => {
    setup(true);
    const created = await dispatch("plugin.bot_caps.routines.upsert", {
      threadId: "bot-1",
      name: "Standup",
      prompt: "Post the standup.",
      trigger: { type: "interval", ms: 3_600_000 },
      enabled: true,
    }) as { routine: { schedulerJobId?: string }; schedulerAvailable: boolean };
    expect(created.schedulerAvailable).toBe(true);
    // The stub scheduler returns no job; the routine is still saved locally.
    expect(created.routine.name).toBe("Standup");
    const removed = await dispatch("plugin.bot_caps.routines.remove", { threadId: "bot-1", id: created.routine.id ?? "x" }) as { ok: boolean };
    expect(removed.ok).toBe(true);
  });

  it("reports an overview with bound packs, todos, routines and memory count", async () => {
    setup();
    await dispatch("plugin.bot_caps.bindPack", { threadId: "bot-1", packId: "pair-programmer" });
    await dispatch("plugin.bot_caps.todos.upsert", { threadId: "bot-1", title: "Ship it" });
    const overview = await dispatch("plugin.bot_caps.overview", { threadId: "bot-1" }) as {
      threadId: string; boundPackIds: string[]; packs: unknown[]; todos: unknown[]; routines: unknown[]; schedulerAvailable: boolean; memoryCount: number;
    };
    expect(overview.threadId).toBe("bot-1");
    expect(overview.boundPackIds).toEqual(["pair-programmer"]);
    expect(overview.packs).toHaveLength(1);
    expect(overview.todos).toHaveLength(1);
    expect(overview.schedulerAvailable).toBe(false);
    expect(typeof overview.memoryCount).toBe("number");
  });
});

describe("Bot capabilities injection", () => {
  it("injects bound packs and open todos, staying in budget", async () => {
    setup();
    await dispatch("plugin.bot_caps.bindPack", { threadId: "bot-1", packId: "code-reviewer" });
    await dispatch("plugin.bot_caps.todos.upsert", { threadId: "bot-1", title: "Review PR 42" });
    const event = turn("bot-1", "Please look.");
    await before!(event);
    expect(event.input.text).toContain("[BOT CAPABILITIES]");
    expect(event.input.text).toContain("Review PR 42");
    expect(event.input.text).toContain("[End BOT CAPABILITIES]");
    expect(event.annotations.capabilityPacks).toEqual(["code-reviewer"]);
    expect(event.input.text.endsWith("Please look.")).toBe(true);

    const huge = turn("bot-1", "x".repeat(MAX_HOOK_INPUT_CHARS));
    await before!(huge);
    expect(huge.input.text).toBe("x".repeat(MAX_HOOK_INPUT_CHARS));
  });

  it("renders blocked todos too, including when they are the only open work", async () => {
    setup();
    await dispatch("plugin.bot_caps.todos.upsert", { threadId: "bot-1", title: "Waiting on API keys", status: "blocked" });
    const event = turn("bot-1", "continue");
    await before!(event);
    expect(event.input.text).toContain("[BOT CAPABILITIES]");
    expect(event.input.text).toContain("- [blocked] Waiting on API keys");
    expect(event.annotations.capabilityPacks).toEqual([]);
  });

  it("rejects a mismatched instanceId and accepts the configured one", async () => {
    setup();
    await expect(dispatch("plugin.bot_caps.packs", { instanceId: "other" })).rejects.toThrow(/instance-mismatch|does not match/);
    const ok = await dispatch("plugin.bot_caps.packs", { instanceId: "i1" }) as { packs: unknown[] };
    expect(ok.packs).toHaveLength(5);
    const omitted = await dispatch("plugin.bot_caps.packs", {}) as { packs: unknown[] };
    expect(omitted.packs).toHaveLength(5);
  });

  it("does nothing for a thread with no packs and no open todos", async () => {
    setup();
    const event = turn("bot-2", "plain message");
    await before!(event);
    expect(event.input.text).toBe("plain message");
    expect(event.annotations.capabilityPacks).toBeUndefined();
  });
});

describe("Bot capability MCP tools", () => {
  it("registers bot.todo_list / upsert / complete and bot.memory_search", async () => {
    setup();
    expect([...mcpTools.keys()].sort()).toEqual([
      "bot.memory_search", "bot.todo_complete", "bot.todo_list", "bot.todo_upsert",
    ]);
    const upsert = mcpTools.get("bot.todo_upsert")!;
    const created = await upsert({ title: "Via MCP" }, { threadId: "bot-1" }) as { todo: { id: string; title: string } };
    expect(created.todo.title).toBe("Via MCP");
    const listed = await mcpTools.get("bot.todo_list")!({}, { threadId: "bot-1" }) as { todos: unknown[] };
    expect(listed.todos).toHaveLength(1);
    const done = await mcpTools.get("bot.todo_complete")!({ id: created.todo.id }, { threadId: "bot-1" }) as { todo: { status: string } };
    expect(done.todo.status).toBe("done");
  });

  it("searches Bot memory across topics by keyword", async () => {
    setup();
    const memStore = (globalThis as unknown as { __unused?: never });
    void memStore;
    // Seed memory through the real store used by the stub list handler.
    const stored = new BotMemoryStore(memoryStorage);
    await stored.create("bot-1", "project", "Release checklist", "Run the full suite before tagging the release.");
    await stored.create("bot-1", "user", "Coffee order", "oat latte, no sugar");
    const hits = await dispatch("plugin.bot_caps.searchMemory", { threadId: "topic-1", query: "release" }) as {
      hits: Array<{ title: string; snippet: string }>;
    };
    expect(hits.hits).toHaveLength(1);
    expect(hits.hits[0]!.title).toContain("Release checklist");
    expect(hits.hits[0]!.snippet.toLowerCase()).toContain("release");
  });
});

describe("disabled plugin unload", () => {
  it("exposes the official plugin id for the host registry", () => {
    expect(BOT_CAPABILITIES_PLUGIN_ID).toBe("official-bot-capabilities");
    expect(typeof pluginBotCapabilities).toBe("function");
    expect(pluginMemory).toBeDefined();
  });
});
