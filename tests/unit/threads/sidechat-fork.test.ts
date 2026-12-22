import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { EnginePromptInput } from "../../../src/bridge/engine/runtime-engine-contract";
import { createXacpxKernel } from "../../../src/kernel/index";
import type { XacpxKernel } from "../../../src/kernel/context";
import { DbPlugin } from "../../../src/threads/plugin/db-plugin";
import { DefaultRouterPlugin } from "../../../src/threads/plugin/default-router-plugin";
import { ThreadsPlugin } from "../../../src/threads/plugin/threads-plugin";

const open: XacpxKernel[] = [];

afterEach(async () => {
  await Promise.all(open.splice(0).map((kernel) => kernel.stop()));
});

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

async function startKernel() {
  const root = mkdtempSync(join(tmpdir(), "xacpx-sidechat-fork-"));
  const prompts: EnginePromptInput[] = [];
  let failNextPrompt = false;
  let promptGate: Promise<void> | undefined;
  const engine = {
    start: () => {},
    dispose: async () => {},
    prompt: async (input: EnginePromptInput) => {
      prompts.push(input);
      if (promptGate) {
        const gate = promptGate;
        promptGate = undefined;
        await gate;
      }
      if (failNextPrompt) {
        failNextPrompt = false;
        throw new Error("prompt failed");
      }
      const last = input.text.trimEnd().split("\n").at(-1)?.trim() ?? "";
      if (last.startsWith("LONG:")) return { text: `R:${last.slice(5)}` };
      if (last === "Q-A") return { text: "Answer A" };
      if (last === "Q-B") return { text: "Answer B" };
      if (last === "follow 1") return { text: "Side reply 1" };
      if (last === "follow 2") return { text: "Side reply 2" };
      return { text: "ok" };
    },
    cancel: async () => ({ cancelled: true, message: "cancelled" }),
  };
  let plugin: ThreadsPlugin | undefined;
  const kernel = await createXacpxKernel({
    runtime: { createEngine: () => engine },
    setup: async (ctx) => {
      await ctx.plugin(DbPlugin);
      await ctx.plugin(ThreadsPlugin, { instanceId: "i1", scheduler: { intervalMs: 10, maxConcurrent: 1 } });
      await ctx.plugin(DefaultRouterPlugin);
      plugin = (ctx as unknown as { threads: ThreadsPlugin }).threads;
    },
  });
  open.push(kernel);
  const threads = plugin!.core;
  const workspace = threads.createWorkspace({ id: "ws", name: "ws", path: root, executionInstanceId: "i1" });
  threads.createProfile({ id: "alpha", name: "alpha", agent: "alpha", driver: "owner-driver", workspaceId: workspace.id });
  threads.createProfile({ id: "beta", name: "beta", agent: "beta", driver: "beta", workspaceId: workspace.id });
  return {
    root,
    kernel,
    prompts,
    threads,
    workspace,
    failNextPrompt: () => { failNextPrompt = true; },
    holdNextPrompt: () => {
      let release!: () => void;
      promptGate = new Promise<void>((resolve) => { release = resolve; });
      return release;
    },
    stop: async () => {
      await kernel.stop();
      await removeTemp(root);
    },
  };
}

async function rpc(kernel: XacpxKernel, name: string, input: Record<string, unknown>): Promise<any> {
  return kernel.rpc.dispatch(name, { instanceId: "i1", ...input });
}

async function waitTerminal(kernel: XacpxKernel, threadId: string, runId: string): Promise<void> {
  for (let index = 0; index < 300; index += 1) {
    const run = await rpc(kernel, "turns.runs.get", { threadId, runId }) as { turn: { state: string } };
    if (run.turn.state === "terminal") return;
    await Bun.sleep(10);
  }
  throw new Error("turn did not become terminal");
}

async function sendAndSettle(kernel: XacpxKernel, threadId: string, text: string, requestId: string): Promise<string> {
  const accepted = await rpc(kernel, "turns.send", { threadId, text, requestId }) as { turn: { id: string } };
  await waitTerminal(kernel, threadId, accepted.turn.id);
  return accepted.turn.id;
}

async function messageTexts(kernel: XacpxKernel, threadId: string): Promise<string[]> {
  const page = await rpc(kernel, "threads.timeline.get", { threadId, limit: 200 }) as {
    events: Array<{ kind: string; payload?: { text?: string } }>;
  };
  return page.events
    .filter((event) => event.kind === "message" && typeof event.payload?.text === "string")
    .map((event) => event.payload!.text!);
}

function sessionWithAlpha(
  services: Awaited<ReturnType<typeof startKernel>>,
  title: string,
  extra: { parentThreadId?: string; switchTarget?: Record<string, unknown> } = {},
) {
  const thread = services.threads.createThread({
    kind: "session",
    title,
    workspaceId: services.workspace.id,
    ...(extra.parentThreadId ? { parentThreadId: extra.parentThreadId } : {}),
    policy: {
      instanceId: "i1",
      ...(extra.switchTarget ? { switch: extra.switchTarget } : {}),
    },
    executionInstanceId: "i1",
    executionDriver: "owner-driver",
  });
  services.threads.addMember({ threadId: thread.id, profileId: "alpha", role: "lead" });
  return thread;
}

test("full handoff carries ordered user and assistant history once, keeps the custom title, and inherits model and effort", async () => {
  const services = await startKernel();
  try {
    const { kernel, prompts, threads, workspace } = services;
    const source = threads.createThread({
      kind: "session",
      title: "Main source",
      workspaceId: workspace.id,
      policy: { instanceId: "i1", switch: { agent: "alpha", model: "gpt-5", effort: "high" } },
      executionInstanceId: "i1",
      executionDriver: "owner-driver",
    });
    threads.addMember({ threadId: source.id, profileId: "alpha", role: "lead" });
    await sendAndSettle(kernel, source.id, "Q-A", "q-a");
    await sendAndSettle(kernel, source.id, "Q-B", "q-b");
    expect(prompts[0]?.text).toBe("Q-A");
    expect(prompts[1]?.text).toBe("Q-B");
    expect(prompts[1]?.model).toBe("gpt-5");
    expect(prompts[1]?.effort).toBe("high");

    const forked = await rpc(kernel, "threads.fork", {
      threadId: source.id,
      handoffMode: "full",
      title: "追问 · Main source",
      detachParent: true,
      targetKind: "session",
    }) as { thread: { id: string; title: string; kind: string; parentThreadId?: string; workspaceId?: string; switchTarget?: Record<string, unknown> } };
    expect(forked.thread).toMatchObject({
      kind: "session",
      title: "追问 · Main source",
      workspaceId: source.workspaceId,
      switchTarget: { agent: "alpha", model: "gpt-5", effort: "high" },
    });
    expect(forked.thread.parentThreadId).toBeUndefined();

    const timeline = await rpc(kernel, "threads.timeline.get", { threadId: forked.thread.id, limit: 200 }) as {
      events: Array<{ kind: string; payload?: Record<string, unknown> }>;
    };
    expect(timeline.events).toContainEqual(expect.objectContaining({
      kind: "handoff",
      payload: expect.objectContaining({ mode: "full", sourceThreadId: source.id }),
    }));
    expect(JSON.stringify(timeline.events)).not.toContain("Fork handoff");
    expect(await messageTexts(kernel, source.id)).toEqual(["Q-A", "Q-B"]);

    const firstTurn = await sendAndSettle(kernel, forked.thread.id, "follow 1", "follow-1");
    expect(prompts.at(-1)?.text).toBe(
      `Fork handoff (full) from ${source.id}:\nUser: Q-A\n\nAssistant: Answer A\n\nUser: Q-B\n\nAssistant: Answer B\n\nfollow 1`,
    );
    expect(prompts.at(-1)).toMatchObject({ agent: "alpha", model: "gpt-5", effort: "high", driver: "owner-driver" });
    const handoff = (threads.getThread(forked.thread.id).policy as { handoff?: Record<string, unknown> }).handoff;
    expect(handoff).toMatchObject({ mode: "full", consumed: true, deliveredTurnId: firstTurn });

    await sendAndSettle(kernel, forked.thread.id, "follow 2", "follow-2");
    expect(prompts.at(-1)?.text).toBe("follow 2");
    expect(prompts.at(-1)).toMatchObject({ model: "gpt-5", effort: "high" });
    expect(await messageTexts(kernel, forked.thread.id)).toEqual(["Q-A", "Q-B", "follow 1", "follow 2"]);
  } finally {
    await services.stop();
  }
});

test("summary handoff carries both roles, falls back to the fork title, and injects only once", async () => {
  const services = await startKernel();
  try {
    const { kernel, prompts } = services;
    const source = sessionWithAlpha(services, "Summary source");
    await sendAndSettle(kernel, source.id, "Q-A", "summary-q-a");
    const forked = await rpc(kernel, "threads.fork", {
      threadId: source.id,
      handoffMode: "summary",
    }) as { thread: { id: string; title: string } };
    expect(forked.thread.title).toBe("Summary source (fork)");
    await sendAndSettle(kernel, forked.thread.id, "follow 1", "summary-follow-1");
    expect(prompts.at(-1)?.text).toBe(
      `Fork handoff (summary) from ${source.id}:\nUser: Q-A\n\nAssistant: Answer A\n\nfollow 1`,
    );
    await sendAndSettle(kernel, forked.thread.id, "follow 2", "summary-follow-2");
    expect(prompts.at(-1)?.text).toBe("follow 2");
  } finally {
    await services.stop();
  }
});

test("an empty main thread sends its first follow-up normally with no empty handoff", async () => {
  const services = await startKernel();
  try {
    const { kernel, prompts, threads } = services;
    const source = sessionWithAlpha(services, "Empty source", { switchTarget: { agent: "alpha" } });
    const forked = await rpc(kernel, "threads.fork", {
      threadId: source.id,
      handoffMode: "full",
      title: "追问 · Empty source",
      detachParent: true,
    }) as { thread: { id: string } };
    expect(await messageTexts(kernel, forked.thread.id)).toEqual([]);
    await sendAndSettle(kernel, forked.thread.id, "follow 1", "empty-follow-1");
    expect(prompts.at(-1)?.text).toBe("follow 1");
    expect(await messageTexts(kernel, forked.thread.id)).toEqual(["follow 1"]);
    const handoff = (threads.getThread(forked.thread.id).policy as { handoff?: Record<string, unknown> }).handoff;
    expect(handoff).toMatchObject({ mode: "full", consumed: true });
  } finally {
    await services.stop();
  }
});

test("cross-agent fork drops source model/effort while same-agent fork preserves them", async () => {
  const services = await startKernel();
  try {
    const { kernel, threads, workspace } = services;
    const source = threads.createThread({
      kind: "session",
      title: "Agent source",
      workspaceId: workspace.id,
      policy: { instanceId: "i1", switch: { agent: "alpha", model: "gpt-5", effort: "high" } },
      executionInstanceId: "i1",
      executionDriver: "owner-driver",
    });
    threads.addMember({ threadId: source.id, profileId: "alpha", role: "lead" });

    const beta = await rpc(kernel, "threads.fork", {
      threadId: source.id,
      targetAgent: "beta",
      targetKind: "session",
      title: "Beta side chat",
    }) as { thread: { id: string; kind: string; switchTarget?: Record<string, unknown> } };
    expect(beta.thread.kind).toBe("session");
    expect(beta.thread.switchTarget).toEqual({ agent: "beta" });
    const betaLead = threads.db.transaction((db) => db.get<{ agent: string; role: string }>(
      `SELECT p.agent, m.role FROM members m JOIN profiles p ON p.id = m.profile_id
       WHERE m.thread_id = ? ORDER BY CASE m.role WHEN 'lead' THEN 0 ELSE 1 END, m.id LIMIT 1`,
      [beta.thread.id],
    ), "deferred");
    expect(betaLead).toEqual({ agent: "beta", role: "lead" });

    const alpha = await rpc(kernel, "threads.fork", {
      threadId: source.id,
      targetAgent: "alpha",
      targetKind: "session",
      title: "Alpha side chat",
    }) as { thread: { switchTarget?: Record<string, unknown> } };
    expect(alpha.thread.switchTarget).toEqual({ agent: "alpha", model: "gpt-5", effort: "high" });
  } finally {
    await services.stop();
  }
});

test("a failed first side turn keeps the handoff unconsumed and retries with full main history", async () => {
  const services = await startKernel();
  try {
    const { kernel, prompts, threads } = services;
    const source = sessionWithAlpha(services, "Retry source");
    await sendAndSettle(kernel, source.id, "Q-A", "retry-q-a");
    const forked = await rpc(kernel, "threads.fork", {
      threadId: source.id,
      handoffMode: "full",
      title: "追问 · Retry source",
      detachParent: true,
      targetKind: "session",
    }) as { thread: { id: string } };

    services.failNextPrompt();
    await sendAndSettle(kernel, forked.thread.id, "follow 1", "retry-follow-1");
    expect(prompts.at(-1)?.text).toBe(
      `Fork handoff (full) from ${source.id}:\nUser: Q-A\n\nAssistant: Answer A\n\nfollow 1`,
    );
    const afterFailure = (threads.getThread(forked.thread.id).policy as { handoff?: Record<string, unknown> }).handoff;
    expect(afterFailure).toMatchObject({ mode: "full", consumed: false });
    expect(afterFailure?.deliveredTurnId).toBeUndefined();

    const retryTurn = await sendAndSettle(kernel, forked.thread.id, "follow 1 retry", "retry-follow-2");
    expect(prompts.at(-1)?.text).toBe(
      `Fork handoff (full) from ${source.id}:\nUser: Q-A\n\nAssistant: Answer A\n\nfollow 1 retry`,
    );
    const afterSuccess = (threads.getThread(forked.thread.id).policy as { handoff?: Record<string, unknown> }).handoff;
    expect(afterSuccess).toMatchObject({ mode: "full", consumed: true, deliveredTurnId: retryTurn });

    await sendAndSettle(kernel, forked.thread.id, "follow 2", "retry-follow-3");
    expect(prompts.at(-1)?.text).toBe("follow 2");
  } finally {
    await services.stop();
  }
});

test("a cancelled first side turn clears deliveredTurnId and retries with the full handoff", async () => {
  const services = await startKernel();
  let releasePrompt: (() => void) | undefined;
  try {
    const { kernel, prompts, threads } = services;
    const source = sessionWithAlpha(services, "Cancel source");
    await sendAndSettle(kernel, source.id, "Q-A", "cancel-q-a");
    const forked = await rpc(kernel, "threads.fork", {
      threadId: source.id,
      handoffMode: "full",
      title: "追问 · Cancel source",
      detachParent: true,
      targetKind: "session",
    }) as { thread: { id: string } };

    releasePrompt = services.holdNextPrompt();
    const accepted = await rpc(kernel, "turns.send", {
      threadId: forked.thread.id,
      text: "follow 1",
      requestId: "cancel-follow-1",
    }) as { turn: { id: string } };
    for (let attempt = 0; attempt < 300 && !prompts.some((prompt) => prompt.text.includes("follow 1")); attempt += 1) {
      await Bun.sleep(5);
    }
    expect(prompts.at(-1)?.text).toContain("Fork handoff (full)");
    const afterDelivery = (threads.getThread(forked.thread.id).policy as { handoff?: Record<string, unknown> }).handoff;
    expect(afterDelivery?.deliveredTurnId).toBe(accepted.turn.id);

    await rpc(kernel, "turns.cancel", { threadId: forked.thread.id, runId: accepted.turn.id });
    releasePrompt();
    releasePrompt = undefined;
    await waitTerminal(kernel, forked.thread.id, accepted.turn.id);
    await Bun.sleep(20);

    const afterCancel = (threads.getThread(forked.thread.id).policy as { handoff?: Record<string, unknown> }).handoff;
    expect(afterCancel).toMatchObject({ mode: "full", consumed: false });
    expect(afterCancel?.deliveredTurnId).toBeUndefined();

    await sendAndSettle(kernel, forked.thread.id, "follow 1 retry", "cancel-retry");
    expect(prompts.at(-1)?.text).toBe(
      `Fork handoff (full) from ${source.id}:\nUser: Q-A\n\nAssistant: Answer A\n\nfollow 1 retry`,
    );
    const afterSuccess = (threads.getThread(forked.thread.id).policy as { handoff?: Record<string, unknown> }).handoff;
    expect(afterSuccess).toMatchObject({ mode: "full", consumed: true });
  } finally {
    releasePrompt?.();
    await services.stop();
  }
});

test("summary handoff keeps only the last three role-labelled entries", async () => {
  const services = await startKernel();
  try {
    const { kernel, prompts } = services;
    const source = sessionWithAlpha(services, "Summary source");
    await sendAndSettle(kernel, source.id, "Q-A", "summary-three-q-a");
    await sendAndSettle(kernel, source.id, "Q-B", "summary-three-q-b");
    const forked = await rpc(kernel, "threads.fork", {
      threadId: source.id,
      handoffMode: "summary",
      title: "Summary side",
      targetKind: "session",
    }) as { thread: { id: string } };
    await sendAndSettle(kernel, forked.thread.id, "follow 1", "summary-three-follow");
    expect(prompts.at(-1)?.text).toBe(
      `Fork handoff (summary) from ${source.id}:\nAssistant: Answer A\n\nUser: Q-B\n\nAssistant: Answer B\n\nfollow 1`,
    );
  } finally {
    await services.stop();
  }
});

test("over-32KB full handoff keeps newest complete entries and prepends a truncation note", async () => {
  const services = await startKernel();
  try {
    const { kernel, prompts } = services;
    const source = sessionWithAlpha(services, "Long source");
    for (const digit of ["1", "2", "3"]) {
      await sendAndSettle(kernel, source.id, `LONG:${digit.repeat(11000)}`, `long-${digit}`);
    }
    const forked = await rpc(kernel, "threads.fork", {
      threadId: source.id,
      handoffMode: "full",
      title: "Long side",
      targetKind: "session",
    }) as { thread: { id: string } };
    await sendAndSettle(kernel, forked.thread.id, "follow 1", "long-follow");
    const prompt = prompts.at(-1)?.text ?? "";
    const header = `Fork handoff (full) from ${source.id}:\n`;
    const suffix = "\n\nfollow 1";
    expect(prompt.startsWith(header)).toBe(true);
    expect(prompt.endsWith(suffix)).toBe(true);
    const context = prompt.slice(header.length, prompt.length - suffix.length);
    expect(context.length).toBeLessThanOrEqual(32_000);
    const note = "[Earlier conversation omitted to fit the context limit]\n\n";
    expect(context.startsWith(note)).toBe(true);
    const body = context.slice(note.length);
    const entries = body.split("\n\n");
    expect(entries).toHaveLength(2);
    expect(entries[0]!.startsWith("User: LONG:333")).toBe(true);
    expect(entries[1]!.startsWith("Assistant: R:333")).toBe(true);
    expect(body).not.toContain("LONG:111");
    expect(body).not.toContain("LONG:222");
    for (const entry of entries) expect(/^(User|Assistant): /.test(entry)).toBe(true);
  } finally {
    await services.stop();
  }
});

test("overlong newest handoff entry truncates at a safe boundary without breaking prefix or surrogate pairs", async () => {
  const services = await startKernel();
  try {
    const { kernel, prompts } = services;
    const source = sessionWithAlpha(services, "Emoji source");
    await sendAndSettle(kernel, source.id, `LONG:${"😀".repeat(17000)}`, "emoji-q");
    const forked = await rpc(kernel, "threads.fork", {
      threadId: source.id,
      handoffMode: "full",
      title: "Emoji side",
      targetKind: "session",
    }) as { thread: { id: string } };
    await sendAndSettle(kernel, forked.thread.id, "follow 1", "emoji-follow");
    const prompt = prompts.at(-1)?.text ?? "";
    const header = `Fork handoff (full) from ${source.id}:\n`;
    const suffix = "\n\nfollow 1";
    const context = prompt.slice(header.length, prompt.length - suffix.length);
    expect(context.length).toBeLessThanOrEqual(32_000);
    const note = "[Earlier conversation omitted to fit the context limit]\n\n";
    expect(context.startsWith(note)).toBe(true);
    const body = context.slice(note.length);
    expect(body.startsWith("Assistant: R:😀")).toBe(true);
    expect(body.endsWith("\n…[truncated]")).toBe(true);
    for (let index = 0; index < context.length; index += 1) {
      const code = context.charCodeAt(index);
      if (code >= 0xD800 && code <= 0xDBFF) {
        const next = context.charCodeAt(index + 1);
        expect(next >= 0xDC00 && next <= 0xDFFF).toBe(true);
        index += 1;
      } else {
        expect(code >= 0xDC00 && code <= 0xDFFF).toBe(false);
      }
    }
  } finally {
    await services.stop();
  }
});

test("detachParent makes a nested session fork independent while a topic fork stays attached to its parent", async () => {
  const services = await startKernel();
  try {
    const { kernel, prompts, threads, workspace } = services;
    const parent = sessionWithAlpha(services, "Nested parent");
    const child = sessionWithAlpha(services, "Nested child", {
      parentThreadId: parent.id,
      switchTarget: { agent: "alpha" },
    });
    await sendAndSettle(kernel, child.id, "Q-A", "nested-q-a");
    const detached = await rpc(kernel, "threads.fork", {
      threadId: child.id,
      handoffMode: "full",
      title: "追问 · Nested child",
      detachParent: true,
    }) as { thread: { id: string; parentThreadId?: string } };
    expect(detached.thread.parentThreadId).toBeUndefined();
    await rpc(kernel, "threads.delete", { threadId: parent.id, mode: "delete" });
    await sendAndSettle(kernel, detached.thread.id, "follow 1", "detached-follow-1");
    expect(prompts.at(-1)?.text).toBe(
      `Fork handoff (full) from ${child.id}:\nUser: Q-A\n\nAssistant: Answer A\n\nfollow 1`,
    );
    expect(await messageTexts(kernel, detached.thread.id)).toEqual(["Q-A", "follow 1"]);

    const topicParent = sessionWithAlpha(services, "Topic parent");
    const topic = threads.createThread({
      kind: "topic",
      parentThreadId: topicParent.id,
      title: "Topic source",
      workspaceId: workspace.id,
      policy: { instanceId: "i1" },
      executionInstanceId: "i1",
      executionDriver: "owner-driver",
    });
    threads.addMember({ threadId: topic.id, profileId: "alpha", role: "lead" });
    await sendAndSettle(kernel, topic.id, "Q-B", "topic-q-b");
    const topicFork = await rpc(kernel, "threads.fork", {
      threadId: topic.id,
      handoffMode: "full",
      title: "追问 · Topic source",
      detachParent: true,
    }) as { thread: { id: string; kind: string; parentThreadId?: string } };
    expect(topicFork.thread.kind).toBe("topic");
    expect(topicFork.thread.parentThreadId).toBe(topicParent.id);
    await rpc(kernel, "threads.delete", { threadId: topic.id, mode: "delete" });
    await sendAndSettle(kernel, topicFork.thread.id, "follow 1", "topic-follow-1");
    expect(prompts.at(-1)?.text).toBe(
      `Fork handoff (full) from ${topic.id}:\nUser: Q-B\n\nAssistant: Answer B\n\nfollow 1`,
    );
  } finally {
    await services.stop();
  }
});
