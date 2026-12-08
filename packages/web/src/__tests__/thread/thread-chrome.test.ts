import { afterEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { flushPromises, mount } from "@vue/test-utils";
import { nextTick, ref } from "vue";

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
  const { ref: vueRef } = await import("vue");
  return { pwaUpdateReady: vueRef(false), applyPwaUpdate: vi.fn() };
});

import ThreadHeader from "../../thread/ThreadHeader.vue";
import ThreadPane from "../../thread/ThreadPane.vue";
import ThreadTimeline from "../../thread/ThreadTimeline.vue";
import TraceOverlayDrawer from "../../components/TraceOverlayDrawer.vue";
import WorkbenchShell from "../../thread/WorkbenchShell.vue";
import { KIND_ADAPTERS } from "../../thread/kind-adapters";
import { PLUGIN_UI_HOST_KEY, type PluginUIHost } from "../../thread/plugin-ui";
import { createThreadEngine } from "../../thread/store";
import { i18n } from "../../i18n";
import { fakeClient, makeRuntimeStatus, makeThread, makeWorkspace } from "./helpers";

const scope = { instanceId: "i1", threadId: "t1" };

function slotHost(overrides: string[]): PluginUIHost {
  return {
    revision: ref(0),
    hasOverride: (name: string) => overrides.includes(name),
    adapterFor: () => undefined,
    getState: () => ({ safeMode: false, activeScope: null, activeView: null, locale: "en", theme: "dark" }),
    render: (_kind: string, name: string, element: HTMLElement) => {
      element.innerHTML = `<span data-test="plugin-override" data-name="${name}">Plugin override</span>`;
      return () => {};
    },
  } as unknown as PluginUIHost;
}

function shellSetup() {
  const fake = fakeClient({
    "remote.instances.list": () => ({ instances: [makeRuntimeStatus("i1"), makeRuntimeStatus("i2")] }),
    "threads.list": (input) => ({
      items: (input as { instanceId?: string }).instanceId === "i1"
        ? [makeThread({ id: "t1", title: "Ship" }), makeThread({ id: "t2", title: "Review", kind: "group" })]
        : [makeThread({ id: "r1", title: "Remote" })],
    }),
    "workspaces.list": () => ({ workspaces: [makeWorkspace("w1")] }),
    "plugins.list": () => ({ plugins: [] }),
  });
  return { fake, store: createThreadEngine(fake.client) };
}

afterEach(() => {
  i18n.global.locale.value = "en";
  localStorage.removeItem("relay-locale");
  document.documentElement.lang = "en";
  window.innerWidth = 1280;
  window.history.replaceState({}, "", "/");
});

describe("thread chrome", () => {
  it("drops the duplicated session banner from a pane but keeps both banner slots", () => {
    const fake = fakeClient({ "plugin.topics.list": () => ({ topics: [] }) });
    const store = createThreadEngine(fake.client);
    store.ensurePane(scope);
    store.pane(scope)!.thread = makeThread({
      id: "t1",
      title: "Scoped",
      switchTarget: { agent: "codex", model: "gpt-5", effort: "high" },
    });

    const wrapper = mount(ThreadPane, { props: { scope, store, autoLoad: false } });

    // The header already shows title and agent: no second copy under it.
    expect(wrapper.find('[data-test="session-model-banner"]').exists()).toBe(false);
    expect(wrapper.find("[data-plugin-slot='pane.banner']").exists()).toBe(true);
    expect(wrapper.find("[data-plugin-slot='thread.banner']").exists()).toBe(true);
    // Model / agent switching sits with the composer it applies to, not in the header.
    expect(wrapper.find('.thread-header [data-test="thread-switch-trigger"]').exists()).toBe(false);
    expect(wrapper.get('[data-test="thread-composer"] [data-test="thread-switch-trigger"]').element).toBeTruthy();
    expect(wrapper.find('.thread-header [data-test="thread-usage"]').exists()).toBe(false);
  });

  it("still renders plugin content in the pane and thread banner slots", async () => {
    const fake = fakeClient({ "plugin.topics.list": () => ({ topics: [] }) });
    const store = createThreadEngine(fake.client);
    store.ensurePane(scope);
    store.pane(scope)!.thread = makeThread({ id: "t1", title: "Scoped" });

    const wrapper = mount(ThreadPane, {
      props: { scope, store, autoLoad: false, locale: "en" },
      global: { provide: { [PLUGIN_UI_HOST_KEY]: slotHost(["pane.banner", "thread.banner"]) } },
    });
    await flushPromises();

    expect(wrapper.get("[data-plugin-slot='pane.banner'] [data-test='plugin-override']").attributes("data-name"))
      .toBe("pane.banner");
    expect(wrapper.get("[data-plugin-slot='thread.banner'] [data-test='plugin-override']").attributes("data-name"))
      .toBe("thread.banner");
  });

  it("only exposes the pane bar once the workbench is actually split", async () => {
    const { store } = shellSetup();
    const wrapper = mount(WorkbenchShell, {
      props: { store, initialPanes: [{ instanceId: "i1", threadId: "t1" }], autoLoad: false },
    });
    await flushPromises();
    await flushPromises();

    // A lone pane has no reorder/close chrome: the bar would repeat the header.
    const lone = wrapper.get(".workbench-pane-bar");
    expect((lone.element as HTMLElement).style.display).toBe("none");

    await wrapper.get('[data-test="sidebar-tab-bots"]').trigger("click");
    await wrapper.get('[data-test="thread-row-t2"] [data-test="thread-row-menu"]').trigger("click");
    await wrapper.get('[data-test="thread-row-t2"] [data-test="thread-split"]').trigger("click");
    await flushPromises();
    await nextTick();

    expect(wrapper.findAll(".workbench-pane")).toHaveLength(2);
    // jsdom caches computed styles, so read the v-show inline display instead of isVisible().
    expect(wrapper.findAll(".workbench-pane-bar").every((bar) => (bar.element as HTMLElement).style.display !== "none")).toBe(true);
    expect(wrapper.findAll('[data-test="workbench-pane-close-0"], [data-test="workbench-pane-close-1"]')).toHaveLength(2);
  });

  it("toggles default trace, reopens it, and switches to a reply's turn", async () => {
    const scope = { instanceId: "i1", threadId: "t1" };
    const fake = fakeClient({
      "turns.runs.list": () => ({ items: [], hasMore: false }),
    });
    const store = createThreadEngine(fake.client);
    const pane = store.openPane(scope);
    pane.thread = makeThread({ id: "t1", title: "Trace test" });
    const wrapper = mount(ThreadPane, { props: { scope, store, autoLoad: false } });
    await flushPromises();
    const drawer = wrapper.findComponent(TraceOverlayDrawer);
    const headerTrace = wrapper.get('[data-test="thread-trace-open"]');

    await headerTrace.trigger("click");
    expect(drawer.props("open")).toBe(true);
    expect(drawer.props("turnId")).toBeNull();
    await headerTrace.trigger("click");
    expect(drawer.props("open")).toBe(false);
    await headerTrace.trigger("click");
    expect(drawer.props("open")).toBe(true);
    expect(drawer.props("turnId")).toBeNull();

    wrapper.findComponent(ThreadTimeline).vm.$emit("trace", "turn-1");
    await nextTick();
    expect(drawer.props("open")).toBe(true);
    expect(drawer.props("turnId")).toBe("turn-1");
  });

  it("keeps a plain Session header quiet but keeps every action and its events", async () => {
    const fake = fakeClient({ "plugin.topics.list": () => ({ topics: [] }) });
    const store = createThreadEngine(fake.client);
    const wrapper = mount(ThreadHeader, {
      props: {
        scope,
        store,
        thread: makeThread({ id: "t1", title: "Minimal" }),
        adapter: KIND_ADAPTERS.session,
        driver: "codex",
        locale: "en",
      },
    });

    // No loud SESSION badge and no duplicated driver chip.
    expect(wrapper.get('[data-test="thread-kind"]').isVisible()).toBe(false);
    expect(wrapper.find('[data-test="thread-driver"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="thread-switch-trigger"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="thread-usage"]').exists()).toBe(false);
    expect(wrapper.get('[data-test="thread-title"]').text()).toBe("Minimal");
    // The agent is identifiable at a glance instead of as a text chip.
    expect(wrapper.get('[data-test="agent-icon"]').attributes("data-driver")).toBe("codex");

    await wrapper.get('[data-test="thread-clear"]').trigger("click");
    await wrapper.get('[data-test="thread-delete"]').trigger("click");
    await wrapper.get('[data-test="thread-archive"]').trigger("click");
    expect(wrapper.get('[data-test="thread-clear"]').text()).toBe("");
    expect(wrapper.get('[data-test="thread-clear"]').attributes("aria-label")).toBeTruthy();
    expect(wrapper.get('[data-test="thread-trace-open"]').attributes("aria-label")).toBe("Run details");
    expect(wrapper.get('[data-test="thread-trace-open"]').attributes("title")).toBe("Run details");
    expect(wrapper.emitted("clear")).toHaveLength(1);
    expect(wrapper.emitted("delete")).toHaveLength(1);
    expect(wrapper.emitted("archive")?.[0]).toEqual([true]);
  });

  it("resolves the brand icon from the thread when the pane passes no driver", () => {
    const fake = fakeClient({});
    const store = createThreadEngine(fake.client);
    const wrapper = mount(ThreadHeader, {
      props: {
        scope,
        store,
        thread: makeThread({ id: "t1", title: "Minimal", switchTarget: { agent: "antigravity" } }),
        adapter: KIND_ADAPTERS.session,
        locale: "en",
      },
    });

    expect(wrapper.get('[data-test="agent-icon"]').attributes("data-driver")).toBe("antigravity");
  });

  it("keeps the type label for a kind the reader has to tell apart", () => {
    const fake = fakeClient({ "plugin.topics.list": () => ({ topics: [] }) });
    const store = createThreadEngine(fake.client);
    const wrapper = mount(ThreadHeader, {
      props: {
        scope,
        store,
        thread: makeThread({ id: "t1", kind: "group", title: "Crew" }),
        adapter: KIND_ADAPTERS.group,
        driver: "codex",
        locale: "en",
      },
    });

    expect(wrapper.get('[data-test="thread-kind"]').isVisible()).toBe(true);
    expect(wrapper.get('[data-test="thread-kind"]').text()).toBe("group");
    // Bots and groups already show the agent in their avatar, so no second Agent glyph.
    expect(wrapper.find('[data-test="agent-icon"]').exists()).toBe(false);
    // The action row is icon-only, so a half-width pane keeps room for the title.
    expect(wrapper.get('[data-test="thread-worktree"]').text()).toBe("");
    expect(wrapper.get('[data-test="thread-worktree"]').attributes("aria-label")).toBe("Worktree");
    expect(wrapper.get('[data-test="thread-worktree"]').attributes("title")).toBe("Worktree");
    expect(wrapper.get('[data-test="thread-roundtable"]').text()).toBe("");
    expect(wrapper.get('[data-test="thread-roundtable"]').attributes("aria-label")).toBe("Roundtable");
    expect(wrapper.get('[data-test="thread-policy"]').attributes("aria-label")).toBe("Policy");
  });

  it("keeps a single compact header row on the shared mobile breakpoint", () => {
    const source = readFileSync(`${process.cwd()}/src/thread/ThreadHeader.vue`, "utf8");

    expect(source).not.toContain("@media (max-width: 640px)");
    expect(source).toContain("@media (max-width: 1023px)");
    expect(source).toContain("clip: rect(0, 0, 0, 0)");
    expect(source).toContain("border-bottom: 1px solid var(--hairline)");
    expect(source).toContain("background: var(--fill-hover)");
    expect(source).toContain("flex-wrap: nowrap");
  });

  it("keeps the header override context backwards compatible after the composer migration", async () => {
    const seen: Array<Record<string, unknown>> = [];
    const host = {
      revision: ref(0),
      hasOverride: () => true,
      adapterFor: () => undefined,
      getState: () => ({ safeMode: false, activeScope: null, activeView: null, locale: "en", theme: "dark" }),
      render: (_kind: string, _name: string, element: HTMLElement, context: Record<string, unknown>) => {
        seen.push(context);
        element.innerHTML = `<span data-test="plugin-thread-header">Plugin header</span>`;
        return () => {};
      },
    } as unknown as PluginUIHost;
    const fake = fakeClient({ "plugin.topics.list": () => ({ topics: [] }) });
    const store = createThreadEngine(fake.client);
    const wrapper = mount(ThreadHeader, {
      props: {
        scope,
        store,
        thread: makeThread({ id: "t1", title: "Minimal", switchTarget: { agent: "codex", model: "gpt-5" } }),
        adapter: KIND_ADAPTERS.session,
        usage: { contextTokens: 40, contextWindow: 100, percent: 40 },
        usageSource: "rpc",
        switchPending: { agent: "claude" },
        locale: "en",
      },
      global: { provide: { [PLUGIN_UI_HOST_KEY]: host } },
    });
    await flushPromises();

    const context = seen.at(-1)!;
    expect((context.usage as { percent: number }).percent).toBe(40);
    expect(context.usageSource).toBe("rpc");
    expect((context.switchPending as { agent: string }).agent).toBe("claude");
    expect(typeof context.switchTarget).toBe("function");
    expect(typeof context.cancelSwitch).toBe("function");
    expect(typeof context.openUsage).toBe("function");
    expect(wrapper.find('[data-test="plugin-thread-header"]').exists()).toBe(true);
  });

  it("keeps the header, action and topic slots working", async () => {
    const fake = fakeClient({ "plugin.topics.list": () => ({ topics: [] }) });
    const store = createThreadEngine(fake.client);
    const wrapper = mount(ThreadHeader, {
      props: {
        scope,
        store,
        thread: makeThread({ id: "t1", kind: "direct", title: "Bot" }),
        adapter: KIND_ADAPTERS.direct,
        driver: "codex",
        locale: "en",
      },
      global: { provide: { [PLUGIN_UI_HOST_KEY]: slotHost(["pane.header.actions", "thread.topics"]) } },
    });
    await flushPromises();

    expect(wrapper.find("[data-plugin-slot='thread.header']").exists()).toBe(true);
    expect(wrapper.get("[data-plugin-slot='pane.header.actions'] [data-test='plugin-override']").attributes("data-name"))
      .toBe("pane.header.actions");
    expect(wrapper.get("[data-plugin-slot='thread.topics'] [data-test='plugin-override']").attributes("data-name"))
      .toBe("thread.topics");
    // Native actions are still there next to the injected ones.
    expect(wrapper.find('[data-test="thread-fork"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="thread-clear"]').exists()).toBe(true);
  });
});
