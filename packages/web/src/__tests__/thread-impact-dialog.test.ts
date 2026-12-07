import { flushPromises, mount } from "@vue/test-utils";
import { describe, expect, it } from "vitest";
import ThreadImpactDialog from "../components/ThreadImpactDialog.vue";
import { createThreadEngine } from "../thread/store";
import { deferred, fakeClient, makeThread } from "./thread/helpers";

const scope = { instanceId: "i1", threadId: "topic-1" };

function mountImpact(
  handlers: Parameters<typeof fakeClient>[0],
  action: "clear" | "delete" = "delete",
  thread = makeThread({ id: "topic-1", kind: "topic", parentThreadId: "parent" }),
) {
  const fake = fakeClient(handlers);
  const store = createThreadEngine(fake.client);
  store.setRecentNamespace("relay:alice");
  const wrapper = mount(ThreadImpactDialog, {
    props: { open: true, store, scope, thread, action, locale: "en" },
  });
  return { fake, store, wrapper };
}

const impact = {
  activeTurnCount: 2,
  eventCount: 12,
  messageCount: 6,
  childTopicCount: 1,
  attachmentCount: 3,
  worktree: { bound: true, path: "/repo/wt", exists: false, workspaceKind: "git" },
};

describe("ThreadImpactDialog", () => {
  it("shows the delete preflight and deletes the topic through the plugin", async () => {
    const { fake, wrapper } = mountImpact({
      "plugin.topics.impact": () => impact,
      "plugin.topics.delete": () => ({ deleted: true, cancelledTurns: 2 }),
    });
    await flushPromises();

    expect(wrapper.get("[data-test='impact-active-turns']").text()).toBe("2");
    expect(wrapper.get("[data-test='impact-messages']").text()).toBe("6");
    expect(wrapper.get("[data-test='impact-worktree']").text()).toContain("/repo/wt");

    await wrapper.get("[data-test='impact-confirm']").trigger("click");
    await flushPromises();

    expect(fake.calls.map((call) => call.name)).toEqual(["plugin.topics.impact", "plugin.topics.delete"]);
    expect(fake.calls[1]).toMatchObject({
      input: { instanceId: "i1", threadId: "topic-1" },
      routing: { instanceId: "i1" },
    });
    expect(wrapper.emitted("deleted")?.at(-1)).toEqual([{ scope, cancelledTurns: 2 }]);
    expect(wrapper.emitted("close")).toHaveLength(1);
  });

  it("clears through the shared clear seam and reports it", async () => {
    const { fake, wrapper } = mountImpact({
      "plugin.topics.impact": () => impact,
      "threads.update": () => ({ thread: makeThread({ id: "topic-1", kind: "topic", clearEpoch: 1 }) }),
    }, "clear");
    await flushPromises();

    expect(wrapper.text()).toContain("Clear");
    await wrapper.get("[data-test='impact-confirm']").trigger("click");
    await flushPromises();

    expect(fake.calls.at(-1)).toMatchObject({
      name: "threads.update",
      input: { instanceId: "i1", threadId: "topic-1", settings: { clear: true } },
    });
    expect(wrapper.emitted("cleared")?.at(-1)).toEqual([scope]);
  });

  it("falls back to a plain delete confirmation when impact is unavailable", async () => {
    const { fake, wrapper } = mountImpact({
      "threads.delete": () => ({}),
    }, "delete", makeThread({ id: "session-1", kind: "session" }));
    await flushPromises();

    expect(wrapper.find("[data-test='impact-unavailable']").exists()).toBe(true);
    await wrapper.get("[data-test='impact-confirm']").trigger("click");
    await flushPromises();

    expect(fake.calls.map((call) => call.name)).toEqual(["threads.delete"]);
    expect(fake.calls[0]?.input).toMatchObject({ threadId: "topic-1", mode: "delete" });
    expect(wrapper.emitted("deleted")).toHaveLength(1);
  });

  it("ignores a confirmation that finishes after the account changed", async () => {
    const pending = deferred<Record<string, never>>();
    const { store, wrapper } = mountImpact({
      "plugin.topics.impact": () => impact,
      "plugin.topics.delete": () => pending.promise,
    });
    await flushPromises();

    await wrapper.get("[data-test='impact-confirm']").trigger("click");
    await flushPromises();
    store.setRecentNamespace("relay:bob");
    pending.resolve({});
    await flushPromises();

    expect(wrapper.emitted("deleted")).toBeUndefined();
  });
});
