import { expect, test } from "bun:test";

import { RpcError } from "@ganglion/xacpx-relay-protocol";

import type { Context } from "../../../src/kernel/context.js";
import { bootXacpxKernel } from "../../../src/kernel/bootstrap.js";
import { cleanupRoot, engine, INSTANCE, tempRoot, waitForTerminal } from "./wave3-helpers.js";

let traceCalls = 0;

const extension = Object.assign((ctx: Context) => {
  ctx.kernelExtensions.registerThreadDispatchGuard({
    id: "acme:dispatch-guard",
    priority: 200,
    validate(input) {
      if (input.text === "blocked") throw new RpcError("third-party-blocked", "blocked by extension");
    },
  });
  ctx.kernelExtensions.registerRoundtablePlanner({
    id: "acme:roundtable",
    priority: 200,
    plan() { return { rounds: 3 }; },
  });
  ctx.kernelExtensions.registerTraceProjection({
    id: "acme:trace",
    priority: 200,
    project(input) {
      traceCalls += 1;
      return {
        detail: {
          turn: { id: input.turnId, threadId: input.threadId, status: "custom", createdAt: new Date(0).toISOString(), updatedAt: new Date(0).toISOString() },
          members: [], toolSteps: [], pendingInteractions: [],
        },
        subagents: [],
        sessions: [],
      };
    },
  });
  ctx.kernelExtensions.registerWorktreePolicy({
    id: "acme:worktree",
    priority: 200,
    decide() { return { allowed: false, branchPrefix: "acme" }; },
  });
}, { inject: ["kernelExtensions"] });

async function bootWithExtension(root: string) {
  return await bootXacpxKernel({
    instanceId: INSTANCE, stateDir: root, dbPath: `${root}/xacpx.sqlite`,
    workspaces: [{ name: "home", cwd: root }],
    runtime: { createEngine: () => engine(async () => ({ text: "ok" })) },
    scheduler: { intervalMs: 5 },
    plugins: [{ id: "acme-wave3-settings", name: "Acme Wave 3", version: "1.0.0", component: extension }],
    schedulerPlugin: false, mcpPlugin: false, marketPlugin: false, webShellPlugin: false,
  });
}

test("third-party extensions override dispatch, roundtable and trace projections", async () => {
  const root = tempRoot("xacpx-wave3-extensions-");
  const instance = await bootWithExtension(root);
  try {
    await instance.plugins.set("acme-wave3-settings", true);
    expect(await instance.kernelExtensions.decideWorktree({
      instanceId: INSTANCE, threadId: "th_test", workspaceCwd: root,
    })).toMatchObject({ allowed: false, branchPrefix: "acme" });
    const created = await instance.rpc.dispatch("threads.create", {
      instanceId: INSTANCE, kind: "direct", agent: "codex", botId: "extension-bot", workspace: "home", title: "Extension bot",
    }) as { thread: { id: string } };
    await expect(instance.rpc.dispatch("turns.send", {
      instanceId: INSTANCE, threadId: created.thread.id, text: "blocked", requestId: "extension-blocked",
    })).rejects.toMatchObject({ code: "third-party-blocked" });

    const sent = await instance.rpc.dispatch("turns.send", {
      instanceId: INSTANCE, threadId: created.thread.id, text: "allowed", requestId: "extension-allowed",
    }) as { turn: { id: string } };
    await waitForTerminal(instance, created.thread.id, sent.turn.id);
    const detail = await instance.rpc.dispatch("plugin.trace.runDetail", {
      instanceId: INSTANCE, threadId: created.thread.id, turnId: sent.turn.id,
    }) as { detail: { turn: { status: string } } };
    expect(detail.detail.turn.status).toBe("custom");
    expect(traceCalls).toBe(1);
    await expect(instance.rpc.dispatch("plugin.trace.runDetail", {
      instanceId: "another-instance", threadId: created.thread.id, turnId: sent.turn.id,
    })).rejects.toMatchObject({ code: "instance-mismatch" });
    expect(traceCalls).toBe(1);

    const group = await instance.rpc.dispatch("threads.create", {
      instanceId: INSTANCE, kind: "group", workspace: "home", title: "Extension group",
    }) as { thread: { id: string } };
    await expect(instance.rpc.dispatch("plugin.trace.runDetail", {
      instanceId: INSTANCE, threadId: group.thread.id, turnId: sent.turn.id,
    })).rejects.toMatchObject({ code: "not-found" });
    expect(traceCalls).toBe(1);
    await instance.rpc.dispatch("participants.mutate", {
      instanceId: INSTANCE, threadId: group.thread.id, action: "add", botId: "extension-member", role: "lead",
    });
    await instance.rpc.dispatch("policies.update", {
      instanceId: INSTANCE, threadId: group.thread.id, collaboration: "roundtable",
    });
    const round = await instance.rpc.dispatch("turns.send", {
      instanceId: INSTANCE, threadId: group.thread.id, text: "three rounds", requestId: "extension-rounds",
    }) as { turn: { id: string } };
    await waitForTerminal(instance, group.thread.id, round.turn.id);
    const state = await instance.rpc.dispatch("plugin.groups.roundState", {
      instanceId: INSTANCE, threadId: group.thread.id, turnId: round.turn.id,
    }) as { rounds: number; members: unknown[] };
    expect(state.rounds).toBe(3);
    expect(state.members).toHaveLength(3);
  } finally {
    await instance.stop();
    await cleanupRoot(root);
  }
});
