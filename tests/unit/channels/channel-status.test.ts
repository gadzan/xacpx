import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { CORE_RPC_NAMES, channelStatusListRpc } from "@ganglion/xacpx-relay-protocol";

import { buildChannelStatusSnapshot, classifyChannelError, resolveInstalledChannelTypes } from "../../../src/channels/channel-status";
import { MessageChannelRegistry } from "../../../src/channels/channel-registry";
import type { ChannelCliProvider } from "../../../src/channels/cli/provider";
import { handleChannelCli, type ChannelCliDeps } from "../../../src/channels/cli/channel-cli";
import { registerChannelPlugin, unregisterChannelPlugin } from "../../../src/channels/plugin";
import type { MessageChannelRuntime } from "../../../src/channels/types";
import type { AppConfig, ChannelRuntimeConfig } from "../../../src/config/types";
import { channelStatusPlugin } from "../../../src/kernel/plugins/channel-status-plugin";
import { bootXacpxKernel } from "../../../src/kernel/bootstrap";
import { discordCliProvider } from "../../../packages/channel-discord/src/discord-provider";
import feishuPlugin from "../../../packages/channel-feishu/src/index";
import { feishuCliProvider } from "../../../packages/channel-feishu/src/feishu-provider";
import { yuanbaoCliProvider } from "../../../packages/channel-yuanbao/src/yuanbao-provider";
import { weixinCliProvider } from "../../../packages/channel-weixin/src/weixin-provider";
import { registerWeixinAccountId, saveWeixinAccount } from "../../../packages/channel-weixin/src/weixin/auth/accounts";
import { resolvePluginHome } from "../../../src/plugins/plugin-home";

function fakeRuntime(id: string, overrides: Partial<MessageChannelRuntime> = {}): MessageChannelRuntime {
  return {
    id,
    isLoggedIn: () => true,
    login: async () => id,
    logout: () => {},
    start: async () => {},
    notifyTaskCompletion: async () => {},
    notifyTaskProgress: async () => {},
    sendCoordinatorMessage: async () => {},
    ...overrides,
  };
}

const startInput = {
  agent: {} as never,
  abortSignal: new AbortController().signal,
  quota: {} as never,
  logger: { info: async () => {}, error: async () => {}, debug: async () => {}, cleanup: async () => {}, flush: async () => {} } as never,
};

function rowFor(snapshot: ReturnType<typeof buildChannelStatusSnapshot>, type: string, accountId: string | null = null) {
  const row = snapshot.channels.find((candidate) => candidate.type === type && candidate.accountId === accountId);
  expect(row, `row ${type}/${accountId}`).toBeDefined();
  return row!;
}

test("classifyChannelError maps messages to desensitized codes only", () => {
  expect(classifyChannelError("401 Unauthorized token=supersecret")).toBe("auth_rejected");
  expect(classifyChannelError("connect ECONNREFUSED 127.0.0.1:443")).toBe("network_unreachable");
  expect(classifyChannelError("request timeout after 30000ms")).toBe("timeout");
  expect(classifyChannelError("already connected session conflict")).toBe("conflict_duplicate");
  expect(classifyChannelError("something odd happened with key=supersecret")).toBe("start_failed");
  const snapshot = buildChannelStatusSnapshot({
    channels: [],
    failedStarts: new Map([["discord", { code: classifyChannelError("401 token=TOPSECRETVALUE"), at: 42 }]]),
    now: 100,
  });
  expect(JSON.stringify(snapshot)).not.toContain("TOPSECRETVALUE");
  expect(snapshot.channelErrors).toEqual({ discord: { code: "auth_rejected", at: 42 } });
  expect(rowFor(snapshot, "discord").verification).toEqual({ state: "unverified" });
});

test("builder reports uninstalled known types and never infers connection", () => {
  const snapshot = buildChannelStatusSnapshot({ channels: [], now: 7 });
  for (const type of ["weixin", "feishu", "yuanbao", "discord", "relay", "web"]) {
    const row = rowFor(snapshot, type);
    expect(row.installed).toBe("not_installed");
    expect(row.enabled).toBe(false);
    expect(row.configured).toBe(false);
    expect(row.verification).toEqual({ state: "unverified" });
    expect(row.connection).toEqual({ state: "unknown" });
  }
  // Configured + registered still does not mean connected.
  const configured = buildChannelStatusSnapshot({
    channels: [{ id: "discord", type: "discord", enabled: true, options: { token: "tok" } }],
    registeredTypes: new Set(["discord"]),
    providers: new Map([["discord", discordCliProvider]]),
    now: 7,
  });
  const row = rowFor(configured, "discord");
  expect(row.installed).toBe("installed");
  expect(row.configured).toBe(true);
  expect(row.connection).toEqual({ state: "unknown" });
});

test("real providers derive per-account configured from existing credential shapes", () => {
  const discord = (options: unknown, accountId: string | null) =>
    discordCliProvider.isAccountConfigured!({ id: "discord", type: "discord", enabled: true, options: options as never }, accountId);
  expect(discord({ token: "  " }, null)).toBe(false);
  expect(discord({ token: "tok" }, null)).toBe(true);
  expect(discord({ accounts: { main: { token: "tok" }, alt: {} } }, "alt")).toBe(false);
  expect(discord({ token: "toptok", accounts: { alt: {} } }, "alt")).toBe(true); // top-level fallback, like the resolver merge

  const feishu = (options: unknown, accountId: string | null) =>
    feishuCliProvider.isAccountConfigured!({ id: "feishu", type: "feishu", enabled: true, options: options as never }, accountId);
  expect(feishu({ appId: "cli_x" }, null)).toBe(false);
  expect(feishu({ appId: "cli_x", appSecret: "s" }, null)).toBe(true);
  expect(feishu({ appId: "cli_x", appSecret: "s", accounts: { alt: { appId: "cli_y" } } }, "alt")).toBe(true); // secret falls back to top level
  expect(feishu({ accounts: { alt: { appId: "cli_y", appSecret: "" } } }, "alt")).toBe(false);

  const yuanbao = (options: unknown, accountId: string | null) =>
    yuanbaoCliProvider.isAccountConfigured!({ id: "yuanbao", type: "yuanbao", enabled: true, options: options as never }, accountId);
  expect(yuanbao({ appKey: "k" }, null)).toBe(false);
  expect(yuanbao({ appKey: "k", appSecret: "s" }, null)).toBe(true);
  expect(yuanbao({ token: "static-token" }, null)).toBe(false); // static token needs botId
  expect(yuanbao({ token: "static-token", botId: "b1" }, null)).toBe(true);
  expect(yuanbao({ token: "key:secret" }, null)).toBe(true); // key:secret form needs no botId, mirrors validateConfig
});

test("weixin configured derives from the indexed account file (isolated state dir)", async () => {
  const stateDir = await mkdtemp(path.join(tmpdir(), "im008-openclaw-"));
  const previous = process.env.OPENCLAW_STATE_DIR;
  process.env.OPENCLAW_STATE_DIR = stateDir;
  try {
    const channel: ChannelRuntimeConfig = { id: "weixin", type: "weixin", enabled: true };
    expect(weixinCliProvider.isAccountConfigured!(channel, null)).toBe(false);
    saveWeixinAccount("im008acct", { token: "tok-123" });
    registerWeixinAccountId("im008acct");
    expect(weixinCliProvider.isAccountConfigured!(channel, null)).toBe(true);
  } finally {
    if (previous === undefined) delete process.env.OPENCLAW_STATE_DIR;
    else process.env.OPENCLAW_STATE_DIR = previous;
    await rm(stateDir, { recursive: true, force: true });
  }
});

test("builder expands accounts, honors account enabled, falls back to validateConfig once", () => {
  const legacyProvider: ChannelCliProvider = {
    type: "acme",
    displayName: "Acme",
    supportsLogin: false,
    parseAddArgs: () => ({ ok: true, input: {} }),
    buildDefaultConfig: () => ({ id: "acme", type: "acme", enabled: true }),
    validateConfig: (config) => (config.options?.token ? [] : [{ kind: "missing-required-field", flag: "--token", message: "missing" }]),
    renderSummary: () => [],
    promptForMissingFields: async (_input, io) => io.promptText("token?"),
  };
  const snapshot = buildChannelStatusSnapshot({
    channels: [
      { id: "acme", type: "acme", enabled: true, options: {} },
      {
        id: "discord", type: "discord", enabled: true,
        options: { accounts: { main: { token: "tok" }, off: { token: "tok2", enabled: false } } },
      },
    ],
    registeredTypes: new Set(["acme", "discord"]),
    providers: new Map<string, ChannelCliProvider>([["acme", legacyProvider], ["discord", discordCliProvider]]),
    now: 5,
  });
  expect(rowFor(snapshot, "acme").configured).toBe(false); // validateConfig fallback, single-account row
  expect(rowFor(snapshot, "discord", "main").configured).toBe(true);
  expect(rowFor(snapshot, "discord", "main").enabled).toBe(true);
  expect(rowFor(snapshot, "discord", "off").enabled).toBe(false);
  expect(rowFor(snapshot, "discord", "off").configured).toBe(true);
  // No provider hook + multi-account rows -> unknown, never guessed.
  const noHook = buildChannelStatusSnapshot({
    channels: [{ id: "acme2", type: "acme2", enabled: true, options: { accounts: { a: {}, b: {} } } }],
    providers: new Map([["acme2", { ...legacyProvider, type: "acme2", isAccountConfigured: undefined }]]),
    now: 5,
  });
  expect(rowFor(noHook, "acme2", "a").configured).toBeNull();
});

test("R-rework: per-account facts land only on their own row; channel failure stays channel-level", () => {
  const snapshot = buildChannelStatusSnapshot({
    channels: [{
      id: "feishu", type: "feishu", enabled: true,
      options: { accounts: { a: { appId: "cli_a", appSecret: "s" }, b: { appId: "cli_b", appSecret: "s", enabled: false } } },
    }],
    registeredTypes: new Set(["feishu"]),
    runtimeFacts: new Map([["feishu:a", {
      connection: { state: "connected" },
      lastVerification: { result: "verified", at: 77 },
    }]]),
    failedStarts: new Map([["feishu", { code: "network_unreachable", at: 55 }]]),
    now: 5,
  });
  const a = rowFor(snapshot, "feishu", "a");
  expect(a.connection).toEqual({ state: "connected" });
  expect(a.verification).toEqual({ state: "verified", verifiedAt: 77 });
  const b = rowFor(snapshot, "feishu", "b");
  expect(b.connection).toEqual({ state: "unknown" }); // B observed nothing: never inherits A's facts
  expect(b.verification).toEqual({ state: "unverified" });
  expect(b.enabled).toBe(false);
  // Channel-level start failure is channel-level info, not an account verdict.
  expect(snapshot.channelErrors).toEqual({ feishu: { code: "network_unreachable", at: 55 } });
  expect(a.verification.state).not.toBe("failed");
});

test("R-rework: single-account facts key on the null account", () => {
  const snapshot = buildChannelStatusSnapshot({
    channels: [{ id: "acme", type: "acme", enabled: true, options: { token: "tok" } }],
    registeredTypes: new Set(["acme"]),
    runtimeFacts: new Map([["acme", {
      connection: { state: "reconnecting", errorCode: "network_unreachable", retryAt: 999 },
      lastVerification: { result: "failed", at: 123, errorCode: "auth_rejected" },
    }]]),
    now: 5,
  });
  const row = rowFor(snapshot, "acme");
  expect(row.connection).toEqual({ state: "reconnecting", errorCode: "network_unreachable", retryAt: 999 });
  expect(row.verification).toEqual({ state: "failed", verifiedAt: 123, errorCode: "auth_rejected" });
});

test("R-rework: provider-supplied error codes are allowlisted, never echoed raw", () => {
  const snapshot = buildChannelStatusSnapshot({
    channels: [{ id: "acme", type: "acme", enabled: true, options: { token: "tok" } }],
    runtimeFacts: new Map([["acme", {
      connection: { state: "disconnected", errorCode: "token=TOPSECRETVALUE url=https://x/?k=v" },
      lastVerification: { result: "failed", at: 9, errorCode: "weird raw message with token=TOPSECRETVALUE" },
    }]]),
    now: 5,
  });
  const row = rowFor(snapshot, "acme");
  expect(row.connection).toEqual({ state: "disconnected", errorCode: "disconnected" });
  expect(row.verification).toEqual({ state: "failed", verifiedAt: 9, errorCode: "auth_failed" });
  expect(JSON.stringify(snapshot)).not.toContain("TOPSECRETVALUE");
});

test("R-rework: resolveInstalledChannelTypes reads package dirs only, never config declarations", async () => {
  const pluginHome = await mkdtemp(path.join(tmpdir(), "im008-pluginhome-"));
  const previous = process.env.XACPX_PLUGIN_HOME;
  try {
    // Package physically present on disk (disabled in config): still installed.
    const pkgDir = path.join(pluginHome, "node_modules", "@ganglion", "xacpx-channel-feishu");
    await mkdir(pkgDir, { recursive: true });
    await writeFile(path.join(pkgDir, "package.json"), JSON.stringify({ name: "@ganglion/xacpx-channel-feishu" }));
    const types = await resolveInstalledChannelTypes({ pluginHome });
    expect(types.has("feishu")).toBe(true);
    expect(types.has("discord")).toBe(false); // declared-but-absent packages do not count
  } finally {
    if (previous === undefined) delete process.env.XACPX_PLUGIN_HOME;
    else process.env.XACPX_PLUGIN_HOME = previous;
    await rm(pluginHome, { recursive: true, force: true });
  }
  expect(resolvePluginHome({ pluginHome })).toBe(pluginHome);
});

test("registry samples status facts exactly once per call and records desensitized start failures", async () => {
  let samples = 0;
  const good = fakeRuntime("acme", {
    getStatusFact: () => { samples += 1; return { connection: { state: "connected" } }; },
  });
  const bad = fakeRuntime("broken", {
    start: async () => { throw new Error("401 token=TOPSECRETVALUE"); },
  });
  const throwing = fakeRuntime("throws", { getStatusFact: () => { throw new Error("boom"); } });
  const registry = new MessageChannelRegistry([good, bad, throwing]);
  await registry.startAll(startInput).catch(() => {});
  expect(registry.failedStartByChannel().get("broken")?.code).toBe("auth_rejected");
  expect(JSON.stringify([...registry.failedStartByChannel()])).not.toContain("TOPSECRETVALUE");

  const facts = registry.sampleStatusFacts();
  expect(samples).toBe(1);
  expect(facts.get("acme")?.connection?.state).toBe("connected");
  expect(facts.has("throws")).toBe(false); // throwing hook -> absent -> unknown downstream
  registry.sampleStatusFacts();
  expect(samples).toBe(2); // once per call, never more
});

test("channel-status RPC is plugin-namespaced, local-bound, and outside the 59 core RPCs", async () => {
  expect(channelStatusListRpc.name).toBe("plugin.channel_status.list");
  expect([...CORE_RPC_NAMES]).not.toContain("plugin.channel_status.list");
  expect(CORE_RPC_NAMES.length).toBe(59);

  let registered: { def: typeof channelStatusListRpc; handler: (input: never) => Promise<unknown> } | undefined;
  const ctx = { rpc: { register: (def: typeof channelStatusListRpc, handler: never) => { registered = { def, handler }; } } };
  let snapshotCalls = 0;
  await channelStatusPlugin(ctx as never, {
    localInstanceId: "local-inst",
    snapshot: () => { snapshotCalls += 1; return { generatedAt: 1, channels: [] }; },
  });
  expect(registered?.def.name).toBe("plugin.channel_status.list");
  await expect(registered!.handler({} as never)).resolves.toEqual({ generatedAt: 1, channels: [] });
  expect(snapshotCalls).toBe(1);
  // Another machine's id is rejected before the local snapshot is touched.
  await expect(registered!.handler({ instanceId: "other-inst" } as never)).rejects.toThrow('RPC targets instance "other-inst"');
  expect(snapshotCalls).toBe(1);
});

function removeTempHome(path: string): void {
  for (let attempt = 0; attempt < 40; attempt += 1) {
    try { rmSync(path, { recursive: true, force: true }); return; } catch { Bun.sleepSync(25); }
  }
}

test("booted kernel serves plugin.channel_status.list only when a provider is supplied", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "xacpx-im008-kernel-"));
  const snapshot = buildChannelStatusSnapshot({
    channels: [{ id: "acme", type: "acme", enabled: true, options: { token: "tok" } }],
    registeredTypes: new Set(["acme"]),
    runtimeFacts: new Map([["acme", { connection: { state: "connected" }, lastVerification: { result: "verified", at: 77 } }]]),
    now: 1000,
  });
  const kernel = await bootXacpxKernel({
    dbPath: path.join(root, "xacpx.sqlite"),
    stateDir: root,
    instanceId: "inst-a",
    workspaces: [{ name: "ws", cwd: root }],
    officialPlugins: "minimal",
    channelStatus: () => snapshot,
  });
  try {
    const result = await kernel.rpc.dispatch("plugin.channel_status.list", { instanceId: "inst-a" }) as typeof snapshot;
    expect(result.generatedAt).toBe(1000);
    expect(result.channels.find((row) => row.type === "acme")?.connection).toEqual({ state: "connected" });
    expect(result.channels.find((row) => row.type === "acme")?.verification).toEqual({ state: "verified", verifiedAt: 77 });
    await expect(kernel.rpc.dispatch("plugin.channel_status.list", { instanceId: "inst-other" })).rejects.toThrow();
  } finally {
    await kernel.stop();
    removeTempHome(root);
  }

  const bare = await bootXacpxKernel({
    dbPath: path.join(root, "xacpx.sqlite"),
    stateDir: root,
    instanceId: "inst-a",
    workspaces: [{ name: "ws", cwd: root }],
    officialPlugins: "minimal",
  });
  try {
    await expect(bare.rpc.dispatch("plugin.channel_status.list", {})).rejects.toThrow();
  } finally {
    await bare.stop();
    removeTempHome(root);
  }
});

// --- CLI same-source rendering (fake provider through the global registry) ---

let feishuRegisteredHere = false;
beforeAll(() => {
  registerChannelPlugin(feishuPlugin.channels![0]!);
  feishuRegisteredHere = true;
});
afterAll(() => {
  if (feishuRegisteredHere) unregisterChannelPlugin("feishu");
});

function cliHarness(config: AppConfig) {
  const lines: string[] = [];
  const deps: ChannelCliDeps = {
    loadConfig: async () => structuredClone(config),
    saveChannels: async () => {},
    print: (line) => lines.push(line),
    stderr: () => {},
    isInteractive: () => false,
    promptText: async () => "",
    promptSecret: async () => "",
    getDaemonStatus: async () => ({ state: "stopped" as const }),
    restartDaemon: async () => 0,
  };
  return { lines, deps };
}

function cliConfig(channels: ChannelRuntimeConfig[]): AppConfig {
  return {
    transport: { type: "acpx-bridge", permissionMode: "approve-all", nonInteractivePermissions: "deny" },
    logging: { level: "info", maxSizeBytes: 1, maxFiles: 1, retentionDays: 1 },
    channel: { type: "weixin", replyMode: "stream" },
    channels,
    plugins: [{ name: "@ganglion/xacpx-channel-feishu", enabled: true }],
    agents: { codex: { driver: "codex" } },
    workspaces: {},
    orchestration: {
      maxPendingAgentRequestsPerCoordinator: 3,
      allowWorkerChainedRequests: false,
      allowedAgentRequestTargets: [],
      allowedAgentRequestRoles: [],
      progressHeartbeatSeconds: 300,
    },
  } as AppConfig;
}

test("channel list keeps legacy lines and adds same-source status rows without secrets", async () => {
  const { lines, deps } = cliHarness(cliConfig([{
    id: "feishu", type: "feishu", enabled: false,
    options: { appId: "cli_x", appSecret: "TOPSECRETVALUE" },
  }]));
  await expect(handleChannelCli(["list"], deps)).resolves.toBe(0);
  const text = lines.join("\n");
  expect(text).toContain("- feishu (disabled)");
  expect(text).toContain("feishu installed=installed enabled=false configured=true verified=unverified connection=unknown");
  expect(text).toContain("discord installed=not_installed");
  expect(text).not.toContain("TOPSECRETVALUE");
});

test("channel show appends the status row after the masked summary", async () => {
  const { lines, deps } = cliHarness(cliConfig([{
    id: "feishu", type: "feishu", enabled: true,
    options: { appId: "cli_x", appSecret: "TOPSECRETVALUE" },
  }]));
  await expect(handleChannelCli(["show", "feishu"], deps)).resolves.toBe(0);
  const text = lines.join("\n");
  expect(text).toContain("appSecret: ***");
  expect(text).toContain("feishu installed=installed enabled=true configured=true verified=unverified connection=unknown");
  expect(text).not.toContain("TOPSECRETVALUE");
});
