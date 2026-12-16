import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { flushPromises, mount, type VueWrapper } from "@vue/test-utils";
import { nextTick } from "vue";
import { createPinia, setActivePinia } from "pinia";
import ThreadTimeline from "../../thread/ThreadTimeline.vue";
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
function stubRowTops(wrapper: VueWrapper, tops: number[]): void {
  const list = wrapper.get(".thread-timeline-list").element as HTMLElement;
  const scroller = wrapper.get('[data-test="thread-timeline"]').element as HTMLElement;
  scroller.getBoundingClientRect = () => ({ top: 0 } as DOMRect);
  Array.from(list.children).forEach((child, index) => {
    const top = tops[index] ?? 0;
    (child as HTMLElement).getBoundingClientRect = () => ({ top } as DOMRect);
  });
}
function stubScrollMetrics(wrapper: VueWrapper, scrollTop: number): void {
  const scroller = wrapper.get('[data-test="thread-timeline"]').element as HTMLElement;
  Object.defineProperties(scroller, {
    scrollHeight: { value: 2000, configurable: true },
    clientHeight: { value: 400, configurable: true },
    scrollTop: { value: scrollTop, writable: true, configurable: true },
  });
}
function makeTimeline(events: ThreadEvent[]) {
  const host = document.createElement("div");
  document.body.appendChild(host);
  return track(mount(ThreadTimeline, {
    props: { events, scope: { instanceId: "i1", threadId: "t1" }, kind: "session", locale: "en" },
    attachTo: host,
  }));
}

beforeEach(() => {
  setActivePinia(createPinia());
});

afterEach(() => {
  for (const wrapper of wrappers.splice(0)) wrapper.unmount();
  document.body.innerHTML = "";
});

describe("ThreadTimeline floating jump controls", () => {
  it("never renders the previous-question up-arrow button in the chat area", async () => {
    const wrapper = makeTimeline([
      userEvent("u1", 1, "First question about deployment"),
      agentEvent("a1", 2, "A long answer"),
      userEvent("u2", 3, "Second question"),
      agentEvent("a2", 4, "Another answer"),
    ]);
    stubRowTops(wrapper, [-600, -200, 120, 400]);
    await rendered();
    expect(wrapper.find('[data-test="prev-message-jump"]').exists()).toBe(false);
    // Scrolling upward does not resurrect it either.
    stubScrollMetrics(wrapper, 120);
    wrapper.get('[data-test="thread-timeline"]').trigger("scroll");
    await rendered();
    expect(wrapper.find('[data-test="prev-message-jump"]').exists()).toBe(false);
  });

  it("keeps the down-intent jump-latest button and its blur scrim", async () => {
    const wrapper = makeTimeline([
      userEvent("u1", 1, "Question one"),
      agentEvent("a1", 2, "Answer one"),
    ]);
    await rendered();
    await new Promise((resolve) => setTimeout(resolve, 300));
    stubScrollMetrics(wrapper, 0);
    wrapper.get('[data-test="thread-timeline"]').trigger("scroll");
    await rendered();
    expect(wrapper.find('[data-test="jump-latest"]').exists()).toBe(false);
    stubScrollMetrics(wrapper, 60);
    wrapper.get('[data-test="thread-timeline"]').trigger("scroll");
    await rendered();
    expect(wrapper.find('[data-test="jump-latest"]').exists()).toBe(true);
    expect(wrapper.find(".jump-scrim").exists()).toBe(true);
    expect(wrapper.find('[data-test="prev-message-jump"]').exists()).toBe(false);
  });

  it("shapes the jump-latest control as a focusable rounded square with reduced-motion fallback", () => {
    const here = dirname(fileURLToPath(import.meta.url));
    const source = readFileSync(join(here, "../../components/TranscriptJumpLatest.vue"), "utf8");
    expect(source).toContain("width: 2.5rem;");
    expect(source).toContain("height: 2.5rem;");
    expect(source).toContain("border-radius: 0.75rem;");
    expect(source).not.toMatch(/\.jump-latest\s*\{[^}]*border-radius:\s*999px/);
    expect(source).toContain(".jump-latest:focus-visible {");
    expect(source).toContain("outline: 2px solid var(--accent);");
    expect(source).toContain("@media (prefers-reduced-motion: reduce)");
  });
});
