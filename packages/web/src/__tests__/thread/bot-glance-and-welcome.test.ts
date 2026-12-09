import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount, type VueWrapper } from "@vue/test-utils";
import { nextTick } from "vue";
import type { Thread } from "@ganglion/xacpx-relay-protocol";
import BotEmptyState from "../../components/BotEmptyState.vue";
import { glanceOutputs } from "../../components/bot-glance";
import ThreadHeader from "../../thread/ThreadHeader.vue";
import { adapterFor } from "../../thread/kind-adapters";
import { createThreadEngine } from "../../thread/store";
import { fakeClient, makeEvent, makeThread, makeWorkspace } from "./helpers";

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
    executionDriver: "codex",
    switchTarget: { agent: "codex", model: "gpt-5", effort: "high" },
    settings: { persona: "Reviews diffs\nand explains risks." },
    ...overrides,
  });
}

function engineWith(handlers: Record<string, (input: unknown) => unknown> = {}) {
  const fake = fakeClient({
    "remote.agents.list": () => ({ agents: [{ name: "codex", driver: "codex" }] }),
    "runtime.models.get": () => ({ models: [{ modelId: "gpt-5", name: "GPT-5" }] }),
    "workspaces.list": () => ({ workspaces: [makeWorkspace("w1")] }),
    "plugin.topics.list": () => ({ topics: [] }),
    ...handlers,
  });
  const store = createThreadEngine(fake.client);
  store.ensurePane(scope);
  return { fake, store };
}

function toolEvent(seq: number, status: string, input: Record<string, unknown>, output: Record<string, unknown> = {}) {
  return makeEvent("t1", seq, {
    kind: "message",
    payload: {
      stream: {
        type: "prompt.tool_event",
        event: { toolCallId: `tool-${seq}`, title: "Edit", kind: "edit", status, rawInput: input, rawOutput: output },
      },
    } as never,
  });
}

beforeEach(() => {
  wrappers.splice(0);
  vi.clearAllMocks();
});
afterEach(() => {
  vi.useRealTimers();
  wrappers.forEach((wrapper) => wrapper.unmount());
  document.querySelector('[data-test="bot-avatar-quick-view-overlay"]')?.remove();
  document.querySelector('[data-test="bot-glance-popover"]')?.remove();
});

describe("Bot welcome state", () => {
  it("shows identity, status and runtime capsules with a large previewable avatar", async () => {
    const { store } = engineWith();
    const thread = botThread();
    const wrapper = track(mount(BotEmptyState, { props: { scope, store, thread } }));
    await flushPromises();

    expect(wrapper.get('[data-test="bot-empty-title"]').text()).toBe("Helper Bot");
    expect(wrapper.get('[data-test="bot-empty-status"]').text()).toBe("Enabled");
    expect(wrapper.get('[data-test="bot-empty-engine"]').text()).toContain("codex");
    expect(wrapper.get('[data-test="bot-empty-model"]').text()).toContain("gpt-5");
    expect(wrapper.get('[data-test="bot-empty-effort"]').text()).toContain("high");
    expect(wrapper.get(".bot-empty-description").text()).toContain("Reviews diffs");
    expect(wrapper.get(".bot-empty-description").text()).toContain("and explains risks.");

    await wrapper.get('[data-test="bot-empty-avatar"]').trigger("click");
    await nextTick();
    expect(document.querySelector('[data-test="bot-avatar-quick-view-overlay"]')).not.toBeNull();
    (document.querySelector('[data-test="bot-avatar-quick-view-close"]') as HTMLButtonElement).click();
    await nextTick();
    expect(document.querySelector('[data-test="bot-avatar-quick-view-overlay"]')).toBeNull();
  });

  it("locks starter prompts after one click so a double tap cannot send twice", async () => {
    vi.useFakeTimers();
    const { store } = engineWith();
    const thread = botThread({ settings: { starterPrompts: ["Review the diff", "Plan it"] } });
    const wrapper = track(mount(BotEmptyState, { props: { scope, store, thread } }));
    await flushPromises();

    const starters = wrapper.findAll('[data-test^="bot-starter-"]');
    await starters[0]!.trigger("click");
    expect(wrapper.emitted("starter")).toHaveLength(1);
    expect(wrapper.find('[data-test="bot-starter-loading"]').exists()).toBe(true);
    expect(starters[0]!.attributes("disabled")).toBeDefined();
    expect(starters[1]!.attributes("disabled")).toBeDefined();

    await starters[1]!.trigger("click");
    expect(wrapper.emitted("starter")).toHaveLength(1);

    await vi.advanceTimersByTimeAsync(2100);
    expect(wrapper.find('[data-test="bot-starter-loading"]').exists()).toBe(false);
    await starters[0]!.trigger("click");
    expect(wrapper.emitted("starter")).toHaveLength(2);
  });

  it("keeps starter prompts unavailable while the Bot is disabled", async () => {
    const { store } = engineWith();
    const thread = botThread({ settings: { starterPrompts: ["Review the diff"] } });
    const wrapper = track(mount(BotEmptyState, { props: { scope, store, thread, disabled: true } }));
    expect(wrapper.get('[data-test="bot-empty-state"]').text()).toContain("Enable this bot");
    expect(wrapper.get('[data-test="bot-empty-status"]').text()).toBe("Disabled");
    expect(wrapper.get('[data-test^="bot-starter-"]').attributes("disabled")).toBeDefined();
  });
});

describe("Bot glance", () => {
  it("extracts recent successful files and PR links and ignores failed tool noise", () => {
    const events = [
      toolEvent(1, "success", { path: "/repo/src/a.ts" }, { content: "done" }),
      toolEvent(2, "failed", { path: "/repo/src/broken.ts" }),
      toolEvent(3, "success", { path: "/repo/src/a.ts" }, { content: "https://github.com/acme/repo/pull/42" }),
      toolEvent(4, "success", { patch: "*** Update File: /repo/src/c.ts\n+line" }),
    ];
    const outputs = glanceOutputs(events);
    expect(outputs.map((entry) => entry.label)).toEqual(["c.ts", "a.ts", "PR #42 · repo"]);
    expect(outputs.some((entry) => entry.label === "broken.ts")).toBe(false);
    expect(outputs.filter((entry) => entry.kind === "file")).toHaveLength(2);
  });

  it("opens only for a direct Bot and renders runtime, topics, outputs and settings", async () => {
    const topics = Array.from({ length: 6 }, (_, index) => ({
      threadId: `topic-${index + 1}`,
      title: `Topic ${index + 1}`,
      archived: false,
      workspaceId: "w1",
      activeTurnCount: index === 1 ? 1 : 0,
      pendingApprovals: 0,
      lastActiveAt: "2026-12-04T00:00:00.000Z",
    }));
    const { store } = engineWith({ "plugin.topics.list": () => ({ topics }) });
    store.pane(scope)!.events = [toolEvent(1, "success", { path: "/repo/src/a.ts" }, { content: "https://github.com/acme/repo/pull/42" })];
    const thread = botThread();
    const wrapper = track(mount(ThreadHeader, {
      props: { scope, store, thread, adapter: adapterFor("direct"), driver: "codex" },
    }));
    await flushPromises();

    expect(wrapper.find('[data-test="bot-glance-button"]').exists()).toBe(true);
    await wrapper.get('[data-test="bot-glance-button"]').trigger("click");
    await flushPromises();
    const panel = document.querySelector('[data-test="bot-glance-popover"]') as HTMLElement;
    expect(panel).not.toBeNull();
    expect(panel.querySelector('[data-test="bot-glance-status"]')?.textContent).toContain("Enabled");
    expect(panel.querySelector('[data-test="bot-glance-machine"]')?.textContent).toContain("i1");
    expect(panel.querySelector('[data-test="bot-glance-engine"]')?.textContent).toContain("codex");
    expect(panel.querySelector('[data-test="bot-glance-model"]')?.textContent).toContain("gpt-5");
    expect(panel.querySelector('[data-test="bot-glance-effort"]')?.textContent).toContain("high");
    expect(panel.querySelector('[data-test="bot-glance-workspace-kind"]')?.textContent).toContain("Public workspace");
    expect(panel.querySelectorAll('[data-test="bot-glance-topic"]')).toHaveLength(5);
    expect(panel.querySelector('[data-test="bot-glance-topic"]:nth-child(3)')?.querySelector(".bot-glance-live")).not.toBeNull();

    (panel.querySelector('[data-test="bot-glance-topics-more"]') as HTMLButtonElement).click();
    await nextTick();
    expect(panel.querySelectorAll('[data-test="bot-glance-topic"]')).toHaveLength(6);

    (panel.querySelector('[data-test="bot-glance-topic"]') as HTMLButtonElement).click();
    expect(wrapper.emitted("open")?.[0]).toEqual([{ instanceId: "i1", threadId: "topic-1" }]);
    await nextTick();
    expect(document.querySelector('[data-test="bot-glance-popover"]')).toBeNull();

    await wrapper.get('[data-test="bot-glance-button"]').trigger("click");
    await flushPromises();
    const reopened = document.querySelector('[data-test="bot-glance-popover"]') as HTMLElement;
    expect(reopened.querySelector('[data-test="bot-glance-outputs"]')?.textContent).toContain("a.ts");
    expect(reopened.querySelector('[data-test="bot-glance-pr"]')?.textContent).toContain("PR #42");
    (reopened.querySelector('[data-test="bot-glance-settings"]') as HTMLButtonElement).click();
    expect(wrapper.emitted("persona")).toBeTruthy();
  });

  it("creates and opens a new topic from the glance shortcut, and hides on Escape or an outside press", async () => {
    const createdTopic = makeThread({ id: "topic-new", kind: "topic", parentThreadId: "bot-1", title: "New topic" });
    const { fake, store } = engineWith({
      "plugin.topics.list": () => ({ topics: [] }),
      "plugin.topic.create": () => ({ thread: createdTopic }),
    });
    const wrapper = track(mount(ThreadHeader, {
      props: { scope, store, thread: botThread(), adapter: adapterFor("direct") },
    }));
    await flushPromises();
    await wrapper.get('[data-test="bot-glance-button"]').trigger("click");
    await flushPromises();
    const panel = document.querySelector('[data-test="bot-glance-popover"]') as HTMLElement;
    expect(panel.querySelector('[data-test="bot-glance-new-topic"]')?.textContent).toContain("New topic");
    expect(panel.querySelector('[data-test="bot-glance-outputs"]')).toBeNull();

    (panel.querySelector('[data-test="bot-glance-new-topic"]') as HTMLButtonElement).click();
    await flushPromises();
    expect(fake.calls.some((call) => call.name === "plugin.topic.create")).toBe(true);
    expect(wrapper.emitted("open")?.[0]).toEqual([{ instanceId: "i1", threadId: "topic-new" }]);
    expect(document.querySelector('[data-test="bot-glance-popover"]')).toBeNull();
    await nextTick();

    await wrapper.get('[data-test="bot-glance-button"]').trigger("click");
    await flushPromises();
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await nextTick();
    expect(document.querySelector('[data-test="bot-glance-popover"]')).toBeNull();

    await wrapper.get('[data-test="bot-glance-button"]').trigger("click");
    await flushPromises();
    document.body.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    await nextTick();
    expect(document.querySelector('[data-test="bot-glance-popover"]')).toBeNull();
  });

  it("stays out of session, group and mobile-only header chrome", () => {
    const store = createThreadEngine(fakeClient({}).client);
    const session = track(mount(ThreadHeader, {
      props: { scope, store, thread: makeThread({ id: "t1", title: "Session" }), adapter: adapterFor("session") },
    }));
    const group = track(mount(ThreadHeader, {
      props: { scope, store, thread: makeThread({ id: "t1", kind: "group", title: "Crew" }), adapter: adapterFor("group") },
    }));
    const mobile = track(mount(ThreadHeader, {
      props: { scope, store, thread: botThread(), adapter: adapterFor("direct"), mobileChrome: true },
    }));
    expect(session.find('[data-test="bot-glance-button"]').exists()).toBe(false);
    expect(group.find('[data-test="bot-glance-button"]').exists()).toBe(false);
    expect(mobile.find('[data-test="bot-glance-button"]').exists()).toBe(false);
  });
});
