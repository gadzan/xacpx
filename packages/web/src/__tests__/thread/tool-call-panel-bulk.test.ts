import { afterEach, describe, expect, it } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import { nextTick } from "vue";
import ToolCallPanel from "../../components/ToolCallPanel.vue";
import { i18n } from "../../i18n";
import type { ToolStepView } from "../../lib/turn-parts";

function step(index: number, status: ToolStepView["status"] = "success", title = "Step " + index): ToolStepView {
  return {
    toolCallId: "tool-" + index,
    title,
    kind: "execute",
    status,
    rawInput: { command: "echo " + index },
    rawOutput: "out-" + index,
  };
}

const rowTitles = (wrapper: ReturnType<typeof mount>) =>
  wrapper.findAll('[data-test="tool-row"]').map((row) => row.text());

afterEach(() => {
  i18n.global.locale.value = "en";
});

describe("ToolCallPanel bulk toolbar visibility", () => {
  it("never renders the toolbar for a single step, collapsed or open", async () => {
    const wrapper = mount(ToolCallPanel, { props: { steps: [step(1)] } });
    // Collapsed by default once finished.
    expect(wrapper.find('[data-test="tool-call-expand-all"]').exists()).toBe(false);
    await wrapper.get('[data-test="tool-call-toggle"]').trigger("click");
    await nextTick();
    expect(wrapper.findAll('[data-test="tool-row"]')).toHaveLength(1);
    expect(wrapper.find('[data-test="tool-call-expand-all"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="tool-call-failed-only"]').exists()).toBe(false);
  });

  it("shows Expand all for >=2 steps, expands every row, then collapses them", async () => {
    const wrapper = mount(ToolCallPanel, { props: { steps: [step(1), step(2), step(3)] } });
    expect(wrapper.find('[data-test="tool-call-expand-all"]').exists()).toBe(false);
    await wrapper.get('[data-test="tool-call-toggle"]').trigger("click");
    await nextTick();
    const expandAll = wrapper.get('[data-test="tool-call-expand-all"]');
    expect(expandAll.text()).toContain("Expand all");
    expect(wrapper.findAll('[data-test="tool-step-body"]')).toHaveLength(0);

    await expandAll.trigger("click");
    await nextTick();
    expect(wrapper.findAll('[data-test="tool-step-body"]')).toHaveLength(3);
    expect(wrapper.get('[data-test="tool-call-expand-all"]').text()).toContain("Collapse all");
    expect(wrapper.findAll('[data-test="tool-row"]').every((row) => row.attributes("aria-expanded") === "true")).toBe(true);

    await wrapper.get('[data-test="tool-call-expand-all"]').trigger("click");
    await nextTick();
    expect(wrapper.findAll('[data-test="tool-step-body"]')).toHaveLength(0);
    expect(wrapper.get('[data-test="tool-call-expand-all"]').text()).toContain("Expand all");
  });

  it("keeps the panel open after running steps finish once Expand all was clicked while running", async () => {
    const wrapper = mount(ToolCallPanel, {
      props: { steps: [step(1, "running"), step(2, "running")] },
    });
    // Running shows the live body immediately.
    expect(wrapper.findAll('[data-test="tool-row"]')).toHaveLength(2);
    await wrapper.get('[data-test="tool-call-expand-all"]').trigger("click");
    await nextTick();
    expect(wrapper.findAll('[data-test="tool-step-body"]')).toHaveLength(2);

    await wrapper.setProps({ steps: [step(1, "success"), step(2, "success")] });
    await flushPromises();
    await nextTick();
    // chosenOpen was pinned by Expand all, so completion does not collapse.
    expect(wrapper.findAll('[data-test="tool-row"]')).toHaveLength(2);
    expect(wrapper.findAll('[data-test="tool-step-body"]')).toHaveLength(2);
  });
});

describe("ToolCallPanel failed-only filter", () => {
  it("filters to error steps only and reports aria-pressed", async () => {
    const wrapper = mount(ToolCallPanel, {
      props: { steps: [step(1, "success", "Good step"), step(2, "error", "Broken step"), step(3, "success", "Fine step")] },
    });
    await wrapper.get('[data-test="tool-call-toggle"]').trigger("click");
    await nextTick();
    const failedOnly = wrapper.get('[data-test="tool-call-failed-only"]');
    expect(failedOnly.text()).toContain("Failed only (1)");
    expect(failedOnly.attributes("aria-pressed")).toBe("false");

    await failedOnly.trigger("click");
    await nextTick();
    const rows = rowTitles(wrapper);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toContain("Broken step");
    expect(wrapper.get('[data-test="tool-call-failed-only"]').attributes("aria-pressed")).toBe("true");

    await wrapper.get('[data-test="tool-call-failed-only"]').trigger("click");
    await nextTick();
    expect(wrapper.findAll('[data-test="tool-row"]')).toHaveLength(3);
  });

  it("reaches an early failure outside the live 5-step preview while running", async () => {
    const steps = [
      step(1, "error", "EARLY-FAIL step"),
      step(2, "running"), step(3, "running"), step(4, "running"),
      step(5, "running"), step(6, "running"), step(7, "running"),
    ];
    const wrapper = mount(ToolCallPanel, { props: { steps } });
    await nextTick();
    // Live preview only shows the last five.
    expect(rowTitles(wrapper).join(" ")).not.toContain("EARLY-FAIL");
    await wrapper.get('[data-test="tool-call-failed-only"]').trigger("click");
    await nextTick();
    const rows = rowTitles(wrapper);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toContain("EARLY-FAIL");
  });

  it("hides Failed only when every step failed or none did, and self-heals to false", async () => {
    const allFailed = mount(ToolCallPanel, {
      props: { steps: [step(1, "error"), step(2, "error")] },
    });
    await allFailed.get('[data-test="tool-call-toggle"]').trigger("click");
    await nextTick();
    expect(allFailed.find('[data-test="tool-call-failed-only"]').exists()).toBe(false);

    const noneFailed = mount(ToolCallPanel, { props: { steps: [step(1), step(2)] } });
    await noneFailed.get('[data-test="tool-call-toggle"]').trigger("click");
    await nextTick();
    expect(noneFailed.find('[data-test="tool-call-failed-only"]').exists()).toBe(false);

    const mixed = mount(ToolCallPanel, {
      props: { steps: [step(1, "error", "Broken"), step(2, "success", "Good")] },
    });
    await mixed.get('[data-test="tool-call-toggle"]').trigger("click");
    await nextTick();
    await mixed.get('[data-test="tool-call-failed-only"]').trigger("click");
    await nextTick();
    expect(mixed.findAll('[data-test="tool-row"]')).toHaveLength(1);

    await mixed.setProps({ steps: [step(1, "success", "Broken"), step(2, "success", "Good")] });
    await nextTick();
    // failed hits 0 -> filter self-heals off, both rows return.
    expect(mixed.find('[data-test="tool-call-failed-only"]').exists()).toBe(false);
    expect(mixed.findAll('[data-test="tool-row"]')).toHaveLength(2);
  });
});

describe("ToolCallPanel bulk toolbar locales", () => {
  it("shows Chinese labels with aria-pressed in zh", async () => {
    i18n.global.locale.value = "zh-CN";
    const wrapper = mount(ToolCallPanel, {
      props: { steps: [step(1, "error", "坏步骤"), step(2, "success", "好步骤"), step(3, "success", "好步骤二")] },
    });
    await wrapper.get('[data-test="tool-call-toggle"]').trigger("click");
    await nextTick();
    expect(wrapper.get('[data-test="tool-call-expand-all"]').text()).toContain("全部展开");
    const failedOnly = wrapper.get('[data-test="tool-call-failed-only"]');
    expect(failedOnly.text()).toContain("仅看失败 (1)");
    expect(failedOnly.attributes("aria-pressed")).toBe("false");
    await wrapper.get('[data-test="tool-call-expand-all"]').trigger("click");
    await nextTick();
    expect(wrapper.get('[data-test="tool-call-expand-all"]').text()).toContain("全部收起");
  });

  it("shows English labels in en", async () => {
    const wrapper = mount(ToolCallPanel, {
      props: { steps: [step(1, "error"), step(2), step(3)] },
    });
    await wrapper.get('[data-test="tool-call-toggle"]').trigger("click");
    await nextTick();
    expect(wrapper.get('[data-test="tool-call-expand-all"]').text()).toContain("Expand all");
    expect(wrapper.get('[data-test="tool-call-failed-only"]').text()).toContain("Failed only (1)");
    expect(wrapper.get('[data-test="tool-call-failed-only"]').attributes("aria-pressed")).toBe("false");
  });
});
