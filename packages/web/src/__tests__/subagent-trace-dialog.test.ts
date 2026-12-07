import { flushPromises, mount } from "@vue/test-utils";
import { describe, expect, it } from "vitest";
import SubagentTraceDialog from "../components/SubagentTraceDialog.vue";
import { createThreadEngine } from "../thread/store";
import { deferred, fakeClient, makeThread } from "./thread/helpers";

const scope = { instanceId: "i1", threadId: "t1" };

function mountSubagents(handlers: Parameters<typeof fakeClient>[0], turnId: string | null = "turn-1") {
  const fake = fakeClient(handlers);
  const store = createThreadEngine(fake.client);
  store.setRecentNamespace("relay:alice");
  const wrapper = mount(SubagentTraceDialog, {
    props: {
      open: true,
      store,
      scope,
      thread: makeThread({ id: "t1", kind: "group" }),
      turnId,
      locale: "en",
    },
  });
  return { fake, store, wrapper };
}

describe("SubagentTraceDialog", () => {
  it("orders nested subagents and opens a dispatched session", async () => {
    const { fake, wrapper } = mountSubagents({
      "plugin.trace.subagents": () => ({
        subagents: [
          { toolCallId: "child", parentToolCallId: "root", title: "Child", status: "running", depth: 2, steps: [] },
          { toolCallId: "root", title: "Root", status: "done", depth: 1, steps: [] },
        ],
        sessions: [
          { threadId: "child-1", title: "Spawned review", status: "active", updatedAt: "2026-12-04T00:00:00.000Z" },
        ],
      }),
    });
    await flushPromises();

    expect(fake.calls[0]).toMatchObject({
      name: "plugin.trace.subagents",
      input: { instanceId: "i1", threadId: "t1", turnId: "turn-1" },
      routing: { instanceId: "i1" },
    });
    const cards = wrapper.findAll("[data-test='subagent-step-card']");
    expect(cards).toHaveLength(2);
    expect(cards[0]?.text()).toContain("Root");
    expect(cards[1]?.text()).toContain("Child");

    await wrapper.get("[data-test='dispatched-session-open']").trigger("click");
    expect(wrapper.emitted("openScope")?.at(-1)).toEqual([{ instanceId: "i1", threadId: "child-1" }]);
  });

  it("shows empty states and skips the turn filter when none is given", async () => {
    const { fake, wrapper } = mountSubagents({
      "plugin.trace.subagents": () => ({ subagents: [], sessions: [] }),
    }, null);
    await flushPromises();

    expect(fake.calls[0]?.input).toEqual({ instanceId: "i1", threadId: "t1" });
    expect(wrapper.find("[data-test='subagent-empty']").exists()).toBe(true);
    expect(wrapper.find("[data-test='dispatched-empty']").exists()).toBe(true);
  });

  it("degrades when the trace plugin is unavailable", async () => {
    const { wrapper } = mountSubagents({
      "plugin.trace.subagents": () => {
        throw Object.assign(new Error("missing"), { code: "METHOD_NOT_FOUND" });
      },
    });
    await flushPromises();
    expect(wrapper.find("[data-test='subagent-unavailable']").exists()).toBe(true);
    expect(wrapper.find("[data-test='subagent-tree']").exists()).toBe(false);
  });

  it("drops a response that resolves after the account changed", async () => {
    const pending = deferred<{ subagents: unknown[]; sessions: unknown[] }>();
    let calls = 0;
    const { store, wrapper } = mountSubagents({
      "plugin.trace.subagents": () => {
        calls += 1;
        if (calls === 1) return pending.promise;
        throw Object.assign(new Error("missing"), { code: "METHOD_NOT_FOUND" });
      },
    });
    await flushPromises();

    store.setRecentNamespace("relay:bob");
    await flushPromises();
    pending.resolve({
      subagents: [{ toolCallId: "late", title: "Late", status: "done", depth: 1, steps: [] }],
      sessions: [],
    });
    await flushPromises();

    expect(wrapper.find("[data-test='subagent-step-card']").exists()).toBe(false);
  });

  it("clears and reloads when the dialog reopens", async () => {
    let calls = 0;
    const { wrapper } = mountSubagents({
      "plugin.trace.subagents": () => {
        calls += 1;
        return {
          subagents: [{ toolCallId: `s${calls}`, title: `Run ${calls}`, status: "done", depth: 1, steps: [] }],
          sessions: [],
        };
      },
    });
    await flushPromises();
    expect(wrapper.text()).toContain("Run 1");

    await wrapper.setProps({ open: false });
    await wrapper.setProps({ open: true });
    await flushPromises();

    expect(wrapper.text()).toContain("Run 2");
    expect(calls).toBe(2);
  });
});
