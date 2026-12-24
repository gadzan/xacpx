import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { readFileSync } from "node:fs";
import { flushPromises, mount } from "@vue/test-utils";
import { nextTick } from "vue";

vi.mock("../../lib/terminal-adapter", () => ({
  createTerminalAdapter: () => ({
    ready: async () => {},
    write: async () => {},
    resize: () => {},
    resetAndReplay: async () => {},
    dispose: () => {},
    focus: () => {},
    getSelection: () => "",
    setTheme: () => {},
    scrollLines: () => {},
    fit: () => ({ cols: 80, rows: 24 }),
    localGeometry: () => null,
    cols: () => 80,
    rows: () => 24,
  }),
}));
vi.mock("../../lib/pwa-update", async () => {
  const { ref } = await import("vue");
  return { pwaUpdateReady: ref(false), applyPwaUpdate: vi.fn() };
});
import WorkbenchShell from "../../thread/WorkbenchShell.vue";
import ThreadPane from "../../thread/ThreadPane.vue";
import ManageInstanceDialog from "../../components/ManageInstanceDialog.vue";
import PluginSlot from "../../thread/PluginSlot.vue";
import ToastHost from "../../components/ToastHost.vue";
import { PLUGIN_UI_HOST_KEY, type PluginUIHost, type WebPluginManifest, type WorkbenchUI } from "../../thread/plugin-ui";
import { createThreadEngine } from "../../thread/store";
import { centerTabsFor, closeCenterTab, openCenterFile, setCenterTabDirty } from "../../lib/center-tabs";
import { resetRightSidebarStore } from "../../thread/right-sidebar";
import { settleConfirm } from "../../lib/use-confirm";
import { i18n } from "../../i18n";
import {
  deferred,
  fakeClient,
  makeRuntimeStatus,
  makeThread,
  makeWorkspace,
  officialPluginManifests,
} from "./helpers";
import { applyPwaUpdate, pwaUpdateReady } from "../../lib/pwa-update";

function setup() {
  const fake = fakeClient({
    "remote.instances.list": () => ({
      instances: [makeRuntimeStatus("i1"), makeRuntimeStatus("i2")],
    }),
    "plugin.terminal.sessions": () => { throw new Error("unknown-rpc"); },
    "terminal.open": (input) => {
      const { instanceId, threadId } = input as { instanceId: string; threadId: string };
      return { terminalId: `term-${instanceId}-${threadId}`, generation: "g1", cols: 80, rows: 24 };
    },
    "terminal.input": () => ({ ok: true }),
    "terminal.resize": () => ({ ok: true }),
    "terminal.close": () => ({ ok: true }),
    "threads.list": (input) => {
      const instanceId = (input as { instanceId?: string }).instanceId;
      return {
        items: instanceId === "i1"
          ? [makeThread({ id: "t1", title: "Ship" }), makeThread({ id: "t2", title: "Review", kind: "group" })]
          : [makeThread({ id: "r1", title: "Remote" })],
      };
    },
    "workspaces.list": () => ({ workspaces: [makeWorkspace("w1")] }),
    "plugins.list": () => ({ plugins: officialPluginManifests() }),
    // The desktop entry is gated on the shared stream probe; answer available
    // here so the built-in desktop panel tests keep their surface.
    "plugin.desktop_stream.status": () => ({
      available: true,
      platform: "linux",
      capture: { supported: true, backend: "x11grab" },
      encoder: { present: true, version: "6.1.1" },
      codec: "image/jpeg",
      mode: "encoded",
      profile: { quality: "relay", maxBitrateKbps: 1_500, maxFps: 15, maxEdge: 1_280, jpegQuality: 7 },
      frameBudgetBytes: 12_500,
      wireBudgetBytes: 12_500,
      wireBytesPerSecond: 187_500,
      transports: ["direct", "relay", "screenshots"],
      leaseRequired: true,
      screenshotIntervalMs: 1_000,
    }),
  });
  return { fake, store: createThreadEngine(fake.client) };
}

async function mountShell(options: { slots?: Record<string, string>; attachTo?: HTMLElement; panes?: Array<{ instanceId: string; threadId: string }> } = {}) {
  const { fake, store } = setup();
  const wrapper = mount(WorkbenchShell, {
    props: {
      store,
      initialPanes: options.panes ?? [{ instanceId: "i1", threadId: "t1" }],
      autoLoad: false,
    },
    slots: options.slots,
    attachTo: options.attachTo,
  });
  await flushPromises();
  await flushPromises();
  return { fake, store, wrapper };
}

/** Tools that are not needed every second live one level down in ···. */
async function openMore(wrapper: Awaited<ReturnType<typeof mountShell>>["wrapper"]): Promise<void> {
  await wrapper.get('[data-test="workbench-more-toggle"]').trigger("click");
  await flushPromises();
  expect(wrapper.find('[data-test="workbench-more-menu"]').exists()).toBe(true);
}

afterEach(() => {
  i18n.global.locale.value = "en";
  localStorage.removeItem("relay-locale");
  for (const key of Object.keys(localStorage)) {
    if (key === "xacpx.rightSidebar.v1" || key.startsWith("xacpx.rightSidebar.v1.")) localStorage.removeItem(key);
    if (key.startsWith("xacpx.windowTabs.v1.")) localStorage.removeItem(key);
  }
  resetRightSidebarStore();
  document.documentElement.lang = "en";
  window.innerWidth = 1280;
  window.history.replaceState({}, "", "/");
  pwaUpdateReady.value = false;
  vi.mocked(applyPwaUpdate).mockClear();
  vi.unstubAllGlobals();
});

describe("WorkbenchShell", () => {
  it("mounts a plugin topbar.center on mobile and hides the strip when empty", async () => {
    window.innerWidth = 800;
    const { wrapper } = await mountShell();
    const strip = wrapper.get(".workbench-mobile-plugins");
    expect(strip.find('[data-plugin-slot="topbar.center"] .plugin-slot-extensions').text()).toBe("");

    const source = readFileSync(`${process.cwd()}/src/thread/WorkbenchShell.vue`, "utf8");
    expect(source).toContain("display: none;");
    expect(source).toContain(":has(.plugin-slot-extensions:not(:empty))");

    const host = (wrapper.findComponent(PluginSlot).vm.$ as unknown as { provides: Record<symbol, unknown> })
      .provides[PLUGIN_UI_HOST_KEY] as PluginUIHost;
    (host as unknown as {
      loadModule: (url: string) => Promise<{ activate?: (ui: WorkbenchUI) => void | Promise<void> }>;
    }).loadModule = async () => ({
      activate(ui) {
        ui.slot("topbar.center", (element) => {
          element.dataset.test = "plugin-mobile-center";
          element.textContent = "Mobile center";
        });
      },
    });
    const manifest: WebPluginManifest = {
      id: "mobile-center",
      name: "Mobile center",
      version: "1.0.0",
      enabled: true,
      revision: 1,
      webRevision: 1,
      webAssetUrl: "/api/plugins/mobile-center/web/asset.js",
      rpcs: [],
    };
    await host.sync([manifest]);
    await flushPromises();

    expect(wrapper.get('[data-test="plugin-mobile-center"]').text()).toBe("Mobile center");
    wrapper.unmount();
  });

  it("opens a usable new-thread dialog from a local host fallback", async () => {
    const fake = fakeClient({
      "remote.instances.list": () => ({ instances: [] }),
      "remote.agents.list": () => ({ agents: [{ name: "codex", driver: "codex" }] }),
      "workspaces.list": () => ({ workspaces: [makeWorkspace("w1")] }),
      "runtime.models.get": () => ({ models: [] }),
      "runtime.capabilities.get": () => ({ models: [], efforts: {}, commands: {} }),
      "plugins.list": () => ({ plugins: officialPluginManifests() }),
    }, { config: async () => ({ hostMode: "local", defaultInstanceId: "local" }) });
    const store = createThreadEngine(fake.client);
    const wrapper = mount(WorkbenchShell, { props: { store, autoLoad: false } });
    await flushPromises();

    await wrapper.get('[data-test="workbench-new"]').trigger("click");
    await flushPromises();
    await flushPromises();

    expect(wrapper.find('[data-test="thread-dialog"]').exists()).toBe(true);
    // A single-machine host has nothing to choose: the instance is a label in the header.
    expect(wrapper.find('[data-test="thread-dialog-instance"]').exists()).toBe(false);
    expect(wrapper.get('[data-test="thread-dialog-instance-badge"]').attributes("data-instance-id")).toBe("local");
    expect((wrapper.get('[data-test="thread-dialog-agent"]').element as HTMLInputElement).value).toBe("codex");
    expect(wrapper.get('[data-test="thread-dialog-workspace"]').attributes("data-selected")).toBe("w1");
    expect(wrapper.get('[data-test="thread-dialog-submit"]').attributes("disabled")).toBeUndefined();
  });

  it("closes the tab captured before the discard confirmation, even after the active scope moved", async () => {
    openCenterFile("i1::t1", "src/a.ts");
    setCenterTabDirty("i1::t1", "file:src/a.ts", true);
    const { wrapper } = await mountShell();
    await nextTick();

    await wrapper.get('[data-test="center-tab-close"]').trigger("click");
    await wrapper.get('[data-test="thread-row-t2"] .thread-row-main').trigger("click");
    await flushPromises();
    expect(centerTabsFor("i1::t1").some((tab) => tab.id === "file:src/a.ts")).toBe(true);

    settleConfirm(true);
    await flushPromises();

    expect(centerTabsFor("i1::t1").some((tab) => tab.id === "file:src/a.ts")).toBe(false);
    closeCenterTab("i1::t1", "file:src/a.ts");
  });

  it("does not let a stale discard confirmation close the next account's tab", async () => {
    openCenterFile("i1::t1", "src/b.ts");
    setCenterTabDirty("i1::t1", "file:src/b.ts", true);
    const { store, wrapper } = await mountShell();
    await nextTick();

    await wrapper.get('[data-test="center-tab-close"]').trigger("click");
    store.setRecentNamespace("relay:bob");
    await nextTick();
    // The account switch clears tabs; the next account opens the same path again.
    openCenterFile("i1::t1", "src/b.ts");
    setCenterTabDirty("i1::t1", "file:src/b.ts", true);
    settleConfirm(true);
    await flushPromises();

    expect(centerTabsFor("i1::t1").some((tab) => tab.id === "file:src/b.ts")).toBe(true);
    closeCenterTab("i1::t1", "file:src/b.ts");
  });

  it("mounts multiple scoped panes, focuses them, and closes one without disturbing the other", async () => {
    const { wrapper } = await mountShell({
      panes: [{ instanceId: "i1", threadId: "t1" }, { instanceId: "i1", threadId: "t2" }],
    });
    expect(wrapper.findAll(".workbench-pane")).toHaveLength(2);
    expect(wrapper.get('[data-test="workbench-pane-0"]').classes()).toContain("focused");

    await wrapper.get('[data-test="workbench-pane-1"]').trigger("click");
    expect(wrapper.get('[data-test="workbench-pane-1"]').classes()).toContain("focused");
    expect(wrapper.get('[data-test="workbench-window-tab"][data-active="true"]').text()).toContain("Review");

    await wrapper.get('[data-test="workbench-pane-0"]').trigger("click");
    expect(wrapper.get('[data-test="workbench-pane-0"]').classes()).toContain("focused");
    await wrapper.get('[data-test="workbench-pane-close-0"]').trigger("click");
    await flushPromises();
    expect(wrapper.findAll(".workbench-pane")).toHaveLength(1);
    expect(wrapper.get('[data-test="workbench-pane-0"]').text()).toContain("t2");
  });

  it("reorders panes by dragging and keeps focus on the moved pane", async () => {
    const { wrapper } = await mountShell({
      panes: [{ instanceId: "i1", threadId: "t1" }, { instanceId: "i1", threadId: "t2" }],
    });

    await wrapper.get('[data-test="workbench-pane-0"] .workbench-pane-bar').trigger("dragstart");
    await wrapper.get('[data-test="workbench-pane-1"]').trigger("drop");
    await flushPromises();

    expect(wrapper.get('[data-test="workbench-pane-0"]').text()).toContain("t2");
    expect(wrapper.get('[data-test="workbench-pane-1"]').text()).toContain("t1");
    expect(wrapper.get('[data-test="workbench-window-tab"][data-active="true"]').text()).toContain("Ship");
  });

  it("collapses the sidebar and opens the plugins drawer", async () => {
    const { wrapper } = await mountShell();
    expect(wrapper.get('[data-test="workbench-sidebar-host"]').classes()).not.toContain("sidebar-collapsed");

    await wrapper.get('[data-test="workbench-sidebar-toggle"]').trigger("click");
    expect(wrapper.get(".workbench-shell").classes()).toContain("sidebar-collapsed");

    await openMore(wrapper);
    await wrapper.get('[data-test="workbench-plugins-toggle"]').trigger("click");
    await flushPromises();
    expect(wrapper.find('[data-test="workbench-plugins"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="plugins-panel"]').exists()).toBe(true);
  });

  it("mounts terminal and desktop host slots without rewriting their surfaces", async () => {
    const { wrapper } = await mountShell({
      slots: {
        terminal: '<div data-test="terminal-host">terminal surface</div>',
        desktop: '<div data-test="desktop-host">desktop surface</div>',
      },
    });

    await wrapper.get('[data-test="workbench-tool-terminal"]').trigger("click");
    expect(wrapper.get('[data-test="workbench-tool-panel-terminal"]').text()).toContain("terminal surface");
    await openMore(wrapper);
    await wrapper.get('[data-test="workbench-tool-desktop"]').trigger("click");
    expect(wrapper.get('[data-test="workbench-tool-panel-desktop"]').text()).toContain("desktop surface");
  });

  it("reveals a notified thread over the terminal or a plugin view", async () => {
    const { wrapper } = await mountShell();
    const host = (wrapper.findComponent(PluginSlot).vm.$ as unknown as { provides: Record<symbol, unknown> })
      .provides[PLUGIN_UI_HOST_KEY] as PluginUIHost;

    host.activeView.value = "board";
    await nextTick();
    expect(wrapper.find('[data-test="plugin-view-surface"]').exists()).toBe(true);
    wrapper.findComponent(ToastHost).vm.$emit("open-scope", { instanceId: "i2", threadId: "r1" });
    await nextTick();
    await flushPromises();
    expect(host.activeView.value).toBeNull();
    expect(wrapper.find('[data-test="plugin-view-surface"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="workbench-pane-0"]').exists()).toBe(true);

    await wrapper.get('[data-test="workbench-tool-terminal"]').trigger("click");
    await flushPromises();
    expect(wrapper.find('[data-test="thread-terminal"]').exists()).toBe(true);
    wrapper.findComponent(ToastHost).vm.$emit("open-scope", { instanceId: "i1", threadId: "t1" });
    await nextTick();
    await flushPromises();
    // A sidebar terminal is a pane of its own: revealing a notified thread now
    // opens it beside the terminal instead of tearing the terminal down.
    expect(wrapper.find('[data-test="thread-terminal"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="workbench-pane-0"]').exists()).toBe(true);
  });

  it("keeps each conversation's terminal mounted when switching, and releases only when its tab closes", async () => {
    const { fake, wrapper } = await mountShell();
    const opensFor = (threadId: string) => fake.calls.filter((call) => call.name === "terminal.open" && (call.input as { threadId?: string }).threadId === threadId).length;
    const closesFor = (threadId: string) => fake.calls.filter((call) => call.name === "terminal.close" && (call.input as { terminalId?: string }).terminalId === `term-i1-${threadId}`).length;
    const visibleTerminals = () => wrapper.findAll('[data-test="thread-terminal"]').filter((el) => {
      let node: HTMLElement | null = el.element as HTMLElement;
      while (node && node !== (wrapper.element as HTMLElement)) {
        if (node.style?.display === "none") return false;
        node = node.parentElement;
      }
      return true;
    });
    const tabs = () => wrapper.findAll('[data-test="right-sidebar-tab"][data-kind="terminal"]');

    await wrapper.get('[data-test="workbench-tool-terminal"]').trigger("click");
    await flushPromises();
    await flushPromises();
    expect(opensFor("t1")).toBe(1);
    expect(tabs()).toHaveLength(1);
    expect(visibleTerminals()).toHaveLength(1);
    const firstTerminal = wrapper.get('[data-test="thread-terminal"]').element;

    // Switching to a never-opened conversation must not start a terminal for it.
    await wrapper.get('[data-test="thread-row-t2"] .thread-row-main').trigger("click");
    await flushPromises();
    await flushPromises();
    expect(opensFor("t1")).toBe(1);
    expect(opensFor("t2")).toBe(0);
    expect(tabs()).toHaveLength(0);
    expect(wrapper.findAll('[data-test="thread-terminal"]')).toHaveLength(1);
    expect(visibleTerminals()).toHaveLength(0);
    expect(closesFor("t1")).toBe(0);
    expect(closesFor("t2")).toBe(0);
    expect((wrapper.get('[data-test="right-sidebar"]').element as HTMLElement).style.display).toBe("none");

    // Opening a terminal explicitly in t2 gives t2 its own tab and keeps t1 mounted.
    await wrapper.get('[data-test="workbench-tool-terminal"]').trigger("click");
    await flushPromises();
    await flushPromises();
    expect(opensFor("t1")).toBe(1);
    expect(opensFor("t2")).toBe(1);
    expect(tabs()).toHaveLength(1);
    expect(wrapper.findAll('[data-test="thread-terminal"]')).toHaveLength(2);
    expect(visibleTerminals()).toHaveLength(1);
    expect(closesFor("t1")).toBe(0);
    expect(closesFor("t2")).toBe(0);
    expect(wrapper.get('[data-test="thread-terminal"]').element).toBe(firstTerminal);

    // Switching back focuses t1's own tab with the same DOM node and no reopen.
    await wrapper.get('[data-test="thread-row-t1"] .thread-row-main').trigger("click");
    await flushPromises();
    await flushPromises();
    expect(opensFor("t1")).toBe(1);
    expect(opensFor("t2")).toBe(1);
    expect(tabs()).toHaveLength(1);
    expect(wrapper.findAll('[data-test="thread-terminal"]')).toHaveLength(2);
    expect(visibleTerminals()).toHaveLength(1);
    expect(wrapper.get('[data-test="thread-terminal"]').element).toBe(firstTerminal);
    expect(closesFor("t1")).toBe(0);
    expect(closesFor("t2")).toBe(0);

    // Closing t1's tab releases only t1; t2's terminal stays mounted in the pool.
    await tabs()[0]!.get('[data-test="right-sidebar-tab-close"]').trigger("click");
    await flushPromises();
    await flushPromises();
    expect(tabs()).toHaveLength(0);
    expect(wrapper.findAll('[data-test="thread-terminal"]')).toHaveLength(1);
    expect(closesFor("t1")).toBe(1);
    expect(closesFor("t2")).toBe(0);
    expect((wrapper.get('[data-test="right-sidebar"]').element as HTMLElement).style.display).toBe("none");

    // t2's own panel opens directly to its still-running terminal.
    await wrapper.get('[data-test="thread-row-t2"] .thread-row-main').trigger("click");
    await flushPromises();
    await flushPromises();
    expect(tabs()).toHaveLength(1);
    expect(visibleTerminals()).toHaveLength(1);
    expect(wrapper.get('[data-test="thread-terminal"]').isVisible()).toBe(true);
    expect(opensFor("t1")).toBe(1);
    expect(opensFor("t2")).toBe(1);
    expect(closesFor("t1")).toBe(1);
    expect(closesFor("t2")).toBe(0);

    // Closing the last terminal tab on screen releases it and unmounts the shell.
    await tabs()[0]!.get('[data-test="right-sidebar-tab-close"]').trigger("click");
    await flushPromises();
    await flushPromises();
    expect(wrapper.find('[data-test="thread-terminal"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="right-sidebar"]').exists()).toBe(false);
    expect(closesFor("t1")).toBe(1);
    expect(closesFor("t2")).toBe(1);
    wrapper.unmount();
  });

  it("uses the topbar and + menu as controls for this conversation's own terminal tab", async () => {
    const { fake, wrapper } = await mountShell();
    const opens = () => fake.calls.filter((call) => call.name === "terminal.open").length;
    const closes = () => fake.calls.filter((call) => call.name === "terminal.close").length;
    const tabs = () => wrapper.findAll('[data-test="right-sidebar-tab"][data-kind="terminal"]');

    await wrapper.get('[data-test="workbench-files-toggle"]').trigger("click");
    await flushPromises();
    await wrapper.get('[data-test="workbench-tool-terminal"]').trigger("click");
    await flushPromises();
    await flushPromises();
    expect(tabs()).toHaveLength(1);
    expect(opens()).toBe(1);

    // Focus Files, then topbar Terminal brings the existing tab back instead of adding another.
    await wrapper.get('[data-test="workbench-files-toggle"]').trigger("click");
    await flushPromises();
    expect(wrapper.get('[data-test="right-sidebar-tab"][data-kind="file-browser"]').attributes("aria-selected")).toBe("true");
    expect(tabs()).toHaveLength(1);
    await wrapper.get('[data-test="workbench-tool-terminal"]').trigger("click");
    await flushPromises();
    await flushPromises();
    expect(opens()).toBe(1);
    expect(closes()).toBe(0);
    expect(tabs()).toHaveLength(1);
    expect(wrapper.get('[data-test="right-sidebar-tab"][data-kind="terminal"]').attributes("aria-selected")).toBe("true");
    expect(wrapper.get('[data-test="thread-terminal"]').isVisible()).toBe(true);

    // Pressing topbar Terminal while its tab is open and active closes and releases only it.
    await wrapper.get('[data-test="workbench-tool-terminal"]').trigger("click");
    await flushPromises();
    await flushPromises();
    expect(closes()).toBe(1);
    expect(tabs()).toHaveLength(0);
    expect(wrapper.find('[data-test="thread-terminal"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="right-sidebar-tab"][data-kind="file-browser"]').exists()).toBe(true);

    // The + menu opens a terminal for this conversation and focuses it when called again.
    await wrapper.get('[data-test="right-sidebar-add"]').trigger("click");
    await wrapper.get('[data-test="right-sidebar-add-terminal"]').trigger("click");
    await flushPromises();
    await flushPromises();
    expect(opens()).toBe(2);
    expect(tabs()).toHaveLength(1);
    await wrapper.get('[data-test="right-sidebar-add"]').trigger("click");
    await wrapper.get('[data-test="right-sidebar-add-terminal"]').trigger("click");
    await flushPromises();
    await flushPromises();
    expect(opens()).toBe(2);
    expect(tabs()).toHaveLength(1);
    expect(wrapper.get('[data-test="right-sidebar-tab"][data-kind="terminal"]').attributes("aria-selected")).toBe("true");

    // Collapsed: pressing topbar Terminal reopens the panel on that same live terminal.
    await wrapper.get('[data-test="right-sidebar-collapse"]').trigger("click");
    await flushPromises();
    await wrapper.get('[data-test="workbench-tool-terminal"]').trigger("click");
    await flushPromises();
    expect(opens()).toBe(2);
    expect(closes()).toBe(1);
    expect((wrapper.get('[data-test="right-sidebar"]').element as HTMLElement).style.display).toBe("");
    expect(wrapper.get('[data-test="thread-terminal"]').isVisible()).toBe(true);
    wrapper.unmount();
  });

  it("releases live terminals when close-others or close-all removes their tab", async () => {
    const { fake, wrapper } = await mountShell();
    const opens = () => fake.calls.filter((call) => call.name === "terminal.open").length;
    const closes = () => fake.calls.filter((call) => call.name === "terminal.close").length;

    await wrapper.get('[data-test="workbench-tool-terminal"]').trigger("click");
    await flushPromises();
    await flushPromises();
    await wrapper.get('[data-test="workbench-files-toggle"]').trigger("click");
    await flushPromises();
    expect(opens()).toBe(1);
    expect(wrapper.find('[data-test="thread-terminal"]').exists()).toBe(true);

    // Keeping Files closes the terminal tab: its terminal is released.
    await wrapper.get('[data-test="right-sidebar-tab"][data-kind="file-browser"]').trigger("contextmenu", { clientX: 20, clientY: 20 });
    await wrapper.get('[data-test="right-sidebar-menu-close-others"]').trigger("click");
    await flushPromises();
    await flushPromises();
    expect(closes()).toBe(1);
    expect(wrapper.find('[data-test="thread-terminal"]').exists()).toBe(false);
    expect(wrapper.findAll('[data-test="right-sidebar-tab"]')).toHaveLength(1);

    // Reopen a terminal, make Files active, then close-all releases that terminal too.
    await wrapper.get('[data-test="workbench-tool-terminal"]').trigger("click");
    await flushPromises();
    await flushPromises();
    expect(opens()).toBe(2);
    await wrapper.get('[data-test="workbench-files-toggle"]').trigger("click");
    await flushPromises();
    await wrapper.get('[data-test="right-sidebar-tab"][data-kind="file-browser"]').trigger("contextmenu", { clientX: 20, clientY: 20 });
    await wrapper.get('[data-test="right-sidebar-menu-close-all"]').trigger("click");
    await flushPromises();
    await flushPromises();
    expect(closes()).toBe(2);
    expect(wrapper.find('[data-test="thread-terminal"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="right-sidebar"]').exists()).toBe(false);
    wrapper.unmount();
  });

  it("releases the live terminal when its conversation is deleted", async () => {
    const { fake, wrapper } = await mountShell();
    await wrapper.get('[data-test="workbench-tool-terminal"]').trigger("click");
    await flushPromises();
    await flushPromises();
    expect(wrapper.find('[data-test="thread-terminal"]').exists()).toBe(true);

    wrapper.findComponent(ThreadPane).vm.$emit("removed", { instanceId: "i1", threadId: "t1" });
    await flushPromises();
    await flushPromises();
    expect(fake.calls.filter((call) => call.name === "terminal.close").length).toBe(1);
    expect(wrapper.find('[data-test="thread-terminal"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="right-sidebar"]').exists()).toBe(false);
    wrapper.unmount();
  });

  it("releases only the deleted conversation's live terminal on ThreadPane deleted", async () => {
    const { fake, wrapper } = await mountShell();
    const opensFor = (threadId: string) => fake.calls.filter(
      (call) => call.name === "terminal.open" && (call.input as { threadId?: string }).threadId === threadId,
    ).length;
    const closesFor = (terminalId: string) => fake.calls.filter(
      (call) => call.name === "terminal.close" && (call.input as { terminalId?: string }).terminalId === terminalId,
    ).length;

    await wrapper.get('[data-test="workbench-tool-terminal"]').trigger("click");
    await flushPromises();
    await flushPromises();
    await wrapper.get('[data-test="thread-row-t2"] .thread-row-main').trigger("click");
    await flushPromises();
    await wrapper.get('[data-test="workbench-tool-terminal"]').trigger("click");
    await flushPromises();
    await flushPromises();
    expect(wrapper.findAll('[data-test="thread-terminal"]')).toHaveLength(2);
    expect(opensFor("t1")).toBe(1);
    expect(opensFor("t2")).toBe(1);

    await wrapper.get('[data-test="thread-row-t1"] .thread-row-main').trigger("click");
    await flushPromises();
    wrapper.findComponent(ThreadPane).vm.$emit("deleted", { instanceId: "i1", threadId: "t1" });
    await flushPromises();
    await flushPromises();

    expect(closesFor("term-i1-t1")).toBe(1);
    expect(closesFor("term-i1-t2")).toBe(0);
    expect(wrapper.findAll('[data-test="thread-terminal"]')).toHaveLength(1);
    // Closing the active window selects its neighbour, so t2's terminal is already visible.
    expect(wrapper.get('[data-test="thread-terminal"]').isVisible()).toBe(true);

    // t2 keeps its own live terminal: coming back to it does not reconnect.
    await wrapper.get('[data-test="thread-row-t2"] .thread-row-main').trigger("click");
    await flushPromises();
    await flushPromises();
    expect(opensFor("t2")).toBe(1);
    expect(closesFor("term-i1-t2")).toBe(0);
    expect(wrapper.get('[data-test="thread-terminal"]').isVisible()).toBe(true);
    wrapper.unmount();
  });

  it("releases only the removed instance's live terminals", async () => {
    const { fake, wrapper } = await mountShell();
    const closesFor = (terminalId: string) => fake.calls.filter(
      (call) => call.name === "terminal.close" && (call.input as { terminalId?: string }).terminalId === terminalId,
    ).length;
    const opensFor = (threadId: string) => fake.calls.filter(
      (call) => call.name === "terminal.open" && (call.input as { threadId?: string }).threadId === threadId,
    ).length;

    await wrapper.get('[data-test="workbench-tool-terminal"]').trigger("click");
    await flushPromises();
    await flushPromises();
    wrapper.findComponent(ToastHost).vm.$emit("open-scope", { instanceId: "i2", threadId: "r1" });
    await flushPromises();
    await flushPromises();
    await wrapper.get('[data-test="workbench-tool-terminal"]').trigger("click");
    await flushPromises();
    await flushPromises();
    expect(opensFor("t1")).toBe(1);
    expect(opensFor("r1")).toBe(1);
    expect(wrapper.findAll('[data-test="thread-terminal"]')).toHaveLength(2);

    await openMore(wrapper);
    await wrapper.get('[data-test="workbench-manage-instance"]').trigger("click");
    await flushPromises();
    wrapper.findComponent(ManageInstanceDialog).vm.$emit("removed", "i1");
    await flushPromises();
    await flushPromises();

    expect(closesFor("term-i1-t1")).toBe(1);
    expect(closesFor("term-i2-r1")).toBe(0);
    expect(wrapper.findAll('[data-test="thread-terminal"]')).toHaveLength(1);
    expect(wrapper.get('[data-test="thread-terminal"]').isVisible()).toBe(true);
    expect(wrapper.get('[data-test="right-sidebar-tab"][data-kind="terminal"]').attributes("aria-selected")).toBe("true");
    wrapper.unmount();
  });

  it("releases live terminals when the account namespace changes", async () => {
    const account = await mountShell();
    await account.wrapper.get('[data-test="workbench-tool-terminal"]').trigger("click");
    await flushPromises();
    await flushPromises();
    expect(account.wrapper.find('[data-test="thread-terminal"]').exists()).toBe(true);
    account.store.setRecentNamespace("relay:bob");
    await flushPromises();
    await flushPromises();
    expect(account.fake.calls.filter((call) => call.name === "terminal.close").length).toBe(1);
    expect(account.wrapper.find('[data-test="thread-terminal"]').exists()).toBe(false);
    expect(account.wrapper.find('[data-test="right-sidebar"]').exists()).toBe(false);
    account.wrapper.unmount();
  });

  it("releases live terminals when the viewport becomes mobile", async () => {
    const mobile = await mountShell();
    await mobile.wrapper.get('[data-test="workbench-tool-terminal"]').trigger("click");
    await flushPromises();
    await flushPromises();
    expect(mobile.wrapper.find('[data-test="thread-terminal"]').exists()).toBe(true);
    window.innerWidth = 800;
    window.dispatchEvent(new Event("resize"));
    await nextTick();
    await flushPromises();
    await flushPromises();
    expect(mobile.fake.calls.filter((call) => call.name === "terminal.close").length).toBe(1);
    expect(mobile.wrapper.find('[data-test="thread-terminal"]').exists()).toBe(false);
    mobile.wrapper.unmount();
  });

  it("mounts the built-in terminal and desktop panels when no host slot overrides them", async () => {
    const { wrapper } = await mountShell();
    await wrapper.get('[data-test="workbench-tool-terminal"]').trigger("click");
    await flushPromises();
    expect(wrapper.find('[data-test="thread-terminal"]').exists()).toBe(true);

    await openMore(wrapper);
    await wrapper.get('[data-test="workbench-tool-desktop"]').trigger("click");
    await flushPromises();
    await flushPromises();
    // The default picture is the encoded stream; the legacy RFB panel is the
    // fallback (its toolbar still carries smooth mode and credentials).
    expect(wrapper.find('[data-test="desktop-stream"]').exists()).toBe(true);
  });

  it("forwards an auth token to the transport and toggles the workbench locale", async () => {
    const { fake, store } = setup();
    const wrapper = mount(WorkbenchShell, {
      props: {
        store,
        initialPanes: [{ instanceId: "i1", threadId: "t1" }],
        autoLoad: false,
        authToken: "relay-token",
      },
    });
    await flushPromises();
    expect(fake.tokens).toEqual(["relay-token"]);

    await openMore(wrapper);
    await wrapper.get('[data-test="workbench-language-toggle"]').trigger("click");
    expect(wrapper.emitted("locale-change")?.at(-1)).toEqual(["zh"]);
  });

  it.each([
    { action: "workbench-sidebar-toggle", focused: "thread-sidebar-search", close: "workbench-sidebar-backdrop" },
    { action: "workbench-files-toggle", focused: "files-close", close: "files-close" },
    { action: "workbench-tool-terminal", focused: "workbench-tool-terminal", close: "workbench-tool-terminal" },
  ])("moves focus into $action and returns it to the mobile bar", async ({ action, focused, close }) => {
    window.innerWidth = 800;
    const { wrapper } = await mountShell({ attachTo: document.body });
    onTestFinished(() => wrapper.unmount());
    const more = '[data-test="mobile-more"]';
    const initialTrigger = wrapper.get<HTMLButtonElement>(more);
    initialTrigger.element.focus();
    await initialTrigger.trigger("click");
    await flushPromises();
    const details = document.querySelector('[data-test="mobile-session-details-sheet"]');
    expect(details).not.toBeNull();
    details!.querySelector<HTMLButtonElement>(`[data-test="${action}"]`)!.click();
    await flushPromises();
    expect(document.querySelector('[data-test="mobile-session-details-sheet"]')).toBeNull();
    expect(document.activeElement).toBe(wrapper.get(`[data-test="${focused}"]`).element);
    await wrapper.get(`[data-test="${close}"]`).trigger("click");
    await flushPromises();
    expect(document.activeElement).toBe(wrapper.get(more).element);
  });

  it("focuses the visible action in a Files drawer overridden by a plugin and restores the trigger", async () => {
    window.innerWidth = 800;
    const { wrapper } = await mountShell({ attachTo: document.body });
    onTestFinished(() => wrapper.unmount());
    const host = (wrapper.getComponent(PluginSlot).vm.$ as unknown as { provides: Record<symbol, unknown> })
      .provides[PLUGIN_UI_HOST_KEY] as PluginUIHost;
    (host as unknown as { loadModule: () => Promise<{ activate: (ui: WorkbenchUI) => void }> }).loadModule = async () => ({
      activate(ui) {
        ui.override("files.panel", (element) => {
          element.innerHTML = `
            <button disabled>Unavailable</button>
            <div style="display: none"><button data-test="files-close">Hidden close</button></div>
            <button data-test="plugin-files-action">Plugin files</button>`;
        });
      },
    });
    await host.sync([{
      id: "plugin-files", name: "Plugin files", version: "1.0.0", enabled: true,
      revision: 1, webRevision: 1, webAssetUrl: "/api/plugins/plugin-files/web/asset.js", rpcs: [],
    }]);
    const trigger = wrapper.get<HTMLButtonElement>('[data-test="mobile-more"]');
    trigger.element.focus();
    await trigger.trigger("click");
    document.querySelector<HTMLButtonElement>('[data-test="mobile-session-details-sheet"] [data-test="workbench-files-toggle"]')!.click();
    await flushPromises();
    expect(document.activeElement).toBe(wrapper.get('[data-test="plugin-files-action"]').element);
    await wrapper.get('[data-test="workbench-files-backdrop"]').trigger("click");
    expect(document.activeElement).toBe(trigger.element);
  });

  it("opens the unified create dialog with the active instance", async () => {
    const { wrapper } = await mountShell();
    await wrapper.get('[data-test="workbench-new"]').trigger("click");
    await flushPromises();
    expect(wrapper.find('[data-test="thread-dialog"]').exists()).toBe(true);
    expect(wrapper.get('[data-test="thread-dialog-instance-badge"]').attributes("data-instance-id")).toBe("i1");
  });

  it("keeps an open pane and create dialog stable across a realtime reconnect", async () => {
    const fake = fakeClient({
      "remote.instances.list": () => ({ instances: [makeRuntimeStatus("i1")] }),
      "remote.agents.list": () => ({ agents: [{ name: "codex", driver: "codex" }] }),
      "threads.list": () => ({ items: [makeThread({ id: "t1", title: "Ship" })] }),
      "threads.get": () => ({ thread: makeThread({ id: "t1", title: "Ship" }) }),
      "threads.timeline.get": () => ({ events: [], hasMore: false, clearEpoch: 0, revision: 1 }),
      "interactions.list": () => ({ interactions: [] }),
      "workspaces.list": () => ({ workspaces: [makeWorkspace("w1")] }),
      "plugins.list": () => ({ plugins: officialPluginManifests() }),
      "plugin.market.catalog": () => ({ plugins: [] }),
    });
    const store = createThreadEngine(fake.client);
    const wrapper = mount(WorkbenchShell, {
      props: {
        store,
        initialPanes: [{ instanceId: "i1", threadId: "t1" }],
        autoLoad: false,
      },
    });
    await flushPromises();
    await flushPromises();

    await wrapper.get('[data-test="workbench-new"]').trigger("click");
    await flushPromises();
    await wrapper.get('[data-test="thread-dialog-title"]').setValue("unfinished draft");
    const paneBefore = wrapper.get('[data-test="workbench-pane-0"]').element;
    const host = (wrapper.findComponent(PluginSlot).vm.$ as unknown as { provides: Record<symbol, unknown> })
      .provides[PLUGIN_UI_HOST_KEY] as PluginUIHost;
    const revisionBefore = host.revision.value;
    const pluginListsBefore = fake.calls.filter((call) => call.name === "plugins.list").length;
    const catalogCallsBefore = fake.calls.filter((call) => call.name === "plugin.market.catalog").length;

    fake.reconnect();
    await flushPromises();
    await flushPromises();

    expect(wrapper.get('[data-test="workbench-pane-0"]').element).toBe(paneBefore);
    expect(wrapper.find('[data-test="thread-dialog"]').exists()).toBe(true);
    expect((wrapper.get('[data-test="thread-dialog-title"]').element as HTMLInputElement).value).toBe("unfinished draft");
    expect(host.revision.value).toBe(revisionBefore);
    expect(fake.calls.filter((call) => call.name === "plugins.list")).toHaveLength(pluginListsBefore + 2);
    expect(fake.calls.filter((call) => call.name === "plugin.market.catalog")).toHaveLength(catalogCallsBefore + 1);
  });

  it("shows a manual PWA refresh action only when an update is ready", async () => {
    const { wrapper } = await mountShell();
    expect(wrapper.find('[data-test="workbench-pwa-update"]').exists()).toBe(false);

    pwaUpdateReady.value = true;
    await flushPromises();
    const button = wrapper.get('[data-test="workbench-pwa-update"]');
    expect(button.text()).toBe("");
    expect(button.attributes("title")).toBe("New version available — refresh");
    expect(button.attributes("aria-label")).toBe("New version available — refresh");
    await button.trigger("click");
    expect(applyPwaUpdate).toHaveBeenCalledTimes(1);
  });

  it("opens Wave 1 tools from the global shortcut and topbar", async () => {
    const { wrapper } = await mountShell();
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "k", ctrlKey: true }));
    await flushPromises();
    expect(wrapper.find('[data-test="command-palette"]').exists()).toBe(true);
    await wrapper.get('[data-test="command-palette"]').trigger("click");

    await openMore(wrapper);
    await wrapper.get('[data-test="workbench-inbox-open"]').trigger("click");
    expect(wrapper.find('[data-test="needs-you-inbox"]').exists()).toBe(true);
    await wrapper.get('[data-test="needs-you-close"]').trigger("click");

    await openMore(wrapper);
    await wrapper.get('[data-test="workbench-tasks-open"]').trigger("click");
    expect(wrapper.find('[data-test="scheduled-tasks-panel"]').exists()).toBe(true);
    await wrapper.get('[data-test="scheduled-tasks-close"]').trigger("click");

    await openMore(wrapper);
    await wrapper.get('[data-test="workbench-manage-instance"]').trigger("click");
    expect(wrapper.find('[data-test="manage-instance-dialog"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="workspaces-manager"]').exists()).toBe(true);
  });

  it("focuses the command palette before slow instances finish loading", async () => {
    const slowInstance = deferred<void>();
    const fake = fakeClient({
      "remote.instances.list": () => ({ instances: [makeRuntimeStatus("i1")] }),
      "threads.list": async () => {
        await slowInstance.promise;
        return { items: [makeThread({ id: "t1", title: "Ship" })] };
      },
      "workspaces.list": () => ({ workspaces: [makeWorkspace("w1")] }),
      "plugins.list": () => ({ plugins: officialPluginManifests() }),
    });
    const store = createThreadEngine(fake.client);
    const wrapper = mount(WorkbenchShell, {
      props: {
        store,
        initialPanes: [{ instanceId: "i1", threadId: "t1" }],
        autoLoad: false,
      },
      attachTo: document.body,
    });
    await flushPromises();

    window.dispatchEvent(new KeyboardEvent("keydown", { key: "k", ctrlKey: true }));
    await nextTick();
    await nextTick();
    const input = wrapper.get('[data-test="command-palette-input"]').element as HTMLInputElement;
    expect(document.activeElement).toBe(input);

    await wrapper.get('[data-test="command-palette-input"]').trigger("keydown", { key: "Escape" });
    expect(wrapper.find('[data-test="command-palette"]').exists()).toBe(false);

    wrapper.unmount();
    slowInstance.resolve();
  });

  it("emits active-scope for host integrations", async () => {
    const { wrapper } = await mountShell();
    expect(wrapper.emitted("active-scope")?.at(-1)?.[0]).toEqual({ instanceId: "i1", threadId: "t1" });
    // Splitting a sidebar row opens it beside: the main conversation stays active.
    await wrapper.get('[data-test="thread-row-t2"] [data-test="thread-row-menu"]').trigger("click");
    await nextTick();
    await wrapper.get('[data-test="thread-row-t2"] [data-test="thread-split"]').trigger("click");
    await flushPromises();
    expect(wrapper.emitted("active-scope")?.at(-1)?.[0]).toEqual({ instanceId: "i1", threadId: "t1" });
    // A plain open still moves the active conversation.
    await wrapper.get('[data-test="thread-row-t2"] .thread-row-main').trigger("click");
    await flushPromises();
    expect(wrapper.emitted("active-scope")?.at(-1)?.[0]).toEqual({ instanceId: "i1", threadId: "t2" });
  });

  it("lets a plugin take over the whole app and escape back to the native shell", async () => {
    const { wrapper } = await mountShell();
    const host = (wrapper.findComponent(PluginSlot).vm.$ as unknown as { provides: Record<symbol, unknown> })
      .provides[PLUGIN_UI_HOST_KEY] as PluginUIHost;
    host.rootApp.value = {
      pluginId: "web",
      render: (el) => { el.textContent = "custom root app"; },
    };
    await nextTick();
    await flushPromises();

    expect(wrapper.find('[data-test="workbench-shell"]').exists()).toBe(false);
    expect(wrapper.get('[data-test="root-app"]').text()).toContain("custom root app");
    await wrapper.get('[data-test="root-app-escape"] button').trigger("click");
    expect(wrapper.get('[data-test="root-app-escape"]').text()).toContain("Plugin Center");
    await wrapper.get('[data-test="root-app-escape"]').findAll("button")[1]!.trigger("click");
    await nextTick();
    await flushPromises();

    expect(wrapper.find('[data-test="root-app"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="workbench-shell"]').exists()).toBe(true);
  });

  it("falls back to the native shell when a root renderer throws", async () => {
    const { wrapper } = await mountShell();
    const host = (wrapper.findComponent(PluginSlot).vm.$ as unknown as { provides: Record<symbol, unknown> })
      .provides[PLUGIN_UI_HOST_KEY] as PluginUIHost;
    host.rootApp.value = {
      pluginId: "web",
      render: async () => { throw new Error("custom root crashed"); },
    };
    await nextTick();
    await flushPromises();

    expect(wrapper.find('[data-test="root-app"]').exists()).toBe(false);
    expect(wrapper.get('[data-test="workbench-shell"]').text()).toContain("custom root crashed");
  });

  it("ignores root takeovers in safe mode and offers a rollback banner", async () => {
    window.history.replaceState({}, "", "/?safe=1&webShellRollback=1&reason=ready-timeout");
    const { wrapper } = await mountShell();
    const host = (wrapper.findComponent(PluginSlot).vm.$ as unknown as { provides: Record<symbol, unknown> })
      .provides[PLUGIN_UI_HOST_KEY] as PluginUIHost;
    host.rootApp.value = { pluginId: "web", render: () => {} };
    await nextTick();
    await flushPromises();

    expect(wrapper.find('[data-test="root-app"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="workbench-safe-mode"]').exists()).toBe(true);
    expect(wrapper.get('[data-test="web-shell-rollback"]').text()).toContain("ready-timeout");
  });

  it("treats the rescue path as safe mode and never loads plugin assets", async () => {
    window.history.replaceState({}, "", "/__rescue");
    const { fake, wrapper } = await mountShell();
    const host = (wrapper.findComponent(PluginSlot).vm.$ as unknown as { provides: Record<symbol, unknown> })
      .provides[PLUGIN_UI_HOST_KEY] as PluginUIHost;
    host.rootApp.value = { pluginId: "web", render: () => {} };
    await nextTick();
    await flushPromises();

    expect(fake.calls.some((call) => call.name === "plugins.list")).toBe(false);
    expect(fake.calls.some((call) => call.name === "plugin.team.goal.list")).toBe(false);
    expect(wrapper.find('[data-test="root-app"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="workbench-safe-mode"]').exists()).toBe(true);
  });

  it("restores the built-in Web Shell from the rollback banner", async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({ url: String(input), init });
      const body = String(input) === "/api/config" ? { hostMode: "local" } : { ok: true, data: { mode: "builtin" } };
      return { ok: true, status: 200, json: async () => body } as Response;
    }));
    window.history.replaceState({}, "", "/?safe=1&webShellRollback=1");
    const { wrapper } = await mountShell();
    await wrapper.get('[data-test="web-shell-reset"]').trigger("click");
    await flushPromises();

    const reset = calls.find((call) => call.url === "/api/rpc");
    expect(JSON.parse(String(reset?.init?.body))).toEqual({ name: "plugin.web_shell.reset", input: {} });
    expect(document.body.textContent).toContain("built-in Web Shell is active");
  });
});
