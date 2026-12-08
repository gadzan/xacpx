import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import { nextTick } from "vue";
import ThreadPane from "../../thread/ThreadPane.vue";
import WorkbenchShell from "../../thread/WorkbenchShell.vue";
import { PLUGIN_UI_HOST_KEY, PluginUIHost } from "../../thread/plugin-ui";
import { createThreadEngine } from "../../thread/store";
import { modalLayers } from "../../lib/mobile-back";
import { fakeClient, makeRuntimeStatus, makeThread } from "./helpers";

const scope = { instanceId: "i1", threadId: "t1" };
const select = (id: string) => `[data-test="${id}"]`;
const sheetSelector = select("mobile-session-details-sheet");
const plugin = {
  id: "test-ui", name: "Test UI", version: "1.0.0", enabled: true,
  revision: 1, webRevision: 1, webAssetUrl: "/test-ui.js", rpcs: [],
};

function setup(withUsage = true) {
  const thread = makeThread({ id: "t1", title: "Ship", switchTarget: { agent: "codex", model: "gpt-5" } });
  const fake = fakeClient({
    "remote.instances.list": () => ({ instances: [makeRuntimeStatus("i1", { name: "Workbench fixture" })] }),
    "threads.list": () => ({ items: [thread] }),
    "threads.get": () => ({ thread }),
    "threads.timeline.get": () => ({ events: [], hasMore: false, clearEpoch: 0, revision: 1 }),
    "plugins.list": () => ({ plugins: [plugin] }),
    "plugin.market.catalog": () => ({ plugins: [] }),
    "plugin.usage.get": () => ({ usage: withUsage ? { contextTokens: 80, contextWindow: 200, cost: { amount: 0.125, currency: "USD" } } : null }),
  });
  const store = createThreadEngine(fake.client);
  store.ensurePane(scope).thread = thread;
  return store;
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
    expect(card.textContent).toContain("gpt-5");
    expect(card.querySelectorAll('[data-plugin-slot="thread.usage"]')).toHaveLength(1);
    expect(card.textContent).toContain("Usage extension");
    expect(card.querySelector(select("usage-percent"))?.textContent).toBe(withUsage ? "40%" : undefined);
    if (withUsage) expect(card.querySelector(select("usage-cost"))?.textContent).toContain("0.125");
    expect(sheet.querySelector('[data-plugin-slot="pane.header.actions"]')?.textContent).toContain("Action for t1");
    expect(wrapper.find('[data-plugin-slot="pane.header.actions"]').exists()).toBe(false);
    expect(sheet.querySelectorAll(`${select("mobile-session-open")} button`)).toHaveLength(8);
    expect(sheet.querySelector(`${select("mobile-session-conversation")} ${select("thread-delete")}`)?.classList).toContain("is-danger");
  });

  it("preserves explicit thread.header replacements on mobile", async () => {
    const store = setup();
    const host = new PluginUIHost({
      store,
      safeMode: false,
      getState: () => ({ activeScope: scope, activeView: null, safeMode: false, locale: "en", theme: "light" }),
      loadModule: async () => ({ activate(ui) {
        ui.override("thread.header", (element) => { element.textContent = "Custom mobile header"; });
      } }),
    });
    await host.refresh();
    const wrapper = mount(ThreadPane, {
      props: { scope, store, autoLoad: false, mobileChrome: true },
      global: { provide: { [PLUGIN_UI_HOST_KEY]: host } },
    });
    onTestFinished(() => { wrapper.unmount(); host.dispose(); });
    await flushPromises();
    expect(wrapper.get('[data-plugin-slot="thread.header"]').text()).toBe("Custom mobile header");
    expect(wrapper.find(select("thread-header")).exists()).toBe(false);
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
