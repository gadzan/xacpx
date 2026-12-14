import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { mount, flushPromises, type VueWrapper } from "@vue/test-utils";
import { nextTick } from "vue";
import { createPinia, setActivePinia } from "pinia";
import type { ThreadEvent } from "@ganglion/xacpx-relay-protocol";
import ThreadTimeline from "../../thread/ThreadTimeline.vue";
import { makeEvent } from "./helpers";

beforeEach(() => setActivePinia(createPinia()));

const wrappers: VueWrapper[] = [];
afterEach(() => {
  for (const wrapper of wrappers.splice(0)) wrapper.unmount();
  document.body.innerHTML = "";
});

const timelineSource = readFileSync(`${process.cwd()}/src/thread/ThreadTimeline.vue`, "utf8");

function rounds(count: number): ThreadEvent[] {
  const events: ThreadEvent[] = [];
  for (let index = 0; index < count; index += 1) {
    const seq = index * 4;
    events.push(makeEvent("t1", seq, { payload: { text: `question ${index}`, role: "user" } }));
    events.push(makeEvent("t1", seq + 1, { kind: "trace", payload: { text: "step", role: "assistant" } }));
    events.push(makeEvent("t1", seq + 2, { payload: { text: `answer ${index}`, role: "assistant" } }));
    events.push(makeEvent("t1", seq + 3, { kind: "lifecycle", payload: { action: "turn.completed" } }));
  }
  return events;
}

function mountTimeline(props: Record<string, unknown> = {}): VueWrapper {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const wrapper = mount(ThreadTimeline, {
    props: {
      events: rounds(2),
      kind: "session",
      locale: "en",
      scope: { instanceId: "i1", threadId: "t1" },
      hasMore: true,
      loadingOlder: false,
      ...props,
    },
    attachTo: host,
  });
  wrappers.push(wrapper);
  return wrapper;
}

function scrollerOf(wrapper: VueWrapper): HTMLElement {
  return wrapper.get('[data-test="thread-timeline"]').element as HTMLElement;
}

function stubMetrics(wrapper: VueWrapper, scrollTop: number, scrollHeight = 2000): void {
  Object.defineProperties(scrollerOf(wrapper), {
    scrollHeight: { value: scrollHeight, configurable: true, writable: true },
    clientHeight: { value: 400, configurable: true, writable: true },
    scrollTop: { value: scrollTop, writable: true, configurable: true },
  });
}

async function settle(): Promise<void> {
  await nextTick();
  await flushPromises();
  await nextTick();
}

describe("timeline automatic older loading", () => {
  it("pulls the next round when the reader reaches the top edge", async () => {
    const wrapper = mountTimeline();
    await settle();
    stubMetrics(wrapper, 12);
    await scrollerOf(wrapper).dispatchEvent(new Event("scroll"));
    await settle();
    expect(wrapper.emitted("loadOlder")).toHaveLength(1);
  });

  it("stays quiet away from the top and while a page is already in flight", async () => {
    const wrapper = mountTimeline();
    await settle();
    stubMetrics(wrapper, 900);
    await scrollerOf(wrapper).dispatchEvent(new Event("scroll"));
    await settle();
    expect(wrapper.emitted("loadOlder")).toBeUndefined();

    stubMetrics(wrapper, 12);
    await wrapper.setProps({ loadingOlder: true });
    await scrollerOf(wrapper).dispatchEvent(new Event("scroll"));
    await settle();
    expect(wrapper.emitted("loadOlder")).toBeUndefined();
  });

  it("caps a chained run until the reader gestures again", async () => {
    const wrapper = mountTimeline();
    await settle();
    stubMetrics(wrapper, 4);
    for (let index = 0; index < 6; index += 1) {
      await scrollerOf(wrapper).dispatchEvent(new Event("scroll"));
      await settle();
    }
    expect(wrapper.emitted("loadOlder")).toHaveLength(3);

    await scrollerOf(wrapper).dispatchEvent(new Event("wheel"));
    await scrollerOf(wrapper).dispatchEvent(new Event("scroll"));
    await settle();
    expect(wrapper.emitted("loadOlder")).toHaveLength(4);
  });

  it("anchors the viewport across an automatic prepend", async () => {
    const wrapper = mountTimeline();
    await settle();
    stubMetrics(wrapper, 10, 2000);
    await scrollerOf(wrapper).dispatchEvent(new Event("scroll"));
    await settle();

    const older = [makeEvent("t1", -4, { payload: { text: "older question", role: "user" } })];
    stubMetrics(wrapper, 10, 2600);
    await wrapper.setProps({ events: [...older, ...rounds(2)] });
    await settle();
    expect((scrollerOf(wrapper) as HTMLElement).scrollTop).toBe(610);
  });

  it("keeps the manual fallback one slim click away", async () => {
    const wrapper = mountTimeline({ loadingOlder: false });
    await settle();
    const row = wrapper.get('[data-test="thread-timeline-older-row"]');
    const button = row.get('[data-test="thread-timeline-older"]');
    expect(button.text()).toBe("Load earlier");
    expect(button.attributes("aria-busy")).toBe("false");
    await button.trigger("click");
    expect(wrapper.emitted("loadOlder")).toHaveLength(1);
  });

  it("styles the fallback as a quiet text affordance instead of a pill", () => {
    const rule = timelineSource.match(/\.thread-timeline-older \{([^}]*)\}/)?.[1] ?? "";
    expect(rule).toContain("border: 0;");
    expect(rule).toContain("font-size: 0.75rem;");
    expect(rule).not.toContain("border-radius: 999px");
    expect(rule).not.toContain("1px solid");
  });
});
