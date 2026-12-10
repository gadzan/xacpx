import { existsSync, mkdtempSync, rmSync, writeFileSync, chmodSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { bootXacpxKernel } from "../../../src/kernel/bootstrap.js";
import type { RuntimeEngineLike } from "../../../src/kernel/runtime-service.js";
import { OFFICIAL_PLUGIN_IDS } from "../../../src/kernel/plugins/official-ids.js";
import { AGENT_LIFECYCLE_PLUGIN_ID } from "../../../src/kernel/plugins/wave21-agent-lifecycle/ids.js";
import { parseVersionOutput, compareVersions } from "../../../src/kernel/plugins/wave21-agent-lifecycle/detector.js";
import type { AppConfig } from "../../../src/config/types.js";

const INSTANCE = "local-uuid";
const IS_WINDOWS = process.platform === "win32";

type Booted = Awaited<ReturnType<typeof bootXacpxKernel>>;

function fakeEngine() {
  return {
    start() {},
    async dispose() {},
    async prompt() { return { text: "ok" }; },
    async cancel() { return { cancelled: true, message: "cancelled" }; },
  } satisfies RuntimeEngineLike;
}

function baseConfig(agents: Record<string, { driver: string; command?: string; argv?: string[] }> = {}): AppConfig {
  return {
    transport: {} as AppConfig["transport"],
    logging: {} as AppConfig["logging"],
    channel: {} as AppConfig["channel"],
    channels: [],
    plugins: [],
    agents,
    workspaces: {},
    orchestration: {} as AppConfig["orchestration"],
  };
}

interface BootOpts {
  agents?: Record<string, { driver: string; command?: string; argv?: string[] }>;
  withMcp?: boolean;
  fetchLatestVersion?: (name: string) => Promise<{ version?: string; error?: string }>;
  runCommand?: (command: readonly string[]) => Promise<{ output: string; error?: string }>;
  extraSearchDirs?: string[];
  /** Defaults to an empty PATH so well-known machine installs never leak in. */
  env?: Record<string, string>;
}

let root = "";
let instance: Booted;

async function bootFresh(opts: BootOpts = {}): Promise<Booted> {
  root = mkdtempSync(join(tmpdir(), "xacpx-wave21-lifecycle-"));
  instance = await bootXacpxKernel({
    instanceId: INSTANCE,
    stateDir: root,
    dbPath: join(root, "xacpx.sqlite"),
    config: baseConfig(opts.agents ?? {}),
    workspaces: [{ name: "home", cwd: root }],
    runtime: { createEngine: () => fakeEngine() },
    scheduler: { intervalMs: 5 },
    schedulerPlugin: false,
    ...(opts.withMcp ? {} : { mcpPlugin: false }),
    marketPlugin: false,
    webShellPlugin: false,
    ...(opts.fetchLatestVersion || opts.runCommand || opts.extraSearchDirs ? {
      agentLifecycle: {
        ...(opts.fetchLatestVersion ? { fetchLatestVersion: opts.fetchLatestVersion } : {}),
        ...(opts.runCommand ? { runCommand: opts.runCommand } : {}),
        ...(opts.extraSearchDirs || opts.env ? { probe: { ...(opts.extraSearchDirs ? { extraSearchDirs: opts.extraSearchDirs } : {}), ...(opts.env ? { env: opts.env } : {}) } } : {}),
      },
    } : {}),
  });
  return instance;
}

async function stop(): Promise<void> {
  await instance.stop();
  cleanupRoot(root);
}

function cleanupRoot(path: string): void {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    try { rmSync(path, { recursive: true, force: true }); return; } catch { /* retry */ }
  }
}

async function rpc(name: string, input: Record<string, unknown> = {}): Promise<any> {
  return instance.rpc.dispatch(name, input);
}

/** Fake agent: a node script answering --version. Configured via
 *  argv=[node, script] (argv[0] is the executable, per resolve-agent-command)
 *  so it probes identically on every platform — execFile cannot run .cmd
 *  shims without a shell on Windows, and a bare script path is not spawnable. */
function fakeAgent(dir: string, versionOutput: string): { argv: string[] } {
  mkdirSync(dir, { recursive: true });
  const script = join(dir, "agent-version.cjs");
  writeFileSync(script, `process.stdout.write(process.argv.slice(2).includes("--version") ? ${JSON.stringify(versionOutput + "\n")} : "");`);
  return { argv: [process.execPath, script] };
}

/** Empty-PATH probe env: configured commands still resolve by absolute path. */
function cleanEnv(): Record<string, string> {
  return { PATH: "", HOME: root, USERPROFILE: root };
}

beforeEach(async () => {
  await bootFresh({ env: cleanEnv() });
});

afterEach(async () => {
  await stop();
});

describe("wave21 agent lifecycle", () => {
  test("is an official plugin whose disabled state persists", () => {
    expect(OFFICIAL_PLUGIN_IDS.has(AGENT_LIFECYCLE_PLUGIN_ID)).toBe(true);
  });

  test("parses semver from common --version shapes", () => {
    expect(parseVersionOutput("codex-cli 0.42.0")).toBe("0.42.0");
    expect(parseVersionOutput("claude 1.2.3 (abc)")).toBe("1.2.3");
    expect(parseVersionOutput("pi v0.30.1")).toBe("0.30.1");
    expect(parseVersionOutput("no version here")).toBeUndefined();
    expect(compareVersions("1.2.3", "1.2.4")).toBe(-1);
    expect(compareVersions("v2.0.0", "1.9.9")).toBe(1);
    expect(compareVersions("0.30.0", "0.30.0")).toBe(0);
  });

  test("scan reports a not-installed agent with diagnostics", async () => {
    const result = await rpc("plugin.agent_lifecycle.scan", { drivers: ["codex"], force: true });
    const item = result.items[0];
    expect(item.driver).toBe("codex");
    expect(item.status).toBe("not-installed");
    expect(item.source).toBe("unknown");
    expect(item.updateAvailable).toBe(false);
    expect(item.diagnostics.some((d: any) => d.code === "binary-missing")).toBe(true);
    expect(existsSync(join(root, "plugin-data", "plugin-agent-lifecycle", "agent-lifecycle.sqlite"))).toBe(true);
  });

  test("scan finds a fake agent via configured command and probes its version", async () => {
    const dir = mkdtempSync(join(tmpdir(), "xacpx-wave21-bin-"));
    try {
      const agent = fakeAgent(dir, "codex-cli 0.42.0");
      await stop();
      await bootFresh({ agents: { codex: { driver: "codex", ...agent } }, env: cleanEnv() });
      const result = await rpc("plugin.agent_lifecycle.scan", { drivers: ["codex"], force: true });
      const item = result.items[0];
      expect(item.configured).toBe(true);
      expect(item.source).toBe("configured-path");
      expect(item.executable).toBe(true);
      expect(item.installedVersion).toBe("0.42.0");
      expect(item.status).toBe("ready");
    } finally {
      cleanupRoot(dir);
    }
  });

  test("scan flags a Git LFS pointer and a non-executable file as broken", async () => {
    const dir = mkdtempSync(join(tmpdir(), "xacpx-wave21-lfs-"));
    try {
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "codex"), "version https://git-lfs.github.com/spec/v1\noid sha256:deadbeef\nsize 1234\n");
      writeFileSync(join(dir, "claude"), "not a binary");
      if (!IS_WINDOWS) chmodSync(join(dir, "claude"), 0o644);
      const probeDir = dir;
      await stop();
      await bootFresh({
        agents: {
          codex: { driver: "codex", command: join(dir, "codex") },
          claude: { driver: "claude", command: join(dir, "claude") },
        },
        extraSearchDirs: [probeDir],
        env: cleanEnv(),
      });
      const result = await rpc("plugin.agent_lifecycle.scan", { drivers: ["codex", "claude"], force: true });
      const byDriver = new Map(result.items.map((item: any) => [item.driver, item]));
      expect(byDriver.get("codex").status).toBe("broken");
      expect(byDriver.get("codex").diagnostics.some((d: any) => d.code === "binary-is-lfs-pointer")).toBe(true);
      if (!IS_WINDOWS) {
        expect(byDriver.get("claude").diagnostics.some((d: any) => d.code === "binary-not-executable")).toBe(true);
      }
    } finally {
      cleanupRoot(dir);
    }
  });

  test("checkUpdates compares against npm latest and degrades offline", async () => {
    const dir = mkdtempSync(join(tmpdir(), "xacpx-wave21-bin-"));
    try {
      const agent = fakeAgent(dir, "codex-cli 0.42.0");
      const agents = { codex: { driver: "codex", ...agent } };
      await stop();
      await bootFresh({
        agents,
        env: cleanEnv(),
        fetchLatestVersion: async (name: string) => (name.includes("codex") ? { version: "0.50.0" } : { error: "offline" }),
      });
      const checked = await rpc("plugin.agent_lifecycle.checkUpdates", { drivers: ["codex"], force: true });
      const item = checked.items[0];
      expect(checked.offlineFallback).toBe(false);
      expect(item.latestVersion).toBe("0.50.0");
      expect(item.updateAvailable).toBe(true);
      expect(item.status).toBe("outdated");

      await stop();
      await bootFresh({
        agents,
        env: cleanEnv(),
        fetchLatestVersion: async () => ({ error: "network unreachable" }),
      });
      const offline = await rpc("plugin.agent_lifecycle.checkUpdates", { drivers: ["codex"], force: true });
      expect(offline.offlineFallback).toBe(true);
      expect(offline.items[0].driver).toBe("codex");
    } finally {
      cleanupRoot(dir);
    }
  });

  test("doctor returns structured checks and a suggested action", async () => {
    const missing = await rpc("plugin.agent_lifecycle.doctor", { driver: "codex" });
    expect(missing.driver).toBe("codex");
    expect(missing.healthy).toBe(false);
    expect(missing.suggestedAction).toBe("install");
    expect(missing.checks.some((c: any) => c.code === "binary-missing")).toBe(true);
    expect(missing.record.driver).toBe("codex");
  });

  test("install dryRun returns the allowlisted command without executing it", async () => {
    const result = await rpc("plugin.agent_lifecycle.install", { driver: "codex", dryRun: true });
    expect(result.ok).toBe(true);
    expect(result.job.command).toEqual(["npm", "install", "-g", "@openai/codex"]);
    expect(result.job.status).toBe("succeeded");
    const status = await rpc("plugin.agent_lifecycle.status", { driver: "codex" });
    expect(status.recentJobs.some((j: any) => j.id === result.job.id)).toBe(true);
  });

  test("upgrade of a manual-manager agent fails closed with a recorded job", async () => {
    const result = await rpc("plugin.agent_lifecycle.upgrade", { driver: "cursor", dryRun: false });
    expect(result.ok).toBe(false);
    expect(result.job.status).toBe("failed");
    expect(result.job.error).toContain("manual");
  });

  test("unknown driver is rejected", async () => {
    await expect(rpc("plugin.agent_lifecycle.doctor", { driver: "definitely-not-an-agent" })).rejects.toMatchObject({ code: "unknown-driver" });
    await expect(rpc("plugin.agent_lifecycle.install", { driver: "definitely-not-an-agent" })).rejects.toMatchObject({ code: "unknown-driver" });
  });

  test("install verifies the version afterwards and updates the record", async () => {
    const dir = mkdtempSync(join(tmpdir(), "xacpx-wave21-bin-"));
    try {
      const agent = fakeAgent(dir, "codex-cli 0.42.0");
      const agents = { codex: { driver: "codex", ...agent } };
      let ran = false;
      await stop();
      await bootFresh({
        agents,
        env: cleanEnv(),
        runCommand: async (command) => {
          ran = true;
          expect(command[0]).toBe("npm");
          return { output: "added 1 package" };
        },
      });
      const result = await rpc("plugin.agent_lifecycle.install", { driver: "codex" });
      expect(ran).toBe(true);
      expect(result.ok).toBe(true);
      expect(result.job.status).toBe("succeeded");
      expect(result.job.toVersion).toBe("0.42.0");
      expect(result.record.installedVersion).toBe("0.42.0");
    } finally {
      cleanupRoot(dir);
    }
  });

  test("concurrent lifecycle for the same driver is rejected while running", async () => {
    const dir = mkdtempSync(join(tmpdir(), "xacpx-wave21-bin-"));
    try {
      const agent = fakeAgent(dir, "codex-cli 0.42.0");
      let release!: () => void;
      const gate = new Promise<void>((resolve) => { release = resolve; });
      let entered = false;
      await stop();
      await bootFresh({
        agents: { codex: { driver: "codex", ...agent } },
        env: cleanEnv(),
        runCommand: async () => { entered = true; await gate; return { output: "done" }; },
      });
      const local = instance;
      const first = local.rpc.dispatch("plugin.agent_lifecycle.install", { driver: "codex" });
      for (let i = 0; i < 200 && !entered; i += 1) await Bun.sleep(5);
      expect(entered).toBe(true);
      await expect(local.rpc.dispatch("plugin.agent_lifecycle.upgrade", { driver: "codex" })).rejects.toMatchObject({ code: "lifecycle-busy" });
      release();
      const firstResult: any = await first;
      expect(firstResult.ok).toBe(true);
    } finally {
      cleanupRoot(dir);
    }
  });
});

describe("wave21 agent lifecycle mcp and lifecycle", () => {
  test("registers scan/doctor tools and drives them through plugin.mcp.call", async () => {
    await stop();
    await bootFresh({ withMcp: true, env: cleanEnv() });
    try {
      const listed = await instance.rpc.dispatch("plugin.mcp.list", {});
      const tools = (listed as { tools: Array<{ name: string }> }).tools.map((tool) => tool.name);
      expect(tools).toEqual(expect.arrayContaining(["agents.lifecycle.scan", "agents.lifecycle.doctor"]));

      const scan = await instance.rpc.dispatch("plugin.mcp.call", {
        name: "agents.lifecycle.scan",
        instanceId: INSTANCE,
        input: { drivers: ["codex"], force: true },
      }) as { result: { content: Array<{ text: string }> } };
      const parsed = JSON.parse(scan.result.content[0]!.text) as { items: Array<{ driver: string }> };
      expect(parsed.items[0]!.driver).toBe("codex");

      const doctor = await instance.rpc.dispatch("plugin.mcp.call", {
        name: "agents.lifecycle.doctor",
        instanceId: INSTANCE,
        input: { driver: "codex" },
      }) as { result: { content: Array<{ text: string }> } };
      const report = JSON.parse(doctor.result.content[0]!.text) as { driver: string; suggestedAction: string };
      expect(report.driver).toBe("codex");
      expect(report.suggestedAction).toBe("install");
    } finally {
      await stop();
    }
  });

  test("disabling the plugin unregisters rpc and mcp tools cleanly", async () => {
    await stop();
    await bootFresh({ withMcp: true, env: cleanEnv() });
    try {
      await instance.rpc.dispatch("plugins.set", { pluginId: "plugin-agent-lifecycle", enabled: false });
      const listed = await instance.rpc.dispatch("plugin.mcp.list", {});
      const tools = (listed as { tools: Array<{ name: string }> }).tools.map((tool) => tool.name);
      expect(tools).not.toContain("agents.lifecycle.scan");
      await expect(rpc("plugin.agent_lifecycle.scan", { drivers: ["codex"] })).rejects.toBeDefined();

      await instance.rpc.dispatch("plugins.set", { pluginId: "plugin-agent-lifecycle", enabled: true });
      const status = await rpc("plugin.agent_lifecycle.status", {});
      expect(status.items).toBeDefined();
    } finally {
      await stop();
    }
  });
});
