import { describe, expect, it, vi } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import { nextTick, reactive } from "vue";
import type { Thread } from "@ganglion/xacpx-relay-protocol";
import CommandPalette from "../../components/CommandPalette.vue";
import QuickSwitchSheet from "../../components/QuickSwitchSheet.vue";
import { PluginUIHost, PLUGIN_UI_HOST_KEY, type WebPluginManifest, type WorkbenchUI } from "../../thread/plugin-ui";
import { createThreadEngine } from "../../thread/store";
import { fakeClient, makeThread } from "./helpers";

const INSTANCE_ID = "i1";
const DIRECT_SCOPE = { instanceId: INSTANCE_ID, threadId: "bot-1" };
const SESSION_SCOPE = { instanceId: INSTANCE_ID, threadId: "session-1" };

function threads(): Thread[] {
  const direct = makeThread({
    id: "bot-1",
    title: "Atlas",
    kind: "direct",
    executionDriver: "codex",
    updatedAt: "2026-12-05T00:00:00.000Z",
  });
  Object.assign(direct, { settings: { persona: "Release captain", botDisabled: true } });

  const group = makeThread({
    id: "group-1",
    title: "Review crew",
    kind: "group",
    updatedAt: "2026-12-04T00:00:00.000Z",
  });
  Object.assign(group, {
    settings: {
      description: "Ships the diff",
      members: [
        { id: "member-ada", name: "Ada", enabled: true },
        { id: "member-lin", name: "Lin", enabled: false },
      ],
    },
  });

  const topic = makeThread({
    id: "topic-1",
    title: "Release plan",
    kind: "topic",
    parentThreadId: "group-1",
    updatedAt: "2026-12-03T00:00:00.000Z",
  });
  Object.assign(topic, { settings: { members: [{ id: "member-sol", name: "Sol", enabled: true }] } });

  const session = makeThread({
    id: "session-1",
    title: "Ship the release",
    kind: "session",
    executionDriver: "claude",
    updatedAt: "2026-12-02T00:00:00.000Z",
  });

  return [direct, group, topic, session];
}

function manifest(): WebPluginManifest {
  return {
    id: "commands-ui",
    name: "Commands UI",
    version: "1.0.0",
    enabled: true,
    revision: 1,
    webRevision: 1,
    webAssetUrl: "/plugin.js",
    rpcs: [],
  };
}

function threadHandlers(items: Thread[]) {
  return {
    "remote.instances.list": () => ({ instances: [{ instanceId: INSTANCE_ID, online: true, capabilities: [], name: "LEGION" }] }),
    "threads.list": () => ({ items }),
  };
}

async function paletteFixture() {
  const state = reactive({
    safeMode: false,
    activeScope: SESSION_SCOPE as typeof SESSION_SCOPE | null,
    activeView: null as string | null,
    locale: "en",
    theme: "dark" as "dark" | "light",
  });
  const fake = fakeClient(threadHandlers(threads()));
  const store = createThreadEngine(fake.client);
  const host = new PluginUIHost({
    store,
    safeMode: false,
    getState: () => state,
    loadModule: async () => ({
      activate(ui: WorkbenchUI) {
        ui.registerCommand({
          id: "ship",
          label: "Ship release",
          description: "Deploy the current branch",
          category: "Release",
          shortcut: "Ctrl+Enter",
          run: () => {},
        });
      },
    }),
  });
  await host.sync([manifest()]);
  const wrapper = mount(CommandPalette, {
    props: { store, locale: "en" },
    global: { provide: { [PLUGIN_UI_HOST_KEY]: host } },
  });
  await flushPromises();
  await flushPromises();
  return { wrapper, store, host };
}

async function quickFixture() {
  const fake = fakeClient(threadHandlers(threads()));
  const store = createThreadEngine(fake.client);
  store.setRecentNamespace("__test_quick_switch__");
  await store.loadRemoteInstances(true);
  await store.loadThreads({ instanceId: INSTANCE_ID, limit: 200 });
  store.rememberRecentThread(DIRECT_SCOPE, store.threadsFor(INSTANCE_ID).find((thread) => thread.id === "bot-1"));
  return store;
}

function mountQuick(store: ReturnType<typeof createThreadEngine>, locale = "en") {
  return mount(QuickSwitchSheet, {
    props: { store, locale, activeScope: DIRECT_SCOPE },
  });
}

function typeInto(element: Element | null, value: string): void {
  if (!(element instanceof HTMLInputElement)) throw new Error("search input missing");
  element.value = value;
  element.dispatchEvent(new Event("input", { bubbles: true }));
}

function composingKey(panel: Element, key: string): void {
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
  Object.defineProperty(event, "isComposing", { value: true });
  panel.dispatchEvent(event);
}

describe("CommandPalette Cindy-style partner search", () => {
  it("renders bot, group and session identities in grouped sections", async () => {
    const { wrapper, host } = await paletteFixture();

    expect(wrapper.findAll('[data-test="command-palette-row"]')).toHaveLength(5);
    expect(wrapper.findAll('[data-test="command-palette-section"]').map((section) => section.text())).toEqual([
      "Bots & Groups",
      "Sessions",
      "Commands",
    ]);
    expect(wrapper.findAll('[data-test="command-palette-row"][data-section="teammates"]')).toHaveLength(3);
    expect(wrapper.findAll('[data-test="command-palette-row"][data-section="sessions"]')).toHaveLength(1);
    expect(wrapper.findAll('[data-test="command-palette-row"][data-section="commands"]')).toHaveLength(1);

    expect(wrapper.findAll('[data-test="command-palette-icon"][data-icon="bot"] [data-test="bot-avatar"]')).toHaveLength(1);
    expect(wrapper.findAll('[data-test="command-palette-icon"][data-icon="group"] [data-test="group-avatar-stack"]')).toHaveLength(2);
    expect(wrapper.findAll('[data-test="command-palette-icon"][data-icon="session"] [data-test="agent-icon"]')).toHaveLength(1);

    const direct = wrapper.findAll('[data-test="command-palette-row"]').find((row) => row.text().includes("Atlas"))!;
    expect(direct.find('[data-test="command-palette-subtitle"]').text()).toBe("Release captain");
    expect(direct.find('[data-test="command-palette-disabled"]').text()).toBe("Disabled");
    expect(wrapper.get('[data-plugin-command="commands-ui:ship"]').text()).toContain("Deploy the current branch");

    wrapper.unmount();
    host.dispose();
  });

  it("searches persona, keeps disabled bots navigable, and selects the bot scope", async () => {
    const { wrapper, host } = await paletteFixture();

    await wrapper.get('[data-test="command-palette-input"]').setValue("release captain");
    const rows = wrapper.findAll('[data-test="command-palette-row"]');
    expect(rows).toHaveLength(1);
    expect(wrapper.findAll('[data-test="command-palette-section"]').map((section) => section.text())).toEqual(["Bots & Groups"]);
    expect(rows[0].text()).toContain("Atlas");
    expect(rows[0].find('[data-test="command-palette-disabled"]').exists()).toBe(true);
    expect(rows[0].find('[data-test="command-palette-subtitle"]').text()).toBe("Release captain");

    await rows[0].trigger("click");
    expect(wrapper.emitted("select-scope")?.[0]).toEqual([DIRECT_SCOPE]);
    expect(wrapper.emitted("close")).toHaveLength(1);

    wrapper.unmount();
    host.dispose();
  });

  it("moves across groups with the keyboard, keeps the active row visible, and respects IME composition", async () => {
    const scrollIntoView = vi.fn();
    Object.defineProperty(Element.prototype, "scrollIntoView", { configurable: true, value: scrollIntoView });
    try {
      const { wrapper, host } = await paletteFixture();
      const input = wrapper.get('[data-test="command-palette-input"]');

      await input.trigger("keydown", { key: "ArrowDown" });
      await input.trigger("keydown", { key: "ArrowDown" });
      await input.trigger("keydown", { key: "ArrowDown" });
      await nextTick();
      const rows = wrapper.findAll('[data-test="command-palette-row"]');
      expect(rows[3].classes()).toContain("active");
      expect(rows[3].text()).toContain("Ship the release");
      expect(scrollIntoView).toHaveBeenCalledWith({ block: "nearest" });

      composingKey(wrapper.get(".palette-panel").element, "Enter");
      await nextTick();
      expect(wrapper.emitted("select-scope")).toBeUndefined();
      expect(wrapper.emitted("close")).toBeUndefined();

      composingKey(wrapper.get(".palette-panel").element, "Escape");
      await nextTick();
      expect(wrapper.emitted("close")).toBeUndefined();

      await input.trigger("keydown", { key: "Enter" });
      expect(wrapper.emitted("select-scope")?.[0]).toEqual([SESSION_SCOPE]);
      expect(wrapper.emitted("close")).toHaveLength(1);

      wrapper.unmount();
      host.dispose();
    } finally {
      Reflect.deleteProperty(Element.prototype, "scrollIntoView");
    }
  });
});

describe("QuickSwitchSheet Cindy-style partner search", () => {
  it("shows bot, group, topic and session identities with friendly subtitles", async () => {
    const store = await quickFixture();
    const wrapper = mountQuick(store);
    await flushPromises();
    await nextTick();

    const sheet = document.querySelector('[data-test="quick-switch-sheet"]');
    expect(sheet).not.toBeNull();
    const recent = document.querySelector<HTMLElement>('[data-test="quick-switch-recent"]');
    expect(recent?.textContent).toContain("Release captain");
    expect(recent?.textContent).toContain("LEGION");
    expect(recent?.querySelector('[data-test="bot-avatar"]')).not.toBeNull();
    expect(recent?.querySelector('[data-test="quick-switch-disabled"]')?.textContent).toBe("Disabled");
    expect(recent?.getAttribute("aria-current")).toBe("true");

    const allRows = [...document.querySelectorAll<HTMLElement>('[data-test="quick-switch-all"]')];
    expect(allRows).toHaveLength(3);
    expect(allRows.find((row) => row.textContent?.includes("Review crew"))?.querySelector('[data-test="group-avatar-stack"]')).not.toBeNull();
    expect(allRows.find((row) => row.textContent?.includes("Release plan"))?.querySelector('[data-test="group-avatar-stack"]')).not.toBeNull();
    expect(allRows.find((row) => row.textContent?.includes("Ship the release"))?.querySelector('[data-test="agent-icon"]')).not.toBeNull();
    expect(allRows.find((row) => row.textContent?.includes("Review crew"))?.textContent).toContain("Ada · Lin · LEGION");
    expect(allRows.find((row) => row.textContent?.includes("Ship the release"))?.textContent).toContain("Session · LEGION");
    expect(sheet?.textContent).not.toMatch(/\bdirect\b/i);

    wrapper.unmount();
  });

  it("searches persona and shows a clear empty state when nothing matches", async () => {
    const store = await quickFixture();
    const wrapper = mountQuick(store);
    await flushPromises();
    await nextTick();

    typeInto(document.querySelector('[data-test="quick-switch-search"]'), "release captain");
    await nextTick();
    expect(document.querySelectorAll('[data-test="quick-switch-recent"]')).toHaveLength(1);
    expect(document.querySelectorAll('[data-test="quick-switch-all"]')).toHaveLength(0);

    typeInto(document.querySelector('[data-test="quick-switch-search"]'), "not-a-partner");
    await nextTick();
    expect(document.querySelectorAll('[data-test="quick-switch-recent"]')).toHaveLength(0);
    expect(document.querySelectorAll('[data-test="quick-switch-all"]')).toHaveLength(0);
    expect(document.querySelector('[data-test="quick-switch-empty"]')?.textContent).toContain("No conversations match");

    wrapper.unmount();
  });

  it("uses Chinese friendly kind labels instead of raw thread kinds", async () => {
    const store = await quickFixture();
    const direct = store.threadsFor(INSTANCE_ID).find((thread) => thread.id === "bot-1")!;
    Object.assign(direct, { settings: { botDisabled: true } });
    const wrapper = mountQuick(store, "zh-CN");
    await flushPromises();
    await nextTick();

    const sheet = document.querySelector('[data-test="quick-switch-sheet"]');
    expect(sheet?.textContent).toContain("伙伴 · LEGION");
    expect(sheet?.textContent).toContain("会话 · LEGION");
    expect(sheet?.textContent).not.toMatch(/\bdirect\b/i);

    wrapper.unmount();
  });
});
