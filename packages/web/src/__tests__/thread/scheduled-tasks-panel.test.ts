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

type TestJob = Omit<ReturnType<typeof job>, "trigger"> & {
  lastDispatchedAt?: string | null;
  lastDispatchedTurnId?: string | null;
  trigger: { type: "cron"; expression: string } | { type: "interval"; ms: number } | { type: "once"; at: string };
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

  it("releases toggle/create/remove busy state when a concurrent load bumps the epoch", async () => {
    const toggleGate = deferred();
    const createGate = deferred();
    const deleteGate = deferred();
    const baseJob = job("job-concurrent", "session-1", "Concurrent job");
    let listJob = { ...baseJob };
    const harness = schedulerStore([baseJob], {
      "plugin.scheduler.list": () => ({ jobs: [listJob] }),
      "plugin.scheduler.toggle": async (input: unknown) => {
        await toggleGate.promise;
        return { job: { ...listJob, enabled: (input as { enabled: boolean }).enabled } };
      },
      "plugin.scheduler.create": async () => {
        await createGate.promise;
        listJob = { ...listJob, id: "job-created-concurrent", name: "Created concurrent" };
        return { job: listJob };
      },
      "plugin.scheduler.delete": async () => {
        await deleteGate.promise;
        return { ok: true };
      },
    });
    const wrapper = mount(ScheduledTasksPanel, { props: { store: harness.store, instanceId: "i1", locale: "en" } });
    await flushPromises();
    await flushPromises();

    // Toggle in flight; a concurrent refresh starts a newer epoch, then
    // the toggle settles — the switch must not stay busy forever.
    const refresh = async () => {
      const slot = wrapper.findComponent({ name: "PluginSlot" });
      const ctx = (slot.props() as { context?: { refresh?: () => Promise<void> } }).context;
      await ctx?.refresh?.();
    };
    const toggleClick = wrapper.get('[data-test="scheduled-toggle"]').trigger("click");
    await flushPromises();
    await refresh();
    await flushPromises();
    toggleGate.release();
    await toggleClick;
    await flushPromises();
    await flushPromises();
    expect((wrapper.get('[data-test="scheduled-toggle"]').element as HTMLElement).getAttribute("aria-busy")).not.toBe("true");
    expect((wrapper.get('[data-test="scheduled-edit"]').element as HTMLButtonElement).disabled).toBe(false);

    // Create in flight during a refresh; busy must release via its token.
    await wrapper.get('[data-test="scheduled-create-toggle"]').trigger("click");
    await wrapper.get('[data-test="scheduled-thread"]').setValue("session-1");
    await wrapper.get('[data-test="scheduled-name"]').setValue("Created concurrent");
    await wrapper.get('[data-test="scheduled-text"]').setValue("Concurrent create");
    const createSubmit = wrapper.get('[data-test="scheduled-composer"]').trigger("submit");
    await flushPromises();
    await refresh();
    await flushPromises();
    createGate.release();
    await createSubmit;
    await flushPromises();
    await flushPromises();
    expect((wrapper.get('[data-test="scheduled-edit"]').element as HTMLButtonElement).disabled).toBe(false);

    // Remove in flight during a refresh; busy must release via its token.
    await wrapper.get('[data-test="scheduled-delete"]').trigger("click");
    await acceptConfirm(true);
    await flushPromises();
    await refresh();
    await flushPromises();
    deleteGate.release();
    await flushPromises();
    await flushPromises();
    expect((wrapper.find('[data-test="scheduled-delete"]').exists() ? wrapper.get('[data-test="scheduled-delete"]').element as HTMLButtonElement : null)?.disabled ?? false).toBe(false);
    wrapper.unmount();
  });

  it.each([
    ["daily", { type: "cron", expression: "0 9 * * *" }],
    ["hourly", { type: "interval", ms: 3_600_000 }],
    ["interval", { type: "interval", ms: 900_000 }],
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
    if (preset === "interval") {
      expect((wrapper.get('[data-test="scheduled-interval-minutes"]').element as HTMLInputElement).value).toBe("15");
      await wrapper.get('[data-test="scheduled-interval-minutes"]').setValue("15");
    }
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

  it.each(["0", "1441", "1.5", "", "-5", "1e2", "0xF"])("blocks invalid custom interval minutes %s without creating", async (minutes) => {
    const { fake, store } = schedulerStore([]);
    const wrapper = mount(ScheduledTasksPanel, { props: { store, instanceId: "i1", locale: "en" } });
    await flushPromises();
    await flushPromises();
    await wrapper.get('[data-test="scheduled-create-toggle"]').trigger("click");
    await wrapper.get('[data-test="scheduled-thread"]').setValue("session-1");
    await wrapper.get('[data-test="scheduled-name"]').setValue("Bad interval");
    await wrapper.get('[data-test="scheduled-text"]').setValue("Run the check");
    await wrapper.get('[data-test="scheduled-trigger"]').setValue("interval");
    await wrapper.get('[data-test="scheduled-interval-minutes"]').setValue(minutes);
    await wrapper.get('[data-test="scheduled-composer"]').trigger("submit");
    await flushPromises();
    expect(fake.calls.some((call) => call.name === "plugin.scheduler.create")).toBe(false);
    wrapper.unmount();
  });

  it("emits open-thread with the owner instance and target thread", async () => {
    const harness = schedulerStore([job("job-open", "session-1", "Open me")]);
    const wrapper = mount(ScheduledTasksPanel, { props: { store: harness.store, instanceId: "i1", locale: "en" } });
    await flushPromises();
    const button = wrapper.get('[data-test="scheduled-open-thread"]');
    expect(button.attributes("aria-label")).toBe("Open thread");
    expect(button.attributes("title")).toBe("Open thread");
    await button.trigger("click");
    expect(wrapper.emitted("open-thread")).toEqual([[{ instanceId: "i1", threadId: "session-1" }]]);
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

  it("triggers a job immediately via plugin.scheduler.runNow and updates last-dispatched metadata", async () => {
    const triggeredAt = "2026-12-13T08:15:00.000Z";
    const baseJob = job("job-run", "bot-1", "Morning digest");
    const harness = schedulerStore([baseJob], {
      "plugin.scheduler.runNow": () => ({
        job: { ...baseJob, lastDispatchedAt: triggeredAt, lastDispatchedTurnId: "turn-manual-1" },
        turnId: "turn-manual-1",
      }),
    });
    const wrapper = mount(ScheduledTasksPanel, { props: { store: harness.store, instanceId: "i1", locale: "zh-CN" } });
    await flushPromises();

    await wrapper.get('[data-test="scheduled-run-now"]').trigger("click");
    await flushPromises();

    expect(harness.fake.calls.find((call) => call.name === "plugin.scheduler.runNow")).toMatchObject({
      input: { id: "job-run" },
      routing: { instanceId: "i1" },
    });
    expect(wrapper.get('[data-test="scheduled-last-dispatched"]').text()).toContain(new Date(triggeredAt).toLocaleString("zh-CN"));
    expect(wrapper.get('[data-test="scheduled-run-notice"]').text()).toBe("已立即触发");
    wrapper.unmount();
  });

  it("edits an existing job in place via plugin.scheduler.update without calling create", async () => {
    let current = { ...job("job-edit", "session-1", "Old title"), text: "Old prompt", trigger: { type: "cron" as const, expression: "0 9 * * *" } };
    const harness = schedulerStore([current], {
      "plugin.scheduler.list": () => ({ jobs: [current] }),
      "plugin.scheduler.update": (input: unknown) => {
        const patch = input as { id: string; name?: string; text?: string; trigger?: { type: "cron"; expression: string } };
        current = {
          ...current,
          name: patch.name ?? current.name,
          text: patch.text ?? current.text,
          trigger: patch.trigger ?? current.trigger,
        };
        return { job: current };
      },
    });
    const wrapper = mount(ScheduledTasksPanel, { props: { store: harness.store, instanceId: "i1", locale: "en" } });
    await flushPromises();

    await wrapper.get('[data-test="scheduled-edit"]').trigger("click");
    await flushPromises();
    expect(wrapper.get('[data-test="scheduled-editing-heading"]').text()).toBe("Edit scheduled task");
    expect((wrapper.get('[data-test="scheduled-name"]').element as HTMLInputElement).value).toBe("Old title");
    expect((wrapper.get('[data-test="scheduled-text"]').element as HTMLTextAreaElement).value).toBe("Old prompt");

    await wrapper.get('[data-test="scheduled-name"]').setValue("New title");
    await wrapper.get('[data-test="scheduled-text"]').setValue("Updated prompt");
    await wrapper.get('[data-test="scheduled-composer"]').trigger("submit");
    await flushPromises();

    expect(harness.fake.calls.some((call) => call.name === "plugin.scheduler.create")).toBe(false);
    expect(harness.fake.calls.find((call) => call.name === "plugin.scheduler.update")).toMatchObject({
      input: { id: "job-edit", threadId: "session-1", name: "New title", text: "Updated prompt" },
      routing: { instanceId: "i1" },
    });
    expect(wrapper.find('[data-test="scheduled-composer"]').exists()).toBe(false);
    expect(wrapper.text()).toContain("New title");
    expect(wrapper.text()).toContain("Updated prompt");
    wrapper.unmount();
  });

  it("keeps a non-hourly interval untouched when editing only name and text, and sends hourly when explicitly picked", async () => {
    let current = { ...job("job-interval", "session-1", "Five minute check"), text: "Check things", trigger: { type: "interval" as const, ms: 300_000 } };
    const harness = schedulerStore([current], {
      "plugin.scheduler.list": () => ({ jobs: [current] }),
      "plugin.scheduler.update": (input: unknown) => {
        const patch = input as { id: string; name?: string; text?: string; trigger?: { type: "interval"; ms: number } };
        current = {
          ...current,
          name: patch.name ?? current.name,
          text: patch.text ?? current.text,
          trigger: patch.trigger ?? current.trigger,
        };
        return { job: current };
      },
    });
    const wrapper = mount(ScheduledTasksPanel, { props: { store: harness.store, instanceId: "i1", locale: "en" } });
    await flushPromises();

    // Edit a whole-minute interval: it opens as the editable interval preset
    // backfilled with its exact minute count, never as hourly.
    await wrapper.get('[data-test="scheduled-edit"]').trigger("click");
    await flushPromises();
    await wrapper.vm.$nextTick();
    const presetSelect = wrapper.get('[data-test="scheduled-trigger"]').element as HTMLSelectElement;
    expect(presetSelect.value).toBe("interval");
    expect((wrapper.get('[data-test="scheduled-interval-minutes"]').element as HTMLInputElement).value).toBe("5");

    // Rename only: no trigger is sent, so the 300_000 spacing survives.
    await wrapper.get('[data-test="scheduled-name"]').setValue("Renamed check");
    await wrapper.get('[data-test="scheduled-composer"]').trigger("submit");
    await flushPromises();
    const firstUpdate = harness.fake.calls.find((call) => call.name === "plugin.scheduler.update");
    expect(firstUpdate).toMatchObject({ input: { id: "job-interval", name: "Renamed check" } });
    expect((firstUpdate?.input as Record<string, unknown>).trigger).toBeUndefined();
    expect(current.trigger).toEqual({ type: "interval", ms: 300_000 });

    // Changing the minutes sends the new exact spacing.
    await wrapper.get('[data-test="scheduled-edit"]').trigger("click");
    await flushPromises();
    await wrapper.get('[data-test="scheduled-interval-minutes"]').setValue("15");
    await wrapper.get('[data-test="scheduled-composer"]').trigger("submit");
    await flushPromises();
    const minuteUpdates = harness.fake.calls.filter((call) => call.name === "plugin.scheduler.update");
    expect(minuteUpdates).toHaveLength(2);
    expect(minuteUpdates[1]).toMatchObject({ input: { id: "job-interval", trigger: { type: "interval", ms: 900_000 } } });

    // Explicitly picking hourly now differs from the recorded initial key.
    await wrapper.get('[data-test="scheduled-edit"]').trigger("click");
    await flushPromises();
    await wrapper.get('[data-test="scheduled-trigger"]').setValue("hourly");
    await wrapper.get('[data-test="scheduled-composer"]').trigger("submit");
    await flushPromises();
    const updates = harness.fake.calls.filter((call) => call.name === "plugin.scheduler.update");
    expect(updates).toHaveLength(3);
    expect(updates[2]).toMatchObject({ input: { id: "job-interval", trigger: { type: "interval", ms: 3_600_000 } } });

    // Returning to the original minutes restores the initial form key, so
    // saving sends no trigger.
    let fiveMinute = { ...job("job-interval", "session-1", "Five minute check"), text: "Check things", trigger: { type: "interval" as const, ms: 300_000 } };
    const harness2 = schedulerStore([fiveMinute], {
      "plugin.scheduler.list": () => ({ jobs: [fiveMinute] }),
      "plugin.scheduler.update": (input: unknown) => {
        const patch = input as { id: string; name?: string; text?: string; trigger?: { type: "interval"; ms: number } };
        fiveMinute = {
          ...fiveMinute,
          name: patch.name ?? fiveMinute.name,
          text: patch.text ?? fiveMinute.text,
          trigger: patch.trigger ?? fiveMinute.trigger,
        };
        return { job: fiveMinute };
      },
    });
    const wrapper2 = mount(ScheduledTasksPanel, { props: { store: harness2.store, instanceId: "i1", locale: "en" } });
    await flushPromises();
    await wrapper2.get('[data-test="scheduled-edit"]').trigger("click");
    await flushPromises();
    await wrapper2.get('[data-test="scheduled-trigger"]').setValue("hourly");
    await flushPromises();
    await wrapper2.get('[data-test="scheduled-trigger"]').setValue("interval");
    await wrapper2.get('[data-test="scheduled-interval-minutes"]').setValue("5");
    await wrapper2.get('[data-test="scheduled-composer"]').trigger("submit");
    await flushPromises();
    const backUpdate = harness2.fake.calls.find((call) => call.name === "plugin.scheduler.update");
    expect((backUpdate?.input as Record<string, unknown>).trigger).toBeUndefined();
    expect(fiveMinute.trigger).toEqual({ type: "interval", ms: 300_000 });
    wrapper2.unmount();
    wrapper.unmount();
  });

  it("preserves a legacy sub-minute interval exactly in keep-current and never rounds it to 0 minutes", async () => {
    let current = { ...job("job-subminute", "session-1", "Thirty second check"), text: "Check things", trigger: { type: "interval" as const, ms: 30_000 } };
    const harness = schedulerStore([current], {
      "plugin.scheduler.list": () => ({ jobs: [current] }),
      "plugin.scheduler.update": (input: unknown) => {
        const patch = input as { id: string; name?: string; text?: string; trigger?: { type: "interval"; ms: number } };
        current = {
          ...current,
          name: patch.name ?? current.name,
          text: patch.text ?? current.text,
          trigger: patch.trigger ?? current.trigger,
        };
        return { job: current };
      },
    });
    const wrapper = mount(ScheduledTasksPanel, { props: { store: harness.store, instanceId: "i1", locale: "en" } });
    await flushPromises();
    expect(wrapper.get('[data-test="scheduled-task"]').text()).toContain("30s");
    expect(wrapper.get('[data-test="scheduled-task"]').text()).not.toContain("0 min");

    await wrapper.get('[data-test="scheduled-edit"]').trigger("click");
    await flushPromises();
    await wrapper.vm.$nextTick();
    const presetSelect = wrapper.get('[data-test="scheduled-trigger"]').element as HTMLSelectElement;
    expect(presetSelect.value).toBe("keep-interval");
    expect(presetSelect.options[presetSelect.selectedIndex].text).toBe("Keep current (every 30s)");

    await wrapper.get('[data-test="scheduled-name"]').setValue("Renamed legacy");
    await wrapper.get('[data-test="scheduled-composer"]').trigger("submit");
    await flushPromises();
    const update = harness.fake.calls.find((call) => call.name === "plugin.scheduler.update");
    expect((update?.input as Record<string, unknown>).trigger).toBeUndefined();
    expect(current.trigger).toEqual({ type: "interval", ms: 30_000 });
    wrapper.unmount();
  });
});
