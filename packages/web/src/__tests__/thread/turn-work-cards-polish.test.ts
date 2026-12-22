import { afterEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import { nextTick } from "vue";
import PlanPanel from "../../components/PlanPanel.vue";
import ReasoningPanel from "../../components/ReasoningPanel.vue";
import ToolCallPanel from "../../components/ToolCallPanel.vue";
import ToolDetail from "../../components/ToolDetail.vue";
import { i18n } from "../../i18n";
import type { ToolStepView } from "../../lib/turn-parts";
import planSource from "../../components/PlanPanel.vue?raw";
import reasoningSource from "../../components/ReasoningPanel.vue?raw";
import toolSource from "../../components/ToolCallPanel.vue?raw";
import detailSource from "../../components/ToolDetail.vue?raw";

const originalClipboard = Object.getOwnPropertyDescriptor(navigator, "clipboard");

function step(index: number, status: ToolStepView["status"] = "success", title = "Step " + index): ToolStepView {
  return { toolCallId: "tool-" + index, title, kind: "execute", status };
}

function mountToolDetail(props: Record<string, unknown> = { input: { path: "src/app.ts" } }) {
  return mount(ToolDetail, {
    props,
    global: { stubs: { StreamMarkdown: true } },
  });
}

afterEach(() => {
  vi.useRealTimers();
  if (originalClipboard) Object.defineProperty(navigator, "clipboard", originalClipboard);
  else delete (navigator as unknown as Record<string, unknown>).clipboard;
  delete (document as unknown as Record<string, unknown>).execCommand;
  i18n.global.locale.value = "en";
});

describe("PlanPanel polish", () => {
  it("shows progress and a distinct icon state for every plan step", () => {
    const wrapper = mount(PlanPanel, {
      props: {
        entries: [
          { content: "Read the diff", status: "completed" },
          { content: "Apply the patch", status: "completed" },
          { content: "Run the checks", status: "in_progress" },
          { content: "Report back", status: "pending" },
        ],
      },
    });

    expect(wrapper.find('[data-test="plan-panel"]').exists()).toBe(true);
    expect(wrapper.get('[data-test="plan-progress"]').text()).toBe("2/4 completed");
    expect(wrapper.findAll('[data-test="plan-status-completed"]')).toHaveLength(2);
    expect(wrapper.findAll('[data-test="plan-status-in_progress"]')).toHaveLength(1);
    expect(wrapper.findAll('[data-test="plan-status-pending"]')).toHaveLength(1);
    expect(wrapper.get('[data-test="plan-active"]').text()).toContain("Run the checks");
    expect(wrapper.get('[data-test="plan-status-in_progress"] svg').classes()).toContain("animate-spin");
    expect(wrapper.findAll("[data-state]").map((row) => row.attributes("data-state"))).toEqual([
      "completed",
      "completed",
      "in_progress",
      "pending",
    ]);
  });

  it("localizes the progress label and keeps long plan text inside the column", () => {
    i18n.global.locale.value = "zh-CN";
    const longText = "这是一个很长的步骤说明，需要自然换行，不能在三百九十像素宽的手机上把面板撑出横向滚动条。".repeat(4);
    const wrapper = mount(PlanPanel, {
      props: { entries: [{ content: longText, status: "completed" }, { content: "继续", status: "pending" }] },
    });
    expect(wrapper.get('[data-test="plan-progress"]').text()).toBe("1/2 已完成");
    expect(wrapper.get(".plan-text").text()).toBe(longText);
    expect(planSource).toContain("overflow-wrap: anywhere");
  });
});

describe("ReasoningPanel polish", () => {
  it("keeps the default fold, full aria-expanded state and a rotating chevron", async () => {
    const wrapper = mount(ReasoningPanel, {
      props: { reasoning: "Checking the affected files" },
    });
    const toggle = wrapper.get('[data-test="reasoning-toggle"]');
    expect(toggle.attributes("aria-expanded")).toBe("false");
    expect(wrapper.find('[data-test="reasoning-body"]').exists()).toBe(false);
    expect(wrapper.findAll(".work-chevron")).toHaveLength(1);

    await toggle.trigger("click");
    expect(toggle.attributes("aria-expanded")).toBe("true");
    expect(wrapper.get('[data-test="reasoning-body"]').text()).toContain("Checking the affected files");
    expect(wrapper.find(".work-chevron").classes()).toContain("is-open");
  });

  it("distinguishes a live thought from a finished one without a duplicate done pill", async () => {
    const wrapper = mount(ReasoningPanel, {
      props: { reasoning: "Partial", streaming: true },
    });
    expect(wrapper.get('[data-state]').attributes("data-state")).toBe("streaming");
    expect(wrapper.find('[data-test="reasoning-shimmer"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="reasoning-done"]').exists()).toBe(false);

    await wrapper.setProps({ streaming: false });
    await nextTick();
    expect(wrapper.get('[data-state]').attributes("data-state")).toBe("done");
    expect(wrapper.find('[data-test="reasoning-done"]').exists()).toBe(false);
    expect(wrapper.text()).not.toContain("Done");
    expect(wrapper.find('[data-test="reasoning-shimmer"]').exists()).toBe(false);
  });
});

describe("ToolCallPanel status badges", () => {
  it("renders a readable badge for running, done and failed rows", () => {
    const longTitle = "exec ".concat("very/long/path/".repeat(30)).concat("file.ts");
    const steps = [step(1, "running"), step(2, "success", longTitle), step(3, "error")];
    const wrapper = mount(ToolCallPanel, { props: { steps } });
    const badges = wrapper.findAll('[data-test="tool-status-badge"]');

    expect(wrapper.find('[data-test="tool-call-panel"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="tool-running"]').exists()).toBe(true);
    expect(badges).toHaveLength(3);
    expect(badges.map((badge) => badge.attributes("data-state"))).toEqual(["running", "success", "error"]);
    expect(badges[0]?.text()).toContain("Running");
    expect(badges[1]?.attributes("aria-label")).toBe("Finished");
    expect(badges[1]?.text()).toBe("");
    expect(badges[2]?.text()).toContain("Failed");
    expect(badges[1]?.find('[data-test="step-status-success"]').classes()).toContain("text-fg-muted");
    expect(badges[1]?.find('[data-test="step-status-success"]').classes()).not.toContain("text-run");
    expect(wrapper.findAll('[data-test="step-status-success"]')).toHaveLength(1);
    expect(wrapper.findAll('[data-test="step-status-error"]')).toHaveLength(1);
    expect(wrapper.find('[data-test="tool-finished"]').exists()).toBe(false);
    expect(wrapper.findAll('[data-test="tool-row"]')[1]?.find(".font-mono").attributes("title")).toBe(longTitle);
  });

  it("keeps the finished summary and reveals all rows on demand", async () => {
    const wrapper = mount(ToolCallPanel, {
      props: { steps: [step(1, "success"), step(2, "error")] },
    });
    expect(wrapper.find('[data-test="tool-row"]').exists()).toBe(false);
    expect(wrapper.get('[data-test="tool-count"]').text()).toBe("2");
    expect(wrapper.get('[data-test="tool-failed-count"]').text()).toContain("1");
    expect(wrapper.find('[data-test="tool-finished"]').exists()).toBe(false);
    await wrapper.get('[data-test="tool-call-toggle"]').trigger("click");
    expect(wrapper.findAll('[data-test="tool-row"]')).toHaveLength(2);
  });
});

describe("ToolDetail copy affordance", () => {
  it("copies the selected block through the async clipboard and shows feedback", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    const wrapper = mountToolDetail();

    await wrapper.get('[data-test="tool-copy-input"]').trigger("click");
    await flushPromises();

    expect(writeText).toHaveBeenCalledOnce();
    expect(writeText.mock.calls[0]?.[0]).toContain("src/app.ts");
    expect(wrapper.get('[data-test="tool-copy-feedback"]').text()).toBe("Copied");
    expect(wrapper.find('[data-test="tool-copy-input"]').attributes("aria-label")).toBe("Copy input");
  });

  it("falls back to execCommand when the clipboard API rejects", async () => {
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText: vi.fn().mockRejectedValue(new Error("denied")) },
      configurable: true,
    });
    const execCommand = vi.fn(() => true);
    Object.defineProperty(document, "execCommand", { value: execCommand, configurable: true });

    const wrapper = mountToolDetail({ output: "done" });
    await wrapper.get('[data-test="tool-copy-output"]').trigger("click");
    await flushPromises();

    expect(execCommand).toHaveBeenCalledWith("copy");
    expect(wrapper.get('[data-test="tool-copy-feedback"]').text()).toBe("Copied");
    expect(document.querySelector("textarea")).toBeNull();
  });

  it("reports a failure when neither clipboard path succeeds", async () => {
    delete (navigator as unknown as Record<string, unknown>).clipboard;
    Object.defineProperty(document, "execCommand", {
      value: vi.fn(() => false),
      configurable: true,
    });

    const wrapper = mountToolDetail({ input: "body" });
    await wrapper.get('[data-test="tool-copy-input"]').trigger("click");
    await flushPromises();

    expect(wrapper.get('[data-test="tool-copy-feedback"]').text()).toBe("Copy failed");
  });

  it("clears the copy feedback timer when the panel unmounts", async () => {
    vi.useFakeTimers();
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText: vi.fn().mockResolvedValue(undefined) },
      configurable: true,
    });
    const wrapper = mountToolDetail({ input: "body" });
    await wrapper.get('[data-test="tool-copy-input"]').trigger("click");
    await flushPromises();
    expect(vi.getTimerCount()).toBeGreaterThan(0);

    wrapper.unmount();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("keeps diff rendering and the copy anchor intact", () => {
    const wrapper = mountToolDetail({ input: { diff: "@@ -1 +1 @@\n-old\n+new" } });
    expect(wrapper.find('[data-test="tool-diff"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="tool-copy-diff"]').exists()).toBe(true);
    expect(wrapper.get('[data-test="tool-diff"]').text()).toContain("+new");
  });
});

describe("work card source contracts", () => {
  it("keeps the mobile wrapping, touch targets and reduced-motion rules", () => {
    for (const source of [planSource, reasoningSource, toolSource, detailSource]) {
      expect(source.length).toBeGreaterThan(0);
    }
    expect(planSource).toContain("plan-progress");
    expect(planSource).toContain("overflow-wrap: anywhere");
    expect(planSource).toContain("@media (pointer: coarse)");
    expect(planSource).toContain("prefers-reduced-motion: reduce");
    expect(planSource).not.toContain("border-l-2 border-hairline");
    expect(reasoningSource).toContain("aria-expanded=\"open\"");
    expect(reasoningSource).not.toContain("reasoning-done");
    expect(reasoningSource).not.toContain("border-l-2 border-hairline");
    expect(reasoningSource).toContain("prefers-reduced-motion: reduce");
    expect(toolSource).toContain("tool-status-badge");
    expect(toolSource).toContain("min-height: 2.75rem");
    expect(toolSource).not.toContain("border-l-2 border-hairline");
    expect(toolSource).not.toContain("tool-finished");
    expect(toolSource).toContain("LIVE_PREVIEW_LIMIT = 5");
    expect(detailSource).toContain("onBeforeUnmount(resetCopyTimer)");
    expect(detailSource).toContain("execCommand");
    expect(detailSource).toContain("overflow-wrap: anywhere");
    expect(detailSource).toContain("min-height: 2.75rem");
    expect(detailSource).not.toContain("color: rgb(var(--c-run))");
  });
});
