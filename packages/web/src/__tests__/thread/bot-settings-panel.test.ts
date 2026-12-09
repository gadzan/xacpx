import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount, type VueWrapper } from "@vue/test-utils";
import { nextTick } from "vue";
import type { Thread } from "@ganglion/xacpx-relay-protocol";
import BotEditPanel from "../../components/BotEditPanel.vue";
import { createThreadEngine } from "../../thread/store";
import { ThreadRpcError } from "../../thread/client";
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

function panel(handlers: Record<string, (input: unknown) => unknown>, thread = botThread()) {
  const fake = fakeClient({
    "remote.agents.list": () => ({ agents: [{ name: "codex", driver: "codex", configured: true }] }),
    "runtime.models.get": () => ({ models: [{ modelId: "gpt-5", name: "GPT-5" }] }),
    "runtime.capabilities.get": () => ({ models: [], efforts: { available: ["low", "high"], current: "low", known: true }, commands: {} }),
    "workspaces.list": () => ({ workspaces: [makeWorkspace("w1")] }),
    "plugin.bots.update": () => ({ bot: {} }),
    "threads.get": () => ({ thread }),
    ...handlers,
  });
  const store = createThreadEngine(fake.client);
  store.ensurePane(scope);
  store.pane(scope)!.thread = thread;
  const wrapper = track(mount(BotEditPanel, { props: { scope, store, thread } }));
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
    expect(wrapper.findAll('[data-test^="bot-settings-nav-"]')).toHaveLength(4);
    expect(wrapper.get('[data-test="bot-settings-nav-profile"]').text()).toContain("Reviews diffs");
    expect(wrapper.get('[data-test="bot-settings-nav-personality"]').text()).toContain("1/6");
    expect(wrapper.get('[data-test="bot-settings-nav-model"]').text()).toContain("codex");
    expect(wrapper.find('[data-test="bot-settings-lifecycle"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="bot-settings-plugin-sections"]').exists()).toBe(false);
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
    expect(fake.calls.filter((call) => call.name === "plugin.bots.update").at(-1)?.input).toMatchObject({
      linkedWorkspaces: ["w2", "w1"],
    });
    expect(fake.calls.some((call) => call.name === "workspaces.remove")).toBe(false);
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
});
