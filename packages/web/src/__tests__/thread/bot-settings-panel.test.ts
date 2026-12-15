import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount, type VueWrapper } from "@vue/test-utils";
import { nextTick, ref } from "vue";
import type { Thread } from "@ganglion/xacpx-relay-protocol";
import BotEditPanel from "../../components/BotEditPanel.vue";
import AgentPicker from "../../components/AgentPicker.vue";
import { createThreadEngine } from "../../thread/store";
import { ThreadRpcError } from "../../thread/client";
import { PLUGIN_UI_HOST_KEY } from "../../thread/plugin-ui";
import { makeThread, makeWorkspace, fakeClient } from "./helpers";

const scope = { instanceId: "i1", threadId: "t1" };
const wrappers: VueWrapper[] = [];

function track<T extends VueWrapper>(wrapper: T): T {
  wrappers.push(wrapper);
  return wrapper;
}

function botThread(overrides: Partial<Thread> = {}): Thread {
  return makeThread({
    id: "t1",
    kind: "direct",
    title: "Helper Bot",
    profileId: "pf-1",
    workspaceId: "w1",
    settings: {},
    ...overrides,
  });
}

const BOT_UPDATE_ALLOWED_KEYS = new Set([
  "instanceId",
  "threadId",
  "name",
  "avatar",
  "persona",
  "instructions",
  "agent",
  "model",
  "effort",
  "starterPrompts",
]);

function panel(handlers: Record<string, (input: unknown) => unknown>, thread = botThread(), host?: object) {
  const fake = fakeClient({
    "remote.agents.list": () => ({ agents: [{ name: "codex", driver: "codex", configured: true }] }),
    "runtime.models.get": () => ({ models: [{ modelId: "gpt-5", name: "GPT-5" }] }),
    "runtime.capabilities.get": () => ({ models: [], efforts: { available: ["low", "high"], current: "low", known: true }, commands: {} }),
    "workspaces.list": () => ({ workspaces: [makeWorkspace("w1")] }),
    "plugin.bots.update": (input) => {
      for (const key of Object.keys((input ?? {}) as Record<string, unknown>)) {
        if (!BOT_UPDATE_ALLOWED_KEYS.has(key)) throw new Error(`unknown key: ${key}`);
      }
      return { bot: {} };
    },
    "threads.update": () => ({ thread }),
    "threads.get": () => ({ thread }),
    ...handlers,
  });
  const store = createThreadEngine(fake.client);
  store.ensurePane(scope);
  store.pane(scope)!.thread = thread;
  const wrapper = track(mount(BotEditPanel, { props: { scope, store, thread }, global: { provide: host ? { [PLUGIN_UI_HOST_KEY as symbol]: host } : {} } }));
  return { fake, store, wrapper, thread };
}

beforeEach(() => {
  wrappers.splice(0);
  vi.clearAllMocks();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("Bot settings centre", () => {
  it("opens on a grouped home with identity, save status, summaries and a lifecycle card", async () => {
    const { wrapper } = panel({}, botThread({ executionDriver: "codex", settings: { persona: "Reviews diffs", starterPrompts: ["Start"] } }));
    await flushPromises();

    expect(wrapper.find('[data-test="bot-settings-home-avatar"]').exists()).toBe(true);
    expect(wrapper.get('[data-test="bot-settings-status"]').text()).toContain("Active");
    expect(wrapper.get('[data-test="bot-settings-save-status"]').text()).toBe("");
    expect(wrapper.findAll('[data-test^="bot-settings-nav-"]')).toHaveLength(6);
    expect(wrapper.get('[data-test="bot-settings-nav-profile"]').text()).toContain("Reviews diffs");
    expect(wrapper.get('[data-test="bot-settings-nav-personality"]').text()).toContain("1/6");
    expect(wrapper.get('[data-test="bot-settings-nav-model"]').text()).toContain("codex");
    expect(wrapper.get('[data-test="bot-settings-nav-memory"]').text()).toContain("Memory");
    expect(wrapper.get('[data-test="bot-settings-nav-automations"]').text()).toContain("Automations");
    expect(wrapper.find('[data-test="bot-settings-lifecycle"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="bot-settings-plugin-sections"]').exists()).toBe(false);
  });

  it("shows a pure append-only bot settings plugin section without an empty section for no plugin", async () => {
    const host = {
      revision: ref(1),
      channels: new Map([["slot:bot.settings.sections", [{}]]]),
      hasOverride: () => false,
      getState: () => ({ safeMode: false, activeScope: null, activeView: null, locale: "en", theme: "dark" }),
      render: (_channel: string, _name: string, element: HTMLElement) => { element.textContent = "Plugin section"; return () => {}; },
    };
    const { wrapper } = panel({}, botThread(), host);
    await flushPromises();
    expect(wrapper.get('[data-test="bot-settings-plugin-sections"]').text()).toContain("Plugin section");
  });

  it("moves into focused subpages and returns to the same home row", async () => {
    const { wrapper } = panel({});
    await flushPromises();

    await wrapper.get('[data-test="bot-settings-nav-profile"]').trigger("click");
    await flushPromises();
    expect(wrapper.find('[data-test="bot-settings-profile"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="bot-edit-name"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="bot-settings-back"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="bot-settings-nav-profile"]').exists()).toBe(false);

    await wrapper.get('[data-test="bot-settings-back"]').trigger("click");
    await flushPromises();
    await nextTick();
    await flushPromises();
    expect(wrapper.find('[data-test="bot-settings-nav-profile"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="bot-edit-name"]').exists()).toBe(false);
  });

  it("opens the Bot memory subpage wired to the current Bot thread and steps back cleanly", async () => {
    const { fake, wrapper } = panel({
      "plugin.memory.list": () => ({ threadId: "t1", enabled: true, aboutMe: "Prefers Rust", entries: [] }),
    });
    await flushPromises();

    await wrapper.get('[data-test="bot-settings-nav-memory"]').trigger("click");
    await flushPromises();
    expect(wrapper.find('[data-test="bot-memory-panel"]').exists()).toBe(true);
    expect(fake.calls.find((call) => call.name === "plugin.memory.list")?.input).toEqual({ threadId: "t1" });

    await wrapper.get('[data-test="bot-settings-back"]').trigger("click");
    await flushPromises();
    expect(wrapper.find('[data-test="bot-memory-panel"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="bot-settings-nav-memory"]').exists()).toBe(true);
  });

  it("opens the current Bot's automation subpage and returns through the shared back button", async () => {
    const { fake, wrapper } = panel({ "plugin.scheduler.list": () => ({ jobs: [] }) });
    await flushPromises();
    await wrapper.get('[data-test="bot-settings-nav-automations"]').trigger("click");
    await flushPromises();
    expect(wrapper.find('[data-test="bot-settings-automations"]').exists()).toBe(true);
    expect(fake.calls).toContainEqual(expect.objectContaining({ name: "plugin.scheduler.list", input: {} }));
    await wrapper.get('[data-test="bot-settings-back"]').trigger("click");
    await flushPromises();
    expect(wrapper.find('[data-test="bot-settings-nav-automations"]').exists()).toBe(true);
  });

  it("debounces text saves but pauses while an IME composition is still in progress", async () => {
    vi.useFakeTimers();
    const { fake, wrapper } = panel({});
    await flushPromises();
    await wrapper.get('[data-test="bot-settings-nav-profile"]').trigger("click");
    await flushPromises();

    const name = wrapper.get('[data-test="bot-edit-name"]');
    await name.setValue("伙伴");
    await name.trigger("compositionstart");
    await vi.advanceTimersByTimeAsync(1000);
    expect(fake.calls.filter((call) => call.name === "plugin.bots.update")).toHaveLength(0);
    await name.trigger("blur");
    await vi.advanceTimersByTimeAsync(0);
    expect(fake.calls.filter((call) => call.name === "plugin.bots.update")).toHaveLength(0);

    await name.trigger("compositionend");
    await vi.advanceTimersByTimeAsync(700);
    await flushPromises();
    expect(fake.calls.filter((call) => call.name === "plugin.bots.update").at(-1)?.input).toMatchObject({
      name: "伙伴",
    });
    expect(wrapper.get('[data-test="bot-settings-save-status"]').text()).toContain("Saved");
  });

  it("flushes immediately on blur and navigation instead of waiting for the debounce", async () => {
    vi.useFakeTimers();
    const { fake, wrapper } = panel({});
    await flushPromises();
    await wrapper.get('[data-test="bot-settings-nav-profile"]').trigger("click");
    await flushPromises();

    await wrapper.get('[data-test="bot-edit-persona"]').setValue("A careful reviewer");
    await wrapper.get('[data-test="bot-edit-persona"]').trigger("blur");
    await vi.advanceTimersByTimeAsync(0);
    await flushPromises();
    expect(fake.calls.filter((call) => call.name === "plugin.bots.update").at(-1)?.input).toMatchObject({
      persona: "A careful reviewer",
    });
  });

  it("shows a clear empty-name validation and never saves an empty name", async () => {
    vi.useFakeTimers();
    const { fake, wrapper } = panel({});
    await flushPromises();
    await wrapper.get('[data-test="bot-settings-nav-profile"]').trigger("click");
    await flushPromises();

    await wrapper.get('[data-test="bot-edit-name"]').setValue("");
    await nextTick();
    expect(wrapper.get('[data-test="bot-edit-name-error"]').text()).toContain("Bot name is required");
    await vi.advanceTimersByTimeAsync(1000);
    expect(fake.calls.filter((call) => call.name === "plugin.bots.update")).toHaveLength(0);

    await wrapper.get('[data-test="bot-edit-name"]').trigger("blur");
    await vi.advanceTimersByTimeAsync(0);
    await flushPromises();
    expect(wrapper.get('[data-test="bot-edit-name"]').element).toHaveProperty("value", "Helper Bot");
    expect(fake.calls.filter((call) => call.name === "plugin.bots.update")).toHaveLength(0);
  });

  it("shows a failed save with a retry action that keeps the latest draft", async () => {
    let fail = true;
    const { fake, wrapper } = panel({
      "plugin.bots.update": () => {
        if (fail) throw new Error("offline");
        return { bot: {} };
      },
    });
    await flushPromises();
    await wrapper.get('[data-test="bot-settings-nav-profile"]').trigger("click");
    await flushPromises();
    await wrapper.get('[data-test="bot-edit-name"]').setValue("Renamed");
    await wrapper.get('[data-test="bot-edit-name"]').trigger("blur");
    await flushPromises();

    expect(wrapper.get('[data-test="bot-settings-save-status"]').text()).toContain("offline");
    expect(wrapper.find('[data-test="bot-settings-save-retry"]').exists()).toBe(true);

    fail = false;
    await wrapper.get('[data-test="bot-settings-save-retry"]').trigger("click");
    await flushPromises();
    expect(fake.calls.filter((call) => call.name === "plugin.bots.update").at(-1)?.input).toMatchObject({ name: "Renamed" });
    expect(wrapper.get('[data-test="bot-settings-save-status"]').text()).toContain("Saved");
  });

  it("adds and removes starter prompts as visual rows, capped at six", async () => {
    const thread = botThread({ settings: { starterPrompts: ["First"] } });
    const { fake, wrapper } = panel({}, thread);
    await flushPromises();
    await wrapper.get('[data-test="bot-settings-nav-personality"]').trigger("click");
    await flushPromises();

    await wrapper.get('[data-test="bot-starter-new"]').setValue("Second");
    await wrapper.get('[data-test="bot-starter-add"]').trigger("click");
    await flushPromises();
    expect(wrapper.findAll('[data-test="bot-starter-item"]')).toHaveLength(2);
    expect(fake.calls.filter((call) => call.name === "plugin.bots.update").at(-1)?.input).toMatchObject({
      starterPrompts: ["First", "Second"],
    });

    await wrapper.findAll('[data-test="bot-starter-remove"]')[1]!.trigger("click");
    await flushPromises();
    expect(wrapper.findAll('[data-test="bot-starter-item"]')).toHaveLength(1);
    expect(fake.calls.filter((call) => call.name === "plugin.bots.update").at(-1)?.input).toMatchObject({
      starterPrompts: ["First"],
    });
  });

  it("links only public registered workspaces and persists the choice without deleting files", async () => {
    const thread = botThread({ settings: { linkedWorkspaces: ["w2"] } });
    const { fake, wrapper } = panel({
      "workspaces.list": () => ({
        workspaces: [
          makeWorkspace("w1"),
          { ...makeWorkspace("w2"), name: "docs", cwd: "/docs" },
          { ...makeWorkspace("w3"), kind: "dedicated", name: "bots/helper" },
        ],
      }),
    }, thread);
    await flushPromises();
    await wrapper.get('[data-test="bot-settings-nav-workspace"]').trigger("click");
    await flushPromises();

    expect(wrapper.find('[data-test="bot-linked-project-w1"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="bot-linked-project-w2"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="bot-linked-project-w3"]').exists()).toBe(false);
    expect(wrapper.get('[data-test="bot-linked-project-w2"]').element).toHaveProperty("checked", true);

    await wrapper.get('[data-test="bot-linked-project-w1"]').trigger("change");
    await flushPromises();
    const botUpdate = fake.calls.filter((call) => call.name === "plugin.bots.update").at(-1)?.input as Record<string, unknown>;
    expect(botUpdate).toBeTruthy();
    expect("linkedWorkspaces" in botUpdate).toBe(false);
    expect(fake.calls.filter((call) => call.name === "threads.update").at(-1)?.input).toMatchObject({
      threadId: "t1",
      settings: { linkedWorkspaces: ["w2", "w1"] },
    });
    expect(fake.calls.some((call) => call.name === "workspaces.remove")).toBe(false);
  });

  it("flushes an unsaved draft only to the leaving Bot when switching scopes or unmounting", async () => {
    const botA = botThread({ id: "t1", title: "Bot A" });
    const botB = botThread({ id: "t2", title: "Bot B", profileId: "pf-2" });
    const { fake, store, wrapper } = panel({
      "threads.get": (input) => ({ thread: (input as { threadId?: string }).threadId === "t2" ? botB : botA }),
    }, botA);
    store.ensurePane({ instanceId: "i1", threadId: "t2" });
    store.pane({ instanceId: "i1", threadId: "t2" })!.thread = botB;
    await flushPromises();

    await wrapper.get('[data-test="bot-settings-nav-profile"]').trigger("click");
    await flushPromises();
    // Edit Bot A's name without waiting for the debounce timer, then immediately switch to Bot B.
    await wrapper.get('[data-test="bot-edit-name"]').setValue("Bot A Renamed");
    await wrapper.setProps({ scope: { instanceId: "i1", threadId: "t2" }, thread: botB });
    await flushPromises();

    const updates = fake.calls.filter((call) => call.name === "plugin.bots.update");
    expect(updates).toHaveLength(1);
    expect(updates[0]?.input).toMatchObject({ threadId: "t1", name: "Bot A Renamed" });
    expect(updates.some((call) => (call.input as { threadId?: string }).threadId === "t2")).toBe(false);

    // Edit Bot B and unmount immediately; flush must target t2, never cross-write.
    await wrapper.get('[data-test="bot-settings-nav-profile"]').trigger("click");
    await flushPromises();
    await wrapper.get('[data-test="bot-edit-name"]').setValue("Bot B Renamed");
    wrapper.unmount();
    await flushPromises();
    const afterUnmount = fake.calls.filter((call) => call.name === "plugin.bots.update");
    expect(afterUnmount.at(-1)?.input).toMatchObject({ threadId: "t2", name: "Bot B Renamed" });
  });

  it("keeps the core fallback, disable and remove contracts intact", async () => {
    const thread = botThread();
    const { fake, wrapper } = panel({
      "plugin.bots.update": () => { throw new ThreadRpcError("unknown-rpc", 404); },
      "threads.update": () => ({ thread: { ...thread, revision: 2 } }),
      "plugin.bots.setDisabled": () => ({ bot: { disabled: true } }),
    }, thread);
    await flushPromises();
    await wrapper.get('[data-test="bot-settings-nav-profile"]').trigger("click");
    await flushPromises();
    await wrapper.get('[data-test="bot-edit-name"]').setValue("Fallback name");
    await wrapper.get('[data-test="bot-settings-back"]').trigger("click");
    await flushPromises();

    const fallback = fake.calls.find((call) => call.name === "threads.update")?.input as { title?: string; settings?: Record<string, unknown> };
    expect(fallback.title).toBe("Fallback name");
    expect(fallback.settings).toMatchObject({ linkedWorkspaces: [] });
    expect(wrapper.get('[data-test="bot-edit-notice"]').text()).toContain("core Thread settings");

    await wrapper.get('[data-test="bot-edit-disable"]').trigger("click");
    await flushPromises();
    expect(fake.calls.find((call) => call.name === "plugin.bots.setDisabled")?.input).toMatchObject({ disabled: true });
    expect(wrapper.find('[data-test="bot-edit-disabled-banner"]').exists()).toBe(true);

    await wrapper.get('[data-test="bot-edit-remove"]').trigger("click");
    expect(wrapper.emitted("remove")).toBeTruthy();
  });

  it("shows the selected Agent's effort list after switching away from the thread's Agent", async () => {
    const thread = botThread({ executionDriver: "codex" });
    const { wrapper } = panel({
      "remote.agents.list": () => ({
        agents: [
          { name: "codex", driver: "codex", configured: true },
          { name: "claude", driver: "claude", configured: true },
        ],
      }),
      "runtime.capabilities.get": (input) => {
        const agent = (input as { agent: string }).agent;
        return {
          models: [],
          efforts: {
            available: agent === "claude" ? ["max"] : ["low"],
            current: agent === "claude" ? "max" : "low",
            known: true,
          },
          commands: {},
        };
      },
    }, thread);
    await flushPromises();
    await wrapper.get('[data-test="bot-settings-nav-model"]').trigger("click");
    await flushPromises();
    expect(wrapper.find('[data-test="bot-edit-effort"]').text()).toContain("low");

    const picker = wrapper.get('[data-test="bot-edit-agent"]');
    await picker.trigger("focus");
    await nextTick();
    await flushPromises();
    await wrapper.get('[data-test="agent-option-claude"]').trigger("mousedown");
    await flushPromises();

    const efforts = wrapper.get('[data-test="bot-edit-effort"]').text();
    expect(efforts).toContain("max");
    expect(efforts).not.toContain("low");
    expect(wrapper.findComponent(AgentPicker).props("modelValue")).toBe("claude");
  });
});
