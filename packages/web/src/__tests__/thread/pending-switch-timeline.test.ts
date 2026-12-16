import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { flushPromises, mount, type VueWrapper } from "@vue/test-utils";
import { createPinia, setActivePinia } from "pinia";
import ThreadPane from "../../thread/ThreadPane.vue";
import { createThreadEngine, scopeKey } from "../../thread/store";
import { fakeClient, makeEvent, makeThread } from "./helpers";

const scope = { instanceId: "i1", threadId: "t1" };
const wrappers: VueWrapper[] = [];

function makePane(handlers: Record<string, (input: unknown) => unknown> = {}) {
  const fake = fakeClient({
    "plugin.usage.get": () => ({ usage: null }),
    "threads.switch.cancel": () => ({ thread: makeThread({ id: "t1", revision: 9, switchTarget: undefined }) }),
    "threads.switch.set": () => ({ thread: makeThread({ id: "t1", revision: 9, switchTarget: { agent: "claude", model: "sonnet" } }) }),
    ...handlers,
  });
  const store = createThreadEngine(fake.client);
  const pane = store.ensurePane(scope);
  wrappers.push(mount(ThreadPane, { props: { scope, store, autoLoad: false, locale: "en" } }));
  return { fake, store, pane };
}

async function settle(): Promise<void> {
  await flushPromises();
  await new Promise((resolve) => setTimeout(resolve, 0));
  await flushPromises();
}

beforeEach(() => {
  setActivePinia(createPinia());
});

afterEach(() => {
  while (wrappers.length) wrappers.pop()?.unmount();
  document.body.replaceChildren();
});

function switchEvent(seq: number, target?: { agent: string; model?: string; effort?: string }) {
  return makeEvent("t1", seq, { kind: "switch", payload: target ? { target } : {} });
}

describe("pending switch lives in the timeline divider", () => {
  it("renders an idle pending switch on its existing boundary without the running hint", async () => {
    const { fake, pane } = makePane();
    const wrapper = wrappers[0]!;
    pane.thread = makeThread({ id: "t1", switchTarget: { agent: "claude", model: "sonnet", effort: "high" }, revision: 4 });
    pane.events = [
      makeEvent("t1", 1, { payload: { text: "Earlier reply", role: "assistant" } }),
      switchEvent(2, { agent: "claude", model: "sonnet", effort: "high" }),
    ];
    await settle();

    const timeline = wrapper.get('[data-test="thread-timeline"]');
    const divider = timeline.get('[data-test="timeline-agent-switch"][data-pending="true"]');
    expect(divider.text()).toContain("Takes effect on the next message");
    expect(divider.text()).toContain("claude");
    expect(divider.text()).toContain("sonnet");
    expect(divider.text()).toContain("high");
    expect(timeline.find('[data-test="pending-switch"]').exists()).toBe(true);
    expect(timeline.find('[data-test="pending-switch-running"]').exists()).toBe(false);
    expect(wrapper.find('.pending-switch').exists()).toBe(false);
    expect(wrapper.find('[data-test="thread-timeline"]').find('[data-test="cancel-pending-switch"]').exists()).toBe(true);

    await divider.get('[data-test="cancel-pending-switch"]').trigger("click");
    await settle();
    expect(fake.calls.find((entry) => entry.name === "threads.switch.cancel")?.input).toMatchObject({
      instanceId: "i1",
      threadId: "t1",
      revision: 4,
    });
  });

  it("shows the running hint only when a reply is truly active", async () => {
    const { store, pane } = makePane();
    const wrapper = wrappers[0]!;
    pane.thread = makeThread({ id: "t1", switchTarget: { agent: "claude", model: "sonnet" }, revision: 4 });
    pane.events = [
      makeEvent("t1", 1, { payload: { text: "Earlier reply", role: "assistant" } }),
      switchEvent(2, { agent: "claude", model: "sonnet" }),
    ];
    store.data.activeTurns[scopeKey(scope)] = { scope, turnId: "turn-live", state: "running" };
    await settle();

    const timeline = wrapper.get('[data-test="thread-timeline"]');
    const hint = timeline.get('[data-test="pending-switch-running"]');
    expect(hint.text()).toContain("The current reply keeps running.");
    expect(timeline.get('[data-test="timeline-agent-switch"][data-pending="true"]').text()).toContain("sonnet");

    delete store.data.activeTurns[scopeKey(scope)];
    await settle();
    expect(wrapper.find('[data-test="pending-switch-running"]').exists()).toBe(false);
  });

  it("does not present a blank session's initial target as pending", async () => {
    const { pane } = makePane();
    const wrapper = wrappers[0]!;
    pane.thread = makeThread({ id: "t1", switchTarget: { agent: "claude", model: "sonnet" }, revision: 2 });
    (pane.thread as unknown as { hasConversation?: boolean }).hasConversation = false;
    pane.events = [
      makeEvent("t1", 1, { kind: "lifecycle", payload: { action: "thread.created" } }),
      switchEvent(2, { agent: "claude", model: "sonnet" }),
    ];
    await settle();

    const timeline = wrapper.get('[data-test="thread-timeline"]');
    expect(timeline.find('[data-test="pending-switch"]').exists()).toBe(false);
    expect(timeline.find('[data-test="cancel-pending-switch"]').exists()).toBe(false);
    expect(timeline.find('[data-test="timeline-agent-switch"]').exists()).toBe(false);
    expect(timeline.find('[data-test="thread-timeline-empty"]').exists()).toBe(true);
  });

  it("uses a lightweight fallback divider while an explicit switch request is still in flight", async () => {
    const { pane } = makePane();
    const wrapper = wrappers[0]!;
    pane.thread = makeThread({ id: "t1", switchTarget: { agent: "claude", model: "sonnet" }, revision: 3 });
    pane.events = [makeEvent("t1", 1, { payload: { text: "Earlier reply", role: "assistant" } })];
    pane.switchPending = { agent: "claude", model: "sonnet" };
    await settle();

    const timeline = wrapper.get('[data-test="thread-timeline"]');
    const fallback = timeline.get('[data-test="timeline-pending-switch"]');
    expect(fallback.get('[data-test="timeline-agent-switch"][data-pending="true"]').text()).toContain("sonnet");
    expect(fallback.find('[data-test="pending-switch-running"]').exists()).toBe(false);
    expect(timeline.find('.thread-timeline-list [data-test="pending-switch"]').exists()).toBe(false);
  });

  it("anchors cancel to the current thread's pending event, never to older history or prepended pages", async () => {
    const { fake, pane } = makePane({
      "threads.switch.cancel": () => ({ thread: makeThread({ id: "t1", revision: 9 }) }),
    });
    const wrapper = wrappers[0]!;
    const target = { agent: "claude", model: "sonnet" } as const;
    pane.thread = makeThread({ id: "t1", switchTarget: target, revision: 8 });
    pane.events = [
      makeEvent("t1", 1, { payload: { text: "Old reply", role: "assistant" } }),
      switchEvent(2, target),
      makeEvent("t1", 3, { payload: { text: "Applied reply", role: "assistant" } }),
      makeEvent("t1", 4, { payload: { text: "Latest reply", role: "assistant" } }),
      switchEvent(5, target),
    ];
    await settle();

    const timeline = wrapper.get('[data-test="thread-timeline"]');
    expect(timeline.findAll('[data-test="cancel-pending-switch"]')).toHaveLength(1);
    expect(timeline.find('.thread-timeline-list > li[data-event-seq="5"] [data-test="cancel-pending-switch"]').exists()).toBe(true);
    expect(timeline.find('.thread-timeline-list > li[data-event-seq="2"] [data-test="cancel-pending-switch"]').exists()).toBe(false);

    // Prepending an older page adds another matching historical switch; only
    // the latest unresolved event keeps the pending affordance.
    pane.events = [
      switchEvent(0, target),
      makeEvent("t1", 1, { payload: { text: "Old reply", role: "assistant" } }),
      switchEvent(2, target),
      makeEvent("t1", 3, { payload: { text: "Applied reply", role: "assistant" } }),
      makeEvent("t1", 4, { payload: { text: "Latest reply", role: "assistant" } }),
      switchEvent(5, target),
    ];
    await settle();
    expect(timeline.findAll('[data-test="cancel-pending-switch"]')).toHaveLength(1);
    expect(timeline.find('.thread-timeline-list > li[data-event-seq="5"] [data-test="cancel-pending-switch"]').exists()).toBe(true);

    await timeline.get('[data-test="cancel-pending-switch"]').trigger("click");
    await settle();
    expect(fake.calls.find((entry) => entry.name === "threads.switch.cancel")?.input).toMatchObject({ revision: 8 });
  });

  it("removes the unapplied pending divider when its cancellation event arrives, without touching applied history", async () => {
    const effective = { agent: "claude", model: "sonnet" } as const;
    const pending = { agent: "claude", model: "opus" } as const;
    const { fake, pane } = makePane({
      "threads.switch.cancel": () => ({
        thread: makeThread({ id: "t1", revision: 5, switchTarget: effective }),
      }),
    });
    const wrapper = wrappers[0]!;
    pane.thread = makeThread({ id: "t1", switchTarget: pending, revision: 4 });
    pane.events = [
      makeEvent("t1", 1, { payload: { text: "First reply", role: "assistant" } }),
      switchEvent(2, effective),
      makeEvent("t1", 3, { payload: { text: "Applied reply", role: "assistant" } }),
      switchEvent(4, pending),
    ];
    await settle();
    expect(wrapper.findAll('[data-test="cancel-pending-switch"]')).toHaveLength(1);
    await wrapper.get('[data-test="cancel-pending-switch"]').trigger("click");
    await settle();
    pane.events = [...pane.events, switchEvent(5, undefined)];
    await settle();
    expect(fake.calls.some((entry) => entry.name === "threads.switch.cancel")).toBe(true);
    expect(wrapper.find('[data-test="cancel-pending-switch"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="pending-switch"]').exists()).toBe(false);
    const dividers = wrapper.findAll('[data-test="timeline-agent-switch"]');
    expect(dividers).toHaveLength(1);
    expect(dividers[0]!.text()).toContain("sonnet");
    expect(dividers[0]!.text()).not.toContain("opus");
  });

  it("does not revive a same-name historical divider or pending state after cancel", async () => {
    const { pane } = makePane();
    const wrapper = wrappers[0]!;
    const restored = { agent: "claude", model: "sonnet" } as const;
    const pending = { agent: "claude", model: "opus" } as const;
    pane.thread = makeThread({ id: "t1", switchTarget: restored, revision: 4 });
    pane.events = [
      makeEvent("t1", 1, { payload: { text: "Hello", role: "user" } }),
      switchEvent(2, pending),
      switchEvent(3, restored),
      switchEvent(4, undefined),
    ];
    await settle();
    expect(wrapper.find('[data-test="pending-switch"]').exists()).toBe(false);
    expect(wrapper.findAll('[data-test="timeline-agent-switch"]')).toHaveLength(0);
  });

  it("keeps the pending switch resolvable by sending: a started turn retires it", async () => {
    const { store, pane } = makePane();
    const wrapper = wrappers[0]!;
    pane.thread = makeThread({ id: "t1", switchTarget: { agent: "claude", model: "sonnet" }, revision: 4 });
    pane.events = [
      makeEvent("t1", 1, { payload: { text: "Earlier reply", role: "assistant" } }),
      switchEvent(2, { agent: "claude", model: "sonnet" }),
    ];
    await settle();
    expect(wrapper.find('[data-test="pending-switch"]').exists()).toBe(true);

    pane.events = [
      ...pane.events,
      makeEvent("t1", 3, { kind: "lifecycle", payload: { action: "turn.started" } }),
    ];
    store.data.activeTurns[scopeKey(scope)] = { scope, turnId: "turn-2", state: "running" };
    await settle();
    expect(wrapper.find('[data-test="pending-switch"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="cancel-pending-switch"]').exists()).toBe(false);
    // The applied target is now an ordinary divider, not a pending prompt.
    expect(wrapper.get('[data-test="timeline-agent-switch"]').attributes("data-pending")).toBeUndefined();
  });
});
