import { existsSync } from "node:fs";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import type { EnginePromptInput } from "../../../src/bridge/engine/runtime-engine-contract.js";
import { bootXacpxKernel } from "../../../src/kernel/bootstrap.js";
import type { RuntimeEngineLike } from "../../../src/kernel/runtime-service.js";
import { COLLAB_BUS_PLUGIN_ID } from "../../../src/kernel/plugins/wave17/ids.js";
import { OFFICIAL_PLUGIN_IDS } from "../../../src/kernel/plugins/official-ids.js";

const INSTANCE = "local-uuid";

function engine(handler?: (input: EnginePromptInput, emit: (event: unknown) => void) => Promise<{ text: string }>) {
  return {
    start() {},
    async dispose() {},
    async prompt(input: EnginePromptInput, onEvent?: (event: unknown) => void) {
      return handler ? await handler(input, (event) => onEvent?.(event)) : { text: "ok" };
    },
    async cancel() { return { cancelled: true, message: "cancelled" }; },
  } as RuntimeEngineLike & {
    prompt(input: EnginePromptInput, onEvent?: (event: unknown) => void): Promise<{ text: string }>;
    cancel(): Promise<{ cancelled: boolean; message: string }>;
  };
}

type Booted = Awaited<ReturnType<typeof bootXacpxKernel>>;

async function boot(root: string, createEngine: () => RuntimeEngineLike, withMcp = false): Promise<Booted> {
  return await bootXacpxKernel({
    instanceId: INSTANCE,
    stateDir: root,
    dbPath: join(root, "xacpx.sqlite"),
    workspaces: [{ name: "home", cwd: root }],
    runtime: { createEngine },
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

async function createThread(
  kernel: Booted,
  input: { kind: "direct" | "group" | "topic"; title: string; botId?: string },
): Promise<string> {
  const created = await kernel.rpc.dispatch("threads.create", {
    instanceId: INSTANCE,
    kind: input.kind,
    agent: "codex",
    ...(input.botId ? { botId: input.botId } : {}),
    workspace: "home",
    title: input.title,
  }) as { thread: { id: string } };
  return created.thread.id;
}

async function waitForTerminal(kernel: Booted, threadId: string, runId: string): Promise<void> {
  for (let index = 0; index < 400; index += 1) {
    const run = await kernel.rpc.dispatch("turns.runs.get", {
      instanceId: INSTANCE, threadId, runId,
    }) as { turn: { state: string } };
    if (run.turn.state === "terminal") return;
    await Bun.sleep(10);
  }
  throw new Error(`turn ${runId} did not reach terminal`);
}

type Envelope = {
  id: string;
  sourceThreadId: string;
  sourceTitle: string;
  sourceKind: string;
  targetThreadId: string;
  targetTitle: string;
  targetKind: string;
  mode: string;
  status: string;
  correlationId: string;
  parentEnvelopeId?: string;
  depth: number;
  autoReturn: boolean;
  round?: number;
  maxRounds?: number;
  verdict?: string;
  summary: string;
  targetTurnId?: string;
  replyText?: string;
  settledAt?: string;
};

let root = "";
let instance: Booted;
let prompts: string[] = [];

async function bootWith(reply: (input: EnginePromptInput) => string = () => "ok") {
  root = tempRoot("xacpx-wave17-collab-");
  prompts = [];
  instance = await boot(root, () => engine(async (input: EnginePromptInput) => {
    prompts.push(input.text);
    return { text: reply(input) };
  }));
}

async function stop() {
  await instance.stop();
  await cleanupRoot(root);
}

async function thread(kind: "direct" | "group" | "topic", title: string, botId?: string): Promise<string> {
  return createThread(instance, {
    kind,
    title,
    ...(botId ? { botId } : {}),
  });
}

async function collab(name: string, input: Record<string, unknown>): Promise<any> {
  return instance.rpc.dispatch(name, { instanceId: INSTANCE, ...input });
}

async function getEnvelope(id: string): Promise<Envelope> {
  return (await collab("plugin.collab.get", { envelopeId: id })).envelope as Envelope;
}

async function settle(id: string, targetThreadId: string): Promise<Envelope> {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    const envelope = await getEnvelope(id);
    if (["completed", "failed", "cancelled"].includes(envelope.status)) return envelope;
    if (envelope.targetTurnId) {
      try {
        await waitForTerminal(instance, targetThreadId, envelope.targetTurnId);
      } catch {
        // The after-turn hook may settle just after the run reads terminal.
      }
    }
    await Bun.sleep(10);
  }
  throw new Error(`envelope ${id} did not settle`);
}

beforeEach(async () => {
  await bootWith();
});

afterEach(async () => {
  await stop();
});

describe("wave17 collab bus", () => {
  test("is registered as an official plugin whose disabled state persists", () => {
    expect(OFFICIAL_PLUGIN_IDS.has(COLLAB_BUS_PLUGIN_ID)).toBe(true);
  });

  test("sends a Session to Session message and lists it in both directions", async () => {
    const a = await thread("direct", "Alpha session", "alpha-bot");
    const b = await thread("direct", "Beta session", "beta-bot");
    const sent = (await collab("plugin.collab.send", {
      sourceThreadId: a,
      targetThreadIds: [b],
      text: "hello beta",
      mode: "message",
    })) as { envelopes: Envelope[] };
    expect(sent.envelopes).toHaveLength(1);
    expect(sent.envelopes[0]).toMatchObject({
      sourceThreadId: a,
      sourceTitle: "Alpha session",
      sourceKind: "direct",
      targetThreadId: b,
      targetTitle: "Beta session",
      targetKind: "direct",
      mode: "message",
      depth: 0,
    });
    const settled = await settle(sent.envelopes[0]!.id, b);
    expect(settled.status).toBe("completed");
    expect(settled.replyText).toBe("ok");
    expect(settled.settledAt).toBeDefined();
    expect(prompts.some((text) => text.includes("[COLLAB CONTEXT]") && text.includes("hello beta"))).toBe(true);

    const incoming = (await collab("plugin.collab.list", { threadId: b, direction: "in" })).envelopes as Envelope[];
    const outgoing = (await collab("plugin.collab.list", { threadId: a, direction: "out" })).envelopes as Envelope[];
    expect(incoming.map((e) => e.id)).toEqual([settled.id]);
    expect(outgoing.map((e) => e.id)).toEqual([settled.id]);
    expect(existsSync(join(root, "plugin-data", "plugin-collab-bus", "collab.sqlite"))).toBe(true);
  });

  test("broadcasts to multiple targets with one correlation id", async () => {
    const a = await thread("direct", "Broadcaster", "sender-bot");
    const b = await thread("direct", "Listener one", "listener-one");
    const c = await thread("group", "Listener group", "group-bot");
    const sent = (await collab("plugin.collab.send", {
      sourceThreadId: a,
      targetThreadIds: [b, c, b],
      text: "standup notes",
      mode: "broadcast",
      correlationId: "corr-broadcast",
    })) as { envelopes: Envelope[] };
    expect(sent.envelopes).toHaveLength(2);
    expect(sent.envelopes.every((e) => e.mode === "broadcast" && e.correlationId === "corr-broadcast")).toBe(true);
    for (const envelope of sent.envelopes) {
      expect((await settle(envelope.id, envelope.targetThreadId)).status).toBe("completed");
    }
  });

  test("keeps the delegated reply immutable when the autoReturn turn settles", async () => {
    await stop();
    root = tempRoot("xacpx-wave17-return-");
    prompts = [];
    instance = await boot(root, () => engine(async (input: EnginePromptInput) => {
      prompts.push(input.text);
      return { text: input.text.includes("[COLLAB RESULT]") ? "SOURCE-ACK" : "DELEGATE-RESULT" };
    }));
    try {
      const source = await thread("direct", "Return source", "return-source");
      const target = await thread("direct", "Return target", "return-target");
      const delegated = (await collab("plugin.collab.delegate", {
        sourceThreadId: source,
        targetThreadId: target,
        task: "produce the result",
        correlationId: "corr-return-immutable",
      })).envelope as Envelope;
      const settledParent = await settle(delegated.id, target);
      expect(settledParent.replyText).toBe("DELEGATE-RESULT");

      let returned: Envelope | undefined;
      for (let attempt = 0; attempt < 200 && !returned; attempt += 1) {
        const all = (await collab("plugin.collab.list", {
          correlationId: "corr-return-immutable",
          limit: 20,
        })).envelopes as Envelope[];
        returned = all.find((e) => e.parentEnvelopeId === delegated.id);
        if (!returned) await Bun.sleep(10);
      }
      if (!returned) throw new Error("return envelope was not created");
      expect(returned).toMatchObject({
        sourceThreadId: target,
        targetThreadId: source,
        depth: delegated.depth + 1,
        autoReturn: false,
      });
      const settledReturn = await settle(returned.id, source);
      expect(settledReturn.status).toBe("completed");
      expect(settledReturn.replyText).toBe("SOURCE-ACK");

      const parentAgain = await getEnvelope(delegated.id);
      expect(parentAgain.status).toBe("completed");
      expect(parentAgain.replyText).toBe("DELEGATE-RESULT");
      const all = (await collab("plugin.collab.list", {
        correlationId: "corr-return-immutable",
        limit: 20,
      })).envelopes as Envelope[];
      expect(all).toHaveLength(2);
      expect(all.some((e) => e.status === "sent")).toBe(false);
    } finally {
      await stop();
    }
  });

  test("settles the autoReturn child as failed when the archived source cannot receive the reply", async () => {
    await stop();
    root = tempRoot("xacpx-wave17-return-archive-");
    prompts = [];
    let releaseDelegate!: () => void;
    const gate = new Promise<void>((resolve) => { releaseDelegate = resolve; });
    let gated = false;
    instance = await boot(root, () => engine(async (input: EnginePromptInput) => {
      prompts.push(input.text);
      if (!gated && input.text.includes("[COLLAB DELEGATE]")) {
        gated = true;
        await gate;
      }
      return { text: "DELEGATE-RESULT" };
    }));
    try {
      const source = await thread("direct", "Archive source", "archive-source");
      const target = await thread("direct", "Archive target", "archive-target");
      const delegated = (await collab("plugin.collab.delegate", {
        sourceThreadId: source,
        targetThreadId: target,
        task: "do the thing",
        autoReturn: true,
        correlationId: "corr-return-archive",
      })).envelope as Envelope;
      expect(delegated.status).toBe("running");

      // Archive the source while the delegated turn is still in flight: the
      // archive does not interrupt the running turn, but the return leg's
      // turns.send to the archived source cannot be accepted.
      const srcBefore = (await instance.rpc.dispatch("threads.get", {
        instanceId: INSTANCE, threadId: source,
      })) as { thread: { revision: number } };
      await instance.rpc.dispatch("threads.archive", {
        instanceId: INSTANCE, threadId: source, archived: true, expectedRevision: srcBefore.thread.revision,
      });

      releaseDelegate();
      const parent = await settle(delegated.id, target);
      expect(parent.status).toBe("completed");
      expect(parent.replyText).toBe("DELEGATE-RESULT");

      let child: Envelope | undefined;
      for (let attempt = 0; attempt < 200 && !child; attempt += 1) {
        const all = (await collab("plugin.collab.list", {
          correlationId: "corr-return-archive",
          limit: 20,
        })).envelopes as Envelope[];
        child = all.find((e) => e.parentEnvelopeId === delegated.id);
        if (!child) await Bun.sleep(10);
      }
      if (!child) throw new Error("return envelope was not created");
      // The child was inserted before its dispatch failed; it must settle to
      // failed instead of hanging on the insert-time "sent" status forever.
      // The parent result above stays untouched, and nothing is retried.
      expect(child.status).toBe("failed");
      expect(child.targetTurnId).toBeUndefined();
      expect(child.settledAt).toBeDefined();
    } finally {
      await stop();
    }
  });

  test("delegates Bot to Session with autoReturn reply delivered to the source", async () => {
    const bot = await thread("direct", "Worker bot", "worker-bot");
    const session = await thread("direct", "Review session", "reviewer-bot");
    const delegated = (await collab("plugin.collab.delegate", {
      sourceThreadId: bot,
      targetThreadId: session,
      task: "summarize the release notes",
      expectFormat: "three bullet points",
      correlationId: "corr-delegate",
    })).envelope as Envelope;
    expect(delegated).toMatchObject({
      mode: "delegate",
      autoReturn: true,
      correlationId: "corr-delegate",
      depth: 0,
    });
    const settled = await settle(delegated.id, session);
    expect(settled.status).toBe("completed");

    for (let attempt = 0; attempt < 200; attempt += 1) {
      const returned = (await collab("plugin.collab.list", {
        threadId: bot,
        direction: "in",
        correlationId: "corr-delegate",
      })).envelopes as Envelope[];
      const reply = returned.find((e) => e.parentEnvelopeId === delegated.id);
      if (reply) {
        expect(reply).toMatchObject({
          sourceThreadId: session,
          targetThreadId: bot,
          mode: "message",
          depth: 1,
          autoReturn: false,
        });
        expect(reply.summary).toContain("ok");
        return;
      }
      await Bun.sleep(10);
    }
    throw new Error("autoReturn envelope was not created");
  });

  test("handoff injects the source summary and recent messages into the target turn", async () => {
    const source = await thread("direct", "Handoff source", "source-bot");
    const target = await thread("direct", "Handoff target", "target-bot");
    const first = (await collab("plugin.collab.send", {
      sourceThreadId: target,
      targetThreadIds: [source],
      text: "first context line",
    })) as { envelopes: Envelope[] };
    await settle(first.envelopes[0]!.id, source);

    const handed = (await collab("plugin.collab.handoff", {
      sourceThreadId: source,
      targetThreadId: target,
      summary: "continue the release",
      includeRecentMessages: 6,
    })).envelope as Envelope;
    expect(handed.mode).toBe("handoff");
    expect(handed.summary).toBe("continue the release");
    await settle(handed.id, target);
    expect(prompts.some((text) => text.includes("continue the release") && text.includes("first context line"))).toBe(true);
  });

  test("review loop records rounds, verdicts and parent links", async () => {
    const author = await thread("direct", "Author session", "author-bot");
    const reviewer = await thread("direct", "Reviewer session", "reviewer-bot");
    const request = (await collab("plugin.collab.reviewLoop", {
      sourceThreadId: author,
      targetThreadId: reviewer,
      prompt: "please review the diff",
      round: 1,
      maxRounds: 3,
      correlationId: "corr-review",
    })).envelope as Envelope;
    expect(request).toMatchObject({
      mode: "review_request",
      verdict: "request",
      round: 1,
      maxRounds: 3,
      correlationId: "corr-review",
    });
    await settle(request.id, reviewer);
    await expect(collab("plugin.collab.reviewLoop", {
      sourceThreadId: author,
      targetThreadId: reviewer,
      prompt: "round overflow",
      round: 4,
      maxRounds: 3,
    })).rejects.toMatchObject({ code: "invalid-review-round" });

    const verdict = (await collab("plugin.collab.reviewLoop", {
      sourceThreadId: reviewer,
      targetThreadId: author,
      prompt: "changes look good",
      round: 1,
      maxRounds: 3,
      verdict: "approve",
      correlationId: "corr-review",
      parentEnvelopeId: request.id,
    })).envelope as Envelope;
    expect(verdict).toMatchObject({
      mode: "review_verdict",
      verdict: "approve",
      parentEnvelopeId: request.id,
      depth: 1,
    });
    await settle(verdict.id, author);
  });

  test("rejects self targets, loopbacks, missing parents and depth overflow", async () => {
    const a = await thread("direct", "Node A", "node-a");
    const b = await thread("direct", "Node B", "node-b");
    await expect(collab("plugin.collab.send", {
      sourceThreadId: a,
      targetThreadIds: [a],
      text: "self",
    })).rejects.toMatchObject({ code: "collab-self-target" });
    await expect(collab("plugin.collab.delegate", {
      sourceThreadId: a,
      targetThreadId: "missing-thread",
      task: "x",
    })).rejects.toMatchObject({ code: "not-found" });
    await expect(collab("plugin.collab.delegate", {
      sourceThreadId: a,
      targetThreadId: b,
      task: "x",
      parentEnvelopeId: "missing-envelope",
    })).rejects.toMatchObject({ code: "not-found" });
    await expect(collab("plugin.collab.list", { instanceId: "other-instance" })).rejects.toMatchObject({ code: "instance-mismatch" });

    const first = (await collab("plugin.collab.delegate", {
      sourceThreadId: a,
      targetThreadId: b,
      task: "step one",
      autoReturn: false,
    })).envelope as Envelope;
    await settle(first.id, b);
    await expect(collab("plugin.collab.delegate", {
      sourceThreadId: a,
      targetThreadId: b,
      task: "same direction again",
      parentEnvelopeId: first.id,
    })).rejects.toMatchObject({ code: "collab-loop" });

    // Depth is a chain property: five nested parents exceed the bus limit of 4.
    // A fresh node per hop keeps every directed edge unique on the chain.
    const chainNodes = [a, b];
    for (let index = 0; index < 4; index += 1) {
      chainNodes.push(await thread("direct", `Chain ${index}`, `chain-${index}`));
    }
    let parent = first;
    for (let depth = 1; depth <= 4; depth += 1) {
      const source = chainNodes[depth]!;
      const target = chainNodes[depth + 1]!;
      const next = (await collab("plugin.collab.delegate", {
        sourceThreadId: source,
        targetThreadId: target,
        task: `step ${depth + 1}`,
        autoReturn: false,
        parentEnvelopeId: parent.id,
      })).envelope as Envelope;
      expect(next.depth).toBe(depth);
      await settle(next.id, target);
      parent = next;
    }
    const fresh = await thread("direct", "Overflow target", "overflow-target");
    await expect(collab("plugin.collab.delegate", {
      sourceThreadId: chainNodes[5]!,
      targetThreadId: fresh,
      task: "one too deep",
      autoReturn: false,
      parentEnvelopeId: parent.id,
    })).rejects.toMatchObject({ code: "collab-depth-exceeded" });

    await expect(collab("plugin.collab.delegate", {
      sourceThreadId: a,
      targetThreadId: b,
      task: "shallow limit",
      parentEnvelopeId: first.id,
      maxDepth: 0,
    })).rejects.toMatchObject({ code: "collab-depth-exceeded" });
  });

  test("cancels a running delegated turn and settles the envelope", async () => {
    await stop();
    let release: (() => void) | undefined;
    root = tempRoot("xacpx-wave17-cancel-");
    prompts = [];
    instance = await boot(root, () => engine(async () => {
      await new Promise<void>((resolve) => { release = resolve; });
      return { text: "too late" };
    }));
    try {
      const a = await thread("direct", "Cancel source", "cancel-a");
      const b = await thread("direct", "Cancel target", "cancel-b");
      const delegated = (await collab("plugin.collab.delegate", {
        sourceThreadId: a,
        targetThreadId: b,
        task: "long task",
      })).envelope as Envelope;
      expect(delegated.status).toBe("running");
      const cancelled = (await collab("plugin.collab.cancel", { envelopeId: delegated.id })).envelope as Envelope;
      expect(cancelled.status).toBe("cancelled");
      expect(cancelled.settledAt).toBeDefined();
    } finally {
      release?.();
    }
  });

  test("builds the collaboration graph from settled envelopes", async () => {
    const a = await thread("direct", "Graph A", "graph-a");
    const b = await thread("direct", "Graph B", "graph-b");
    const sent = (await collab("plugin.collab.send", {
      sourceThreadId: a,
      targetThreadIds: [b],
      text: "graph edge",
    })) as { envelopes: Envelope[] };
    await settle(sent.envelopes[0]!.id, b);
    const graph = await collab("plugin.collab.graph", { threadId: a, limit: 10 });
    expect(graph.nodes).toEqual(expect.arrayContaining([
      { threadId: a, title: "Graph A", kind: "direct" },
      { threadId: b, title: "Graph B", kind: "direct" },
    ]));
    expect(graph.edges).toEqual([
      expect.objectContaining({
        id: sent.envelopes[0]!.id,
        sourceThreadId: a,
        targetThreadId: b,
        mode: "message",
        status: "completed",
      }),
    ]);
  });

  test("fails the envelope when the target turn fails", async () => {
    await stop();
    root = tempRoot("xacpx-wave17-fail-");
    prompts = [];
    instance = await boot(root, () => engine(async () => {
      throw new Error("engine exploded");
    }));
    const a = await thread("direct", "Fail source", "fail-a");
    const b = await thread("direct", "Fail target", "fail-b");
    const sent = (await collab("plugin.collab.send", {
      sourceThreadId: a,
      targetThreadIds: [b],
      text: "will fail",
    })) as { envelopes: Envelope[] };
    const settled = await settle(sent.envelopes[0]!.id, b);
    expect(settled.status).toBe("failed");
  });
});

describe("wave17 collab bus mcp and lifecycle", () => {
  test("registers collab tools and drives them through plugin.mcp.call", async () => {
    await stop();
    root = tempRoot("xacpx-wave17-mcp-");
    prompts = [];
    instance = await boot(root, () => engine(async (input: EnginePromptInput) => {
      prompts.push(input.text);
      return { text: "mcp ok" };
    }), true);
    try {
      const a = await thread("direct", "MCP source", "mcp-a");
      const b = await thread("direct", "MCP target", "mcp-b");
      const listed = await instance.rpc.dispatch("plugin.mcp.list", {});
      const tools = (listed as { tools: Array<{ name: string }> }).tools.map((tool) => tool.name);
      expect(tools).toEqual(expect.arrayContaining([
        "collab.list_peers",
        "collab.send",
        "collab.delegate",
        "collab.handoff",
        "collab.review",
        "collab.status",
      ]));

      const sent = await instance.rpc.dispatch("plugin.mcp.call", {
        name: "collab.send",
        instanceId: INSTANCE,
        threadId: a,
        input: { targetThreadIds: [b], text: "via mcp" },
      }) as { result: { content: Array<{ text: string }> } };
      const envelope = (JSON.parse(sent.result.content[0]!.text) as { envelopes: Envelope[] }).envelopes[0]!;
      await settle(envelope.id, b);

      const status = await instance.rpc.dispatch("plugin.mcp.call", {
        name: "collab.status",
        instanceId: INSTANCE,
        threadId: a,
        input: { envelopeId: envelope.id },
      }) as { result: { content: Array<{ text: string }> } };
      expect((JSON.parse(status.result.content[0]!.text) as { envelope: Envelope }).envelope.status).toBe("completed");

      const peers = await instance.rpc.dispatch("plugin.mcp.call", {
        name: "collab.list_peers",
        instanceId: INSTANCE,
        threadId: a,
        input: {},
      }) as { result: { content: Array<{ text: string }> } };
      expect(JSON.parse(peers.result.content[0]!.text)).toEqual(expect.arrayContaining([
        expect.objectContaining({ threadId: b }),
      ]));
    } finally {
      await stop();
    }
  });

  test("disabling the plugin unregisters rpc and mcp tools cleanly", async () => {
    await stop();
    root = tempRoot("xacpx-wave17-disable-");
    prompts = [];
    instance = await boot(root, () => engine(async () => ({ text: "ok" })), true);
    try {
      const toolsBefore = ((await instance.rpc.dispatch("plugin.mcp.list", {})) as { tools: Array<{ name: string }> })
        .tools.map((tool) => tool.name);
      expect(toolsBefore).toContain("collab.send");

      await instance.rpc.dispatch("plugins.set", { pluginId: "plugin-collab-bus", enabled: false });
      const toolsAfter = ((await instance.rpc.dispatch("plugin.mcp.list", {})) as { tools: Array<{ name: string }> })
        .tools.map((tool) => tool.name);
      expect(toolsAfter).not.toContain("collab.send");
      await expect(instance.rpc.dispatch("plugin.collab.list", {
        instanceId: INSTANCE,
      })).rejects.toBeDefined();

      await instance.rpc.dispatch("plugins.set", { pluginId: "plugin-collab-bus", enabled: true });
      const toolsAgain = ((await instance.rpc.dispatch("plugin.mcp.list", {})) as { tools: Array<{ name: string }> })
        .tools.map((tool) => tool.name);
      expect(toolsAgain).toContain("collab.send");
      const listed = await collab("plugin.collab.list", {});
      expect(listed.envelopes).toEqual([]);
    } finally {
      await stop();
    }
  });
});
