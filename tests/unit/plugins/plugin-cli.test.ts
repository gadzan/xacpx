import { expect, test, beforeAll } from "bun:test";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { AppConfig, PluginConfig } from "../../../src/config/types";
import { handlePluginCli, looksLikePath } from "../../../src/plugins/plugin-cli";
import {
  readPluginRegistry,
  writePluginRegistry,
  type InstalledPluginRecord,
} from "../../../src/kernel/plugins/market-plugin";
import { setLocale, t } from "../../../src/i18n";

beforeAll(() => { setLocale("zh"); });

function baseConfig(overrides: Partial<AppConfig> = {}): AppConfig {
  return {
    transport: { type: "acpx-bridge", permissionMode: "approve-all", nonInteractivePermissions: "deny" },
    logging: { level: "info", maxSizeBytes: 2097152, maxFiles: 5, retentionDays: 7 },
    channel: { type: "weixin", replyMode: "stream" },
    channels: [{ id: "weixin", type: "weixin", enabled: true }],
    plugins: [],
    agents: { codex: { driver: "codex" } },
    workspaces: {},
    orchestration: {
      maxPendingAgentRequestsPerCoordinator: 3,
      allowWorkerChainedRequests: false,
      allowedAgentRequestTargets: [],
      allowedAgentRequestRoles: [],
      progressHeartbeatSeconds: 300,
    },
    ...overrides,
  };
}

function createHarness(initial: AppConfig) {
  let config = structuredClone(initial) as AppConfig;
  const lines: string[] = [];
  const calls: string[] = [];
  const summaries = new Map<string, { name: string; channels: string[] }>();
  const validateErrors = new Map<string, Error>();
  return {
    lines,
    calls,
    summaries,
    validateErrors,
    getConfig: () => config,
    deps: {
      loadConfig: async () => structuredClone(config) as AppConfig,
      savePlugins: async (next: PluginConfig[]) => { config = { ...config, plugins: structuredClone(next) as PluginConfig[] }; },
      print: (line: string) => lines.push(line),
      isInteractive: () => false,
      promptText: async () => "",
      getDaemonStatus: async () => ({ state: "stopped" as const }),
      restartDaemon: async () => 0,
      pluginHome: "/tmp/xacpx-plugins",
      installPackage: async (input: { packageName: string; version?: string }) => { calls.push(`install:${input.packageName}:${input.version ?? ""}`); },
      updatePackage: async (input: { packageName: string; version?: string }) => { calls.push(`update:${input.packageName}:${input.version ?? ""}`); },
      removePackage: async (packageName: string) => { calls.push(`remove:${packageName}`); },
      validateInstalledPlugin: async (packageName: string) => {
        const error = validateErrors.get(packageName);
        if (error) throw error;
        return summaries.get(packageName) ?? { name: packageName, channels: ["demo"] };
      },
      inspectPlugins: async () => [],
    },
  };
}

test("looksLikePath recognizes POSIX and Windows local paths", () => {
  // POSIX-style
  expect(looksLikePath("./packages/channel-yuanbao")).toBe(true);
  expect(looksLikePath("../foo")).toBe(true);
  expect(looksLikePath("/abs/path")).toBe(true);
  expect(looksLikePath(".")).toBe(true);
  // Windows-style (the bug: backslash relative paths weren't recognized)
  expect(looksLikePath(".\\packages\\channel-yuanbao")).toBe(true);
  expect(looksLikePath("..\\foo")).toBe(true);
  expect(looksLikePath("C:\\projects\\xacpx")).toBe(true);
  expect(looksLikePath("E:/projects/xacpx")).toBe(true);
  expect(looksLikePath("\\\\server\\share")).toBe(true);
});

test("looksLikePath treats npm package specs as non-paths", () => {
  expect(looksLikePath("xacpx-channel-demo")).toBe(false);
  expect(looksLikePath("@ganglion/xacpx-channel-yuanbao")).toBe(false);
  expect(looksLikePath("@scope/pkg")).toBe(false);
});

test("plugin list prints configured plugins", async () => {
  const harness = createHarness(baseConfig({ plugins: [{ name: "xacpx-channel-demo", version: "1.0.0", enabled: true }] }));

  const code = await handlePluginCli(["list"], harness.deps);

  expect(code).toBe(0);
  expect(harness.lines).toEqual([t().pluginCli.pluginListHeader, "- xacpx-channel-demo@1.0.0 (enabled)"]);
});

test("plugin add installs, validates, saves config, and does not enable channel", async () => {
  const harness = createHarness(baseConfig());

  const code = await handlePluginCli(["add", "xacpx-channel-demo", "--version", "^1.2.0"], harness.deps);

  expect(code).toBe(0);
  expect(harness.calls).toEqual(["install:xacpx-channel-demo:^1.2.0"]);
  expect(harness.getConfig().plugins).toEqual([{ name: "xacpx-channel-demo", version: "^1.2.0", enabled: true }]);
  expect(harness.getConfig().channels).toEqual([{ id: "weixin", type: "weixin", enabled: true }]);
  expect(harness.lines).toContain(t().pluginCli.pluginInstalled("xacpx-channel-demo"));
  expect(harness.lines).toContain(t().pluginCli.providesChannels("demo"));
});

test("plugin add rejects specs containing double quotes on all platforms", async () => {
  for (const platform of ["linux", "darwin", "win32"] as NodeJS.Platform[]) {
    const harness = createHarness(baseConfig());

    const code = await handlePluginCli(["add", 'evil"pkg'], { ...harness.deps, platform });

    expect(code).toBe(1);
    expect(harness.calls).toEqual([]);
    expect(harness.lines).toContain(t().pluginCli.pluginSpecHasDoubleQuote('evil"pkg'));
  }
});

test("plugin add rejects specs containing % on win32 with an npm workaround hint", async () => {
  const harness = createHarness(baseConfig());

  const code = await handlePluginCli(["add", "pkg%PATH%"], { ...harness.deps, platform: "win32" });

  expect(code).toBe(1);
  expect(harness.calls).toEqual([]);
  expect(harness.lines).toContain(t().pluginCli.pluginSpecHasPercentOnWindows("pkg%PATH%"));
});

test("plugin add allows specs containing % on posix", async () => {
  const harness = createHarness(baseConfig());

  const code = await handlePluginCli(["add", "https://example.com/p%20kg.tgz"], { ...harness.deps, platform: "linux" });

  expect(code).toBe(0);
  expect(harness.calls).toEqual(["install:https://example.com/p%20kg.tgz:"]);
});

test("plugin add validates the --version value like a spec", async () => {
  const quoteHarness = createHarness(baseConfig());
  const quoteCode = await handlePluginCli(
    ["add", "demo", "--version", '1.0.0"'],
    { ...quoteHarness.deps, platform: "linux" },
  );
  expect(quoteCode).toBe(1);
  expect(quoteHarness.calls).toEqual([]);
  expect(quoteHarness.lines).toContain(t().pluginCli.pluginSpecHasDoubleQuote('1.0.0"'));

  const percentHarness = createHarness(baseConfig());
  const percentCode = await handlePluginCli(
    ["add", "demo", "--version", "%VER%"],
    { ...percentHarness.deps, platform: "win32" },
  );
  expect(percentCode).toBe(1);
  expect(percentHarness.calls).toEqual([]);
  expect(percentHarness.lines).toContain(t().pluginCli.pluginSpecHasPercentOnWindows("%VER%"));
});

test("plugin update validates the --version value like a spec", async () => {
  const harness = createHarness(baseConfig({ plugins: [{ name: "demo", version: "1.0.0", enabled: true }] }));

  const code = await handlePluginCli(["update", "demo", "--version", "%VER%"], { ...harness.deps, platform: "win32" });

  expect(code).toBe(1);
  expect(harness.calls).toEqual([]);
  expect(harness.lines).toContain(t().pluginCli.pluginSpecHasPercentOnWindows("%VER%"));
});

test("plugin add accepts normal npm specs on win32", async () => {
  for (const spec of ["demo", "@scope/demo", "demo@^1.2.3", "demo@latest"]) {
    const harness = createHarness(baseConfig());

    const code = await handlePluginCli(["add", spec], { ...harness.deps, platform: "win32" });

    expect(code).toBe(0);
    expect(harness.calls).toEqual([`install:${spec}:`]);
  }
});

test("plugin add replaces legacy weacpx package config with canonical xacpx package", async () => {
  const harness = createHarness(baseConfig({
    plugins: [{ name: "@ganglion/weacpx-channel-feishu", version: "0.2.2", enabled: true }],
  }));

  const code = await handlePluginCli(["add", "@ganglion/xacpx-channel-feishu"], harness.deps);

  expect(code).toBe(0);
  expect(harness.calls).toEqual(["install:@ganglion/xacpx-channel-feishu:"]);
  expect(harness.getConfig().plugins).toEqual([{ name: "@ganglion/xacpx-channel-feishu", enabled: true }]);
  expect(harness.lines).toContain("插件 @ganglion/xacpx-channel-feishu 已安装");
});

test("plugin add refreshes plugin-api shim after npm install prunes it", async () => {
  const pluginHome = await mkdtemp(join(tmpdir(), "xacpx-plugin-cli-"));
  let config = baseConfig();
  const lines: string[] = [];
  try {
    const code = await handlePluginCli(["add", "demo-plugin"], {
      loadConfig: async () => structuredClone(config) as AppConfig,
      savePlugins: async (next: PluginConfig[]) => { config = { ...config, plugins: structuredClone(next) as PluginConfig[] }; },
      print: (line: string) => lines.push(line),
      isInteractive: () => false,
      promptText: async () => "",
      getDaemonStatus: async () => ({ state: "stopped" as const }),
      restartDaemon: async () => 0,
      pluginHome,
      installPackage: async () => {
        await rm(join(pluginHome, "node_modules", "xacpx"), { recursive: true, force: true });
        const packageDir = join(pluginHome, "node_modules", "demo-plugin");
        await mkdir(packageDir, { recursive: true });
        await writeFile(
          join(packageDir, "package.json"),
          JSON.stringify({ name: "demo-plugin", type: "module", exports: { ".": "./index.js" } }, null, 2),
        );
        await writeFile(
          join(packageDir, "index.js"),
          [
            'import { WEACPX_PLUGIN_API_VERSION } from "xacpx/plugin-api";',
            "export default {",
            '  name: "demo-plugin",',
            "  apiVersion: WEACPX_PLUGIN_API_VERSION,",
            '  channels: [{ type: "demo", factory: () => ({}) }],',
            "};",
          ].join("\n"),
        );
      },
      inspectPlugins: async () => [],
    });

    expect(code).toBe(0);
    expect(config.plugins).toEqual([{ name: "demo-plugin", enabled: true }]);
    expect(lines).toContain("插件 demo-plugin 已安装");
  } finally {
    await rm(pluginHome, { recursive: true, force: true });
  }
});

test("plugin rm removes plugin config and package", async () => {
  const harness = createHarness(baseConfig({ plugins: [{ name: "xacpx-channel-demo", enabled: true }] }));

  const code = await handlePluginCli(["rm", "xacpx-channel-demo"], harness.deps);

  expect(code).toBe(0);
  expect(harness.calls).toEqual(["remove:xacpx-channel-demo"]);
  expect(harness.getConfig().plugins).toEqual([]);
});

test("plugin rm with legacy name removes the normalized config entry (Bug A)", async () => {
  // Config stores the normalized name; user passes the legacy name.
  const harness = createHarness(baseConfig({
    plugins: [{ name: "@ganglion/xacpx-channel-feishu", enabled: true }],
  }));
  harness.summaries.set("@ganglion/xacpx-channel-feishu", { name: "@ganglion/xacpx-channel-feishu", channels: [] });
  const validatedNames: string[] = [];
  const validate = harness.deps.validateInstalledPlugin;
  harness.deps.validateInstalledPlugin = async (packageName: string) => {
    validatedNames.push(packageName);
    return await validate(packageName);
  };

  const code = await handlePluginCli(["rm", "@ganglion/weacpx-channel-feishu"], harness.deps);

  expect(code).toBe(0);
  // The normalized config entry must be gone — not just the raw legacy-name entry.
  expect(harness.getConfig().plugins).toEqual([]);
  // The uninstall and the dependency guard must target the actually installed
  // (normalized) package: uninstalling the legacy name is a silent no-op with
  // npm (config gone, package orphaned) and a hard failure with bun.
  expect(harness.calls).toEqual(["remove:@ganglion/xacpx-channel-feishu"]);
  expect(validatedNames).toEqual(["@ganglion/xacpx-channel-feishu"]);
  // The success message must name the actually removed (normalized) package,
  // not the raw legacy input — consistent with the failure path.
  expect(harness.lines).toContain(t().pluginCli.pluginRemoved("@ganglion/xacpx-channel-feishu"));
});

test("plugin disable and enable toggle config", async () => {
  const harness = createHarness(baseConfig({ plugins: [{ name: "xacpx-channel-demo", enabled: true }] }));

  expect(await handlePluginCli(["disable", "xacpx-channel-demo"], harness.deps)).toBe(0);
  expect(harness.getConfig().plugins[0]?.enabled).toBe(false);

  expect(await handlePluginCli(["enable", "xacpx-channel-demo"], harness.deps)).toBe(0);
  expect(harness.getConfig().plugins[0]?.enabled).toBe(true);
});

test("plugin rm refuses when a configured channel depends on it", async () => {
  const harness = createHarness(baseConfig({
    plugins: [{ name: "@ganglion/xacpx-channel-yuanbao", enabled: true }],
    channels: [
      { id: "weixin", type: "weixin", enabled: true },
      { id: "yuanbao", type: "yuanbao", enabled: true },
    ],
  }));
  harness.summaries.set("@ganglion/xacpx-channel-yuanbao", {
    name: "@ganglion/xacpx-channel-yuanbao",
    channels: ["yuanbao"],
  });

  const code = await handlePluginCli(["rm", "@ganglion/xacpx-channel-yuanbao"], harness.deps);

  expect(code).toBe(1);
  expect(harness.calls).toEqual([]);
  expect(harness.getConfig().plugins).toEqual([{ name: "@ganglion/xacpx-channel-yuanbao", enabled: true }]);
  expect(harness.getConfig().channels).toEqual([
    { id: "weixin", type: "weixin", enabled: true },
    { id: "yuanbao", type: "yuanbao", enabled: true },
  ]);
  expect(harness.lines.some((line) => line.includes("yuanbao") && line.includes("xacpx channel rm"))).toBe(true);
});

test("plugin disable refuses when a configured channel depends on it", async () => {
  const harness = createHarness(baseConfig({
    plugins: [{ name: "@ganglion/xacpx-channel-yuanbao", enabled: true }],
    channels: [
      { id: "weixin", type: "weixin", enabled: true },
      { id: "yuanbao", type: "yuanbao", enabled: true },
    ],
  }));
  harness.summaries.set("@ganglion/xacpx-channel-yuanbao", {
    name: "@ganglion/xacpx-channel-yuanbao",
    channels: ["yuanbao"],
  });

  const code = await handlePluginCli(["disable", "@ganglion/xacpx-channel-yuanbao"], harness.deps);

  expect(code).toBe(1);
  expect(harness.getConfig().plugins[0]?.enabled).toBe(true);
  expect(harness.lines.some((line) => line.includes("yuanbao") && line.includes("xacpx channel rm"))).toBe(true);
});

test("plugin rm proceeds when no configured channel depends on the plugin", async () => {
  const harness = createHarness(baseConfig({
    plugins: [{ name: "@ganglion/xacpx-channel-yuanbao", enabled: true }],
    channels: [{ id: "weixin", type: "weixin", enabled: true }],
  }));
  harness.summaries.set("@ganglion/xacpx-channel-yuanbao", {
    name: "@ganglion/xacpx-channel-yuanbao",
    channels: ["yuanbao"],
  });

  const code = await handlePluginCli(["rm", "@ganglion/xacpx-channel-yuanbao"], harness.deps);

  expect(code).toBe(0);
  expect(harness.calls).toEqual(["remove:@ganglion/xacpx-channel-yuanbao"]);
  expect(harness.getConfig().plugins).toEqual([]);
});

test("plugin rm refuses when validation fails and non-weixin channels are configured", async () => {
  const harness = createHarness(baseConfig({
    plugins: [{ name: "@ganglion/xacpx-channel-yuanbao", enabled: true }],
    channels: [
      { id: "weixin", type: "weixin", enabled: true },
      { id: "yuanbao", type: "yuanbao", enabled: true },
    ],
  }));
  harness.validateErrors.set("@ganglion/xacpx-channel-yuanbao", new Error("plugin module missing"));

  const code = await handlePluginCli(["rm", "@ganglion/xacpx-channel-yuanbao"], harness.deps);

  expect(code).toBe(1);
  expect(harness.calls).toEqual([]);
  expect(harness.getConfig().plugins).toEqual([{ name: "@ganglion/xacpx-channel-yuanbao", enabled: true }]);
  expect(harness.lines.some((line) => line.includes("@ganglion/xacpx-channel-yuanbao") && line.includes("xacpx channel rm"))).toBe(true);
});

test("plugin rm proceeds when no configured channel depends on it", async () => {
  const harness = createHarness(baseConfig({
    plugins: [{ name: "@ganglion/xacpx-channel-yuanbao", enabled: true }],
    channels: [],
  }));
  harness.validateErrors.set("@ganglion/xacpx-channel-yuanbao", new Error("plugin module missing"));

  const code = await handlePluginCli(["rm", "@ganglion/xacpx-channel-yuanbao"], harness.deps);

  expect(code).toBe(0);
  expect(harness.calls).toEqual(["remove:@ganglion/xacpx-channel-yuanbao"]);
  expect(harness.getConfig().plugins).toEqual([]);
});

test("plugin disable ignores channels that are themselves disabled", async () => {
  const harness = createHarness(baseConfig({
    plugins: [{ name: "@ganglion/xacpx-channel-yuanbao", enabled: true }],
    channels: [
      { id: "weixin", type: "weixin", enabled: true },
      { id: "yuanbao", type: "yuanbao", enabled: false },
    ],
  }));
  harness.summaries.set("@ganglion/xacpx-channel-yuanbao", {
    name: "@ganglion/xacpx-channel-yuanbao",
    channels: ["yuanbao"],
  });

  const code = await handlePluginCli(["disable", "@ganglion/xacpx-channel-yuanbao"], harness.deps);

  expect(code).toBe(0);
  expect(harness.getConfig().plugins[0]?.enabled).toBe(false);
});

test("plugin remove is the canonical alias for plugin rm", async () => {
  const harness = createHarness(baseConfig({ plugins: [{ name: "xacpx-channel-demo", enabled: true }] }));

  const code = await handlePluginCli(["remove", "xacpx-channel-demo"], harness.deps);

  expect(code).toBe(0);
  expect(harness.calls).toEqual(["remove:xacpx-channel-demo"]);
  expect(harness.getConfig().plugins).toEqual([]);
  expect(harness.lines).toContain(t().pluginCli.pluginRemoved("xacpx-channel-demo"));
});

test("plugin update updates one configured plugin and preserves enabled state", async () => {
  const harness = createHarness(baseConfig({ plugins: [{ name: "xacpx-channel-demo", version: "^1.0.0", enabled: false }] }));

  const code = await handlePluginCli(["update", "xacpx-channel-demo", "--version", "^2.0.0"], harness.deps);

  expect(code).toBe(0);
  expect(harness.calls).toEqual(["update:xacpx-channel-demo:^2.0.0"]);
  expect(harness.getConfig().plugins).toEqual([{ name: "xacpx-channel-demo", version: "^2.0.0", enabled: false }]);
  expect(harness.lines).toContain(t().pluginCli.pluginUpdated("xacpx-channel-demo"));
  expect(harness.lines).toContain(t().pluginCli.providesChannels("demo"));
});

test("plugin update refuses unknown plugin", async () => {
  const harness = createHarness(baseConfig());

  const code = await handlePluginCli(["update", "missing-plugin"], harness.deps);

  expect(code).toBe(1);
  expect(harness.calls).toEqual([]);
  expect(harness.lines).toContain(t().pluginCli.pluginNotFound("missing-plugin"));
});

test("plugin update rolls back to previous pinned version when validation fails", async () => {
  const harness = createHarness(baseConfig({ plugins: [{ name: "xacpx-channel-demo", version: "^1.0.0", enabled: true }] }));
  harness.validateErrors.set("xacpx-channel-demo", new Error("broken plugin export"));

  const code = await handlePluginCli(["update", "xacpx-channel-demo", "--version", "^2.0.0"], harness.deps);

  expect(code).toBe(1);
  expect(harness.calls).toEqual([
    "update:xacpx-channel-demo:^2.0.0",
    "update:xacpx-channel-demo:^1.0.0",
  ]);
  expect(harness.getConfig().plugins).toEqual([{ name: "xacpx-channel-demo", version: "^1.0.0", enabled: true }]);
  expect(harness.lines).toContain(t().pluginCli.pluginUpdateValidateFailed("xacpx-channel-demo", "broken plugin export"));
  expect(harness.lines).toContain(t().pluginCli.pluginRolledBack("^1.0.0"));
});

test("plugin update without prior pinned version surfaces no-rollback hint", async () => {
  const harness = createHarness(baseConfig({ plugins: [{ name: "xacpx-channel-demo", enabled: true }] }));
  harness.validateErrors.set("xacpx-channel-demo", new Error("broken plugin export"));

  const code = await handlePluginCli(["update", "xacpx-channel-demo", "--version", "^2.0.0"], harness.deps);

  expect(code).toBe(1);
  expect(harness.calls).toEqual(["update:xacpx-channel-demo:^2.0.0"]);
  expect(harness.lines).toContain(t().pluginCli.pluginRollbackUnavailable("xacpx-channel-demo"));
});

test("plugin update --all updates configured plugins in order", async () => {
  const harness = createHarness(baseConfig({
    plugins: [
      { name: "plugin-a", enabled: true },
      { name: "plugin-b", version: "^1.0.0", enabled: false },
    ],
  }));
  harness.summaries.set("plugin-a", { name: "plugin-a", channels: ["a"] });
  harness.summaries.set("plugin-b", { name: "plugin-b", channels: ["b"] });

  const code = await handlePluginCli(["update", "--all"], harness.deps);

  expect(code).toBe(0);
  expect(harness.calls).toEqual(["update:plugin-a:", "update:plugin-b:^1.0.0"]);
  expect(harness.getConfig().plugins).toEqual([
    { name: "plugin-a", enabled: true },
    { name: "plugin-b", version: "^1.0.0", enabled: false },
  ]);
  expect(harness.lines).toContain(t().pluginCli.pluginUpdated("plugin-a"));
  expect(harness.lines).toContain(t().pluginCli.pluginUpdated("plugin-b"));
});

test("plugin update --all rejects shared version flag", async () => {
  const harness = createHarness(baseConfig({ plugins: [{ name: "plugin-a", enabled: true }] }));

  const code = await handlePluginCli(["update", "--all", "--version", "^2.0.0"], harness.deps);

  expect(code).toBe(1);
  expect(harness.calls).toEqual([]);
  expect(harness.lines).toContain("--all cannot be combined with --version");
});

test("plugin add surfaces friendly error and exits 1 when package install fails", async () => {
  const harness = createHarness(baseConfig());
  harness.deps.installPackage = async () => {
    throw new Error("npm install xacpx-channel-demo exited with code 1");
  };

  const code = await handlePluginCli(["add", "xacpx-channel-demo"], harness.deps);

  expect(code).toBe(1);
  expect(harness.getConfig().plugins).toEqual([]);
  expect(harness.lines.some((line) => line === t().pluginCli.pluginInstallFailed("xacpx-channel-demo", "npm install xacpx-channel-demo exited with code 1"))).toBe(true);
  expect(harness.lines.every((line) => !line.includes("at "))).toBe(true);
});

test("plugin add surfaces friendly error when validation fails", async () => {
  const harness = createHarness(baseConfig());
  harness.validateErrors.set("xacpx-channel-demo", new Error("plugin module missing default export"));

  const code = await handlePluginCli(["add", "xacpx-channel-demo"], harness.deps);

  expect(code).toBe(1);
  expect(harness.getConfig().plugins).toEqual([]);
  expect(harness.lines.some((line) => line === t().pluginCli.pluginValidateFailed("xacpx-channel-demo", "plugin module missing default export"))).toBe(true);
});

test("plugin add surfaces upgrade-xacpx hint when plugin requires newer core", async () => {
  const harness = createHarness(baseConfig());
  harness.validateErrors.set(
    "xacpx-channel-demo",
    new Error("插件 xacpx-channel-demo requires xacpx >=99.0.0; current is 0.3.3; upgrade xacpx"),
  );

  const code = await handlePluginCli(["add", "xacpx-channel-demo"], harness.deps);

  expect(code).toBe(1);
  expect(harness.getConfig().plugins).toEqual([]);
  expect(harness.lines.some((line) => /upgrade xacpx/i.test(line))).toBe(true);
});

test("plugin add surfaces unsupported-apiVersion hint", async () => {
  const harness = createHarness(baseConfig());
  const compatError = t().pluginCli.compatUnsupportedApiVersion("xacpx-channel-demo", 2, "1");
  harness.validateErrors.set("xacpx-channel-demo", new Error(compatError));

  const code = await handlePluginCli(["add", "xacpx-channel-demo"], harness.deps);

  expect(code).toBe(1);
  expect(harness.getConfig().plugins).toEqual([]);
  expect(
    harness.lines.some((line) => line === t().pluginCli.pluginValidateFailed("xacpx-channel-demo", compatError)),
  ).toBe(true);
});

test("plugin rm surfaces friendly error and keeps config when uninstall fails", async () => {
  const harness = createHarness(baseConfig({ plugins: [{ name: "xacpx-channel-demo", enabled: true }] }));
  harness.deps.removePackage = async () => {
    throw new Error("npm uninstall xacpx-channel-demo exited with code 1");
  };

  const code = await handlePluginCli(["rm", "xacpx-channel-demo"], harness.deps);

  expect(code).toBe(1);
  expect(harness.getConfig().plugins).toEqual([{ name: "xacpx-channel-demo", enabled: true }]);
  expect(harness.lines.some((line) => line === t().pluginCli.pluginUninstallFailed("xacpx-channel-demo", "npm uninstall xacpx-channel-demo exited with code 1"))).toBe(true);
});

test("plugin restart-after-mutation surfaces friendly error when daemon restart throws", async () => {
  const harness = createHarness(baseConfig());
  harness.deps.getDaemonStatus = async () => ({ state: "running" as const, pid: 1234 });
  harness.deps.isInteractive = () => true;
  harness.deps.promptText = async () => "y";
  harness.deps.restartDaemon = async () => {
    throw new Error("daemon did not exit within 5000ms (pid 1234)");
  };

  const code = await handlePluginCli(["add", "xacpx-channel-demo"], harness.deps);

  expect(code).toBe(1);
  // config still mutated and saved before restart attempt
  expect(harness.getConfig().plugins).toEqual([{ name: "xacpx-channel-demo", enabled: true }]);
  expect(harness.lines.some((line) => line.startsWith(t().pluginCli.savedRestartFailed("").replace(/: $/, ": ")))).toBe(true);
  expect(harness.lines).toContain(t().pluginCli.checkLog("~/.xacpx/runtime/stderr.log"));
  expect(harness.lines).toContain(t().pluginCli.orRunLater);
});

test("plugin doctor prints structured diagnostics and returns zero without errors", async () => {
  const harness = createHarness(baseConfig({ plugins: [{ name: "xacpx-channel-demo", enabled: true }] }));
  harness.deps.inspectPlugins = async () => [
    { level: "ok", plugin: "xacpx-channel-demo", message: "plugin is installed and valid; channels: demo" },
    { level: "warn", plugin: "xacpx-channel-demo", message: "plugin has no configured channels" },
  ];

  const code = await handlePluginCli(["doctor"], harness.deps);

  expect(code).toBe(0);
  expect(harness.lines).toEqual([
    "OK xacpx-channel-demo: plugin is installed and valid; channels: demo",
    "WARN xacpx-channel-demo: plugin has no configured channels",
  ]);
});

test("plugin doctor returns one when any error is reported", async () => {
  const harness = createHarness(baseConfig({ plugins: [{ name: "xacpx-channel-demo", enabled: true }] }));
  harness.deps.inspectPlugins = async () => [
    { level: "error", plugin: "xacpx-channel-demo", message: "failed to import plugin: module not found" },
  ];

  const code = await handlePluginCli(["doctor", "xacpx-channel-demo"], harness.deps);

  expect(code).toBe(1);
  expect(harness.lines).toEqual([
    "ERROR xacpx-channel-demo: failed to import plugin: module not found",
  ]);
});

test("plugin doctor prints healthy empty state", async () => {
  const harness = createHarness(baseConfig());
  harness.deps.inspectPlugins = async () => [];

  const code = await handlePluginCli(["doctor"], harness.deps);

  expect(code).toBe(0);
  expect(harness.lines).toEqual([t().pluginCli.pluginDoctorOk]);
});

test("plugin known lists official Feishu and Yuanbao plugin packages", async () => {
  const harness = createHarness(baseConfig());

  const code = await handlePluginCli(["known"], harness.deps);

  expect(code).toBe(0);
  const output = harness.lines.join("\n");
  expect(output).toContain("@ganglion/xacpx-channel-feishu");
  expect(output).toContain("@ganglion/xacpx-channel-yuanbao");
  expect(output).toContain("xacpx plugin add <package>");
  expect(output).toContain("@ganglion/xacpx-channel-weixin");
});

test("plugin known --json outputs stable machine-readable JSON", async () => {
  const harness = createHarness(baseConfig());

  const code = await handlePluginCli(["known", "--json"], harness.deps);

  expect(code).toBe(0);
  expect(harness.lines).toHaveLength(1);
  const payload = JSON.parse(harness.lines[0]!);
  expect(Array.isArray(payload)).toBe(true);
  const packageNames = payload.map((entry: { packageName: string }) => entry.packageName);
  expect(packageNames).toContain("@ganglion/xacpx-channel-feishu");
  expect(packageNames).toContain("@ganglion/xacpx-channel-yuanbao");
  for (const entry of payload) {
    expect(entry.official).toBe(true);
    expect(Array.isArray(entry.channels)).toBe(true);
  }
});

test("plugin known rejects unknown flags with an actionable message", async () => {
  const harness = createHarness(baseConfig());

  const code = await handlePluginCli(["known", "--bad-flag"], harness.deps);

  expect(code).toBe(1);
  expect(harness.lines.some((line) => line.includes("--bad-flag"))).toBe(true);
});

function marketRecord(sourcePath: string, overrides: Partial<InstalledPluginRecord> = {}): InstalledPluginRecord {
  return {
    id: "demo-web",
    name: "Demo Web",
    version: "1.0.0",
    enabled: true,
    sourcePath,
    installedAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    webRevision: 1,
    manifest: { id: "demo-web", name: "Demo Web", version: "1.0.0", server: "server.mjs", web: "web/index.js" },
    ...overrides,
  };
}

async function withMarketHome(run: (home: string) => Promise<void>): Promise<void> {
  const home = await mkdtemp(join(tmpdir(), "xacpx-plugin-cli-market-"));
  try {
    await run(home);
  } finally {
    await rm(home, { recursive: true, force: true, maxRetries: 20, retryDelay: 25 });
  }
}

test("plugin list includes manifest plugins from the offline registry", async () => {
  await withMarketHome(async (home) => {
    await writePluginRegistry(home, { schemaVersion: 1, plugins: { "demo-web": marketRecord(join(home, "local", "demo-web")) } });
    const harness = createHarness(baseConfig({ plugins: [{ name: "xacpx-channel-demo", enabled: true }] }));
    harness.deps.pluginHome = home;

    const code = await handlePluginCli(["list"], harness.deps);

    expect(code).toBe(0);
    expect(harness.lines).toContain(t().pluginCli.pluginListHeader);
    expect(harness.lines.some((line) => line.includes("demo-web | Demo Web@1.0.0 (enabled) | web-ui"))).toBe(true);
    expect(harness.lines).toContain("- xacpx-channel-demo (enabled)");
  });
});

test("plugin install uses the manifest registry and notifies a running daemon", async () => {
  await withMarketHome(async (home) => {
    const harness = createHarness(baseConfig());
    harness.deps.pluginHome = home;
    const notified: string[] = [];
    harness.deps.installMarketPlugin = async ({ source }) => {
      expect(source).toEqual({ kind: "local", path: join(home, "plugin") });
      return marketRecord(join(home, "plugin"));
    };
    harness.deps.notifyPluginMarket = async ({ action, pluginId }) => { notified.push(`${action}:${pluginId}`); };

    const code = await handlePluginCli(["install", join(home, "plugin")], harness.deps);

    expect(code).toBe(0);
    expect(harness.lines).toContain(t().pluginCli.pluginInstalled("Demo Web"));
    expect(harness.lines).toContain("web-ui: web/index.js");
    expect(notified).toEqual(["reload:demo-web"]);
  });
});

test("plugin disable and enable persist the registry instead of config", async () => {
  await withMarketHome(async (home) => {
    await writePluginRegistry(home, { schemaVersion: 1, plugins: { "demo-web": marketRecord(join(home, "local", "demo-web")) } });
    const harness = createHarness(baseConfig());
    harness.deps.pluginHome = home;
    const notified: string[] = [];
    harness.deps.notifyPluginMarket = async ({ action, pluginId }) => { notified.push(`${action}:${pluginId}`); };

    expect(await handlePluginCli(["disable", "demo-web"], harness.deps)).toBe(0);
    expect((await readPluginRegistry(home)).plugins["demo-web"]?.enabled).toBe(false);
    expect(await handlePluginCli(["enable", "demo-web"], harness.deps)).toBe(0);
    expect((await readPluginRegistry(home)).plugins["demo-web"]?.enabled).toBe(true);
    expect(notified).toEqual(["reload:demo-web", "reload:demo-web"]);
  });
});

test("plugin remove asks the running daemon to uninstall before deleting local registry state", async () => {
  await withMarketHome(async (home) => {
    const pluginDir = join(home, "local", "demo-web");
    await mkdir(pluginDir, { recursive: true });
    await writeFile(join(pluginDir, "xacpx-plugin.json"), "{}");
    await writePluginRegistry(home, { schemaVersion: 1, plugins: { "demo-web": marketRecord(pluginDir) } });
    const harness = createHarness(baseConfig());
    harness.deps.pluginHome = home;
    let registrySeenDuringSync = false;
    harness.deps.notifyPluginMarket = async ({ action, pluginId, purgeFiles }) => {
      expect(action).toBe("uninstall");
      expect(pluginId).toBe("demo-web");
      expect(purgeFiles).toBe(true);
      registrySeenDuringSync = (await readPluginRegistry(home)).plugins["demo-web"] !== undefined;
      await writePluginRegistry(home, { schemaVersion: 1, plugins: {} });
      await rm(pluginDir, { recursive: true, force: true });
    };

    expect(await handlePluginCli(["remove", "demo-web", "--purge"], harness.deps)).toBe(0);
    expect(registrySeenDuringSync).toBe(true);
    expect((await readPluginRegistry(home)).plugins["demo-web"]).toBeUndefined();
    expect(existsSync(pluginDir)).toBe(false);
  });
});

test("plugin uninstall --purge removes a local plugin directory and the registry entry", async () => {
  await withMarketHome(async (home) => {
    const pluginDir = join(home, "local", "demo-web");
    await mkdir(pluginDir, { recursive: true });
    await writeFile(join(pluginDir, "xacpx-plugin.json"), "{}");
    await writePluginRegistry(home, { schemaVersion: 1, plugins: { "demo-web": marketRecord(pluginDir) } });
    const harness = createHarness(baseConfig());
    harness.deps.pluginHome = home;
    const notified: Array<{ action: string; pluginId: string; purgeFiles?: boolean }> = [];
    harness.deps.notifyPluginMarket = async (input) => { notified.push(input); };

    const code = await handlePluginCli(["uninstall", "demo-web", "--purge"], harness.deps);

    expect(code).toBe(0);
    expect(harness.lines).toContain(t().pluginCli.pluginRemoved("demo-web"));
    expect((await readPluginRegistry(home)).plugins["demo-web"]).toBeUndefined();
    expect(existsSync(pluginDir)).toBe(false);
    expect(notified).toEqual([{ action: "uninstall", pluginId: "demo-web", purgeFiles: true }]);
  });
});
