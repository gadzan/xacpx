import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { RpcRegistry } from "@ganglion/xacpx-relay-protocol";

import { MAX_HOOK_INPUT_CHARS } from "../../../src/threads/plugin/threads-plugin.js";
import {
  BOT_MEMORY_ABOUT_ME_MAX_BYTES,
  BOT_MEMORY_BODY_MAX_BYTES,
  BOT_MEMORY_CHANGED,
  BotMemoryStore,
} from "../../../src/kernel/plugins/bot-lego/bot-memory-store.js";
import { pluginMemory } from "../../../src/kernel/plugins/bot-lego/memory.js";
import type { PluginStorageHandle } from "../../../src/kernel/plugin-storage.js";

interface FakeThread {
  id: string;
  kind: string;
  parentThreadId?: string;
  policy: Record<string, unknown>;
}

const threads = new Map<string, FakeThread>([
  ["bot-1", { id: "bot-1", kind: "direct", policy: { memory: "on" } }],
  ["bot-2", { id: "bot-2", kind: "direct", policy: { memory: "on" } }],
  ["topic-1", { id: "topic-1", kind: "topic", parentThreadId: "bot-1", policy: { memory: "on" } }],
  ["session-1", { id: "session-1", kind: "session", policy: { memory: "on" } }],
]);

let root = "";
let store: BotMemoryStore;
let registry: RpcRegistry;
let before: ((event: unknown) => Promise<void>) | undefined;
let storage: PluginStorageHandle;

function turn(threadId: string, text: string) {
  return {
    threadId,
    turnId: "turn-1",
    workItemId: "work-1",
    attemptId: "attempt-1",
    memberId: "member-1",
    clearEpoch: 0,
    attemptGeneration: 1,
    input: { text },
    profile: { id: "profile-1", name: "Bot", agent: "codex", persona: "", instructions: "" },
    annotations: {},
  };
}

function dispatch(name: string, payload: unknown): Promise<any> {
  return registry.dispatch(name, payload);
}

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "xacpx-bot-memory-"));
  const { PluginStorageManager } = await import("../../../src/kernel/plugin-storage.js");
  storage = new PluginStorageManager({ rootDir: root }).create("plugin-memory");
  store = new BotMemoryStore(storage);
  registry = new RpcRegistry();
  const ctx = {
    storage,
    threads: {
      core: { getThread: (id: string) => threads.get(id) },
      memory: { snapshot: () => ({ cursor: 0, throughSeq: 0, events: [] }), advance: () => "unchanged" },
    },
    rpc: {
      register: (def: { name: string }, handler: unknown) => registry.register(def as never, handler as never),
      dispatch: async () => ({ members: [] }),
    },
    on: (name: string, handler: unknown) => {
      if (name === "thread/turn.before") before = handler as typeof before;
    },
  };
  pluginMemory(ctx as never, {});
});

afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("BotMemoryStore", () => {
  it("creates frontmatter memories and lists summaries newest first", async () => {
    const created = await dispatch("plugin.memory.create", {
      threadId: "bot-1",
      type: "user",
      title: "  Preferred   editor  ",
      body: "Uses Neovim\nAnd likes tabs.",
    });
    expect(created.filename).toMatch(/^user_preferred-editor\.md$/);
    expect(created.title).toBe("Preferred editor");
    expect(created.body).toBe("Uses Neovim\nAnd likes tabs.");
    const raw = await readFile(storage.resolve(["bots", "bot-1", "memories", created.filename].join("/")), "utf8");
    expect(raw).toContain("---\n");
    expect(raw).toContain('title: "Preferred editor"');
    expect(raw).toContain("type: user");
    expect(raw).toContain("updatedAt: ");

    const second = await dispatch("plugin.memory.create", {
      threadId: "bot-1",
      type: "project",
      title: "Release",
      body: "Ship on Friday",
    });
    await dispatch("plugin.memory.update", {
      threadId: "bot-1",
      filename: created.filename,
      expectedUpdatedAt: created.updatedAt,
      title: "Preferred editor",
      body: "Uses Neovim and spaces.",
    });
    const listed = await dispatch("plugin.memory.list", { threadId: "bot-1" });
    expect(listed.threadId).toBe("bot-1");
    expect(listed.entries).toHaveLength(2);
    expect(listed.entries[0]!.filename).toBe(created.filename);
    expect(listed.entries[0]!.preview).toBe("Uses Neovim and spaces.");
    expect(listed.entries[1]!.filename).toBe(second.filename);
  });

  it("keeps Bot stores isolated and resolves topics to the owning direct Bot", async () => {
    await dispatch("plugin.memory.set_config", { threadId: "bot-1", aboutMe: "Prefers concise answers" });
    const throughTopic = await dispatch("plugin.memory.list", { threadId: "topic-1" });
    expect(throughTopic.threadId).toBe("bot-1");
    expect(throughTopic.aboutMe).toBe("Prefers concise answers");
    const topicCreate = await dispatch("plugin.memory.create", {
      threadId: "topic-1",
      type: "reference",
      title: "Runbook",
      body: "docs/runbook.md",
    });
    const throughBot = await dispatch("plugin.memory.list", { threadId: "bot-1" });
    expect(throughBot.entries.map((entry: { filename: string }) => entry.filename)).toContain(topicCreate.filename);

    const other = await dispatch("plugin.memory.list", { threadId: "bot-2" });
    expect(other.entries).toHaveLength(0);
    await expect(dispatch("plugin.memory.list", { threadId: "session-1" }))
      .rejects.toMatchObject({ code: "bot-memory-unsupported" });
    await expect(dispatch("plugin.memory.create", {
      threadId: "session-1",
      type: "user",
      title: "Disallowed",
      body: "Sessions do not own Bot long-term memory",
    })).rejects.toMatchObject({ code: "bot-memory-unsupported" });
    threads.set("group-1", { id: "group-1", kind: "group", policy: { memory: "on" } });
    threads.set("group-topic-1", { id: "group-topic-1", kind: "topic", parentThreadId: "group-1", policy: { memory: "on" } });
    await expect(dispatch("plugin.memory.list", { threadId: "group-1" }))
      .rejects.toMatchObject({ code: "bot-memory-unsupported" });
    await expect(dispatch("plugin.memory.list", { threadId: "group-topic-1" }))
      .rejects.toMatchObject({ code: "bot-memory-unsupported" });
  });

  it("searches title and body without changing newest-first order", async () => {
    const listed = await dispatch("plugin.memory.list", { threadId: "bot-1", query: "neovim" });
    expect(listed.entries).toHaveLength(1);
    expect(listed.entries[0]!.title).toBe("Preferred editor");
    const noMatch = await dispatch("plugin.memory.list", { threadId: "bot-1", query: "absent" });
    expect(noMatch.entries).toHaveLength(0);
  });

  it("rejects missing reads, traversal filenames, and stale optimistic writes", async () => {
    await expect(dispatch("plugin.memory.read", { threadId: "bot-1", filename: "user_missing.md" }))
      .rejects.toMatchObject({ code: "not-found" });
    expect(() => store.read("bot-1", "../../meta.json")).toThrow("invalid memory filename");

    const entry = await dispatch("plugin.memory.read", {
      threadId: "bot-1",
      filename: "user_preferred-editor.md",
    });
    const stale = entry.updatedAt;
    await dispatch("plugin.memory.update", {
      threadId: "bot-1",
      filename: entry.filename,
      expectedUpdatedAt: stale,
      title: entry.title,
      body: entry.body,
    });
    await expect(dispatch("plugin.memory.update", {
      threadId: "bot-1",
      filename: entry.filename,
      expectedUpdatedAt: stale,
      title: "Other",
      body: "Other",
    })).rejects.toMatchObject({ code: "precondition-failed", message: BOT_MEMORY_CHANGED });
  });

  it("lets only one concurrent update with the same expected timestamp win", async () => {
    const current = await dispatch("plugin.memory.read", { threadId: "bot-1", filename: "user_preferred-editor.md" });
    const results = await Promise.allSettled([
      dispatch("plugin.memory.update", {
        threadId: "bot-1",
        filename: current.filename,
        expectedUpdatedAt: current.updatedAt,
        title: "One",
        body: "One",
      }),
      dispatch("plugin.memory.update", {
        threadId: "bot-1",
        filename: current.filename,
        expectedUpdatedAt: current.updatedAt,
        title: "Two",
        body: "Two",
      }),
    ]);
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    expect(results.filter((result) => result.status === "rejected")).toHaveLength(1);
  });

  it("enforces title, body, aboutMe limits, and delete conflicts", async () => {
    await expect(store.create("bot-1", "user", " ".repeat(5), "body")).rejects.toMatchObject({ code: "invalid-argument" });
    await expect(store.create("bot-1", "user", "x".repeat(101), "body")).rejects.toMatchObject({ code: "invalid-argument" });
    await expect(store.create("bot-1", "user", "Body too long", "x".repeat(BOT_MEMORY_BODY_MAX_BYTES + 1)))
      .rejects.toMatchObject({ code: "invalid-argument" });
    await expect(store.setConfig("bot-1", { aboutMe: "x".repeat(BOT_MEMORY_ABOUT_ME_MAX_BYTES + 1) }))
      .rejects.toMatchObject({ code: "invalid-argument" });

    const entry = await dispatch("plugin.memory.create", {
      threadId: "bot-1",
      type: "feedback",
      title: "Delete me",
      body: "temporary",
    });
    await expect(dispatch("plugin.memory.delete", {
      threadId: "bot-1",
      filename: entry.filename,
      expectedUpdatedAt: "1970-01-01T00:00:00.000Z",
    })).rejects.toMatchObject({ code: "precondition-failed", message: BOT_MEMORY_CHANGED });
    await dispatch("plugin.memory.delete", {
      threadId: "bot-1",
      filename: entry.filename,
      expectedUpdatedAt: entry.updatedAt,
    });
    await expect(dispatch("plugin.memory.read", { threadId: "bot-1", filename: entry.filename }))
      .rejects.toMatchObject({ code: "not-found" });
  });

  it("persists enabled and aboutMe defaults", async () => {
    const defaults = await dispatch("plugin.memory.list", { threadId: "bot-2" });
    expect(defaults.enabled).toBe(true);
    expect(defaults.aboutMe).toBe("");
    const disabled = await dispatch("plugin.memory.set_config", { threadId: "bot-2", enabled: false });
    expect(disabled.enabled).toBe(false);
    const reread = await dispatch("plugin.memory.list", { threadId: "bot-2" });
    expect(reread.enabled).toBe(false);
    await dispatch("plugin.memory.set_config", { threadId: "bot-2", enabled: true });
  });
});

describe("Bot long-term memory injection", () => {
  it("injects aboutMe and recent entries before the user input", async () => {
    await dispatch("plugin.memory.create", {
      threadId: "bot-1",
      type: "user",
      title: "Owner preference",
      body: "Answers should be concise.",
    });
    await dispatch("plugin.memory.set_config", { threadId: "bot-1", enabled: true, aboutMe: "Builds xacpx" });
    const event = turn("bot-1", "What next?");
    await before!(event);
    expect(event.input.text).toContain("[Bot long-term memory]");
    expect(event.input.text).toContain("About owner:\nBuilds xacpx");
    expect(event.input.text).toContain("Owner preference (user");
    expect(event.input.text).toContain("Answers should be concise.");
    expect(event.input.text).toContain("[End bot long-term memory]");
    expect(event.input.text.endsWith("What next?")).toBe(true);
  });

  it("shares the Bot memory from a topic turn", async () => {
    const event = turn("topic-1", "Topic question");
    await before!(event);
    expect(event.input.text).toContain("Builds xacpx");
    expect(event.input.text).toContain("Owner preference");
  });

  it("does nothing when the memory toggle is off or Thread memory policy is off", async () => {
    await dispatch("plugin.memory.set_config", { threadId: "bot-2", enabled: false });
    const event = turn("bot-2", "unchanged");
    await before!(event);
    expect(event.input.text).toBe("unchanged");

    threads.set("bot-off", { id: "bot-off", kind: "direct", policy: { memory: "off" } });
    const policyOff = turn("bot-off", "unchanged too");
    await before!(policyOff);
    expect(policyOff.input.text).toBe("unchanged too");
  });

  it("stays under the Bot and hook input budgets", async () => {
    const event = turn("bot-1", "x".repeat(5_000));
    await before!(event);
    const total = event.input.text.length;
    expect(total).toBeLessThanOrEqual(MAX_HOOK_INPUT_CHARS);
    expect(event.input.text.startsWith("[Bot long-term memory]")).toBe(true);
    expect(event.input.text.length - "x".repeat(5_000).length).toBeLessThanOrEqual(8_000);

    const noRoom = turn("bot-1", "x".repeat(MAX_HOOK_INPUT_CHARS));
    await before!(noRoom);
    expect(noRoom.input.text).toBe("x".repeat(MAX_HOOK_INPUT_CHARS));
  });

  it("does not mutate a turn when the Bot has no content", async () => {
    const event = turn("session-1", "hello");
    await before!(event);
    expect(event.input.text).toBe("hello");
  });
});
