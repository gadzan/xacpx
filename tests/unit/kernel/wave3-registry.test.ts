import { expect, test } from "bun:test";

import { OFFICIAL_PLUGIN_IDS } from "../../../src/kernel/plugins/official-ids.js";
import { boot, cleanupRoot, createThread, INSTANCE, tempRoot } from "./wave3-helpers.js";

test("the five Wave 3 blocks are official plugin-host entries that can be disabled", async () => {
  const root = tempRoot("xacpx-wave3-registry-");
  const instance = await boot(root);
  try {
    const listed = await instance.rpc.dispatch("plugins.list", {}) as {
      plugins: Array<{ id: string; enabled: boolean; rpcs: Array<{ name: string }> }>;
    };
    const plugins = new Map(listed.plugins.map((plugin) => [plugin.id, plugin]));
    const expected: Array<[string, string]> = [
      ["plugin-bot-lifecycle", "plugin.bots.update"],
      ["plugin-group-orchestrator", "plugin.groups.roundState"],
      ["plugin-topic-manager", "plugin.topics.list"],
      ["plugin-worktree", "plugin.worktree.status"],
      ["plugin-trace", "plugin.trace.runDetail"],
    ];
    for (const [id, rpc] of expected) {
      expect(OFFICIAL_PLUGIN_IDS.has(id)).toBe(true);
      expect(plugins.get(id)).toMatchObject({ enabled: true });
      expect(plugins.get(id)!.rpcs.map((entry) => entry.name)).toContain(rpc);
    }

    const threadId = await createThread(instance, { kind: "direct", title: "Registry bot", botId: "registry-bot" });
    const toggles: Array<[string, string, Record<string, unknown>]> = [
      ["plugin-trace", "plugin.trace.subagents", { instanceId: INSTANCE, threadId }],
      ["plugin-worktree", "plugin.worktree.status", { instanceId: INSTANCE, threadId }],
      ["plugin-bot-lifecycle", "plugin.bots.update", { instanceId: INSTANCE, threadId, name: "Disabled" }],
      ["plugin-group-orchestrator", "plugin.groups.roundState", { instanceId: INSTANCE, threadId }],
      ["plugin-topic-manager", "plugin.topics.list", { instanceId: INSTANCE, parentThreadId: threadId }],
    ];
    for (const [id, rpc, input] of toggles) {
      await instance.plugins.set(id, false);
      await expect(instance.rpc.dispatch(rpc, input)).rejects.toMatchObject({ code: "unknown-rpc" });
      await instance.plugins.set(id, true);
    }
    await instance.rpc.dispatch("plugin.trace.subagents", { instanceId: INSTANCE, threadId });
    await instance.rpc.dispatch("plugin.worktree.status", { instanceId: INSTANCE, threadId });
  } finally {
    await instance.stop();
    await cleanupRoot(root);
  }
});
