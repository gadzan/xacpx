import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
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
/** Give the scroller real scroll metrics so atBottom flips deterministically. */
function stubScrollMetrics(wrapper: VueWrapper, scrollTop: number): void {
  const scroller = wrapper.get('[data-test="thread-timeline"]').element as HTMLElement;
  Object.defineProperties(scroller, {
    scrollHeight: { value: 2000, configurable: true },
    clientHeight: { value: 400, configurable: true },
    scrollTop: { value: scrollTop, writable: true, configurable: true },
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

  it("keeps $$ and $& in the preview literal instead of expanding them", async () => {
    const wrapper = makeTimeline([userEvent("u1", 1, "Pay $$5 for $& now")]);
    stubRowTops(wrapper, [-300]);
    await rendered();
    expect(wrapper.get('[data-test="prev-message-jump"]').attributes("aria-label")).toBe(
      "Jump to previous message: Pay $$5 for $& now",
    );
  });

  it("scrolls with behavior auto under reduced motion, smooth otherwise", async () => {
    const scrolled: { behavior?: string }[] = [];
    const wrapper = makeTimeline([
      userEvent("u1", 1, "Question one"),
      agentEvent("a1", 2, "Answer one"),
    ]);
    const list = wrapper.get(".thread-timeline-list").element as HTMLElement;
    Array.from(list.children).forEach((child) => {
      (child as HTMLElement).scrollIntoView = (arg?: boolean | ScrollIntoViewOptions) => {
        scrolled.push(typeof arg === "object" && arg !== null ? arg : {});
      };
    });
    let reduced = true;
    vi.spyOn(window, "matchMedia").mockImplementation(((query: string) => ({
      matches: reduced && query.includes("prefers-reduced-motion"),
      media: query,
      onchange: null,
      addListener: () => undefined,
      removeListener: () => undefined,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      dispatchEvent: () => false,
    })) as typeof window.matchMedia);
    stubRowTops(wrapper, [-300, 100]);
    await rendered();
    await wrapper.get('[data-test="prev-message-jump"]').trigger("click");
    expect(scrolled.at(-1)).toMatchObject({ block: "start", behavior: "auto" });
    reduced = false;
    await wrapper.get('[data-test="prev-message-jump"]').trigger("click");
    expect(scrolled.at(-1)).toMatchObject({ block: "start", behavior: "smooth" });
  });

  it("clears the chip immediately on thread switch, before any re-measure", async () => {
    const wrapper = makeTimeline([userEvent("u1", 1, "Question in thread one")]);
    stubRowTops(wrapper, [-500]);
    await rendered();
    expect(wrapper.find('[data-test="prev-message-jump"]').exists()).toBe(true);
    await wrapper.setProps({
      scope: { instanceId: "i1", threadId: "t2" },
      events: [userEvent("v1", 1, "Fresh thread question"), userEvent("v2", 2, "Second in fresh thread")],
    });
    await nextTick();
    // One tick only: the deferred rAF measure has not run, and the new rows
    // are about to be stubbed ABOVE the viewport — so absence here can only
    // be the scope switch clearing the pick, not rows landing in view.
    expect(wrapper.find('[data-test="prev-message-jump"]').exists()).toBe(false);
    stubRowTops(wrapper, [-500, 100]);
    wrapper.get('[data-test="thread-timeline"]').trigger("scroll");
    await rendered();
    expect(wrapper.get('[data-test="prev-message-jump"]').attributes("aria-label")).toContain("Fresh thread question");
  });

  it("stacks above the jump-latest pill only while that pill is visible", async () => {
    const wrapper = makeTimeline([
      userEvent("u1", 1, "Question one"),
      agentEvent("a1", 2, "Answer one"),
    ]);
    stubRowTops(wrapper, [-300, 100]);
    await rendered();
    // At the bottom: no jump-latest pill, chip rests unstacked in the corner.
    expect(wrapper.find('[data-test="jump-latest"]').exists()).toBe(false);
    expect(wrapper.get('[data-test="prev-message-jump"]').classes()).not.toContain("is-stacked");
    // Keep reading downward: the intent-driven disc appears and the chip stacks above it.
    stubScrollMetrics(wrapper, 0);
    wrapper.get('[data-test="thread-timeline"]').trigger("scroll");
    await rendered();
    expect(wrapper.find('[data-test="jump-latest"]').exists()).toBe(false);
    stubScrollMetrics(wrapper, 60);
    wrapper.get('[data-test="thread-timeline"]').trigger("scroll");
    await rendered();
    expect(wrapper.find('[data-test="jump-latest"]').exists()).toBe(true);
    expect(wrapper.get('[data-test="prev-message-jump"]').classes()).toContain("is-stacked");
    // Back at the bottom: pill hides, chip drops back to the corner.
    stubScrollMetrics(wrapper, 1600);
    wrapper.get('[data-test="thread-timeline"]').trigger("scroll");
    await rendered();
    expect(wrapper.find('[data-test="jump-latest"]').exists()).toBe(false);
    expect(wrapper.get('[data-test="prev-message-jump"]').classes()).not.toContain("is-stacked");
  });

  it("chip stylesheet lifts with the toast and keeps reduced-motion last", () => {
    const here = dirname(fileURLToPath(import.meta.url));
    const css = readFileSync(join(here, "../../components/PrevMessageJumpChip.vue"), "utf8");
    expect(css).toContain("inset: auto 0.875rem calc(0.75rem + env(safe-area-inset-bottom, 0px)) auto;");
    expect(css).toContain(".prev-jump-chip.is-stacked { bottom: calc(4rem + env(safe-area-inset-bottom, 0px)); }");
    expect(css).toContain("body:has(.global-toast-host .global-toast) .prev-jump-chip {");
    expect(css).toContain("bottom: calc(4.75rem + env(safe-area-inset-bottom, 0px));");
    expect(css).toContain("body:has(.global-toast-host .global-toast) .prev-jump-chip.is-stacked {");
    expect(css).toContain("bottom: calc(8rem + env(safe-area-inset-bottom, 0px));");
    const narrow = css.indexOf("@media (max-width: 720px)");
    const reducedMotion = css.indexOf("@media (prefers-reduced-motion: reduce)");
    expect(narrow).toBeGreaterThan(-1);
    expect(reducedMotion).toBeGreaterThan(narrow);
  });
});
