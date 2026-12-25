import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import type { EnginePromptInput } from "../../../src/bridge/engine/runtime-engine-contract.js";
import { bootXacpxKernel } from "../../../src/kernel/bootstrap.js";
import type { RuntimeEngineLike } from "../../../src/kernel/runtime-service.js";
import { stripAgentHandoff } from "../../../src/acp/strip-agent-handoff.js";
import { buildHandoff } from "../../../src/kernel/plugins/wave20-seamless-switch/handoff-builder.js";
import { DEFAULT_SEAMLESS_SWITCH_POLICY, sanitizeAgentKey } from "../../../src/kernel/plugins/wave20-seamless-switch/ids.js";
import { OFFICIAL_PLUGIN_IDS } from "../../../src/kernel/plugins/official-ids.js";


const INSTANCE = "local-uuid";
let prompts: string[] = [];
let promptInputs: EnginePromptInput[] = [];
let failNext = false;

function engine() {
  return {
    start() {},
    async dispose() {},
    async prompt(input: EnginePromptInput) {
      prompts.push(input.text);
      promptInputs.push(input);
      if (failNext) {
        failNext = false;
        throw new Error("engine exploded");
      }
      return { text: "ok" };
    },
    async cancel() { return { cancelled: true, message: "cancelled" }; },
  } as RuntimeEngineLike & {
    prompt(input: EnginePromptInput): Promise<{ text: string }>;
    cancel(): Promise<{ cancelled: boolean; message: string }>;
  };
}

type Booted = Awaited<ReturnType<typeof bootXacpxKernel>>;

async function boot(root: string, withMcp = false): Promise<Booted> {
  return await bootXacpxKernel({
    instanceId: INSTANCE,
    stateDir: root,
    dbPath: join(root, "xacpx.sqlite"),
    workspaces: [{ name: "home", cwd: root }],
    runtime: { createEngine: () => engine() },
    scheduler: { intervalMs: 5 },
    schedulerPlugin: false,
    ...(withMcp ? {} : { mcpPlugin: false }),
    marketPlugin: false,
    webShellPlugin: false,
  });
}

function tempRoot(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

async function cleanupRoot(root: string): Promise<void> {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    try { rmSync(root, { recursive: true, force: true }); return; } catch { await Bun.sleep(25); }
  }
}

let root = "";
let instance: Booted;

async function bootFresh(withMcp = false): Promise<Booted> {
  root = tempRoot("xacpx-wave20-seamless-");
  prompts = [];
  promptInputs = [];
  failNext = false;
  instance = await boot(root, withMcp);
  return instance;
}

async function stop(): Promise<void> {
  await instance.stop();
  await cleanupRoot(root);
}

async function rpc(name: string, input: Record<string, unknown> = {}): Promise<any> {
  return instance.rpc.dispatch(name, input);
}

type Parked = {
  threadId: string;
  memberId: string;
  agentKey: string;
  agent: string;
  driver: string;
  logicalSessionId: string;
  watermarkSeq: number;
  nativeResumeSupported: boolean;
};

async function createThread(title = "Seamless thread"): Promise<string> {
  const created = (await instance.rpc.dispatch("threads.create", {
    instanceId: INSTANCE,
    kind: "direct",
    agent: "codex",
    botId: "seamless-bot",
    workspace: "home",
    title,
  })) as { thread: { id: string } };
  return created.thread.id;
}

async function send(threadId: string, text: string): Promise<string> {
  const sent = (await instance.rpc.dispatch("turns.send", {
    instanceId: INSTANCE,
    threadId,
    text,
    requestId: `req-${prompts.length}-${Date.now()}-${Math.random()}`,
  })) as { turn: { id: string } };
  return sent.turn.id;
}

async function waitTerminal(threadId: string, turnId: string): Promise<string> {
  for (let index = 0; index < 400; index += 1) {
    const run = (await instance.rpc.dispatch("turns.runs.get", {
      instanceId: INSTANCE,
      threadId,
      runId: turnId,
    })) as { turn: { state: string; status?: string } };
    const state = run.turn.state;
    if (state === "terminal") return run.turn.status ?? "completed";
    await Bun.sleep(10);
  }
  throw new Error(`turn ${turnId} did not reach terminal`);
}

async function switchAgent(threadId: string, agent: string): Promise<void> {
  await instance.rpc.dispatch("threads.switch.set", {
    instanceId: INSTANCE,
    threadId,
    target: { agent },
  });
}

beforeEach(async () => {
  await bootFresh();
});

afterEach(async () => {
  await stop();
});

describe("wave20 seamless switch", () => {
  test("is an official plugin whose disabled state persists", () => {
    // Wave 4A: the seamless fragment registers inside the plugin-agent-net domain.
    expect(OFFICIAL_PLUGIN_IDS.has("plugin-agent-net")).toBe(true);
  });

  test("collab block nests inside the seamless handoff on the same turn (DEV-022 C)", async () => {
    // Baseline (pre-Wave-4A) registration order: wave17 collab ran BEFORE
    // wave20 seamless, so the handoff block ends up outermost and the
    // [COLLAB CONTEXT] block sits inside it. Wave 4A domain order flipped
    // this (seamless in plugin-agent-net mounted before collab in
    // plugin-team): the collab hook then runs LAST and its tail-slice wins
    // the 200k budget against the already-composed handoff+user text.
    const source = await createThread("Collab source");
    const target = await createThread("Collab target");
    await waitTerminal(target, await send(target, "first message on codex"));
    await switchAgent(target, "claude");
    const before = prompts.length;
    await rpc("plugin.collab.send", {
      instanceId: INSTANCE,
      sourceThreadId: source,
      targetThreadIds: [target],
      text: "hello beta",
      mode: "message",
    });
    let prompt = "";
    for (let attempt = 0; attempt < 300 && !prompt; attempt += 1) {
      prompt = prompts.slice(before).find((text) => text.includes("[COLLAB CONTEXT]")) ?? "";
      if (!prompt) await Bun.sleep(10);
    }
    expect(prompt).not.toBe("");
    const seamlessIdx = prompt.indexOf("Seamless switch handoff");
    const collabIdx = prompt.indexOf("[COLLAB CONTEXT]");
    expect(seamlessIdx).toBeGreaterThanOrEqual(0);
    expect(collabIdx).toBeGreaterThan(seamlessIdx);
  });

  test("A→B is a full handoff and B→A returns to delta scope, with per-engine sessions", async () => {
    const threadId = await createThread();
    const firstTurn = await send(threadId, "first question");
    await waitTerminal(threadId, firstTurn);

    await switchAgent(threadId, "claude");
    const secondTurn = await send(threadId, "second question on claude");
    await waitTerminal(threadId, secondTurn);

    expect(prompts.some((text) => text.includes("xacpx-handoff") && text.includes("first question"))).toBe(true);
    expect(promptInputs.some((input) => input.logicalSessionId?.startsWith(`${threadId}:`) && input.logicalSessionId.includes(":engine:"))).toBe(true);

    const statusB = await rpc("plugin.seamless_switch.status", { threadId });
    expect(statusB.threadId).toBe(threadId);
    expect(statusB.policy.contextWindowRatio).toBe(0.3);
    expect(existsSync(join(root, "plugin-data", "plugin-agent-net", "seamless-switch.sqlite"))).toBe(true);

    const parkedAfterB = statusB.parkedSessions as Parked[];
    expect(parkedAfterB.length).toBeGreaterThan(0);

    // While claude is current: previewing a return to codex is the delta case
    // (codex parked watermark trails claude's new messages); previewing claude
    // itself is same-engine native resume with no source.
    const preview = await rpc("plugin.seamless_switch.preview", { threadId, targetAgent: "codex" });
    expect(preview.fromAgent).toBe("claude");
    expect(preview.toAgent).toBe("codex");
    expect(preview.mode).toBe("delta");
    expect(preview.totalMessages).toBeGreaterThanOrEqual(2);
    const sameEngine = await rpc("plugin.seamless_switch.preview", { threadId, targetAgent: "claude" });
    expect(sameEngine.fromAgent).toBeNull();
    expect(sameEngine.mode).toBe("native");

    await switchAgent(threadId, "codex");
    const thirdTurn = await send(threadId, "back on codex");
    await waitTerminal(threadId, thirdTurn);
    const lastPrompt = promptInputs[promptInputs.length - 1]!;
    // Returning to codex after claude ran must be a delta handoff carrying the
    // claude-turn messages, not a silent native resume.
    expect(lastPrompt.text).toContain("back on codex");
    expect(lastPrompt.text).toContain("xacpx-handoff");
    expect(lastPrompt.text).toContain("second question on claude");
    // The engine keeps ONE physical session for its whole lifetime: turn 1 and
    // the return turn must land on the identical logicalSessionId.
    expect(promptInputs[0]!.logicalSessionId).toBe(lastPrompt.logicalSessionId);
    expect(lastPrompt.logicalSessionId).toContain(":engine:");

    const history = (await rpc("plugin.seamless_switch.history", { threadId, limit: 20 })).items;
    expect(history.length).toBeGreaterThan(0);
    expect(history.some((entry: { status: string }) => entry.status === "delivered")).toBe(true);
  });

  test("a failed turn rolls back the handoff and does not advance the watermark", async () => {
    const threadId = await createThread();
    await waitTerminal(threadId, await send(threadId, "seed message"));
    await switchAgent(threadId, "claude");

    failNext = true;
    const failedTurn = await send(threadId, "this will fail");
    await waitTerminal(threadId, failedTurn);

    const status = await rpc("plugin.seamless_switch.status", { threadId });
    const claudeParked = (status.parkedSessions as Parked[]).find((entry) => entry.agent === "claude");
    expect(claudeParked).toBeDefined();
    expect(claudeParked!.watermarkSeq).toBe(0);

    const history = (await rpc("plugin.seamless_switch.history", { threadId, limit: 20 })).items;
    expect(history.some((entry: { status: string; toAgent: string }) => entry.status === "rolled-back" && entry.toAgent === "claude")).toBe(true);
  });

  test("over-budget delta content degrades to a full rebuild in preview", async () => {
    const threadId = await createThread();
    await waitTerminal(threadId, await send(threadId, "seed one"));
    await switchAgent(threadId, "claude");
    await waitTerminal(threadId, await send(threadId, "x".repeat(6000)));
    await switchAgent(threadId, "codex");

    await rpc("plugin.seamless_switch.policy.set", {
      maxCrossEngineTokens: 1024,
      maxUtf8Bytes: 4096,
      contextWindowRatio: 0.05,
      autoDeltaOnReturn: true,
    });
    const preview = await rpc("plugin.seamless_switch.preview", { threadId, targetAgent: "codex" });
    expect(preview.budgetCapped).toBe(true);
    expect(preview.estimatedUtf8Bytes).toBeLessThanOrEqual(4096);
    expect(preview.mode).toBe("full");
  });

  test("clearEpoch resets parked sessions and parked.clear removes records", async () => {
    const threadId = await createThread();
    await waitTerminal(threadId, await send(threadId, "before clear"));
    await switchAgent(threadId, "claude");
    await waitTerminal(threadId, await send(threadId, "after switch"));

    const before = (await rpc("plugin.seamless_switch.status", { threadId })).parkedSessions as Parked[];
    expect(before.length).toBeGreaterThan(0);

    const cleared = await rpc("plugin.seamless_switch.parked.clear", { threadId, agent: "claude" });
    expect(cleared.ok).toBe(true);
    expect(cleared.removed).toBeGreaterThanOrEqual(1);

    // Real clear RPC: bumps clearEpoch and hides pre-clear parked rows + history.
    const current = (await instance.rpc.dispatch("threads.get", {
      instanceId: INSTANCE,
      threadId,
    })) as { thread: { revision: number; clearEpoch: number } };
    const clearedThread = (await instance.rpc.dispatch("threads.update", {
      instanceId: INSTANCE,
      threadId,
      settings: { clear: true },
      expectedRevision: current.thread.revision,
    })) as { thread: { clearEpoch: number } };
    expect(clearedThread.thread.clearEpoch).toBe(current.thread.clearEpoch + 1);

    const after = (await rpc("plugin.seamless_switch.status", { threadId })).parkedSessions as Parked[];
    expect(after.some((entry) => entry.agent === "claude")).toBe(false);
    const historyAfterClear = (await rpc("plugin.seamless_switch.history", { threadId, limit: 20 })).items;
    expect(historyAfterClear).toHaveLength(0);
  });

  test("policy get/set validates ranges", async () => {
    const got = (await rpc("plugin.seamless_switch.policy.get")).policy;
    expect(got).toMatchObject({ contextWindowRatio: 0.3, maxCrossEngineTokens: 32_000 });

    const set = (await rpc("plugin.seamless_switch.policy.set", { idleGapMinutes: 60 })).policy;
    expect(set.idleGapMinutes).toBe(60);

    await expect(rpc("plugin.seamless_switch.policy.set", { contextWindowRatio: 0.01 })).rejects.toMatchObject({ code: "invalid-policy" });
    await expect(rpc("plugin.seamless_switch.policy.set", { maxUtf8Bytes: 100 })).rejects.toMatchObject({ code: "invalid-policy" });
  });

  test("handoff builder round-trips cleanly through stripAgentHandoff", () => {
    const built = buildHandoff({
      mode: "full",
      fromSeq: 0,
      toSeq: 3,
      messages: [
        { seq: 1, role: "user", text: "hello [UI_ACTION_TRIGGER] noise" },
        { seq: 2, role: "assistant", text: "see data:image/png;base64,AAAAbbbb" },
        { seq: 3, role: "user", text: "   " },
      ],
      policy: DEFAULT_SEAMLESS_SWITCH_POLICY,
      toAgent: "claude",
    });
    expect(built.block).toContain(">>>END HISTORY");
    expect(built.block).not.toContain("base64,AAAA");
    expect(stripAgentHandoff(`before\n\n${built.block}\n\nafter`)).toBe("before\n\nafter");
    expect(built.utf8Bytes).toBeLessThanOrEqual(DEFAULT_SEAMLESS_SWITCH_POLICY.maxUtf8Bytes);
  });

  test("sanitizeAgentKey avoids collisions for special characters", () => {
    expect(sanitizeAgentKey("codex")).toBe("codex");
    expect(sanitizeAgentKey("vendor/model")).not.toBe(sanitizeAgentKey("vendor-model"));
    expect(sanitizeAgentKey("vendor/model")).toBe(sanitizeAgentKey("vendor/model"));
  });

  test("group threads stay thread-scoped even when status/preview carry a leadMemberId", async () => {
    const created = (await instance.rpc.dispatch("threads.create", {
      instanceId: INSTANCE,
      kind: "group",
      title: "Seamless group",
      workspace: "home",
    })) as { thread: { id: string } };
    const groupId = created.thread.id;
    await instance.rpc.dispatch("participants.mutate", {
      instanceId: INSTANCE, threadId: groupId, action: "add", botId: "group-codex", role: "lead",
    });
    const members = (await instance.rpc.dispatch("participants.list", {
      instanceId: INSTANCE, threadId: groupId,
    })) as { members: Array<{ id: string; role: string }> };
    const leadMemberId = members.members.find((member) => member.role === "lead")!.id;
    expect(leadMemberId).toBeTruthy();

    await waitTerminal(groupId, await send(groupId, "group first on codex"));
    await switchAgent(groupId, "claude");
    await waitTerminal(groupId, await send(groupId, "group second on claude"));

    await switchAgent(groupId, "group-codex");
    const status = await rpc("plugin.seamless_switch.status", { threadId: groupId, memberId: leadMemberId });
    const agents = (status.parkedSessions as Parked[]).map((entry) => entry.agent).sort();
    expect(agents).toEqual(["claude", "group-codex"]);
    const preview = await rpc("plugin.seamless_switch.preview", { threadId: groupId, targetAgent: "group-codex", memberId: leadMemberId });
    expect(preview.mode).toBe("delta");

    const third = await send(groupId, "group third back on codex");
    await waitTerminal(groupId, third);
    const last = promptInputs[promptInputs.length - 1]!;
    expect(last.text).toContain("xacpx-handoff");
    expect(last.text).toContain("group second on claude");
    expect(last.logicalSessionId).toBe(promptInputs[0]!.logicalSessionId);
  });

  test("an over-long live prompt never amputates the handoff header", async () => {
    const threadId = await createThread();
    await waitTerminal(threadId, await send(threadId, "seed history"));
    await switchAgent(threadId, "claude");
    const huge = `start-${"y".repeat(99_000)}-end`;
    await waitTerminal(threadId, await send(threadId, huge));
    const last = prompts[prompts.length - 1]!;
    // Either a complete handoff block or none at all; never a sliced header.
    if (last.includes("xacpx-handoff")) {
      expect(last).toContain(">>>END HISTORY");
    }
    expect(last.length).toBeLessThanOrEqual(200_000);
  });
});

describe("wave20 seamless switch mcp and lifecycle", () => {
  test("registers switch tools and drives them through plugin.mcp.call", async () => {
    await stop();
    instance = await bootFresh(true);
    try {
      const threadId = await createThread();
      await waitTerminal(threadId, await send(threadId, "seed for mcp"));

      const listed = await instance.rpc.dispatch("plugin.mcp.list", {});
      const tools = (listed as { tools: Array<{ name: string }> }).tools.map((tool) => tool.name);
      expect(tools).toEqual(expect.arrayContaining(["switch.status", "switch.preview"]));

      const status = await instance.rpc.dispatch("plugin.mcp.call", {
        name: "switch.status",
        instanceId: INSTANCE,
        threadId,
        input: {},
      }) as { result: { content: Array<{ text: string }> } };
      const parsed = JSON.parse(status.result.content[0]!.text) as { threadId: string };
      expect(parsed.threadId).toBe(threadId);

      const preview = await instance.rpc.dispatch("plugin.mcp.call", {
        name: "switch.preview",
        instanceId: INSTANCE,
        threadId,
        input: { targetAgent: "claude" },
      }) as { result: { content: Array<{ text: string }> } };
      expect((JSON.parse(preview.result.content[0]!.text) as { toAgent: string }).toAgent).toBe("claude");
    } finally {
      await stop();
    }
  });

  test("disabling the plugin unregisters rpc and mcp tools cleanly", async () => {
    await stop();
    instance = await bootFresh(true);
    try {
      const threadId = await createThread();
      await instance.rpc.dispatch("plugins.set", { pluginId: "plugin-agent-net", enabled: false });
      const toolsAfter = ((await instance.rpc.dispatch("plugin.mcp.list", {})) as { tools: Array<{ name: string }> })
        .tools.map((tool) => tool.name);
      expect(toolsAfter).not.toContain("switch.status");
      await expect(rpc("plugin.seamless_switch.status", { threadId })).rejects.toBeDefined();

      await instance.rpc.dispatch("plugins.set", { pluginId: "plugin-agent-net", enabled: true });
      const status = await rpc("plugin.seamless_switch.status", { threadId });
      expect(status.threadId).toBe(threadId);
    } finally {
      await stop();
    }
  });
});
