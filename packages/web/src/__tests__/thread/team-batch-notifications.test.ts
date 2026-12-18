import { describe, expect, it, onTestFinished, vi } from "vitest";
import { mount } from "@vue/test-utils";
import { nextTick } from "vue";
import ToastHost from "../../components/ToastHost.vue";
import type { ThreadEngine } from "../../thread/store";
import { PluginUIHost } from "../../thread/plugin-ui";
import {
  readTeamTurnMarker,
  teamBatchToastMessage,
  type TeamReportMarker,
} from "../../thread/team-notifications";

type FixtureThread = { id: string; title: string };

function reportMarker(overrides: Partial<TeamReportMarker> = {}): TeamReportMarker {
  return {
    kind: "report",
    goalId: "goal-1",
    batchSeq: 1,
    leadThreadId: "lead-1",
    title: "发布验收流程",
    outcome: "completed",
    taskCount: 6,
    succeeded: 6,
    failed: 0,
    blocked: 0,
    ...overrides,
  };
}

function event(threadId: string, seq: number, payload: Record<string, unknown> = {}) {
  return {
    type: "thread.event",
    instanceId: "local",
    threadId,
    event: {
      id: `event-${threadId}-${seq}`,
      threadId,
      seq,
      kind: "lifecycle",
      turnId: `turn-${threadId}-${seq}`,
      payload: {
        action: "turn.settled",
        status: "completed",
        turnStatus: "completed",
        turnTerminal: true,
        ...payload,
      },
      createdAt: "2026-12-18T00:00:00.000Z",
    },
  } as never;
}

function toastFixture(options: { locale?: string; threads?: FixtureThread[] } = {}) {
  const listeners = new Set<(value: unknown) => void>();
  const threads = (options.threads ?? [
    { id: "lead-1", title: "Lead session" },
    { id: "normal-1", title: "Normal chat" },
    { id: "task-1", title: "Developer" },
    { id: "legacy-task", title: "Legacy role" },
  ]).map((thread) => ({ ...thread, instanceId: "local", threadId: thread.id }));
  const store = {
    pane: () => undefined,
    data: { recentThreads: threads },
    threadsFor: () => threads,
    instanceNameFor: () => "Gadzan-LEGION",
    subscribe: (listener: (value: unknown) => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  } as unknown as ThreadEngine;
  const host = new PluginUIHost({
    store,
    safeMode: false,
    getState: () => ({ safeMode: false, activeScope: null, activeView: null, locale: options.locale ?? "zh", theme: "light" }),
  });
  const wrapper = mount(ToastHost, {
    props: { store, host, locale: options.locale ?? "zh", activeScope: null },
    attachTo: document.body,
  });
  onTestFinished(() => {
    wrapper.unmount();
    host.dispose();
    document.body.innerHTML = "";
  });
  return {
    wrapper,
    host,
    emit: async (value: unknown) => {
      for (const listener of listeners) listener(value);
      await nextTick();
      await nextTick();
    },
  };
}

describe("team batch notification attribution", () => {
  it("recognizes a valid report marker and rejects partial team metadata without treating it as ordinary", () => {
    expect(readTeamTurnMarker({ metadata: { source: "scheduler" } })).toEqual({ present: false });
    expect(readTeamTurnMarker({ metadata: { team: reportMarker() } })).toEqual({
      present: true,
      marker: reportMarker(),
    });
    expect(readTeamTurnMarker({
      metadata: { team: { ...reportMarker(), taskCount: 6, succeeded: 2, failed: 2, blocked: 1 } },
    })).toEqual({ present: true, marker: null });
    expect(readTeamTurnMarker({ metadata: { team: { kind: "report", goalId: "goal-1" } } }))
      .toEqual({ present: true, marker: null });
    expect(readTeamTurnMarker({ metadata: { team: "broken" } })).toEqual({ present: true, marker: null });
  });

  it("builds one summary line from verified counts", () => {
    expect(teamBatchToastMessage(reportMarker(), true)).toBe("发布验收流程 · 6 个任务完成");
    expect(teamBatchToastMessage(reportMarker({
      outcome: "failed", succeeded: 3, failed: 2, blocked: 1,
    }), true)).toBe("发布验收流程 · 6 个任务：3 完成，2 失败，1 受阻");
    expect(teamBatchToastMessage({ ...reportMarker({ outcome: "failed", succeeded: 4, failed: 1, blocked: 1, taskCount: 6 }) }, false))
      .toBe("发布验收流程 · 6 tasks: 4 completed, 1 failed, 1 blocked");
  });
});

describe("ToastHost team batch notifications", () => {
  it("suppresses per-task and legacy internal completion toasts while normal background turns still notify", async () => {
    const { emit } = toastFixture();
    await emit(event("task-1", 1, {
      threadInternal: true,
      metadata: { team: { kind: "task", goalId: "goal-1", batchSeq: 1, leadThreadId: "lead-1" } },
    }));
    expect(document.querySelectorAll('[data-test="global-toast"]')).toHaveLength(0);

    await emit(event("legacy-task", 2, { threadInternal: true }));
    expect(document.querySelectorAll('[data-test="global-toast"]')).toHaveLength(0);

    await emit(event("normal-1", 3));
    const toasts = document.querySelectorAll<HTMLElement>('[data-test="global-toast"]');
    expect(toasts).toHaveLength(1);
    expect(toasts[0]!.textContent).toContain("Normal chat · 运行完成");
  });

  it("replaces consecutive batches with one team summary and opens the owner batch from the toast", async () => {
    const { wrapper, emit, host } = toastFixture();
    await emit(event("task-1", 1, {
      metadata: { team: { kind: "task", goalId: "goal-1", batchSeq: 1, leadThreadId: "lead-1" } },
    }));
    await emit(event("lead-1", 2, { metadata: { team: reportMarker() } }));
    let toasts = document.querySelectorAll<HTMLElement>('[data-test="global-toast"]');
    const slot = toasts[0]!;
    expect(slot.textContent).toContain("发布验收流程 · 6 个任务完成");
    expect(slot.classList.contains("is-success")).toBe(true);
    expect(slot.classList.contains("is-team-batch")).toBe(true);

    await emit(event("lead-1", 3, { metadata: { team: reportMarker() } }));
    expect(document.querySelectorAll('[data-test="global-toast"]')).toHaveLength(1);

    await emit(event("lead-1", 4, {
      metadata: { team: reportMarker({ batchSeq: 2, outcome: "failed", succeeded: 3, failed: 2, blocked: 1 }) },
    }));
    toasts = document.querySelectorAll<HTMLElement>('[data-test="global-toast"]');
    expect(toasts).toHaveLength(1);
    expect(toasts[0]).toBe(slot);
    expect(toasts[0]!.textContent).toContain("发布验收流程 · 6 个任务：3 完成，2 失败，1 受阻");
    expect(toasts[0]!.classList.contains("is-error")).toBe(true);
    expect(document.querySelectorAll('[data-test="global-toast"]')).toHaveLength(1);

    const open = document.querySelector<HTMLButtonElement>('[data-test="global-toast-open"]');
    expect(open?.textContent).toContain("查看");
    open?.click();
    await nextTick();
    expect(wrapper.emitted("open-team")).toEqual([[
      { scope: { instanceId: "local", threadId: "lead-1" }, goalId: "goal-1", batchSeq: 2 },
    ]]);
    expect(host.toasts.value).toHaveLength(0);
  });

  it("stays silent for the active session, mismatched owners, and incomplete team metadata", async () => {
    const { wrapper, emit } = toastFixture();
    await wrapper.setProps({ activeScope: { instanceId: "local", threadId: "lead-1" } });
    await emit(event("lead-1", 1, { metadata: { team: reportMarker() } }));
    expect(document.querySelectorAll('[data-test="global-toast"]')).toHaveLength(0);

    await wrapper.setProps({ activeScope: null });
    await emit(event("lead-1", 2, { metadata: { team: reportMarker() } }));
    expect(document.querySelectorAll('[data-test="global-toast"]')).toHaveLength(0);

    await emit(event("normal-1", 3, {
      metadata: { team: reportMarker({ leadThreadId: "lead-1", taskCount: 6, succeeded: 5, failed: 0, blocked: 0 }) },
    }));
    expect(document.querySelectorAll('[data-test="global-toast"]')).toHaveLength(0);

    await emit(event("normal-1", 4));
    expect(document.querySelectorAll('[data-test="global-toast"]')).toHaveLength(1);
  });

  it("anchors the team toast above the measured composer without moving the normal toast host", async () => {
    const originalHeight = window.innerHeight;
    Object.defineProperty(window, "innerHeight", { configurable: true, value: 844 });
    onTestFinished(() => { Object.defineProperty(window, "innerHeight", { configurable: true, value: originalHeight }); });
    const rect = { x: 0, y: 707.8, width: 390, height: 136.2, top: 707.8, right: 390, bottom: 844, left: 0, toJSON() {} };
    const composer = document.createElement("div");
    composer.setAttribute("data-test", "thread-composer");
    composer.getBoundingClientRect = () => rect as unknown as DOMRect;
    document.body.appendChild(composer);

    const { emit } = toastFixture();
    await emit(event("lead-1", 1, { metadata: { team: reportMarker() } }));
    const teamHost = document.querySelector<HTMLElement>('[data-test="global-toast-host-team"]');
    const normalHost = document.querySelector<HTMLElement>('[data-test="global-toast-host"]');
    expect(teamHost?.style.getPropertyValue("--team-toast-bottom")).toBe("145px");
    expect(normalHost?.style.getPropertyValue("--team-toast-bottom")).toBe("");

    rect.y = 776;
    rect.top = 776;
    rect.height = 68;
    window.dispatchEvent(new Event("resize"));
    await nextTick();
    expect(teamHost?.style.getPropertyValue("--team-toast-bottom")).toBe("76px");
  });

  it("ignores a late older batch report for the same goal after a newer batch summary", async () => {
    const { wrapper, emit } = toastFixture();
    await emit(event("lead-1", 1, {
      metadata: { team: reportMarker({ batchSeq: 2, outcome: "completed" }) },
    }));
    let toasts = document.querySelectorAll<HTMLElement>('[data-test="global-toast"]');
    expect(toasts).toHaveLength(1);
    expect(toasts[0]!.textContent).toContain("发布验收流程 · 6 个任务完成");

    await emit(event("lead-1", 2, {
      metadata: { team: reportMarker({ batchSeq: 1, outcome: "failed", succeeded: 3, failed: 2, blocked: 1 }) },
    }));
    toasts = document.querySelectorAll<HTMLElement>('[data-test="global-toast"]');
    expect(toasts).toHaveLength(1);
    expect(toasts[0]!.textContent).toContain("发布验收流程 · 6 个任务完成");
    expect(toasts[0]!.classList.contains("is-success")).toBe(true);

    document.querySelector<HTMLButtonElement>('[data-test="global-toast-open"]')?.click();
    await nextTick();
    expect(wrapper.emitted("open-team")).toEqual([[{
      scope: { instanceId: "local", threadId: "lead-1" },
      goalId: "goal-1",
      batchSeq: 2,
    }]]);
  });

  it("stacks the team summary above visible normal toasts instead of sharing their anchor", async () => {
    const originalHeight = window.innerHeight;
    Object.defineProperty(window, "innerHeight", { configurable: true, value: 900 });
    onTestFinished(() => { Object.defineProperty(window, "innerHeight", { configurable: true, value: originalHeight }); });
    const { emit } = toastFixture();
    await emit(event("normal-1", 1));
    const normalHost = document.querySelector<HTMLElement>('[data-test="global-toast-host"]')!;
    const rect = { x: 1028, y: 718, width: 400, height: 46, top: 718, right: 1428, bottom: 764, left: 1028, toJSON() {} };
    normalHost.getBoundingClientRect = () => rect as unknown as DOMRect;
    window.dispatchEvent(new Event("resize"));
    await nextTick();
    await nextTick();

    await emit(event("lead-1", 2, { metadata: { team: reportMarker() } }));
    const teamHost = document.querySelector<HTMLElement>('[data-test="global-toast-host-team"]');
    expect(teamHost?.style.getPropertyValue("--team-toast-bottom")).toBe("188px");
    expect(normalHost.style.getPropertyValue("--team-toast-bottom")).toBe("");
    expect(document.querySelectorAll('[data-test="global-toast"]')).toHaveLength(2);
  });

  it("withdraws the team summary immediately while the sheet hide state is active and restores it after", async () => {
    const { wrapper, emit } = toastFixture();
    await emit(event("lead-1", 1, { metadata: { team: reportMarker() } }));
    const team = () => document.querySelectorAll<HTMLElement>('[data-test="global-toast"][data-team-batch="true"]');
    expect(team()).toHaveLength(1);
    expect(team()[0]!.textContent).toContain("发布验收流程 · 6 个任务完成");

    await wrapper.setProps({ hideTeamToasts: true });
    await nextTick();
    expect(team()).toHaveLength(0);
    expect(document.querySelector('[data-test="global-toast-leave-active"]')).toBeNull();

    await wrapper.setProps({ hideTeamToasts: false });
    await nextTick();
    await nextTick();
    expect(team()).toHaveLength(1);
    expect(team()[0]!.textContent).toContain("发布验收流程 · 6 个任务完成");
  });

  it("hides the team summary immediately when the composer leaves no safe space and restores it while valid", async () => {
    const originalHeight = window.innerHeight;
    Object.defineProperty(window, "innerHeight", { configurable: true, value: 844 });
    onTestFinished(() => { Object.defineProperty(window, "innerHeight", { configurable: true, value: originalHeight }); });
    const rect = { x: 0, y: 707.8, width: 390, height: 136.2, top: 707.8, right: 390, bottom: 844, left: 0, toJSON() {} };
    const composer = document.createElement("div");
    composer.setAttribute("data-test", "thread-composer");
    composer.getBoundingClientRect = () => rect as unknown as DOMRect;
    document.body.appendChild(composer);
    const { emit, host } = toastFixture();
    await emit(event("lead-1", 1, { metadata: { team: reportMarker() } }));
    expect(document.querySelectorAll('[data-test="global-toast"][data-team-batch="true"]')).toHaveLength(1);

    rect.top = 60; rect.y = 60; rect.height = 120;
    window.dispatchEvent(new Event("resize"));
    await nextTick();
    await nextTick();
    expect(document.querySelectorAll('[data-test="global-toast"][data-team-batch="true"]')).toHaveLength(0);
    expect(host.toasts.value.some((toast) => toast.key?.startsWith("team-batch:"))).toBe(true);

    rect.top = 707.8; rect.y = 707.8; rect.height = 136.2;
    window.dispatchEvent(new Event("resize"));
    await nextTick();
    await nextTick();
    const restored = document.querySelectorAll<HTMLElement>('[data-test="global-toast"][data-team-batch="true"]');
    expect(restored).toHaveLength(1);
    expect(restored[0]!.textContent).toContain("发布验收流程 · 6 个任务完成");
  });

  it("re-anchors the team summary when the composer layout DOM mutates without a resize event", async () => {
    const originalHeight = window.innerHeight;
    Object.defineProperty(window, "innerHeight", { configurable: true, value: 844 });
    onTestFinished(() => { Object.defineProperty(window, "innerHeight", { configurable: true, value: originalHeight }); });
    const rect = { x: 0, y: 707.8, width: 390, height: 136.2, top: 707.8, right: 390, bottom: 844, left: 0, toJSON() {} };
    const composer = document.createElement("div");
    composer.setAttribute("data-test", "thread-composer");
    composer.getBoundingClientRect = () => rect as unknown as DOMRect;
    document.body.appendChild(composer);
    const { emit } = toastFixture();
    await emit(event("lead-1", 1, { metadata: { team: reportMarker() } }));
    const teamHost = document.querySelector<HTMLElement>('[data-test="global-toast-host-team"]');
    expect(teamHost?.style.getPropertyValue("--team-toast-bottom")).toBe("145px");

    rect.top = 671.8; rect.y = 671.8; rect.height = 172.2;
    composer.classList.add("is-expanded");
    await nextTick();
    await nextTick();
    expect(teamHost?.style.getPropertyValue("--team-toast-bottom")).toBe("181px");
  });
});
