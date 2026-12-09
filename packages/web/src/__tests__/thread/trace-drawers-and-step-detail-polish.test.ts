import { afterEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import { nextTick } from "vue";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { ThreadTracePage } from "../../thread/store";
import type { ToolStepView } from "../../lib/turn-parts";
import ThreadTraceDrawer from "../../thread/ThreadTraceDrawer.vue";
import TraceOverlayDrawer from "../../components/TraceOverlayDrawer.vue";
import ToolStepDetail from "../../components/ToolStepDetail.vue";
import { createThreadEngine } from "../../thread/store";
import { fakeClient, deferred, makeEvent, makeThread } from "./helpers";

const HERE = dirname(fileURLToPath(import.meta.url));
const source = (name: string) => readFileSync(join(HERE, "../../components", name), "utf8");
const threadTraceSource = readFileSync(join(HERE, "../../thread/ThreadTraceDrawer.vue"), "utf8");
const select = (id: string) => `[data-test="${id}"]`;
const originalClipboard = Object.getOwnPropertyDescriptor(navigator, "clipboard");

afterEach(() => {
  vi.useRealTimers();
  if (originalClipboard) Object.defineProperty(navigator, "clipboard", originalClipboard);
  else delete (navigator as unknown as Record<string, unknown>).clipboard;
  delete (document as unknown as Record<string, unknown>).execCommand;
});

function traceEvent(seq: number, turnId: string, tool = false) {
  return makeEvent("t1", seq, {
    turnId,
    kind: "trace",
    payload: tool
      ? { stream: { type: "prompt.tool_event", event: { toolCallId: `tool-${seq}`, title: "Read", kind: "read", status: "success" } } }
      : { stream: { type: "prompt.segment", text: "working" } },
  });
}

function tracePage(overrides: Partial<ThreadTracePage> = {}): ThreadTracePage {
  return {
    events: [traceEvent(1, "turn-1"), traceEvent(2, "turn-1", true), traceEvent(3, "turn-2", true)],
    hasMore: false,
    recordingState: "recording",
    completenessReason: "A long completeness reason that must never widen the header of the trace drawer",
    ...overrides,
  };
}

function mountThreadTrace(props: Record<string, unknown>) {
  return mount(ThreadTraceDrawer, {
    props: { kind: "session", locale: "en", open: true, trace: null, ...props } as never,
    global: { stubs: { ThreadTimeline: { template: '<div data-test="thread-timeline-stub" />' } } },
  });
}

describe("ThreadTraceDrawer polish", () => {
  it("summarizes a running trace with title, status, turn and step counts", () => {
    const wrapper = mountThreadTrace({ trace: tracePage(), title: "A very long conversation title that must truncate" });
    expect(wrapper.get(select("thread-trace")).attributes("aria-label")).toBe("A very long conversation title that must truncate");
    expect(wrapper.get(".thread-trace-title").attributes("title")).toBe("A very long conversation title that must truncate");
    expect(wrapper.get(select("thread-trace-counts")).text()).toContain("2 turns");
    expect(wrapper.get(select("thread-trace-counts")).text()).toContain("2 steps");
    expect(wrapper.get(".thread-trace-state").text()).toBe("Recording");
    expect(wrapper.get(".thread-trace-state").classes()).toContain("is-recording");
    expect(wrapper.find(select("thread-timeline-stub")).exists()).toBe(true);
  });

  it("has clear loading, empty, error and in-place retry states", async () => {
    const loading = mountThreadTrace({ trace: null, loading: true });
    expect(loading.get(select("thread-trace-loading")).text()).toContain("Loading run trace");
    const empty = mountThreadTrace({ trace: tracePage({ events: [] }), loading: false });
    expect(empty.get(select("thread-trace-empty")).text()).toContain("No tool steps recorded");
    const broken = mountThreadTrace({ trace: null, error: "Trace endpoint failed" });
    expect(broken.get(select("thread-trace-error")).text()).toContain("Trace endpoint failed");
    await broken.get(select("thread-trace-retry")).trigger("click");
    expect(broken.emitted("loadOlder")).toHaveLength(1);
  });

  it("closes through the existing contract and keeps 44px mobile controls", () => {
    const wrapper = mountThreadTrace({ trace: tracePage() });
    wrapper.get(select("thread-trace-close")).trigger("click");
    expect(wrapper.emitted("close")).toHaveLength(1);
    expect(threadTraceSource).toContain("@media (max-width: 480px), (pointer: coarse)");
    expect(threadTraceSource).toContain("min-height: 2.75rem");
    expect(threadTraceSource).toContain("overflow-wrap: anywhere");
    expect(threadTraceSource).toContain("prefers-reduced-motion: reduce");
    expect(threadTraceSource).toContain("text-overflow: ellipsis");
  });
});

function overlayDetail(member: string, turnId: string) {
  return {
    detail: {
      turn: {
        id: turnId,
        threadId: "t1",
        status: "running",
        createdAt: "2026-12-04T00:00:00.000Z",
        updatedAt: "2026-12-04T00:00:01.000Z",
        durationMs: 1200,
      },
      members: [{ workItemId: `w-${member}`, memberId: `m-${member}`, name: member, role: "member", round: 1, status: "running", durationMs: 800, attempts: [] }],
      toolSteps: [
        { toolCallId: "tool-1", title: "Read", toolName: "read", kind: "read", status: "completed", summary: "src/a.ts" },
      ],
      pendingInteractions: [{ id: "int-1", kind: "permission", prompt: "Allow write?", createdAt: "2026-12-04T00:00:00.000Z" }],
    },
  };
}

function mountOverlay(handlers: Parameters<typeof fakeClient>[0], thread = makeThread({ id: "t1", title: "Trace chat" }), turnId: string | null = "turn-1") {
  const fake = fakeClient(handlers);
  const store = createThreadEngine(fake.client);
  store.setRecentNamespace("relay:alice");
  const wrapper = mount(TraceOverlayDrawer, {
    props: { open: true, store, scope: { instanceId: "i1", threadId: "t1" }, thread, turnId, locale: "en" },
    attachTo: document.body,
  });
  return { fake, store, wrapper };
}

function bodyQuery<T extends Element = HTMLElement>(selector: string): T | null {
  return document.body.querySelector<T>(selector);
}

describe("TraceOverlayDrawer polish", () => {
  it("shows the long title, run status and step/member/pending counts", async () => {
    const thread = makeThread({ id: "t1", title: "A very long run title that must truncate in the drawer header" });
    const { wrapper } = mountOverlay({ "plugin.trace.runDetail": () => overlayDetail("Reviewer", "turn-1") }, thread);
    await flushPromises();
    expect(bodyQuery(select("trace-status"))?.textContent).toContain("Running");
    expect(bodyQuery(select("trace-counts"))?.textContent).toContain("1 step");
    expect(bodyQuery(select("trace-counts"))?.textContent).toContain("1 member");
    expect(bodyQuery(select("trace-counts"))?.textContent).toContain("1 pending");
    const title = bodyQuery(".trace-drawer-title");
    expect(title?.textContent).toContain("A very long run title");
    expect(title?.getAttribute("title")).toBe(thread.title);
    wrapper.unmount();
  });

  it("keeps a retry button beside an inline error", async () => {
    let attempts = 0;
    const { wrapper } = mountOverlay({
      "plugin.trace.runDetail": () => {
        attempts += 1;
        if (attempts === 1) throw new Error("Trace service unavailable");
        return overlayDetail("RetryMember", "turn-1");
      },
    });
    await flushPromises();
    expect(bodyQuery(select("trace-error"))?.textContent).toContain("Trace service unavailable");
    (bodyQuery(select("trace-retry")) as HTMLButtonElement).click();
    await flushPromises();
    expect(bodyQuery(select("trace-status"))?.textContent).toContain("Running");
    expect(attempts).toBe(2);
    wrapper.unmount();
  });

  it("discards a late run response after the scope changes", async () => {
    const old = deferred<{ detail: ReturnType<typeof overlayDetail>["detail"] }>();
    const { wrapper, store } = mountOverlay({
      "plugin.trace.runDetail": (input) => {
        const value = input as { threadId: string; turnId: string };
        return value.threadId === "t2" ? overlayDetail("NewMember", "turn-2") : old.promise;
      },
    });
    await flushPromises();
    await wrapper.setProps({ scope: { instanceId: "i1", threadId: "t2" }, thread: makeThread({ id: "t2", title: "New trace" }), turnId: "turn-2" });
    await flushPromises();
    expect(bodyQuery(select("conversation-run-detail"))?.textContent).toContain("NewMember");
    old.resolve(overlayDetail("OldMember", "turn-1"));
    await flushPromises();
    await nextTick();
    expect(bodyQuery(select("conversation-run-detail"))?.textContent).toContain("NewMember");
    expect(bodyQuery(select("conversation-run-detail"))?.textContent).not.toContain("OldMember");
    expect(store.recentNamespace()).toBe("relay:alice");
    wrapper.unmount();
  });

  it("keeps the drawer responsive and touch-safe at phone widths", () => {
    const trace = source("TraceOverlayDrawer.vue");
    expect(trace).toContain("@media (max-width: 480px), (pointer: coarse)");
    expect(trace).toContain("min-height: 2.75rem");
    expect(trace).toContain("overflow-x: hidden");
    expect(trace).toContain("text-overflow: ellipsis");
    expect(trace).toContain("prefers-reduced-motion: reduce");
  });
});

function toolStep(overrides: Partial<ToolStepView> = {}): ToolStepView {
  return {
    toolCallId: "tool-large",
    title: "exec very/long/command/with/a/path/that/does/not/fit/on/a/phone/screen",
    kind: "execute",
    status: "success",
    durationMs: 1_250,
    rawInput: { path: "D:/project/xacpx/packages/web/src/components/ToolStepDetail.vue" },
    rawOutput: { content: "line of output that is repeated for a large JSON block ".repeat(48) },
    ...overrides,
  };
}

function mountStep(step: ToolStepView, extra: Record<string, unknown> = {}) {
  return mount(ToolStepDetail, { props: { step, locale: "en", ...extra }, global: { stubs: { StreamMarkdown: true } } });
}

describe("ToolStepDetail polish", () => {
  it("shows a clear status, duration and full-title heading", () => {
    const wrapper = mountStep(toolStep());
    expect(wrapper.get(select("tool-step-status-success")).text()).toBe("Done");
    expect(wrapper.get(select("tool-step-duration")).text()).toContain("1.3s");
    expect(wrapper.get(".tool-step-heading strong").attributes("title")).toBe(toolStep().title);
    expect(wrapper.find(select("tool-step-terminal-only")).exists()).toBe(false);
    expect(wrapper.find(select("tool-detail")).exists()).toBe(true);
    expect(wrapper.find(select("tool-detail-error")).exists()).toBe(false);
  });

  it("collapses a large output and expands it from the same step", async () => {
    const wrapper = mountStep(toolStep(), { locale: "zh" });
    const content = wrapper.get(".tool-step-content");
    expect(content.classes()).toContain("is-output-collapsible");
    expect(wrapper.get(select("tool-output-toggle")).text()).toBe("展开完整输出");
    await wrapper.get(select("tool-output-toggle")).trigger("click");
    expect(wrapper.get(select("tool-output-toggle")).attributes("aria-expanded")).toBe("true");
    expect(content.classes()).toContain("is-output-expanded");
    expect(wrapper.get(select("tool-output-toggle")).text()).toBe("收起输出");
    const stepSource = source("ToolStepDetail.vue");
    expect(stepSource).toContain("max-height 220ms");
    expect(stepSource).toContain("overflow-wrap: anywhere");
    expect(stepSource).toContain("prefers-reduced-motion: reduce");
  });

  it("keeps error output in the dedicated error section", () => {
    const wrapper = mountStep(toolStep({ status: "error", error: "Command exited with code 1" }));
    expect(wrapper.get(select("tool-step-error")).text()).toContain("Command exited with code 1");
    expect(wrapper.find(select("tool-detail-error")).exists()).toBe(false);
    expect(wrapper.get(select("tool-step-status-error")).text()).toBe("Failed");
  });

  it("copies input and output through the existing copy affordance", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    const wrapper = mountStep(toolStep());
    await wrapper.get(select("tool-copy-input")).trigger("click");
    await flushPromises();
    expect(writeText).toHaveBeenCalled();
    expect(wrapper.get(select("tool-copy-feedback")).text()).toBe("Copied");
  });

  it("falls back to execCommand when the clipboard API rejects", async () => {
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText: vi.fn().mockRejectedValue(new Error("denied")) },
      configurable: true,
    });
    const execCommand = vi.fn(() => true);
    Object.defineProperty(document, "execCommand", { value: execCommand, configurable: true });
    const wrapper = mountStep(toolStep());
    await wrapper.get(select("tool-copy-output")).trigger("click");
    await flushPromises();
    expect(execCommand).toHaveBeenCalledWith("copy");
    expect(wrapper.get(select("tool-copy-feedback")).text()).toBe("Copied");
    wrapper.unmount();
  });
});
