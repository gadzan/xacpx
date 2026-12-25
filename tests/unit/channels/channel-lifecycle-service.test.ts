import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";

import { ConfigStore } from "../../../src/config/config-store";
import { loadConfig } from "../../../src/config/load-config";
import { setChannelLifecycle } from "../../../src/channels/channel-lifecycle-service";
import { hasChannelFactory } from "../../../src/channels/create-channel";
import { hasChannelCliProvider } from "../../../src/channels/cli/registry";
import { registerChannelPlugin, unregisterChannelPlugin } from "../../../src/channels/plugin";
import feishuPlugin from "../../../packages/channel-feishu/src/index";
import discordPlugin from "../../../packages/channel-discord/src/index";
import yuanbaoPlugin from "../../../packages/channel-yuanbao/src/index";
import weixinPlugin from "../../../packages/channel-weixin/src/index";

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
  const dir = await mkdtemp(join(tmpdir(), "im039-lifecycle-"));
  tempDirs.push(dir);
  const path = join(dir, "config.json");
  if (raw !== undefined) await writeFile(path, `${JSON.stringify(raw, null, 2)}\n`, { mode: 0o600 });
  return { dir, path, store: new ConfigStore(path) };
}

async function readRaw(path: string): Promise<Record<string, any>> {
  return JSON.parse(await readFile(path, "utf8")) as Record<string, any>;
}

const weixin = { id: "weixin", type: "weixin", enabled: true };
const validFeishu = {
  appId: "cli_valid",
  appSecret: "fake-feishu-secret-001",
  domain: "feishu",
};

test("unsupported channels and invalid requests fail closed without writing", async () => {
  const raw = baseConfig({
    myCustomTopLevel: { anything: true },
    channels: [
      weixin,
      { id: "feishu", type: "feishu", enabled: true, options: validFeishu },
    ],
  });
  const { path, store } = await makeConfig(raw);
  const before = await readFile(path, "utf8");

  for (const type of ["web", "relay", "unknown-channel", "", "   "]) {
    expect(await setChannelLifecycle(store, { type, enabled: true })).toEqual({
      ok: false,
      errorCode: "unsupported-channel",
    });
  }
  for (const accountId of ["__proto__", "constructor", "prototype", "", "   ", 42 as unknown as string]) {
    expect(await setChannelLifecycle(store, { type: "feishu", enabled: true, accountId })).toEqual({
      ok: false,
      errorCode: "invalid-account",
    });
  }
  expect(
    await setChannelLifecycle(store, { type: "feishu", enabled: "yes" as unknown as boolean }),
  ).toEqual({ ok: false, errorCode: "invalid-config" });
  expect(await setChannelLifecycle(store, { type: "discord", enabled: true })).toEqual({
    ok: false,
    errorCode: "channel-not-found",
  });
  expect(await setChannelLifecycle(store, { type: "weixin", enabled: true, accountId: "main" })).toEqual({
    ok: false,
    errorCode: "invalid-account",
  });
  expect(await readFile(path, "utf8")).toBe(before);

  const missing = await makeConfig();
  expect(await setChannelLifecycle(missing.store, { type: "feishu", enabled: true })).toEqual({
    ok: false,
    errorCode: "channel-not-found",
  });
  await expect(stat(missing.path)).rejects.toThrow();
});

test("channel-level enable validates provider config and both toggles are idempotent", async () => {
  const raw = baseConfig({
    myCustomTopLevel: { keep: true },
    channels: [
      weixin,
      { id: "feishu", type: "feishu", enabled: false, options: { appId: "cli_only" } },
      {
        id: "discord",
        type: "discord",
        enabled: false,
        options: {
          defaultAccount: "main",
          customOption: "keep-me",
          accounts: {
            main: { token: "fake-discord-token-001", applicationId: "1234567890", enabled: true, name: "Main" },
            ops: { token: "fake-discord-token-002", enabled: false, requireMention: false },
          },
        },
      },
    ],
  });
  const { path, store } = await makeConfig(raw);
  const before = await readFile(path, "utf8");

  expect(await setChannelLifecycle(store, { type: "feishu", enabled: true })).toEqual({
    ok: false,
    errorCode: "not-configured",
  });
  expect(await readFile(path, "utf8")).toBe(before);

  expect(await setChannelLifecycle(store, { type: "discord", enabled: true })).toEqual({
    ok: true,
    changed: true,
  });
  let saved = await readRaw(path);
  expect(saved.myCustomTopLevel).toEqual({ keep: true });
  expect(saved.channels[0]).toEqual(weixin);
  expect(saved.channels[1]).toEqual(raw.channels[1]);
  expect(saved.channels[2]).toEqual({
    ...raw.channels[2],
    enabled: true,
  });
  expect(Object.keys(saved.channels[2].options.accounts)).toEqual(["main", "ops"]);
  expect(saved.channels[2].options.accounts.ops.enabled).toBe(false);
  const afterEnable = await readFile(path, "utf8");

  expect(await setChannelLifecycle(store, { type: "discord", enabled: true })).toEqual({
    ok: true,
    changed: false,
  });
  expect(await readFile(path, "utf8")).toBe(afterEnable);

  expect(await setChannelLifecycle(store, { type: "discord", enabled: false })).toEqual({
    ok: true,
    changed: true,
  });
  saved = await readRaw(path);
  expect(saved.channels[2].enabled).toBe(false);
  expect(saved.channels[2].options).toEqual(raw.channels[2].options);
  expect(saved.channels[2].options.accounts.ops.enabled).toBe(false);
  const afterDisable = await readFile(path, "utf8");

  expect(await setChannelLifecycle(store, { type: "discord", enabled: false })).toEqual({
    ok: true,
    changed: false,
  });
  expect(await readFile(path, "utf8")).toBe(afterDisable);

  // Already-enabled broken config is an idempotent no-op, not a validation error.
  const broken = baseConfig({
    channels: [{ id: "feishu", type: "feishu", enabled: true, options: {} }],
  });
  const brokenFile = await makeConfig(broken);
  const brokenBefore = await readFile(brokenFile.path, "utf8");
  expect(await setChannelLifecycle(brokenFile.store, { type: "feishu", enabled: true })).toEqual({
    ok: true,
    changed: false,
  });
  expect(await readFile(brokenFile.path, "utf8")).toBe(brokenBefore);
});

test("channel-level disable rejects the last enabled channel counted from parseConfig", async () => {
  const raw = baseConfig({
    channels: [
      { id: "feishu", type: "feishu", enabled: true, options: validFeishu },
      { id: "web", type: "web", enabled: false },
    ],
  });
  const { path, store } = await makeConfig(raw);
  const before = await readFile(path, "utf8");
  expect(await setChannelLifecycle(store, { type: "feishu", enabled: false })).toEqual({
    ok: false,
    errorCode: "last-enabled-channel",
  });
  expect(await readFile(path, "utf8")).toBe(before);

  const withOtherEnabled = baseConfig({
    channels: [
      { id: "feishu", type: "feishu", enabled: true, options: validFeishu },
      { id: "web", type: "web", enabled: true },
    ],
  });
  const other = await makeConfig(withOtherEnabled);
  expect(await setChannelLifecycle(other.store, { type: "feishu", enabled: false })).toEqual({
    ok: true,
    changed: true,
  });
  const saved = await readRaw(other.path);
  expect(saved.channels[0].enabled).toBe(false);
  expect(saved.channels[1]).toEqual({ id: "web", type: "web", enabled: true });

  const legacy = baseConfig({
    channel: { type: "weixin", enabled: false, options: { token: "fake-legacy-token-001" } },
  });
  const legacyFile = await makeConfig(legacy);
  const legacyBefore = await readFile(legacyFile.path, "utf8");
  // parseConfig ignores legacy channel.enabled and treats the legacy entry as enabled.
  expect(await setChannelLifecycle(legacyFile.store, { type: "weixin", enabled: true })).toEqual({
    ok: true,
    changed: false,
  });
  expect(await setChannelLifecycle(legacyFile.store, { type: "weixin", enabled: false })).toEqual({
    ok: false,
    errorCode: "last-enabled-channel",
  });
  expect(await readFile(legacyFile.path, "utf8")).toBe(legacyBefore);
});

test("multi-account toggles preserve order, switches and last-enabled-account guard", async () => {
  const raw = baseConfig({
    channels: [
      weixin,
      {
        id: "feishu",
        type: "feishu",
        enabled: true,
        options: {
          defaultAccount: "main",
          textMessageFormat: "text",
          dedupTtlMs: 111,
          accounts: {
            main: { appId: "app-main", appSecret: "fake-main-secret-001", domain: "feishu" },
            ops: {
              appId: "app-ops",
              appSecret: "fake-ops-secret-002",
              enabled: false,
              requireMention: false,
            },
          },
        },
      },
    ],
  });
  const { path, store } = await makeConfig(raw);
  const before = await readFile(path, "utf8");

  expect(await setChannelLifecycle(store, { type: "feishu", enabled: false, accountId: "ops" })).toEqual({
    ok: true,
    changed: false,
  });
  expect(await readFile(path, "utf8")).toBe(before);

  // Missing `enabled` counts as enabled, so main is the last enabled account.
  expect(await setChannelLifecycle(store, { type: "feishu", enabled: false, accountId: "main" })).toEqual({
    ok: false,
    errorCode: "last-enabled-account",
  });
  expect(await readFile(path, "utf8")).toBe(before);

  expect(await setChannelLifecycle(store, { type: "feishu", enabled: true, accountId: "ops" })).toEqual({
    ok: true,
    changed: true,
  });
  let saved = await readRaw(path);
  expect(saved.channels[1].options.defaultAccount).toBe("main");
  expect(saved.channels[1].options.textMessageFormat).toBe("text");
  expect(saved.channels[1].options.dedupTtlMs).toBe(111);
  expect(Object.keys(saved.channels[1].options.accounts)).toEqual(["main", "ops"]);
  expect(saved.channels[1].options.accounts.main).toEqual(raw.channels[1].options.accounts.main);
  expect(saved.channels[1].options.accounts.ops).toEqual({
    ...raw.channels[1].options.accounts.ops,
    enabled: true,
  });
  const afterOpsEnable = await readFile(path, "utf8");
  expect(await setChannelLifecycle(store, { type: "feishu", enabled: true, accountId: "ops" })).toEqual({
    ok: true,
    changed: false,
  });
  expect(await readFile(path, "utf8")).toBe(afterOpsEnable);

  expect(await setChannelLifecycle(store, { type: "feishu", enabled: false, accountId: "main" })).toEqual({
    ok: true,
    changed: true,
  });
  saved = await readRaw(path);
  expect(Object.keys(saved.channels[1].options.accounts)).toEqual(["main", "ops"]);
  expect(saved.channels[1].options.accounts.main.enabled).toBe(false);
  expect(saved.channels[1].options.accounts.ops.enabled).toBe(true);
  expect(saved.channels[1].options.accounts.main.appSecret).toBe("fake-main-secret-001");
  expect(saved.channels[1].enabled).toBe(true);
  const afterMainDisable = await readFile(path, "utf8");

  expect(await setChannelLifecycle(store, { type: "feishu", enabled: false, accountId: "ops" })).toEqual({
    ok: false,
    errorCode: "last-enabled-account",
  });
  expect(await readFile(path, "utf8")).toBe(afterMainDisable);
  expect(await setChannelLifecycle(store, { type: "feishu", enabled: false, accountId: "main" })).toEqual({
    ok: true,
    changed: false,
  });
  expect(await readFile(path, "utf8")).toBe(afterMainDisable);

  expect(await setChannelLifecycle(store, { type: "feishu", enabled: true, accountId: "main" })).toEqual({
    ok: true,
    changed: true,
  });
  saved = await readRaw(path);
  expect(saved.channels[1].options.accounts.main.enabled).toBe(true);
  expect(saved.channels[1].options.accounts.ops.enabled).toBe(true);
});

test("account-level target errors leave the file untouched", async () => {
  const flat = baseConfig({
    channels: [
      weixin,
      { id: "feishu", type: "feishu", enabled: true, options: validFeishu },
    ],
  });
  const flatFile = await makeConfig(flat);
  const flatBefore = await readFile(flatFile.path, "utf8");
  expect(await setChannelLifecycle(flatFile.store, { type: "feishu", enabled: true, accountId: "main" })).toEqual({
    ok: false,
    errorCode: "invalid-account",
  });
  expect(await readFile(flatFile.path, "utf8")).toBe(flatBefore);

  const multi = baseConfig({
    channels: [
      weixin,
      {
        id: "feishu",
        type: "feishu",
        enabled: true,
        options: {
          defaultAccount: "main",
          accounts: {
            main: { appId: "app-main", appSecret: "fake-main-secret-003", enabled: true },
          },
        },
      },
    ],
  });
  const multiFile = await makeConfig(multi);
  const multiBefore = await readFile(multiFile.path, "utf8");
  expect(await setChannelLifecycle(multiFile.store, { type: "feishu", enabled: true, accountId: "ghost" })).toEqual({
    ok: false,
    errorCode: "account-not-found",
  });
  expect(await setChannelLifecycle(multiFile.store, { type: "feishu", enabled: true, accountId: "ghost" })).toEqual({
    ok: false,
    errorCode: "account-not-found",
  });
  expect(await readFile(multiFile.path, "utf8")).toBe(multiBefore);

  const malformed = baseConfig({
    channels: [
      weixin,
      {
        id: "feishu",
        type: "feishu",
        enabled: true,
        options: {
          accounts: {
            main: { appId: "app-main", appSecret: "fake-main-secret-004", enabled: true },
            broken: "not-an-object",
          },
        },
      },
    ],
  });
  const malformedFile = await makeConfig(malformed);
  const malformedBefore = await readFile(malformedFile.path, "utf8");
  expect(await setChannelLifecycle(malformedFile.store, { type: "feishu", enabled: true, accountId: "main" })).toEqual({
    ok: true,
    changed: false,
  });
  expect(await setChannelLifecycle(malformedFile.store, { type: "feishu", enabled: false, accountId: "main" })).toEqual({
    ok: false,
    errorCode: "invalid-config",
  });
  expect(await readFile(malformedFile.path, "utf8")).toBe(malformedBefore);
});

test("pre-enable validation covers feishu, discord and yuanbao at channel and account level", async () => {
  const raw = baseConfig({
    channels: [
      weixin,
      {
        id: "feishu",
        type: "feishu",
        enabled: true,
        options: {
          defaultAccount: "main",
          accounts: {
            main: { appId: "app-main", appSecret: "fake-main-secret-005", enabled: true },
            ops: { appId: "app-ops", enabled: false },
            spare: { appId: "app-spare", appSecret: "fake-spare-secret-006", enabled: false },
          },
        },
      },
      {
        id: "discord",
        type: "discord",
        enabled: true,
        options: {
          defaultAccount: "main",
          accounts: {
            main: { token: "fake-dup-token-007", applicationId: "1234567890", enabled: true },
            dup: { token: "fake-dup-token-007", enabled: false },
            empty: { applicationId: "1234567890", enabled: false },
            valid: { token: "fake-valid-token-008", enabled: false },
          },
        },
      },
      {
        id: "yuanbao",
        type: "yuanbao",
        enabled: true,
        options: {
          defaultAccount: "main",
          accounts: {
            main: { appKey: "key-main", appSecret: "fake-yb-secret-009", enabled: true },
            empty: { enabled: false },
            valid: { appKey: "key-valid", appSecret: "fake-yb-secret-010", enabled: false },
          },
        },
      },
      { id: "discord-disabled", type: "discord", enabled: false, options: {} },
      { id: "yuanbao-disabled", type: "yuanbao", enabled: false, options: {} },
    ],
  });
  const { path, store } = await makeConfig(raw);
  const before = await readFile(path, "utf8");

  expect(await setChannelLifecycle(store, { type: "feishu", enabled: true, accountId: "ops" })).toEqual({
    ok: false,
    errorCode: "not-configured",
  });
  expect(await setChannelLifecycle(store, { type: "discord", enabled: true, accountId: "empty" })).toEqual({
    ok: false,
    errorCode: "not-configured",
  });
  expect(await setChannelLifecycle(store, { type: "discord", enabled: true, accountId: "dup" })).toEqual({
    ok: false,
    errorCode: "invalid-config",
  });
  expect(await setChannelLifecycle(store, { type: "yuanbao", enabled: true, accountId: "empty" })).toEqual({
    ok: false,
    errorCode: "not-configured",
  });
  expect(await readFile(path, "utf8")).toBe(before);

  expect(await setChannelLifecycle(store, { type: "feishu", enabled: true, accountId: "spare" })).toEqual({
    ok: true,
    changed: true,
  });
  expect(await setChannelLifecycle(store, { type: "discord", enabled: true, accountId: "valid" })).toEqual({
    ok: true,
    changed: true,
  });
  expect(await setChannelLifecycle(store, { type: "yuanbao", enabled: true, accountId: "valid" })).toEqual({
    ok: true,
    changed: true,
  });
  const saved = await readRaw(path);
  expect(saved.channels[1].options.accounts.spare.enabled).toBe(true);
  expect(saved.channels[2].options.accounts.valid.enabled).toBe(true);
  expect(saved.channels[3].options.accounts.valid.enabled).toBe(true);

  const disabledChannels = baseConfig({
    channels: [
      weixin,
      { id: "feishu", type: "feishu", enabled: false, options: { appId: "cli_only" } },
      { id: "discord", type: "discord", enabled: false, options: {} },
      { id: "yuanbao", type: "yuanbao", enabled: false, options: {} },
    ],
  });
  const disabledFile = await makeConfig(disabledChannels);
  const disabledBefore = await readFile(disabledFile.path, "utf8");
  expect(await setChannelLifecycle(disabledFile.store, { type: "feishu", enabled: true })).toEqual({
    ok: false,
    errorCode: "not-configured",
  });
  expect(await setChannelLifecycle(disabledFile.store, { type: "discord", enabled: true })).toEqual({
    ok: false,
    errorCode: "not-configured",
  });
  expect(await setChannelLifecycle(disabledFile.store, { type: "yuanbao", enabled: true })).toEqual({
    ok: false,
    errorCode: "not-configured",
  });
  expect(await readFile(disabledFile.path, "utf8")).toBe(disabledBefore);
});

test("legacy top-level raw.channel preserves structure and effective feishu options", async () => {
  const raw = baseConfig({
    channel: {
      type: "feishu",
      enabled: false,
      feishu: {
        appId: "cli_legacy_feishu",
        appSecret: "fake-legacy-feishu-011",
        domain: "feishu",
        custom: "keep",
        accounts: {
          main: { appId: "app-main", appSecret: "fake-legacy-main-012", enabled: true },
          ops: { appId: "app-ops", appSecret: "fake-legacy-ops-013", enabled: false },
        },
      },
      options: {
        appId: "cli_ignored",
        appSecret: "fake-ignored-014",
        accounts: {
          ignored: { appId: "ignored", appSecret: "fake-ignored-015", enabled: true },
        },
      },
    },
  });
  const { path, store } = await makeConfig(raw);
  const before = await readFile(path, "utf8");

  expect(await setChannelLifecycle(store, { type: "feishu", enabled: true })).toEqual({
    ok: true,
    changed: false,
  });
  expect(await setChannelLifecycle(store, { type: "feishu", enabled: false })).toEqual({
    ok: false,
    errorCode: "last-enabled-channel",
  });
  expect(await readFile(path, "utf8")).toBe(before);

  expect(await setChannelLifecycle(store, { type: "feishu", enabled: true, accountId: "ops" })).toEqual({
    ok: true,
    changed: true,
  });
  let saved = await readRaw(path);
  expect(saved.channels).toBeUndefined();
  expect(saved.channel.enabled).toBe(false);
  expect(saved.channel.options).toEqual(raw.channel.options);
  expect(saved.channel.feishu.appId).toBe("cli_legacy_feishu");
  expect(saved.channel.feishu.appSecret).toBe("fake-legacy-feishu-011");
  expect(saved.channel.feishu.custom).toBe("keep");
  expect(Object.keys(saved.channel.feishu.accounts)).toEqual(["main", "ops"]);
  expect(saved.channel.feishu.accounts.main.enabled).toBe(true);
  expect(saved.channel.feishu.accounts.ops.enabled).toBe(true);
  const afterOpsEnable = await readFile(path, "utf8");

  expect(await setChannelLifecycle(store, { type: "feishu", enabled: false, accountId: "main" })).toEqual({
    ok: true,
    changed: true,
  });
  saved = await readRaw(path);
  expect(saved.channel.options).toEqual(raw.channel.options);
  expect(saved.channel.feishu.accounts.main.enabled).toBe(false);
  expect(saved.channel.feishu.accounts.ops.enabled).toBe(true);
  expect(await readFile(path, "utf8")).not.toBe(afterOpsEnable);

  const loaded = await loadConfig(path);
  const parsedFeishu = loaded.channels.find((channel) => channel.type === "feishu");
  expect(parsedFeishu?.options).toEqual(saved.channel.feishu);
  expect((parsedFeishu?.options as any)?.accounts?.ops?.enabled).toBe(true);
  expect((parsedFeishu?.options as any)?.accounts?.main?.enabled).toBe(false);
});

test("legacy raw.channel.options accounts toggle and legacy default weixin type", async () => {
  const raw = baseConfig({
    channel: {
      type: "discord",
      options: {
        defaultAccount: "main",
        accounts: {
          main: { token: "fake-legacy-dc-main-016", applicationId: "1234567890", enabled: true },
          ops: { token: "fake-legacy-dc-ops-017", enabled: false },
        },
      },
    },
  });
  const { path, store } = await makeConfig(raw);
  expect(await setChannelLifecycle(store, { type: "discord", enabled: true, accountId: "ops" })).toEqual({
    ok: true,
    changed: true,
  });
  const saved = await readRaw(path);
  expect(saved.channels).toBeUndefined();
  expect(saved.channel.type).toBe("discord");
  expect(Object.keys(saved.channel.options.accounts)).toEqual(["main", "ops"]);
  expect(saved.channel.options.accounts.ops.enabled).toBe(true);
  expect(saved.channel.options.accounts.main).toEqual(raw.channel.options.accounts.main);
  const loaded = await loadConfig(path);
  const parsedDiscord = loaded.channels.find((channel) => channel.type === "discord");
  expect((parsedDiscord?.options as any)?.accounts?.ops?.enabled).toBe(true);

  const defaultWeixin = baseConfig({
    channel: { options: { custom: "keep" } },
  });
  const wxFile = await makeConfig(defaultWeixin);
  const wxBefore = await readFile(wxFile.path, "utf8");
  expect(await setChannelLifecycle(wxFile.store, { type: "weixin", enabled: true })).toEqual({
    ok: true,
    changed: false,
  });
  expect(await setChannelLifecycle(wxFile.store, { type: "weixin", enabled: false })).toEqual({
    ok: false,
    errorCode: "last-enabled-channel",
  });
  expect(await setChannelLifecycle(wxFile.store, { type: "feishu", enabled: true })).toEqual({
    ok: false,
    errorCode: "channel-not-found",
  });
  expect(await readFile(wxFile.path, "utf8")).toBe(wxBefore);
});

test("weixin enable checks local paired credentials and disable never deletes account files", async () => {
  const stateDir = await mkdtemp(join(tmpdir(), "im039-weixin-state-"));
  tempDirs.push(stateDir);
  const previousStateDir = process.env.OPENCLAW_STATE_DIR;
  process.env.OPENCLAW_STATE_DIR = stateDir;
  try {
    const raw = baseConfig({
      channels: [
        { id: "weixin", type: "weixin", enabled: false },
        { id: "feishu", type: "feishu", enabled: true, options: validFeishu },
      ],
    });
    const { path, store } = await makeConfig(raw);
    const before = await readFile(path, "utf8");

    expect(await setChannelLifecycle(store, { type: "weixin", enabled: true })).toEqual({
      ok: false,
      errorCode: "not-configured",
    });
    expect(await readFile(path, "utf8")).toBe(before);

    const accountsDir = join(stateDir, "openclaw-weixin", "accounts");
    await mkdir(accountsDir, { recursive: true });
    const accountFile = join(accountsDir, "wx-main.json");
    const accountBytes = `${JSON.stringify({ token: "fake-wx-token-018", baseUrl: "https://example.invalid" }, null, 2)}\n`;
    await writeFile(accountFile, accountBytes, { mode: 0o600 });

    expect(await setChannelLifecycle(store, { type: "weixin", enabled: true })).toEqual({
      ok: true,
      changed: true,
    });
    let saved = await readRaw(path);
    expect(saved.channels[0].enabled).toBe(true);
    expect(saved.channels[0].options).toBeUndefined();
    expect(JSON.stringify(saved)).not.toContain("fake-wx-token-018");
    const afterEnable = await readFile(path, "utf8");
    expect(await setChannelLifecycle(store, { type: "weixin", enabled: true })).toEqual({
      ok: true,
      changed: false,
    });
    expect(await readFile(path, "utf8")).toBe(afterEnable);

    expect(await setChannelLifecycle(store, { type: "weixin", enabled: false })).toEqual({
      ok: true,
      changed: true,
    });
    saved = await readRaw(path);
    expect(saved.channels[0].enabled).toBe(false);
    expect(await readFile(accountFile, "utf8")).toBe(accountBytes);

    // Injectable detector works without touching the state directory at all.
    const injectedRaw = baseConfig({
      channels: [
        { id: "weixin", type: "weixin", enabled: false },
        { id: "feishu", type: "feishu", enabled: true, options: validFeishu },
      ],
    });
    const injected = await makeConfig(injectedRaw);
    let calls = 0;
    let seenConfig: unknown;
    const options = {
      isWeixinConfigured: (config: unknown) => {
        calls += 1;
        seenConfig = config;
        return true;
      },
    };
    expect(await setChannelLifecycle(injected.store, { type: "weixin", enabled: true }, options)).toEqual({
      ok: true,
      changed: true,
    });
    expect(calls).toBe(1);
    expect((seenConfig as any)?.type).toBe("weixin");
    expect(await setChannelLifecycle(injected.store, { type: "weixin", enabled: true }, options)).toEqual({
      ok: true,
      changed: false,
    });
    expect(calls).toBe(1);

    const unpaired = await makeConfig({
      channels: [
        { id: "weixin", type: "weixin", enabled: false },
        { id: "feishu", type: "feishu", enabled: true, options: validFeishu },
      ],
    });
    expect(
      await setChannelLifecycle(unpaired.store, { type: "weixin", enabled: true }, { isWeixinConfigured: () => false }),
    ).toEqual({ ok: false, errorCode: "not-configured" });
  } finally {
    if (previousStateDir === undefined) delete process.env.OPENCLAW_STATE_DIR;
    else process.env.OPENCLAW_STATE_DIR = previousStateDir;
  }
});

test("concurrent toggles and unrelated ConfigStore writes lose nothing", async () => {
  const raw = baseConfig({
    myCustomTopLevel: { anything: true },
    channels: [
      weixin,
      {
        id: "feishu",
        type: "feishu",
        enabled: true,
        options: {
          defaultAccount: "main",
          accounts: {
            main: { appId: "app-main", appSecret: "fake-main-secret-019", enabled: true },
            ops: { appId: "app-ops", appSecret: "fake-ops-secret-020", enabled: true },
            aux: { appId: "app-aux", appSecret: "fake-aux-secret-021", enabled: false },
          },
        },
      },
    ],
  });
  const { path, store } = await makeConfig(raw);

  const [disableMain, enableAux, flag] = await Promise.all([
    setChannelLifecycle(store, { type: "feishu", enabled: false, accountId: "main" }),
    setChannelLifecycle(store, { type: "feishu", enabled: true, accountId: "aux" }),
    store.setRawValue(["myConcurrentFlag"], "kept"),
  ]);

  expect(disableMain).toEqual({ ok: true, changed: true });
  expect(enableAux).toEqual({ ok: true, changed: true });
  expect(flag.transport.type).toBe("acpx-bridge");

  const saved = await readRaw(path);
  expect(saved.myConcurrentFlag).toBe("kept");
  expect(saved.myCustomTopLevel).toEqual({ anything: true });
  expect(saved.channels[0]).toEqual(weixin);
  const accounts = saved.channels[1].options.accounts;
  expect(Object.keys(accounts)).toEqual(["main", "ops", "aux"]);
  expect(accounts.main.enabled).toBe(false);
  expect(accounts.ops.enabled).toBe(true);
  expect(accounts.aux.enabled).toBe(true);
  expect(accounts.main.appSecret).toBe("fake-main-secret-019");
  expect(accounts.aux.appSecret).toBe("fake-aux-secret-021");
});

test("results and logs never echo secrets or provider messages", async () => {
  const raw = baseConfig({
    channels: [
      weixin,
      {
        id: "discord",
        type: "discord",
        enabled: true,
        options: {
          defaultAccount: "main",
          accounts: {
            main: { token: "fake-secret-token-022", applicationId: "1234567890", enabled: true },
            dup: { token: "fake-secret-token-022", enabled: false },
            valid: { token: "fake-secret-token-023", enabled: false },
          },
        },
      },
      { id: "feishu", type: "feishu", enabled: false, options: { appId: "cli_only" } },
    ],
  });
  const { path, store } = await makeConfig(raw);
  const logs: unknown[] = [];
  const originalLog = console.log;
  const originalWarn = console.warn;
  const originalError = console.error;
  const originalInfo = console.info;
  const originalDebug = console.debug;
  console.log = (...args: unknown[]) => logs.push(args);
  console.warn = (...args: unknown[]) => logs.push(args);
  console.error = (...args: unknown[]) => logs.push(args);
  console.info = (...args: unknown[]) => logs.push(args);
  console.debug = (...args: unknown[]) => logs.push(args);
  try {
    const results = [
      await setChannelLifecycle(store, { type: "discord", enabled: true, accountId: "dup" }),
      await setChannelLifecycle(store, { type: "feishu", enabled: true }),
      await setChannelLifecycle(store, { type: "discord", enabled: true, accountId: "valid" }),
      await setChannelLifecycle(store, { type: "web", enabled: true }),
    ];
    expect(results).toEqual([
      { ok: false, errorCode: "invalid-config" },
      { ok: false, errorCode: "not-configured" },
      { ok: true, changed: true },
      { ok: false, errorCode: "unsupported-channel" },
    ]);
    expect(JSON.stringify(results)).not.toContain("fake-");
    expect(JSON.stringify(results)).not.toContain("token");
    expect(JSON.stringify(logs)).not.toContain("fake-");
    expect(logs).toEqual([]);
    const saved = await readRaw(path);
    expect(saved.channels[1].options.accounts.main.token).toBe("fake-secret-token-022");
    expect(saved.channels[1].options.accounts.valid.token).toBe("fake-secret-token-023");
  } finally {
    console.log = originalLog;
    console.warn = originalWarn;
    console.error = originalError;
    console.info = originalInfo;
    console.debug = originalDebug;
  }
});
