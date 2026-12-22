import { describe, expect, it, vi } from "vitest";
import { mount } from "@vue/test-utils";
import { nextTick } from "vue";
import ToolCallPanel from "../../components/ToolCallPanel.vue";
import ReasoningPanel from "../../components/ReasoningPanel.vue";
import PlanPanel from "../../components/PlanPanel.vue";
import TurnParts from "../../components/TurnParts.vue";
import { i18n } from "../../i18n";
import type { ToolStepView, TurnPartView } from "../../lib/turn-parts";
import toolSource from "../../components/ToolCallPanel.vue?raw";
import reasoningSource from "../../components/ReasoningPanel.vue?raw";
import planSource from "../../components/PlanPanel.vue?raw";

function step(index: number, status: ToolStepView["status"] = "success", durationMs?: number): ToolStepView {
  return {
    toolCallId: `tool-${index}`,
    title: `Step ${index}`,
    kind: "read",
    status,
    ...(durationMs !== undefined ? { durationMs } : {}),
  };
}

function runningSteps(count: number): ToolStepView[] {
  return Array.from({ length: count }, (_, index) => step(index + 1, "running"));
}

describe("Work activity panels", () => {
  it("shows a running agent's steps immediately instead of hiding them behind a fold", () => {
    const wrapper = mount(ToolCallPanel, { props: { steps: runningSteps(1) } });
    const header = wrapper.get('[data-test="tool-call-toggle"]');

    expect(wrapper.findAll('[data-test="tool-row"]')).toHaveLength(1);
    expect(header.attributes("disabled")).toBeDefined();
    expect(header.attributes("aria-expanded")).toBeUndefined();
    expect(wrapper.find(".work-chevron").exists()).toBe(false);
    expect(wrapper.find('[data-test="tool-running"]').exists()).toBe(true);
  });

  it("previews only the latest five running steps and lets the header reveal all of them", async () => {
    const wrapper = mount(ToolCallPanel, { props: { steps: runningSteps(7) } });
    expect(wrapper.findAll('[data-test="tool-row"]')).toHaveLength(5);
    expect(wrapper.get('[data-test="tool-row"]').text()).toContain("Step 3");
    expect(wrapper.get('[data-test="tool-count"]').text()).toBe("7");
    expect(wrapper.find(".work-chevron").classes()).not.toContain("is-open");

    await wrapper.get('[data-test="tool-call-toggle"]').trigger("click");
    expect(wrapper.findAll('[data-test="tool-row"]')).toHaveLength(7);
    expect(wrapper.find(".work-chevron").classes()).toContain("is-open");

    await wrapper.get('[data-test="tool-call-toggle"]').trigger("click");
    expect(wrapper.findAll('[data-test="tool-row"]')).toHaveLength(5);
  });

  it("folds a finished run into one quiet summary with steps, time and failures", async () => {
    const steps = [
      step(1, "success", 1000),
      step(2, "error", 2000),
      step(3, "success", 3000),
    ];
    const wrapper = mount(ToolCallPanel, { props: { steps } });

    expect(wrapper.findAll('[data-test="tool-row"]')).toHaveLength(0);
    expect(wrapper.get('[data-test="tool-count"]').text()).toBe("3");
    expect(wrapper.get('[data-test="tool-failed-count"]').text()).toContain("1");
    expect(wrapper.text()).toContain("6.0s");
    expect(wrapper.get('[data-test="tool-call-toggle"]').attributes("aria-expanded")).toBe("false");

    await wrapper.get('[data-test="tool-call-toggle"]').trigger("click");
    expect(wrapper.findAll('[data-test="tool-row"]')).toHaveLength(3);
    expect(wrapper.get('[data-test="tool-call-toggle"]').attributes("aria-expanded")).toBe("true");
  });

  it("collapses automatically when a running run finishes, unless the user chose otherwise", async () => {
    const wrapper = mount(ToolCallPanel, { props: { steps: runningSteps(2) } });
    expect(wrapper.findAll('[data-test="tool-row"]')).toHaveLength(2);

    await wrapper.setProps({ steps: [step(1, "success"), step(2, "success")] });
    expect(wrapper.findAll('[data-test="tool-row"]')).toHaveLength(0);
    expect(wrapper.find('[data-test="tool-finished"]').exists()).toBe(false);

    await wrapper.get('[data-test="tool-call-toggle"]').trigger("click");
    expect(wrapper.findAll('[data-test="tool-row"]')).toHaveLength(2);
  });

  it("keeps the user's expand/collapse choice across later prop updates", async () => {
    const wrapper = mount(ToolCallPanel, { props: { steps: [step(1, "success")] } });
    await wrapper.get('[data-test="tool-call-toggle"]').trigger("click");
    expect(wrapper.findAll('[data-test="tool-row"]')).toHaveLength(1);

    await wrapper.setProps({ steps: [step(1, "success"), step(2, "success")] });
    expect(wrapper.findAll('[data-test="tool-row"]')).toHaveLength(2);

    await wrapper.get('[data-test="tool-call-toggle"]').trigger("click");
    expect(wrapper.findAll('[data-test="tool-row"]')).toHaveLength(0);

    await wrapper.setProps({ steps: [step(1, "success"), step(2, "success"), step(3, "error")] });
    expect(wrapper.findAll('[data-test="tool-row"]')).toHaveLength(0);
  });

  it("keeps a step the user opened visible while the run settles", async () => {
    const opened: ToolStepView = {
      ...step(1, "running"),
      rawInput: { path: "a.ts" },
    };
    const wrapper = mount(ToolCallPanel, { props: { steps: [opened] } });
    await wrapper.get('[data-test="tool-row"]').trigger("click");
    expect(wrapper.find('[data-test="tool-detail"]').exists()).toBe(true);

    await wrapper.setProps({ steps: [{ ...step(1, "success"), rawInput: { path: "a.ts" }, rawOutput: "finished" }] });
    expect(wrapper.find('[data-test="tool-detail"]').exists()).toBe(true);
    expect(wrapper.get('[data-test="tool-step-body"]').text()).toContain("finished");
  });

  it("gives reasoning and plan panels one rotating chevron and a quiet left rail", async () => {
    const wrapper = mount(ReasoningPanel, { props: { reasoning: "Thinking it through" } });
    expect(wrapper.findAll(".work-chevron")).toHaveLength(1);
    expect(wrapper.find(".work-chevron").classes()).not.toContain("is-open");

    await wrapper.get('[data-test="reasoning-toggle"]').trigger("click");
    expect(wrapper.get('[data-test="reasoning-body"]').text()).toContain("Thinking it through");
    expect(wrapper.find(".work-chevron").classes()).toContain("is-open");
  });

  it("counts the live thinking time and freezes it when the thought settles", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    try {
      const wrapper = mount(ReasoningPanel, { props: { reasoning: "Partial", streaming: true } });
      expect(wrapper.get('[data-test="reasoning-toggle"]').text()).not.toMatch(/\d+\.\ds/);

      vi.setSystemTime(900);
      vi.advanceTimersByTime(500);
      await nextTick();
      expect(wrapper.get('[data-test="reasoning-toggle"]').text()).toContain("1.4s");

      await wrapper.setProps({ streaming: false });
      vi.setSystemTime(9000);
      vi.advanceTimersByTime(500);
      await nextTick();
      expect(wrapper.get('[data-test="reasoning-toggle"]').text()).toContain("1.4s");
    } finally {
      vi.useRealTimers();
    }
  });

  it("marks a streaming thought and keeps its shimmer anchor", () => {
    const wrapper = mount(ReasoningPanel, { props: { reasoning: "Partial", streaming: true } });
    expect(wrapper.find('[data-test="reasoning-shimmer"]').exists()).toBe(true);
    expect(wrapper.get('[data-test="reasoning-toggle"]').text()).toContain("Reasoning");
  });

  it("collapses the plan with the same chevron language and keeps the active step", async () => {
    const entries = [
      { content: "Read the diff", status: "completed" as const },
      { content: "Apply the patch", status: "in_progress" as const },
    ];
    const wrapper = mount(PlanPanel, { props: { entries } });
    expect(wrapper.find('[data-test="plan-active"]').text()).toContain("Apply the patch");
    expect(wrapper.findAll(".work-chevron")).toHaveLength(1);
    expect(wrapper.find(".work-chevron").classes()).toContain("is-open");

    await wrapper.get('[data-test="plan-toggle"]').trigger("click");
    expect(wrapper.get("#plan-list").attributes("style")).toContain("display: none");
    expect(wrapper.find(".work-chevron").classes()).not.toContain("is-open");

    await wrapper.get('[data-test="plan-toggle"]').trigger("click");
    expect(wrapper.get("#plan-list").attributes("style") ?? "").not.toContain("display: none");
    expect(wrapper.find('[data-test="plan-active"]').text()).toContain("Apply the patch");
  });

  it("renders reasoning, plan and tools through TurnParts as one activity column", () => {
    const parts: TurnPartView[] = [
      { key: "r1", type: "reasoning", text: "Thinking", streaming: false },
      { key: "t1", type: "tool", step: step(1, "running") },
      { key: "t2", type: "tool", step: step(2, "success") },
    ];
    const wrapper = mount(TurnParts, { props: { parts } });
    expect(wrapper.findAll('[data-test="reasoning-toggle"]')).toHaveLength(1);
    expect(wrapper.findAll('[data-test="tool-call-panel"]')).toHaveLength(1);
    expect(wrapper.findAll('[data-test="tool-row"]')).toHaveLength(2);
    // A live preview that already shows every step carries no no-op arrow.
    expect(wrapper.findAll(".work-chevron")).toHaveLength(1);
    expect(wrapper.findAll('[data-test="turn-parts"]')).toHaveLength(1);
  });

  it("keeps the same summary in Chinese", () => {
    i18n.global.locale.value = "zh-CN";
    try {
      const wrapper = mount(ToolCallPanel, { props: { steps: [step(1, "success", 1000), step(2, "error", 1000)] } });
      expect(wrapper.text()).toContain("工具步骤");
      expect(wrapper.get('[data-test="tool-failed-count"]').text()).toContain("执行失败");
    } finally {
      i18n.global.locale.value = "en";
    }
  });

  it("keeps the coarse-pointer touch height and reduced-motion respect in the panel CSS", () => {
    for (const source of [toolSource, reasoningSource, planSource]) {
      expect(source).toContain("@media (pointer: coarse)");
      expect(source).toContain("min-height: 2.75rem");
      expect(source).toContain("@media (prefers-reduced-motion: reduce)");
      expect(source).toContain("transition: none");
    }
    expect(toolSource).toContain("LIVE_PREVIEW_LIMIT = 5");
    expect(toolSource).not.toContain("border-l-2 border-hairline");
    expect(reasoningSource).not.toContain("border-l-2 border-hairline");
    expect(planSource).not.toContain("border-l-2 border-hairline");
  });
});
