import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { nextTick } from "vue";
import { createPinia, setActivePinia } from "pinia";
import { flushPromises, mount } from "@vue/test-utils";
import type { RpcRouting } from "../thread/transport";
import PluginSettingsSection from "../components/settings/PluginSettingsSection.vue";
import { useLocaleStore } from "../stores/locale";
import { createThreadEngine } from "../thread/store";
import { fakeClient } from "./thread/helpers";
import type { ChannelStatusRow } from "@ganglion/xacpx-relay-protocol";
import {
  channelRowView,
  groupChannelRows,
  OFFICIAL_CHANNEL_PACKAGES,
  officialChannelInstalled,
  officialChannelSpec,
} from "../settings/channel-status-view";

function row(overrides: Partial<ChannelStatusRow> = {}): ChannelStatusRow {
  return {
    type: "feishu",
    accountId: null,
    installed: "installed",
    enabled: true,
    configured: true,
    verification: { state: "unverified" },
    connection: { state: "unknown" },
    ...overrides,
  };
}

describe("IM-013 v1.2 first-hit priorities", () => {
  it("P1 not_installed outranks every other fact", () => {
    const view = channelRowView(row({ installed: "not_installed", enabled: false, configured: false, connection: { state: "connected" } }));
    expect(view.priority).toBe("not_installed");
    expect(view.headlineKey).toBe("notInstalled");
  });

  it("P2 load_failed outranks disabled", () => {
    const view = channelRowView(row({ installed: "load_failed", enabled: false }));
    expect(view.priority).toBe("load_failed");
    expect(view.tone).toBe("danger");
  });

  it("P3 disabled keeps the 已停用 headline whatever configured says", () => {
    for (const configured of [true, false, null] as const) {
      const view = channelRowView(row({ enabled: false, configured }));
      expect(view.priority).toBe("disabled");
      expect(view.headlineKey).toBe("disabled");
    }
  });

  it("P4 configured=null is unknown, never not-configured", () => {
    const view = channelRowView(row({ configured: null }));
    expect(view.priority).toBe("config_unknown");
    expect(view.headlineKey).toBe("configUnknown");
  });

  it("P5 not configured", () => {
    const view = channelRowView(row({ configured: false }));
    expect(view.priority).toBe("not_configured");
  });

  it("P6 observed connected lights alone, unverified stays secondary", () => {
    const view = channelRowView(row({ connection: { state: "connected" } }));
    expect(view.priority).toBe("connected");
    expect(view.headlineKey).toBe("connected");
    expect(view.tone).toBe("success");
  });

  it("P6 also wins over a verification failure", () => {
    const view = channelRowView(row({
      connection: { state: "connected" },
      verification: { state: "failed", verifiedAt: 100, errorCode: "auth_rejected" },
    }));
    expect(view.priority).toBe("connected");
  });

  it("P7 verification failure carries the desensitized code", () => {
    const view = channelRowView(row({ verification: { state: "failed", verifiedAt: 100, errorCode: "auth_rejected" } }));
    expect(view.priority).toBe("verify_failed");
    expect(view.code).toBe("auth_rejected");
    expect(view.tone).toBe("danger");
  });

  it("P8 abnormal connection states map to their own headlines", () => {
    expect(channelRowView(row({ connection: { state: "reconnecting", errorCode: "network_unreachable" } })).headlineKey).toBe("reconnecting");
    expect(channelRowView(row({ connection: { state: "disconnected" } })).headlineKey).toBe("disconnected");
    const conflict = channelRowView(row({ connection: { state: "conflict", errorCode: "conflict_duplicate" } }));
    expect(conflict.priority).toBe("connection_abnormal");
    expect(conflict.headlineKey).toBe("conflict");
    expect(conflict.code).toBe("conflict_duplicate");
  });

  it("P9 verified+unknown never falls back to 未验证", () => {
    const view = channelRowView(row({ verification: { state: "verified", verifiedAt: 42 } }));
    expect(view.priority).toBe("verified");
    expect(view.headlineKey).toBe("verified");
    expect(view.verifiedAt).toBe(42);
  });

  it("P10 configured but unobserved stays neutral 未验证", () => {
    const view = channelRowView(row());
    expect(view.priority).toBe("configured_unobserved");
    expect(view.headlineKey).toBe("unverified");
    expect(view.tone).toBe("neutral");
  });

  it("no row invents connected from enabled+configured", () => {
    const view = channelRowView(row({ enabled: true, configured: true }));
    expect(view.headlineKey).not.toBe("connected");
  });
});

describe("grouping and boundaries", () => {
  it("groups per channel keeping account rows independent", () => {
    const groups = groupChannelRows({
      generatedAt: 1,
      channelErrors: {},
      channels: [
        row({ type: "discord", accountId: "acct-a", connection: { state: "connected" } }),
        row({ type: "discord", accountId: "acct-b", enabled: false }),
        row({ type: "feishu" }),
      ],
    });
    expect(groups.map((g) => g.type)).toEqual(["discord", "feishu"]);
    expect(groups[0].rows.map((r) => r.view?.priority)).toEqual(["connected", "disabled"]);
  });

  it("relay and web are boundary rows with no IM view", () => {
    const groups = groupChannelRows({
      generatedAt: 1,
      channelErrors: {},
      channels: [row({ type: "relay" }), row({ type: "web" })],
    });
    expect(groups.every((g) => g.boundary && g.rows.every((r) => r.view === null))).toBe(true);
  });
});

describe("official channel install specs come only from the catalog", () => {
  const catalog = [
    { id: "channel-discord", name: "@ganglion/xacpx-channel-discord", spec: "@ganglion/xacpx-channel-discord@latest", installed: false },
    { id: "channel-feishu", name: "@ganglion/xacpx-channel-feishu", spec: "@ganglion/xacpx-channel-feishu@1.2.3", installed: true },
    { id: "other-tool", name: "some-other-package", spec: "some-other-package@latest", installed: false },
  ];

  it("returns the catalog's actual spec for the channel package", () => {
    expect(officialChannelSpec(catalog, "discord")).toBe("@ganglion/xacpx-channel-discord@latest");
    expect(officialChannelSpec(catalog, "feishu")).toBe("@ganglion/xacpx-channel-feishu@1.2.3");
  });

  it("returns null when the catalog has no such package (no invented spec)", () => {
    expect(officialChannelSpec(catalog, "weixin")).toBeNull();
    expect(officialChannelSpec(catalog, "unknown-type")).toBeNull();
    expect(officialChannelSpec([], "discord")).toBeNull();
  });

  it("installed recognition follows the catalog entry, scoped by package name", () => {
    expect(officialChannelInstalled(catalog, "feishu")).toBe(true);
    expect(officialChannelInstalled(catalog, "discord")).toBe(false);
    expect(officialChannelInstalled(catalog, "weixin")).toBe(false);
  });

  it("every official package name is a scoped ganglion channel package", () => {
    Object.values(OFFICIAL_CHANNEL_PACKAGES).forEach((pkg) => {
      expect(pkg.startsWith("@ganglion/xacpx-channel-")).toBe(true);
    });
  });
});

// --- F1 (IM-044): the channels-segment "去发现与安装" jump must land focus on
// --- the target channel's install button once its catalog has rendered.
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => { resolve = res; });
  return { promise, resolve };
}

const YUANBAO_ROW = row({ type: "yuanbao", accountId: null, installed: "not_installed", enabled: false, configured: false });
const WEIXIN_ROW = row({ type: "weixin", accountId: null, installed: "not_installed", enabled: false, configured: false });
const CHANNELS = { channels: [YUANBAO_ROW] };

const CATALOG = {
  plugins: [
    { id: "channel-yuanbao", name: "@ganglion/xacpx-channel-yuanbao", spec: "@ganglion/xacpx-channel-yuanbao@latest", kind: "official", category: "channel", installed: false, enabled: false },
    { id: "channel-discord", name: "@ganglion/xacpx-channel-discord", spec: "@ganglion/xacpx-channel-discord@latest", kind: "official", category: "channel", installed: true, enabled: true },
  ],
};

interface HarnessOptions {
  channels?: unknown;
  catalog?: (input: unknown, routing?: RpcRouting) => unknown;
  save?: (input: any, routing?: RpcRouting) => unknown;
  setEnabled?: (input: any, routing?: RpcRouting) => unknown;
  verify?: (input: any, routing?: RpcRouting) => unknown;
  cancel?: (input: any, routing?: RpcRouting) => unknown;
}

function harness(options: HarnessOptions = {}) {
  const fake = fakeClient({
    "plugins.list": () => ({ plugins: [] }),
    "plugin.channel_status.list": () => options.channels ?? CHANNELS,
    "plugin.market.catalog": options.catalog ?? (() => CATALOG),
    ...(options.save ? { "plugin.channel_status.save_credentials": options.save } : {}),
    ...(options.setEnabled ? { "plugin.channel_status.set_enabled": options.setEnabled } : {}),
    ...(options.verify ? { "plugin.channel_status.verify": options.verify } : {}),
    ...(options.cancel ? { "plugin.channel_status.cancel": options.cancel } : {}),
  });
  return { engine: createThreadEngine(fake.client), calls: fake.calls };
}

async function mountPlugins(store: ReturnType<typeof harness>["engine"], props: Record<string, unknown> = {}) {
  const wrapper = mount(PluginSettingsSection, {
    props: { store, ...props },
    attachTo: document.body,
  });
  await flushPromises();
  return wrapper;
}

/** A real click focuses the button before the handler swaps segments. */
async function jumpToDiscover(wrapper: Awaited<ReturnType<typeof mountPlugins>>, type: string) {
  await wrapper.get('[data-test="plugins-segment-channels"]').trigger("click");
  await flushPromises();
  const jump = wrapper.get(`[data-test="channel-goto-discover-${type}-default"]`);
  (jump.element as HTMLElement).focus();
  await jump.trigger("click");
  await flushPromises();
}

describe("CH-001: an already-installed channel is shown as installed, not offered again", () => {
  beforeEach(() => { setActivePinia(createPinia()); useLocaleStore().set("zh-CN"); });
  afterEach(() => { document.body.innerHTML = ""; });

  // The catalog now reports CLI/built-in packages as installed without a
  // registry.json record (weixin on disk, relay/web registered by the host).
  const installedCatalog = {
    plugins: [
      { id: "weixin", name: "@ganglion/xacpx-channel-weixin", spec: "@ganglion/xacpx-channel-weixin@latest", kind: "official", category: "channel", installed: true, enabled: false, version: "1.4.2" },
      { id: "relay", name: "@ganglion/xacpx-channel-relay", spec: "@ganglion/xacpx-channel-relay@latest", kind: "official", category: "channel", installed: true, enabled: false },
      { id: "web", name: "@ganglion/xacpx-channel-web", spec: "@ganglion/xacpx-channel-web@latest", kind: "official", category: "channel", installed: true, enabled: false },
      { id: "yuanbao", name: "@ganglion/xacpx-channel-yuanbao", spec: "@ganglion/xacpx-channel-yuanbao@latest", kind: "official", category: "channel", installed: false, enabled: false },
    ],
  };

  it("shows the installed pill with no install button for packages the host already has", async () => {
    const { engine: store } = harness({ channels: { channels: [WEIXIN_ROW] }, catalog: () => installedCatalog });
    const wrapper = await mountPlugins(store);
    await wrapper.get('[data-test="plugins-segment-discover"]').trigger("click");
    await flushPromises();

    for (const type of ["weixin", "relay", "web"]) {
      expect(wrapper.get(`[data-test="discover-installed-${type}"]`).text()).toBe("已安装");
      expect(wrapper.find(`[data-test="discover-install-${type}"]`).exists()).toBe(false);
    }
    const weixinRow = wrapper.get('[data-test="discover-row-weixin"]');
    expect(weixinRow.find('[data-test="discover-installed-note-weixin"]').text()).toContain("已安装在本机");
    // Exactly one install path per not-installed row, and none for installed ones.
    expect(wrapper.get('[data-test="discover-row-yuanbao"]').findAll("button").length).toBe(1);
    expect(wrapper.get('[data-test="discover-row-weixin"]').findAll("button").length).toBe(0);
    wrapper.unmount();
  });

  it("still jumps focus to the install button for a package that is not installed", async () => {
    const { engine: store } = harness({ channels: { channels: [YUANBAO_ROW] }, catalog: () => installedCatalog });
    const wrapper = await mountPlugins(store);
    await jumpToDiscover(wrapper, "yuanbao");
    await nextTick();
    await flushPromises();
    const install = wrapper.get('[data-test="discover-install-yuanbao"]').element;
    expect(document.activeElement).toBe(install);
    wrapper.unmount();
  });
});

describe("F1: the discover jump lands focus on the target install button", () => {
  beforeEach(() => { setActivePinia(createPinia()); useLocaleStore().set("zh-CN"); });
  afterEach(() => { document.body.innerHTML = ""; });

  it("focuses the install button once a late catalog has rendered", async () => {
    const catalog = deferred<unknown>();
    const { engine: store } = harness({ catalog: () => catalog.promise });
    const wrapper = await mountPlugins(store);
    await jumpToDiscover(wrapper, "yuanbao");

    // The catalog has not answered yet: nothing is rendered to focus.
    expect(wrapper.find('[data-test="discover-install-yuanbao"]').exists()).toBe(false);

    catalog.resolve(CATALOG);
    await flushPromises();
    await nextTick();
    await flushPromises();

    const install = wrapper.get('[data-test="discover-install-yuanbao"]').element;
    expect(document.activeElement).toBe(install);
    wrapper.unmount();
  });

  it("falls back to the target row when the channel has no install button", async () => {
    // The catalog answers, but without a weixin package: the row renders
    // read-only with no install button.
    const { engine: store } = harness({
      channels: { channels: [WEIXIN_ROW] },
      catalog: () => ({ plugins: [CATALOG.plugins[1]] }),
    });
    const wrapper = await mountPlugins(store);
    await jumpToDiscover(wrapper, "weixin");
    await flushPromises();
    await nextTick();
    await flushPromises();

    // No install button in the catalog: the row itself takes focus instead of BODY.
    expect(wrapper.find('[data-test="discover-install-weixin"]').exists()).toBe(false);
    expect(document.activeElement).toBe(wrapper.get('[data-test="discover-row-weixin"]').element);
    wrapper.unmount();
  });

  it("drops a pending jump when the reader moves focus elsewhere first", async () => {
    const catalog = deferred<unknown>();
    const { engine: store } = harness({ catalog: () => catalog.promise });
    const wrapper = await mountPlugins(store);
    await jumpToDiscover(wrapper, "yuanbao");

    const elsewhere = wrapper.get('[data-test="plugins-segment-discover"]').element as HTMLElement;
    elsewhere.focus();
    catalog.resolve(CATALOG);
    await flushPromises();
    await nextTick();
    await flushPromises();

    expect(document.activeElement).toBe(elsewhere);
    wrapper.unmount();
  });

  it("drops a pending jump when the machine changes before the catalog answers", async () => {
    const machineOne = deferred<unknown>();
    const { engine: store } = harness({
      catalog: (_input, routing) => routing?.instanceId === "i1" ? machineOne.promise : CATALOG,
    });
    store.data.remoteInstances = [
      { instanceId: "i1", online: true, capabilities: [] },
      { instanceId: "i2", online: true, capabilities: [] },
    ];
    const wrapper = await mountPlugins(store, { relay: true, instanceId: "i1" });
    await jumpToDiscover(wrapper, "yuanbao");

    // Switch machines while machine 1's catalog is still in flight.
    await wrapper.setProps({ instanceId: "i2" });
    await flushPromises();
    await nextTick();
    await flushPromises();
    expect(document.activeElement).not.toBe(wrapper.get('[data-test="discover-install-yuanbao"]').element);

    // Machine 1's late answer must not steal focus back.
    machineOne.resolve(CATALOG);
    await flushPromises();
    await nextTick();
    await flushPromises();
    expect(document.activeElement).not.toBe(wrapper.get('[data-test="discover-install-yuanbao"]').element);
    expect(document.activeElement).toBe(document.body);
    wrapper.unmount();
  });
});

// --- IM-055 v2: credential form / enable-disable switch / explicit
// --- verify+cancel wired to the real B2 RPCs, all capability-shaped and
// --- machine-scoped. Old hosts without those RPCs degrade honestly.
const FEISHU_UNCONFIGURED = row({ type: "feishu", accountId: null, enabled: true, configured: false });
const FEISHU_CONFIGURED = row({ type: "feishu", accountId: null, enabled: true, configured: true });
const FEISHU_DISABLED = row({ type: "feishu", accountId: null, enabled: false, configured: true });
const DISCORD_MAIN = row({ type: "discord", accountId: "acct-main", enabled: true, configured: true, connection: { state: "connected" } });
const DISCORD_BACKUP_DISABLED = row({ type: "discord", accountId: "acct-backup", enabled: false, configured: false });
const YUANBAO_UNCONFIGURED = row({ type: "yuanbao", accountId: null, enabled: true, configured: false });
const WEIXIN_ROW2 = row({ type: "weixin", accountId: null, enabled: true, configured: false });
const SNAP = (...channels: ChannelStatusRow[]) => ({ channels });
const SAVE_OK = { ok: true, changed: true, channelCreated: false, accountCreated: false };

async function openChannels(wrapper: Awaited<ReturnType<typeof mountPlugins>>) {
  await wrapper.get('[data-test="plugins-segment-channels"]').trigger("click");
  await flushPromises();
}

describe("IM-055 credential form (save_credentials)", () => {
  beforeEach(() => { setActivePinia(createPinia()); useLocaleStore().set("zh-CN"); });
  afterEach(() => { document.body.innerHTML = ""; });

  it("renders a password form only for installed feishu/discord/yuanbao rows, never weixin/relay/web", async () => {
    const { engine: store } = harness({ channels: SNAP(FEISHU_UNCONFIGURED, DISCORD_BACKUP_DISABLED, WEIXIN_ROW2) });
    const wrapper = await mountPlugins(store);
    await openChannels(wrapper);
    expect(wrapper.find('[data-test="channel-configure-feishu-default"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="channel-configure-discord-acct-backup"]').exists()).toBe(true);
    // Weixin keeps the terminal-only boundary: no form, no configure button.
    expect(wrapper.find('[data-test="channel-configure-weixin-default"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="credentials-form-weixin-default"]').exists()).toBe(false);
    wrapper.unmount();
  });

  it("opens feishu fields as password inputs with no prefilled secrets and submits only non-empty sparse fields", async () => {
    const saved: any[] = [];
    const { engine: store, calls } = harness({
      channels: SNAP(FEISHU_UNCONFIGURED),
      save: (input: any) => { saved.push(input); return SAVE_OK; },
    });
    const wrapper = await mountPlugins(store);
    await openChannels(wrapper);
    await wrapper.get('[data-test="channel-configure-feishu-default"]').trigger("click");
    await flushPromises();
    const appId = wrapper.get('[data-test="credential-appId-feishu-default"]').element as HTMLInputElement;
    const secret = wrapper.get('[data-test="credential-appSecret-feishu-default"]').element as HTMLInputElement;
    expect(appId.type).toBe("text");
    expect(secret.type).toBe("password");
    expect(secret.getAttribute("autocomplete")).toBe("off");
    expect(appId.value).toBe("");
    expect(secret.value).toBe("");
    await wrapper.get('[data-test="credential-appId-feishu-default"]').setValue("cli_fake_app");
    await wrapper.get('[data-test="credential-appSecret-feishu-default"]').setValue("fake_secret_1");
    const listBefore = calls.filter((c) => c.name === "plugin.channel_status.list").length;
    await wrapper.get('[data-test="channel-save-feishu-default"]').trigger("click");
    await flushPromises();
    expect(saved).toEqual([{ type: "feishu", credentials: { appId: "cli_fake_app", appSecret: "fake_secret_1" } }]);
    // Success clears the draft inputs and refreshes the snapshot.
    expect((wrapper.get('[data-test="credential-appId-feishu-default"]').element as HTMLInputElement).value).toBe("");
    expect((wrapper.get('[data-test="credential-appSecret-feishu-default"]').element as HTMLInputElement).value).toBe("");
    expect(wrapper.get('[data-test="channel-save-success-feishu-default"]').text()).toContain("凭据已保存");
    expect(calls.filter((c) => c.name === "plugin.channel_status.list").length).toBeGreaterThan(listBefore);
    wrapper.unmount();
  });

  it("shows 留空保持现有值 on configured rows and sends an empty patch as no-change without an invalid write", async () => {
    const saved: any[] = [];
    const { engine: store } = harness({
      channels: SNAP(FEISHU_CONFIGURED),
      save: (input: any) => { saved.push(input); return { ok: true, changed: false, channelCreated: false, accountCreated: false }; },
    });
    const wrapper = await mountPlugins(store);
    await openChannels(wrapper);
    await wrapper.get('[data-test="channel-configure-feishu-default"]').trigger("click");
    await flushPromises();
    expect(wrapper.get('[data-test="credentials-form-feishu-default"]').text()).toContain("留空保持现有值");
    await wrapper.get('[data-test="channel-save-feishu-default"]').trigger("click");
    await flushPromises();
    // All-empty submit is a clear prompt, never an RPC write.
    expect(saved).toEqual([]);
    expect(wrapper.get('[data-test="channel-save-hint-feishu-default"]').text()).toContain("没有需要保存的更改");
    wrapper.unmount();
  });

  it("maps save error codes to inline guidance, keeps non-secret draft, clears secrets and focuses the first field", async () => {
    const { engine: store } = harness({
      channels: SNAP(FEISHU_UNCONFIGURED),
      save: () => ({ ok: false, errorCode: "invalid-credentials" }),
    });
    const wrapper = await mountPlugins(store);
    await openChannels(wrapper);
    await wrapper.get('[data-test="channel-configure-feishu-default"]').trigger("click");
    await flushPromises();
    await wrapper.get('[data-test="credential-appId-feishu-default"]').setValue("cli_fake_app");
    await wrapper.get('[data-test="credential-appSecret-feishu-default"]').setValue("fake_secret_1");
    await wrapper.get('[data-test="channel-save-feishu-default"]').trigger("click");
    await flushPromises();
    expect(wrapper.get('[data-test="channel-save-error-feishu-default"]').text()).toContain("凭据不完整");
    // Non-secret draft is retained for correction; the secret is cleared.
    expect((wrapper.get('[data-test="credential-appId-feishu-default"]').element as HTMLInputElement).value).toBe("cli_fake_app");
    expect((wrapper.get('[data-test="credential-appSecret-feishu-default"]').element as HTMLInputElement).value).toBe("");
    // IM-058 F1: focus must land exactly on the first field, never BODY.
    // (The error node carries tabindex="-1" so the fallback can focus too.)
    expect(document.activeElement).toBe(wrapper.get('[data-test="credential-appId-feishu-default"]').element);
    wrapper.unmount();
  });

  it("never shows a credential form for a not-installed yuanbao row", async () => {
    const { engine: store } = harness({ channels: SNAP(row({ type: "yuanbao", installed: "not_installed", enabled: false, configured: false })) });
    const wrapper = await mountPlugins(store);
    await openChannels(wrapper);
    expect(wrapper.find('[data-test="channel-configure-yuanbao-default"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="channel-goto-discover-yuanbao-default"]').exists()).toBe(true);
    wrapper.unmount();
  });
});

describe("IM-055 enable/disable switch (set_enabled)", () => {
  beforeEach(() => { setActivePinia(createPinia()); useLocaleStore().set("zh-CN"); });
  afterEach(() => { document.body.innerHTML = ""; });

  it("renders account switches for installed IM rows and none for relay/web", async () => {
    const { engine: store } = harness({
      channels: SNAP(FEISHU_CONFIGURED, row({ type: "relay" }), row({ type: "web" })),
      setEnabled: () => ({ ok: true, changed: true }),
    });
    const wrapper = await mountPlugins(store);
    await openChannels(wrapper);
    expect(wrapper.find('[data-test="channel-enabled-feishu-default"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="channel-enabled-relay-default"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="channel-enabled-web-default"]').exists()).toBe(false);
    wrapper.unmount();
  });

  it("toggles account level for multi-account channels and channel level for single/null", async () => {
    const seen: any[] = [];
    const { engine: store } = harness({
      channels: SNAP(DISCORD_MAIN, FEISHU_CONFIGURED),
      setEnabled: (input: any) => { seen.push(input); return { ok: true, changed: true }; },
    });
    const wrapper = await mountPlugins(store);
    await openChannels(wrapper);
    await wrapper.get('[data-test="channel-enabled-discord-acct-main"]').trigger("click");
    await flushPromises();
    await wrapper.get('[data-test="channel-enabled-feishu-default"]').trigger("click");
    await flushPromises();
    expect(seen).toEqual([
      { type: "discord", accountId: "acct-main", enabled: false },
      { type: "feishu", enabled: false },
    ]);
    wrapper.unmount();
  });

  it("rolls the switch back and guides recovery on last-enabled refusal", async () => {
    const { engine: store } = harness({
      channels: SNAP(FEISHU_CONFIGURED),
      setEnabled: () => ({ ok: false, errorCode: "last-enabled-account" }),
    });
    const wrapper = await mountPlugins(store);
    await openChannels(wrapper);
    const sw = wrapper.get('[data-test="channel-enabled-feishu-default"]');
    expect(sw.attributes("aria-checked")).toBe("true");
    await sw.trigger("click");
    await flushPromises();
    expect(wrapper.get('[data-test="channel-enabled-feishu-default"]').attributes("aria-checked")).toBe("true");
    expect(wrapper.get('[data-test="channel-toggle-error-feishu-default"]').text()).toContain("必须保留至少一个已启用的渠道或账号");
    wrapper.unmount();
  });

  it("rolls back with not-configured guidance pointing at credential setup", async () => {
    const { engine: store } = harness({
      channels: SNAP(FEISHU_UNCONFIGURED),
      setEnabled: () => ({ ok: false, errorCode: "not-configured" }),
    });
    const wrapper = await mountPlugins(store);
    await openChannels(wrapper);
    await wrapper.get('[data-test="channel-enabled-feishu-default"]').trigger("click");
    await flushPromises();
    expect(wrapper.get('[data-test="channel-toggle-error-feishu-default"]').text()).toContain("先完成凭据配置");
    wrapper.unmount();
  });
});

describe("IM-055 explicit verify + cancel", () => {
  beforeEach(() => { setActivePinia(createPinia()); useLocaleStore().set("zh-CN"); });
  afterEach(() => { document.body.innerHTML = ""; });

  it("renders verify only for installed enabled configured feishu/discord", async () => {
    const { engine: store } = harness({
      channels: SNAP(FEISHU_CONFIGURED, DISCORD_MAIN, YUANBAO_UNCONFIGURED, WEIXIN_ROW2, FEISHU_DISABLED),
      verify: () => ({ type: "feishu", accountId: null, outcome: "verified", verifiedAt: 1 }),
    });
    const wrapper = await mountPlugins(store);
    await openChannels(wrapper);
    expect(wrapper.find('[data-test="channel-verify-feishu-default"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="channel-verify-discord-acct-main"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="channel-verify-yuanbao-default"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="channel-verify-weixin-default"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="channel-verify-feishu-default"]').exists()).toBe(true);
    wrapper.unmount();
  });

  it("verifies with a unique operationId, shows busy + cancel, then maps the outcome and refreshes", async () => {
    const verifyInput: any[] = [];
    const { engine: store, calls } = harness({
      channels: SNAP(DISCORD_MAIN),
      verify: (input: any) => { verifyInput.push(input); return { type: "discord", accountId: "acct-main", outcome: "verified", verifiedAt: 42, operationId: input.operationId }; },
    });
    const wrapper = await mountPlugins(store);
    await openChannels(wrapper);
    const listBefore = calls.filter((c) => c.name === "plugin.channel_status.list").length;
    await wrapper.get('[data-test="channel-verify-discord-acct-main"]').trigger("click");
    await flushPromises();
    expect(verifyInput.length).toBe(1);
    expect(String(verifyInput[0].operationId).length).toBeGreaterThan(0);
    expect(verifyInput[0]).toMatchObject({ type: "discord", accountId: "acct-main" });
    expect(wrapper.get('[data-test="channel-verify-result-discord-acct-main"]').text()).toContain("验证通过");
    expect(calls.filter((c) => c.name === "plugin.channel_status.list").length).toBeGreaterThan(listBefore);
    wrapper.unmount();
  });

  it("cancels an in-flight probe by operationId and never labels it a failure", async () => {
    const probe = deferred<any>();
    const cancelSeen: any[] = [];
    const { engine: store } = harness({
      channels: SNAP(DISCORD_MAIN),
      verify: (input: any) => probe.promise.then(() => ({ type: "discord", accountId: "acct-main", outcome: "cancelled", operationId: input.operationId })),
      cancel: (input: any) => { cancelSeen.push(input); return { type: "discord", accountId: "acct-main", operationId: input.operationId, cancelled: true }; },
    });
    const wrapper = await mountPlugins(store);
    await openChannels(wrapper);
    await wrapper.get('[data-test="channel-verify-discord-acct-main"]').trigger("click");
    await flushPromises();
    // In-flight: the real cancel affordance is present.
    expect(wrapper.find('[data-test="channel-verify-cancel-discord-acct-main"]').exists()).toBe(true);
    await wrapper.get('[data-test="channel-verify-cancel-discord-acct-main"]').trigger("click");
    await flushPromises();
    expect(cancelSeen.length).toBe(1);
    expect(cancelSeen[0]).toMatchObject({ type: "discord", accountId: "acct-main" });
    expect(String(cancelSeen[0].operationId).length).toBeGreaterThan(0);
    probe.resolve(null);
    await flushPromises();
    const result = wrapper.get('[data-test="channel-verify-result-discord-acct-main"]').text();
    expect(result).toContain("已取消");
    expect(result).not.toContain("失败");
    wrapper.unmount();
  });
});

describe("IM-055 machine switch safety", () => {
  beforeEach(() => { setActivePinia(createPinia()); useLocaleStore().set("zh-CN"); });
  afterEach(() => { document.body.innerHTML = ""; });

  it("clears credential drafts and copied hints immediately on machine change", async () => {
    const { engine: store } = harness({
      channels: SNAP(FEISHU_UNCONFIGURED, WEIXIN_ROW2),
      save: () => SAVE_OK,
    });
    store.data.remoteInstances = [
      { instanceId: "i1", online: true, capabilities: [] } as any,
      { instanceId: "i2", online: true, capabilities: [] } as any,
    ];
    const wrapper = await mountPlugins(store, { relay: true, instanceId: "i1" });
    await openChannels(wrapper);
    await wrapper.get('[data-test="channel-configure-feishu-default"]').trigger("click");
    await flushPromises();
    await wrapper.get('[data-test="credential-appId-feishu-default"]').setValue("machine-a-secret-app");
    await wrapper.get('[data-test="credential-appSecret-feishu-default"]').setValue("machine-a-secret");
    await wrapper.get('[data-test="channel-weixin-copy-default"]').trigger("click");
    await flushPromises();
    expect(wrapper.text()).toContain("命令已复制");
    await wrapper.setProps({ instanceId: "i2" });
    await flushPromises();
    // Draft input for machine A is gone with the machine; no A secret survives.
    expect(wrapper.find('[data-test="credential-appSecret-feishu-default"]').exists()).toBe(false);
    expect(wrapper.text()).not.toContain("命令已复制");
    wrapper.unmount();
  });

  it("degrades honestly when the host has no write RPCs (old host)", async () => {
    const { engine: store } = harness({ channels: SNAP(FEISHU_CONFIGURED) });
    const wrapper = await mountPlugins(store);
    await openChannels(wrapper);
    expect(wrapper.find('[data-test="channels-setting"]').exists()).toBe(true);
    // P10 row still renders its pill; no crash, no fake success.
    expect(wrapper.get('[data-test="channel-pill-feishu-default"]').text()).toContain("未验证");
    wrapper.unmount();
  });
});

// --- IM-059: a successful save/switch/verify refreshes via load(). That
// --- refresh must not strand the row busy forever (the old single epoch
// --- advanced under the write's finally guard), a same-machine manual
// --- refresh during an in-flight write must not break it either, and an
// --- explicit manual refresh clears stale success feedback. Internal
// --- post-write refreshes keep the just-earned feedback.
describe("IM-059 busy clears after write success", () => {
  beforeEach(() => { setActivePinia(createPinia()); useLocaleStore().set("zh-CN"); });
  afterEach(() => { document.body.innerHTML = ""; });

  it("save success clears busy (button usable, no 保存中…) and a second save succeeds", async () => {
    const saved: any[] = [];
    const { engine: store } = harness({
      channels: SNAP(FEISHU_UNCONFIGURED),
      save: (input: any) => { saved.push(input); return SAVE_OK; },
    });
    const wrapper = await mountPlugins(store);
    await openChannels(wrapper);
    await wrapper.get('[data-test="channel-configure-feishu-default"]').trigger("click");
    await flushPromises();
    await wrapper.get('[data-test="credential-appId-feishu-default"]').setValue("cli_fake_app");
    await wrapper.get('[data-test="credential-appSecret-feishu-default"]').setValue("fake_secret_1");
    await wrapper.get('[data-test="channel-save-feishu-default"]').trigger("click");
    await flushPromises();
    expect(wrapper.get('[data-test="channel-save-success-feishu-default"]').text()).toContain("凭据已保存");
    // Busy must be gone: no stuck 保存中…, submit button enabled again.
    expect(wrapper.text()).not.toContain("保存中");
    expect((wrapper.get('[data-test="channel-save-feishu-default"]').element as HTMLButtonElement).disabled).toBe(false);
    // Second consecutive save goes through with a fresh sparse patch.
    await wrapper.get('[data-test="credential-appId-feishu-default"]').setValue("cli_fake_app_2");
    await wrapper.get('[data-test="credential-appSecret-feishu-default"]').setValue("fake_secret_2");
    await wrapper.get('[data-test="channel-save-feishu-default"]').trigger("click");
    await flushPromises();
    expect(saved.length).toBe(2);
    expect(saved[1]).toEqual({ type: "feishu", credentials: { appId: "cli_fake_app_2", appSecret: "fake_secret_2" } });
    expect(wrapper.text()).not.toContain("保存中");
    wrapper.unmount();
  });

  it("switch success clears busy (switch enabled) and a second toggle succeeds", async () => {
    const seen: any[] = [];
    const { engine: store } = harness({
      channels: SNAP(FEISHU_CONFIGURED),
      setEnabled: (input: any) => { seen.push(input); return { ok: true, changed: true }; },
    });
    const wrapper = await mountPlugins(store);
    await openChannels(wrapper);
    await wrapper.get('[data-test="channel-enabled-feishu-default"]').trigger("click");
    await flushPromises();
    expect(wrapper.get('[data-test="channel-toggle-success-feishu-default"]').text()).toContain("配置已更新");
    const sw = wrapper.get('[data-test="channel-enabled-feishu-default"]');
    expect((sw.element as HTMLElement).getAttribute("aria-disabled")).not.toBe("true");
    expect(sw.attributes("disabled")).toBeUndefined();
    // Second toggle (snapshot still enabled=true in this static harness) sends again.
    await wrapper.get('[data-test="channel-enabled-feishu-default"]').trigger("click");
    await flushPromises();
    expect(seen.length).toBe(2);
    wrapper.unmount();
  });

  it("verify completion restores the verify button (cancel gone, not 验证中…) and a second verify gets a new operationId", async () => {
    const inputs: any[] = [];
    const { engine: store } = harness({
      channels: SNAP(DISCORD_MAIN),
      verify: (input: any) => { inputs.push(input); return { type: "discord", accountId: "acct-main", outcome: "verified", verifiedAt: 42, operationId: input.operationId }; },
    });
    const wrapper = await mountPlugins(store);
    await openChannels(wrapper);
    await wrapper.get('[data-test="channel-verify-discord-acct-main"]').trigger("click");
    await flushPromises();
    expect(wrapper.get('[data-test="channel-verify-result-discord-acct-main"]').text()).toContain("验证通过");
    // Busy cleared: verify button back, cancel + stuck 验证中… gone.
    expect(wrapper.find('[data-test="channel-verify-discord-acct-main"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="channel-verify-cancel-discord-acct-main"]').exists()).toBe(false);
    expect(wrapper.text()).not.toContain("验证中");
    await wrapper.get('[data-test="channel-verify-discord-acct-main"]').trigger("click");
    await flushPromises();
    expect(inputs.length).toBe(2);
    expect(inputs[1].operationId).not.toBe(inputs[0].operationId);
    expect(wrapper.find('[data-test="channel-verify-discord-acct-main"]').exists()).toBe(true);
    wrapper.unmount();
  });

  it("manual refresh during an in-flight verify does not strand it; the probe settles normally", async () => {
    const probe = deferred<any>();
    const { engine: store } = harness({
      channels: SNAP(DISCORD_MAIN),
      verify: (input: any) => probe.promise.then(() => ({ type: "discord", accountId: "acct-main", outcome: "verified", verifiedAt: 7, operationId: input.operationId })),
    });
    const wrapper = await mountPlugins(store);
    await openChannels(wrapper);
    await wrapper.get('[data-test="channel-verify-discord-acct-main"]').trigger("click");
    await flushPromises();
    expect(wrapper.find('[data-test="channel-verify-cancel-discord-acct-main"]').exists()).toBe(true);
    // Explicit same-machine refresh while the probe is in flight.
    await wrapper.get('[data-test="channels-refresh"]').trigger("click");
    await flushPromises();
    probe.resolve(null);
    await flushPromises();
    expect(wrapper.get('[data-test="channel-verify-result-discord-acct-main"]').text()).toContain("验证通过");
    expect(wrapper.find('[data-test="channel-verify-discord-acct-main"]').exists()).toBe(true);
    expect(wrapper.text()).not.toContain("验证中");
    wrapper.unmount();
  });

  it("explicit refresh clears stale save/switch feedback but the internal post-save refresh keeps it", async () => {
    const { engine: store } = harness({
      channels: SNAP(FEISHU_CONFIGURED),
      save: () => SAVE_OK,
      setEnabled: () => ({ ok: true, changed: true }),
    });
    const wrapper = await mountPlugins(store);
    await openChannels(wrapper);
    await wrapper.get('[data-test="channel-configure-feishu-default"]').trigger("click");
    await flushPromises();
    await wrapper.get('[data-test="credential-appId-feishu-default"]').setValue("cli_fake_app");
    await wrapper.get('[data-test="channel-save-feishu-default"]').trigger("click");
    await flushPromises();
    // Internal post-save load must NOT wipe the success just earned.
    expect(wrapper.find('[data-test="channel-save-success-feishu-default"]').exists()).toBe(true);
    await wrapper.get('[data-test="channel-enabled-feishu-default"]').trigger("click");
    await flushPromises();
    expect(wrapper.find('[data-test="channel-toggle-success-feishu-default"]').exists()).toBe(true);
    // Explicit manual refresh: stale success copy clears.
    await wrapper.get('[data-test="channels-refresh"]').trigger("click");
    await flushPromises();
    expect(wrapper.find('[data-test="channel-save-success-feishu-default"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="channel-toggle-success-feishu-default"]').exists()).toBe(false);
    wrapper.unmount();
  });
});

describe("IM-063 two-bit enable/disable sequence", () => {
  beforeEach(() => { setActivePinia(createPinia()); useLocaleStore().set("zh-CN"); });
  afterEach(() => { document.body.innerHTML = ""; });
  // One stable snapshot object per test: the component treats a new
  // channels array identity as a machine switch (IM-059 load guard), so
  // the stub flips the row in place instead of returning fresh objects.
  const live = (...rows: ChannelStatusRow[]) => ({ channels: rows });

  it("1) newly saved channel: account-level then channel-level enable lights the switch and the verify button", async () => {
    const seen: any[] = [];
    const rowOff = row({ type: "feishu", accountId: "acct-main", enabled: false, configured: true });
    const snap = live(rowOff);
    const { engine: store } = harness({
      channels: snap,
      setEnabled: (input: any) => {
        seen.push(input);
        if (!input.accountId && input.enabled === true) rowOff.enabled = true;
        return { ok: true, changed: true };
      },
      verify: () => ({ type: "feishu", accountId: "acct-main", outcome: "verified", verifiedAt: 1 }),
    });
    const wrapper = await mountPlugins(store);
    await openChannels(wrapper);
    const sw = wrapper.get('[data-test="channel-enabled-feishu-acct-main"]');
    expect(sw.attributes("aria-checked")).toBe("false");
    expect(wrapper.find('[data-test="channel-verify-feishu-acct-main"]').exists()).toBe(false);
    await sw.trigger("click");
    await flushPromises();
    expect(seen).toEqual([
      { type: "feishu", accountId: "acct-main", enabled: true },
      { type: "feishu", enabled: true },
    ]);
    expect(wrapper.get('[data-test="channel-enabled-feishu-acct-main"]').attributes("aria-checked")).toBe("true");
    expect(wrapper.find('[data-test="channel-verify-feishu-acct-main"]').exists()).toBe(true);
    expect(wrapper.get('[data-test="channel-toggle-success-feishu-acct-main"]').text()).toContain("配置已更新");
    wrapper.unmount();
  });

  it("2) single-account named channel: last-enabled-account at account level falls back to channel-level disable and closes", async () => {
    const seen: any[] = [];
    const rowOn = row({ type: "feishu", accountId: "acct-main", enabled: true, configured: true });
    const snap = live(rowOn);
    const { engine: store } = harness({
      channels: snap,
      setEnabled: (input: any) => {
        seen.push(input);
        if (input.accountId) return { ok: false, errorCode: "last-enabled-account" };
        rowOn.enabled = false;
        return { ok: true, changed: true };
      },
    });
    const wrapper = await mountPlugins(store);
    await openChannels(wrapper);
    await wrapper.get('[data-test="channel-enabled-feishu-acct-main"]').trigger("click");
    await flushPromises();
    expect(seen).toEqual([
      { type: "feishu", accountId: "acct-main", enabled: false },
      { type: "feishu", enabled: false },
    ]);
    expect(wrapper.get('[data-test="channel-enabled-feishu-acct-main"]').attributes("aria-checked")).toBe("false");
    expect(wrapper.get('[data-test="channel-toggle-success-feishu-acct-main"]').text()).toContain("配置已更新");
    wrapper.unmount();
  });

  it("2b) single-account disable where channel-level also refuses rolls back with the channel error", async () => {
    const seen: any[] = [];
    const { engine: store } = harness({
      channels: SNAP(row({ type: "feishu", accountId: "acct-main", enabled: true, configured: true })),
      setEnabled: (input: any) => {
        seen.push(input);
        return input.accountId
          ? { ok: false, errorCode: "last-enabled-account" }
          : { ok: false, errorCode: "last-enabled-channel" };
      },
    });
    const wrapper = await mountPlugins(store);
    await openChannels(wrapper);
    await wrapper.get('[data-test="channel-enabled-feishu-acct-main"]').trigger("click");
    await flushPromises();
    expect(seen).toEqual([
      { type: "feishu", accountId: "acct-main", enabled: false },
      { type: "feishu", enabled: false },
    ]);
    expect(wrapper.get('[data-test="channel-enabled-feishu-acct-main"]').attributes("aria-checked")).toBe("true");
    expect(wrapper.get('[data-test="channel-toggle-error-feishu-acct-main"]').text()).toContain("必须保留至少一个已启用的渠道或账号");
    wrapper.unmount();
  });

  it("3a) multi-account: enabling a second account while one is enabled sends no extra channel-level call", async () => {
    const seen: any[] = [];
    const { engine: store } = harness({
      channels: SNAP(
        row({ type: "discord", accountId: "acct-main", enabled: true, configured: true }),
        row({ type: "discord", accountId: "acct-backup", enabled: false, configured: true }),
      ),
      setEnabled: (input: any) => { seen.push(input); return { ok: true, changed: true }; },
    });
    const wrapper = await mountPlugins(store);
    await openChannels(wrapper);
    await wrapper.get('[data-test="channel-enabled-discord-acct-backup"]').trigger("click");
    await flushPromises();
    expect(seen).toEqual([{ type: "discord", accountId: "acct-backup", enabled: true }]);
    expect(wrapper.get('[data-test="channel-toggle-success-discord-acct-backup"]').text()).toContain("配置已更新");
    wrapper.unmount();
  });

  it("3b) multi-account: disabling the last enabled account keeps the last-enabled-account refusal (no channel fallback)", async () => {
    const seen: any[] = [];
    const { engine: store } = harness({
      channels: SNAP(
        row({ type: "discord", accountId: "acct-main", enabled: true, configured: true }),
        row({ type: "discord", accountId: "acct-backup", enabled: false, configured: true }),
      ),
      setEnabled: (input: any) => { seen.push(input); return { ok: false, errorCode: "last-enabled-account" }; },
    });
    const wrapper = await mountPlugins(store);
    await openChannels(wrapper);
    await wrapper.get('[data-test="channel-enabled-discord-acct-main"]').trigger("click");
    await flushPromises();
    expect(seen).toEqual([{ type: "discord", accountId: "acct-main", enabled: false }]);
    expect(wrapper.get('[data-test="channel-enabled-discord-acct-main"]').attributes("aria-checked")).toBe("true");
    expect(wrapper.get('[data-test="channel-toggle-error-discord-acct-main"]').text()).toContain("必须保留至少一个已启用的渠道或账号");
    wrapper.unmount();
  });

  it("4) second-step channel-level failure rolls back and refreshes the snapshot", async () => {
    const seen: any[] = [];
    const { engine: store, calls } = harness({
      channels: SNAP(row({ type: "feishu", accountId: "acct-main", enabled: false, configured: true })),
      setEnabled: (input: any) => {
        seen.push(input);
        return input.accountId ? { ok: true, changed: true } : { ok: false, errorCode: "invalid-config" };
      },
    });
    const wrapper = await mountPlugins(store);
    await openChannels(wrapper);
    const listBefore = calls.filter((c) => c.name === "plugin.channel_status.list").length;
    await wrapper.get('[data-test="channel-enabled-feishu-acct-main"]').trigger("click");
    await flushPromises();
    expect(seen).toEqual([
      { type: "feishu", accountId: "acct-main", enabled: true },
      { type: "feishu", enabled: true },
    ]);
    expect(wrapper.get('[data-test="channel-enabled-feishu-acct-main"]').attributes("aria-checked")).toBe("false");
    expect(wrapper.get('[data-test="channel-toggle-error-feishu-acct-main"]').text()).toContain("配置不完整");
    expect(calls.filter((c) => c.name === "plugin.channel_status.list").length).toBeGreaterThan(listBefore);
    wrapper.unmount();
  });

  it("4b) machine switch between the two steps discards the sequence: no step-2 call to the new machine, no stale state write", async () => {
    const probe = deferred<any>();
    const seen: any[] = [];
    const { engine: store } = harness({
      channels: SNAP(row({ type: "feishu", accountId: "acct-main", enabled: false, configured: true })),
      setEnabled: (input: any) => {
        seen.push(input);
        if (input.accountId) return probe.promise.then(() => ({ ok: true, changed: true }));
        return { ok: true, changed: true };
      },
    });
    store.data.remoteInstances = [
      { instanceId: "i1", online: true, capabilities: [] } as any,
      { instanceId: "i2", online: true, capabilities: [] } as any,
    ];
    const wrapper = await mountPlugins(store, { relay: true, instanceId: "i1" });
    await openChannels(wrapper);
    await wrapper.get('[data-test="channel-enabled-feishu-acct-main"]').trigger("click");
    await flushPromises();
    // Step 1 is still in flight on machine i1. Switching machines must
    // discard the whole sequence: step 2 never goes to machine i2.
    await wrapper.setProps({ instanceId: "i2" });
    await flushPromises();
    probe.resolve(null);
    await flushPromises();
    expect(seen).toEqual([{ type: "feishu", accountId: "acct-main", enabled: true }]);
    expect(wrapper.text()).not.toContain("配置已更新");
    wrapper.unmount();
  });
});
