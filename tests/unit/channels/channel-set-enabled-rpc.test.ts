import { afterAll, beforeAll, expect, test } from "bun:test";
import { rmSync } from "node:fs";
import { mkdtemp, readFile as readFileP, writeFile as writeFileP } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import {
  CORE_RPC_NAMES,
  channelStatusSetEnabledRpc,
} from "@ganglion/xacpx-relay-protocol";
import { createRpcGateway } from "@ganglion/xacpx-control-bridge";

import { buildApp } from "../../../src/main";
import { bootXacpxKernel } from "../../../src/kernel/bootstrap";
import { ConfigStore } from "../../../src/config/config-store";
import { saveChannelAccountCredentials } from "../../../src/channels/channel-credential-save";
import { setChannelLifecycle } from "../../../src/channels/channel-lifecycle-service";
import { hasChannelFactory } from "../../../src/channels/create-channel";
import { hasChannelCliProvider } from "../../../src/channels/cli/registry";
import { registerChannelPlugin, unregisterChannelPlugin } from "../../../src/channels/plugin";
import type { MessageChannelRuntime } from "../../../src/channels/types";
import feishuPlugin from "../../../packages/channel-feishu/src/index";
import discordPlugin from "../../../packages/channel-discord/src/index";
import yuanbaoPlugin from "../../../packages/channel-yuanbao/src/index";
import weixinPlugin from "../../../packages/channel-weixin/src/index";
import { createSqlDriver, initSchema } from "../../../packages/relay/src/db";
import { AccountStore } from "../../../packages/relay/src/stores/accounts";
import { InstanceStore } from "../../../packages/relay/src/stores/instances";
import { createApp } from "../../../packages/relay/src/http/app";
import { startLocalWebServer } from "../../../packages/channel-web/src/server";

const SECRET = "im043-secret-sentinel-9c51e7a3";
const FEISHU_SECRET = "fake-feishu-secret-001";
const V12_SENTINEL = "IM043V12SENTINEL7f3a9c51e";

const registeredHere: string[] = [];
const tempDirs: string[] = [];

beforeAll(() => {
  for (const plugin of [feishuPlugin, discordPlugin, yuanbaoPlugin, weixinPlugin]) {
    const definition = plugin.channels![0]!;
    if (!hasChannelFactory(definition.type)) {
      registerChannelPlugin(definition);
      registeredHere.push(definition.type);
    } else if (!hasChannelCliProvider(definition.type)) {
      throw new Error(`inconsistent ${definition.type} test registration state`);
    }
  }
});

afterAll(async () => {
  for (const type of registeredHere) unregisterChannelPlugin(type);
  for (const dir of tempDirs) removeTempHome(dir);
});

function removeTempHome(p: string): void {
  for (let attempt = 0; attempt < 40; attempt += 1) {
    try { rmSync(p, { recursive: true, force: true }); return; } catch { Bun.sleepSync(25); }
  }
}

const fakeEngine = () => ({ start: () => undefined, dispose: async () => undefined });

function fakeDiscordRuntime() {
  const calls: Array<{ accountId: string | null }> = [];
  const runtime = {
    id: "discord",
    verifyCalls: calls,
    isLoggedIn: () => true,
    login: async () => "discord",
    logout: () => {},
    start: async () => {},
    notifyTaskCompletion: async () => {},
    notifyTaskProgress: async () => {},
    sendCoordinatorMessage: async () => {},
    getStatusFact: () => undefined,
    verifyAccount: async (accountId: string | null) => {
      calls.push({ accountId });
      return { status: "verified" as const };
    },
  };
  return runtime as unknown as MessageChannelRuntime & { verifyCalls: typeof calls };
}

async function makeApp(raw: Record<string, unknown>, discord = fakeDiscordRuntime()) {
  const dir = await mkdtemp(path.join(tmpdir(), "xacpx-im051-app-"));
  tempDirs.push(dir);
  const configPath = path.join(dir, "config.json");
  const statePath = path.join(dir, "state.json");
  await writeFileP(configPath, JSON.stringify({
    transport: { type: "acpx-bridge" },
    agents: { codex: { driver: "codex" } },
    workspaces: { backend: { cwd: dir } },
    ...raw,
  }));
  const app = await buildApp({ configPath, statePath }, {
    createRuntimeTransport: async () => ({
      ensureSession: async () => undefined,
      prompt: async () => ({ text: "ok" }),
      cancel: async () => ({ cancelled: true, message: "cancelled" }),
      hasSession: async () => true,
      listSessions: async () => [],
    }),
    channel: {
      ids: () => ["discord"],
      allChannels: () => [discord],
    } as never,
    bootKernel: async (options) => await bootXacpxKernel({
      ...options,
      dbPath: ":memory:",
      runtime: { createEngine: fakeEngine },
    }),
  });
  const rpc = async (name: string, input: unknown) => await app.kernel!.rpcGateway.handle({ name, input });
  const readRaw = async () => JSON.parse(await readFileP(configPath, "utf8")) as Record<string, any>;
  return { dir, configPath, app, rpc, readRaw, discord };
}

// ---------------------------------------------------------------------------
// Protocol contract (IM-051): plugin namespace, strict bounds, no echo.
// ---------------------------------------------------------------------------

test("protocol: set_enabled identity, 59 core RPCs untouched, strict input bounds", () => {
  expect(channelStatusSetEnabledRpc.name).toBe("plugin.channel_status.set_enabled");
  expect(channelStatusSetEnabledRpc.domain).toBe("channel-status");
  expect(CORE_RPC_NAMES.length).toBe(59);
  expect(CORE_RPC_NAMES).not.toContain("plugin.channel_status.set_enabled");

  const input = channelStatusSetEnabledRpc.input;
  expect(input.parse({ type: "discord", enabled: true })).toEqual({ type: "discord", enabled: true });
  expect(input.parse({ instanceId: "inst-a", type: "feishu", accountId: "acct-1", enabled: false })).toEqual({
    instanceId: "inst-a", type: "feishu", accountId: "acct-1", enabled: false,
  });
  // enabled must be a real boolean; type/accountId bounds; unknown fields.
  expect(() => input.parse({ type: "discord", enabled: "yes" })).toThrow();
  expect(() => input.parse({ type: "discord", enabled: 1 })).toThrow();
  expect(() => input.parse({ type: "discord" })).toThrow();
  expect(() => input.parse({ type: "discord", enabled: true, token: SECRET })).toThrow();
  expect(() => input.parse({ enabled: true })).toThrow();
  expect(() => input.parse({ type: "", enabled: true })).toThrow();
  expect(() => input.parse({ type: "t".repeat(101), enabled: true })).toThrow();
  expect(() => input.parse({ type: "discord", accountId: "", enabled: true })).toThrow();
  expect(() => input.parse({ type: "discord", accountId: "a".repeat(201), enabled: true })).toThrow();
  expect(() => input.parse({ type: "discord", instanceId: "i".repeat(201), enabled: true })).toThrow();
  // Exactly at the bounds is accepted.
  expect(input.parse({ type: "t".repeat(100), accountId: "a".repeat(200), enabled: false }).enabled).toBe(false);
});

test("protocol: output schema admits only the two result shapes with the 9-code whitelist", () => {
  const output = channelStatusSetEnabledRpc.output;
  expect(output.parse({ ok: true, changed: true })).toEqual({ ok: true, changed: true });
  expect(output.parse({ ok: true, changed: false })).toEqual({ ok: true, changed: false });
  for (const errorCode of [
    "unsupported-channel", "channel-not-found", "invalid-account", "account-not-found",
    "not-configured", "invalid-config", "last-enabled-channel", "last-enabled-account", "write-failed",
  ]) {
    expect(output.parse({ ok: false, errorCode })).toEqual({ ok: false, errorCode });
  }
  expect(() => output.parse({ ok: false, errorCode: "bogus-code" })).toThrow();
  expect(() => output.parse({ ok: true, changed: true, message: SECRET })).toThrow();
  expect(() => output.parse({ ok: false, errorCode: "invalid-config", message: SECRET })).toThrow();
  expect(() => output.parse({ ok: true })).toThrow();
  expect(JSON.stringify(output.parse({ ok: false, errorCode: "invalid-config" }))).not.toContain(SECRET);
});

// ---------------------------------------------------------------------------
// Capability-shaped mounting on a booted kernel.
// ---------------------------------------------------------------------------

test("booted kernel without channelSetEnabled does not register set_enabled", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "xacpx-im051-bare-"));
  tempDirs.push(root);
  const kernel = await bootXacpxKernel({
    dbPath: path.join(root, "xacpx.sqlite"),
    stateDir: root,
    instanceId: "inst-a",
    workspaces: [{ name: "ws", cwd: root }],
    officialPlugins: "minimal",
    channelStatus: () => ({ generatedAt: 1, channels: [], channelErrors: {} }),
    channelSaveCredentials: async () => ({ ok: true as const, changed: true, channelCreated: false, accountCreated: false }),
  });
  try {
    await expect(kernel.rpc.dispatch("plugin.channel_status.set_enabled", {
      type: "discord", enabled: true,
    })).rejects.toThrow();
  } finally {
    await kernel.stop();
    removeTempHome(root);
  }
});

test("booted kernel with setEnabled registers it independently and rejects non-local before the host call", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "xacpx-im051-cap-"));
  tempDirs.push(root);
  const seen: unknown[] = [];
  const kernel = await bootXacpxKernel({
    dbPath: path.join(root, "xacpx.sqlite"),
    stateDir: root,
    instanceId: "inst-a",
    workspaces: [{ name: "ws", cwd: root }],
    officialPlugins: "minimal",
    channelStatus: () => ({ generatedAt: 1, channels: [], channelErrors: {} }),
    channelSetEnabled: async (request) => {
      seen.push(request);
      return { ok: true as const, changed: true };
    },
  });
  try {
    const ok = await kernel.rpc.dispatch("plugin.channel_status.set_enabled", {
      instanceId: "inst-a", type: "discord", enabled: true,
    }) as { ok: boolean };
    expect(ok).toEqual({ ok: true, changed: true });
    expect(seen).toEqual([{ type: "discord", enabled: true }]);
    const named = await kernel.rpc.dispatch("plugin.channel_status.set_enabled", {
      type: "feishu", accountId: "acct-1", enabled: false,
    }) as { ok: boolean };
    expect(named).toEqual({ ok: true, changed: true });
    expect(seen[1]).toEqual({ type: "feishu", accountId: "acct-1", enabled: false });
    // Non-local instanceId is rejected before the host service runs.
    await expect(kernel.rpc.dispatch("plugin.channel_status.set_enabled", {
      instanceId: "inst-other", type: "discord", enabled: true,
    })).rejects.toThrow();
    expect(seen).toHaveLength(2);
  } finally {
    await kernel.stop();
    removeTempHome(root);
  }
});

// ---------------------------------------------------------------------------
// Same-runtime full loop through buildApp's real wiring:
// save_credentials (disabled) -> list disabled+configured -> verify disabled
// -> set_enabled(true) -> list enabled+configured -> verify probes.
// ---------------------------------------------------------------------------

test("buildApp wiring: save -> set_enabled -> list/verify observe the toggle without restart", async () => {
  const { configPath, app, rpc, readRaw, discord } = await makeApp({ channels: [] });
  try {
    const saved = await rpc("plugin.channel_status.save_credentials", {
      instanceId: "local", type: "discord", credentials: { token: SECRET },
    });
    expect(saved).toMatchObject({ ok: true, data: { ok: true, changed: true, channelCreated: true } });
    expect(JSON.stringify(saved)).not.toContain(SECRET);
    let raw = await readRaw();
    expect(raw.channels.find((c: any) => c.type === "discord").enabled).toBe(false);
    expect(raw.channels.find((c: any) => c.type === "discord").options.accounts.default.enabled).toBe(false);

    const rowOf = (list: any) => (list.data.channels as Array<Record<string, any>>)
      .find((r) => r.type === "discord" && r.accountId === "default");
    const list1 = await rpc("plugin.channel_status.list", { instanceId: "local" });
    const row1 = rowOf(list1);
    expect(row1?.enabled).toBe(false);
    expect(row1?.configured).toBe(true);
    expect(JSON.stringify(list1)).not.toContain(SECRET);

    const disabledVerify = await rpc("plugin.channel_status.verify", {
      instanceId: "local", type: "discord", accountId: "default",
    });
    expect(disabledVerify).toMatchObject({ ok: true, data: { outcome: "disabled" } });
    expect(discord.verifyCalls).toHaveLength(0);

    // Non-local set_enabled is rejected at the handler boundary; no write.
    const beforeForeign = await readFileP(configPath, "utf8");
    const foreign = await rpc("plugin.channel_status.set_enabled", {
      instanceId: "some-other-machine", type: "discord", enabled: true,
    });
    expect((foreign as any).ok).toBe(false);
    expect(await readFileP(configPath, "utf8")).toBe(beforeForeign);

    // Channel-level enable is refused while every account is disabled:
    // the Discord runtime parser requires at least one enabled+configured
    // account, so IM-039's pre-enable validation honestly reports
    // invalid-config and persists nothing. Enable the account first.
    const beforeChannelEnable = await readFileP(configPath, "utf8");
    const premature = await rpc("plugin.channel_status.set_enabled", {
      instanceId: "local", type: "discord", enabled: true,
    });
    expect(premature).toMatchObject({ ok: true, data: { ok: false, errorCode: "invalid-config" } });
    expect(await readFileP(configPath, "utf8")).toBe(beforeChannelEnable);

    // Account-level enable flips the account flag.
    const accountEnabled = await rpc("plugin.channel_status.set_enabled", {
      instanceId: "local", type: "discord", accountId: "default", enabled: true,
    });
    expect(accountEnabled).toMatchObject({ ok: true, data: { ok: true, changed: true } });
    expect(JSON.stringify(accountEnabled)).not.toContain(SECRET);
    raw = await readRaw();
    expect(raw.channels.find((c: any) => c.type === "discord").options.accounts.default.enabled).toBe(true);
    expect(raw.channels.find((c: any) => c.type === "discord").enabled).toBe(false);

    const list2 = await rpc("plugin.channel_status.list", { instanceId: "local" });
    const row2 = rowOf(list2);
    expect(row2?.enabled).toBe(false);
    expect(row2?.configured).toBe(true);

    // With an enabled+configured account in place, the channel-level
    // enable now passes validation and flips the channel switch on.
    const enabled = await rpc("plugin.channel_status.set_enabled", {
      instanceId: "local", type: "discord", enabled: true,
    });
    expect(enabled).toMatchObject({ ok: true, data: { ok: true, changed: true } });
    raw = await readRaw();
    const entry = raw.channels.find((c: any) => c.type === "discord");
    expect(entry.enabled).toBe(true);
    expect(entry.options.accounts.default.enabled).toBe(true);

    const list3 = await rpc("plugin.channel_status.list", { instanceId: "local" });
    const row3 = rowOf(list3);
    expect(row3?.enabled).toBe(true);
    expect(row3?.configured).toBe(true);

    const afterVerify = await rpc("plugin.channel_status.verify", {
      instanceId: "local", type: "discord", accountId: "default",
    });
    expect(afterVerify).toMatchObject({ ok: true, data: { outcome: "verified", accountId: "default" } });
    expect(discord.verifyCalls).toEqual([{ accountId: "default" }]);

    // Idempotent repeat reports changed:false and writes nothing.
    const beforeRepeat = await readFileP(configPath, "utf8");
    const repeat = await rpc("plugin.channel_status.set_enabled", {
      instanceId: "local", type: "discord", accountId: "default", enabled: true,
    });
    expect(repeat).toMatchObject({ ok: true, data: { ok: true, changed: false } });
    expect(await readFileP(configPath, "utf8")).toBe(beforeRepeat);

    // web/relay reject as unsupported through the RPC; nothing persists.
    for (const type of ["web", "relay"]) {
      const rejected = await rpc("plugin.channel_status.set_enabled", {
        instanceId: "local", type, enabled: true,
      });
      expect(rejected).toMatchObject({ ok: true, data: { ok: false, errorCode: "unsupported-channel" } });
    }
    expect(await readFileP(configPath, "utf8")).toBe(beforeRepeat);
  } finally {
    await app.dispose();
  }
});

// ---------------------------------------------------------------------------
// Lifecycle guards through the RPC: last-enabled refusals, not-configured /
// invalid-config enable validation, weixin pairing semantics.
// ---------------------------------------------------------------------------

test("buildApp wiring: last-enabled guards and not-configured/invalid-config refuse without writing", async () => {
  const { configPath, app, rpc, readRaw } = await makeApp({
    channels: [
      {
        id: "feishu", type: "feishu", enabled: true,
        options: {
          defaultAccount: "main",
          accounts: {
            main: { appId: "cli_main", appSecret: FEISHU_SECRET, enabled: true },
            ops: { appId: "cli_ops", appSecret: "fake-ops-secret-999", enabled: false },
            broken: "not-an-object",
          },
        },
      },
      { id: "discord", type: "discord", enabled: false, options: {} },
    ],
  });
  try {
    const before = await readFileP(configPath, "utf8");
    // Sole enabled channel cannot be disabled at channel level.
    const lastChannel = await rpc("plugin.channel_status.set_enabled", {
      instanceId: "local", type: "feishu", enabled: false,
    });
    expect(lastChannel).toMatchObject({ ok: true, data: { ok: false, errorCode: "last-enabled-channel" } });
    // Sole enabled account cannot be disabled; malformed sibling -> invalid-config.
    const brokenAccount = await rpc("plugin.channel_status.set_enabled", {
      instanceId: "local", type: "feishu", accountId: "main", enabled: false,
    });
    expect(brokenAccount).toMatchObject({ ok: true, data: { ok: false, errorCode: "invalid-config" } });
    // Enabling an unconfigured channel is refused.
    const unconfigured = await rpc("plugin.channel_status.set_enabled", {
      instanceId: "local", type: "discord", enabled: true,
    });
    expect(unconfigured).toMatchObject({ ok: true, data: { ok: false, errorCode: "not-configured" } });
    // Unknown account / unknown channel surface their codes.
    const ghostAccount = await rpc("plugin.channel_status.set_enabled", {
      instanceId: "local", type: "feishu", accountId: "ghost", enabled: true,
    });
    expect(ghostAccount).toMatchObject({ ok: true, data: { ok: false, errorCode: "account-not-found" } });
    const ghostChannel = await rpc("plugin.channel_status.set_enabled", {
      instanceId: "local", type: "yuanbao", enabled: true,
    });
    expect(ghostChannel).toMatchObject({ ok: true, data: { ok: false, errorCode: "channel-not-found" } });
    expect(await readFileP(configPath, "utf8")).toBe(before);
    expect(JSON.stringify([lastChannel, brokenAccount, unconfigured, ghostAccount, ghostChannel])).not.toContain(FEISHU_SECRET);

    // Clean the malformed sibling through the same store, then the
    // last-enabled-account guard is observable directly.
    const raw = await readRaw();
    const store = new ConfigStore(configPath);
    const feishu = raw.channels.find((c: any) => c.type === "feishu");
    delete feishu.options.accounts.broken;
    await store.setRawValue(["channels"], raw.channels);
    const beforeGuard = await readFileP(configPath, "utf8");
    const lastAccount = await rpc("plugin.channel_status.set_enabled", {
      instanceId: "local", type: "feishu", accountId: "main", enabled: false,
    });
    expect(lastAccount).toMatchObject({ ok: true, data: { ok: false, errorCode: "last-enabled-account" } });
    expect(await readFileP(configPath, "utf8")).toBe(beforeGuard);
  } finally {
    await app.dispose();
  }
});

// Weixin pairing state lives in OPENCLAW_STATE_DIR, which
// channel-status.test.ts also sets in-process — under a parallel batch
// the two race (IM-012 lesson). The pairing proof therefore runs in a
// fresh child process driving the same lifecycle service the RPC
// delegates to; this parent only orchestrates and asserts.
test("weixin enable requires pairing; disable keeps account files untouched (child-process isolated)", async () => {
  const wxRoot = await mkdtemp(path.join(tmpdir(), "xacpx-im051-wx-"));
  tempDirs.push(wxRoot);
  const childScript = path.join(path.dirname(new URL(import.meta.url).pathname.replace(/^\/(.:)/, "$1")), "channel-set-enabled-weixin-child.ts");
  const proc = Bun.spawn({
    cmd: [process.execPath, childScript],
    cwd: path.resolve(path.dirname(childScript), "../../.."),
    stdout: "pipe",
    stderr: "pipe",
    env: { ...process.env, OPENCLAW_STATE_DIR: wxRoot },
  });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  if (exitCode !== 0) throw new Error(`weixin child exited ${exitCode}\nSTDOUT:\n${stdout}\nSTDERR:\n${stderr}`);
  const line = stdout.split("\n").find((entry) => entry.startsWith("PROBE_RESULT="));
  if (!line) throw new Error(`weixin child emitted no result\nSTDOUT:\n${stdout}\nSTDERR:\n${stderr}`);
  const result = JSON.parse(line.slice("PROBE_RESULT=".length)) as {
    refused: unknown;
    unchangedAfterRefusal: boolean;
    enabled: unknown;
    disabled: unknown;
    mainFileHasToken: boolean;
    indexHasMain: boolean;
  };
  expect(result.refused).toEqual({ ok: false, errorCode: "not-configured" });
  expect(result.unchangedAfterRefusal).toBe(true);
  expect(result.enabled).toEqual({ ok: true, changed: true });
  expect(result.disabled).toEqual({ ok: true, changed: true });
  expect(result.mainFileHasToken).toBe(true);
  expect(result.indexHasMain).toBe(true);
  expect(JSON.stringify(result)).not.toContain("wx-SECRET-should-never-leak");
});

// ---------------------------------------------------------------------------
// V12: Hub + local transport zero-secret guard for set_enabled failures.
// ---------------------------------------------------------------------------

test("V12: set_enabled carries no secret into Hub/local responses or captured logs", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "xacpx-im051-v12-"));
  tempDirs.push(dir);
  const configPath = path.join(dir, "config.json");
  await writeFileP(configPath, JSON.stringify({
    transport: { type: "acpx-bridge" },
    agents: { codex: { driver: "codex" } },
    workspaces: { backend: { cwd: dir } },
    channels: [
      {
        id: "discord", type: "discord", enabled: true,
        options: { token: V12_SENTINEL, defaultAccount: "main", accounts: { main: { token: V12_SENTINEL, enabled: true } } },
      },
    ],
  }));
  const store = new ConfigStore(configPath);
  const kernel = await bootXacpxKernel({
    dbPath: path.join(dir, "xacpx.sqlite"),
    stateDir: dir,
    instanceId: "inst-v12",
    workspaces: [{ name: "ws", cwd: dir }],
    officialPlugins: "minimal",
    channelStatus: () => ({ generatedAt: 1, channels: [], channelErrors: {} }),
    channelSetEnabled: (request) => setChannelLifecycle(store, request),
  });
  const gatewayRpc = createRpcGateway({ rpc: kernel.rpc });

  const captured: string[] = [];
  const record = (...args: unknown[]) => {
    captured.push(args.map((a) => (typeof a === "string" ? a : JSON.stringify(a) ?? String(a))).join(" "));
  };
  const captureLogger = { debug: record, info: record, warn: record, error: record };
  const consoleMethods = ["log", "info", "warn", "error", "debug"] as const;
  const originals = new Map<string, unknown>();
  for (const method of consoleMethods) {
    originals.set(method, console[method]);
    console[method] = record as never;
  }

  const responseTexts: string[] = [];
  let localServer: Awaited<ReturnType<typeof startLocalWebServer>> | undefined;
  try {
    const db = await createSqlDriver(":memory:");
    initSchema(db);
    const accounts = new AccountStore(db);
    const instances = new InstanceStore(db);
    const admin = accounts.createAccount("admin");
    const { token: loginToken } = accounts.createLoginToken(admin.id, "test");
    const gateway = {
      isOnline: () => true,
      disconnect: () => {},
      sendRequest: async (_instanceId: string, _type: string, payload: unknown) =>
        await gatewayRpc.handle(payload),
    };
    const hub = createApp({ accounts, instances, gateway: gateway as never, logger: captureLogger as never });
    const loginRes = await hub.request("/api/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token: loginToken }),
    });
    const cookie = loginRes.headers.get("set-cookie")?.split(";")[0] ?? "";
    responseTexts.push(await loginRes.text());
    const pairRes = await hub.request("/api/instances/pairing-token", {
      method: "POST",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ name: "v12-pc" }),
    });
    const { token: pairToken } = (await pairRes.json()) as { token: string };
    const instanceId = instances.redeemPairingToken(pairToken)!.instanceId;

    const hubPost = async (name: string, input: unknown) => {
      const response = await hub.request(`/api/instances/${instanceId}/rpc`, {
        method: "POST",
        headers: { cookie, "content-type": "application/json" },
        body: JSON.stringify({ name, input }),
      });
      const text = await response.text();
      responseTexts.push(text);
      return { status: response.status, text };
    };
    const NAME = "plugin.channel_status.set_enabled";
    const hubDisable = await hubPost(NAME, { type: "discord", accountId: "main", enabled: false });
    expect(JSON.parse(hubDisable.text)).toMatchObject({ ok: true, data: { ok: false, errorCode: "last-enabled-account" } });
    const hubGhost = await hubPost(NAME, { type: "discord", accountId: "ghost", enabled: true });
    expect(JSON.parse(hubGhost.text)).toMatchObject({ ok: true, data: { ok: false, errorCode: "account-not-found" } });
    const hubForeign = await hubPost(NAME, { instanceId: "inst-other", type: "discord", enabled: false });
    expect(JSON.parse(hubForeign.text).ok).toBe(false);
    const hubSchema = await hubPost(NAME, { type: "discord", enabled: "yes", token: V12_SENTINEL });
    expect(JSON.parse(hubSchema.text).ok).toBe(false);
    const hubIdempotent = await hubPost(NAME, { type: "discord", enabled: true });
    expect(JSON.parse(hubIdempotent.text)).toMatchObject({ ok: true, data: { ok: true, changed: false } });

    // --- Local transport: POST /api/rpc on the real local web server ---
    localServer = await startLocalWebServer({
      config: { host: "127.0.0.1", port: 0, terminal: { enabled: false } },
      port: 0,
      control: {
        events: { subscribe: () => () => undefined },
        sessions: { list: async () => [] },
        prompt: async () => ({ accepted: true }),
      } as never,
      rpcGateway: gatewayRpc,
    });
    const localPost = async (input: unknown) => {
      const response = await fetch(`http://127.0.0.1:${localServer!.port}/api/rpc`, {
        method: "POST",
        headers: { "content-type": "application/json", host: `127.0.0.1:${localServer!.port}` },
        body: JSON.stringify({ name: NAME, input }),
      });
      const text = await response.text();
      responseTexts.push(text);
      return { status: response.status, text };
    };
    const localGhost = await localPost({ instanceId: "inst-v12", type: "discord", accountId: "ghost", enabled: true });
    expect(JSON.parse(localGhost.text)).toMatchObject({ ok: true, data: { ok: false, errorCode: "account-not-found" } });
    const localForeign = await localPost({ instanceId: "inst-other", type: "discord", enabled: false });
    expect(JSON.parse(localForeign.text).ok).toBe(false);

    const everything = [...responseTexts, ...captured].join("\n");
    expect(everything).not.toContain(V12_SENTINEL);
    expect(captured.join("\n")).not.toContain(V12_SENTINEL);
    // Sanity: the sentinel really is on the isolated disk config.
    expect(await readFileP(configPath, "utf8")).toContain(V12_SENTINEL);
  } finally {
    for (const method of consoleMethods) console[method] = originals.get(method) as never;
    await localServer?.close();
    await kernel.stop();
    removeTempHome(dir);
  }
});
