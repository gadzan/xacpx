import { afterEach, describe, expect, it } from "vitest";
import { flushPromises, mount, type VueWrapper } from "@vue/test-utils";
import { nextTick } from "vue";
import type { Thread } from "@ganglion/xacpx-relay-protocol";
import BotSettingsDrawer from "../../components/BotSettingsDrawer.vue";
import ThreadPane from "../../thread/ThreadPane.vue";
import { createThreadEngine } from "../../thread/store";
import { modalLayers } from "../../lib/mobile-back";
import { fakeClient, makeThread, makeWorkspace } from "./helpers";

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

function botThread(overrides: Partial<Thread> = {}): Thread {
  return makeThread({
    id: "t1",
    kind: "direct",
    title: "Helper Bot",
    profileId: "pf-1",
    workspaceId: "w1",
    settings: { persona: "Reviews diffs" },
    ...overrides,
  });
}

function makeStore(handlers: Record<string, (input: unknown) => unknown> = {}, thread = botThread()) {
  const fake = fakeClient({
    "threads.get": () => ({ thread, members: [], policy: null }),
    "threads.timeline.get": () => ({ events: [], hasMore: false, clearEpoch: 0, revision: 1 }),
    "threads.list": () => ({ items: [thread], hasMore: false }),
    "workspaces.list": () => ({ items: [makeWorkspace("w1", { name: "app", cwd: "/repo/app" })] }),
    "remote.agents.list": () => ({ agents: [{ name: "codex", driver: "codex" }] }),
    "runtime.models": () => ({ models: [{ modelId: "gpt-5", name: "GPT-5" }] }),
    "runtime.capabilities": () => ({ capabilities: { efforts: ["low", "high"] } }),
    "plugin.bots.update": (input) => ({ thread: { ...thread, title: (input as { name?: string }).name ?? thread.title } }),
    "plugin.topics.list": () => ({ topics: [] }),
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

describe("BotSettingsDrawer", () => {
  it("teleports Bot settings into an overlay dialog drawer rather than embedding inline in ThreadPane", async () => {
    const { store, thread } = makeStore();
    const wrapper = track(mount(ThreadPane, {
      attachTo: document.body,
      props: { store, scope, locale: "zh", autoLoad: false },
    }));
    await flushPromises();

    // Open Bot settings from header button
    await wrapper.get('[data-test="thread-persona"]').trigger("click");
    await flushPromises();

    // Not embedded inline inside .thread-pane
    expect(wrapper.find('[data-test="thread-persona-panel"]').exists()).toBe(false);

    // Rendered in body as a modal drawer dialog containing BotEditPanel
    const drawer = document.body.querySelector<HTMLElement>('[data-test="bot-settings-drawer"]');
    expect(drawer).not.toBeNull();
    expect(drawer?.getAttribute("role")).toBe("dialog");
    expect(drawer?.getAttribute("aria-modal")).toBe("true");
    expect(drawer?.querySelector('[data-test="thread-persona-panel"]')).not.toBeNull();
    expect(drawer?.textContent).toContain(thread.title);

    // Backdrop click closes the drawer cleanly
    const backdrop = document.body.querySelector<HTMLElement>('[data-test="bot-settings-drawer-backdrop"]');
    expect(backdrop).not.toBeNull();
    backdrop?.click();
    await flushPromises();
    expect(document.body.querySelector('[data-test="bot-settings-drawer"]')).toBeNull();
  });

  it("closes on Escape and restores focus, while leaving nested modals in control of Escape", async () => {
    const { store, thread } = makeStore();
    const opener = document.createElement("button");
    opener.textContent = "Open";
    document.body.appendChild(opener);
    opener.focus();

    const wrapper = track(mount(BotSettingsDrawer, {
      attachTo: document.body,
      props: { store, scope, thread, locale: "en" },
    }));
    await flushPromises();

    // Simulate a nested modal (e.g. BotRemovalDialog or ConfirmDialog) mounted above the drawer
    let nestedClosed = false;
    modalLayers.value = [
      ...modalLayers.value,
      { kind: "modal", id: "nested-dialog", close: () => { nestedClosed = true; } },
    ];
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    await flushPromises();
    expect(wrapper.emitted("close")).toBeUndefined();
    expect(nestedClosed).toBe(false);

    // Remove nested layer; now Escape closes the drawer
    modalLayers.value = modalLayers.value.filter((layer) => layer.id !== "nested-dialog");
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    await flushPromises();
    expect(wrapper.emitted("close")).toHaveLength(1);

    wrapper.unmount();
    expect(document.activeElement).toBe(opener);
  });

  it("closes via BotEditPanel close button and flushes pending edits on backdrop close", async () => {
    const { fake, store, thread } = makeStore();

    const wrapper = track(mount(BotSettingsDrawer, {
      attachTo: document.body,
      props: { store, scope, thread, locale: "en" },
    }));
    await flushPromises();

    const closeBtn = document.body.querySelector<HTMLButtonElement>('[data-test="bot-edit-close"]');
    expect(closeBtn).not.toBeNull();
    closeBtn?.click();
    await flushPromises();
    expect(wrapper.emitted("close")).toHaveLength(1);
    wrapper.unmount();

    // Reopen, edit name without waiting for debounce, then close via backdrop + unmount
    const wrapper2 = track(mount(BotSettingsDrawer, {
      attachTo: document.body,
      props: { store, scope, thread, locale: "en" },
    }));
    await flushPromises();
    document.body.querySelector<HTMLButtonElement>('[data-test="bot-settings-nav-profile"]')?.click();
    await flushPromises();
    const input = document.body.querySelector<HTMLInputElement>('[data-test="bot-edit-name"]')!;
    expect(input).not.toBeNull();
    input.value = "Updated Drawer Bot";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await nextTick();

    document.body.querySelector<HTMLElement>('[data-test="bot-settings-drawer-backdrop"]')?.click();
    await flushPromises();
    expect(wrapper2.emitted("close")).toHaveLength(1);
    wrapper2.unmount();
    await flushPromises();

    expect(fake.calls.some((call) => call.name === "plugin.bots.update" && (call.input as { name?: string }).name === "Updated Drawer Bot")).toBe(true);
  });

  it("supports mobile swipe-down on the grabber (>88px closes, short drag snaps back)", async () => {
    const { store, thread } = makeStore();

    const wrapper = track(mount(BotSettingsDrawer, {
      attachTo: document.body,
      props: { store, scope, thread, locale: "zh" },
    }));
    await flushPromises();

    const grabber = document.body.querySelector<HTMLElement>('[data-test="bot-settings-drawer-grabber"]')!;
    const drawer = document.body.querySelector<HTMLElement>('[data-test="bot-settings-drawer"]')!;

    // Short drag (40px) does not close and snaps back
    grabber.dispatchEvent(pointerEvent("pointerdown", { clientY: 100, pointerId: 1 }));
    grabber.dispatchEvent(pointerEvent("pointermove", { clientY: 140, pointerId: 1 }));
    await nextTick();
    expect(drawer.style.transform).toBe("translateY(40px)");
    grabber.dispatchEvent(pointerEvent("pointerup", { clientY: 140, pointerId: 1 }));
    await nextTick();
    expect(drawer.style.transform).toBe("");
    expect(wrapper.emitted("close")).toBeUndefined();

    // Long drag (120px > 88px) closes the drawer
    grabber.dispatchEvent(pointerEvent("pointerdown", { clientY: 100, pointerId: 2 }));
    grabber.dispatchEvent(pointerEvent("pointermove", { clientY: 220, pointerId: 2 }));
    await nextTick();
    grabber.dispatchEvent(pointerEvent("pointerup", { clientY: 220, pointerId: 2 }));
    await flushPromises();
    expect(wrapper.emitted("close")).toHaveLength(1);
  });

  it("closes the drawer when ThreadPane switches to another thread", async () => {
    const bot1 = botThread({ id: "t1", title: "Bot One" });
    const bot2 = botThread({ id: "t2", title: "Bot Two" });
    const fake = fakeClient({
      "threads.get": (input) => {
        const id = (input as { threadId: string }).threadId;
        return { thread: id === "t2" ? bot2 : bot1, members: [], policy: null };
      },
      "threads.timeline.get": () => ({ events: [], hasMore: false, clearEpoch: 0, revision: 1 }),
      "threads.list": () => ({ items: [bot1, bot2], hasMore: false }),
      "workspaces.list": () => ({ items: [] }),
      "remote.agents.list": () => ({ agents: [{ name: "codex", driver: "codex" }] }),
      "runtime.models": () => ({ models: [] }),
      "runtime.capabilities": () => ({ capabilities: {} }),
      "plugin.topics.list": () => ({ topics: [] }),
    });
    const store = createThreadEngine(fake.client);
    store.ensurePane({ instanceId: "i1", threadId: "t1" });
    store.pane({ instanceId: "i1", threadId: "t1" })!.thread = bot1;
    store.ensurePane({ instanceId: "i1", threadId: "t2" });
    store.pane({ instanceId: "i1", threadId: "t2" })!.thread = bot2;

    const wrapper = track(mount(ThreadPane, {
      attachTo: document.body,
      props: { store, scope: { instanceId: "i1", threadId: "t1" }, locale: "en", autoLoad: false },
    }));
    await flushPromises();

    await wrapper.get('[data-test="thread-persona"]').trigger("click");
    await flushPromises();
    expect(document.body.querySelector('[data-test="bot-settings-drawer"]')).not.toBeNull();

    await wrapper.setProps({ scope: { instanceId: "i1", threadId: "t2" } });
    await flushPromises();
    expect(document.body.querySelector('[data-test="bot-settings-drawer"]')).toBeNull();
  });
});
