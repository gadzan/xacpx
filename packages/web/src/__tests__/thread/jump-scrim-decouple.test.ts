import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { nextTick } from "vue";
import { flushPromises, mount } from "@vue/test-utils";
import { createPinia, setActivePinia } from "pinia";
import type { ThreadEvent } from "@ganglion/xacpx-relay-protocol";
import TranscriptJumpLatest from "../../components/TranscriptJumpLatest.vue";
import ThreadTimeline from "../../thread/ThreadTimeline.vue";
import { writeTranscriptScroll } from "../../lib/transcript-scroll";
import { makeEvent } from "./helpers";

const select = (id: string) => `[data-test="${id}"]`;
const wrappers: ReturnType<typeof mount>[] = [];

beforeEach(() => {
  setActivePinia(createPinia());
  localStorage.clear();
  vi.useRealTimers();
});
afterEach(() => {
  for (const wrapper of wrappers.splice(0)) wrapper.unmount();
  vi.useRealTimers();
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

function stubScrollMetrics(scroller: HTMLElement, top: number, height = 2000, client = 400): void {
  Object.defineProperties(scroller, {
    scrollHeight: { value: height, writable: true, configurable: true },
    clientHeight: { value: client, writable: true, configurable: true },
    scrollTop: { value: top, writable: true, configurable: true },
  });
}

async function settle(): Promise<void> {
  await nextTick();
  await flushPromises();
}

function mountTimeline(events: ThreadEvent[], scope = { instanceId: "i1", threadId: "t1" }) {
  const wrapper = mount(ThreadTimeline, {
    props: { events, kind: "session", scope },
    attachTo: document.body,
  });
  wrappers.push(wrapper);
  return wrapper;
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

describe("TranscriptJumpLatest scrim decoupling", () => {
  it("renders the scrim independently from the jump button", async () => {
    const wrapper = mount(TranscriptJumpLatest, {
      props: { visible: false, scrimVisible: true },
      attachTo: document.body,
    });
    wrappers.push(wrapper);
    expect(wrapper.find(".jump-scrim").exists()).toBe(true);
    expect(wrapper.find(select("jump-latest")).exists()).toBe(false);

    await wrapper.setProps({ visible: true, scrimVisible: false });
    await settle();
    expect(wrapper.find(".jump-scrim").exists()).toBe(false);
    expect(wrapper.find(select("jump-latest")).exists()).toBe(true);

    await wrapper.setProps({ visible: false, scrimVisible: false });
    await settle();
    expect(wrapper.find(".jump-scrim").exists()).toBe(false);
    expect(wrapper.find(select("jump-latest")).exists()).toBe(false);
  });

  it("falls back to visible when scrimVisible is omitted for standalone callers", async () => {
    const wrapper = mount(TranscriptJumpLatest, {
      props: { visible: true },
      attachTo: document.body,
    });
    wrappers.push(wrapper);
    expect(wrapper.find(".jump-scrim").exists()).toBe(true);
    expect(wrapper.find(select("jump-latest")).exists()).toBe(true);
    await wrapper.setProps({ visible: false });
    await settle();
    expect(wrapper.find(".jump-scrim").exists()).toBe(false);
  });
});

describe("ThreadTimeline bottom scrim coupling", () => {
  it("keeps the scrim after the jump disc fades, then clears it at the true bottom", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const wrapper = mountTimeline([makeEvent("t1", 1)]);
    await settle();
    const scroller = wrapper.get(select("thread-timeline")).element as HTMLElement;
    stubScrollMetrics(scroller, 100);
    scroller.dispatchEvent(new Event("scroll"));
    await settle();
    expect(wrapper.find(select("jump-latest")).exists()).toBe(true);
    expect(wrapper.find(".jump-scrim").exists()).toBe(true);

    vi.advanceTimersByTime(2002);
    await settle();
    expect(wrapper.find(select("jump-latest")).exists()).toBe(false);
    expect(wrapper.find(".jump-scrim").exists()).toBe(true);

    await wrapper.setProps({ events: [makeEvent("t1", 1), makeEvent("t1", 2, { payload: { text: "new", role: "assistant" } })] });
    await settle();
    scroller.scrollTop = 1600;
    scroller.dispatchEvent(new Event("scroll"));
    await settle();
    expect(wrapper.find(select("jump-latest")).exists()).toBe(false);
    expect(wrapper.find(".jump-scrim").exists()).toBe(false);
  });

  it("keeps the scrim visible while reading upward even though no jump disc is shown", async () => {
    const wrapper = mountTimeline([makeEvent("t1", 1)]);
    await settle();
    const scroller = wrapper.get(select("thread-timeline")).element as HTMLElement;
    stubScrollMetrics(scroller, 1600);
    scroller.dispatchEvent(new Event("scroll"));
    await settle();
    expect(wrapper.find(select("jump-latest")).exists()).toBe(false);
    expect(wrapper.find(".jump-scrim").exists()).toBe(false);

    scroller.scrollTop = 500;
    scroller.dispatchEvent(new Event("scroll"));
    await settle();
    expect(wrapper.find(select("jump-latest")).exists()).toBe(false);
    expect(wrapper.find(".jump-scrim").exists()).toBe(true);
  });

  it("keeps the scrim through the 2–48px band where atBottom already hid the disc", async () => {
    const wrapper = mountTimeline([makeEvent("t1", 1)]);
    await settle();
    const scroller = wrapper.get(select("thread-timeline")).element as HTMLElement;
    stubScrollMetrics(scroller, 1580); // distance = 20px
    scroller.dispatchEvent(new Event("scroll"));
    await settle();
    expect(wrapper.find(select("jump-latest")).exists()).toBe(false);
    expect(wrapper.find(".jump-scrim").exists()).toBe(true);

    scroller.scrollTop = 1599; // distance = 1px, true bottom
    scroller.dispatchEvent(new Event("scroll"));
    await settle();
    expect(wrapper.find(select("jump-latest")).exists()).toBe(false);
    expect(wrapper.find(".jump-scrim").exists()).toBe(false);
  });

  it("keeps the scrim off for a short session that cannot scroll", async () => {
    const wrapper = mountTimeline([makeEvent("t1", 1)]);
    await settle();
    const scroller = wrapper.get(select("thread-timeline")).element as HTMLElement;
    stubScrollMetrics(scroller, 0, 300, 400);
    scroller.dispatchEvent(new Event("scroll"));
    await settle();
    expect(wrapper.find(select("jump-latest")).exists()).toBe(false);
    expect(wrapper.find(".jump-scrim").exists()).toBe(false);
  });

  it("clears the scrim when content growth clamps the reader to the true bottom", async () => {
    const wrapper = mountTimeline([makeEvent("t1", 1)]);
    await settle();
    const scroller = wrapper.get(select("thread-timeline")).element as HTMLElement;
    stubScrollMetrics(scroller, 100);
    scroller.dispatchEvent(new Event("scroll"));
    await settle();
    expect(wrapper.find(".jump-scrim").exists()).toBe(true);

    // Content collapses back so scrollTop clamps to the new true bottom.
    stubScrollMetrics(scroller, 0, 400, 400);
    await wrapper.setProps({ events: [makeEvent("t1", 1), makeEvent("t1", 2, { payload: { text: "grow", role: "assistant" } })] });
    await settle();
    expect(wrapper.find(".jump-scrim").exists()).toBe(false);
  });

  it("observes the rows list with the existing ResizeObserver and measures through one rAF", async () => {
    const originalRO = globalThis.ResizeObserver;
    const observed: Element[] = [];
    let callback: ResizeObserverCallback | null = null;
    class MockResizeObserver {
      constructor(cb: ResizeObserverCallback) { callback = cb; }
      observe(element: Element): void { observed.push(element); }
      unobserve(): void {}
      disconnect(): void {}
    }
    globalThis.ResizeObserver = MockResizeObserver as unknown as typeof ResizeObserver;
    try {
      const wrapper = mountTimeline([makeEvent("t1", 1)]);
      await settle();
      const scroller = wrapper.get(select("thread-timeline")).element as HTMLElement;
      expect(observed).toContain(scroller);
      expect(observed).toContain(wrapper.get(".thread-timeline-list").element);
      stubScrollMetrics(scroller, 100);
      (callback as unknown as ResizeObserverCallback)([], {} as ResizeObserver);
      expect(wrapper.find(".jump-scrim").exists()).toBe(false);
      await wait(20);
      await settle();
      expect(wrapper.find(".jump-scrim").exists()).toBe(true);
    } finally {
      globalThis.ResizeObserver = originalRO;
    }
  });

  it("restores the scrim from a saved non-bottom position on a scope switch", async () => {
    writeTranscriptScroll("i1", "t2", { top: 120, atBottom: false });
    const wrapper = mountTimeline([makeEvent("t1", 1)], { instanceId: "i1", threadId: "t1" });
    await settle();
    const scroller = wrapper.get(select("thread-timeline")).element as HTMLElement;
    stubScrollMetrics(scroller, 0);
    await wrapper.setProps({ scope: { instanceId: "i1", threadId: "t2" } });
    await settle();
    await settle();
    expect(scroller.scrollTop).toBe(120);
    expect(wrapper.find(".jump-scrim").exists()).toBe(true);
  });
});
