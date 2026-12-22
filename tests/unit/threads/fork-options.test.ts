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

function makeEngine() {
  const prompts: EnginePromptInput[] = [];
  const state = { failNextEnsure: false };
  return {
    prompts,
    failNextEnsure: () => { state.failNextEnsure = true; },
    engine: {
      start: () => {},
      dispose: async () => {},
      ensureSession: async () => {
        if (state.failNextEnsure) {
          state.failNextEnsure = false;
          throw new Error("init failed");
        }
      },
      prompt: async (input: EnginePromptInput) => {
        prompts.push(input);
        return { text: "ok" };
      },
      cancel: async () => ({ cancelled: true, message: "cancelled" }),
    },
  };
}

async function waitForTerminal(kernel: XacpxKernel, threadId: string, runId: string): Promise<void> {
  for (let index = 0; index < 300; index += 1) {
    const run = await kernel.rpc.dispatch("turns.runs.get", { instanceId: "i1", threadId, runId }) as {
      turn: { state: string };
    };
    if (run.turn.state === "terminal") return;
    await Bun.sleep(10);
  }
  throw new Error("turn did not become terminal");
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

test("threads.fork applies execution target, lead agent, and first-turn handoff mode", async () => {
  const root = mkdtempSync(join(tmpdir(), "xacpx-fork-options-"));
  const runtime = makeEngine();
  let plugin: ThreadsPlugin | undefined;
  const kernel = await createXacpxKernel({
    runtime: { createEngine: () => runtime.engine },
    setup: async (ctx) => {
      await ctx.plugin(DbPlugin);
      await ctx.plugin(ThreadsPlugin, { instanceId: "i1", scheduler: { intervalMs: 10, maxConcurrent: 1 } });
      await ctx.plugin(DefaultRouterPlugin);
      plugin = (ctx as unknown as { threads: ThreadsPlugin }).threads;
    },
  });
  open.push(kernel);

  try {
    const threads = plugin!.core;
    const workspace = threads.createWorkspace({ id: "ws", name: "ws", path: root, executionInstanceId: "i1" });
    threads.createProfile({ id: "alpha", name: "alpha", agent: "alpha", driver: "owner-driver", workspaceId: workspace.id });
    threads.createProfile({ id: "beta", name: "beta", agent: "beta", driver: "beta", workspaceId: workspace.id });
    const source = threads.createThread({
      kind: "direct",
      title: "Source",
      workspaceId: workspace.id,
      policy: { instanceId: "i1" },
      executionInstanceId: "i1",
      executionDriver: "owner-driver",
    });
    threads.addMember({ threadId: source.id, profileId: "alpha", role: "lead" });
    const sourceTurn = await kernel.rpc.dispatch("turns.send", {
      instanceId: "i1",
      threadId: source.id,
      text: "prior context",
      requestId: "source-turn",
    }) as { turn: { id: string } };
    await waitForTerminal(kernel, source.id, sourceTurn.turn.id);

    const forked = await kernel.rpc.dispatch("threads.fork", {
      instanceId: "i1",
      threadId: source.id,
      executionInstanceId: "remote-1",
      targetAgent: "beta",
      handoffMode: "summary",
    }) as { thread: { id: string; executionInstanceId: string; executionDriver?: string; switchTarget?: { agent: string } } };
    expect(forked.thread.executionInstanceId).toBe("remote-1");
    expect(forked.thread.executionDriver).toBeUndefined();
    expect(forked.thread.switchTarget).toEqual({ agent: "beta" });

    const lead = threads.db.transaction((db) => db.get<{ agent: string; role: string }>(
      `SELECT p.agent, m.role FROM members m JOIN profiles p ON p.id = m.profile_id
       WHERE m.thread_id = ? ORDER BY CASE m.role WHEN 'lead' THEN 0 ELSE 1 END, m.id LIMIT 1`,
      [forked.thread.id],
    ), "deferred");
    expect(lead).toEqual({ agent: "beta", role: "lead" });
    const timeline = await kernel.rpc.dispatch("threads.timeline.get", {
      instanceId: "i1",
      threadId: forked.thread.id,
    }) as { events: Array<{ kind: string; payload: { mode?: string; sourceThreadId?: string } }> };
    expect(timeline.events).toContainEqual(expect.objectContaining({
      kind: "handoff",
      payload: expect.objectContaining({ mode: "summary", sourceThreadId: source.id }),
    }));

    runtime.failNextEnsure();
    const first = await kernel.rpc.dispatch("turns.send", {
      instanceId: "i1",
      threadId: forked.thread.id,
      text: "continue",
      requestId: "fork-first",
    }) as { turn: { id: string } };
    await waitForTerminal(kernel, forked.thread.id, first.turn.id);
    expect(runtime.prompts).toHaveLength(1);

    const retry = await kernel.rpc.dispatch("turns.send", {
      instanceId: "i1",
      threadId: forked.thread.id,
      text: "continue",
      requestId: "fork-retry",
    }) as { turn: { id: string } };
    await waitForTerminal(kernel, forked.thread.id, retry.turn.id);
    expect(runtime.prompts.at(-1)?.agent).toBe("beta");
    expect(runtime.prompts.at(-1)?.driver).toBeUndefined();
    expect(runtime.prompts.at(-1)?.text).toBe(`Fork handoff (summary) from ${source.id}:\nUser: prior context\n\nAssistant: ok\n\ncontinue`);

    const second = await kernel.rpc.dispatch("turns.send", {
      instanceId: "i1",
      threadId: forked.thread.id,
      text: "again",
      requestId: "fork-second",
    }) as { turn: { id: string } };
    await waitForTerminal(kernel, forked.thread.id, second.turn.id);
    expect(runtime.prompts.at(-1)?.text).toBe("again");

    const remoteTarget = await kernel.rpc.dispatch("turns.send", {
      instanceId: "i1",
      threadId: source.id,
      text: "remote target",
      requestId: "remote-target",
      target: { agent: "alpha", executionInstanceId: "remote-1" },
    }) as { turn: { id: string } };
    await waitForTerminal(kernel, source.id, remoteTarget.turn.id);
    expect(runtime.prompts.at(-1)?.driver).toBeUndefined();

    const fresh = await kernel.rpc.dispatch("threads.fork", {
      instanceId: "i1",
      threadId: source.id,
      executionInstanceId: "remote-1",
      targetAgent: "beta",
      handoffMode: "none",
    }) as { thread: { id: string } };
    const freshTurn = await kernel.rpc.dispatch("turns.send", {
      instanceId: "i1",
      threadId: fresh.thread.id,
      text: "fresh",
      requestId: "fork-fresh",
    }) as { turn: { id: string } };
    await waitForTerminal(kernel, fresh.thread.id, freshTurn.turn.id);
    expect(runtime.prompts.at(-1)?.text).toBe("fresh");

    const full = await kernel.rpc.dispatch("threads.fork", {
      instanceId: "i1",
      threadId: source.id,
      executionInstanceId: "remote-1",
      targetAgent: "beta",
      handoffMode: "full",
    }) as { thread: { id: string } };
    const fullTurn = await kernel.rpc.dispatch("turns.send", {
      instanceId: "i1",
      threadId: full.thread.id,
      text: "carry",
      requestId: "fork-full",
    }) as { turn: { id: string } };
    await waitForTerminal(kernel, full.thread.id, fullTurn.turn.id);
    expect(runtime.prompts.at(-1)?.text).toBe(`Fork handoff (full) from ${source.id}:\nUser: prior context\n\nAssistant: ok\n\nUser: remote target\n\nAssistant: ok\n\ncarry`);

    const group = threads.createThread({
      kind: "group",
      title: "Group source",
      workspaceId: workspace.id,
      policy: { instanceId: "i1", collaboration: "roundtable" },
      executionInstanceId: "i1",
      executionDriver: "owner-driver",
    });
    threads.addMember({ threadId: group.id, profileId: "alpha", role: "lead" });
    threads.addMember({ threadId: group.id, profileId: "beta", role: "member" });
    const groupSourceTurn = await kernel.rpc.dispatch("turns.send", {
      instanceId: "i1",
      threadId: group.id,
      text: "group context",
      requestId: "group-source",
    }) as { turn: { id: string } };
    await waitForTerminal(kernel, group.id, groupSourceTurn.turn.id);
    const groupFork = await kernel.rpc.dispatch("threads.fork", {
      instanceId: "i1",
      threadId: group.id,
      targetAgent: "beta",
      handoffMode: "summary",
    }) as { thread: { id: string } };
    await kernel.rpc.dispatch("policies.update", {
      instanceId: "i1",
      threadId: groupFork.thread.id,
      collaboration: "roundtable",
    });
    const beforeGroupFork = runtime.prompts.length;
    const groupTurn = await kernel.rpc.dispatch("turns.send", {
      instanceId: "i1",
      threadId: groupFork.thread.id,
      text: "group continue",
      requestId: "group-fork",
    }) as { turn: { id: string } };
    await waitForTerminal(kernel, groupFork.thread.id, groupTurn.turn.id);
    const groupPrompts = runtime.prompts.slice(beforeGroupFork);
    expect(groupPrompts).toHaveLength(2);
    for (const prompt of groupPrompts) {
      expect(prompt.text).toBe(`Fork handoff (summary) from ${group.id}:\nUser: group context\n\nAssistant: ok\n\nAssistant: ok\n\ngroup continue`);
    }
  } finally {
    await kernel.stop();
    await removeTemp(root);
  }
});
