import { flushPromises, mount } from "@vue/test-utils";
import { describe, expect, it } from "vitest";
import TopicSwitcher from "../components/TopicSwitcher.vue";
import { createThreadEngine } from "../thread/store";
import { deferred, fakeClient, makeThread } from "./thread/helpers";

const scope = { instanceId: "i1", threadId: "parent" };

function mountSwitcher(handlers: Parameters<typeof fakeClient>[0], thread = makeThread({ id: "parent", kind: "direct", title: "Parent" })) {
  const fake = fakeClient(handlers);
  const store = createThreadEngine(fake.client);
  store.setRecentNamespace("relay:alice");
  const wrapper = mount(TopicSwitcher, {
    props: { store, scope, thread, locale: "en" },
  });
  return { fake, store, wrapper };
}

describe("TopicSwitcher", () => {
  it("lists topics, opens one, and creates a new topic", async () => {
    const { fake, wrapper } = mountSwitcher({
      "plugin.topics.list": () => ({
        topics: [
          { threadId: "topic-1", title: "Parser", activeTurnCount: 1, pendingApprovals: 0 },
          { threadId: "topic-2", title: "Docs", archived: true },
        ],
      }),
      "plugin.topic.create": () => ({ thread: makeThread({ id: "topic-3", kind: "topic", parentThreadId: "parent" }) }),
    });
    await flushPromises();

    expect(wrapper.get("[data-test='topic-switcher-trigger']").text()).toContain("Topics");
    expect(fake.calls[0]).toMatchObject({
      name: "plugin.topics.list",
      input: { parentThreadId: "parent" },
      routing: { instanceId: "i1" },
    });

    await wrapper.get("[data-test='topic-switcher-trigger']").trigger("click");
    expect(wrapper.find("[data-test='topic-switcher-panel']").exists()).toBe(true);
    expect(wrapper.get("[data-test='topic-item-topic-1']").text()).toContain("Parser");
    expect(wrapper.get("[data-test='topic-item-topic-2']").text()).toContain("Docs");

    await wrapper.get("[data-test='topic-item-topic-1']").trigger("click");
    expect(wrapper.emitted("open")?.at(-1)).toEqual([{ instanceId: "i1", threadId: "topic-1" }]);

    await wrapper.get("[data-test='topic-switcher-trigger']").trigger("click");
    // TOPIC-008: clicking New expands the inline row; Enter submits untitled.
    await wrapper.get("[data-test='topic-new']").trigger("click");
    await flushPromises();
    expect(wrapper.find("[data-test='topic-new-input']").exists()).toBe(true);
    await wrapper.get("[data-test='topic-new-input']").trigger("keydown", { key: "Enter" });
    await flushPromises();
    const createCalls = fake.calls.filter((call) => call.name === "plugin.topic.create");
    expect(createCalls.at(-1)).toMatchObject({
      name: "plugin.topic.create",
      input: { parentThreadId: "parent" },
    });
    expect("title" in ((createCalls.at(-1)?.input ?? {}) as Record<string, unknown>)).toBe(false);
    expect(wrapper.emitted("open")?.at(-1)).toEqual([{ instanceId: "i1", threadId: "topic-3" }]);
  });

  it("reloads archived topics when the toggle changes", async () => {
    const { fake, wrapper } = mountSwitcher({
      "plugin.topics.list": (input) => ({
        topics: (input as { includeArchived?: boolean }).includeArchived
          ? [{ threadId: "topic-2", title: "Old", archived: true }]
          : [],
      }),
    });
    await flushPromises();

    await wrapper.get("[data-test='topic-switcher-trigger']").trigger("click");
    expect(wrapper.find("[data-test='topic-empty']").exists()).toBe(true);

    await wrapper.get("[data-test='topic-archived-toggle'] input").setValue(true);
    await flushPromises();
    expect(fake.calls.at(-1)).toMatchObject({ input: { includeArchived: true } });
    expect(wrapper.find("[data-test='topic-item-topic-2']").exists()).toBe(true);
  });

  it("degrades when the topic plugin is unavailable", async () => {
    const { wrapper } = mountSwitcher({
      "plugin.topics.list": () => {
        throw Object.assign(new Error("missing"), { code: "METHOD_NOT_FOUND" });
      },
    });
    await flushPromises();

    await wrapper.get("[data-test='topic-switcher-trigger']").trigger("click");
    await flushPromises();
    expect(wrapper.find("[data-test='topic-unavailable']").exists()).toBe(true);
    expect(wrapper.find("[data-test='topic-new']").exists()).toBe(false);
  });

  it("drops a list that resolves after the account changed", async () => {
    const pending = deferred<{ topics: unknown[] }>();
    let calls = 0;
    const { store, wrapper } = mountSwitcher({
      "plugin.topics.list": () => {
        calls += 1;
        if (calls === 1) return pending.promise;
        throw Object.assign(new Error("missing"), { code: "METHOD_NOT_FOUND" });
      },
    });
    await flushPromises();

    store.setRecentNamespace("relay:bob");
    await flushPromises();
    pending.resolve({ topics: [{ threadId: "topic-1", title: "Stale" }] });
    await flushPromises();

    await wrapper.get("[data-test='topic-switcher-trigger']").trigger("click");
    expect(wrapper.find("[data-test='topic-item-topic-1']").exists()).toBe(false);
  });

  it("shows the parent return row for a topic and hides the pill for sessions", async () => {
    const topic = makeThread({ id: "topic-1", kind: "topic", parentThreadId: "parent", title: "Topic" });
    const { wrapper } = mountSwitcher({
      "plugin.topics.list": () => ({ topics: [{ threadId: "topic-1", title: "Topic" }] }),
    }, topic);
    await flushPromises();
    await wrapper.get("[data-test='topic-switcher-trigger']").trigger("click");
    await wrapper.get("[data-test='topic-return-parent']").trigger("click");
    expect(wrapper.emitted("open")?.at(-1)).toEqual([{ instanceId: "i1", threadId: "parent" }]);

    const session = mountSwitcher({ "plugin.topics.list": () => ({ topics: [] }) }, makeThread({ id: "s1", kind: "session" }));
    await flushPromises();
    await session.wrapper.get("[data-test='topic-switcher-trigger']").trigger("click");
    expect(session.wrapper.find("[data-test='topic-empty']").exists()).toBe(true);
  });
});
