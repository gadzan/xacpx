import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { flushPromises, mount, type VueWrapper } from "@vue/test-utils";
import { nextTick } from "vue";
import { createPinia, setActivePinia } from "pinia";
import type { ThreadEvent } from "@ganglion/xacpx-relay-protocol";
import ThreadTimeline from "../../thread/ThreadTimeline.vue";
import {
  AUTOMATION_USER_MESSAGE_VISUAL_LINE_THRESHOLD,
  LONG_USER_MESSAGE_VISUAL_LINE_THRESHOLD,
  mayExceedVisualLineThreshold,
  measuredUserMessageCharacters,
  readMeasuredUserMessage,
  rememberMeasuredUserMessage,
  resetMeasuredUserMessages,
  shouldCollapseUserMessage,
} from "../../thread/user-message-collapse";
import { makeEvent } from "./helpers";

beforeEach(() => {
  setActivePinia(createPinia());
  resetMeasuredUserMessages();
});
afterEach(() => {
  for (const wrapper of wrappers.splice(0)) wrapper.unmount();
  document.body.innerHTML = "";
});

const wrappers: VueWrapper[] = [];
const timelineSource = readFileSync(`${process.cwd()}/src/thread/ThreadTimeline.vue`, "utf8");
const LONG_TEXT = Array.from({ length: 40 }, (_, index) => `line ${index} of a long message`).join("\n");

function userMessage(text = LONG_TEXT, extra: Record<string, unknown> = {}): ThreadEvent {
  return makeEvent("t1", 1, { payload: { text, role: "user" }, ...extra });
}

function automationMessage(text = LONG_TEXT): ThreadEvent {
  return makeEvent("t1", 1, { payload: { text, role: "user", metadata: { source: "scheduler" } } });
}

function mountTimeline(events: ThreadEvent[]): VueWrapper {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const wrapper = mount(ThreadTimeline, {
    props: { events, kind: "session", locale: "en", scope: { instanceId: "i1", threadId: "t1" } },
    attachTo: host,
  });
  wrappers.push(wrapper);
  return wrapper;
}

function stubWidth(wrapper: VueWrapper, width: number): void {
  const scroller = wrapper.get('[data-test="thread-timeline"]').element as HTMLElement;
  Object.defineProperty(scroller, "clientWidth", { value: width, configurable: true });
}

async function settle(): Promise<void> {
  await nextTick();
  await flushPromises();
  await nextTick();
}

describe("measured collapse estimates", () => {
  it("never lets the cheap pre-check disagree with the line-count estimate", () => {
    const samples = [
      "",
      "short",
      "a".repeat(61),
      LONG_TEXT,
      "\n".repeat(30),
      "中文".repeat(400),
      `${"x".repeat(50)}\n`.repeat(20),
    ];
    for (const sample of samples) {
      for (const threshold of [LONG_USER_MESSAGE_VISUAL_LINE_THRESHOLD, AUTOMATION_USER_MESSAGE_VISUAL_LINE_THRESHOLD]) {
        if (shouldCollapseUserMessage(sample, threshold)) {
          expect(mayExceedVisualLineThreshold(sample, threshold)).toBe(true);
        }
      }
    }
  });

  it("charges and refunds the same characters when the budget evicts", () => {
    resetMeasuredUserMessages();
    const body = "x".repeat(65_000);
    const texts = Array.from({ length: 20 }, (_, index) => `${body}${index}`);
    for (const text of texts) rememberMeasuredUserMessage(text, 14, 800, true);
    // Over 1 MB entered, so eviction ran. The budget must equal what is still
    // held, never a negative number from refunding the key's threshold prefix.
    expect(measuredUserMessageCharacters()).toBeGreaterThan(0);
    expect(measuredUserMessageCharacters()).toBeLessThanOrEqual(1_000_000);
    const retained = texts
      .filter((text) => readMeasuredUserMessage(text, 14, 800) !== undefined)
      .reduce((sum, text) => sum + text.length, 0);
    expect(measuredUserMessageCharacters()).toBe(retained);
  });

  it("remembers an answer for one width only and forgets it on reset", () => {
    expect(readMeasuredUserMessage(LONG_TEXT, 14, 800)).toBeUndefined();
    rememberMeasuredUserMessage(LONG_TEXT, 14, 800, false);
    expect(readMeasuredUserMessage(LONG_TEXT, 14, 800)).toBe(false);
    // A different width re-wraps differently, so the old answer is not reused.
    expect(readMeasuredUserMessage(LONG_TEXT, 14, 640)).toBeUndefined();
    resetMeasuredUserMessages();
    expect(readMeasuredUserMessage(LONG_TEXT, 14, 800)).toBeUndefined();
  });
});

describe("ThreadTimeline measured collapse", () => {
  it("trusts the ruler over the estimate once a message has been measured", async () => {
    const wrapper = mountTimeline([userMessage()]);
    await settle();
    // Nothing measured yet: the estimate decides, and the toggle is offered.
    expect(wrapper.find('[data-test="timeline-user-collapse-toggle"]').exists()).toBe(true);

    stubWidth(wrapper, 800);
    rememberMeasuredUserMessage(LONG_TEXT, LONG_USER_MESSAGE_VISUAL_LINE_THRESHOLD, 800, false);
    await wrapper.setProps({ events: [userMessage()] });
    await settle();
    expect(wrapper.find('[data-test="timeline-user-collapse-toggle"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="timeline-user-body"]').classes()).not.toContain("is-collapsed");
  });

  it("keeps the toggle and the ten-line clamp when the ruler confirms the message is long", async () => {
    const wrapper = mountTimeline([userMessage()]);
    stubWidth(wrapper, 800);
    rememberMeasuredUserMessage(LONG_TEXT, LONG_USER_MESSAGE_VISUAL_LINE_THRESHOLD, 800, true);
    await wrapper.setProps({ events: [userMessage()] });
    await settle();

    const body = wrapper.get('[data-test="timeline-user-body"]');
    expect(body.classes()).toContain("is-collapsed");
    expect((body.element as HTMLElement).style.getPropertyValue("--timeline-user-clamp")).toBe("10");

    const toggle = wrapper.get('[data-test="timeline-user-collapse-toggle"]');
    expect(toggle.attributes("aria-expanded")).toBe("false");
    expect(toggle.text()).toBe("Show more");
    expect(toggle.find("svg").exists()).toBe(true);

    await toggle.trigger("click");
    expect(wrapper.get('[data-test="timeline-user-body"]').classes()).not.toContain("is-collapsed");
    expect(wrapper.get('[data-test="timeline-user-collapse-toggle"]').attributes("aria-expanded")).toBe("true");
  });

  it("clamps a scheduler automation to three lines", async () => {
    const wrapper = mountTimeline([automationMessage()]);
    stubWidth(wrapper, 800);
    rememberMeasuredUserMessage(LONG_TEXT, AUTOMATION_USER_MESSAGE_VISUAL_LINE_THRESHOLD, 800, true);
    await wrapper.setProps({ events: [automationMessage()] });
    await settle();

    const body = wrapper.get('[data-test="timeline-user-body"]');
    expect(body.classes()).toContain("is-collapsed");
    expect((body.element as HTMLElement).style.getPropertyValue("--timeline-user-clamp")).toBe("3");
  });

  it("renders the hidden ruler only while a row is unmeasured", async () => {
    const wrapper = mountTimeline([userMessage()]);
    stubWidth(wrapper, 800);
    await wrapper.setProps({ events: [userMessage()] });
    await settle();
    expect(wrapper.find("[data-collapse-measure]").exists()).toBe(true);

    rememberMeasuredUserMessage(LONG_TEXT, LONG_USER_MESSAGE_VISUAL_LINE_THRESHOLD, 800, true);
    await wrapper.setProps({ events: [userMessage()] });
    await settle();
    expect(wrapper.find("[data-collapse-measure]").exists()).toBe(false);
  });
});

describe("ThreadTimeline collapse styling", () => {
  it("clamps by visual lines instead of masking a fixed pixel height", () => {
    const collapsed = timelineSource.match(/\.timeline-user-body\.is-collapsed \{([^}]*)\}/)?.[1] ?? "";
    expect(collapsed).toContain("-webkit-line-clamp: var(--timeline-user-clamp, 10)");
    expect(collapsed).not.toContain("max-height");
    expect(collapsed).not.toContain("mask-image");
    expect(timelineSource).not.toContain("-webkit-mask-image");
  });

  it("keeps the ruler invisible and out of layout", () => {
    const rule = timelineSource.match(/\.timeline-user-measure \{([^}]*)\}/)?.[1] ?? "";
    expect(rule).toContain("position: absolute");
    expect(rule).toContain("max-height: 0");
    expect(rule).toContain("visibility: hidden");
    expect(rule).toContain("pointer-events: none");
  });

  it("gives the toggle a quiet text treatment with a chevron", () => {
    const rule = timelineSource.match(/\.timeline-user-toggle \{([^}]*)\}/)?.[1] ?? "";
    expect(rule).toContain(`font-weight: 500`);
    expect(rule).toContain("color: var(--fg-muted)");
    expect(timelineSource).toContain("ChevronDown");
    expect(timelineSource).toContain("ChevronUp");
  });
});
