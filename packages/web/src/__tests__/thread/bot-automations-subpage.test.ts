import { afterEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import type { ThreadEngine } from "../../thread/store";
import BotAutomationsSubpage from "../../components/bot-settings/BotAutomationsSubpage.vue";
import { settleConfirm } from "../../lib/use-confirm";

const scope = { instanceId: "i1", threadId: "bot-a" };
const job = (id: string, threadId = "bot-a", enabled = true) => ({
  id, threadId, name: id, text: "Review", trigger: { type: "cron" as const, expression: "0 9 * * *" },
  nextRunAt: Date.now() + 3_600_000, enabled,
});
function render(rpc: ReturnType<typeof vi.fn>, selected = scope) {
  return mount(BotAutomationsSubpage, { props: { store: { rpc } as unknown as ThreadEngine, scope: selected, locale: "zh-CN" } });
}
afterEach(() => { settleConfirm(false); vi.useRealTimers(); });

describe("BotAutomationsSubpage", () => {
  it("lists only the current Bot's tasks in stable name order", async () => {
    const rpc = vi.fn(async () => ({ jobs: [job("z"), job("other", "bot-b"), job("a")] }));
    const wrapper = render(rpc);
    await flushPromises();
    expect(rpc).toHaveBeenCalledWith("plugin.scheduler.list", {}, { instanceId: "i1" });
    expect(wrapper.findAll('[data-test="bot-automation-row"]').map((row) => row.text())).toEqual([
      expect.stringContaining("a"), expect.stringContaining("z"),
    ]);
    expect(wrapper.text()).not.toContain("other");
  });

  it("toggles optimistically, rolls back on RPC failure, then succeeds", async () => {
    let fail = true;
    const rpc = vi.fn(async (name: string, input: unknown) => {
      if (name === "plugin.scheduler.list") return { jobs: [job("a")] };
      if (name === "plugin.scheduler.toggle") {
        if (fail) throw new Error("offline");
        return { job: { ...job("a"), enabled: (input as { enabled: boolean }).enabled } };
      }
    });
    const wrapper = render(rpc);
    await flushPromises();
    await wrapper.get('[data-test="bot-automation-toggle"]').trigger("click");
    await flushPromises();
    expect(wrapper.get('[data-test="bot-automation-toggle"]').attributes("aria-checked")).toBe("true");
    expect(wrapper.get('[data-test="bot-automations-error"]').text()).toContain("offline");
    fail = false;
    await wrapper.get('[data-test="bot-automation-toggle"]').trigger("click");
    await flushPromises();
    expect(wrapper.get('[data-test="bot-automation-toggle"]').attributes("aria-checked")).toBe("false");
    expect(rpc).toHaveBeenLastCalledWith("plugin.scheduler.toggle", { id: "a", enabled: false }, { instanceId: "i1" });
  });

  it("creates a daily task with the exact scheduler schema and refreshes the list", async () => {
    const rpc = vi.fn(async (method: string) => method === "plugin.scheduler.list" ? { jobs: [] } : { job: job("new") });
    const wrapper = render(rpc);
    await flushPromises();
    await wrapper.get('[data-test="bot-automations-new"]').trigger("click");
    await wrapper.get('[data-test="bot-automations-name"]').setValue("Morning");
    await wrapper.get('[data-test="bot-automations-text"]').setValue("Check status");
    await wrapper.get('[data-test="bot-automations-form"]').trigger("submit");
    await flushPromises();
    expect(rpc).toHaveBeenCalledWith("plugin.scheduler.create", {
      threadId: "bot-a", name: "Morning", text: "Check status", trigger: { type: "cron", expression: "0 9 * * *" },
    }, { instanceId: "i1" });
    expect(wrapper.find('[data-test="bot-automations-form"]').exists()).toBe(false);
  });

  it("creates interval, one-shot and custom Cron triggers with no extra fields", async () => {
    const rpc = vi.fn(async (method: string, _input: unknown) => method === "plugin.scheduler.list" ? { jobs: [] } : { job: job("new") });
    const wrapper = render(rpc);
    await flushPromises();
    for (const preset of ["hourly", "once", "cron"] as const) {
      await wrapper.get('[data-test="bot-automations-new"]').trigger("click");
      await wrapper.get('[data-test="bot-automations-name"]').setValue(preset);
      await wrapper.get('[data-test="bot-automations-text"]').setValue("Do work");
      await wrapper.get('[data-test="bot-automations-preset"]').setValue(preset);
      if (preset === "once") await wrapper.get('[data-test="bot-automations-once"]').setValue("2099-01-01T09:00");
      if (preset === "cron") await wrapper.get('[data-test="bot-automations-cron"]').setValue("15 10 * * 1");
      await wrapper.get('[data-test="bot-automations-form"]').trigger("submit");
      await flushPromises();
    }
    const created = rpc.mock.calls.filter((call) => call[0] === "plugin.scheduler.create").map((call) => call[1] as Record<string, unknown>);
    expect(created).toHaveLength(3);
    expect(created[0]!.trigger).toEqual({ type: "interval", ms: 3_600_000 });
    expect(created[1]!.trigger).toEqual({ type: "once", at: new Date("2099-01-01T09:00").toISOString() });
    expect(created[2]!.trigger).toEqual({ type: "cron", expression: "15 10 * * 1" });
    for (const payload of created) expect(Object.keys(payload!).sort()).toEqual(["name", "text", "threadId", "trigger"]);
  });

  it("requires confirmation before deletion", async () => {
    const rpc = vi.fn(async (method: string) => method === "plugin.scheduler.list" ? { jobs: [job("a")] } : { ok: true });
    const wrapper = render(rpc);
    await flushPromises();
    const pending = wrapper.get('[data-test="bot-automation-delete"]').trigger("click");
    await flushPromises();
    expect(rpc.mock.calls.some((call) => call[0] === "plugin.scheduler.delete")).toBe(false);
    settleConfirm(true);
    await pending;
    await flushPromises();
    expect(rpc).toHaveBeenCalledWith("plugin.scheduler.delete", { id: "a" }, { instanceId: "i1" });
  });

  it("shows a friendly unavailable state and retries ordinary failures", async () => {
    const missing = render(vi.fn(async () => { throw Object.assign(new Error("unknown rpc"), { code: "unknown-rpc" }); }));
    await flushPromises();
    expect(missing.find('[data-test="bot-automations-unavailable"]').exists()).toBe(true);
    missing.unmount();
    let fail = true;
    const rpc = vi.fn(async () => { if (fail) throw new Error("offline"); return { jobs: [] }; });
    const wrapper = render(rpc);
    await flushPromises();
    expect(wrapper.get('[data-test="bot-automations-error"]').text()).toContain("offline");
    fail = false;
    await wrapper.get('[data-test="bot-automations-error"] button').trigger("click");
    await flushPromises();
    expect(wrapper.find('[data-test="bot-automations-error"]').exists()).toBe(false);
  });

  it("ignores an old Bot's late list response after switching scope", async () => {
    let resolveFirst!: (value: { jobs: ReturnType<typeof job>[] }) => void;
    const rpc = vi.fn().mockImplementationOnce(() => new Promise((resolve) => { resolveFirst = resolve; }))
      .mockResolvedValueOnce({ jobs: [job("new", "bot-b")] });
    const wrapper = render(rpc);
    await wrapper.setProps({ scope: { instanceId: "i1", threadId: "bot-b" } });
    await flushPromises();
    resolveFirst({ jobs: [job("old", "bot-a")] });
    await flushPromises();
    expect(wrapper.text()).toContain("new");
    expect(wrapper.text()).not.toContain("old");
  });

  it("displays last dispatched timestamp when present and falls back when null or omitted", async () => {
    const dispatchedAt = "2026-12-13T04:00:00.000Z";
    const rpc = vi.fn(async () => ({
      jobs: [
        { ...job("a"), lastDispatchedAt: dispatchedAt, lastDispatchedTurnId: "turn-99" },
        { ...job("b"), lastDispatchedAt: null, lastDispatchedTurnId: null },
      ],
    }));
    const wrapper = render(rpc);
    await flushPromises();
    const lines = wrapper.findAll('[data-test="bot-automation-last-dispatched"]').map((node) => node.text());
    expect(lines).toHaveLength(2);
    expect(lines[0]).toContain("最近派发");
    expect(lines[0]).toContain(new Date(dispatchedAt).toLocaleString("zh-CN"));
    expect(lines[1]).toBe("暂无派发记录");
  });

  it("triggers an automation immediately via plugin.scheduler.runNow and edits via plugin.scheduler.update", async () => {
    const triggeredAt = "2026-12-13T08:20:00.000Z";
    let current = { ...job("a"), text: "Initial instruction" };
    const rpc = vi.fn(async (method: string, input: unknown) => {
      if (method === "plugin.scheduler.list") return { jobs: [current] };
      if (method === "plugin.scheduler.runNow") {
        current = { ...current, lastDispatchedAt: triggeredAt, lastDispatchedTurnId: "turn-bot-1" } as typeof current;
        return { job: current, turnId: "turn-bot-1" };
      }
      if (method === "plugin.scheduler.update") {
        const patch = input as { name?: string; text?: string };
        current = { ...current, name: patch.name ?? current.name, text: patch.text ?? current.text };
        return { job: current };
      }
      return {};
    });
    const wrapper = render(rpc);
    await flushPromises();

    await wrapper.get('[data-test="bot-automation-run-now"]').trigger("click");
    await flushPromises();
    expect(rpc).toHaveBeenCalledWith("plugin.scheduler.runNow", { id: "a" }, { instanceId: "i1" });
    expect(wrapper.get('[data-test="bot-automation-last-dispatched"]').text()).toContain(new Date(triggeredAt).toLocaleString("zh-CN"));
    expect(wrapper.get('[data-test="bot-automation-run-notice"]').text()).toBe("已触发");

    await wrapper.get('[data-test="bot-automation-edit"]').trigger("click");
    await flushPromises();
    await wrapper.get('[data-test="bot-automations-name"]').setValue("Renamed automation");
    await wrapper.get('[data-test="bot-automations-text"]').setValue("Refined instruction");
    await wrapper.get('[data-test="bot-automations-form"]').trigger("submit");
    await flushPromises();
    expect(rpc).toHaveBeenCalledWith("plugin.scheduler.update", {
      id: "a",
      name: "Renamed automation",
      text: "Refined instruction",
    }, { instanceId: "i1" });
    expect(wrapper.text()).toContain("Renamed automation");
  });

  it("keeps a non-hourly interval untouched when editing only name and text, and sends hourly when explicitly picked", async () => {
    let current = { ...job("a"), text: "Initial instruction", trigger: { type: "interval" as const, ms: 300_000 } };
    const rpc = vi.fn(async (method: string, input: unknown) => {
      if (method === "plugin.scheduler.list") return { jobs: [current] };
      if (method === "plugin.scheduler.update") {
        const patch = input as { name?: string; text?: string; trigger?: { type: "interval"; ms: number } };
        current = {
          ...current,
          name: patch.name ?? current.name,
          text: patch.text ?? current.text,
          trigger: patch.trigger ?? current.trigger,
        };
        return { job: current };
      }
      return {};
    });
    const wrapper = render(rpc);
    await flushPromises();

    await wrapper.get('[data-test="bot-automation-edit"]').trigger("click");
    await flushPromises();
    await wrapper.vm.$nextTick();
    // The row itself must not claim "hourly" for a 5-minute interval...
    expect(wrapper.get('[data-test="bot-automation-row"]').text()).toContain("每 5 分钟");
    // ...and the edit preset must offer keep-current as the initial choice.
    const presetSelect = wrapper.get('[data-test="bot-automations-preset"]').element as HTMLSelectElement;
    expect(presetSelect.value).toBe("keep-interval");
    expect(presetSelect.options[presetSelect.selectedIndex].text).toBe("保持当前（每 5 分钟）");

    await wrapper.get('[data-test="bot-automations-name"]').setValue("Renamed automation");
    await wrapper.get('[data-test="bot-automations-form"]').trigger("submit");
    await flushPromises();
    expect(rpc).toHaveBeenCalledWith("plugin.scheduler.update", {
      id: "a",
      name: "Renamed automation",
      text: "Initial instruction",
    }, { instanceId: "i1" });
    expect(current.trigger).toEqual({ type: "interval", ms: 300_000 });
    rpc.mockClear();

    await wrapper.get('[data-test="bot-automation-edit"]').trigger("click");
    await flushPromises();
    await wrapper.get('[data-test="bot-automations-preset"]').setValue("hourly");
    await wrapper.get('[data-test="bot-automations-form"]').trigger("submit");
    await flushPromises();
    expect(rpc).toHaveBeenCalledWith("plugin.scheduler.update", expect.objectContaining({
      trigger: { type: "interval", ms: 3_600_000 },
    }), { instanceId: "i1" });
    rpc.mockClear();

    // keep-interval must survive switching to hourly and back: the form key
    // returns to its initial value, so saving sends no trigger.
    let fiveMinute = { ...job("a"), text: "Initial instruction", trigger: { type: "interval" as const, ms: 300_000 } };
    const rpc2 = vi.fn(async (method: string, input: unknown) => {
      if (method === "plugin.scheduler.list") return { jobs: [fiveMinute] };
      if (method === "plugin.scheduler.update") {
        const patch = input as { name?: string; text?: string; trigger?: { type: "interval"; ms: number } };
        fiveMinute = {
          ...fiveMinute,
          name: patch.name ?? fiveMinute.name,
          text: patch.text ?? fiveMinute.text,
          trigger: patch.trigger ?? fiveMinute.trigger,
        };
        return { job: fiveMinute };
      }
      return {};
    });
    const wrapper2 = render(rpc2);
    await flushPromises();
    await wrapper2.get('[data-test="bot-automation-edit"]').trigger("click");
    await flushPromises();
    await wrapper2.get('[data-test="bot-automations-preset"]').setValue("hourly");
    await flushPromises();
    const stillThere = wrapper2.get('[data-test="bot-automations-preset"]').element as HTMLSelectElement;
    expect([...stillThere.options].map((option) => option.value)).toContain("keep-interval");
    await wrapper2.get('[data-test="bot-automations-preset"]').setValue("keep-interval");
    await wrapper2.get('[data-test="bot-automations-form"]').trigger("submit");
    await flushPromises();
    expect(rpc2).toHaveBeenCalledWith("plugin.scheduler.update", {
      id: "a",
      name: "a",
      text: "Initial instruction",
    }, { instanceId: "i1" });
    expect(fiveMinute.trigger).toEqual({ type: "interval", ms: 300_000 });
    wrapper2.unmount();
  });
});
