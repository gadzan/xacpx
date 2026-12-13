import { flushPromises, mount } from "@vue/test-utils";
import { beforeEach, describe, expect, it, vi } from "vitest";
import ScheduledTasksPanel from "../../components/ScheduledTasksPanel.vue";
import { fakeClient, makeThread } from "./helpers";
import { createThreadEngine } from "../../thread/store";
import { settleConfirm, useConfirmState } from "../../lib/use-confirm";

const confirmState = useConfirmState();

function thread(id: string, title: string, kind: "direct" | "session" = "session") {
  return makeThread({ id, title, kind, status: "active" });
}

function job(id: string, threadId: string, name: string, enabled = true, nextRunAt = 1_000_000) {
  return {
    id,
    name,
    threadId,
    text: `${name} instructions`,
    trigger: { type: "cron" as const, expression: "0 9 * * *" },
    nextRunAt,
    enabled,
  };
}

type TestJob = ReturnType<typeof job> & {
  lastDispatchedAt?: string | null;
  lastDispatchedTurnId?: string | null;
};

function schedulerStore(jobs: TestJob[], extra: Record<string, unknown> = {}) {
  const fake = fakeClient({
    "remote.instances.list": () => ({ instances: [{ instanceId: "i1", online: true, capabilities: [], name: "Machine" }] }),
      "threads.list": (input: unknown): { items: ReturnType<typeof thread>[] } => {
      const kind = (input as { kind?: string }).kind;
      return { items: [
        thread("bot-1", "Research Bot", "direct"),
        thread("session-1", "Project notes"),
        thread("session-2", "Other session"),
      ].filter((item) => !kind || item.kind === kind) };
    },
    "plugin.scheduler.list": () => ({ jobs }),
    "plugin.scheduler.create": () => ({ job: job("created", "session-1", "Created") }),
      "plugin.scheduler.toggle": (input: unknown): { job: ReturnType<typeof job> } => ({ job: { ...job("x", "session-1", "x"), id: (input as { id: string }).id, enabled: (input as { enabled: boolean }).enabled } }),
    "plugin.scheduler.delete": () => ({ ok: true }),
    ...extra,
  });
  return { fake, store: createThreadEngine(fake.client) };
}

async function acceptConfirm(ok = true): Promise<void> {
  await vi.waitFor(() => expect(confirmState.value).not.toBeNull());
  settleConfirm(ok);
  await flushPromises();
}

function deferred(): { promise: Promise<void>; release: () => void } {
  let release!: () => void;
  return { promise: new Promise<void>((resolve) => { release = resolve; }), release };
}

describe("ScheduledTasksPanel", () => {
  beforeEach(() => {
    if (confirmState.value) settleConfirm(false);
  });

  it("shows task ownership, filters by Bot or session, searches, and sorts stable tasks", async () => {
    const jobs = [
      job("bot-job", "bot-1", "Bot research", false, 3_000),
      job("session-job", "session-1", "Project report", true, 4_000),
      job("other-job", "session-2", "Other session", true, 2_000),
    ];
    const { store } = schedulerStore(jobs);
    const wrapper = mount(ScheduledTasksPanel, { props: { store, instanceId: "i1", locale: "en" } });
    await flushPromises();
    await flushPromises();

    expect(wrapper.text()).toContain("Research Bot · Bot");
    expect(wrapper.findAll('[data-test="scheduled-task"]')[0]!.text()).toContain("Other session");
    expect(wrapper.findAll('[data-test="scheduled-task"]').at(-1)!.text()).toContain("Bot research");
    expect(wrapper.text()).toContain("Paused");

    await wrapper.get('[data-test="scheduled-audience-filter"]').setValue("bot");
    expect(wrapper.findAll('[data-test="scheduled-task"]')).toHaveLength(1);
    expect(wrapper.get('[data-test="scheduled-task"]').text()).toContain("Bot research");

    await wrapper.get('[data-test="scheduled-audience-filter"]').setValue("session");
    expect(wrapper.findAll('[data-test="scheduled-task"]')).toHaveLength(2);
    await wrapper.get('[data-test="scheduled-search"]').setValue("project");
    expect(wrapper.findAll('[data-test="scheduled-task"]')).toHaveLength(1);
    expect(wrapper.get('[data-test="scheduled-task"]').text()).toContain("Project report");
    wrapper.unmount();
  });

  it("toggles a task, prevents reentry, applies server state, and rolls back failures", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    let attempts = 0;
    const { fake, store } = schedulerStore([job("job-1", "session-1", "Toggle me")], {
      "plugin.scheduler.toggle": async (input: unknown) => {
        attempts += 1;
        if (attempts === 1) { await gate; return { job: { ...job("job-1", "session-1", "Toggle me"), enabled: true } }; }
        if (attempts === 2) throw new Error("toggle failed");
        return { job: { ...job("job-1", "session-1", "Toggle me"), enabled: (input as { enabled: boolean }).enabled } };
      },
    });
    const wrapper = mount(ScheduledTasksPanel, { props: { store, instanceId: "i1" } });
    await flushPromises();
    await flushPromises();

    const toggle = wrapper.get('[data-test="scheduled-toggle"]');
    await toggle.trigger("click");
    await toggle.trigger("click");
    expect(attempts).toBe(1);
    expect((toggle.element as HTMLButtonElement).getAttribute("aria-checked")).toBe("false");
    expect((toggle.element as HTMLButtonElement).getAttribute("aria-checked")).not.toBeNull();
    release();
    await flushPromises();
    await flushPromises();
    expect(wrapper.get('[data-test="scheduled-toggle"]').attributes("aria-checked")).toBe("true");

    await wrapper.get('[data-test="scheduled-toggle"]').trigger("click");
    await flushPromises();
    expect(wrapper.get('[data-test="scheduled-toggle-error"]').text()).toContain("toggle failed");
    expect(wrapper.get('[data-test="scheduled-toggle"]').attributes("aria-checked")).toBe("true");
    expect(fake.calls.filter((call) => call.name === "plugin.scheduler.toggle")).toHaveLength(2);
    wrapper.unmount();
  });

  it.each([
    ["daily", { type: "cron", expression: "0 9 * * *" }],
    ["hourly", { type: "interval", ms: 3_600_000 }],
    ["once", { type: "once", at: expect.any(String) }],
    ["cron", { type: "cron", expression: "15 10 * * 1" }],
  ] as const)("creates a strictly shaped %s preset", async (preset, trigger) => {
    const { fake, store } = schedulerStore([]);
    const wrapper = mount(ScheduledTasksPanel, { props: { store, instanceId: "i1" } });
    await flushPromises();
    await flushPromises();
    await wrapper.get('[data-test="scheduled-create-toggle"]').trigger("click");
    await wrapper.get('[data-test="scheduled-thread"]').setValue("session-1");
    await wrapper.get('[data-test="scheduled-name"]').setValue("Preset task");
    await wrapper.get('[data-test="scheduled-text"]').setValue("Run the check");
    await wrapper.get('[data-test="scheduled-trigger"]').setValue(preset);
    if (preset === "once") await wrapper.get('[data-test="scheduled-once"]').setValue("2030-01-02T09:30");
    if (preset === "cron") await wrapper.get('[data-test="scheduled-cron"]').setValue("15 10 * * 1");
    await wrapper.get('[data-test="scheduled-composer"]').trigger("submit");
    await flushPromises();

    const created = fake.calls.find((call) => call.name === "plugin.scheduler.create");
    expect(created?.input).toEqual({
      threadId: "session-1",
      name: "Preset task",
      text: "Run the check",
      trigger,
    });
  expect(Object.keys(created?.input as object).sort()).toEqual(["name", "text", "threadId", "trigger"]);
    wrapper.unmount();
  });

  it("requires confirmation for deletion, honors cancel, deletes with owner routing, and protects instance changes", async () => {
    const gate = deferred();
    let deleteCalls = 0;
    const { fake, store } = schedulerStore([job("job-a", "session-1", "A task")], {
      "plugin.scheduler.list": (_input: unknown, routing?: { instanceId?: string }) => ({ jobs: routing?.instanceId === "i1" ? [job("job-a", "session-1", "A task")] : [] }),
      "plugin.scheduler.delete": async () => { deleteCalls += 1; await gate.promise; return { ok: true }; },
    });
    const wrapper = mount(ScheduledTasksPanel, { props: { store, instanceId: "i1" } });
    await flushPromises();
    await flushPromises();

    await wrapper.get('[data-test="scheduled-delete"]').trigger("click");
    await acceptConfirm(false);
    expect(deleteCalls).toBe(0);

    await wrapper.get('[data-test="scheduled-delete"]').trigger("click");
    await acceptConfirm(true);
    expect(deleteCalls).toBe(1);
    expect(fake.calls.find((call) => call.name === "plugin.scheduler.delete")?.routing).toEqual({ instanceId: "i1" });
    expect(fake.calls.find((call) => call.name === "plugin.scheduler.delete")?.input).toEqual({ id: "job-a" });
    gate.release();
    await flushPromises();
    expect(deleteCalls).toBe(1);
    wrapper.unmount();
  });

  it("protects an instance switch and unmount while scheduler work is in flight", async () => {
    const createGate = deferred();
    const createdOn = { value: "" };
    const { store } = schedulerStore([], {
      "remote.instances.list": () => ({ instances: [
        { instanceId: "i1", online: true, capabilities: [], name: "One" },
        { instanceId: "i2", online: true, capabilities: [], name: "Two" },
      ] }),
      "plugin.scheduler.create": async (_input: unknown, routing?: { instanceId?: string }) => {
        createdOn.value = routing?.instanceId ?? "";
        await createGate.promise;
        return { job: job("created", "session-1", "Created") };
      },
    });
    const wrapper = mount(ScheduledTasksPanel, { props: { store, instanceId: "i1" } });
    await flushPromises();
    await flushPromises();
    await wrapper.get('[data-test="scheduled-create-toggle"]').trigger("click");
    await wrapper.get('[data-test="scheduled-thread"]').setValue("session-1");
    await wrapper.get('[data-test="scheduled-text"]').setValue("Create once");
    await wrapper.get('[data-test="scheduled-composer"]').trigger("submit");
    expect(createdOn.value).toBe("i1");
    await wrapper.get('[data-test="scheduled-instance"]').setValue("i2");
    createGate.release();
    await flushPromises();
    expect((wrapper.get('[data-test="scheduled-instance"]').element as HTMLSelectElement).value).toBe("i2");
    wrapper.unmount();
  });

  it("renders disabled, empty, failed, and retry states", async () => {
    const disabled = schedulerStore([], { "plugin.scheduler.list": () => { throw Object.assign(new Error("unknown-rpc"), { code: "unknown-rpc" }); } });
    const disabledWrapper = mount(ScheduledTasksPanel, { props: { store: disabled.store, instanceId: "i1" } });
    await flushPromises();
    expect(disabledWrapper.find('[data-test="scheduler-disabled"]').exists()).toBe(true);
    disabledWrapper.unmount();

    const empty = schedulerStore([]);
    const emptyWrapper = mount(ScheduledTasksPanel, { props: { store: empty.store, instanceId: "i1" } });
    await flushPromises();
    expect(emptyWrapper.find('[data-test="scheduled-empty"]').exists()).toBe(true);
    emptyWrapper.unmount();

    let attempts = 0;
    const failed = schedulerStore([], {
      "plugin.scheduler.list": () => {
        attempts += 1;
        if (attempts === 1) throw new Error("network down");
        return { jobs: [] };
      },
    });
    const failedWrapper = mount(ScheduledTasksPanel, { props: { store: failed.store, instanceId: "i1" } });
    await flushPromises();
    expect(failedWrapper.get('[data-test="scheduled-error"]').text()).toContain("network down");
    await failedWrapper.get('[data-test="scheduled-retry"]').trigger("click");
    await flushPromises();
    expect(attempts).toBe(2);
    expect(failedWrapper.find('[data-test="scheduled-error"]').exists()).toBe(false);
    failedWrapper.unmount();
  });

  it("shows honest last-dispatched metadata and falls back cleanly when absent or null", async () => {
    const dispatchedAt = "2026-12-13T04:00:00.000Z";
    const harness = schedulerStore([
      { ...job("job-dispatched", "bot-1", "Daily check"), lastDispatchedAt: dispatchedAt, lastDispatchedTurnId: "turn-42" },
      { ...job("job-none", "session-1", "Fresh job"), lastDispatchedAt: null, lastDispatchedTurnId: null },
      job("job-legacy", "session-1", "Legacy daemon job"),
    ]);
    const wrapper = mount(ScheduledTasksPanel, { props: { store: harness.store, instanceId: "i1", locale: "zh-CN" } });
    await flushPromises();
    const lines = wrapper.findAll('[data-test="scheduled-last-dispatched"]').map((node) => node.text());
    expect(lines).toHaveLength(3);
    expect(lines[0]).toContain("最近派发");
    expect(lines[0]).toContain(new Date(dispatchedAt).toLocaleString("zh-CN"));
    expect(lines[1]).toBe("暂无派发记录");
    expect(lines[2]).toBe("暂无派发记录");
    wrapper.unmount();
  });
});
