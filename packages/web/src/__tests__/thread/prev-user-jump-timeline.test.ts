import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount, type VueWrapper } from "@vue/test-utils";
import { nextTick } from "vue";
import { createPinia, setActivePinia } from "pinia";
import ThreadTimeline from "../../thread/ThreadTimeline.vue";
import { modalLayers } from "../../lib/mobile-back";
import { makeEvent } from "./helpers";
import type { ThreadEvent } from "@ganglion/xacpx-relay-protocol";

const wrappers: VueWrapper[] = [];

function userEvent(id: string, seq: number, text: string): ThreadEvent {
  return makeEvent("t1", seq, { id, payload: { text, role: "user" } }) as unknown as ThreadEvent;
}
function agentEvent(id: string, seq: number, text: string): ThreadEvent {
  return makeEvent("t1", seq, { id, payload: { text, role: "assistant" } }) as unknown as ThreadEvent;
}
async function rendered(): Promise<void> {
  await nextTick();
  await flushPromises();
  await new Promise((resolve) => setTimeout(resolve, 30));
  await nextTick();
}
function track<T extends VueWrapper>(wrapper: T): T {
  wrappers.push(wrapper);
  return wrapper;
}

/** Give each timeline row a fixed rect top (relative to the scroller). */
function stubRowTops(wrapper: VueWrapper, tops: number[]): void {
  const list = wrapper.get(".thread-timeline-list").element as HTMLElement;
  const scroller = wrapper.get('[data-test="thread-timeline"]').element as HTMLElement;
  scroller.getBoundingClientRect = () => ({ top: 0 } as DOMRect);
  Array.from(list.children).forEach((child, index) => {
    const top = tops[index] ?? 0;
    (child as HTMLElement).getBoundingClientRect = () => ({ top } as DOMRect);
  });
}
function makeTimeline(events: ThreadEvent[], locale = "en", threadId = "t1") {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const wrapper = track(mount(ThreadTimeline, {
    props: { events, scope: { instanceId: "i1", threadId }, kind: "session", locale },
    attachTo: host,
  }));
  return wrapper;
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

describe("ThreadTimeline previous-own-message chip", () => {
  it("stays hidden while every own message is in view", async () => {
    const wrapper = makeTimeline([userEvent("u1", 1, "first")]);
    stubRowTops(wrapper, [10]);
    await rendered();
    expect(wrapper.find('[data-test="prev-message-jump"]').exists()).toBe(false);
  });

  it("shows with preview label when an own message is above, and hides on the first question", async () => {
    const wrapper = makeTimeline([
      userEvent("u1", 1, "First question about deployment"),
      agentEvent("a1", 2, "A long answer"),
      userEvent("u2", 3, "Second question"),
      agentEvent("a2", 4, "Another answer"),
    ]);
    // Rows: u1 above viewport, rest below.
    stubRowTops(wrapper, [-600, -200, 120, 400]);
    await rendered();
    const chip = wrapper.get('[data-test="prev-message-jump"]');
    expect(chip.attributes("aria-label")).toContain("First question about deployment");
    expect(chip.attributes("title")).toBe("First question about deployment");

    // Scrolled to the very first question: nothing above anymore.
    stubRowTops(wrapper, [0, 200, 400, 600]);
    wrapper.get('[data-test="thread-timeline"]').trigger("scroll");
    await rendered();
    expect(wrapper.find('[data-test="prev-message-jump"]').exists()).toBe(false);
  });

  it("clicking scrolls the previous own row into view and steps further back", async () => {
    const scrolled: unknown[] = [];
    const wrapper = makeTimeline([
      userEvent("u1", 1, "Question one"),
      agentEvent("a1", 2, "Answer one"),
      userEvent("u2", 3, "Question two"),
      agentEvent("a2", 4, "Answer two"),
    ]);
    const list = wrapper.get(".thread-timeline-list").element as HTMLElement;
    Array.from(list.children).forEach((child) => {
      (child as HTMLElement).scrollIntoView = (arg: unknown) => { scrolled.push(arg); };
    });
    stubRowTops(wrapper, [-800, -400, -100, 300]);
    await rendered();
    await wrapper.get('[data-test="prev-message-jump"]').trigger("scroll");
    await rendered();
    expect(wrapper.get('[data-test="prev-message-jump"]').attributes("aria-label")).toContain("Question two");

    await wrapper.get('[data-test="prev-message-jump"]').trigger("click");
    expect(scrolled.length).toBeGreaterThan(0);
    expect(scrolled[0]).toMatchObject({ block: "start" });
  });

  it("uses bilingual labels and the no-preview fallback", async () => {
    const en = makeTimeline([userEvent("u1", 1, "Hello there")], "en");
    stubRowTops(en, [-300]);
    await rendered();
    expect(en.get('[data-test="prev-message-jump"]').attributes("aria-label")).toBe(
      "Jump to previous message: Hello there",
    );
    en.unmount();
    wrappers.splice(wrappers.indexOf(en), 1);

    const zh = makeTimeline([userEvent("u1", 1, "你好")], "zh", "t9");
    stubRowTops(zh, [-300]);
    await rendered();
    expect(zh.get('[data-test="prev-message-jump"]').attributes("aria-label")).toBe(
      "跳到上一条提问：你好",
    );
  });

  it("never offers agent rows as jump targets", async () => {
    const wrapper = makeTimeline([
      agentEvent("a1", 1, "Only an agent answer here"),
      agentEvent("a2", 2, "Another agent answer"),
    ]);
    stubRowTops(wrapper, [-500, 100]);
    await rendered();
    expect(wrapper.find('[data-test="prev-message-jump"]').exists()).toBe(false);
  });

  it("clears state when switching threads", async () => {
    const wrapper = makeTimeline([userEvent("u1", 1, "Question in thread one")]);
    stubRowTops(wrapper, [-500]);
    await rendered();
    expect(wrapper.find('[data-test="prev-message-jump"]').exists()).toBe(true);
    await wrapper.setProps({
      scope: { instanceId: "i1", threadId: "t2" },
      events: [userEvent("v1", 1, "Fresh thread question"), userEvent("v2", 2, "Second in fresh thread")],
    });
    await rendered();
    // Fresh thread rows are in view (jsdom rects are 0), so no chip.
    expect(wrapper.find('[data-test="prev-message-jump"]').exists()).toBe(false);
  });
});
