import { afterEach, describe, expect, it } from "vitest";
import { flushPromises, mount, type VueWrapper } from "@vue/test-utils";
import { nextTick } from "vue";
import type { Thread } from "@ganglion/xacpx-relay-protocol";
import GroupSettingsDrawer from "../../components/GroupSettingsDrawer.vue";
import ThreadPane from "../../thread/ThreadPane.vue";
import { createThreadEngine } from "../../thread/store";
import { modalLayers } from "../../lib/mobile-back";
import { fakeClient, makeMember, makePolicy, makeThread } from "./helpers";

const scope = { instanceId: "i1", threadId: "t1" };
const wrappers: VueWrapper[] = [];

function track<T extends VueWrapper>(wrapper: T): T {
  wrappers.push(wrapper);
  return wrapper;
}

function pointerEvent(type: string, init: { clientY: number; pointerId: number; isPrimary?: boolean }): Event {
  return Object.assign(new Event(type, { bubbles: true, cancelable: true }), {
    isPrimary: init.isPrimary ?? true,
    pointerId: init.pointerId,
    clientY: init.clientY,
    pointerType: "touch",
    button: 0,
  });
}

function groupThread(overrides: Partial<Thread> = {}): Thread {
  return makeThread({
    id: "t1",
    kind: "group",
    title: "Review crew",
    workspaceId: "w1",
    settings: { description: "Reviews the diff" },
    ...overrides,
  });
}

function makeStore(handlers: Record<string, (input: unknown) => unknown> = {}, thread = groupThread()) {
  const fake = fakeClient({
    "threads.get": () => ({ thread, members: [], policy: makePolicy() }),
    "threads.timeline.get": () => ({ events: [], hasMore: false, clearEpoch: 0, revision: 1 }),
    "threads.list": () => ({ items: [thread], hasMore: false }),
    "workspaces.list": () => ({ items: [] }),
    "remote.agents.list": () => ({ agents: [{ name: "codex", driver: "codex" }] }),
    "runtime.models": () => ({ models: [] }),
    "runtime.capabilities": () => ({ capabilities: {} }),
    "plugin.topics.list": () => ({ topics: [] }),
    "participants.list": () => ({ members: [makeMember("t1", { id: "m1", profileId: "pf-1" })] }),
    "plugin.groups.roundState": () => ({ roundtable: false, rounds: 2, state: "idle", members: [] }),
    ...handlers,
  });
  const store = createThreadEngine(fake.client);
  store.ensurePane(scope);
  store.pane(scope)!.thread = thread;
  return { fake, store, thread };
}

afterEach(() => {
  while (wrappers.length) wrappers.pop()?.unmount();
  document.body.innerHTML = "";
  modalLayers.value = [];
});

describe("GroupSettingsDrawer", () => {
  it("renders group members and policy in a body-level dialog drawer, outside the conversation", async () => {
    const { store, thread } = makeStore();
    const wrapper = track(mount(ThreadPane, {
      attachTo: document.body,
      props: { store, scope, locale: "en", autoLoad: false },
    }));
    await flushPromises();

    await wrapper.get('[data-test="thread-members"]').trigger("click");
    await flushPromises();
    expect(wrapper.find('[data-test="thread-members-panel"]').exists()).toBe(false);
    const drawer = document.body.querySelector<HTMLElement>('[data-test="group-settings-drawer"]');
    expect(drawer).not.toBeNull();
    expect(drawer?.getAttribute("role")).toBe("dialog");
    expect(drawer?.getAttribute("aria-modal")).toBe("true");
    expect(drawer?.querySelector('[data-test="thread-members-panel"]')).not.toBeNull();
    expect(drawer?.textContent).toContain("Reviews the diff");

    const backdrop = document.body.querySelector<HTMLElement>('[data-test="group-settings-drawer-backdrop"]');
    expect(backdrop).not.toBeNull();
    backdrop?.click();
    await flushPromises();
    expect(document.body.querySelector('[data-test="group-settings-drawer"]')).toBeNull();

    await wrapper.get('[data-test="thread-policy"]').trigger("click");
    await flushPromises();
    expect(wrapper.find('[data-test="thread-policy-panel"]').exists()).toBe(false);
    expect(document.body.querySelector('[data-test="group-settings-drawer"]')?.textContent).toContain("Routing & collaboration");
  });

  it("switches members and policy mutually exclusively and closes when the scope changes", async () => {
    const first = groupThread({ id: "t1", title: "First group" });
    const second = groupThread({ id: "t2", title: "Second group" });
    const fake = fakeClient({
      "threads.get": (input) => {
        const id = (input as { threadId: string }).threadId;
        return { thread: id === "t2" ? second : first, members: [], policy: makePolicy() };
      },
      "threads.timeline.get": () => ({ events: [], hasMore: false, clearEpoch: 0, revision: 1 }),
      "threads.list": () => ({ items: [first, second], hasMore: false }),
      "remote.agents.list": () => ({ agents: [{ name: "codex", driver: "codex" }] }),
      "runtime.models": () => ({ models: [] }),
      "runtime.capabilities": () => ({ capabilities: {} }),
      "participants.list": () => ({ members: [] }),
      "plugin.topics.list": () => ({ topics: [] }),
    });
    const store = createThreadEngine(fake.client);
    store.ensurePane(scope);
    store.pane(scope)!.thread = first;
    store.ensurePane({ instanceId: "i1", threadId: "t2" });
    store.pane({ instanceId: "i1", threadId: "t2" })!.thread = second;

    const wrapper = track(mount(ThreadPane, {
      attachTo: document.body,
      props: { store, scope, locale: "en", autoLoad: false },
    }));
    await flushPromises();

    await wrapper.get('[data-test="thread-members"]').trigger("click");
    await flushPromises();
    expect(document.body.querySelectorAll('[data-test="group-settings-drawer"]')).toHaveLength(1);
    expect(document.body.querySelector('[data-test="thread-members-panel"]')).not.toBeNull();

    await wrapper.get('[data-test="thread-policy"]').trigger("click");
    await flushPromises();
    expect(document.body.querySelectorAll('[data-test="group-settings-drawer"]')).toHaveLength(1);
    expect(document.body.querySelector('[data-test="thread-members-panel"]')).toBeNull();
    expect(document.body.querySelector('[data-test="thread-policy-panel"]')).not.toBeNull();

    await wrapper.setProps({ scope: { instanceId: "i1", threadId: "t2" } });
    await flushPromises();
    expect(document.body.querySelector('[data-test="group-settings-drawer"]')).toBeNull();
  });

  it("closes on Escape, leaves nested dialog Escape priority to the top layer, and restores focus", async () => {
    const { store, thread } = makeStore();
    const opener = document.createElement("button");
    document.body.appendChild(opener);
    opener.focus();

    const wrapper = track(mount(GroupSettingsDrawer, {
      attachTo: document.body,
      props: { store, scope, thread, policy: makePolicy(), view: "members", locale: "en" },
    }));
    await flushPromises();

    let nestedClosed = false;
    modalLayers.value = [...modalLayers.value, {
      kind: "modal",
      id: "nested-confirm",
      close: () => { nestedClosed = true; },
    }];
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    await flushPromises();
    expect(wrapper.emitted("close")).toBeUndefined();
    expect(nestedClosed).toBe(false);

    modalLayers.value = modalLayers.value.filter((layer) => layer.id !== "nested-confirm");
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    await flushPromises();
    expect(wrapper.emitted("close")).toHaveLength(1);
    wrapper.unmount();
    expect(document.activeElement).toBe(opener);
  });

  it("supports mobile grabber drag-to-close with a short-drag snap back", async () => {
    const { store, thread } = makeStore();
    const wrapper = track(mount(GroupSettingsDrawer, {
      attachTo: document.body,
      props: { store, scope, thread, policy: makePolicy(), view: "policy", locale: "zh" },
    }));
    await flushPromises();

    const grabber = document.body.querySelector<HTMLElement>('[data-test="group-settings-drawer-grabber"]')!;
    const drawer = document.body.querySelector<HTMLElement>('[data-test="group-settings-drawer"]')!;
    grabber.dispatchEvent(pointerEvent("pointerdown", { clientY: 100, pointerId: 1 }));
    grabber.dispatchEvent(pointerEvent("pointermove", { clientY: 140, pointerId: 1 }));
    await nextTick();
    expect(drawer.style.transform).toBe("translateY(40px)");
    grabber.dispatchEvent(pointerEvent("pointerup", { clientY: 140, pointerId: 1 }));
    await nextTick();
    expect(drawer.style.transform).toBe("");
    expect(wrapper.emitted("close")).toBeUndefined();

    grabber.dispatchEvent(pointerEvent("pointerdown", { clientY: 100, pointerId: 2 }));
    grabber.dispatchEvent(pointerEvent("pointermove", { clientY: 220, pointerId: 2 }));
    grabber.dispatchEvent(pointerEvent("pointerup", { clientY: 220, pointerId: 2 }));
    await flushPromises();
    expect(wrapper.emitted("close")).toHaveLength(1);
  });

  it("does not dismiss the drawer when its add-member dialog is open", async () => {
    const { store, thread } = makeStore();
    const wrapper = track(mount(GroupSettingsDrawer, {
      attachTo: document.body,
      props: { store, scope, thread, policy: makePolicy(), view: "members", locale: "en" },
    }));
    await flushPromises();
    document.body.querySelector<HTMLButtonElement>('[data-test="group-member-add-open"]')?.click();
    await flushPromises();
    const dialog = document.body.querySelector('[data-test="group-member-dialog"]');
    expect(dialog).not.toBeNull();
    document.body.querySelector<HTMLElement>('[data-test="group-settings-drawer-backdrop"]')?.click();
    await flushPromises();
    expect(wrapper.emitted("close")).toBeUndefined();
    document.body.querySelector<HTMLButtonElement>('[data-test="group-member-dialog-close"]')?.click();
    await flushPromises();
    expect(document.body.querySelector('[data-test="group-settings-drawer"]')).not.toBeNull();
  });
});
