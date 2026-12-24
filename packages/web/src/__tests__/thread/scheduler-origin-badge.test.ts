import { afterEach, beforeEach, describe, expect, it } from "vitest";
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
const HERE = dirname(fileURLToPath(import.meta.url));
const readThread = (name: string) => readFileSync(join(HERE, "../../thread", name), "utf8");

function userEvent(id: string, seq: number, text: string, scheduler = false): ThreadEvent {
  return makeEvent("t1", seq, {
    id,
    payload: { text, role: "user", ...(scheduler ? { metadata: { source: "scheduler" } } : {}) },
  }) as unknown as ThreadEvent;
}
function agentEvent(id: string, seq: number, text: string, scheduler = false): ThreadEvent {
  return makeEvent("t1", seq, {
    id,
    payload: { text, role: "assistant", ...(scheduler ? { metadata: { source: "scheduler" } } : {}) },
  }) as unknown as ThreadEvent;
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
function makeTimeline(events: ThreadEvent[], opts: { locale?: string; canOpenScheduled?: boolean; threadId?: string } = {}) {
  const host = document.createElement("div");
  document.body.appendChild(host);
  return track(mount(ThreadTimeline, {
    props: {
      events,
      scope: { instanceId: "i1", threadId: opts.threadId ?? "t1" },
      kind: "session",
      locale: opts.locale ?? "en",
      ...(opts.canOpenScheduled === undefined ? {} : { canOpenScheduled: opts.canOpenScheduled }),
    },
    attachTo: host,
  }));
}

beforeEach(() => {
  setActivePinia(createPinia());
  modalLayers.value = [];
});
afterEach(() => {
  for (const wrapper of wrappers.splice(0)) wrapper.unmount();
  modalLayers.value = [];
  document.body.innerHTML = "";
});

describe("ThreadTimeline scheduler-origin badge", () => {
  it("renders a read-only span for scheduler messages when opening is unavailable", async () => {
    const wrapper = makeTimeline([userEvent("u1", 1, "Nightly summary please", true)]);
    await rendered();
    const badge = wrapper.get('[data-test="timeline-scheduler-origin"]');
    expect(badge.element.tagName).toBe("SPAN");
    expect(badge.text()).toBe("Scheduled");
    expect(badge.attributes("title")).toBe("Triggered by scheduled task");
  });

  it("renders a button and emits open-scheduled when canOpenScheduled is true", async () => {
    const wrapper = makeTimeline([userEvent("u1", 1, "Nightly summary please", true)], { canOpenScheduled: true });
    await rendered();
    const badge = wrapper.get('[data-test="timeline-scheduler-origin"]');
    expect(badge.element.tagName).toBe("BUTTON");
    expect(badge.attributes("type")).toBe("button");
    expect(badge.attributes("aria-label")).toBe("Triggered by scheduled task · Open scheduled tasks");
    expect(badge.attributes("title")).toBe("Triggered by scheduled task · Open scheduled tasks");
    await badge.trigger("click");
    expect(wrapper.emitted("open-scheduled")).toHaveLength(1);
  });

  it("never badges plain user messages or agent replies", async () => {
    const wrapper = makeTimeline([
      userEvent("u1", 1, "Plain question"),
      agentEvent("a1", 2, "Plain answer"),
      agentEvent("a2", 3, "Agent row carrying scheduler metadata", true),
    ], { canOpenScheduled: true });
    await rendered();
    expect(wrapper.find('[data-test="timeline-scheduler-origin"]').exists()).toBe(false);
  });

  it("does not treat an actor-only event as scheduler-sourced", async () => {
    const actorOnly = {
      ...makeEvent("t1", 1, { id: "u1", payload: { text: "Actor only, no metadata", role: "user" } }),
      actor: "scheduler",
    } as unknown as ThreadEvent;
    const wrapper = makeTimeline([actorOnly], { canOpenScheduled: true });
    await rendered();
    expect(wrapper.find('[data-test="timeline-scheduler-origin"]').exists()).toBe(false);
  });

  it("uses Chinese copy for the badge and its open label", async () => {
    const spanWrapper = makeTimeline([userEvent("u1", 1, "夜间总结", true)], { locale: "zh" });
    await rendered();
    const span = spanWrapper.get('[data-test="timeline-scheduler-origin"]');
    expect(span.text()).toBe("定时任务");
    expect(span.attributes("title")).toBe("定时任务触发");
    spanWrapper.unmount();
    wrappers.splice(wrappers.indexOf(spanWrapper), 1);

    const buttonWrapper = makeTimeline([userEvent("u1", 1, "夜间总结", true)], { locale: "zh", canOpenScheduled: true, threadId: "t9" });
    await rendered();
    const button = buttonWrapper.get('[data-test="timeline-scheduler-origin"]');
    expect(button.attributes("aria-label")).toBe("定时任务触发 · 点击管理定时任务");
    expect(button.attributes("title")).toBe("定时任务触发 · 点击管理定时任务");
  });

  it("coexists with the 4-line fold: badge click does not expand, toggle click does not open", async () => {
    const longText = Array.from({ length: 8 }, (_, i) => `Scheduled line ${i + 1}`).join("\n");
    const wrapper = makeTimeline([userEvent("u1", 1, longText, true)], { canOpenScheduled: true });
    await rendered();
    const toggle = wrapper.get('[data-test="timeline-user-collapse-toggle"]');
    expect(toggle.attributes("aria-expanded")).toBe("false");
    await wrapper.get('[data-test="timeline-scheduler-origin"]').trigger("click");
    expect(wrapper.emitted("open-scheduled")).toHaveLength(1);
    expect(toggle.attributes("aria-expanded")).toBe("false");
    await toggle.trigger("click");
    expect(toggle.attributes("aria-expanded")).toBe("true");
    expect(wrapper.emitted("open-scheduled")).toHaveLength(1);
  });

  it("wires Timeline -> ThreadPane -> WorkbenchShell to the scheduled tasks panel", () => {
    const timeline = readThread("ThreadTimeline.vue");
    expect(timeline).toContain("canOpenScheduled?: boolean");
    expect(timeline).toContain("\"open-scheduled\": []");
    expect(timeline).not.toContain("actor === \"scheduler\"");
    const pane = readThread("ThreadPane.vue");
    expect(pane).toContain(":can-open-scheduled=\"true\"");
    expect(pane).toContain("@open-scheduled=\"emit('open-scheduled')\"");
    const shell = readThread("WorkbenchShell.vue");
    expect(shell).toContain("@open-scheduled=\"tasksOpen = true\"");
    // Wave 3: the panel is only reachable while its owning plugin is enabled,
    // so the click handler and the render gate are asserted together.
    expect(shell).toContain("<ScheduledTasksPanel v-if=\"tasksOpen && schedulerPluginOn\"");
    expect(shell).toContain("@open-thread=\"openScope($event); tasksOpen = false\"");
  });
});
