import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import { nextTick } from "vue";
import TeamMemberTabBody from "../../thread/right-sidebar/tabs/TeamMemberTabBody.vue";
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
  props: ["scope", "store", "locale", "autoLoad", "shortcutActive", "hideHeader", "teamEntry"],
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
      teamEntry: false,
    });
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
      undo: () => Promise<void>;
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
