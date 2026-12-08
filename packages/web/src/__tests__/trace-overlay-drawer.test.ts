import { flushPromises, mount } from "@vue/test-utils";
import { describe, expect, it, vi } from "vitest";
import type { RealtimeEvent } from "@ganglion/xacpx-relay-protocol";
import TraceOverlayDrawer from "../components/TraceOverlayDrawer.vue";
import { createThreadEngine } from "../thread/store";
import { fakeClient, makeInteraction, makeThread, makeTurn } from "./thread/helpers";

const scope = { instanceId: "i1", threadId: "t1" };

function detail(overrides: Record<string, unknown> = {}) {
  return {
    detail: {
      turn: {
        id: "turn-1",
        threadId: "t1",
        status: "running",
        createdAt: "2026-12-04T00:00:00.000Z",
        updatedAt: "2026-12-04T00:00:01.000Z",
        durationMs: 1200,
      },
      members: [
        {
          workItemId: "w1",
          memberId: "m1",
          name: "Reviewer",
          role: "member",
          round: 2,
          status: "running",
          durationMs: 800,
          attempts: [],
        },
      ],
      toolSteps: [
        { toolCallId: "tool-1", title: "Read", toolName: "read", kind: "read", status: "completed", summary: "src/a.ts" },
      ],
      pendingInteractions: [{ id: "int-1", kind: "permission", prompt: "Allow write?", createdAt: "2026-12-04T00:00:00.000Z" }],
      usage: { inputTokens: 21, outputTokens: 8 },
      ...overrides,
    },
  };
}

function mountDrawer(handlers: Parameters<typeof fakeClient>[0], thread = makeThread({ id: "t1", kind: "session" }), turnId: string | null = "turn-1") {
  const fake = fakeClient(handlers);
  const store = createThreadEngine(fake.client);
  store.setRecentNamespace("relay:alice");
  const wrapper = mount(TraceOverlayDrawer, {
    props: { open: true, store, scope, thread, turnId, locale: "en" },
    attachTo: document.body,
  });
  return { fake, store, wrapper };
}

function query<T extends Element = HTMLElement>(selector: string): T | null {
  return document.body.querySelector<T>(selector);
}

function threadEvent(seq: number, kind: "trace" | "lifecycle"): RealtimeEvent {
  return {
    type: "thread.event",
    instanceId: "i1",
    threadId: "t1",
    seq,
    event: {
      id: `event-${seq}`,
      threadId: "t1",
      seq,
      kind,
      turnId: "turn-1",
      payload: kind === "trace"
        ? { stream: { type: "prompt.segment", text: "working" } }
        : { action: "turn.started" },
      createdAt: "2026-12-04T00:00:00.000Z",
    },
  };
}

describe("TraceOverlayDrawer", () => {
  it("renders a conversation run with members, usage, tools and pending interactions", async () => {
    const { fake, wrapper } = mountDrawer({
      "plugin.trace.runDetail": () => detail(),
    });
    await flushPromises();

    expect(query("[data-test='trace-overlay-drawer']")).not.toBeNull();
    expect(query("[data-test='conversation-run-detail']")).not.toBeNull();
    expect(query("[data-test='run-members']")?.textContent).toContain("Reviewer");
    expect(query("[data-test='run-usage']")?.textContent).toContain("21");
    expect(query("[data-test='run-pending']")?.textContent).toContain("Allow write?");
    expect(fake.calls[0]).toMatchObject({
      name: "plugin.trace.runDetail",
      input: { instanceId: "i1", threadId: "t1", turnId: "turn-1" },
      routing: { instanceId: "i1" },
    });

    query<HTMLButtonElement>("[data-test='run-fork']")?.click();
    expect(wrapper.emitted("fork")?.at(-1)).toEqual(["turn-1"]);
    query<HTMLButtonElement>("[data-test='trace-subagents-open']")?.click();
    expect(wrapper.emitted("subagents")?.at(-1)).toEqual(["turn-1"]);
  });

  it("stops a running turn and reloads the detail", async () => {
    const { fake } = mountDrawer({
      "plugin.trace.runDetail": () => detail(),
      "turns.cancel": () => ({ turn: makeTurn("t1", { id: "turn-1", state: "terminal" }) }),
    });
    await flushPromises();

    query<HTMLButtonElement>("[data-test='run-stop']")?.click();
    await flushPromises();

    expect(fake.calls.some((call) => call.name === "turns.cancel")).toBe(true);
    expect(fake.calls.filter((call) => call.name === "plugin.trace.runDetail").length).toBeGreaterThanOrEqual(2);
  });

  it("answers a pending permission through the shared interaction seam", async () => {
    const { fake } = mountDrawer({
      "plugin.trace.runDetail": () => detail(),
      "interactions.respond": () => ({
        interaction: makeInteraction("t1", { id: "int-1", status: "answered" }),
      }),
    });
    await flushPromises();

    query<HTMLButtonElement>("[data-test='run-approve-int-1']")?.click();
    await flushPromises();

    expect(fake.calls.at(-2)).toMatchObject({
      name: "interactions.respond",
      input: { instanceId: "i1", interactionId: "int-1", answer: "allow_once" },
    });
  });

  it("renders group rounds and member counts", async () => {
    mountDrawer(
      {
        "plugin.trace.runDetail": () => detail({
          rounds: { roundtable: true, rounds: 3, currentRound: 2, state: "running" },
        }),
      },
      makeThread({ id: "t1", kind: "group" }),
    );
    await flushPromises();

    expect(query("[data-test='group-run-detail-content']")).not.toBeNull();
    expect(query("[data-test='group-run-rounds']")?.textContent).toContain("2 / 3");
    expect(query("[data-test='group-run-rounds']")?.textContent).toContain("Reviewer".length ? "1" : "");
  });

  it("resolves the latest run and degrades when trace is unavailable", async () => {
    const fake = fakeClient({
      "turns.runs.list": () => ({
        items: [makeTurn("t1", { id: "turn-live", state: "running" })],
        hasMore: false,
      }),
      "plugin.trace.runDetail": () => detail({ turn: { id: "turn-live", threadId: "t1", status: "running" } }),
    });
    const store = createThreadEngine(fake.client);
    store.setRecentNamespace("relay:alice");
    mount(TraceOverlayDrawer, {
      props: { open: true, store, scope, thread: makeThread({ id: "t1" }), turnId: null, locale: "en" },
      attachTo: document.body,
    });
    await flushPromises();

    expect(fake.calls[0]?.name).toBe("turns.runs.list");
    expect(fake.calls.at(-1)?.input).toMatchObject({ turnId: "turn-live" });
  });

  it("shows the unavailable note when the trace plugin is off", async () => {
    mountDrawer({
      "plugin.trace.runDetail": () => {
        throw Object.assign(new Error("missing"), { code: "METHOD_NOT_FOUND" });
      },
    });
    await flushPromises();
    expect(query("[data-test='trace-unavailable']")).not.toBeNull();
  });

  it("drops a detail that resolves after the account changed", async () => {
    let resolve!: (value: unknown) => void;
    const pending = new Promise((res) => { resolve = res; });
    let calls = 0;
    const { store } = mountDrawer({
      "plugin.trace.runDetail": () => {
        calls += 1;
        if (calls === 1) return pending;
        throw Object.assign(new Error("missing"), { code: "METHOD_NOT_FOUND" });
      },
    });
    await flushPromises();

    store.setRecentNamespace("relay:bob");
    await flushPromises();
    resolve(detail());
    await flushPromises();
    expect(query("[data-test='conversation-run-detail']")).toBeNull();
  });

  it("uses the shared mobile breakpoint at narrow and split-pane widths", async () => {
    const originalWidth = window.innerWidth;
    try {
      Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: 750 });
      window.dispatchEvent(new Event("resize"));
      mountDrawer({ "plugin.trace.runDetail": () => detail() });
      await flushPromises();

      const panel = query("[data-test='trace-overlay-drawer']");
      expect(panel).not.toBeNull();
      expect(panel?.classList.contains("is-desktop")).toBe(false);
      expect(query("[data-test='sheet-backdrop']")).not.toBeNull();
    } finally {
      Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: originalWidth });
      window.dispatchEvent(new Event("resize"));
    }
  });

  it("clears stale state and reloads runs whenever reopening", async () => {
    const { fake, wrapper } = mountDrawer({
      "turns.runs.list": () => ({ items: [makeTurn("t1", { id: "turn-1", state: "terminal" })], hasMore: false }),
      "plugin.trace.runDetail": () => detail(),
    }, makeThread({ id: "t1", kind: "session" }), null);
    await flushPromises();
    expect(query("[data-test='conversation-run-detail']")).not.toBeNull();
    const runsBefore = fake.calls.filter((call) => call.name === "turns.runs.list").length;

    await wrapper.setProps({ open: false });
    await flushPromises();
    expect(query("[data-test='trace-overlay-drawer']")).toBeNull();
    await wrapper.setProps({ open: true });
    await flushPromises();

    expect(fake.calls.filter((call) => call.name === "turns.runs.list").length).toBe(runsBefore + 1);
    expect(query("[data-test='conversation-run-detail']")).not.toBeNull();
  });

  it("re-resolves the latest run when a specific turn selection is cleared while open", async () => {
    const { fake, wrapper } = mountDrawer({
      "turns.runs.list": () => ({ items: [makeTurn("t1", { id: "turn-latest", state: "terminal" })], hasMore: false }),
      "plugin.trace.runDetail": () => detail(),
    });
    await flushPromises();
    expect(fake.calls.some((call) => call.name === "turns.runs.list")).toBe(false);

    await wrapper.setProps({ turnId: null });
    await flushPromises();

    expect(fake.calls.filter((call) => call.name === "turns.runs.list")).toHaveLength(1);
    expect(fake.calls.at(-1)?.input).toMatchObject({ turnId: "turn-latest" });
  });

  it("uses a newly supplied turn id when reopening and receives live thread updates", async () => {
    const { fake, wrapper } = mountDrawer({ "plugin.trace.runDetail": () => detail() });
    await flushPromises();

    await wrapper.setProps({ open: false });
    await flushPromises();
    await wrapper.setProps({ open: true, turnId: "turn-2" });
    await flushPromises();
    expect(fake.calls.at(-1)?.input).toMatchObject({ turnId: "turn-2" });

    const before = fake.calls.filter((call) => call.name === "plugin.trace.runDetail").length;
    fake.emit({
      type: "thread.event",
      instanceId: "i1",
      threadId: "t1",
      seq: 1,
      event: {
        id: "event-1",
        threadId: "t1",
        seq: 1,
        kind: "trace",
        turnId: "turn-2",
        payload: { stream: { type: "prompt.segment", text: "working" } },
        createdAt: "2026-12-04T00:00:00.000Z",
      },
    });
    await flushPromises();
    expect(fake.calls.filter((call) => call.name === "plugin.trace.runDetail").length).toBeGreaterThan(before);
  });

  it("coalesces a streaming trace burst into one leading and one trailing reload", async () => {
    vi.useFakeTimers();
    const { fake, wrapper } = mountDrawer({ "plugin.trace.runDetail": () => detail() });
    try {
      await vi.advanceTimersByTimeAsync(0);
      const before = fake.calls.filter((call) => call.name === "plugin.trace.runDetail").length;

      for (let seq = 1; seq <= 12; seq += 1) fake.emit(threadEvent(seq, "trace"));
      await vi.advanceTimersByTimeAsync(0);
      expect(fake.calls.filter((call) => call.name === "plugin.trace.runDetail").length).toBe(before + 1);

      await vi.advanceTimersByTimeAsync(249);
      await vi.advanceTimersByTimeAsync(0);
      expect(fake.calls.filter((call) => call.name === "plugin.trace.runDetail").length).toBe(before + 1);

      await vi.advanceTimersByTimeAsync(1);
      await vi.advanceTimersByTimeAsync(0);
      expect(fake.calls.filter((call) => call.name === "plugin.trace.runDetail").length).toBe(before + 2);
    } finally {
      wrapper.unmount();
      vi.useRealTimers();
    }
  });

  it("refreshes lifecycle events immediately", async () => {
    const { fake, wrapper } = mountDrawer({ "plugin.trace.runDetail": () => detail() });
    await flushPromises();
    const before = fake.calls.filter((call) => call.name === "plugin.trace.runDetail").length;

    fake.emit(threadEvent(1, "lifecycle"));
    await flushPromises();

    expect(fake.calls.filter((call) => call.name === "plugin.trace.runDetail").length).toBe(before + 1);
    wrapper.unmount();
  });

  it("drops a pending trailing reload when the drawer closes", async () => {
    vi.useFakeTimers();
    const { fake, wrapper } = mountDrawer({ "plugin.trace.runDetail": () => detail() });
    try {
      await vi.advanceTimersByTimeAsync(0);
      fake.emit(threadEvent(1, "trace"));
      fake.emit(threadEvent(2, "trace"));
      await vi.advanceTimersByTimeAsync(0);
      const leading = fake.calls.filter((call) => call.name === "plugin.trace.runDetail").length;

      await wrapper.setProps({ open: false });
      await wrapper.setProps({ open: true });
      await vi.advanceTimersByTimeAsync(0);
      const reopened = fake.calls.filter((call) => call.name === "plugin.trace.runDetail").length;

      await vi.advanceTimersByTimeAsync(250);
      expect(fake.calls.filter((call) => call.name === "plugin.trace.runDetail").length).toBe(reopened);
      expect(reopened).toBeGreaterThan(leading);
    } finally {
      wrapper.unmount();
      vi.useRealTimers();
    }
  });
});
