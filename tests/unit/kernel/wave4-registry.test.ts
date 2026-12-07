import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, test } from "bun:test";

import { OFFICIAL_PLUGIN_IDS } from "../../../src/kernel/plugins/official-ids.js";
import { cleanupRoot, bootWave4, INSTANCE, tempRoot } from "./wave4-helpers.js";

const roots: string[] = [];

afterEach(async () => {
  while (roots.length > 0) await cleanupRoot(roots.pop()!);
});

test("the four Wave 4 blocks are official plugin-host entries that can be disabled", async () => {
  const root = tempRoot("xacpx-wave4-registry-");
  roots.push(root);
  mkdirSync(join(root, "ws"), { recursive: true });
  const instance = await bootWave4(root, { workspace: join(root, "ws") });
  try {
    const listed = await instance.rpc.dispatch("plugins.list", {}) as {
      plugins: Array<{ id: string; enabled: boolean; rpcs: Array<{ name: string }> }>;
    };
    const plugins = new Map(listed.plugins.map((plugin) => [plugin.id, plugin]));
    const expected = [
      ["plugin-files-explorer", "plugin.files.tree"],
      ["plugin-git", "plugin.git.status"],
      ["plugin-terminal-session", "plugin.terminal.sessions"],
      ["plugin-instance-admin", "plugin.admin.browseDir"],
      ["plugin-instance-admin", "plugin.admin.agents.list"],
      ["plugin-instance-admin", "plugin.admin.features.get"],
    ] as const;
    for (const [id, rpc] of expected) {
      expect(OFFICIAL_PLUGIN_IDS.has(id)).toBe(true);
      expect(plugins.get(id)).toMatchObject({ enabled: true });
      expect(plugins.get(id)!.rpcs.map((entry) => entry.name)).toContain(rpc);
    }

    const toggles: Array<[string, string, Record<string, unknown>]> = [
      ["plugin-files-explorer", "plugin.files.tree", { instanceId: INSTANCE, workspaceId: "home" }],
      ["plugin-git", "plugin.git.status", { instanceId: INSTANCE, workspaceId: "home" }],
      ["plugin-terminal-session", "plugin.terminal.sessions", { instanceId: INSTANCE }],
      ["plugin-instance-admin", "plugin.admin.browseDir", { instanceId: INSTANCE, path: root }],
    ];
    for (const [id, rpc, input] of toggles) {
      await instance.plugins.set(id, false);
      await expect(instance.rpc.dispatch(rpc, input)).rejects.toMatchObject({ code: "unknown-rpc" });
      await instance.plugins.set(id, true);
    }
    const admin = await instance.rpc.dispatch("plugin.admin.agents.list", { instanceId: INSTANCE }) as { agents: unknown[] };
    expect(admin.agents).toEqual([]);
  } finally {
    await instance.stop();
  }
});
