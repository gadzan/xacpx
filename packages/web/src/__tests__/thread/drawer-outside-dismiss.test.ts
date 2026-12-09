import { nextTick } from "vue";
import { flushPromises, mount } from "@vue/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import ConfirmDialog from "../../components/ConfirmDialog.vue";
import ScheduledTasksPanel from "../../components/ScheduledTasksPanel.vue";
import TraceOverlayDrawer from "../../components/TraceOverlayDrawer.vue";
import { backInFlight, modalLayers, pushModal } from "../../lib/mobile-back";
import { settleConfirm, useConfirmState } from "../../lib/use-confirm";
import { createThreadEngine } from "../../thread/store";
import { fakeClient, makeThread, makeTurn } from "./helpers";

const confirmState = useConfirmState();
const parse = (id: string) => `[data-test="${id}"]`;

function schedulerStore(extra: Record<string, unknown> = {}) {
  const fake = fakeClient({
    "remote.instances.list": () => ({ instances: [{ instanceId: "i1", online: true, capabilities: [], name: "Machine" }] }),
    "threads.list": () => ({ items: [] }),
    "plugin.scheduler.list": () => ({
      jobs: [{
        id: "job-1",
        name: "Nightly report",
        threadId: "t1",
        text: "Summarize the day",
        trigger: { type: "cron", expression: "0 9 * * *" },
        nextRunAt: 1_000_000,
        enabled: true,
      }],
    }),
    "plugin.scheduler.delete": () => ({ ok: true }),
    ...extra,
  });
  return createThreadEngine(fake.client);
}

function traceStore() {
  const fake = fakeClient({
    "plugin.trace.runDetail": () => ({
      detail: {
        turn: {
          id: "turn-1",
          threadId: "t1",
          status: "running",
          createdAt: "2026-12-04T00:00:00.000Z",
          updatedAt: "2026-12-04T00:00:01.000Z",
          durationMs: 1200,
        },
        members: [],
        toolSteps: [],
        pendingInteractions: [],
      },
    }),
    "turns.runs.list": () => ({ items: [makeTurn("t1", { id: "turn-1", state: "running" })], hasMore: false }),
  });
  const store = createThreadEngine(fake.client);
  store.setRecentNamespace("relay:alice");
  return store;
}

afterEach(() => {
  if (confirmState.value) settleConfirm(false);
  backInFlight.value = false;
  Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: 1280 });
  window.dispatchEvent(new Event("resize"));
});

describe("drawer outside dismiss", () => {
  it("renders a desktop scrim for TraceOverlayDrawer and closes from it", async () => {
    Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: 1440 });
    window.dispatchEvent(new Event("resize"));
    const store = traceStore();
    const wrapper = mount(TraceOverlayDrawer, {
      props: { open: true, store, scope: { instanceId: "i1", threadId: "t1" }, thread: makeThread({ id: "t1" }), turnId: "turn-1", locale: "en" },
      attachTo: document.body,
    });
    await flushPromises();

    const panel = document.querySelector(parse("trace-overlay-drawer"));
    const backdrop = document.querySelector(parse("sheet-backdrop"));
    expect(panel?.classList.contains("is-desktop")).toBe(true);
    expect(backdrop?.classList.contains("is-desktop")).toBe(true);
    (backdrop as HTMLElement).click();
    await nextTick();
    expect(wrapper.emitted("close")).toHaveLength(1);

    wrapper.unmount();
  });

  it("still closes a desktop sheet when mobile back is already in flight", async () => {
    Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: 1440 });
    window.dispatchEvent(new Event("resize"));
    backInFlight.value = true;
    const store = traceStore();
    const wrapper = mount(TraceOverlayDrawer, {
      props: { open: true, store, scope: { instanceId: "i1", threadId: "t1" }, thread: makeThread({ id: "t1" }), turnId: "turn-1", locale: "en" },
      attachTo: document.body,
    });
    await flushPromises();

    (document.querySelector(parse("sheet-backdrop")) as HTMLElement).click();
    await nextTick();
    expect(wrapper.emitted("close")).toHaveLength(1);
    backInFlight.value = false;
    wrapper.unmount();
  });

  it("closes ScheduledTasksPanel from its backdrop and Escape", async () => {
    const store = schedulerStore();
    const wrapper = mount(ScheduledTasksPanel, { props: { store, instanceId: "i1", locale: "en" }, attachTo: document.body });
    await flushPromises();

    expect(document.querySelector(parse("scheduled-tasks-backdrop"))).not.toBeNull();
    (document.querySelector(parse("scheduled-tasks-backdrop")) as HTMLElement).click();
    await nextTick();
    expect(wrapper.emitted("close")).toHaveLength(1);

    wrapper.unmount();
    const second = mount(ScheduledTasksPanel, { props: { store, instanceId: "i1", locale: "en" }, attachTo: document.body });
    await flushPromises();
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await nextTick();
    expect(second.emitted("close")).toHaveLength(1);
    second.unmount();
  });

  it("lets Escape close only the nested confirm and keep ScheduledTasksPanel open", async () => {
    const store = schedulerStore();
    const wrapper = mount(ScheduledTasksPanel, { props: { store, instanceId: "i1", locale: "en" }, attachTo: document.body });
    const confirmHost = mount(ConfirmDialog, { attachTo: document.body });
    await flushPromises();

    (document.querySelector(parse("scheduled-delete")) as HTMLElement).click();
    await vi.waitFor(() => expect(confirmState.value).not.toBeNull());
    await nextTick();
    (document.querySelector(parse("scheduled-tasks-close")) as HTMLElement).dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await flushPromises();

    expect(confirmState.value).toBeNull();
    expect(wrapper.emitted("close")).toBeUndefined();
    expect(document.querySelector(parse("scheduled-tasks-panel"))).not.toBeNull();

    confirmHost.unmount();
    wrapper.unmount();
  });

  it("reuses the shell back-stack layer instead of stacking a second one", async () => {
    const remove = pushModal({ id: "scheduled-tasks", close: () => {}, mobileOnly: false });
    const store = schedulerStore();
    const wrapper = mount(ScheduledTasksPanel, { props: { store, instanceId: "i1", locale: "en" }, attachTo: document.body });
    await flushPromises();

    expect(modalLayers.value.filter((layer) => layer.id === "scheduled-tasks" || layer.id === "scheduled-tasks-panel")).toHaveLength(1);
    expect(document.body.style.overflow).toBe("hidden");

    remove();
    wrapper.unmount();
    expect(document.body.style.overflow).not.toBe("hidden");
  });

  it("traps Tab inside the drawer and restores the trigger on close", async () => {
    const trigger = document.createElement("button");
    trigger.textContent = "Open tasks";
    document.body.append(trigger);
    trigger.focus();
    const store = schedulerStore();
    const wrapper = mount(ScheduledTasksPanel, { props: { store, instanceId: "i1", locale: "en" }, attachTo: document.body });
    await flushPromises();

    expect(document.activeElement).toBe(document.querySelector(parse("scheduled-tasks-close")));
    const last = document.querySelector(parse("scheduled-delete")) as HTMLElement;
    last.focus();
    last.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true }));
    expect(document.activeElement).toBe(document.querySelector(parse("scheduled-tasks-close")));

    wrapper.unmount();
    expect(document.activeElement).toBe(trigger);
    trigger.remove();
  });
});
