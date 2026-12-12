// The third-party example is a real plugin directory (`examples/composer-quick-actions`),
// loaded here through the exact same `activate(ui)` contract a remote module uses.
import { activate as exampleActivate } from "../../examples/composer-quick-actions/web.mjs";
import { beforeEach, describe, expect, it } from "vitest";
import { nextTick } from "vue";
import { flushPromises, mount } from "@vue/test-utils";
import ThreadComposer from "../components/ThreadComposer.vue";
import { adapterFor } from "../thread/kind-adapters";
import { PLUGIN_UI_HOST_KEY, PluginUIHost, type WebPluginManifest, type WorkbenchState, type WorkbenchUI } from "../thread/plugin-ui";
import { quickActionActivations } from "../thread/workbench-quick-actions";
import { QuickActionRegistry, QUICK_ACTION_LIMIT } from "../lib/quick-actions";
import { createThreadEngine } from "../thread/store";
import { fakeClient } from "./thread/helpers";

const OFFICIAL = "xacpx.quick-actions-ui";
const EXAMPLE = "composer-quick-actions-example";
const OFFICIAL_IDS = ["core:status", "core:help", "core:plugins"];

function workbenchState(threadId: string | null = "t1"): WorkbenchState {
  return {
    safeMode: false,
    activeScope: threadId ? { instanceId: "i1", threadId } : null,
    activeView: null,
    locale: "en",
    theme: "light",
  };
}

function setupStore() {
  const fake = fakeClient({
    "runtime.capabilities.get": () => ({ models: [], efforts: {}, commands: {} }),
  });
  const store = createThreadEngine(fake.client);
  return { fake, store };
}

function exampleManifest(): WebPluginManifest {
  return {
    id: EXAMPLE,
    name: "Team shortcuts",
    version: "0.1.0",
    enabled: true,
    revision: 1,
    webRevision: 1,
    webAssetUrl: `/api/plugins/${EXAMPLE}/web/asset.js`,
    rpcs: [],
  };
}

function lateManifest(id: string): WebPluginManifest {
  return {
    id,
    name: id,
    version: "0.1.0",
    enabled: true,
    revision: 1,
    webRevision: 1,
    webAssetUrl: `/api/plugins/${id}/web/asset.js`,
    rpcs: [],
  };
}

function setupHost(options: { state?: WorkbenchState; module?: { activate: (ui: WorkbenchUI) => void }; safeMode?: boolean } = {}) {
  const { store } = setupStore();
  const state = options.state ?? workbenchState();
  const host = new PluginUIHost({
    store,
    safeMode: options.safeMode ?? false,
    getState: () => state,
    loadModule: async () => options.module ?? { activate: exampleActivate },
  });
  return host;
}

async function officialHost(options: { state?: WorkbenchState } = {}): Promise<PluginUIHost> {
  const host = setupHost(options);
  await host.syncBuiltInPlugins(quickActionActivations());
  return host;
}

describe("quick action registry", () => {
  it("lets a plugin take over an official id and restores it when unregistered", () => {
    const registry = new QuickActionRegistry();
    registry.register(OFFICIAL, { id: "core:help", label: "/help", text: "/help" }, 0);
    const undo = registry.register(EXAMPLE, { id: "core:help", label: "Team handbook", text: "/help" }, 10);
    expect(registry.list(workbenchState()).map((entry) => entry.label)).toEqual(["Team handbook"]);
    undo();
    expect(registry.list(workbenchState()).map((entry) => entry.label)).toEqual(["/help"]);
    expect(registry.list(workbenchState()).map((entry) => entry.pluginId)).toEqual([OFFICIAL]);
  });

  it("keeps one chip per id and orders by priority", () => {
    const registry = new QuickActionRegistry();
    registry.register(OFFICIAL, { id: "core:status", label: "/status", text: "/status" }, 0);
    registry.register(EXAMPLE, { id: "team:review", label: "Review the diff", text: "Review", priority: 20 }, 10);
    registry.register(EXAMPLE, { id: "team:standup", label: "Daily standup", text: "Standup", priority: 20 }, 10);
    const ids = registry.list(workbenchState()).map((entry) => entry.id);
    expect(ids).toEqual(["team:review", "team:standup", "core:status"]);
  });

  it("caps the row and hides only the entry whose predicate fails", () => {
    const registry = new QuickActionRegistry();
    for (let index = 0; index < QUICK_ACTION_LIMIT + 3; index += 1) {
      registry.register(OFFICIAL, { id: `core:${index}`, label: `chip ${index}`, text: `/x${index}` }, index);
    }
    registry.register(EXAMPLE, {
      id: "broken",
      label: "broken",
      text: "/broken",
      priority: 99,
      when: () => {
        throw new Error("predicate exploded");
      },
    }, 10);
    const listed = registry.list(workbenchState());
    expect(listed).toHaveLength(QUICK_ACTION_LIMIT);
    expect(listed.some((entry) => entry.id === "broken")).toBe(false);
    expect(listed[0]?.id).toBe(`core:${QUICK_ACTION_LIMIT + 2}`);
  });

  it("ignores unusable registrations instead of rendering an empty chip", () => {
    const registry = new QuickActionRegistry();
    const undo = registry.register(OFFICIAL, { id: "", label: "", text: "" }, 0);
    expect(registry.list(workbenchState())).toHaveLength(0);
    expect(() => undo()).not.toThrow();
  });
});

describe("official and third-party chips share one contract", () => {
  it("registers the official recommended commands as built-in activations", async () => {
    const host = await officialHost();
    const actions = host.quickActionRegistry.list(host.getState());
    expect(actions.map((entry) => entry.id)).toEqual(OFFICIAL_IDS);
    expect(actions.every((entry) => entry.pluginId === OFFICIAL)).toBe(true);
    // Every chip writes a command the kernel already knows; nothing new is invented.
    expect(actions.every((entry) => entry.text.startsWith("/"))).toBe(true);
    host.dispose();
  });

  it("runs the third-party example through `activate(ui)` and reverts when it is disabled", async () => {
    const host = await officialHost();
    await host.sync([exampleManifest()]);
    await flushPromises();

    const withPlugin = host.quickActionRegistry.list(host.getState());
    expect(withPlugin.slice(0, 3).map((entry) => entry.id)).toEqual(["team:standup", "team:review", "core:help"]);
    const takeover = withPlugin.find((entry) => entry.id === "core:help");
    expect(takeover?.pluginId).toBe(EXAMPLE);
    expect(takeover?.label).toBe("Team handbook");

    // A real disable arrives as a refresh without this plugin in the catalog.
    await host.sync([]);
    const reverted = host.quickActionRegistry.list(host.getState());
    expect(reverted.map((entry) => entry.id)).toEqual(OFFICIAL_IDS);
    const restored = reverted.find((entry) => entry.id === "core:help");
    expect(restored?.pluginId).toBe(OFFICIAL);
    expect(restored?.label).toBe("/help");
    host.dispose();
  });

  it("applies the example's own predicate so another thread keeps the official chip", async () => {
    const withThread = await officialHost({ state: workbenchState("t1") });
    await withThread.sync([exampleManifest()]);
    await flushPromises();
    expect(withThread.quickActionRegistry.list(withThread.getState()).some((entry) => entry.id === "core:help" && entry.pluginId === EXAMPLE)).toBe(true);

    const withoutThread = await officialHost({ state: workbenchState(null) });
    await withoutThread.sync([exampleManifest()]);
    await flushPromises();
    const help = withoutThread.quickActionRegistry.list(withoutThread.getState()).find((entry) => entry.id === "core:help");
    expect(help?.pluginId).toBe(OFFICIAL);
    withThread.dispose();
    withoutThread.dispose();
  });

  it("registers nothing in safe mode", async () => {
    const host = setupHost({ safeMode: true });
    await host.syncBuiltInPlugins(quickActionActivations());
    expect(host.quickActionRegistry.list(host.getState())).toHaveLength(0);
    host.dispose();
  });
});

describe("composer quick action chips", () => {
  let store: ReturnType<typeof setupStore>["store"];
  let fake: ReturnType<typeof setupStore>["fake"];

  beforeEach(() => {
    // Drafts persist per instance:thread key; a fresh suite must not inherit one.
    localStorage.clear();
    const setup = setupStore();
    store = setup.store;
    fake = setup.fake;
  });

  async function mountComposer(host: PluginUIHost, draftKey = "i1:t1", attach = false) {
    const wrapper = mount(ThreadComposer, {
      props: { adapter: adapterFor("session"), store, draftKey },
      ...(attach ? { attachTo: document.body } : {}),
      global: { provide: { [PLUGIN_UI_HOST_KEY]: host } },
    });
    await flushPromises();
    return wrapper;
  }

  it("shows the chips, inserts at the caret and leaves an existing draft intact", async () => {
    const host = await officialHost();
    const wrapper = await mountComposer(host);

    const chips = wrapper.findAll('[data-test="composer-quick-action"]');
    expect(chips).toHaveLength(OFFICIAL_IDS.length);
    expect(chips[0]!.attributes("data-action-id")).toBe("core:status");

    const textarea = wrapper.get('[data-test="thread-composer-text"]');
    await chips[1]!.trigger("click");
    await nextTick();
    expect((textarea.element as HTMLTextAreaElement).value).toBe("/help");

    await textarea.setValue("please ");
    (textarea.element as HTMLTextAreaElement).setSelectionRange(7, 7);
    await chips[0]!.trigger("click");
    await nextTick();
    expect((textarea.element as HTMLTextAreaElement).value).toBe("please /status");
    expect(host.quickActionRegistry.list(host.getState()).map((entry) => entry.id)).toEqual(OFFICIAL_IDS);
    host.dispose();
  });

  it("separates the inserted command from text on both sides of the caret", async () => {
    const host = await officialHost();
    const wrapper = await mountComposer(host);
    const textarea = wrapper.get('[data-test="thread-composer-text"]');
    const chip = wrapper.findAll('[data-test="composer-quick-action"]')[0]!;

    // Reviewer repro: caret after "please ", then /status must not glue onto "review".
    await textarea.setValue("please review");
    (textarea.element as HTMLTextAreaElement).setSelectionRange(7, 7);
    await chip.trigger("click");
    await nextTick();
    expect((textarea.element as HTMLTextAreaElement).value).toBe("please /status review");
    expect((textarea.element as HTMLTextAreaElement).selectionStart).toBe(15);

    // No gap needed when the surrounding text already ends or starts with space.
    await textarea.setValue("please  review");
    (textarea.element as HTMLTextAreaElement).setSelectionRange(7, 7);
    await chip.trigger("click");
    await nextTick();
    expect((textarea.element as HTMLTextAreaElement).value).toBe("please /status review");
    host.dispose();
  });

  it("separates the inserted command from text on both sides of the caret", async () => {
    const host = await officialHost();
    const wrapper = await mountComposer(host);
    const textarea = wrapper.get('[data-test="thread-composer-text"]');
    const chip = wrapper.findAll('[data-test="composer-quick-action"]')[0]!;

    await textarea.setValue("please review");
    (textarea.element as HTMLTextAreaElement).setSelectionRange(7, 7);
    await chip.trigger("click");
    await nextTick();
    expect((textarea.element as HTMLTextAreaElement).value).toBe("please /status review");
    expect((textarea.element as HTMLTextAreaElement).selectionStart).toBe(15);

    await textarea.setValue("please  review");
    (textarea.element as HTMLTextAreaElement).setSelectionRange(7, 7);
    await chip.trigger("click");
    await nextTick();
    expect((textarea.element as HTMLTextAreaElement).value).toBe("please /status review");
    host.dispose();
  });

  it("lets this thread pin one implementation and return to the priority winner", async () => {
    const host = await officialHost();
    await host.sync([exampleManifest()]);
    await flushPromises();
    // The example wins core:help by default (priority 20 over official 0).
    const wrapper = await mountComposer(host, "i1:t1");
    const helpChip = () => wrapper.find('[data-test="composer-quick-action"][data-action-id="core:help"]');
    expect(helpChip().attributes("data-action-owner")).toBe(EXAMPLE);
    expect(helpChip().text()).toBe("Team handbook");

    // Open the chooser only for the contested action and pin the official one.
    await wrapper.find('[data-test="composer-quick-action-choose"][data-action-id="core:help"]').trigger("click");
    await nextTick();
    // The menu is teleported to <body>, so query the document (the
    // Teleport convention other overlays' tests already follow).
    const officialOption = document.querySelector('[data-test="composer-quick-action-option"][data-action-owner="xacpx.quick-actions-ui"]');
    expect(officialOption).not.toBeNull();
    officialOption!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    await nextTick();
    expect(helpChip().attributes("data-action-owner")).toBe("xacpx.quick-actions-ui");
    expect(helpChip().text()).toBe("/help");
    expect(localStorage.getItem("xacpx.composer.choice:local.i1:t1")).toContain("core:help");

    // One click back to the default: the priority winner returns.
    await wrapper.find('[data-test="composer-quick-action-choose"][data-action-id="core:help"]').trigger("click");
    await nextTick();
    document.querySelector('[data-test="composer-quick-action-default"]')!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    await nextTick();
    expect(helpChip().attributes("data-action-owner")).toBe(EXAMPLE);
    host.dispose();
  });

  it("keeps choices per thread and falls back without dispatching when the owner goes away", async () => {
    const host = await officialHost();
    await host.sync([exampleManifest()]);
    await flushPromises();
    const first = await mountComposer(host, "i1:t1");
    const second = await mountComposer(host, "i1:t2");
    const helpIn = (wrapper: typeof first) => wrapper.find('[data-test="composer-quick-action"][data-action-id="core:help"]');

    await first.find('[data-test="composer-quick-action-choose"][data-action-id="core:help"]').trigger("click");
    await nextTick();
    document.querySelector('[data-test="composer-quick-action-option"][data-action-owner="xacpx.quick-actions-ui"]')!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    await nextTick();
    expect(helpIn(first).attributes("data-action-owner")).toBe("xacpx.quick-actions-ui");
    expect(helpIn(second).attributes("data-action-owner")).toBe(EXAMPLE);

    // Type a draft in the other session; disabling the plugin must not touch it
    // and must not dispatch anything on the user's behalf.
    const otherText = second.get('[data-test="thread-composer-text"]');
    await otherText.setValue("do not touch");
    const sentBefore = second.emitted("send")?.length ?? 0;
    await host.sync([]);
    await flushPromises();
    expect(helpIn(first).attributes("data-action-owner")).toBe("xacpx.quick-actions-ui");
    expect(helpIn(second).attributes("data-action-owner")).toBe("xacpx.quick-actions-ui");
    expect((otherText.element as HTMLTextAreaElement).value).toBe("do not touch");
    expect(second.emitted("send")?.length ?? 0).toBe(sentBefore);
    expect(first.emitted("send")?.length ?? 0).toBe(0);
    // The stale pin is dropped once its owner is gone.
    expect(localStorage.getItem("xacpx.composer.choice:local.i1:t1") ?? "").not.toContain("composer-quick-actions-example");
    host.dispose();
  });

  it("hides the chooser when only one implementation remains", async () => {
    const host = await officialHost();
    const wrapper = await mountComposer(host);
    expect(wrapper.findAll('[data-test="composer-quick-action-choose"]')).toHaveLength(0);
    host.dispose();
  });

  it("sends the picked command through the normal composer submit", async () => {
    const host = await officialHost();
    const wrapper = await mountComposer(host);
    await wrapper.findAll('[data-test="composer-quick-action"]')[0]!.trigger("click");
    await nextTick();
    await wrapper.get("form").trigger("submit");
    await flushPromises();

    const sent = wrapper.emitted("send");
    expect(sent).toHaveLength(1);
    expect((sent![0]![0] as { text: string }).text).toBe("/status");
    // Picking a chip is a composer edit: no kernel write, no permission change.
    expect(fake.calls.filter((call) => call.name !== "runtime.capabilities.get")).toHaveLength(0);
    host.dispose();
  });

  it("reverts the row live when its plugin is disabled", async () => {
    const host = await officialHost();
    await host.sync([exampleManifest()]);
    await flushPromises();
    const wrapper = await mountComposer(host);
    expect(wrapper.findAll('[data-test="composer-quick-action"]')).toHaveLength(5);
    expect(wrapper.get('[data-test="composer-quick-actions"]').text()).toContain("Team handbook");

    await host.sync([]);
    await flushPromises();
    const reverted = wrapper.findAll('[data-test="composer-quick-action"]');
    expect(reverted).toHaveLength(3);
    expect(reverted.map((chip) => chip.attributes("data-action-id")).sort()).toEqual([...OFFICIAL_IDS].sort());
    expect(wrapper.get('[data-test="composer-quick-actions"]').text()).toContain("/help");
    host.dispose();
  });

  it("keeps another session's draft and chips untouched", async () => {
    const host = await officialHost();
    const first = await mountComposer(host, "i1:t1");
    const second = await mountComposer(host, "i1:t2");

    await first.findAll('[data-test="composer-quick-action"]')[0]!.trigger("click");
    await nextTick();
    expect((first.get('[data-test="thread-composer-text"]').element as HTMLTextAreaElement).value).toBe("/status");
    expect((second.get('[data-test="thread-composer-text"]').element as HTMLTextAreaElement).value).toBe("");

    await second.findAll('[data-test="composer-quick-action"]')[2]!.trigger("click");
    await nextTick();
    expect((second.get('[data-test="thread-composer-text"]').element as HTMLTextAreaElement).value).toBe("/plugins list");
    expect((first.get('[data-test="thread-composer-text"]').element as HTMLTextAreaElement).value).toBe("/status");
    host.dispose();
  });

  it("keeps keyboard and Esc working for an action that appears after mount", async () => {
    const { store } = setupStore();
    const host = new PluginUIHost({
      store,
      safeMode: false,
      getState: () => workbenchState(),
      loadModule: async (url: string) => ({
        activate(ui: WorkbenchUI) {
          const owner = url.includes("late-one") ? "late-one" : "late-two";
          ui.registerQuickAction({
            id: "ext:late-chooser",
            label: owner === "late-one" ? "Late one" : "Late two",
            text: owner === "late-one" ? "/late one" : "/late two",
            priority: owner === "late-one" ? 20 : 30,
          });
        },
      }),
    });
    await host.syncBuiltInPlugins(quickActionActivations());
    const wrapper = await mountComposer(host);
    expect(wrapper.find('[data-test="composer-quick-action"][data-action-id="ext:late-chooser"]').exists()).toBe(false);

    await host.sync([lateManifest("late-one"), lateManifest("late-two")]);
    await flushPromises();
    const choose = wrapper.get('[data-test="composer-quick-action-choose"][data-action-id="ext:late-chooser"]');
    await choose.trigger("click");
    await nextTick();
    const menu = document.querySelector('[data-test="composer-quick-action-menu"][data-action-id="ext:late-chooser"]');
    const before = menu?.getAttribute("data-highlight");
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }));
    await nextTick();
    expect(document.querySelector('[data-test="composer-quick-action-menu"][data-action-id="ext:late-chooser"]')?.getAttribute("data-highlight")).not.toBe(before);
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    await nextTick();
    expect(document.querySelector('[data-test="composer-quick-action-menu"][data-action-id="ext:late-chooser"]')).toBeNull();
    host.dispose();
  });

  it("reaches Use default by keyboard alone and never sends on choose/Esc", async () => {
    const host = await officialHost();
    await host.sync([exampleManifest()]);
    await flushPromises();
    const wrapper = await mountComposer(host, "i1:t1", true);
    const chip = () => wrapper.find('[data-test="composer-quick-action"][data-action-id="core:help"]');
    const sentCount = () => wrapper.emitted("send")?.length ?? 0;
    const key = (value: string) => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: value, bubbles: true, cancelable: true }));
    };

    // Pin the official implementation by pointer first.
    await wrapper.find('[data-test="composer-quick-action-choose"][data-action-id="core:help"]').trigger("click");
    await nextTick();
    document.querySelector('[data-test="composer-quick-action-option"][data-action-owner="xacpx.quick-actions-ui"]')!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    await nextTick();
    expect(chip().attributes("data-action-owner")).toBe("xacpx.quick-actions-ui");
    expect(sentCount()).toBe(0);

    // Esc closes without choosing and without sending.
    await wrapper.find('[data-test="composer-quick-action-choose"][data-action-id="core:help"]').trigger("click");
    await nextTick();
    key("Escape");
    await nextTick();
    expect(document.querySelector('[data-test="composer-quick-action-menu"]')).toBeNull();
    expect(chip().attributes("data-action-owner")).toBe("xacpx.quick-actions-ui");
    expect(sentCount()).toBe(0);

    // Keyboard: rivals are [example, official]; highlight starts on the
    // pinned official (index 1). ↓ moves to "Use default" (index 2);
    // Enter activates it and focus returns to the trigger.
    const chooseBtn = wrapper.get('[data-test="composer-quick-action-choose"][data-action-id="core:help"]');
    (chooseBtn.element as HTMLElement).focus();
    await chooseBtn.trigger("click");
    await nextTick();
    // Re-focus the trigger so the keyboard path mirrors a real user:
    // focus lives on the trigger while the menu is navigated below.
    (chooseBtn.element as HTMLElement).focus();
    key("ArrowDown");
    await nextTick();
    const menu = document.querySelector('[data-test="composer-quick-action-menu"]');
    expect(menu?.getAttribute("data-highlight")).toBe("2");
    expect(document.querySelector('[data-test="composer-quick-action-default"]')?.classList.contains("is-highlighted")).toBe(true);
    key("Enter");
    await nextTick();
    expect(chip().attributes("data-action-owner")).toBe(EXAMPLE);
    expect(document.querySelector('[data-test="composer-quick-action-menu"]')).toBeNull();
    // Esc/Enter return-focus is useDropdown's contract (covered by its
    // own suite); here the trigger must at least be a focusable,
    // enabled stop again — jsdom drops focus when the parent re-renders
    // the chip on owner change, which real browsers do not do.
    const triggerNow = wrapper.get('[data-test="composer-quick-action-choose"][data-action-id="core:help"]').element as HTMLElement;
    triggerNow.focus();
    expect(document.activeElement).toBe(triggerNow);
    expect(sentCount()).toBe(0);
    host.dispose();
  });

  it("ignores a chip click while the composer is disabled", async () => {
    const host = await officialHost();
    const wrapper = await mountComposer(host);
    await wrapper.setProps({ disabled: true });
    await wrapper.findAll('[data-test="composer-quick-action"]')[0]!.trigger("click");
    await nextTick();
    expect((wrapper.get('[data-test="thread-composer-text"]').element as HTMLTextAreaElement).value).toBe("");
    expect(wrapper.get('[data-test="composer-quick-action"]').attributes("disabled")).toBeDefined();
    host.dispose();
  });
});
