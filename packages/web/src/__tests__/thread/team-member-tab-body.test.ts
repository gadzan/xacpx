import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import { defineComponent, h, nextTick, ref } from "vue";
import TeamMemberTabBody from "../../thread/right-sidebar/tabs/TeamMemberTabBody.vue";
import RightSidebarShell from "../../thread/right-sidebar/RightSidebarShell.vue";
import type { RightSidebarTabState } from "../../thread/right-sidebar";
import { createThreadEngine } from "../../thread/store";
import type { ThreadScope } from "../../thread/store";
import { fakeClient, makeThread, makeTurn } from "./helpers";
import { i18n } from "../../i18n";

const LEAD_SCOPE: ThreadScope = { instanceId: "i1", threadId: "lead-1" };
const MEMBER_SCOPE: ThreadScope = { instanceId: "i1", threadId: "m1" };
const MEMBER_STATE = {
  leadThreadId: "lead-1",
  memberThreadId: "m1",
  instanceId: "i1",
  kind: "worker",
  label: "Ada",
};

const ThreadPaneStub = {
  name: "ThreadPaneStub",
  props: ["scope", "store", "locale", "autoLoad", "shortcutActive", "hideHeader"],
  template: '<div data-test="stub-thread-pane" />',
};

function setup(extraHandlers: Record<string, (input: unknown) => unknown> = {}) {
  const fake = fakeClient({
    "threads.get": (input) => {
      const { threadId } = input as { threadId: string };
      return { thread: makeThread({ id: threadId, title: threadId === "m1" ? "Ada" : "Lead" }) };
    },
    "threads.timeline.get": () => ({ events: [], hasMore: false }),
    "turns.queue.list": () => ({ items: [], paused: false }),
    "interactions.list": () => ({ interactions: [] }),
    "team.dispatches.list": () => ({ dispatches: [] }),
    "team.members.detach": () => ({ detached: true }),
    "team.members.attach": (input) => ({
      member: {
        id: "m1",
        instanceId: "i1",
        leadThreadId: "lead-1",
        memberThreadId: "m1",
        kind: "worker",
        label: (input as { label?: string }).label ?? "Ada",
        createdAt: "",
        updatedAt: "",
      },
      alreadyMember: false,
    }),
    "turns.cancel": () => ({ turn: makeTurn("m1", { state: "terminal" }) }),
    ...extraHandlers,
  });
  const store = createThreadEngine(fake.client);
  store.ensurePane(LEAD_SCOPE).thread = makeThread({ id: "lead-1", title: "Lead" });
  store.ensurePane(MEMBER_SCOPE).thread = makeThread({ id: "m1", title: "Ada" });
  return { fake, store };
}

function mountBody(store: ReturnType<typeof createThreadEngine>, active = true) {
  return mount(TeamMemberTabBody, {
    attachTo: document.body,
    props: {
      store,
      scope: LEAD_SCOPE,
      tabId: "member-tab",
      active,
      locale: "en",
      state: MEMBER_STATE,
    },
    global: { stubs: { ThreadPane: ThreadPaneStub } },
  });
}

beforeEach(() => {
  document.body.innerHTML = "";
});

afterEach(() => {
  document.body.innerHTML = "";
  i18n.global.locale.value = "en";
  vi.restoreAllMocks();
});

describe("TeamMemberTabBody active loading", () => {
  it("loads thread, timeline, queue and interactions when an initially inactive member tab becomes active", async () => {
    const { fake, store } = setup();
    const wrapper = mountBody(store, false);
    await flushPromises();
    const loadNames = ["threads.get", "threads.timeline.get", "turns.queue.list", "interactions.list"];
    expect(fake.calls.filter((call) => loadNames.includes(call.name))).toEqual([]);
    const root = wrapper.get('[data-test="team-member-tab"]').element as HTMLElement;
    expect(root.style.display).toBe("none");

    await wrapper.setProps({ active: true });
    await flushPromises();
    const loads = fake.calls.filter((call) => loadNames.includes(call.name));
    expect(loads.map((call) => call.name).sort()).toEqual([...loadNames].sort());
    for (const call of loads) {
      if (call.name === "interactions.list") expect(call.input).toMatchObject({ instanceId: "i1" });
      else expect(call.input).toMatchObject(MEMBER_SCOPE);
    }
    expect(root.style.display).toBe("");
    const pane = wrapper.findComponent({ name: "ThreadPaneStub" });
    expect(pane.exists()).toBe(true);
    expect(pane.props()).toMatchObject({
      scope: MEMBER_SCOPE,
      autoLoad: false,
      hideHeader: true,
    });
    wrapper.unmount();
  });

  it("switches member scope in one ordered step and applies the fresh dispatch result", async () => {
    const { store } = setup({
      "team.dispatches.list": (input) => {
        const { leadThreadId } = input as { leadThreadId: string };
        return {
          dispatches: leadThreadId === "lead-1"
            ? [{
                id: "dispatch-m2",
                instanceId: "i1",
                leadThreadId: "lead-1",
                memberThreadId: "m2",
                source: "lead_tool",
                deliveryRequestId: "req-m2",
                promptPreview: "Check",
                status: "failed",
                error: "boom",
                createdAt: "2026-12-21T00:00:00.000Z",
                updatedAt: "2026-12-21T01:00:00.000Z",
              }]
            : [],
        };
      },
    });
    const wrapper = mountBody(store, true);
    await flushPromises();
    expect(wrapper.get('[data-test="team-member-name"]').text()).toBe("Ada");
    expect(wrapper.get('[data-test="team-member-status"]').attributes("data-state")).toBe("idle");

    await wrapper.setProps({ state: { ...MEMBER_STATE, memberThreadId: "m2", label: "Lin" } });
    await flushPromises();
    expect(wrapper.get('[data-test="team-member-name"]').text()).toBe("Lin");
    expect(wrapper.get('[data-test="team-member-status"]').attributes("data-state")).toBe("failed");
    wrapper.unmount();
  });

  it("shows the unavailable note when the newly switched member thread cannot load", async () => {
    const { store } = setup({
      "threads.get": (input) => {
        const { threadId } = input as { threadId: string };
        if (threadId === "m2") throw new Error("gone");
        return { thread: makeThread({ id: threadId, title: "Ada" }) };
      },
    });
    const wrapper = mountBody(store, true);
    await flushPromises();
    expect(wrapper.find('[data-test="team-member-unavailable"]').exists()).toBe(false);
    await wrapper.setProps({ state: { ...MEMBER_STATE, memberThreadId: "m2", label: "Lin" } });
    await vi.waitFor(() => {
      expect(wrapper.find('[data-test="team-member-unavailable"]').exists()).toBe(true);
    });
    expect(wrapper.get('[data-test="team-member-unavailable"]').text()).toBe("This member conversation is no longer available.");
    wrapper.unmount();
  });

  it("ignores a late dispatch response from the previous member scope", async () => {
    let resolveFirst!: (value: unknown) => void;
    const first = new Promise((resolve) => { resolveFirst = resolve; });
    let call = 0;
    const { store } = setup({
      "team.dispatches.list": () => {
        call += 1;
        if (call === 1) return first;
        return {
          dispatches: [{
            id: "dispatch-m2",
            instanceId: "i1",
            leadThreadId: "lead-1",
            memberThreadId: "m2",
            source: "lead_tool",
            deliveryRequestId: "req-m2",
            promptPreview: "Check",
            status: "failed",
            error: "boom",
            createdAt: "2026-12-21T00:00:00.000Z",
            updatedAt: "2026-12-21T01:00:00.000Z",
          }],
        };
      },
    });
    const wrapper = mountBody(store, true);
    await flushPromises();
    await wrapper.setProps({ state: { ...MEMBER_STATE, memberThreadId: "m2", label: "Lin" } });
    await flushPromises();
    expect(wrapper.get('[data-test="team-member-status"]').attributes("data-state")).toBe("failed");
    resolveFirst({
      dispatches: [{
        id: "dispatch-old",
        instanceId: "i1",
        leadThreadId: "lead-1",
        memberThreadId: "m1",
        source: "lead_tool",
        deliveryRequestId: "req-old",
        promptPreview: "Old",
        status: "running",
        createdAt: "2026-12-21T00:00:00.000Z",
        updatedAt: "2026-12-21T02:00:00.000Z",
      }],
    });
    await flushPromises();
    expect(wrapper.get('[data-test="team-member-status"]').attributes("data-state")).toBe("failed");
    wrapper.unmount();
  });

  it("keeps the embedded pane mounted across active switches and isolates shortcut ownership to focus", async () => {
    const { store } = setup();
    const wrapper = mountBody(store, true);
    await flushPromises();
    const pane = wrapper.findComponent({ name: "ThreadPaneStub" });
    expect(pane.props("shortcutActive")).toBe(false);

    await wrapper.get('[data-test="team-member-tab"]').trigger("focusin");
    await nextTick();
    expect(wrapper.findComponent({ name: "ThreadPaneStub" }).props("shortcutActive")).toBe(true);

    await wrapper.setProps({ active: false });
    await nextTick();
    expect(wrapper.findComponent({ name: "ThreadPaneStub" }).exists()).toBe(true);
    expect(wrapper.findComponent({ name: "ThreadPaneStub" }).props("shortcutActive")).toBe(false);
    expect((wrapper.get('[data-test="team-member-tab"]').element as HTMLElement).style.display).toBe("none");

    await wrapper.setProps({ active: true });
    await nextTick();
    expect(wrapper.findComponent({ name: "ThreadPaneStub" }).props("shortcutActive")).toBe(false);
    wrapper.unmount();
  });
});

describe("TeamMemberTabBody header and detach flows", () => {
  it("moves focus to the neighboring tab or add button after an idle detach closes the active tab", async () => {
    for (const withNeighbor of [true, false]) {
      const { fake, store } = setup();
      const tabs = ref<RightSidebarTabState[]>([
        { id: "member-tab", kind: "team-member", title: "Ada", state: MEMBER_STATE },
        ...(withNeighbor ? [{ id: "other-tab", kind: "terminal" as const, title: "Other", state: {} }] : []),
      ]);
      const activeTabId = ref<string | null>("member-tab");
      const Host = defineComponent({
        setup() {
          return () => h(RightSidebarShell, {
            tabs: tabs.value,
            activeTabId: activeTabId.value,
            width: 480,
            maximized: false,
            locale: "en",
            teamMembers: [{
              leadThreadId: "lead-1",
              memberThreadId: "m1",
              instanceId: "i1",
              kind: "worker",
              label: "Ada",
              status: "idle",
            }],
          }, {
            body: ({ tab }: { tab: RightSidebarTabState }) => (
              tab.kind === "team-member"
                ? h(TeamMemberTabBody, {
                    store,
                    scope: LEAD_SCOPE,
                    tabId: tab.id,
                    active: tab.id === activeTabId.value,
                    locale: "en",
                    state: tab.state,
                    onCloseTab: () => {
                      const index = tabs.value.findIndex((entry) => entry.id === tab.id);
                      tabs.value = tabs.value.filter((entry) => entry.id !== tab.id);
                      if (activeTabId.value === tab.id) {
                        activeTabId.value = tabs.value[index]?.id ?? tabs.value[index - 1]?.id ?? null;
                      }
                    },
                    onDetached: () => undefined,
                  })
                : h("div", { "data-test": "other-pane" }, "Other")
            ),
          });
        },
      });
      const wrapper = mount(Host, { attachTo: document.body });
      await flushPromises();
      const menu = wrapper.get('[data-test="team-member-menu"]');
      (menu.element as HTMLButtonElement).focus();
      await menu.trigger("click");
      const detachItem = wrapper.get('[data-test="team-member-menu-detach"]');
      (detachItem.element as HTMLElement).focus();
      await detachItem.trigger("click");
      await vi.waitFor(() => {
        expect(tabs.value.some((entry) => entry.id === "member-tab")).toBe(false);
        const active = document.activeElement;
        expect(active).not.toBe(document.body);
        if (withNeighbor) {
          expect(active).toBe(wrapper.get('[data-test="right-sidebar-tab"][data-tab-id="other-tab"]').element);
        } else {
          expect(active).toBe(wrapper.get('[data-test="right-sidebar-add"]').element);
        }
      });
      expect(fake.calls.find((call) => call.name === "team.members.detach")?.input).toMatchObject({
        instanceId: "i1",
        leadThreadId: "lead-1",
        memberThreadId: "m1",
      });
      wrapper.unmount();
      document.body.innerHTML = "";
    }
  });

  it("renders the compact member header and emits open-main with both scopes", async () => {
    const { store } = setup();
    const wrapper = mountBody(store, true);
    await flushPromises();
    store.data.activeTurns["i1:m1"] = { scope: MEMBER_SCOPE, turnId: "turn-m1", state: "running" };
    await nextTick();
    expect(wrapper.get('[data-test="team-member-name"]').text()).toBe("Ada");
    expect(wrapper.get('[data-test="team-member-status"]').attributes("data-state")).toBe("running");
    expect(wrapper.get('[data-test="team-member-status"]').text()).toBe("Running");
    expect(wrapper.get('[data-test="team-member-type"]').text()).toBe("Worker");
    expect(wrapper.get('[data-test="team-member-open-main"]').attributes("title")).toContain("Swap with the Lead");
    await wrapper.get('[data-test="team-member-open-main"]').trigger("click");
    expect(wrapper.emitted("open-main")?.[0]?.[0]).toEqual({
      leadScope: LEAD_SCOPE,
      memberScope: MEMBER_SCOPE,
    });
    wrapper.unmount();
  });

  it("stops the running member turn from the ··· menu", async () => {
    const { fake, store } = setup();
    const wrapper = mountBody(store, true);
    await flushPromises();
    store.data.activeTurns["i1:m1"] = { scope: MEMBER_SCOPE, turnId: "turn-m1", state: "running" };
    await nextTick();
    await wrapper.get('[data-test="team-member-menu"]').trigger("click");
    expect(wrapper.find('[data-test="team-member-menu-stop"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="team-member-menu-detach"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="team-member-menu-list"]').text()).not.toContain("Delete");
    await wrapper.get('[data-test="team-member-menu-stop"]').trigger("click");
    await flushPromises();
    expect(fake.calls.find((call) => call.name === "turns.cancel")?.input).toEqual({
      instanceId: "i1",
      threadId: "m1",
      runId: "turn-m1",
    });
    wrapper.unmount();
  });

  it("detaches an idle member immediately, emits undo that reattaches without deleting the thread", async () => {
    const { fake, store } = setup();
    const wrapper = mountBody(store, true);
    await flushPromises();
    await wrapper.get('[data-test="team-member-menu"]').trigger("click");
    expect(wrapper.find('[data-test="team-member-menu-stop"]').exists()).toBe(false);
    await wrapper.get('[data-test="team-member-menu-detach"]').trigger("click");
    await flushPromises();
    expect(document.querySelector('[data-test="team-member-detach-dialog"]')).toBeNull();
    const detach = fake.calls.find((call) => call.name === "team.members.detach");
    expect(detach?.input).toEqual({
      instanceId: "i1",
      leadThreadId: "lead-1",
      memberThreadId: "m1",
    });
    expect(wrapper.emitted("close-tab")).toHaveLength(1);
    const payload = wrapper.emitted("detached")?.[0]?.[0] as {
      member: { label: string };
      leadScope: ThreadScope;
      memberScope: ThreadScope;
      undo: () => Promise<{ id: string }>;
    };
    expect(payload.member.label).toBe("Ada");
    expect(payload.leadScope).toEqual(LEAD_SCOPE);
    expect(payload.memberScope).toEqual(MEMBER_SCOPE);
    await payload.undo();
    expect(fake.calls.find((call) => call.name === "team.members.attach")?.input).toEqual({
      instanceId: "i1",
      leadThreadId: "lead-1",
      memberThreadId: "m1",
      label: "Ada",
    });
    expect(fake.calls.some((call) => /delete|archive/.test(call.name))).toBe(false);
    wrapper.unmount();
  });

  it("restores the detached role snapshot and returns the server member on undo", async () => {
    const serverMember = {
      id: "m1",
      instanceId: "i1",
      leadThreadId: "lead-1",
      memberThreadId: "m1",
      kind: "worker" as const,
      label: "Ada",
      roleTemplateId: "reviewer",
      roleName: "Senior Reviewer",
      readOnly: true,
      createdAt: "",
      updatedAt: "",
    };
    const { fake, store } = setup({
      "team.members.attach": () => ({ member: serverMember, alreadyMember: false }),
    });
    const wrapper = mount(TeamMemberTabBody, {
      attachTo: document.body,
      props: {
        store,
        scope: LEAD_SCOPE,
        tabId: "member-tab",
        active: true,
        locale: "en",
        state: { ...MEMBER_STATE, roleTemplateId: "reviewer", roleName: "Reviewer", readOnly: true },
      },
      global: { stubs: { ThreadPane: ThreadPaneStub } },
    });
    await flushPromises();
    await wrapper.get('[data-test="team-member-menu"]').trigger("click");
    await wrapper.get('[data-test="team-member-menu-detach"]').trigger("click");
    await flushPromises();
    const payload = wrapper.emitted("detached")?.[0]?.[0] as {
      undo: () => Promise<typeof serverMember>;
    };
    const restored = await payload.undo();
    expect(restored).toBe(serverMember);
    const attachInput = fake.calls.find((call) => call.name === "team.members.attach")?.input as Record<string, unknown>;
    expect(attachInput).toMatchObject({
      instanceId: "i1",
      leadThreadId: "lead-1",
      memberThreadId: "m1",
      label: "Ada",
      roleTemplateId: "reviewer",
      roleName: "Reviewer",
      readOnly: true,
    });
    expect(attachInput).not.toHaveProperty("rolePrompt");
    expect(fake.calls.some((call) => /delete|archive/.test(call.name))).toBe(false);
    wrapper.unmount();
  });

  it("restores a custom role prompt from templates and refuses to downgrade a deleted custom role", async () => {
    const customRole = {
      id: "custom-role-1",
      name: "Release manager",
      description: "Coordinates releases.",
      prompt: "Coordinate the release carefully.",
      readOnly: false,
      builtin: false,
    };
    const existing = setup({
      "team.templates.list": () => ({ roles: [customRole], presets: [] }),
    });
    const wrapper = mount(TeamMemberTabBody, {
      attachTo: document.body,
      props: {
        store: existing.store,
        scope: LEAD_SCOPE,
        tabId: "member-tab",
        active: true,
        locale: "en",
        state: { ...MEMBER_STATE, roleTemplateId: "custom-role-1", roleName: "Release manager", readOnly: false },
      },
      global: { stubs: { ThreadPane: ThreadPaneStub } },
    });
    await flushPromises();
    await wrapper.get('[data-test="team-member-menu"]').trigger("click");
    await wrapper.get('[data-test="team-member-menu-detach"]').trigger("click");
    await flushPromises();
    const payload = wrapper.emitted("detached")?.[0]?.[0] as { undo: () => Promise<unknown> };
    await payload.undo();
    expect(existing.fake.calls.find((call) => call.name === "team.members.attach")?.input).toMatchObject({
      roleTemplateId: "custom-role-1",
      roleName: "Release manager",
      rolePrompt: "Coordinate the release carefully.",
      readOnly: false,
    });
    wrapper.unmount();
    document.body.innerHTML = "";

    const deleted = setup({
      "team.templates.list": () => ({ roles: [], presets: [] }),
    });
    const deletedWrapper = mount(TeamMemberTabBody, {
      attachTo: document.body,
      props: {
        store: deleted.store,
        scope: LEAD_SCOPE,
        tabId: "member-tab",
        active: true,
        locale: "en",
        state: { ...MEMBER_STATE, roleTemplateId: "custom-role-1", roleName: "Release manager", readOnly: false },
      },
      global: { stubs: { ThreadPane: ThreadPaneStub } },
    });
    await flushPromises();
    await deletedWrapper.get('[data-test="team-member-menu"]').trigger("click");
    await deletedWrapper.get('[data-test="team-member-menu-detach"]').trigger("click");
    await flushPromises();
    const deletedPayload = deletedWrapper.emitted("detached")?.[0]?.[0] as { undo: () => Promise<unknown> };
    await expect(deletedPayload.undo()).rejects.toThrow(/deleted/i);
    expect(deleted.fake.calls.some((call) => call.name === "team.members.attach")).toBe(false);
    deletedWrapper.unmount();
  });

  it("opens a confirmation for a running member with initial focus on Cancel, keeps focus on Escape, and supports the safe and dangerous actions", async () => {
    const { fake, store } = setup();
    const wrapper = mountBody(store, true);
    await flushPromises();
    store.data.activeTurns["i1:m1"] = { scope: MEMBER_SCOPE, turnId: "turn-m1", state: "running" };
    await nextTick();
    const menuButton = wrapper.get('[data-test="team-member-menu"]').element as HTMLButtonElement;
    await wrapper.get('[data-test="team-member-menu"]').trigger("click");
    await wrapper.get('[data-test="team-member-menu-detach"]').trigger("click");
    await flushPromises();
    await nextTick();
    const dialog = document.querySelector<HTMLElement>('[data-test="team-member-detach-dialog"]');
    const cancel = document.querySelector<HTMLButtonElement>('[data-test="team-member-detach-cancel"]');
    const keep = document.querySelector<HTMLButtonElement>('[data-test="team-member-detach-keep"]');
    const stop = document.querySelector<HTMLButtonElement>('[data-test="team-member-detach-stop"]');
    expect(dialog).not.toBeNull();
    expect(cancel).not.toBeNull();
    expect(keep?.textContent).toContain("Keep conversation and remove from team");
    expect(stop?.textContent).toContain("Stop and remove from team");
    expect(document.activeElement).toBe(cancel);
    expect(document.activeElement).not.toBe(stop);

    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    await flushPromises();
    await nextTick();
    expect(document.querySelector('[data-test="team-member-detach-dialog"]')).toBeNull();
    expect(document.activeElement).toBe(menuButton);
    expect(fake.calls.find((call) => call.name === "team.members.detach")).toBeUndefined();

    await wrapper.get('[data-test="team-member-menu"]').trigger("click");
    await wrapper.get('[data-test="team-member-menu-detach"]').trigger("click");
    await flushPromises();
    document.querySelector<HTMLButtonElement>('[data-test="team-member-detach-keep"]')?.click();
    await flushPromises();
    expect(fake.calls.find((call) => call.name === "team.members.detach")?.input).toEqual({
      instanceId: "i1",
      leadThreadId: "lead-1",
      memberThreadId: "m1",
    });
    expect(wrapper.emitted("detached")).toHaveLength(1);
    wrapper.unmount();
  });

  it("restores focus to the menu trigger when an idle detach RPC fails", async () => {
    const { store } = setup({
      "team.members.detach": () => { throw new Error("offline"); },
    });
    const wrapper = mountBody(store, true);
    await flushPromises();
    const menuButton = wrapper.get('[data-test="team-member-menu"]').element as HTMLButtonElement;
    await wrapper.get('[data-test="team-member-menu"]').trigger("click");
    const detachItem = wrapper.get('[data-test="team-member-menu-detach"]');
    (detachItem.element as HTMLElement).focus();
    await detachItem.trigger("click");
    await flushPromises();
    await nextTick();
    expect(document.activeElement).toBe(menuButton);
    expect(document.activeElement).not.toBe(document.body);
    expect(wrapper.get('[data-test="team-member-error"]').text()).toContain("Could not remove Ada from the team.");
    expect(wrapper.emitted("close-tab")).toBeUndefined();
    wrapper.unmount();
  });

  it("keeps focus inside the dialog after a running detach failure, then restores the trigger on cancel", async () => {
    const { store } = setup({
      "team.members.detach": () => { throw new Error("offline"); },
    });
    const wrapper = mountBody(store, true);
    await flushPromises();
    store.data.activeTurns["i1:m1"] = { scope: MEMBER_SCOPE, turnId: "turn-m1", state: "running" };
    await nextTick();
    const menuButton = wrapper.get('[data-test="team-member-menu"]').element as HTMLButtonElement;
    await wrapper.get('[data-test="team-member-menu"]').trigger("click");
    await wrapper.get('[data-test="team-member-menu-detach"]').trigger("click");
    await flushPromises();
    await nextTick();
    const keep = document.querySelector<HTMLButtonElement>('[data-test="team-member-detach-keep"]');
    expect(keep).not.toBeNull();
    keep?.click();
    await flushPromises();
    await nextTick();
    await nextTick();
    const dialog = document.querySelector<HTMLElement>('[data-test="team-member-detach-dialog"]');
    const cancel = document.querySelector<HTMLButtonElement>('[data-test="team-member-detach-cancel"]');
    expect(dialog).not.toBeNull();
    expect(document.querySelector('[data-test="team-member-detach-error"]')?.textContent).toContain("Could not remove Ada from the team.");
    expect(document.activeElement).toBe(cancel);
    expect(document.activeElement).not.toBe(document.body);
    cancel?.click();
    await flushPromises();
    await nextTick();
    expect(document.querySelector('[data-test="team-member-detach-dialog"]')).toBeNull();
    expect(document.activeElement).toBe(menuButton);
    wrapper.unmount();
  });

  it("uses stopActiveTurn only for the dangerous confirm action", async () => {
    const { fake, store } = setup();
    const wrapper = mountBody(store, true);
    await flushPromises();
    store.data.activeTurns["i1:m1"] = { scope: MEMBER_SCOPE, turnId: "turn-m1", state: "running" };
    await nextTick();
    await wrapper.get('[data-test="team-member-menu"]').trigger("click");
    await wrapper.get('[data-test="team-member-menu-detach"]').trigger("click");
    await flushPromises();
    document.querySelector<HTMLButtonElement>('[data-test="team-member-detach-stop"]')?.click();
    await flushPromises();
    expect(fake.calls.find((call) => call.name === "team.members.detach")?.input).toEqual({
      instanceId: "i1",
      leadThreadId: "lead-1",
      memberThreadId: "m1",
      stopActiveTurn: true,
    });
    expect(wrapper.emitted("close-tab")).toHaveLength(1);
    expect(wrapper.emitted("detached")).toHaveLength(1);
    wrapper.unmount();
  });
});
