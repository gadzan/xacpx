import { afterAll, beforeAll, expect, test } from "bun:test";
import { rmSync } from "node:fs";
import { mkdtemp, readFile as readFileP, writeFile as writeFileP } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import {
  CORE_RPC_NAMES,
  channelStatusSaveCredentialsRpc,
} from "@ganglion/xacpx-relay-protocol";
import { createRpcGateway } from "@ganglion/xacpx-control-bridge";

import { buildApp } from "../../../src/main";
import { bootXacpxKernel } from "../../../src/kernel/bootstrap";
import { ConfigStore } from "../../../src/config/config-store";
import { saveChannelAccountCredentials } from "../../../src/channels/channel-credential-save";
import { verifyChannelAccount } from "../../../src/channels/channel-verify";
import { hasChannelFactory } from "../../../src/channels/create-channel";
import { hasChannelCliProvider } from "../../../src/channels/cli/registry";
import { registerChannelPlugin, unregisterChannelPlugin } from "../../../src/channels/plugin";
import type { MessageChannelRuntime } from "../../../src/channels/types";
import feishuPlugin from "../../../packages/channel-feishu/src/index";
import discordPlugin from "../../../packages/channel-discord/src/index";
import yuanbaoPlugin from "../../../packages/channel-yuanbao/src/index";
import { createSqlDriver, initSchema } from "../../../packages/relay/src/db";
import { AccountStore } from "../../../packages/relay/src/stores/accounts";
import { InstanceStore } from "../../../packages/relay/src/stores/instances";
import { createApp } from "../../../packages/relay/src/http/app";
import { startLocalWebServer } from "../../../packages/channel-web/src/server";

const SECRET = "im043-secret-sentinel-9c51e7a3";
const SECRET2 = "im043-secret-sentinel-second-51e7a3";
const V12_SENTINEL = "IM043V12SENTINEL7f3a9c51e";

const registeredHere: string[] = [];
const tempDirs: string[] = [];

beforeAll(() => {
  for (const plugin of [feishuPlugin, discordPlugin, yuanbaoPlugin]) {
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

// ---------------------------------------------------------------------------
// Protocol contract (IM-043): plugin namespace, strict bounds, no echo.
// ---------------------------------------------------------------------------

test("protocol: save_credentials identity, 59 core RPCs untouched, strict input bounds", () => {
  expect(channelStatusSaveCredentialsRpc.name).toBe("plugin.channel_status.save_credentials");
  expect(channelStatusSaveCredentialsRpc.domain).toBe("channel-status");
  expect(CORE_RPC_NAMES.length).toBe(59);
  expect(CORE_RPC_NAMES).not.toContain("plugin.channel_status.save_credentials");

  const input = channelStatusSaveCredentialsRpc.input;
  expect(input.parse({ type: "discord", credentials: { token: "x", other: null } })).toEqual({
    type: "discord",
    credentials: { token: "x", other: null },
  });
  expect(input.parse({ instanceId: "inst-a", type: "feishu", accountId: "acct-1", credentials: {} })).toEqual({
    instanceId: "inst-a", type: "feishu", accountId: "acct-1", credentials: {},
  });
  // Overlong type / accountId, overlong value, non-string value, too many
  // entries, overlong or empty key, unknown top-level field, bad shapes.
  expect(() => input.parse({ type: "t".repeat(101), credentials: {} })).toThrow();
  expect(() => input.parse({ type: "discord", accountId: "a".repeat(201), credentials: {} })).toThrow();
  expect(() => input.parse({ type: "discord", credentials: { token: "v".repeat(4097) } })).toThrow();
  expect(() => input.parse({ type: "discord", credentials: { token: 42 } })).toThrow();
  expect(() => input.parse({
    type: "discord",
    credentials: Object.fromEntries(Array.from({ length: 33 }, (_, i) => [`k${i}`, "v"])),
  })).toThrow();
  expect(() => input.parse({ type: "discord", credentials: { ["k".repeat(101)]: "v" } })).toThrow();
  expect(() => input.parse({ type: "discord", credentials: { "": "v" } })).toThrow();
  expect(() => input.parse({ type: "discord", credentials: { token: SECRET }, extra: SECRET })).toThrow();
  expect(() => input.parse({ type: "discord", credentials: [] })).toThrow();
  expect(() => input.parse({ type: "discord" })).toThrow();
  expect(() => input.parse({ credentials: {} })).toThrow();
  // Exactly at the bounds is accepted.
  expect(input.parse({ type: "t".repeat(100), credentials: { token: "v".repeat(4096) } }).type).toHaveLength(100);
  expect(input.parse({
    type: "discord",
    credentials: Object.fromEntries(Array.from({ length: 32 }, (_, i) => [`k${i}`, "v"])),
  })).toBeDefined();
});

test("protocol: output schema admits only the two result shapes and echoes no secret", () => {
  const output = channelStatusSaveCredentialsRpc.output;
  expect(output.parse({ ok: true, changed: true, channelCreated: false, accountCreated: true })).toEqual({
    ok: true, changed: true, channelCreated: false, accountCreated: true,
  });
  for (const errorCode of ["unsupported-channel", "invalid-account", "invalid-credentials", "invalid-config", "write-failed"]) {
    expect(output.parse({ ok: false, errorCode })).toEqual({ ok: false, errorCode });
  }
  expect(() => output.parse({ ok: false, errorCode: "bogus-code" })).toThrow();
  expect(() => output.parse({ ok: true, changed: true, channelCreated: false, accountCreated: false, message: SECRET })).toThrow();
  expect(() => output.parse({ ok: false, errorCode: "invalid-config", message: SECRET })).toThrow();
  expect(() => output.parse({ ok: true, changed: true })).toThrow();
  expect(JSON.stringify(output.parse({ ok: false, errorCode: "invalid-credentials" }))).not.toContain(SECRET);
});

// ---------------------------------------------------------------------------
// Capability-shaped mounting on a booted kernel.
// ---------------------------------------------------------------------------

test("booted kernel without channelSaveCredentials does not register save_credentials", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "xacpx-im043-bare-"));
  tempDirs.push(root);
  const kernel = await bootXacpxKernel({
    dbPath: path.join(root, "xacpx.sqlite"),
    stateDir: root,
    instanceId: "inst-a",
    workspaces: [{ name: "ws", cwd: root }],
    officialPlugins: "minimal",
    channelStatus: () => ({ generatedAt: 1, channels: [], channelErrors: {} }),
    channelVerify: async () => ({ type: "discord", accountId: null, outcome: "unsupported" }),
  });
  try {
    await expect(kernel.rpc.dispatch("plugin.channel_status.save_credentials", {
      type: "discord", credentials: { token: SECRET },
    })).rejects.toThrow();
  } finally {
    await kernel.stop();
    removeTempHome(root);
  }
});

test("booted kernel with saveCredentials registers it independently and rejects non-local before the host call", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "xacpx-im043-cap-"));
  tempDirs.push(root);
  const seen: unknown[] = [];
  const kernel = await bootXacpxKernel({
    dbPath: path.join(root, "xacpx.sqlite"),
    stateDir: root,
    instanceId: "inst-a",
    workspaces: [{ name: "ws", cwd: root }],
    officialPlugins: "minimal",
    channelStatus: () => ({ generatedAt: 1, channels: [], channelErrors: {} }),
    channelSaveCredentials: async (request) => {
      seen.push(request);
      return { ok: true as const, changed: true, channelCreated: false, accountCreated: false };
    },
  });
  try {
    const ok = await kernel.rpc.dispatch("plugin.channel_status.save_credentials", {
      instanceId: "inst-a", type: "discord", credentials: { token: SECRET },
    }) as { ok: boolean };
    expect(ok).toEqual({ ok: true, changed: true, channelCreated: false, accountCreated: false });
    expect(seen).toEqual([{ type: "discord", credentials: { token: SECRET } }]);
    expect(JSON.stringify(ok)).not.toContain(SECRET);
    // Non-local instanceId is rejected before the host service runs.
    await expect(kernel.rpc.dispatch("plugin.channel_status.save_credentials", {
      instanceId: "inst-other", type: "discord", credentials: { token: SECRET },
    })).rejects.toThrow();
    expect(seen).toHaveLength(1);
  } finally {
    await kernel.stop();
    removeTempHome(root);
  }
});

// ---------------------------------------------------------------------------
// Same-runtime integration through buildApp's real wiring: save -> list/verify
// immediately observe the new credentials; empty keeps old; validation
// failures persist nothing; weixin/web/relay are rejected.
// ---------------------------------------------------------------------------

test("buildApp wiring: save_credentials is immediately visible to list and verify without restart", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "xacpx-im043-app-"));
  tempDirs.push(dir);
  const configPath = path.join(dir, "config.json");
  const statePath = path.join(dir, "state.json");
  await writeFileP(configPath, JSON.stringify({
    transport: { type: "acpx-bridge" },
    agents: { codex: { driver: "codex" } },
    workspaces: { backend: { cwd: dir } },
    channels: [
      {
        id: "feishu", type: "feishu", enabled: true,
        options: { appId: "cli_old_app", appSecret: "old-secret-value", domain: "feishu" },
      },
    ],
  }));
  const discord = fakeDiscordRuntime();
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
  try {
    // Before any save: verify reports not_configured (no discord channel yet).
    const beforeVerify = await rpc("plugin.channel_status.verify", { instanceId: "local", type: "discord" });
    expect(beforeVerify).toMatchObject({ ok: true, data: { outcome: "not_configured" } });
    expect(discord.verifyCalls).toHaveLength(0);

    // Save a brand-new discord channel: created disabled, immediate visibility.
    const saved = await rpc("plugin.channel_status.save_credentials", {
      instanceId: "local", type: "discord", credentials: { token: SECRET },
    });
    expect(saved).toMatchObject({ ok: true, data: { ok: true, changed: true, channelCreated: true } });
    expect(JSON.stringify(saved)).not.toContain(SECRET);
    let raw = await readRaw();
    const discordEntry = raw.channels.find((c: any) => c.type === "discord");
    expect(discordEntry.enabled).toBe(false);
    expect(JSON.stringify(discordEntry)).toContain(SECRET);

    const list = await rpc("plugin.channel_status.list", { instanceId: "local" });
    expect(list.ok).toBe(true);
    const rows = (list as any).data.channels as Array<Record<string, any>>;
    const discordRow = rows.find((r) => r.type === "discord");
    expect(discordRow?.configured).toBe(true);
    expect(JSON.stringify(list)).not.toContain(SECRET);

    // The new channel lands disabled (and IM-030 stores it with an empty
    // accounts map, which reads back as the single null account), so verify
    // honestly reports `not_configured` without probing — saving never
    // auto-enables and never verifies.
    const disabledVerify = await rpc("plugin.channel_status.verify", { instanceId: "local", type: "discord" });
    expect(disabledVerify).toMatchObject({ ok: true, data: { outcome: "not_configured" } });
    expect(discord.verifyCalls).toHaveLength(0);
    // A later explicit enable (the user's own act, here via the same
    // ConfigStore) is picked up by verify in the same runtime: the saved
    // account exists ("default") but is itself disabled until enabled, so
    // a named verify still refuses to probe; once enabled it verifies
    // against the saved credentials.
    const disabledAccountVerify = await rpc("plugin.channel_status.verify", {
      instanceId: "local", type: "discord", accountId: "default",
    });
    expect(disabledAccountVerify).toMatchObject({ ok: true, data: { outcome: "disabled" } });
    expect(discord.verifyCalls).toHaveLength(0);
    const store = new ConfigStore(configPath);
    await store.setRawValue(["channels"], [
      ...raw.channels.map((c: any) => c.type === "discord"
        ? { ...c, enabled: true, options: { ...c.options, accounts: { default: { ...c.options.accounts.default, enabled: true } } } }
        : c),
    ]);
    const afterVerify = await rpc("plugin.channel_status.verify", {
      instanceId: "local", type: "discord", accountId: "default",
    });
    expect(afterVerify).toMatchObject({ ok: true, data: { outcome: "verified", accountId: "default" } });
    expect(discord.verifyCalls).toEqual([{ accountId: "default" }]);

    // Empty value keeps the old secret; existing enabled flag is preserved.
    const feishuSave = await rpc("plugin.channel_status.save_credentials", {
      instanceId: "local", type: "feishu",
      credentials: { appId: "", appSecret: SECRET2 },
    });
    expect(feishuSave).toMatchObject({ ok: true, data: { ok: true, changed: true, channelCreated: false } });
    expect(JSON.stringify(feishuSave)).not.toContain(SECRET2);
    raw = await readRaw();
    const feishuEntry = raw.channels.find((c: any) => c.type === "feishu");
    expect(feishuEntry.options.appId).toBe("cli_old_app");
    expect(feishuEntry.options.appSecret).toBe(SECRET2);
    expect(feishuEntry.enabled).toBe(true);

    // Validation failure persists nothing (file byte-identical).
    const beforeText = await readFileP(configPath, "utf8");
    const invalid = await rpc("plugin.channel_status.save_credentials", {
      instanceId: "local", type: "discord", credentials: { bogusField: SECRET },
    });
    expect(invalid).toMatchObject({ ok: true, data: { ok: false, errorCode: "invalid-credentials" } });
    expect(JSON.stringify(invalid)).not.toContain(SECRET);
    expect(await readFileP(configPath, "utf8")).toBe(beforeText);

    // Login-based / boundary channels are rejected by the save service.
    for (const type of ["weixin", "web", "relay"]) {
      const rejected = await rpc("plugin.channel_status.save_credentials", {
        instanceId: "local", type, credentials: { token: SECRET },
      });
      expect(rejected).toMatchObject({ ok: true, data: { ok: false, errorCode: "unsupported-channel" } });
      expect(JSON.stringify(rejected)).not.toContain(SECRET);
    }
    expect(await readFileP(configPath, "utf8")).toBe(beforeText);

    // Non-local write is rejected at the handler boundary; nothing persists.
    const foreign = await rpc("plugin.channel_status.save_credentials", {
      instanceId: "some-other-machine", type: "discord", credentials: { token: SECRET },
    });
    expect((foreign as any).ok).toBe(false);
    expect(JSON.stringify(foreign)).not.toContain(SECRET);
    expect(await readFileP(configPath, "utf8")).toBe(beforeText);
  } finally {
    await app.dispose();
    removeTempHome(dir);
  }
});

// ---------------------------------------------------------------------------
// V12: Hub + local transport zero-secret guard. Every response body and
// every captured log/console line across success and failure paths must
// contain zero occurrences of the injected sentinel.
// ---------------------------------------------------------------------------

test("V12: save_credentials sentinel never appears in Hub/local responses or captured logs", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "xacpx-im043-v12-"));
  tempDirs.push(dir);
  const configPath = path.join(dir, "config.json");
  await writeFileP(configPath, JSON.stringify({
    transport: { type: "acpx-bridge" },
    agents: { codex: { driver: "codex" } },
    workspaces: { backend: { cwd: dir } },
    channels: [],
  }));
  const store = new ConfigStore(configPath);
  const kernel = await bootXacpxKernel({
    dbPath: path.join(dir, "xacpx.sqlite"),
    stateDir: dir,
    instanceId: "inst-v12",
    workspaces: [{ name: "ws", cwd: dir }],
    officialPlugins: "minimal",
    channelStatus: () => ({ generatedAt: 1, channels: [], channelErrors: {} }),
    channelSaveCredentials: (request) => saveChannelAccountCredentials(store, request),
  });
  const gatewayRpc = createRpcGateway({ rpc: kernel.rpc });

  const captured: string[] = [];
  const record = (...args: unknown[]) => {
    captured.push(args.map((a) => (typeof a === "string" ? a : JSON.stringify(a) ?? String(a))).join(" "));
  };
  const captureLogger = {
    debug: record, info: record, warn: record, error: record,
  };
  const consoleMethods = ["log", "info", "warn", "error", "debug"] as const;
  const originals = new Map<string, unknown>();
  for (const method of consoleMethods) {
    originals.set(method, console[method]);
    console[method] = record as never;
  }

  const responseTexts: string[] = [];
  let localServer: Awaited<ReturnType<typeof startLocalWebServer>> | undefined;
  try {
    // --- Real Hub route: POST /api/instances/:id/rpc -> gateway forwarding ---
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

    const hubPost = async (input: unknown) => {
      const response = await hub.request(`/api/instances/${instanceId}/rpc`, {
        method: "POST",
        headers: { cookie, "content-type": "application/json" },
        body: JSON.stringify({ name: "plugin.channel_status.save_credentials", input }),
      });
      const text = await response.text();
      responseTexts.push(text);
      return { status: response.status, text };
    };
    const hubOk = await hubPost({ type: "discord", credentials: { token: V12_SENTINEL } });
    expect(hubOk.status).toBe(200);
    expect(JSON.parse(hubOk.text)).toMatchObject({ ok: true, data: { ok: true, changed: true } });
    const hubInvalid = await hubPost({ type: "discord", credentials: { bogus: V12_SENTINEL } });
    expect(JSON.parse(hubInvalid.text)).toMatchObject({ ok: true, data: { ok: false, errorCode: "invalid-credentials" } });
    const hubForeign = await hubPost({ instanceId: "inst-other", type: "discord", credentials: { token: V12_SENTINEL } });
    expect(JSON.parse(hubForeign.text).ok).toBe(false);
    const hubSchema = await hubPost({ type: "discord", credentials: { token: V12_SENTINEL }, token: V12_SENTINEL });
    expect(JSON.parse(hubSchema.text).ok).toBe(false);
    const hubWeixin = await hubPost({ type: "weixin", credentials: { token: V12_SENTINEL } });
    expect(JSON.parse(hubWeixin.text)).toMatchObject({ ok: true, data: { ok: false, errorCode: "unsupported-channel" } });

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
        body: JSON.stringify({ name: "plugin.channel_status.save_credentials", input }),
      });
      const text = await response.text();
      responseTexts.push(text);
      return { status: response.status, text };
    };
    const localOk = await localPost({ instanceId: "inst-v12", type: "discord", credentials: { token: V12_SENTINEL } });
    expect(JSON.parse(localOk.text)).toMatchObject({ ok: true, data: { ok: true } });
    const localInvalid = await localPost({ instanceId: "inst-v12", type: "discord", credentials: { bogus: V12_SENTINEL } });
    expect(JSON.parse(localInvalid.text)).toMatchObject({ ok: true, data: { ok: false, errorCode: "invalid-credentials" } });
    const localForeign = await localPost({ instanceId: "inst-other", type: "discord", credentials: { token: V12_SENTINEL } });
    expect(JSON.parse(localForeign.text).ok).toBe(false);

    // The sentinel must appear zero times in every response and log line.
    const everything = [...responseTexts, ...captured].join("\n");
    expect(everything).not.toContain(V12_SENTINEL);
    expect(captured.join("\n")).not.toContain(V12_SENTINEL);
    // Sanity: the success writes really persisted the sentinel to the
    // isolated config file (the guard is about logs/responses, not disk).
    const raw = JSON.parse(await readFileP(configPath, "utf8"));
    expect(JSON.stringify(raw)).toContain(V12_SENTINEL);
  } finally {
    for (const method of consoleMethods) console[method] = originals.get(method) as never;
    await localServer?.close();
    await kernel.stop();
    removeTempHome(dir);
  }
});
