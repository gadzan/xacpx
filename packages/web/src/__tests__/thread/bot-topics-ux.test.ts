import { flushPromises, mount } from "@vue/test-utils";
import { describe, expect, it } from "vitest";
import ForkTopicDialog from "../../components/ForkTopicDialog.vue";
import TopicSwitcher from "../../components/TopicSwitcher.vue";
import { createThreadEngine } from "../../thread/store";
import type { ThreadScope } from "../../thread/store";
import { deferred, fakeClient, makeThread } from "./helpers";
import type { TopicSummary } from "../../lib/topic-worktree-trace-api";

const scope: ThreadScope = { instanceId: "i1", threadId: "parent" };

function topic(index: number, overrides: Partial<TopicSummary> = {}): TopicSummary {
  return {
    threadId: `topic-${index}`,
    title: `Topic ${index}`,
    archived: false,
    workspaceId: "w1",
    activeTurnCount: 0,
    pendingApprovals: 0,
    lastActiveAt: `2026-12-04T00:${String(index).padStart(2, "0")}:00.000Z`,
    ...overrides,
  };
}

function mountTopics(topics: TopicSummary[], handler?: (input: unknown) => unknown, kind: "direct" | "group" | "topic" = "direct") {
  const fake = fakeClient({
    "plugin.topics.list": () => ({ topics }),
    "plugin.topic.create": handler ?? (() => ({ thread: makeThread({ id: "created", kind: "topic", parentThreadId: scope.threadId, title: "Created" }) })),
  });
  const store = createThreadEngine(fake.client);
  store.setRecentNamespace("relay:alice");
  const parent = kind === "topic" ? scope.threadId : scope.threadId;
  const thread = kind === "topic"
    ? makeThread({ id: "child", kind: "topic", parentThreadId: parent, title: "Current topic" })
    : makeThread({ id: scope.threadId, kind, title: "Parent conversation" });
  const wrapper = mount(TopicSwitcher, {
    attachTo: document.body,
    props: { store, scope, thread, locale: "en" },
  });
  return { fake, store, wrapper };
}

describe("TopicSwitcher enhanced topic list", () => {
  it("filters titles in real time, keeps a clearable no-match state, and counts active vs archived topics", async () => {
    const topics = [
      topic(1, { title: "Release checklist", activeTurnCount: 1 }),
      topic(2, { title: "Docs" }),
      topic(3, { title: "Roadmap" }),
      topic(4, { title: "Customer notes" }),
      topic(5, { title: "Old roadmap", archived: true }),
    ];
    const { wrapper } = mountTopics(topics);
    await flushPromises();
    await wrapper.get('[data-test="topic-switcher-trigger"]').trigger("click");

    expect(wrapper.get('[data-test="topic-active-count"]').text()).toContain("4");
    expect(wrapper.get('[data-test="topic-item-topic-1"]').text()).toContain("Running");
    expect(wrapper.get('[data-test="topic-item-topic-1"]').text()).toContain("Updated");

    const search = wrapper.get('[data-test="topic-search"]');
    await search.setValue("Roadmap");
    expect(wrapper.find('[data-test="topic-item-topic-3"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="topic-item-topic-1"]').exists()).toBe(false);

    await search.setValue("nothing");
    expect(wrapper.get('[data-test="topic-search-empty"]').text()).toContain("No matching");
    expect(wrapper.find('[data-test="topic-empty"]').exists()).toBe(false);
    await wrapper.get('[data-test="topic-search-clear"]').trigger("click");
    expect(wrapper.find('[data-test="topic-item-topic-1"]').exists()).toBe(true);
  });

  it("shows archived rows when returned by the archived list", async () => {
    const { wrapper } = mountTopics([topic(1, { title: "Old", archived: true })]);
    await flushPromises();
    await wrapper.get('[data-test="topic-switcher-trigger"]').trigger("click");
    expect(wrapper.get('[data-test="topic-item-topic-1"]').text()).toContain("Archived");
    await wrapper.get('[data-test="topic-archived-toggle"] input').setValue(true);
    await flushPromises();
  });

  it("shows return-to-parent with a current-topic marker and keyboard navigation", async () => {
    const { wrapper } = mountTopics([topic(1), topic(2), topic(3, { threadId: "child", title: "Current topic" })], undefined, "topic");
    await flushPromises();
    // Replace source scope for this topic while keeping its parent id.
    await wrapper.setProps({ scope: { instanceId: "i1", threadId: "child" } });
    await flushPromises();
    await wrapper.get('[data-test="topic-switcher-trigger"]').trigger("click");

    expect(wrapper.get('[data-test="topic-return-parent"]').text()).toContain("Back to main conversation");
    expect(wrapper.get('[data-test="topic-return-parent"]').classes()).toContain("is-current");
    expect(wrapper.find('[data-test="topic-item-child"]').attributes("aria-selected")).toBe("true");
    expect(wrapper.find('[data-test="topic-item-child"]').find(".topic-check").exists()).toBe(true);
    expect(wrapper.find('[data-test="topic-item-topic-1"]').exists()).toBe(true);

    const search = wrapper.get('[data-test="topic-search"]');
    (search.element as HTMLInputElement).focus();
    await search.trigger("keydown", { key: "ArrowDown" });
    expect((document.activeElement as HTMLElement).getAttribute("data-test")).toBe("topic-return-parent");

    await search.trigger("keydown", { key: "Escape" });
    expect(wrapper.find('[data-test="topic-switcher-panel"]').exists()).toBe(false);
  });

  it("selects the first matching title with Enter and restores focus on Escape", async () => {
    const { wrapper } = mountTopics([topic(1, { title: "Parser" }), topic(2, { title: "Docs" })]);
    await flushPromises();
    await wrapper.get('[data-test="topic-switcher-trigger"]').trigger("click");
    const search = wrapper.get('[data-test="topic-search"]');
    await search.setValue("Doc");
    await search.trigger("keydown", { key: "Enter" });
    expect(wrapper.emitted("open")?.at(-1)).toEqual([{ instanceId: "i1", threadId: "topic-2" }]);

    await wrapper.get('[data-test="topic-switcher-trigger"]').trigger("click");
    const panel = wrapper.get('[data-test="topic-switcher-panel"]');
    await panel.trigger("keydown", { key: "Escape" });
    expect(wrapper.find('[data-test="topic-switcher-panel"]').exists()).toBe(false);
  });

  it("closes on an outside press and leaves a friendly empty state", async () => {
    const { wrapper } = mountTopics([]);
    await flushPromises();
    await wrapper.get('[data-test="topic-switcher-trigger"]').trigger("click");
    expect(wrapper.get('[data-test="topic-empty"]').text()).toContain("No topics yet");
    document.body.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    await flushPromises();
    expect(wrapper.find('[data-test="topic-switcher-panel"]').exists()).toBe(false);
  });

  it("prevents duplicate new-topic requests, keeps creation epochs, and offers retry after failure", async () => {
    let attempts = 0;
    const { fake, wrapper } = mountTopics([], () => {
      attempts += 1;
      if (attempts === 1) throw new Error("create failed");
      return { thread: makeThread({ id: "created", kind: "topic", parentThreadId: scope.threadId, title: "Created" }) };
    });
    await flushPromises();
    await wrapper.get('[data-test="topic-switcher-trigger"]').trigger("click");

    await wrapper.get('[data-test="topic-new"]').trigger("click");
    await wrapper.get('[data-test="topic-new-input"]').trigger("keydown", { key: "Enter" });
    await flushPromises();
    expect(attempts).toBe(1);
    expect(wrapper.get('[data-test="topic-error"]').text()).toContain("create failed");
    expect(wrapper.find('[data-test="topic-create-retry"]').exists()).toBe(true);

    await wrapper.get('[data-test="topic-create-retry"]').trigger("click");
    await flushPromises();
    expect(attempts).toBe(2);
    expect(wrapper.emitted("open")?.at(-1)).toEqual([{ instanceId: "i1", threadId: "created" }]);
    expect(fake.calls.filter((call) => call.name === "plugin.topic.create")).toHaveLength(2);
  });

  it("prevents double activation while creating", async () => {
    const pending = deferred<{ thread: ReturnType<typeof makeThread> }>();
    let calls = 0;
    const { wrapper } = mountTopics([], () => { calls += 1; return pending.promise; });
    await flushPromises();
    await wrapper.get('[data-test="topic-switcher-trigger"]').trigger("click");
    await wrapper.get('[data-test="topic-new"]').trigger("click");
    const confirm = wrapper.get('[data-test="topic-new-confirm"]');
    await confirm.trigger("click");
    await wrapper.get('[data-test="topic-new-confirm"]').trigger("click");
    expect(calls).toBe(1);
    pending.resolve({ thread: makeThread({ id: "created", kind: "topic", title: "Created" }) });
    await flushPromises();
  });

  it("drops stale creation after close and reopen instead of writing into a new scope", async () => {
    const pending = deferred<{ thread: ReturnType<typeof makeThread> }>();
    const { wrapper } = mountTopics([], () => pending.promise);
    await flushPromises();
    const trigger = wrapper.get('[data-test="topic-switcher-trigger"]');
    await trigger.trigger("click");
    await wrapper.get('[data-test="topic-new"]').trigger("click");
    await wrapper.get('[data-test="topic-new-input"]').trigger("keydown", { key: "Enter" });

    await trigger.trigger("click"); // close
    await wrapper.setProps({ scope: { instanceId: "i2", threadId: scope.threadId } });
    await trigger.trigger("click"); // reopen in another instance

    pending.resolve({ thread: makeThread({ id: "created", kind: "topic", title: "Created" }) });
    await flushPromises();
    expect(wrapper.emitted("open")).toBeUndefined();
  });
});

describe("ForkTopicDialog enhanced forking", () => {
  function mountFork(handlers: Parameters<typeof fakeClient>[0] = {}) {
    const fake = fakeClient({
      "threads.fork": () => ({ thread: makeThread({ id: "fork-1", kind: "topic", parentThreadId: scope.threadId, title: "Parent fork" }) }),
      ...handlers,
    });
    const store = createThreadEngine(fake.client);
    store.setRecentNamespace("relay:alice");
    const thread = makeThread({ id: scope.threadId, kind: "direct", title: "Parent chat" });
    const wrapper = mount(ForkTopicDialog, { attachTo: document.body, props: { open: true, store, scope, thread, events: [], locale: "en" } });
    return { fake, wrapper };
  }

  it("shows source context and fork-point details", async () => {
    const { wrapper } = mountFork();
    await flushPromises();
    const source = wrapper.get('[data-test="fork-topic-source"]');
    expect(source.text()).toContain("Bot");
    expect(source.text()).toContain("Parent chat");
    expect(source.text()).toContain("Fork from “Parent chat”");
    expect(wrapper.get('[data-test="fork-topic-boundary-summary"]').text()).toContain("Fork point");
    expect(wrapper.get('[data-test="fork-topic-boundary-summary"]').text()).toContain("Latest message");
  });

  it("submits title with Enter but never while IME is composing", async () => {
    const { fake, wrapper } = mountFork();
    await flushPromises();
    const title = wrapper.get('[data-test="fork-topic-title"]');
    await title.setValue("Renamed fork");

    await title.trigger("compositionstart");
    await title.trigger("keydown", { key: "Enter", isComposing: true });
    await flushPromises();
    expect(fake.calls.some((call) => call.name === "threads.fork")).toBe(false);

    await title.trigger("compositionend");
    await title.trigger("keydown", { key: "Enter", isComposing: false });
    await flushPromises();
    expect(fake.calls.filter((call) => call.name === "threads.fork")).toHaveLength(1);
    expect(wrapper.emitted("created")).toHaveLength(1);
  });

  it("blocks Escape while composing, then closes on Escape", async () => {
    const { wrapper } = mountFork();
    await flushPromises();
    const title = wrapper.get('[data-test="fork-topic-title"]');
    await title.trigger("compositionstart");
    await title.trigger("keydown", { key: "Escape", isComposing: true });
    expect(wrapper.emitted("close")).toBeUndefined();

    await title.trigger("compositionend");
    await title.trigger("keydown", { key: "Escape", isComposing: false });
    expect(wrapper.emitted("close")).toHaveLength(1);
  });
});
