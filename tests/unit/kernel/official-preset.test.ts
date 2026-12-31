import { describe, expect, test } from "bun:test";

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { bootXacpxKernel } from "../../../src/kernel/bootstrap.js";
import {
  OFFICIAL_DEFAULT_DISABLED_PLUGINS,
  buildOfficialPluginDefinitions,
  officialDefaultEnableOrder,
  officialWorkbenchPreset,
} from "../../../src/kernel/presets.js";
import { assertCoreRpcOwnershipComplete } from "../../../src/kernel/rpc-owners.js";
import { officialBotPluginDefinitions } from "../../../src/kernel/plugins/bot-lego/index.js";
import { officialCapabilityPluginDefinitions } from "../../../src/kernel/plugins/capabilities/index.js";
import { officialWave3PluginDefinitions } from "../../../src/kernel/plugins/wave3/index.js";
import { officialWave4PluginDefinitions } from "../../../src/kernel/plugins/wave4/index.js";
import { officialWave17PluginDefinitions } from "../../../src/kernel/plugins/wave17/index.js";
import { officialRunReceiptsPluginDefinitions } from "../../../src/kernel/plugins/run-receipts/index.js";
import { officialWave19AgentNetPluginDefinitions } from "../../../src/kernel/plugins/wave19-agent-net/index.js";
import { officialWave19RemoteControlPluginDefinitions } from "../../../src/kernel/plugins/wave19-remote-control/index.js";
import { officialWave20SeamlessSwitchPluginDefinitions } from "../../../src/kernel/plugins/wave20-seamless-switch/index.js";
import { officialWave21AgentLifecyclePluginDefinitions } from "../../../src/kernel/plugins/wave21-agent-lifecycle/index.js";
import { officialWave27DesktopStreamPluginDefinitions } from "../../../src/kernel/plugins/wave27-desktop-stream/index.js";
import { officialPromptPredictionPluginDefinitions } from "../../../src/kernel/plugins/prompt-prediction/index.js";
import { officialClaudePluginsPluginDefinitions } from "../../../src/kernel/plugins/claude-plugins/index.js";
import { officialSchedulerPluginDefinition, SCHEDULER_PLUGIN_ID } from "../../../src/kernel/plugins/scheduler-plugin.js";
import { OFFICIAL_PLUGIN_IDS } from "../../../src/kernel/plugins/official-ids.js";

const fakeRuntime = () => ({ createEngine: () => ({ start: () => {}, dispose: async () => {} }) });

const predictionPluginOptions = () => ({
  store: {
    get: async () => null,
    update: async () => 1,
  },
  readThread: () => undefined,
});

/** Every official family, built exactly the way bootstrap builds it. */
function officialDefinitions() {
  return buildOfficialPluginDefinitions({
    scheduler: [officialSchedulerPluginDefinition({})],
    bot: officialBotPluginDefinitions({}),
    capabilities: officialCapabilityPluginDefinitions({ runtimeRoot: "/tmp/xacpx-preset-test" }),
    wave3: officialWave3PluginDefinitions({ stateDir: "/tmp/xacpx-preset-test" }),
    wave4: officialWave4PluginDefinitions({
      stateDir: "/tmp/xacpx-preset-test",
      workspaces: () => [],
    }),
    wave17: officialWave17PluginDefinitions({ stateDir: "/tmp/xacpx-preset-test" }),
    runReceipts: officialRunReceiptsPluginDefinitions({}),
    agentNet: officialWave19AgentNetPluginDefinitions({ stateDir: "/tmp/xacpx-preset-test" }),
    remoteControl: officialWave19RemoteControlPluginDefinitions({ stateDir: "/tmp/xacpx-preset-test" }),
    seamlessSwitch: officialWave20SeamlessSwitchPluginDefinitions({ stateDir: "/tmp/xacpx-preset-test" }),
    agentLifecycle: officialWave21AgentLifecyclePluginDefinitions({}),
    desktopStream: officialWave27DesktopStreamPluginDefinitions({}),
    promptPrediction: officialPromptPredictionPluginDefinitions(predictionPluginOptions()),
    claudePlugins: officialClaudePluginsPluginDefinitions({ stateDir: "/tmp/xacpx-preset-test" }),
  });
}

describe("official workbench preset", () => {
  test("assembles all 28 official fragments with no duplicate ids", () => {
    const definitions = officialDefinitions();
    expect(definitions).toHaveLength(28);
    expect(new Set(definitions.map((definition) => definition.id)).size).toBe(28);
  });

  test("Wave 4A domains: 13 capability domains cover every fragment exactly once", () => {
    const { definitions, enableOrder } = officialWorkbenchPreset({
      scheduler: [officialSchedulerPluginDefinition({})],
      bot: officialBotPluginDefinitions({}),
      capabilities: officialCapabilityPluginDefinitions({ runtimeRoot: "/tmp/xacpx-preset-test" }),
      wave3: officialWave3PluginDefinitions({ stateDir: "/tmp/xacpx-preset-test" }),
      wave4: officialWave4PluginDefinitions({
        stateDir: "/tmp/xacpx-preset-test",
        workspaces: () => [],
      }),
      wave17: officialWave17PluginDefinitions({ stateDir: "/tmp/xacpx-preset-test" }),
      runReceipts: officialRunReceiptsPluginDefinitions({}),
      agentNet: officialWave19AgentNetPluginDefinitions({ stateDir: "/tmp/xacpx-preset-test" }),
      remoteControl: officialWave19RemoteControlPluginDefinitions({ stateDir: "/tmp/xacpx-preset-test" }),
      seamlessSwitch: officialWave20SeamlessSwitchPluginDefinitions({ stateDir: "/tmp/xacpx-preset-test" }),
      agentLifecycle: officialWave21AgentLifecyclePluginDefinitions({}),
      desktopStream: officialWave27DesktopStreamPluginDefinitions({}),
      promptPrediction: officialPromptPredictionPluginDefinitions(predictionPluginOptions()),
      claudePlugins: officialClaudePluginsPluginDefinitions({ stateDir: "/tmp/xacpx-preset-test" }),
    });
    // Without the five capability blocks and the team domain inputs, the
    // domains assembled from the preset families are the eleven below
    // (plugin-files/plugin-workspaces already appear via absorbed fragments).
    // DOMAIN_SPECS order: turn.before hook registration order is observable
    // in composed prompts. plugin-team mounts before plugin-agent-net so
    // the collab hook registers before seamless (baseline wave17 < wave20);
    // see the order note in domains.ts and the DEV-022 C regression in
    // seamless-switch-plugin.test.ts.
    expect(definitions.map((definition) => definition.id)).toEqual([
      "plugin-scheduler",
      "plugin-bots",
      "plugin-usage",
      "plugin-team",
      "plugin-agent-net",
      "plugin-remote-control",
      "plugin-desktop",
      "plugin-files",
      "plugin-terminal",
      "plugin-workspaces",
      "plugin-prompt-prediction",
      "plugin-claude-plugins",
    ]);
    expect(enableOrder).not.toContain("plugin-scheduler");
    expect(enableOrder).toContain("plugin-bots");
  });

  test("the G-S1 ownership gate passes against the real official prefixes", () => {
    expect(() => assertCoreRpcOwnershipComplete(officialDefinitions())).not.toThrow();
  });

  test("only the scheduler is deferred by default", () => {
    expect([...OFFICIAL_DEFAULT_DISABLED_PLUGINS]).toEqual([SCHEDULER_PLUGIN_ID]);
    const order = officialDefaultEnableOrder(officialDefinitions());
    expect(order).not.toContain(SCHEDULER_PLUGIN_ID);
    expect(order).toHaveLength(27);
  });

  test("operators keep the last word: a persisted disable is filtered from the order", () => {
    const order = officialDefaultEnableOrder(officialDefinitions(), new Set(["plugin-trace"]));
    expect(order).not.toContain("plugin-trace");
    expect(order).toContain("plugin-usage");
    // Wave 4A domains persist domain ids: disabling plugin-usage itself
    // filters the whole domain.
    const domainOrder = officialDefaultEnableOrder(
      officialWorkbenchPreset({ scheduler: [officialSchedulerPluginDefinition({})] }).definitions,
      new Set(["plugin-usage"]),
    );
    expect(domainOrder).toEqual([SCHEDULER_PLUGIN_ID]);
  });

  test("enable order places every declared hard dependency first", () => {
    const definitions = officialDefinitions();
    const order = officialDefaultEnableOrder(definitions, new Set());
    const position = new Map(order.map((id, index) => [id, index]));
    for (const definition of definitions) {
      for (const dependency of definition.requires ?? []) {
        if (!position.has(definition.id) || !position.has(dependency)) continue;
        expect(position.get(dependency)!).toBeLessThan(position.get(definition.id)!);
      }
    }
  });

  test("every declared dependency names a real official plugin id", () => {
    // Wave 2A capability blocks (plugin-files etc.) register in bootstrap
    // stage 2, so the preset-local families may reference them.
    const ids = new Set([
      ...officialDefinitions().map((definition) => definition.id),
      ...OFFICIAL_PLUGIN_IDS,
    ]);
    for (const definition of officialDefinitions()) {
      for (const dependency of [...(definition.requires ?? []), ...(definition.optionalRequires ?? [])]) {
        expect(ids.has(dependency)).toBe(true);
      }
    }
  });

  test("a duplicate id in a family is a programming error, not a silent overwrite", () => {
    const dup = officialSchedulerPluginDefinition({});
    expect(() => buildOfficialPluginDefinitions({ scheduler: [dup, dup] }))
      .toThrow(/declares "plugin-scheduler" twice/);
  });
});

describe("bootXacpxKernel default assembly", () => {
  test("boots the official preset and enables every block it keeps", async () => {
    const root = mkdtempSync(join(tmpdir(), "xacpx-preset-boot-"));
    const boot = await bootXacpxKernel({
      instanceId: "local-uuid",
      stateDir: root,
      dbPath: ":memory:",
      workspaces: [{ name: "home", cwd: root }],
      runtime: fakeRuntime(),
      scheduler: { intervalMs: 5 },
      schedulerPlugin: false,
      mcpPlugin: false,
      marketPlugin: false,
      webShellPlugin: false,
    });
    try {
      const listed = await boot.rpc.dispatch("plugins.list", {}) as {
        plugins: Array<{ id: string; enabled: boolean }>;
      };
      const official = listed.plugins.filter((plugin) => OFFICIAL_PLUGIN_IDS.has(plugin.id));
      // schedulerPlugin:false means the scheduler domain never registers at
      // all: the Wave 4A preset assembles the remaining 12 domains (including
      // the 13th `plugin-claude-plugins` domain added by CP-012).
      expect(official).toHaveLength(12);
      expect(official.some((plugin) => plugin.id === SCHEDULER_PLUGIN_ID)).toBe(false);
      expect(official.every((plugin) => plugin.enabled)).toBe(true);
    } finally {
      await boot.stop();
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("the scheduler is mounted and enabled after commands when it is not disabled", async () => {
    const root = mkdtempSync(join(tmpdir(), "xacpx-preset-scheduler-"));
    const boot = await bootXacpxKernel({
      instanceId: "local-uuid",
      stateDir: root,
      dbPath: ":memory:",
      workspaces: [{ name: "home", cwd: root }],
      runtime: fakeRuntime(),
      scheduler: { intervalMs: 5 },
      mcpPlugin: false,
      marketPlugin: false,
      webShellPlugin: false,
    });
    try {
      const listed = await boot.rpc.dispatch("plugins.list", {}) as {
        plugins: Array<{ id: string; enabled: boolean }>;
      };
      expect(listed.plugins.find((plugin) => plugin.id === SCHEDULER_PLUGIN_ID)).toMatchObject({ enabled: true });
      expect(boot.commands.isKnownCommand("/schedule")).toBe(true);
    } finally {
      await boot.stop();
      rmSync(root, { recursive: true, force: true });
    }
  });
});
