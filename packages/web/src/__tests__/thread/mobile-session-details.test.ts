import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import { nextTick } from "vue";
import MobileSessionDetailsSheet from "../../components/MobileSessionDetailsSheet.vue";
import ThreadPane from "../../thread/ThreadPane.vue";
import ThreadSwitchControl from "../../thread/ThreadSwitchControl.vue";
import WorkbenchShell from "../../thread/WorkbenchShell.vue";
import { PLUGIN_UI_HOST_KEY, PluginUIHost } from "../../thread/plugin-ui";
import { createThreadEngine, scopeKey } from "../../thread/store";
import { KIND_ADAPTERS } from "../../thread/kind-adapters";
import { modalLayers } from "../../lib/mobile-back";
import { deferred, fakeClient, makeEvent, makeRuntimeStatus, makeThread, makeWorkspace } from "./helpers";

const scope = { instanceId: "i1", threadId: "t1" };
const select = (id: string) => `[data-test="${id}"]`;
const sheetSelector = select("mobile-session-details-sheet");
const plugin = {
  id: "test-ui", name: "Test UI", version: "1.0.0", enabled: true,
  revision: 1, webRevision: 1, webAssetUrl: "/test-ui.js", rpcs: [],
};

function setup(withUsage = true) {
  const thread = makeThread({ id: "t1", title: "Ship", workspaceId: "w1", switchTarget: { agent: "codex", model: "gpt-5" } });
  const fake = fakeClient({
    "remote.instances.list": () => ({ instances: [makeRuntimeStatus("i1", { name: "Workbench fixture" })] }),
    "threads.list": () => ({ items: [thread] }),
    "threads.get": () => ({ thread }),
    "threads.timeline.get": () => ({ events: [], hasMore: false, clearEpoch: 0, revision: 1 }),
    "workspaces.list": () => ({ workspaces: [makeWorkspace()] }),
    "threads.switch.set": () => { throw new Error("Model is unavailable on this machine"); },
    "plugins.list": () => ({ plugins: [plugin] }),
    "plugin.market.catalog": () => ({ plugins: [] }),
    "plugin.usage.get": () => ({ usage: withUsage ? { contextTokens: 80, contextWindow: 200, cost: { amount: 0.125, currency: "USD" } } : null }),
    // The mobile sheet shares the desktop-entry probe; answer it here so the
    // Desktop row is present (7 Open rows + the plugin-gated Create row).
    "plugin.desktop_stream.status": () => ({
      available: true, platform: "linux",
      capture: { supported: true, backend: "x11grab" },
      encoder: { present: true, version: "6.1.1" },
      codec: "image/jpeg", mode: "encoded",
      profile: { quality: "relay", maxBitrateKbps: 1_500, maxFps: 15, maxEdge: 1_280, jpegQuality: 7 },
      frameBudgetBytes: 12_500, wireBudgetBytes: 12_500, wireBytesPerSecond: 187_500,
      transports: ["direct", "relay", "screenshots"], leaseRequired: true, screenshotIntervalMs: 1_000,
    }),
  });
  const store = createThreadEngine(fake.client);
  store.ensurePane(scope).thread = thread;
  return store;
}

interface DetailOptions {
  workspaces?: ReturnType<typeof makeWorkspace>[];
  events?: ReturnType<typeof makeEvent>[];
  running?: boolean;
  locale?: string;
  members?: Array<{ id: string; name?: string; enabled?: boolean; retired?: boolean }>;
  description?: string;
  /** Override for `plugin.desktop_stream.status` (desktop-entry probe). */
  desktopStatus?: () => unknown;
  /** When set, registers a `plugin.collab.list` handler (collab-entry probe). */
  collabList?: () => unknown;
}

async function detailStore(thread: ReturnType<typeof makeThread>, options: DetailOptions = {}) {
  const fake = fakeClient({
    "remote.instances.list": () => ({ instances: [makeRuntimeStatus("i1", { name: "LEGION" })] }),
    "threads.list": () => ({ items: [thread] }),
    "workspaces.list": () => ({ workspaces: options.workspaces ?? [] }),
    "plugin.usage.get": () => ({ usage: null }),
    ...(options.collabList ? { "plugin.collab.list": options.collabList } : {}),
    "plugin.desktop_stream.status": options.desktopStatus ?? (() => ({
      available: true,
      capture: { supported: true, backend: "x11grab" },
      encoder: { present: true, version: "6.1.1" },
    })),
  });
  const store = createThreadEngine(fake.client);
  const pane = store.ensurePane(scope);
  pane.thread = thread;
  pane.events = options.events ?? [];
  if (options.running) store.data.activeTurns[scopeKey(scope)] = { scope, turnId: "turn-1", state: "running" };
  await store.loadRemoteInstances(true);
  return store;
}

function mountDetails(store: ReturnType<typeof createThreadEngine>, thread: ReturnType<typeof makeThread>, options: DetailOptions = {}) {
  return mount(MobileSessionDetailsSheet, {
    attachTo: document.body,
    props: {
      store,
      scope,
      thread,
      adapter: KIND_ADAPTERS[thread.kind],
      driver: thread.executionDriver ?? "codex",
      description: options.description ?? "",
      members: options.members ?? [],
      usage: null,
      usageSource: "none",
      inboxCount: 0,
      locale: options.locale ?? "en",
    },
  });
}

function toolEvent(seq: number, input: Record<string, unknown>, output: Record<string, unknown> = {}) {
  return makeEvent("bot-1", seq, {
    kind: "message",
    payload: {
      stream: {
        type: "prompt.tool_event",
        event: { toolCallId: `tool-${seq}`, title: "Edit", kind: "edit", status: "success", rawInput: input, rawOutput: output },
      },
    } as never,
  });
}

function privateBot(overrides: { disabled?: boolean; archived?: boolean } = {}) {
  const thread = makeThread({
    id: "bot-1",
    title: "Atlas",
    kind: "direct",
    workspaceId: "w-bot",
    executionInstanceId: "i1",
    executionDriver: "codex",
    switchTarget: { agent: "codex", model: "gpt-5", effort: "high" },
    ...(overrides.archived ? { status: "archived" as const } : {}),
  });
  Object.assign(thread, { settings: {
    persona: "Release captain",
    ...(overrides.disabled ? { botDisabled: true } : {}),
    botWorkspace: { workspaceId: "w-bot", name: "atlas-private", path: "/plugins/plugin-bot-lifecycle/workspaces/bot-1", managed: true },
    linkedWorkspaces: ["w2", "w3", "w-bot", "w-missing"],
  } });
  return thread;
}

afterEach(() => {
  window.innerWidth = 1280;
  window.history.replaceState({}, "", "/");
});

describe("mobile session details", () => {
  it.each([true, false])("keeps plugin actions and usage extensions with usage available: %s", async (withUsage) => {
    const store = setup(withUsage);
    const host = new PluginUIHost({
      store,
      safeMode: false,
      getState: () => ({ activeScope: scope, activeView: null, safeMode: false, locale: "en", theme: "light" }),
      loadModule: async () => ({ activate(ui) {
        ui.slot("pane.header.actions", (element, context) => { element.textContent = `Action for ${context.scope?.threadId}`; });
        ui.slot("thread.usage", (element) => { element.textContent = "Usage extension"; });
      } }),
    });
    await host.refresh();
    const wrapper = mount(ThreadPane, {
      attachTo: document.body,
      props: { scope, store, autoLoad: false, mobileChrome: true, mobileDetailsOpen: true },
      global: { provide: { [PLUGIN_UI_HOST_KEY]: host } },
    });
    onTestFinished(() => { wrapper.unmount(); host.dispose(); });
    await flushPromises();

    const sheet = document.querySelector(sheetSelector)!;
    const card = sheet.querySelector(select("mobile-session-usage-card"))!;
    expect(card.textContent).toContain("Ship");
    expect(card.querySelector(select("mobile-session-kind"))?.textContent).toContain("Session");
    expect(card.textContent).toContain("gpt-5");
    expect(card.querySelector(select("mobile-session-workspace"))?.textContent).toBe("/repo");
    expect(card.querySelectorAll('[data-plugin-slot="thread.usage"]')).toHaveLength(1);
    expect(card.textContent).toContain("Usage extension");
    expect(card.querySelector(select("usage-percent"))?.textContent).toBe(withUsage ? "40%" : undefined);
    if (withUsage) expect(card.querySelector(select("usage-cost"))?.textContent).toContain("0.125");
    expect(sheet.querySelector('[data-plugin-slot="pane.header.actions"]')?.textContent).toContain("Action for t1");
    expect(wrapper.find('[data-plugin-slot="pane.header.actions"]').exists()).toBe(false);
    expect(sheet.querySelectorAll(`${select("mobile-session-open")} button`)).toHaveLength(8);
    expect(sheet.querySelector(`${select("mobile-session-conversation")} ${select("thread-delete")}`)?.classList).toContain("is-danger");
  });

  it("shows an alert inside the mobile transcript when the model switch is rejected", async () => {
    const wrapper = mount(ThreadPane, {
      attachTo: document.body,
      props: { scope, store: setup(), autoLoad: false, mobileChrome: true },
    });
    onTestFinished(() => wrapper.unmount());
    await flushPromises();
    expect(wrapper.find(select("thread-switch-error")).exists()).toBe(false);
    wrapper.getComponent(ThreadSwitchControl).vm.$emit("apply", { agent: "codex", model: "unavailable-model" });
    await flushPromises();
    const alert = wrapper.get(`${select("thread-timeline")} ${select("thread-switch-error")}`);
    expect(alert.isVisible()).toBe(true);
    expect(alert.attributes("role")).toBe("alert");
    expect(alert.text()).toContain("Model is unavailable on this machine");
    expect(wrapper.get(select("thread-header")).classes()).toContain("thread-header-anchor");
  });

  it("preserves explicit thread.header replacements on mobile", async () => {
    const store = setup();
    const host = new PluginUIHost({
      store,
      safeMode: false,
      getState: () => ({ activeScope: scope, activeView: null, safeMode: false, locale: "en", theme: "light" }),
      loadModule: async () => ({ activate(ui) {
        ui.override("thread.header", (element) => { element.textContent = "Custom mobile header"; });
        ui.slot("pane.banner", (element) => { element.textContent = "Session banner"; });
      } }),
    });
    await host.refresh();
    const wrapper = mount(ThreadPane, {
      props: { scope, store, autoLoad: false, mobileChrome: true },
      global: { provide: { [PLUGIN_UI_HOST_KEY]: host } },
    });
    onTestFinished(() => { wrapper.unmount(); host.dispose(); });
    await flushPromises();
    const transcript = wrapper.get(select("thread-timeline"));
    expect(transcript.get('[data-plugin-slot="thread.header"]').text()).toBe("Custom mobile header");
    expect(transcript.get('[data-plugin-slot="pane.banner"]').text()).toBe("Session banner");
    expect(wrapper.find(select("thread-header")).exists()).toBe(false);
  });

  it("offers the collaboration hub from details only when the collab plugin answers", async () => {
    const thread = makeThread({ id: "t1", title: "Ship", workspaceId: "w1" });
    const store = await detailStore(thread, { collabList: () => ({ envelopes: [] }) });
    const wrapper = mountDetails(store, thread);
    onTestFinished(() => wrapper.unmount());
    await flushPromises();
    await flushPromises();

    const row = document.querySelector<HTMLElement>(select("thread-collab-open"));
    expect(row).not.toBeNull();
    expect(row!.textContent).toContain("Collaboration hub");
    row!.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    await flushPromises();
    expect(wrapper.emitted("conversation")?.[0]).toEqual(["collab"]);
  });

  it("hides the collaboration hub entry when the collab plugin is unavailable", async () => {
    const thread = makeThread({ id: "t1", title: "Ship", workspaceId: "w1" });
    const store = await detailStore(thread, {
      collabList: () => { throw new Error("unknown rpc: plugin.collab.list"); },
    });
    const wrapper = mountDetails(store, thread);
    onTestFinished(() => wrapper.unmount());
    await flushPromises();
    await flushPromises();
    expect(document.querySelector(select("thread-collab-open"))).toBeNull();
  });

  it("hides the collaboration entry on instance switch until the new probe settles", async () => {
    // A has the plugin (entry shown); switching to B must hide it while B's
    // probe is still in flight — the previous instance's `true` must not
    // leak into an unconfirmed instance.
    const gate = deferred<{ envelopes: never[] }>();
    const thread = makeThread({ id: "t1", title: "Ship", workspaceId: "w1" });
    const store = await detailStore(thread, {
      collabList: () => ({
        // fakeClient handlers are sync-shaped; a returned promise is awaited
        // by the sheet's probe, which is exactly the pending window.
        envelopes: [],
      }) as never,
    });
    // Re-wire with a deferred B probe: A answers, B hangs.
    const fake = fakeClient({
      "remote.instances.list": () => ({ instances: [makeRuntimeStatus("i1", { name: "A" }), makeRuntimeStatus("i2", { name: "B" })] }),
      "threads.list": () => ({ items: [thread] }),
      "workspaces.list": () => ({ workspaces: [] }),
      "plugin.usage.get": () => ({ usage: null }),
      "plugin.desktop_stream.status": () => ({ available: false, platform: "linux", capture: { supported: false }, encoder: { present: false } }),
      "plugin.collab.list": (input) => ((input as { instanceId?: string }).instanceId === "i2" ? gate.promise : { envelopes: [] }),
    });
    const liveStore = createThreadEngine(fake.client);
    liveStore.ensurePane(scope).thread = thread;
    await liveStore.loadRemoteInstances(true);
    void store;
    const wrapper = mount(MobileSessionDetailsSheet, {
      attachTo: document.body,
      props: {
        store: liveStore, scope, thread, adapter: KIND_ADAPTERS[thread.kind],
        driver: "codex", description: "", members: [], usage: null, usageSource: "none", inboxCount: 0, locale: "en",
      },
    });
    onTestFinished(() => wrapper.unmount());
    await flushPromises();
    await flushPromises();
    expect(document.querySelector(select("thread-collab-open"))).not.toBeNull();

    await wrapper.setProps({ scope: { instanceId: "i2", threadId: "t1" } });
    await flushPromises();
    // B's probe has not settled: the entry must be hidden, not inherited.
    expect(document.querySelector(select("thread-collab-open"))).toBeNull();

    gate.resolve({ envelopes: [] });
    await flushPromises();
    await flushPromises();
    expect(document.querySelector(select("thread-collab-open"))).not.toBeNull();
  });

  it("opens the collaboration drawer from mobile details and returns to the same session", async () => {
    const thread = makeThread({ id: "t1", title: "Ship", workspaceId: "w1" });
    const peer = makeThread({ id: "t2", title: "Review the diff", kind: "session", workspaceId: "w1" });
    const fake = fakeClient({
      "remote.instances.list": () => ({ instances: [makeRuntimeStatus("i1", { name: "Workbench fixture" })] }),
      "threads.list": () => ({ items: [thread, peer] }),
      "threads.get": () => ({ thread }),
      "threads.timeline.get": () => ({ events: [], hasMore: false, clearEpoch: 0, revision: 1 }),
      "workspaces.list": () => ({ workspaces: [makeWorkspace()] }),
      "plugins.list": () => ({ plugins: [plugin] }),
      "plugin.market.catalog": () => ({ plugins: [] }),
      "plugin.usage.get": () => ({ usage: null }),
      "plugin.collab.list": () => ({ envelopes: [] }),
      "plugin.desktop_stream.status": () => ({
        available: true, platform: "linux",
        capture: { supported: true, backend: "x11grab" },
        encoder: { present: true, version: "6.1.1" },
      }),
    });
    const store = createThreadEngine(fake.client);
    store.ensurePane(scope).thread = thread;
    const wrapper = mount(ThreadPane, {
      attachTo: document.body,
      props: { scope, store, autoLoad: false, mobileChrome: true, mobileDetailsOpen: true },
    });
    onTestFinished(() => wrapper.unmount());
    await flushPromises();
    await flushPromises();

    expect(document.querySelector(select("collab-hub-drawer"))).toBeNull();
    const row = document.querySelector<HTMLElement>(select("thread-collab-open"));
    expect(row).not.toBeNull();
    row!.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    await flushPromises();
    await flushPromises();
    // Details close is requested through the existing leaveMobileDetails flow…
    expect(wrapper.emitted("close-mobile-details")).toHaveLength(1);
    // …and the existing collaboration drawer opens over the same session.
    expect(document.querySelector(select("collab-hub-drawer"))).not.toBeNull();
    expect(wrapper.get(select("thread-title")).text()).toBe("Ship");

    const close = document.querySelector<HTMLElement>(select("collab-hub-close"));
    expect(close).not.toBeNull();
    close!.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    await flushPromises();
    expect(document.querySelector(select("collab-hub-drawer"))).toBeNull();
    expect(wrapper.get(select("thread-title")).text()).toBe("Ship");
  });

  it("opens details directly, retains a title anchor, and hands off to the split sheet", async () => {
    window.innerWidth = 390;
    const wrapper = mount(WorkbenchShell, {
      attachTo: document.body,
      props: { store: setup(), initialPanes: [scope], autoLoad: false },
    });
    onTestFinished(() => wrapper.unmount());
    await flushPromises();
    expect(wrapper.findAll(select("mobile-session-bar"))).toHaveLength(1);
    expect(wrapper.get(select("thread-header")).classes()).toContain("thread-header-anchor");
    expect(wrapper.get(select("thread-title")).text()).toBe("Ship");
    expect(wrapper.find(select("thread-trace-open")).exists()).toBe(false);
    await wrapper.get(select("mobile-more")).trigger("click");
    await nextTick();
    const sheet = document.querySelector(sheetSelector)!;
    expect(sheet).not.toBeNull();
    expect(document.querySelector(select("mobile-actions"))).toBeNull();
    (sheet.querySelector(select("mobile-session-split")) as HTMLButtonElement).click();
    await flushPromises();
    expect(document.querySelector(sheetSelector)).toBeNull();
    expect(document.querySelector(select("mobile-split-pages-sheet"))).not.toBeNull();
    expect(modalLayers.value.filter((layer) => layer.id.startsWith("mobile-session-details"))).toHaveLength(0);
    expect(document.querySelectorAll(select("sheet-backdrop"))).toHaveLength(1);
  });
});

describe("Cindy mobile Bot details", () => {
  it("shows a private workspace, linked projects, Bot settings hint, plugin slots and avatar preview", async () => {
    const thread = privateBot();
    const store = await detailStore(thread, {
      workspaces: [
        makeWorkspace("w2", { name: "repo-two", cwd: "/work/repo-two" }),
        makeWorkspace("w3", { name: "docs-site", cwd: "/work/docs-site" }),
      ],
    });
    const wrapper = mountDetails(store, thread);
    await flushPromises();
    const sheet = document.querySelector(sheetSelector)!;
    const card = sheet.querySelector(select("mobile-session-usage-card"))!;

    expect(card.querySelector(select("mobile-session-status"))?.textContent).toBe("Active");
    expect(card.querySelector(select("mobile-session-status"))?.classList).toContain("is-active");
    expect(card.querySelector(select("mobile-session-kind"))?.textContent).toContain("Bot");
    for (const detail of ["LEGION", "codex", "gpt-5", "high"]) {
      expect(card.querySelector(select("mobile-session-kind"))?.textContent).toContain(detail);
    }
    expect(card.querySelector(select("mobile-session-workspace-kind"))?.textContent).toContain("Private workspace");
    expect(card.querySelector(select("mobile-session-workspace-kind"))?.textContent).toContain("atlas-private");
    expect(card.querySelector(select("mobile-session-workspace"))?.textContent).toBe("/plugins/plugin-bot-lifecycle/workspaces/bot-1");
    expect(card.querySelector(select("mobile-session-linked-workspaces"))?.textContent).toContain("Linked projects");
    expect(card.querySelectorAll(select("mobile-session-linked-workspace"))).toHaveLength(2);
    expect(card.querySelector(select("mobile-session-linked-workspaces"))?.textContent).toContain("repo-two");
    expect(card.querySelector(select("mobile-session-linked-workspaces"))?.textContent).toContain("docs-site");
    expect(card.querySelector(select("mobile-session-linked-workspaces"))?.textContent).not.toContain("w-missing");
    expect(card.querySelector(select("mobile-session-linked-workspaces"))?.textContent).not.toContain("w-bot");
    expect(sheet.querySelector(select("thread-persona"))?.textContent).toContain("Profile · Model · Memory · Automations");
    expect(sheet.querySelector(select("thread-persona-hint"))?.textContent).toBe("Profile · Model · Memory · Automations");
    expect(sheet.querySelector('[data-plugin-slot="thread.usage"]')).not.toBeNull();
    expect(sheet.querySelector('[data-plugin-slot="thread.topics"]')).not.toBeNull();
    expect(sheet.querySelector('[data-plugin-slot="pane.header.actions"]')).not.toBeNull();

    (document.querySelector(select("mobile-session-avatar")) as HTMLButtonElement).click();
    await nextTick();
    expect(document.querySelector(select("bot-avatar-quick-view-overlay"))).not.toBeNull();
    (document.querySelector(select("bot-avatar-quick-view-close")) as HTMLButtonElement).click();
    await nextTick();
    expect(document.querySelector(select("bot-avatar-quick-view-overlay"))).toBeNull();

    wrapper.unmount();
  });

  it("prioritizes running, disabled and archived status over a normal active state", async () => {
    const cases = [
      { thread: privateBot(), running: true, label: "Running", token: "is-running" },
      { thread: privateBot({ disabled: true }), running: false, label: "Disabled", token: "is-disabled" },
      { thread: privateBot({ disabled: true, archived: true }), running: false, label: "Archived", token: "is-archived" },
    ];
    for (const entry of cases) {
      const store = await detailStore(entry.thread, { running: entry.running });
      const wrapper = mountDetails(store, entry.thread);
      await flushPromises();
      const status = document.querySelector(select("mobile-session-status"))!;
      expect(status.textContent).toBe(entry.label);
      expect(status.classList).toContain(entry.token);
      wrapper.unmount();
      await nextTick();
    }
  });

  it("uses Chinese friendly Bot and status labels", async () => {
    const thread = privateBot({ disabled: true });
    const store = await detailStore(thread);
    const wrapper = mountDetails(store, thread, { locale: "zh-CN" });
    await flushPromises();
    const card = document.querySelector(select("mobile-session-usage-card"))!;
    expect(card.querySelector(select("mobile-session-kind"))?.textContent).toContain("伙伴");
    expect(card.querySelector(select("mobile-session-status"))?.textContent).toBe("已停用");
    expect(card.querySelector(select("mobile-session-workspace-kind"))?.textContent).toContain("专属私有工作区");
    wrapper.unmount();
  });

  it("labels a public workspace without inventing linked projects", async () => {
    const thread = makeThread({
      id: "bot-1",
      title: "Atlas",
      kind: "direct",
      workspaceId: "w1",
      executionInstanceId: "i1",
      executionDriver: "codex",
      switchTarget: { agent: "codex", model: "gpt-5" },
    });
    const store = await detailStore(thread, { workspaces: [makeWorkspace("w1", { name: "repo", cwd: "/repo" })] });
    const wrapper = mountDetails(store, thread);
    await flushPromises();
    const card = document.querySelector(select("mobile-session-usage-card"))!;
    expect(card.querySelector(select("mobile-session-status"))?.textContent).toBe("Active");
    expect(card.querySelector(select("mobile-session-workspace-kind"))?.textContent).toContain("Public workspace");
    expect(card.querySelector(select("mobile-session-workspace-kind"))?.textContent).toContain("repo");
    expect(card.querySelector(select("mobile-session-workspace"))?.textContent).toBe("/repo");
    expect(card.querySelector(select("mobile-session-linked-workspaces"))).toBeNull();
    wrapper.unmount();
  });

  it("hides the mobile Desktop entry and drops one Open row when the desktop-stream plugin is off", async () => {
    const store = await detailStore(privateBot(), {
      desktopStatus: () => {
        throw Object.assign(new Error("unknown-rpc: plugin.desktop_stream.status"), { code: "unknown-rpc" });
      },
    });
    const wrapper = mountDetails(store, privateBot());
    onTestFinished(() => wrapper.unmount());
    await flushPromises();
    const sheet = document.querySelector(sheetSelector)!;
    expect(sheet.querySelector(select("workbench-tool-desktop"))).toBeNull();
    // The stream-capable baseline carries Desktop; off means 7 Open rows
    // (trace/files/terminal/sidebar/search/inbox/split) with no Create row.
    expect(sheet.querySelectorAll(`${select("mobile-session-open")} button`)).toHaveLength(7);
    wrapper.unmount();
  });

  it("keeps the mobile Desktop entry on a machine that cannot capture, and emits the desktop tool action", async () => {
    const store = await detailStore(privateBot(), {
      desktopStatus: () => ({
        available: false,
        platform: "darwin",
        capture: { supported: false, reason: "macOS capture needs ScreenCaptureKit; the legacy RFB path stays available there" },
        encoder: { present: true, version: "6.1.1" },
      }),
    });
    const wrapper = mountDetails(store, privateBot());
    onTestFinished(() => wrapper.unmount());
    await flushPromises();
    const sheet = document.querySelector(sheetSelector)!;
    const entry = sheet.querySelector(select("workbench-tool-desktop")) as HTMLButtonElement | null;
    expect(entry).not.toBeNull();
    entry!.click();
    await flushPromises();
    // The legacy decision still raises the same tool action; ThreadDesktop.boot()
    // routes a non-stream decision straight to the legacy RFB panel.
    expect(wrapper.emitted("workbench")).toEqual([["desktop"]]);
    wrapper.unmount();
  });

  it("keeps Group identity, members and normal actions without Bot-only surfaces", async () => {
    const thread = makeThread({
      id: "group-1",
      title: "Review crew",
      kind: "group",
      workspaceId: "w1",
      executionInstanceId: "i1",
      executionDriver: "claude",
    });
    const members = [
      { id: "member-ada", name: "Ada", enabled: true },
      { id: "member-lin", name: "Lin", enabled: true },
    ];
    const store = await detailStore(thread, {
      workspaces: [makeWorkspace("w1", { name: "repo", cwd: "/repo" })],
      members,
      description: "Review the diff before it ships",
    });
    const wrapper = mountDetails(store, thread, { members, description: "Review the diff before it ships" });
    await flushPromises();
    const sheet = document.querySelector(sheetSelector)!;
    const card = sheet.querySelector(select("mobile-session-usage-card"))!;
    expect(card.querySelector(select("mobile-session-status"))?.textContent).toBe("Active");
    expect(card.querySelector(select("mobile-session-kind"))?.textContent).toContain("Group");
    expect(card.querySelector(select("group-avatar-stack"))).not.toBeNull();
    expect(card.querySelector(select("mobile-session-members"))?.textContent).toContain("Ada");
    expect(card.querySelector(select("mobile-session-members"))?.textContent).toContain("Lin");
    expect(card.querySelector(select("thread-group-description"))?.textContent).toBe("Review the diff before it ships");
    expect(card.querySelector(select("mobile-session-workspace-kind"))?.textContent).toContain("Public workspace");
    expect(card.querySelector(select("thread-persona"))).toBeNull();
    expect(card.querySelector(select("mobile-session-linked-workspaces"))).toBeNull();
    expect(sheet.querySelector(select("mobile-session-outputs"))).toBeNull();
    expect(sheet.querySelector(select("mobile-session-avatar"))).toBeNull();
    expect(sheet.querySelector(select("mobile-session-open"))).not.toBeNull();
    expect(sheet.querySelector(select("mobile-session-conversation"))).not.toBeNull();
    wrapper.unmount();
  });

  it("shows three recent outputs by default, expands to all and opens PR links", async () => {
    const thread = privateBot();
    const events = [
      toolEvent(1, { path: "/repo/src/a.ts" }),
      toolEvent(2, { path: "/repo/src/b.ts" }),
      toolEvent(3, { path: "/repo/src/c.ts" }),
      toolEvent(4, {}, { content: "https://github.com/acme/repo/pull/42" }),
    ];
    const store = await detailStore(thread, { events });
    const wrapper = mountDetails(store, thread);
    await flushPromises();
    const sheet = document.querySelector(sheetSelector)!;

    expect(sheet.querySelector(select("mobile-session-outputs"))).not.toBeNull();
    expect(sheet.querySelectorAll(select("mobile-session-output"))).toHaveLength(3);
    expect(sheet.querySelector(select("mobile-session-outputs"))?.textContent).toContain("Recent outputs");
    const link = sheet.querySelector(select("mobile-session-output")) as HTMLAnchorElement;
    expect(link.getAttribute("href")).toBe("https://github.com/acme/repo/pull/42");
    expect(link.dataset.kind).toBe("link");

    const toggle = sheet.querySelector(select("mobile-session-outputs-toggle")) as HTMLButtonElement;
    expect(toggle).not.toBeNull();
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    toggle.click();
    await nextTick();
    expect(sheet.querySelectorAll(select("mobile-session-output"))).toHaveLength(4);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(sheet.querySelector(select("mobile-session-outputs"))?.textContent).toContain("a.ts");
    toggle.click();
    await nextTick();
    expect(sheet.querySelectorAll(select("mobile-session-output"))).toHaveLength(3);
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    wrapper.unmount();
  });
});
