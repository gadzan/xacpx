import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount, type VueWrapper } from "@vue/test-utils";
import { nextTick } from "vue";
import { createPinia, setActivePinia } from "pinia";
import ThreadTimeline from "../../thread/ThreadTimeline.vue";
import { modalLayers } from "../../lib/mobile-back";
import { makeEvent } from "./helpers";
import type { ThreadEvent } from "@ganglion/xacpx-relay-protocol";

const wrappers: VueWrapper[] = [];
const LONG = Array.from({ length: 20 }, (_, index) => `line-${index + 1}`).join("\n");
const NEEDLE = "line-17-unique-token";
const LONG_WITH_NEEDLE = `${Array.from({ length: 16 }, (_, index) => `pad-${index + 1}`).join("\n")}\n${NEEDLE}\n${Array.from({ length: 4 }, (_, index) => `tail-${index + 1}`).join("\n")}`;

function userEvent(id: string, seq: number, text: string): ThreadEvent {
  return makeEvent("t1", seq, { payload: { text } }) as unknown as ThreadEvent;
}
function schedulerEvent(id: string, seq: number, text: string): ThreadEvent {
  return makeEvent("t1", seq, {
    payload: { text, metadata: { source: "scheduler" } },
  }) as unknown as ThreadEvent;
}
async function rendered(): Promise<void> {
  await nextTick();
  await flushPromises();
  await new Promise((resolve) => setTimeout(resolve, 20));
  await nextTick();
}
function track<T extends VueWrapper>(wrapper: T): T {
  wrappers.push(wrapper);
  return wrapper;
}
function visibleRects(): DOMRectList {
  const rect = {
    x: 0, y: 0, width: 120, height: 32, top: 100, left: 100, right: 220, bottom: 132,
    toJSON() { return {}; },
  } as DOMRect;
  return {
    length: 1,
    item: () => rect,
    [Symbol.iterator]: function* () { yield rect; },
  } as unknown as DOMRectList;
}
function makeTimeline(events: ThreadEvent[], threadId = "t1") {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const wrapper = track(mount(ThreadTimeline, {
    props: { events, scope: { instanceId: "i1", threadId }, kind: "session", locale: "en" },
    attachTo: host,
  }));
  const scroller = wrapper.get('[data-test="thread-timeline"]').element as HTMLElement;
  scroller.getClientRects = visibleRects;
  return wrapper;
}
function pressFind(): void {
  document.dispatchEvent(new KeyboardEvent("keydown", { key: "f", ctrlKey: true, bubbles: true, cancelable: true }));
}
function typeFind(query: string): void {
  const field = document.querySelector<HTMLInputElement>('[data-test="find-in-thread-input"]');
  if (!field) throw new Error("find input missing");
  field.value = query;
  field.dispatchEvent(new InputEvent("input", { bubbles: true, data: query, inputType: "insertText" }));
}

beforeEach(() => {
  setActivePinia(createPinia());
  modalLayers.value = [];
});
afterEach(() => {
  for (const wrapper of wrappers.splice(0)) wrapper.unmount();
  modalLayers.value = [];
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

describe("ThreadTimeline long user message collapse", () => {
  it("never shows a toggle for a short user message", async () => {
    const wrapper = makeTimeline([userEvent("u1", 1, "short hello")]);
    await rendered();
    expect(wrapper.get('[data-test="timeline-user-body"]').text()).toContain("short hello");
    expect(wrapper.find('[data-test="timeline-user-collapse-toggle"]').exists()).toBe(false);
    expect(wrapper.get('[data-test="timeline-user-body"]').classes()).not.toContain("is-collapsed");
  });

  it("collapses a long user message by default and toggles expand/collapse", async () => {
    const wrapper = makeTimeline([userEvent("u1", 1, LONG)]);
    await rendered();
    const toggle = wrapper.get('[data-test="timeline-user-collapse-toggle"]');
    expect(toggle.attributes("aria-expanded")).toBe("false");
    expect(toggle.text()).toContain("Show more");
    expect(wrapper.get('[data-test="timeline-user-body"]').classes()).toContain("is-collapsed");

    await toggle.trigger("click");
    await rendered();
    expect(toggle.attributes("aria-expanded")).toBe("true");
    expect(toggle.text()).toContain("Show less");
    expect(wrapper.get('[data-test="timeline-user-body"]').classes()).not.toContain("is-collapsed");
    // Full text stays in the DOM either way.
    expect(wrapper.get('[data-test="timeline-user-body"]').text()).toContain("line-20");

    await toggle.trigger("click");
    await rendered();
    expect(toggle.attributes("aria-expanded")).toBe("false");
    expect(wrapper.get('[data-test="timeline-user-body"]').classes()).toContain("is-collapsed");
  });

  it("collapses scheduler-sourced messages past the tighter threshold", async () => {
    const sixLines = Array.from({ length: 6 }, (_, index) => `auto-${index + 1}`).join("\n");
    const wrapper = makeTimeline([schedulerEvent("s1", 1, sixLines)]);
    await rendered();
    expect(wrapper.find('[data-test="timeline-user-collapse-toggle"]').exists()).toBe(true);
    expect(wrapper.get('[data-test="timeline-user-body"]').classes()).toContain("is-collapsed");

    // The same six lines as an ordinary user message stay expanded.
    const plain = makeTimeline([userEvent("u9", 9, sixLines)], "t2");
    await rendered();
    expect(plain.find('[data-test="timeline-user-collapse-toggle"]').exists()).toBe(false);
  });

  it("auto-expands a collapsed row when find matches inside it", async () => {
    const wrapper = makeTimeline([userEvent("u1", 1, LONG_WITH_NEEDLE)]);
    await rendered();
    expect(wrapper.get('[data-test="timeline-user-body"]').classes()).toContain("is-collapsed");
    pressFind();
    await rendered();
    typeFind("unique-token");
    await rendered();
    await new Promise((resolve) => setTimeout(resolve, 160));
    await rendered();
    expect(wrapper.get('[data-test="timeline-user-body"]').classes()).not.toContain("is-collapsed");
    expect(wrapper.get('[data-test="timeline-user-collapse-toggle"]').attributes("aria-expanded")).toBe("true");
    expect(wrapper.get('[data-test="timeline-user-body"]').text()).toContain(NEEDLE);
  });

  it("keeps the full original text in the DOM while collapsed (copy/quote read it whole)", async () => {
    const wrapper = makeTimeline([userEvent("u1", 1, LONG)]);
    await rendered();
    expect(wrapper.get('[data-test="timeline-user-body"]').classes()).toContain("is-collapsed");
    // Collapsing is purely visual (max-height + mask): every line stays in
    // the DOM, so selection-quote and text extraction see the original.
    const bodyText = wrapper.get('[data-test="timeline-user-body"]').text();
    for (const line of LONG.split("\n")) expect(bodyText).toContain(line);
  });

  it("re-evaluates collapse after a message.revised edit shortens the text", async () => {
    const revision = {
      ...makeEvent("t1", 2, {
        kind: "lifecycle",
        turnId: "turn-42",
        payload: { action: "message.revised", text: "short now" },
      }),
      turnId: "turn-42",
    } as unknown as ThreadEvent;
    const original = {
      ...makeEvent("t1", 1, { payload: { text: LONG } }),
      turnId: "turn-42",
    } as unknown as ThreadEvent;
    const wrapper = makeTimeline([original, revision]);
    await rendered();
    expect(wrapper.get('[data-test="timeline-user-body"]').text()).toContain("short now");
    expect(wrapper.find('[data-test="timeline-user-collapse-toggle"]').exists()).toBe(false);
  });

  it("re-collapses after manual expand, revision shortens, then lengthens again", async () => {
    const withTurn = (eventId: string, seq: number, text: string) => ({
      ...makeEvent("t1", seq, { payload: { text } }),
      turnId: "turn-42",
    }) as unknown as ThreadEvent;
    const revision = (seq: number, text: string) => ({
      ...makeEvent("t1", seq, { kind: "lifecycle", payload: { action: "message.revised", text } } ),
      turnId: "turn-42",
    }) as unknown as ThreadEvent;
    const wrapper = makeTimeline([
      withTurn("u1", 1, LONG),
      revision(2, "short"),
    ]);
    await rendered();
    // Short again: no toggle, expanded by definition.
    expect(wrapper.find('[data-test="timeline-user-collapse-toggle"]').exists()).toBe(false);

    // Manual expand is forgotten once a revision makes the row short:
    // lengthening again must re-collapse, not resurrect the old choice.
    await wrapper.setProps({
      events: [withTurn("u1", 1, LONG)],
    });
    await rendered();
    await wrapper.get('[data-test="timeline-user-collapse-toggle"]').trigger("click");
    await rendered();
    expect(wrapper.get('[data-test="timeline-user-body"]').classes()).not.toContain("is-collapsed");
    await wrapper.setProps({
      events: [
        withTurn("u1", 1, LONG),
        revision(2, "short"),
      ],
    });
    await rendered();
    expect(wrapper.find('[data-test="timeline-user-collapse-toggle"]').exists()).toBe(false);

    await wrapper.setProps({
      events: [
        withTurn("u1", 1, LONG),
        revision(2, "short"),
        revision(3, LONG),
      ],
    });
    await rendered();
    const toggle = wrapper.get('[data-test="timeline-user-collapse-toggle"]');
    expect(toggle.attributes("aria-expanded")).toBe("false");
    expect(wrapper.get('[data-test="timeline-user-body"]').classes()).toContain("is-collapsed");

    await toggle.trigger("click");
    await rendered();
    expect(wrapper.get('[data-test="timeline-user-body"]').classes()).not.toContain("is-collapsed");
  });

  it("never collapses agent reply rows", async () => {
    const agentLong = Array.from({ length: 20 }, (_, index) => `agent-line-${index + 1}`).join("\n");
    const wrapper = makeTimeline([
      makeEvent("t1", 1, { payload: { text: agentLong, role: "assistant" } }) as unknown as ThreadEvent,
    ]);
    await rendered();
    expect(wrapper.find('[data-test="timeline-user-bubble"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="timeline-user-collapse-toggle"]').exists()).toBe(false);
    expect(wrapper.get('[data-test="timeline-agent-reply"]').text()).toContain("agent-line-20");
  });

  it("does not carry expansion state across threads", async () => {
    const first = makeTimeline([userEvent("u1", 1, LONG)], "t1");
    await rendered();
    await first.get('[data-test="timeline-user-collapse-toggle"]').trigger("click");
    await rendered();
    expect(first.get('[data-test="timeline-user-body"]').classes()).not.toContain("is-collapsed");
    await first.setProps({ scope: { instanceId: "i1", threadId: "t2" }, events: [userEvent("u2", 1, LONG)] });
    await rendered();
    expect(first.get('[data-test="timeline-user-body"]').classes()).toContain("is-collapsed");
  });
});
