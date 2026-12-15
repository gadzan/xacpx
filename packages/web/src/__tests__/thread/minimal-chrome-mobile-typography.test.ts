import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { nextTick } from "vue";
import { flushPromises, mount } from "@vue/test-utils";
import { createPinia, setActivePinia } from "pinia";
import ThreadTimeline from "../../thread/ThreadTimeline.vue";
import ThreadComposer from "../../components/ThreadComposer.vue";
import WorkbenchShell from "../../thread/WorkbenchShell.vue";
import { adapterFor } from "../../thread/kind-adapters";
import { PLUGIN_UI_HOST_KEY, PluginUIHost, type WorkbenchState } from "../../thread/plugin-ui";
import { quickActionActivations } from "../../thread/workbench-quick-actions";
import { createThreadEngine } from "../../thread/store";
import { makeEvent, makeRuntimeStatus, makeThread, makeWorkspace, fakeClient } from "./helpers";

const HERE = dirname(fileURLToPath(import.meta.url));
const rootSource = (path: string) => readFileSync(join(HERE, "../..", path), "utf8");
const select = (id: string) => `[data-test="${id}"]`;

function stubScrollMetrics(scroller: HTMLElement, top: number): void {
  Object.defineProperties(scroller, {
    scrollHeight: { value: 2000, configurable: true },
    clientHeight: { value: 400, configurable: true },
    scrollTop: { value: top, writable: true, configurable: true },
  });
}

async function settle(): Promise<void> {
  await nextTick();
  await flushPromises();
}

beforeEach(() => {
  setActivePinia(createPinia());
  localStorage.clear();
});

afterEach(() => {
  vi.useRealTimers();
  window.innerWidth = 1280;
  document.body.innerHTML = "";
});

describe("intent-driven jump-to-bottom", () => {
  it("shows while scrolling down, hides on upward intent and fades after two seconds", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const wrapper = mount(ThreadTimeline, {
      props: { events: [makeEvent("t1", 1)], kind: "session", scope: { instanceId: "i1", threadId: "t1" } },
      attachTo: document.body,
    });
    await settle();
    const scroller = wrapper.get(select("thread-timeline")).element as HTMLElement;
    stubScrollMetrics(scroller, 100);
    scroller.dispatchEvent(new Event("scroll"));
    await settle();
    expect(wrapper.find(select("jump-latest")).exists()).toBe(true);
    expect(wrapper.find(".jump-scrim").exists()).toBe(true);
    expect(wrapper.get(select("jump-latest")).attributes("title")).toBe("Back to bottom");

    vi.advanceTimersByTime(1999);
    await settle();
    expect(wrapper.find(select("jump-latest")).exists()).toBe(true);
    vi.advanceTimersByTime(2);
    await settle();
    expect(wrapper.find(select("jump-latest")).exists()).toBe(false);
    expect(wrapper.find(".jump-scrim").exists()).toBe(false);

    // A fresh downward delta raises it again; scrolling up puts it away at once.
    stubScrollMetrics(scroller, 240);
    scroller.dispatchEvent(new Event("scroll"));
    await settle();
    expect(wrapper.find(select("jump-latest")).exists()).toBe(true);
    stubScrollMetrics(scroller, 120);
    scroller.dispatchEvent(new Event("scroll"));
    await settle();
    expect(wrapper.find(select("jump-latest")).exists()).toBe(false);

    // Reaching the bottom clears everything.
    stubScrollMetrics(scroller, 240);
    scroller.dispatchEvent(new Event("scroll"));
    await settle();
    expect(wrapper.find(select("jump-latest")).exists()).toBe(true);
    stubScrollMetrics(scroller, 1600);
    scroller.dispatchEvent(new Event("scroll"));
    await settle();
    expect(wrapper.find(select("jump-latest")).exists()).toBe(false);
    wrapper.unmount();
  });

  it("pauses the auto-hide while the pointer or keyboard focus rests on the disc", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const wrapper = mount(ThreadTimeline, {
      props: { events: [makeEvent("t1", 1)], kind: "session", scope: { instanceId: "i1", threadId: "t1" } },
      attachTo: document.body,
    });
    await settle();
    const scroller = wrapper.get(select("thread-timeline")).element as HTMLElement;
    stubScrollMetrics(scroller, 100);
    scroller.dispatchEvent(new Event("scroll"));
    await settle();
    const button = wrapper.get(select("jump-latest"));
    await button.trigger("mouseenter");
    vi.advanceTimersByTime(6000);
    await settle();
    expect(wrapper.find(select("jump-latest")).exists()).toBe(true);
    await button.trigger("mouseleave");
    vi.advanceTimersByTime(2000);
    await settle();
    expect(wrapper.find(select("jump-latest")).exists()).toBe(false);

    stubScrollMetrics(scroller, 260);
    scroller.dispatchEvent(new Event("scroll"));
    await settle();
    const focused = wrapper.get(select("jump-latest"));
    await focused.trigger("focus");
    vi.advanceTimersByTime(6000);
    await settle();
    expect(wrapper.find(select("jump-latest")).exists()).toBe(true);
    await focused.trigger("blur");
    vi.advanceTimersByTime(2000);
    await settle();
    expect(wrapper.find(select("jump-latest")).exists()).toBe(false);
    wrapper.unmount();
  });

  it("keeps an unread badge visible without scroll intent and resets it on jump", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const wrapper = mount(ThreadTimeline, {
      props: { events: [makeEvent("t1", 1)], kind: "session", scope: { instanceId: "i1", threadId: "t1" } },
      attachTo: document.body,
    });
    await settle();
    const scroller = wrapper.get(select("thread-timeline")).element as HTMLElement;
    stubScrollMetrics(scroller, 100);
    scroller.dispatchEvent(new Event("scroll"));
    await settle();
    vi.advanceTimersByTime(2000);
    await settle();
    expect(wrapper.find(select("jump-latest")).exists()).toBe(false);

    await wrapper.setProps({ events: [makeEvent("t1", 1), makeEvent("t1", 2, { payload: { text: "new", role: "assistant" } })] });
    await settle();
    await settle();
    expect(wrapper.find(select("jump-latest")).exists()).toBe(true);
    const button = wrapper.get(select("jump-latest"));
    expect(button.text()).toBe("1");
    expect(button.attributes("title")).toBe("1 new message · Back to bottom");
    expect(button.attributes("aria-label")).toBe("1 new message · Back to bottom");

    vi.advanceTimersByTime(5000);
    await settle();
    expect(wrapper.find(select("jump-latest")).exists()).toBe(true);

    await button.trigger("click");
    await settle();
    expect(scroller.scrollTop).toBe(2000);
    expect(wrapper.find(select("jump-latest")).exists()).toBe(false);
    expect(wrapper.find(".jump-scrim").exists()).toBe(false);
    wrapper.unmount();
  });
});

describe("composer quick actions removed", () => {
  it("renders no recommended-command row while the slash menu still opens", async () => {
    const fake = fakeClient({ "runtime.capabilities.get": () => ({ models: [], efforts: {}, commands: {} }) });
    const store = createThreadEngine(fake.client);
    const state: WorkbenchState = {
      safeMode: false,
      activeScope: { instanceId: "i1", threadId: "t1" },
      activeView: null,
      locale: "en",
      theme: "light",
    };
    const host = new PluginUIHost({
      store,
      safeMode: false,
      getState: () => state,
      loadModule: async () => ({ activate: () => {} }),
    });
    await host.syncBuiltInPlugins(quickActionActivations());
    const wrapper = mount(ThreadComposer, {
      props: {
        adapter: adapterFor("session"),
        store,
        draftKey: "i1:t1",
        commands: [{ name: "/status", aliases: [], description: "Runtime status", hasInput: false }],
      },
      attachTo: document.body,
      global: { provide: { [PLUGIN_UI_HOST_KEY]: host } },
    });
    await settle();
    expect(wrapper.find(select("composer-quick-actions")).exists()).toBe(false);
    expect(wrapper.find(select("composer-quick-action")).exists()).toBe(false);
    expect(wrapper.find('[data-action-id="core:status"]').exists()).toBe(false);

    const textarea = wrapper.get(select("thread-composer-text"));
    await textarea.setValue("/st");
    (textarea.element as HTMLTextAreaElement).focus();
    await settle();
    await vi.waitFor(() => {
      expect(wrapper.findAll(select("thread-command-item")).length).toBeGreaterThan(0);
    });
    expect(wrapper.findAll(select("thread-command-item"))[0]!.text()).toContain("Runtime status");
    wrapper.unmount();
    host.dispose();
  });

  it("has no dead chip components left behind", () => {
    expect(existsSync(join(HERE, "../../components/ComposerQuickActions.vue"))).toBe(false);
    expect(existsSync(join(HERE, "../../components/ComposerQuickActionChooser.vue"))).toBe(false);
    expect(rootSource("components/ThreadComposer.vue")).not.toContain("ComposerQuickActions");
  });
});

describe("icon-first controls carry hover titles and aria labels", () => {
  it("keeps Stop all as a pure icon with a title and aria-label", () => {
    const wrapper = mount(ThreadComposer, { props: { adapter: adapterFor("group"), streaming: true, locale: "en" } });
    const stopAll = wrapper.get(select("thread-composer-stop-all"));
    expect(stopAll.text()).toBe("");
    expect(stopAll.attributes("title")).toBe("Stop all");
    expect(stopAll.attributes("aria-label")).toBe("Stop all");
    expect(stopAll.element.firstElementChild?.tagName.toLowerCase()).toBe("svg");
    expect(stopAll.find("span").exists()).toBe(false);
    wrapper.unmount();
  });

  it("keeps right-sidebar icon controls titled", () => {
    const tabBar = rootSource("thread/right-sidebar/TabBar.vue");
    for (const token of [':title="labels.add"', ':title="labels.collapse"', ':title="maximized ? labels.restore : labels.maximize"', ':title="labels.close"']) {
      expect(tabBar).toContain(token);
    }
    expect(rootSource("thread/right-sidebar/tabs/ReviewTabBody.vue")).toContain(':title="localized(\'Clear filter\', \'清除过滤\')"');
    expect(rootSource("thread/right-sidebar/tabs/TeamFlowCanvas.vue")).toContain(':title="t(\'team.flow.close\')"');
    expect(rootSource("thread/right-sidebar/tabs/TeamPanelBody.vue")).toContain(':title="t(\'team.refresh\')"');
  });
});

describe("conversation typography", () => {
  it("tightens message prose, headings and code without touching the coarse-pointer input rule", () => {
    const row = rootSource("components/TranscriptRow.vue");
    expect(row).toContain("font-size: 0.875rem;");
    expect(row).not.toContain("font-size: 0.9375rem;");
    const turn = rootSource("components/TurnParts.vue");
    expect(turn).toContain("font-size: 0.875rem;");
    expect(turn).not.toContain("font-size: 0.9375rem;");
    const timeline = rootSource("thread/ThreadTimeline.vue");
    expect(timeline).toContain("text-sm leading-[1.6]");
    const markdown = rootSource("components/StreamMarkdown.vue");
    expect(markdown).toMatch(/\.stream-md h1 \{\s*font-size: 1\.16em;/);
    expect(markdown).toMatch(/\.stream-md h2 \{\s*font-size: 1\.08em;/);
    expect(markdown).toMatch(/\.stream-md h3 \{\s*font-size: 1em;/);
    expect(markdown).toContain("font-size: 12.5px;");
    expect(markdown).not.toContain("font-size: 13px;");
    expect(rootSource("components/ReasoningPanel.vue")).toContain("text-[12.5px]");
    const css = rootSource("style.css");
    expect(css).toContain("@media (pointer: coarse) { input, textarea, select { font-size: 16px !important; } }");
  });
});

function mobileStore() {
  const thread = makeThread({ id: "t1", title: "Ship" });
  const fake = fakeClient({
    "remote.instances.list": () => ({ instances: [makeRuntimeStatus("i1", { name: "LEGION" })] }),
    "threads.list": () => ({ items: [thread] }),
    "threads.get": () => ({ thread }),
    "threads.timeline.get": () => ({ events: [], hasMore: false, clearEpoch: 0, revision: 1 }),
    "workspaces.list": () => ({ workspaces: [makeWorkspace()] }),
    "plugins.list": () => ({ plugins: [] }),
  });
  return createThreadEngine(fake.client);
}

describe("mobile information architecture", () => {
  it.each([390, 320])("keeps desktop chrome off the %ipx phone and titles every bar control", async (width) => {
    window.innerWidth = width;
    const store = mobileStore();
    const wrapper = mount(WorkbenchShell, {
      attachTo: document.body,
      props: { store, initialPanes: [{ instanceId: "i1", threadId: "t1" }], autoLoad: false },
    });
    await flushPromises();
    await flushPromises();
    expect(wrapper.find(".workbench-toolbar").exists()).toBe(false);
    expect(wrapper.find('[data-test="right-sidebar"]').exists()).toBe(false);
    const bar = wrapper.get(select("mobile-session-bar"));
    expect(bar.find(select("mobile-back")).exists()).toBe(true);
    expect(bar.find(select("mobile-session-title")).exists()).toBe(true);
    expect(bar.find(select("mobile-more")).exists()).toBe(true);
    for (const control of bar.findAll("button")) {
      expect((control.attributes("title") ?? "").length, control.html()).toBeGreaterThan(0);
      expect((control.attributes("aria-label") ?? "").length, control.html()).toBeGreaterThan(0);
    }
    // The slim resting input exposes only attach + send until the reader touches it.
    const surface = wrapper.get(select("composer-surface"));
    expect(surface.classes()).toContain("is-mobile-resting");
    await wrapper.get(select("mobile-more")).trigger("click");
    await nextTick();
    await flushPromises();
    const sheet = document.querySelector(select("mobile-session-details-sheet"));
    expect(sheet).not.toBeNull();
    expect(sheet?.querySelector(select("mobile-session-split"))).not.toBeNull();
    expect(sheet?.querySelector(select("workbench-files-toggle"))).not.toBeNull();
    expect(sheet?.querySelector(select("workbench-tool-terminal"))).not.toBeNull();
    wrapper.unmount();
  });
});
