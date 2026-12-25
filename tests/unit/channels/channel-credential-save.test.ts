import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";

import { ConfigStore } from "../../../src/config/config-store";
import { loadConfig } from "../../../src/config/load-config";
import { saveChannelAccountCredentials } from "../../../src/channels/channel-credential-save";
import { hasChannelFactory } from "../../../src/channels/create-channel";
import { hasChannelCliProvider } from "../../../src/channels/cli/registry";
import { registerChannelPlugin, unregisterChannelPlugin } from "../../../src/channels/plugin";
import feishuPlugin from "../../../packages/channel-feishu/src/index";
import discordPlugin from "../../../packages/channel-discord/src/index";
import yuanbaoPlugin from "../../../packages/channel-yuanbao/src/index";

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
  await Promise.all(tempDirs.map((dir) => rm(dir, { recursive: true, force: true })));
});

function baseConfig(extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    transport: { type: "acpx-bridge" },
    agents: { codex: { driver: "codex" } },
    workspaces: { backend: { cwd: "/tmp/backend" } },
    ...extra,
  };
}

async function makeConfig(raw?: Record<string, unknown>): Promise<{ dir: string; path: string; store: ConfigStore }> {
  const dir = await mkdtemp(join(tmpdir(), "im030-credential-save-"));
  tempDirs.push(dir);
  const path = join(dir, "config.json");
  if (raw !== undefined) await writeFile(path, `${JSON.stringify(raw, null, 2)}\n`, { mode: 0o600 });
  return { dir, path, store: new ConfigStore(path) };
}

async function readRaw(path: string): Promise<Record<string, any>> {
  return JSON.parse(await readFile(path, "utf8")) as Record<string, any>;
}

test("legacy flat config: sparse save preserves unrelated fields and empty secrets keep old values", async () => {
  const raw = baseConfig({
    myCustomTopLevel: { anything: true },
    channels: [
      { id: "weixin", type: "weixin", enabled: true, options: { token: "fake-wx-token", custom: "keep" } },
      {
        id: "feishu",
        type: "feishu",
        enabled: true,
        options: {
          appId: "cli_old_app",
          appSecret: "fake-old-secret-001",
          domain: "feishu",
          requireMention: true,
          textMessageFormat: "text",
          dedupTtlMs: 1234,
          dedupMaxEntries: 99,
          myNote: "keep",
        },
      },
    ],
  });
  const { path, store } = await makeConfig(raw);

  const first = await saveChannelAccountCredentials(store, {
    type: "feishu",
    accountId: null,
    credentials: { appId: "", appSecret: "fake-new-secret-002", extraEmpty: undefined },
  });
  expect(first).toEqual({ ok: true, changed: true, channelCreated: false, accountCreated: false });
  expect(JSON.stringify(first)).not.toContain("fake-new-secret-002");

  let saved = await readRaw(path);
  expect(saved.myCustomTopLevel).toEqual({ anything: true });
  expect(saved.transport).toEqual({ type: "acpx-bridge" });
  expect(saved.agents).toEqual({ codex: { driver: "codex" } });
  expect(saved.workspaces).toEqual({ backend: { cwd: "/tmp/backend" } });
  expect(saved.channels[0]).toEqual(raw.channels[0]);
  expect(saved.channels[1]).toEqual({
    ...raw.channels[1],
    options: {
      ...raw.channels[1].options,
      appSecret: "fake-new-secret-002",
    },
  });
  const afterFirstText = await readFile(path, "utf8");

  const noop = await saveChannelAccountCredentials(store, {
    type: "feishu",
    credentials: { appSecret: "", appId: "   " },
  });
  expect(noop).toEqual({ ok: true, changed: false, channelCreated: false, accountCreated: false });
  expect(await readFile(path, "utf8")).toBe(afterFirstText);

  const missingSecret = await saveChannelAccountCredentials(store, {
    type: "feishu",
    accountId: "default",
    credentials: { appId: "cli_new_app" },
  });
  expect(missingSecret).toEqual({ ok: true, changed: true, channelCreated: false, accountCreated: false });
  saved = await readRaw(path);
  expect(saved.channels[1].options.appId).toBe("cli_new_app");
  expect(saved.channels[1].options.appSecret).toBe("fake-new-secret-002");
  expect(saved.channels[1].enabled).toBe(true);
  expect(Object.keys(saved.channels[1].options)).toEqual(Object.keys(raw.channels[1].options));
});

test("multi-account: saves one account without crossing, preserves switches/order and appends disabled", async () => {
  const raw = baseConfig({
    channels: [
      {
        id: "feishu",
        type: "feishu",
        enabled: false,
        options: {
          defaultAccount: "main",
          textMessageFormat: "text",
          dedupTtlMs: 111,
          accounts: {
            main: {
              appId: "app-main",
              appSecret: "fake-main-secret-101",
              enabled: true,
              domain: "feishu",
            },
            ops: {
              appId: "app-ops",
              appSecret: "fake-ops-secret-102",
              enabled: true,
              requireMention: false,
            },
          },
        },
      },
      { id: "weixin", type: "weixin", enabled: true, options: { token: "fake-wx-token" } },
    ],
  });
  const { path, store } = await makeConfig(raw);

  const updateOps = await saveChannelAccountCredentials(store, {
    type: "feishu",
    accountId: "ops",
    credentials: { appSecret: "fake-ops-secret-202" },
  });
  expect(updateOps).toEqual({ ok: true, changed: true, channelCreated: false, accountCreated: false });

  let saved = await readRaw(path);
  const feishu = saved.channels[0];
  expect(feishu.enabled).toBe(false);
  expect(feishu.options.defaultAccount).toBe("main");
  expect(feishu.options.textMessageFormat).toBe("text");
  expect(feishu.options.dedupTtlMs).toBe(111);
  expect(Object.keys(feishu.options.accounts)).toEqual(["main", "ops"]);
  expect(feishu.options.accounts.main).toEqual(raw.channels[0].options.accounts.main);
  expect(feishu.options.accounts.ops).toEqual({
    ...raw.channels[0].options.accounts.ops,
    appSecret: "fake-ops-secret-202",
  });
  expect(saved.channels[1]).toEqual(raw.channels[1]);

  const addSupport = await saveChannelAccountCredentials(store, {
    type: "feishu",
    accountId: "support",
    credentials: { appId: "app-support", appSecret: "fake-support-secret-103" },
  });
  expect(addSupport).toEqual({ ok: true, changed: true, channelCreated: false, accountCreated: true });

  saved = await readRaw(path);
  const accounts = saved.channels[0].options.accounts;
  expect(Object.keys(accounts)).toEqual(["main", "ops", "support"]);
  expect(accounts.main).toEqual(raw.channels[0].options.accounts.main);
  expect(accounts.ops.appSecret).toBe("fake-ops-secret-202");
  expect(accounts.support).toEqual({
    appId: "app-support",
    appSecret: "fake-support-secret-103",
    enabled: false,
  });
  expect(saved.channels[0].enabled).toBe(false);

  const beforeNoop = await readFile(path, "utf8");
  const noop = await saveChannelAccountCredentials(store, {
    type: "feishu",
    accountId: "support",
    credentials: { appSecret: "" },
  });
  expect(noop).toEqual({ ok: true, changed: false, channelCreated: false, accountCreated: false });
  expect(await readFile(path, "utf8")).toBe(beforeNoop);
});

test("new channels for feishu/discord/yuanbao are saved disabled with provider fields", async () => {
  const { path, store } = await makeConfig(
    baseConfig({
      myCustomTopLevel: { anything: true },
    }),
  );

  const feishu = await saveChannelAccountCredentials(store, {
    type: "feishu",
    accountId: "fs-main",
    credentials: { appId: "cli_new_app", appSecret: "fake-feishu-secret-301" },
  });
  const discord = await saveChannelAccountCredentials(store, {
    type: "discord",
    accountId: "dc-main",
    credentials: { token: "fake-discord-token-302", applicationId: "1234567890" },
  });
  const yuanbao = await saveChannelAccountCredentials(store, {
    type: "yuanbao",
    accountId: "yb-main",
    credentials: {
      appKey: "fake-app-key-303",
      appSecret: "fake-yuanbao-secret-304",
      token: "fake-yuanbao-token-305",
      botId: "fake-bot-id-306",
    },
  });

  for (const result of [feishu, discord, yuanbao]) {
    expect(result).toEqual({ ok: true, changed: true, channelCreated: true, accountCreated: true });
  }
  const saved = await readRaw(path);
  expect(saved.myCustomTopLevel).toEqual({ anything: true });
  expect(saved.channels).toEqual([
    {
      id: "feishu",
      type: "feishu",
      enabled: false,
      options: {
        defaultAccount: "fs-main",
        accounts: {
          "fs-main": { appId: "cli_new_app", appSecret: "fake-feishu-secret-301", enabled: false },
        },
      },
    },
    {
      id: "discord",
      type: "discord",
      enabled: false,
      options: {
        defaultAccount: "dc-main",
        accounts: {
          "dc-main": {
            token: "fake-discord-token-302",
            applicationId: "1234567890",
            enabled: false,
          },
        },
      },
    },
    {
      id: "yuanbao",
      type: "yuanbao",
      enabled: false,
      options: {
        defaultAccount: "yb-main",
        accounts: {
          "yb-main": {
            appKey: "fake-app-key-303",
            appSecret: "fake-yuanbao-secret-304",
            token: "fake-yuanbao-token-305",
            botId: "fake-bot-id-306",
            enabled: false,
          },
        },
      },
    },
  ]);

  const loaded = await store.load();
  expect(loaded.channels.map((channel) => `${channel.type}:${channel.enabled}`)).toEqual([
    "feishu:false",
    "discord:false",
    "yuanbao:false",
  ]);
});

test("validation and input failures leave the file untouched and never echo secrets", async () => {
  const raw = baseConfig({
    channels: [
      {
        id: "discord",
        type: "discord",
        enabled: true,
        options: {
          defaultAccount: "main",
          accounts: {
            main: { token: "fake-discord-main-401", enabled: true },
            ops: { token: "fake-discord-ops-402", enabled: true },
          },
        },
      },
    ],
  });
  const { path, store } = await makeConfig(raw);
  const baselineText = await readFile(path, "utf8");
  const logs: unknown[] = [];
  const originalLog = console.log;
  const originalWarn = console.warn;
  const originalError = console.error;
  console.log = (...args: unknown[]) => logs.push(args);
  console.warn = (...args: unknown[]) => logs.push(args);
  console.error = (...args: unknown[]) => logs.push(args);
  try {
    const duplicateToken = await saveChannelAccountCredentials(store, {
      type: "discord",
      accountId: "ops",
      credentials: { token: "fake-discord-main-401" },
    });
    expect(duplicateToken).toEqual({ ok: false, errorCode: "invalid-config" });
    expect(JSON.stringify(duplicateToken)).not.toContain("fake-discord-main-401");
    expect(await readFile(path, "utf8")).toBe(baselineText);

    const emptyNewAccount = await saveChannelAccountCredentials(store, {
      type: "discord",
      accountId: "new-bot",
      credentials: { token: "" },
    });
    expect(emptyNewAccount).toEqual({ ok: false, errorCode: "invalid-config" });
    expect(await readFile(path, "utf8")).toBe(baselineText);

    const missingToken = await saveChannelAccountCredentials(store, {
      type: "discord",
      accountId: "new-bot",
      credentials: { token: "fake-new-discord-403", applicationId: "1234567890" },
    });
    // New accounts are saved disabled; validation still checks their token.
    expect(missingToken).toEqual({ ok: true, changed: true, channelCreated: false, accountCreated: true });
    expect(JSON.stringify(missingToken)).not.toContain("fake-new-discord-403");
    await writeFile(path, baselineText, { mode: 0o600 });
    expect(await readFile(path, "utf8")).toBe(baselineText);

    const unknownField = await saveChannelAccountCredentials(store, {
      type: "discord",
      accountId: "ops",
      credentials: { token: "fake-discord-ops-402", injected: "fake-injected-404" },
    });
    expect(unknownField).toEqual({ ok: false, errorCode: "invalid-credentials" });
    expect(JSON.stringify(unknownField)).not.toContain("fake-injected-404");
    expect(await readFile(path, "utf8")).toBe(baselineText);

    const nonString = await saveChannelAccountCredentials(store, {
      type: "discord",
      accountId: "ops",
      credentials: { token: 123 as unknown as string },
    });
    expect(nonString).toEqual({ ok: false, errorCode: "invalid-credentials" });
    expect(await readFile(path, "utf8")).toBe(baselineText);

    const invalidAccount = await saveChannelAccountCredentials(store, {
      type: "discord",
      accountId: "__proto__",
      credentials: { token: "fake-discord-405" },
    });
    expect(invalidAccount).toEqual({ ok: false, errorCode: "invalid-account" });
    expect(await readFile(path, "utf8")).toBe(baselineText);

    for (const type of ["weixin", "relay", "web", "unknown-channel"]) {
      const unsupported = await saveChannelAccountCredentials(store, {
        type,
        credentials: { token: "fake-unsupported-406" },
      });
      expect(unsupported).toEqual({ ok: false, errorCode: "unsupported-channel" });
      expect(JSON.stringify(unsupported)).not.toContain("fake-unsupported-406");
    }
    expect(await readFile(path, "utf8")).toBe(baselineText);
    expect(JSON.stringify(logs)).not.toContain("fake-");
  } finally {
    console.log = originalLog;
    console.warn = originalWarn;
    console.error = originalError;
  }
});

test("concurrent saves reuse the existing config lock without losing unrelated updates", async () => {
  const raw = baseConfig({
    myCustomTopLevel: { anything: true },
    channels: [
      {
        id: "feishu",
        type: "feishu",
        enabled: true,
        options: { appId: "cli_base", appSecret: "fake-base-secret-501", domain: "feishu" },
      },
    ],
  });
  const { path, store } = await makeConfig(raw);

  const [saveA, saveB, flag] = await Promise.all([
    saveChannelAccountCredentials(store, {
      type: "feishu",
      accountId: "acc-a",
      credentials: { appId: "app-a", appSecret: "fake-secret-a-502" },
    }),
    saveChannelAccountCredentials(store, {
      type: "feishu",
      accountId: "acc-b",
      credentials: { appId: "app-b", appSecret: "fake-secret-b-503" },
    }),
    store.setRawValue(["myConcurrentFlag"], "kept"),
  ]);

  expect(saveA).toEqual({ ok: true, changed: true, channelCreated: false, accountCreated: true });
  expect(saveB).toEqual({ ok: true, changed: true, channelCreated: false, accountCreated: true });
  expect(flag.transport.type).toBe("acpx-bridge");

  const saved = await readRaw(path);
  expect(saved.myConcurrentFlag).toBe("kept");
  expect(saved.myCustomTopLevel).toEqual({ anything: true });
  const options = saved.channels[0].options;
  expect(options.defaultAccount).toBe("default");
  expect(options.appId).toBeUndefined();
  expect(options.appSecret).toBeUndefined();
  expect(Object.keys(options.accounts).sort()).toEqual(["acc-a", "acc-b", "default"]);
  expect(options.accounts.default).toEqual({ appId: "cli_base", appSecret: "fake-base-secret-501", domain: "feishu" });
  expect(options.accounts["acc-a"]).toEqual({ appId: "app-a", appSecret: "fake-secret-a-502", enabled: false });
  expect(options.accounts["acc-b"]).toEqual({ appId: "app-b", appSecret: "fake-secret-b-503", enabled: false });
});

test("saving into a missing config file creates a disabled channel with loadable defaults", async () => {
  const { path, store } = await makeConfig();
  const result = await saveChannelAccountCredentials(store, {
    type: "feishu",
    credentials: { appId: "cli_new_app", appSecret: "fake-qbkmq-jgfkwn-710" },
  });
  expect(result).toEqual({ ok: true, changed: true, channelCreated: true, accountCreated: true });
  expect(JSON.stringify(result)).not.toContain("fake-qbkmq-jgfkwn-710");
  const saved = await readRaw(path);
  expect(saved.channels).toEqual([
    {
      id: "feishu",
      type: "feishu",
      enabled: false,
      options: {
        defaultAccount: "default",
        accounts: {
          default: { appId: "cli_new_app", appSecret: "fake-qbkmq-jgfkwn-710", enabled: false },
        },
      },
    },
  ]);
  const loaded = await store.load();
  expect(loaded.channels[0]?.enabled).toBe(false);
});

test("legacy top-level channel config stays in its legacy shape when updated", async () => {
  const raw = baseConfig({
    channel: {
      type: "feishu",
      options: { appId: "cli_legacy", appSecret: "fake-legacy-secret-601", domain: "feishu" },
    },
  });
  const { path, store } = await makeConfig(raw);

  const result = await saveChannelAccountCredentials(store, {
    type: "feishu",
    credentials: { appSecret: "fake-legacy-secret-602" },
  });
  expect(result).toEqual({ ok: true, changed: true, channelCreated: false, accountCreated: false });
  const saved = await readRaw(path);
  expect(saved.channels).toBeUndefined();
  expect(saved.channel).toEqual({
    type: "feishu",
    options: { appId: "cli_legacy", appSecret: "fake-legacy-secret-602", domain: "feishu" },
  });
  const loaded = await store.load();
  expect(loaded.channels[0]?.options?.appSecret).toBe("fake-legacy-secret-602");
});

test("legacy top-level channel.feishu options survive promoting channels[] for another IM", async () => {
  const raw = baseConfig({
    channel: {
      type: "feishu",
      feishu: {
        appId: "cli_legacy_feishu",
        appSecret: "fake-lmrsmk-wsyub-301",
        domain: "feishu",
        requireMention: false,
        textMessageFormat: "text",
      },
      options: {
        appId: "cli_options_ignored",
        appSecret: "fake-qkoy-zkkw-302",
        domain: "lark",
      },
    },
  });
  const { path, store } = await makeConfig(raw);
  const before = await loadConfig(path);
  const beforeFeishu = before.channels.find((channel) => channel.type === "feishu");
  expect(beforeFeishu?.options).toEqual(raw.channel.feishu);

  const result = await saveChannelAccountCredentials(store, {
    type: "discord",
    accountId: "dc-main",
    credentials: { token: "fake-jmwwix-mtqv-303", applicationId: "1234567890" },
  });
  expect(result).toEqual({ ok: true, changed: true, channelCreated: true, accountCreated: true });

  const savedRaw = await readRaw(path);
  expect(savedRaw.channel).toEqual(raw.channel);
  expect(savedRaw.channels[0]).toMatchObject({
    id: "feishu",
    type: "feishu",
    enabled: true,
    options: raw.channel.feishu,
  });
  expect(savedRaw.channels[1]).toEqual({
    id: "discord",
    type: "discord",
    enabled: false,
    options: {
      defaultAccount: "dc-main",
      accounts: {
        "dc-main": { token: "fake-jmwwix-mtqv-303", applicationId: "1234567890", enabled: false },
      },
    },
  });

  const after = await loadConfig(path);
  expect(after.channels.find((channel) => channel.type === "feishu")).toEqual(beforeFeishu);
  const discord = after.channels.find((channel) => channel.type === "discord");
  expect(discord?.enabled).toBe(false);
  expect((discord?.options as any)?.accounts?.["dc-main"]).toEqual({
    token: "fake-jmwwix-mtqv-303",
    applicationId: "1234567890",
    enabled: false,
  });
});

test("legacy top-level channel.options options survive promoting channels[] for another IM", async () => {
  const raw = baseConfig({
    channel: {
      type: "feishu",
      options: {
        appId: "cli_legacy_options",
        appSecret: "fake-vdlq-qnmm-304",
        domain: "lark",
        requireMention: true,
      },
    },
  });
  const { path, store } = await makeConfig(raw);
  const before = await loadConfig(path);
  const beforeFeishu = before.channels.find((channel) => channel.type === "feishu");
  expect(beforeFeishu?.options).toEqual(raw.channel.options);

  const result = await saveChannelAccountCredentials(store, {
    type: "discord",
    accountId: "dc-main",
    credentials: { token: "fake-dbjez-rkvg-305", applicationId: "1234567890" },
  });
  expect(result).toEqual({ ok: true, changed: true, channelCreated: true, accountCreated: true });
  const savedRaw = await readRaw(path);
  expect(savedRaw.channel).toEqual(raw.channel);
  const after = await loadConfig(path);
  expect(after.channels.find((channel) => channel.type === "feishu")).toEqual(beforeFeishu);
  expect(after.channels.find((channel) => channel.type === "discord")?.enabled).toBe(false);
});

test("multi-account without a resolvable default rejects omitted accountId instead of creating default", async () => {
  const raw = baseConfig({
    channels: [
      {
        id: "feishu",
        type: "feishu",
        enabled: true,
        options: {
          accounts: {
            main: { appId: "app-main", appSecret: "fake-lhzq-otdt-306", enabled: true },
            ops: { appId: "app-ops", appSecret: "fake-mvup-bdln-307", enabled: true },
          },
        },
      },
    ],
  });
  const { path, store } = await makeConfig(raw);
  const original = await readFile(path, "utf8");

  const result = await saveChannelAccountCredentials(store, {
    type: "feishu",
    credentials: { appId: "app-new", appSecret: "fake-ndqr-hkru-308" },
  });
  expect(result).toEqual({ ok: false, errorCode: "invalid-account" });
  expect(await readFile(path, "utf8")).toBe(original);
  const loaded = await loadConfig(path);
  expect(Object.keys((loaded.channels[0]?.options as any)?.accounts ?? {})).toEqual(["main", "ops"]);
});

test("multi-account with invalid defaultAccount rejects omitted accountId", async () => {
  const raw = baseConfig({
    channels: [
      {
        id: "feishu",
        type: "feishu",
        enabled: true,
        options: {
          defaultAccount: "ghost",
          accounts: {
            main: { appId: "app-main", appSecret: "fake-xslw-ntf-309", enabled: true },
            ops: { appId: "app-ops", appSecret: "fake-vzqp-ymj-310", enabled: true },
          },
        },
      },
    ],
  });
  const { path, store } = await makeConfig(raw);
  const original = await readFile(path, "utf8");
  const result = await saveChannelAccountCredentials(store, {
    type: "feishu",
    credentials: { appId: "app-new", appSecret: "fake-bbxu-rqe-311" },
  });
  expect(result).toEqual({ ok: false, errorCode: "invalid-account" });
  expect(await readFile(path, "utf8")).toBe(original);
});

test("multi-account omitted accountId uses an explicit or conventional default when resolvable", async () => {
  const raw = baseConfig({
    channels: [
      {
        id: "feishu",
        type: "feishu",
        enabled: true,
        options: {
          defaultAccount: "ops",
          accounts: {
            main: { appId: "app-main", appSecret: "fake-gqeo-ksm-312", enabled: true },
            ops: { appId: "app-ops", appSecret: "fake-uwor-jdk-313", enabled: true },
          },
        },
      },
      {
        id: "discord",
        type: "discord",
        enabled: true,
        options: {
          accounts: {
            default: { token: "fake-ekkx-vfq-314", enabled: true },
            backup: { token: "fake-zkhp-zol-315", enabled: true },
          },
        },
      },
    ],
  });
  const { path, store } = await makeConfig(raw);

  const feishu = await saveChannelAccountCredentials(store, {
    type: "feishu",
    credentials: { appSecret: "fake-pqjr-gmo-316" },
  });
  expect(feishu).toEqual({ ok: true, changed: true, channelCreated: false, accountCreated: false });
  const discord = await saveChannelAccountCredentials(store, {
    type: "discord",
    credentials: { token: "fake-bqhm-lmi-317" },
  });
  expect(discord).toEqual({ ok: true, changed: true, channelCreated: false, accountCreated: false });

  const saved = await readRaw(path);
  expect(saved.channels[0].options.accounts.ops.appSecret).toBe("fake-pqjr-gmo-316");
  expect(saved.channels[0].options.accounts.main.appSecret).toBe("fake-gqeo-ksm-312");
  expect(saved.channels[1].options.accounts.default.token).toBe("fake-bqhm-lmi-317");
  expect(saved.channels[1].options.accounts.backup.token).toBe("fake-zkhp-zol-315");
  expect(Object.keys(saved.channels[0].options.accounts)).toEqual(["main", "ops"]);
  expect(Object.keys(saved.channels[1].options.accounts)).toEqual(["default", "backup"]);
});

test("single-account multi-shape without defaultAccount updates that account when accountId is omitted", async () => {
  const raw = baseConfig({
    channels: [
      {
        id: "feishu",
        type: "feishu",
        enabled: true,
        options: {
          accounts: {
            main: { appId: "app-main", appSecret: "fake-rmyy-ktu-318", enabled: true },
          },
        },
      },
    ],
  });
  const { path, store } = await makeConfig(raw);
  const result = await saveChannelAccountCredentials(store, {
    type: "feishu",
    credentials: { appId: "app-main-2", appSecret: "fake-tdfq-wux-319" },
  });
  expect(result).toEqual({ ok: true, changed: true, channelCreated: false, accountCreated: false });
  const saved = await readRaw(path);
  expect(Object.keys(saved.channels[0].options.accounts)).toEqual(["main"]);
  expect(saved.channels[0].options.accounts.main).toEqual({
    appId: "app-main-2",
    appSecret: "fake-tdfq-wux-319",
    enabled: true,
  });
});
