import { describe, expect, it } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import ThreadSidebar from "../../thread/ThreadSidebar.vue";
import BotAvatar from "../../components/BotAvatar.vue";
import GroupAvatarStack from "../../components/GroupAvatarStack.vue";
import { createThreadEngine } from "../../thread/store";
import { fakeClient, makeRuntimeStatus, makeThread, makeWorkspace } from "./helpers";

function setup() {
  const archived = makeThread({
    id: "archived-thread",
    title: "Old work",
    status: "archived",
    updatedAt: "2026-12-01T00:00:00.000Z",
  });
  const session = makeThread({
    id: "session-thread",
    title: "Ship it",
    kind: "session",
    updatedAt: "2026-12-04T00:00:00.000Z",
  });
  const group = makeThread({
    id: "group-thread",
    title: "Review crew",
    kind: "group",
    updatedAt: "2026-12-03T00:00:00.000Z",
  });
  Object.assign(group, { settings: { members: [
    { id: "member-ada", name: "Ada", enabled: true },
    { id: "member-lin", name: "Lin", enabled: false },
  ] } });
  const direct = makeThread({
    id: "direct-thread",
    title: "Helper Bot",
    kind: "direct",
    profileId: "codex",
    updatedAt: "2026-12-05T00:00:00.000Z",
  });
  Object.assign(direct, { settings: { avatar: {
    version: 1, kind: "character", shape: "nuage", color: "violet", expression: "curieux", motion: "auto",
  } } });
  const fake = fakeClient({
    "remote.instances.list": () => ({
      instances: [
        makeRuntimeStatus("i1", { online: true, name: "Laptop" }),
        makeRuntimeStatus("i2", { online: false }),
      ],
    }),
    "threads.list": (input) => {
      const instanceId = (input as { instanceId?: string }).instanceId;
      return {
        items: instanceId === "i1" ? [session, group, direct, archived] : [
          makeThread({ id: "remote-thread", title: "Remote task", updatedAt: "2026-12-02T00:00:00.000Z" }),
        ],
      };
    },
    "workspaces.list": () => ({ workspaces: [makeWorkspace("w1"), makeWorkspace("w2")] }),
    "threads.update": (input) => ({
      thread: makeThread({
        id: (input as { threadId: string }).threadId,
        title: (input as { title: string }).title,
        revision: 2,
      }),
    }),
    "threads.archive": (input) => ({
      thread: makeThread({
        id: (input as { threadId: string }).threadId,
        title: "Ship it",
        status: (input as { archived: boolean }).archived ? "archived" : "active",
        revision: 2,
      }),
    }),
    "threads.delete": () => ({ ok: true as const }),
  });
  return createThreadEngine(fake.client);
}

async function mountSidebar() {
  const store = setup();
  const wrapper = mount(ThreadSidebar, { props: { store } });
  await flushPromises();
  await flushPromises();
  return { store, wrapper };
}

describe("ThreadSidebar", () => {
  it("groups cached threads by instance, kind, and workspace", async () => {
    const { wrapper } = await mountSidebar();

    expect(wrapper.find('[data-test="thread-sidebar"]').exists()).toBe(true);
    expect(wrapper.find('[data-instance-id="i1"]').exists()).toBe(true);
    expect(wrapper.find('[data-instance-id="i2"]').exists()).toBe(true);
    expect(wrapper.get('[data-test="thread-kind-session-thread"]').text()).toBe("Session");
    expect(wrapper.get('[data-test="thread-kind-group-thread"]').text()).toBe("Group");
    expect(wrapper.get('[data-test="thread-kind-direct-thread"]').text()).toBe("Bot");
    expect(wrapper.get('[data-instance-id="i1"] .thread-instance-name').text()).toBe("Laptop");
    expect(wrapper.get('[data-instance-id="i1"] .thread-instance-name').attributes("title")).toBe("i1");
    expect(wrapper.find('[data-test="thread-row-direct-thread"] [data-test="bot-avatar"]').exists()).toBe(true);
    expect(wrapper.get('[data-test="thread-row-direct-thread"]').getComponent(BotAvatar).props("avatar")).toMatchObject({
      shape: "nuage",
      color: "violet",
      expression: "curieux",
    });
    expect(wrapper.find('[data-test="thread-row-group-thread"] [data-test="group-avatar-stack"]').exists()).toBe(true);
    const groupAvatars = wrapper.getComponent(GroupAvatarStack);
    expect(groupAvatars.props("bots")).toMatchObject([
      { id: "member-ada", name: "Ada" },
      { id: "member-lin", name: "Lin", enabled: false },
    ]);
    expect(groupAvatars.props("totalCount")).toBe(2);
    expect(groupAvatars.props("disabledCount")).toBe(1);
    expect(wrapper.find('[data-bot-id="member-ada"]').exists()).toBe(true);
    expect(wrapper.get('[data-test="thread-workspaces-i1"]').text()).toContain("repo");
    expect(wrapper.find('[data-test="thread-row-archived-thread"]').exists()).toBe(false);
  });

  it("filters by search and archive state, and opens scopes with split intent", async () => {
    const { wrapper } = await mountSidebar();

    await wrapper.get('[data-test="thread-sidebar-search"]').setValue("review");
    expect(wrapper.find('[data-test="thread-row-group-thread"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="thread-row-session-thread"]').exists()).toBe(false);

    await wrapper.get('[data-test="thread-sidebar-search"]').setValue("");
    await wrapper.get('[data-test="thread-sidebar-filter"]').setValue("archived");
    expect(wrapper.find('[data-test="thread-row-archived-thread"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="thread-row-session-thread"]').exists()).toBe(false);

    await wrapper.get('[data-test="thread-sidebar-filter"]').setValue("all");
    await wrapper.get('[data-test="thread-row-session-thread"] .thread-row-main').trigger("click");
    expect(wrapper.emitted("open")?.[0]?.[0]).toEqual({
      scope: { instanceId: "i1", threadId: "session-thread" },
      split: false,
    });

    await wrapper.get('[data-test="thread-row-group-thread"] [data-test="thread-split"]').trigger("click");
    expect(wrapper.emitted("open")?.[1]?.[0]).toEqual({
      scope: { instanceId: "i1", threadId: "group-thread" },
      split: true,
    });
  });

  it("emits a kind-specific create request from the instance menu", async () => {
    const { wrapper } = await mountSidebar();

    await wrapper.get('[data-test="thread-sidebar-new-i1"]').trigger("click");
    await wrapper.get('[data-test="thread-create-group"]').trigger("click");

    expect(wrapper.emitted("create")?.[0]?.[0]).toEqual({ instanceId: "i1", kind: "group" });
  });

  it("renames inline, archives with CAS, and requires a second click to delete", async () => {
    const { store, wrapper } = await mountSidebar();

    await wrapper.get('[data-test="thread-row-session-thread"] [data-test="thread-rename"]').trigger("click");
    const input = wrapper.get('[data-test="thread-rename-input"]');
    await input.setValue("Renamed");
    await input.trigger("keydown.enter");
    await flushPromises();
    expect(store.threadsFor("i1").find((thread) => thread.id === "session-thread")?.title).toBe("Renamed");

    await wrapper.get('[data-test="thread-row-session-thread"] [data-test="thread-archive"]').trigger("click");
    await flushPromises();
    expect(store.threadsFor("i1").find((thread) => thread.id === "session-thread")?.status).toBe("archived");
    expect(wrapper.find('[data-test="thread-row-session-thread"]').exists()).toBe(false);

    await wrapper.get('[data-test="thread-sidebar-filter"]').setValue("all");
    await wrapper.get('[data-test="thread-row-group-thread"] [data-test="thread-delete"]').trigger("click");
    expect(store.threadsFor("i1").some((thread) => thread.id === "group-thread")).toBe(true);
    await wrapper.get('[data-test="thread-row-group-thread"] [data-test="thread-delete"]').trigger("click");
    await flushPromises();
    expect(store.threadsFor("i1").some((thread) => thread.id === "group-thread")).toBe(false);
  });
});
