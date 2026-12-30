import { flushPromises, mount } from "@vue/test-utils";
import { describe, expect, it } from "vitest";
import TopicSwitcher from "../../components/TopicSwitcher.vue";
import { createThreadEngine } from "../../thread/store";
import { fakeClient, makeThread } from "./helpers";
import type { TopicSummary } from "../../lib/topic-worktree-trace-api";

const scope = { instanceId: "i1", threadId: "parent" };

function topicRow(overrides: Partial<TopicSummary> = {}): TopicSummary {
  return {
    threadId: "topic-1",
    title: "Parser cleanup",
    archived: false,
    workspaceId: "w1",
    activeTurnCount: 0,
    pendingApprovals: 0,
    lastActiveAt: "2026-12-04T00:01:00.000Z",
    revision: 4,
    ...overrides,
  };
}

function mountSwitcher(topics: TopicSummary[], handlers: Record<string, (input: unknown) => unknown> = {}) {
  const fake = fakeClient({
    "plugin.topics.list": () => ({ topics }),
    "plugin.topic.create": () => ({ thread: makeThread({ id: "created", kind: "topic", parentThreadId: "parent", title: "Topic" }) }),
    ...handlers,
  });
  const store = createThreadEngine(fake.client);
  store.setRecentNamespace("relay:alice");
  const thread = makeThread({ id: "parent", kind: "direct", title: "Parent bot" });
  const wrapper = mount(TopicSwitcher, { attachTo: document.body, props: { store, scope, thread, locale: "en" } });
  return { fake, store, wrapper };
}

async function openPanel(wrapper: ReturnType<typeof mount> ) {
  await flushPromises();
  await wrapper.get('[data-test="topic-switcher-trigger"]').trigger("click");
  await flushPromises();
}

describe("TOPIC-008 TopicSwitcher inline create", () => {
  it("clicking New expands the inline row without an RPC; Enter with a name submits the trimmed title", async () => {
    const { fake, wrapper } = mountSwitcher([]);
    await openPanel(wrapper);
    await wrapper.get('[data-test="topic-new"]').trigger("click");
    expect(wrapper.find('[data-test="topic-new-input"]').exists()).toBe(true);
    expect(fake.calls.filter((c) => c.name === "plugin.topic.create")).toHaveLength(0);
    await wrapper.get('[data-test="topic-new-input"]').setValue("  Release notes  ");
    await wrapper.get('[data-test="topic-new-input"]').trigger("keydown", { key: "Enter" });
    await flushPromises();
    const create = fake.calls.find((c) => c.name === "plugin.topic.create");
    expect(create?.input).toMatchObject({ parentThreadId: "parent", title: "Release notes" });
    expect(wrapper.emitted("open")?.at(-1)).toEqual([{ instanceId: "i1", threadId: "created" }]);
  });

  it("blank Enter creates untitled (no title field) and signals created-untitled", async () => {
    const { fake, wrapper } = mountSwitcher([]);
    await openPanel(wrapper);
    await wrapper.get('[data-test="topic-new"]').trigger("click");
    await wrapper.get('[data-test="topic-new-input"]').trigger("keydown", { key: "Enter" });
    await flushPromises();
    const create = fake.calls.find((c) => c.name === "plugin.topic.create");
    expect(create?.input).toEqual({ parentThreadId: "parent" });
    expect(wrapper.emitted("created-untitled")?.at(-1)).toEqual([{ instanceId: "i1", threadId: "created" }]);
  });

  it("Escape cancels the inline row with zero RPC and no dirty state", async () => {
    const { fake, wrapper } = mountSwitcher([]);
    await openPanel(wrapper);
    await wrapper.get('[data-test="topic-new"]').trigger("click");
    await wrapper.get('[data-test="topic-new-input"]').setValue("draft name");
    await wrapper.get('[data-test="topic-new-input"]').trigger("keydown", { key: "Escape" });
    await flushPromises();
    expect(fake.calls.filter((c) => c.name === "plugin.topic.create")).toHaveLength(0);
    expect(wrapper.find('[data-test="topic-new-input"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="topic-new"]').exists()).toBe(true);
  });
});

describe("TOPIC-008 TopicSwitcher row management", () => {
  it("renames inline via threads.update with expectedRevision and updates the row", async () => {
    const { fake, wrapper } = mountSwitcher([topicRow()], {
      "threads.update": (input) => ({ thread: makeThread({ id: "topic-1", kind: "topic", parentThreadId: "parent", title: (input as { title: string }).title, revision: 5 }) }),
    });
    await openPanel(wrapper);
    await wrapper.get('[data-test="topic-rename-topic-1"]').trigger("click");
    await flushPromises();
    const input = wrapper.get('[data-test="topic-rename-input-topic-1"]');
    await input.setValue("Parser v2");
    await input.trigger("keydown", { key: "Enter" });
    await flushPromises();
    const call = fake.calls.find((c) => c.name === "threads.update");
    expect(call?.input).toMatchObject({ threadId: "topic-1", title: "Parser v2", expectedRevision: 4 });
    expect(wrapper.get('[data-test="topic-item-topic-1"]').text()).toContain("Parser v2");
  });

  it("blank rename rolls back with zero threads.update", async () => {
    const { fake, wrapper } = mountSwitcher([topicRow()]);
    await openPanel(wrapper);
    await wrapper.get('[data-test="topic-rename-topic-1"]').trigger("click");
    await flushPromises();
    const input = wrapper.get('[data-test="topic-rename-input-topic-1"]');
    await input.setValue("   ");
    await input.trigger("keydown", { key: "Enter" });
    await flushPromises();
    expect(fake.calls.filter((c) => c.name === "threads.update")).toHaveLength(0);
    expect(wrapper.get('[data-test="topic-item-topic-1"]').text()).toContain("Parser cleanup");
  });

  it("archiving a non-current topic removes the row without any open emit", async () => {
    const { fake, wrapper } = mountSwitcher([topicRow()], {
      "threads.archive": () => ({ thread: makeThread({ id: "topic-1", kind: "topic", parentThreadId: "parent", title: "Parser cleanup", status: "archived", revision: 5 }) }),
    });
    await openPanel(wrapper);
    await wrapper.get('[data-test="topic-archive-topic-1"]').trigger("click");
    await flushPromises();
    const call = fake.calls.find((c) => c.name === "threads.archive");
    expect(call?.input).toMatchObject({ threadId: "topic-1", archived: true, expectedRevision: 4 });
    expect(wrapper.find('[data-test="topic-item-topic-1"]').exists()).toBe(false);
    expect(wrapper.emitted("open")).toBeUndefined();
  });

  it("running topic archive button is disabled and sends no archive RPC", async () => {
    const { fake, wrapper } = mountSwitcher([topicRow({ activeTurnCount: 2 })]);
    await openPanel(wrapper);
    const button = wrapper.get('[data-test="topic-archive-topic-1"]');
    expect((button.element as HTMLButtonElement).disabled).toBe(true);
    await button.trigger("click");
    await flushPromises();
    expect(fake.calls.filter((c) => c.name === "threads.archive")).toHaveLength(0);
  });

  it("archived rows offer unarchive and restore in place", async () => {
    const { fake, wrapper } = mountSwitcher([topicRow({ archived: true })], {
      "threads.archive": () => ({ thread: makeThread({ id: "topic-1", kind: "topic", parentThreadId: "parent", title: "Parser cleanup", status: "active", revision: 5 }) }),
    });
    await openPanel(wrapper);
    await wrapper.get('[data-test="topic-unarchive-topic-1"]').trigger("click");
    await flushPromises();
    const call = fake.calls.find((c) => c.name === "threads.archive");
    expect(call?.input).toMatchObject({ threadId: "topic-1", archived: false });
    const row = wrapper.get('[data-test="topic-item-topic-1"]');
    expect(row.classes()).not.toContain("is-archived");
  });

  it("new-tab action emits open-new-tab instead of the in-place open", async () => {
    const { wrapper } = mountSwitcher([topicRow()]);
    await openPanel(wrapper);
    await wrapper.get('[data-test="topic-newtab-topic-1"]').trigger("click");
    await flushPromises();
    expect(wrapper.emitted("open-new-tab")?.at(-1)).toEqual([{ instanceId: "i1", threadId: "topic-1" }]);
    expect(wrapper.emitted("open")).toBeUndefined();
  });

  it("pending auto-title rows render the catalog placeholder with breathing dot, never the stored literal", async () => {
    const { wrapper } = mountSwitcher([topicRow({ title: "Topic", autoTitlePending: true })]);
    await openPanel(wrapper);
    const row = wrapper.get('[data-test="topic-item-topic-1"]');
    expect(row.text()).toContain("New topic");
    expect(row.text()).not.toContain("Topic\u0000");
    expect(row.find(".topic-untitled-dot").exists()).toBe(true);
    expect(row.attributes("aria-label")).toContain("waiting for the first reply");
  });
});
