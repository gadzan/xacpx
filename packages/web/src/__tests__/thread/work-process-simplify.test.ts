import { describe, expect, it } from "vitest";
import { mount } from "@vue/test-utils";
import { nextTick } from "vue";
import PlanPanel from "../../components/PlanPanel.vue";
import ReasoningPanel from "../../components/ReasoningPanel.vue";
import ToolCallPanel from "../../components/ToolCallPanel.vue";
import ToolStepDetail from "../../components/ToolStepDetail.vue";
import SubagentStepCard from "../../components/SubagentStepCard.vue";
import DispatchedSessionCard from "../../components/DispatchedSessionCard.vue";
import LiveTurnRow from "../../components/LiveTurnRow.vue";
import planSource from "../../components/PlanPanel.vue?raw";
import reasoningSource from "../../components/ReasoningPanel.vue?raw";
import toolCallSource from "../../components/ToolCallPanel.vue?raw";
import toolStepSource from "../../components/ToolStepDetail.vue?raw";
import toolDetailSource from "../../components/ToolDetail.vue?raw";
import subagentSource from "../../components/SubagentStepCard.vue?raw";
import dispatchedSource from "../../components/DispatchedSessionCard.vue?raw";
import pluginTimelineSource from "../../components/PluginTimelineCard.vue?raw";
import traceDialogSource from "../../components/SubagentTraceDialog.vue?raw";
import roundStripSource from "../../components/RoundStrip.vue?raw";
import liveTurnSource from "../../components/LiveTurnRow.vue?raw";

const workProcessSources: Array<[string, string]> = [
  ["PlanPanel", planSource],
  ["ReasoningPanel", reasoningSource],
  ["ToolCallPanel", toolCallSource],
  ["ToolStepDetail", toolStepSource],
  ["ToolDetail", toolDetailSource],
  ["SubagentStepCard", subagentSource],
  ["DispatchedSessionCard", dispatchedSource],
  ["PluginTimelineCard", pluginTimelineSource],
  ["SubagentTraceDialog", traceDialogSource],
  ["RoundStrip", roundStripSource],
  ["LiveTurnRow", liveTurnSource],
];

const circularLucideNamePattern = /^(?:Circle(?:[A-Z][A-Za-z0-9]*)?|[A-Za-z0-9]*Circle[A-Za-z0-9]*|Loader(?:2|Circle)|Clock\d*)$/;
function importedLucideIcons(source: string): string[] {
  const names: string[] = [];
  for (const match of source.matchAll(/import\s*\{([\s\S]*?)\}\s*from\s*["']lucide-vue-next["']/g)) {
    for (const part of match[1]!.split(",")) {
      const imported = part.trim().split(/\s+as\s+/)[0]?.trim();
      if (imported) names.push(imported);
    }
  }
  return names;
}
function circularLucideImports(source: string): string[] {
  return importedLucideIcons(source).filter((name) => circularLucideNamePattern.test(name));
}

describe("work process simplification contracts", () => {
  it("uses bare status icons instead of circled lucide glyphs", () => {
    for (const [name, source] of workProcessSources) {
      expect(circularLucideImports(source), `${name} imports a circled lucide icon`).toEqual([]);
    }
  });

  it("detects circled lucide imports so the source guard cannot pass vacuously", () => {
    const legacy = 'import { AlertCircle, CheckCircle2, Circle, CircleAlert, CircleCheck, CircleX, Clock3, LoaderCircle, XCircle } from "lucide-vue-next";';
    expect(circularLucideImports(legacy)).toEqual([
      "AlertCircle", "CheckCircle2", "Circle", "CircleAlert", "CircleCheck", "CircleX", "Clock3", "LoaderCircle", "XCircle",
    ]);
    expect(circularLucideImports('import { AlertTriangle, Check, LoaderPinwheel } from "lucide-vue-next";')).toEqual([]);
  });

  it("contains work-process width and keeps long tool titles inside the available column", () => {
    for (const [name, source] of workProcessSources) {
      expect(source, `${name} lacks a min-width guard`).toContain("min-width: 0");
      expect(source, `${name} lacks a max-width guard`).toContain("max-width: 100%");
    }
    for (const [name, source] of workProcessSources) {
      if (name === "LiveTurnRow") continue;
      expect(source, `${name} lacks inline-size containment`).toContain("contain: inline-size");
    }
    expect(toolCallSource).toMatch(/\.tool-row-title\s*\{[^}]*min-width:\s*0;[^}]*max-width:\s*100%;[^}]*overflow:\s*hidden;[^}]*text-overflow:\s*ellipsis;[^}]*white-space:\s*nowrap;/s);
    expect(toolStepSource).toMatch(/\.tool-step-heading strong\s*\{[^}]*min-width:\s*0;[^}]*max-width:\s*100%;[^}]*overflow:\s*hidden;[^}]*text-overflow:\s*ellipsis;[^}]*white-space:\s*nowrap;/s);
    expect(toolStepSource).toContain("overflow-wrap: anywhere");
    expect(dispatchedSource).toContain("overflow-wrap: anywhere");
  });

  it("keeps duration and subagent filter counts at full semantic text contrast", () => {
    expect(toolCallSource).not.toContain("opacity-70");
    expect(reasoningSource).not.toContain("opacity-70");
    expect(traceDialogSource).not.toMatch(/\.subagent-filter-count[^}]*opacity/);
  });

  it("renders a long unbroken tool title inside its truncating row line", () => {
    const title = `Execute ${"very-long-unbroken-command-segment-".repeat(8)}tail`;
    const panel = mount(ToolCallPanel, {
      props: { steps: [{ toolCallId: "long", title, kind: "execute", status: "running" }] },
    });
    const line = panel.get(".tool-row-title");
    expect(line.text()).toBe(title);
    expect(line.attributes("title")).toBe(title);
  });

  it("keeps completed states neutral instead of green success capsules", () => {
    for (const [name, source] of workProcessSources) {
      expect(source, `${name} reintroduced a green background`).not.toMatch(/background[^;\n]*(?:--success|--c-run|--c-success|bg-run\/)/);
      expect(source, `${name} reintroduced a green status text color`).not.toMatch(/color:\s*(?:var\(--success\)|rgb\(var\(--c-run\)\))/);
    }
    for (const source of [planSource, reasoningSource, toolCallSource, toolStepSource, subagentSource, dispatchedSource, pluginTimelineSource, traceDialogSource, roundStripSource, liveTurnSource]) {
      expect(source).not.toContain("text-run");
    }
    expect(toolCallSource).not.toContain("tool-finished");
    expect(reasoningSource).not.toContain("reasoning-done");
    expect(toolStepSource).not.toMatch(/\.tool-step-status\.is-success[^}]*background/);
    expect(pluginTimelineSource).not.toContain("--success");
    expect(subagentSource).not.toContain("--success");
    expect(traceDialogSource).not.toContain("--success");
    expect(dispatchedSource).not.toContain("--success");
    expect(roundStripSource).not.toContain("--success");
    expect(liveTurnSource).not.toContain("--success");
  });

  it("removes vertical step connectors and ordinary card shadows", () => {
    for (const [name, source] of workProcessSources) {
      expect(source, `${name} still draws a border-left spine`).not.toMatch(/border-l-2|border-left:\s*2px/);
    }
    for (const [name, source] of workProcessSources) {
      if (name === "SubagentTraceDialog") continue;
      expect(source, `${name} still has a box-shadow`).not.toContain("box-shadow");
    }
    expect(traceDialogSource).toContain("box-shadow: 0 1rem 2.5rem");
  });

  it("keeps icon-only controls labelled and preserves mobile/reduced-motion affordances", () => {
    for (const source of [toolDetailSource, toolStepSource, traceDialogSource, dispatchedSource]) {
      expect(source).toMatch(/:aria-label=|aria-label="[^"]+"/);
      expect(source).toMatch(/:title=|title="[^"]+"/);
    }
    for (const source of [planSource, reasoningSource, toolCallSource, toolStepSource, subagentSource, dispatchedSource, pluginTimelineSource, traceDialogSource, roundStripSource, liveTurnSource]) {
      expect(source).toContain("prefers-reduced-motion: reduce");
    }
    for (const source of [planSource, reasoningSource, toolCallSource, toolStepSource, toolDetailSource, subagentSource, dispatchedSource, pluginTimelineSource, traceDialogSource]) {
      expect(source).toMatch(/pointer: coarse|max-width: (?:390|480|639|1023)px/);
    }
  });

  it("renders bare completed icons in plan, subagent, dispatched and live rows", () => {
    const plan = mount(PlanPanel, {
      props: { entries: [{ content: "Done step", status: "completed" }, { content: "Active step", status: "in_progress" }] },
    });
    expect(plan.get('[data-test="plan-status-completed"] svg').classes()).toContain("lucide-check");
    expect(plan.get('[data-test="plan-status-in_progress"] svg').classes()).toContain("animate-spin");
    expect(plan.get('[data-test="plan-status-in_progress"] svg').classes()).toContain("lucide-loader-pinwheel");

    const subagent = mount(SubagentStepCard, {
      props: {
        subagent: { toolCallId: "sub-1", title: "Scout", status: "done", depth: 0, steps: [] },
        locale: "en",
      },
    });
    expect(subagent.get(".subagent-state").classes()).toContain("lucide-check");
    expect(subagent.get(".subagent-status").classes()).toContain("is-completed");

    const dispatched = mount(DispatchedSessionCard, {
      props: {
        session: { threadId: "s1", title: "Worker", status: "completed", updatedAt: "2026-12-22T00:00:00.000Z" },
        instanceId: "local",
        locale: "en",
      },
    });
    expect(dispatched.get(".dispatched-status").classes()).toContain("is-completed");
    expect(dispatched.get(".dispatched-status svg").classes()).toContain("lucide-check");

    const live = mount(LiveTurnRow, {
      props: { status: "completed", startedAt: "2026-12-22T00:00:00.000Z", locale: "en" },
    });
    expect(live.get(".live-turn-icon").classes()).toContain("lucide-check");
    expect(live.get('[data-test="live-turn-row"]').attributes("data-status")).toBe("completed");

    const reasoning = mount(ReasoningPanel, {
      props: { reasoning: "Finished thought", streaming: false, defaultOpen: true },
    });
    expect(reasoning.find('[data-test="reasoning-done"]').exists()).toBe(false);
    const body = reasoning.get('[data-test="reasoning-body"]').classes();
    expect(body).not.toContain("border-l-2");
    expect(body).toContain("pl-7");
    expect(body).toContain("pr-2");
  });

  it("removes negative horizontal margins from work-process rows and headers and uses symmetric padding", async () => {
    for (const [name, source] of workProcessSources) {
      expect(source, `${name} still has a negative horizontal margin`).not.toMatch(/-mx-/);
      expect(source, `${name} has a negative horizontal CSS margin`).not.toMatch(/margin(?:-left|-right|-inline(?:-start|-end)?)?:\s*-[0-9.]/);
    }
    for (const source of [reasoningSource, toolCallSource]) {
      expect(source).not.toMatch(/-mx-|margin(?:-left|-right|-inline(?:-start|-end)?)?:\s*-/);
      expect(source).toContain("rounded-md px-2 py-1");
    }
    const reasoning = mount(ReasoningPanel, {
      props: { reasoning: "Checking the affected files", defaultOpen: true },
    });
    const reasoningToggle = reasoning.get('[data-test="reasoning-toggle"]');
    expect(reasoningToggle.classes()).toContain("rounded-md");
    expect(reasoningToggle.classes()).toContain("px-2");
    expect(reasoningToggle.classes()).toContain("py-1");
    expect(reasoningToggle.classes()).not.toContain("-mx-1.5");
    expect(reasoning.get('[data-test="reasoning-body"]').classes()).toEqual(expect.arrayContaining(["pl-7", "pr-2"]));

    const tool = mount(ToolCallPanel, {
      props: {
        steps: Array.from({ length: 6 }, (_, index) => ({
          toolCallId: `t-${index}`,
          title: `Step ${index}`,
          kind: "execute" as const,
          status: "success" as const,
        })),
      },
    });
    const toolToggle = tool.get('[data-test="tool-call-toggle"]');
    expect(toolToggle.classes()).toEqual(expect.arrayContaining(["rounded-md", "px-2", "py-1"]));
    expect(toolToggle.classes()).not.toContain("-mx-1.5");
    await toolToggle.trigger("click");
    const row = tool.get('[data-test="tool-row"]');
    expect(row.classes()).toEqual(expect.arrayContaining(["rounded-md", "px-2", "py-1"]));
    expect(row.classes()).not.toContain("-mx-1.5");
    await row.trigger("click");
    const detail = tool.get(".tool-row-detail");
    expect(detail.classes()).toEqual(expect.arrayContaining(["pl-7", "pr-2"]));
  });

  it("marks a successful tool row with a neutral check and keeps the copy command reachable", () => {
    const panel = mount(ToolCallPanel, {
      props: { steps: [{ toolCallId: "t1", title: "Read file", kind: "read", status: "success" }] },
    });
    expect(panel.find('[data-test="tool-finished"]').exists()).toBe(false);
    expect(panel.findAll('[data-test="tool-row"]')).toHaveLength(0);

    const detail = mount(ToolStepDetail, {
      props: { step: { toolCallId: "t1", title: "Run", kind: "execute", status: "success", durationMs: 1250, rawInput: { command: "bun test" }, rawOutput: "ok" }, locale: "en" },
      global: { stubs: { StreamMarkdown: true } },
    });
    expect(detail.get('[data-test="tool-step-status-success"]').text()).toBe("Done");
    expect(detail.find('[data-test="tool-step-copy-command"]').attributes("aria-label")).toBe("Copy command");
    expect(detail.find('[data-test="tool-step-copy-command"]').attributes("title")).toBe("Copy command");
  });

  it("height-tweens every work fold with CSS Grid and cuts it off under reduced motion", async () => {
    for (const [name, source] of [["PlanPanel", planSource], ["ReasoningPanel", reasoningSource], ["ToolCallPanel", toolCallSource]] as Array<[string, string]>) {
      expect(source, `${name} lacks the grid fold wrapper`).toMatch(/\.work-fold \{[^}]*display: grid;[^}]*grid-template-rows: 1fr;/s);
      expect(source, `${name} lacks the zero-height grid row`).toContain("grid-template-rows: 0fr");
      expect(source, `${name} lacks the clipped fold inner`).toMatch(/\.work-fold-inner \{[^}]*min-height: 0;[^}]*overflow: hidden;/s);
      expect(source, `${name} lacks the 180ms spring grid transition`).toContain("grid-template-rows var(--dur-base, 180ms) var(--ease-spring, cubic-bezier(0.22, 1, 0.36, 1))");
      if (name === "PlanPanel") {
        expect(source).not.toContain('@before-leave="lockFold"');
        expect(source).toContain(':inert="listVisible ? undefined : true"');
        expect(source).toContain(':aria-hidden="listVisible ? undefined : \'true\'"');
      } else {
        expect(source, `${name} lacks the leave lock`).toContain("@before-leave=\"lockFold\"");
        expect(source, `${name} does not inert the leaving fold`).toContain('el.setAttribute("inert", "")');
      }
      const reduce = source.slice(source.lastIndexOf("@media (prefers-reduced-motion: reduce)"));
      expect(reduce, `${name} keeps fold motion under reduced motion`).toMatch(/\.work-fold-enter-active,[\s\S]*?\.work-fold-leave-active[^{]*\{[^}]*transition: none;/);
    }

    const reasoning = mount(ReasoningPanel, { props: { reasoning: "Checking the affected files" } });
    expect(reasoning.find("[data-test='reasoning-body']").exists()).toBe(false);
    await reasoning.get('[data-test="reasoning-toggle"]').trigger("click");
    const reasoningFold = reasoning.get(".work-fold");
    expect(reasoningFold.get('[data-test="reasoning-body"]').text()).toContain("Checking the affected files");
    expect(reasoningFold.get(".work-fold-inner").element).toBeInstanceOf(HTMLElement);

    const tool = mount(ToolCallPanel, {
      props: { steps: [{ toolCallId: "t1", title: "Run tests", kind: "execute", status: "success", rawInput: { command: "bun test" } }] },
    });
    await tool.get('[data-test="tool-call-toggle"]').trigger("click");
    expect(tool.get(".work-fold.work-list-fold .work-fold-inner").element).toBeInstanceOf(HTMLElement);
    await tool.get('[data-test="tool-row"]').trigger("click");
    expect(tool.get(".work-fold.tool-row-detail .work-fold-inner").element).toBeInstanceOf(HTMLElement);

    const plan = mount(PlanPanel, { props: { entries: [{ content: "Read the diff", status: "completed" }] } });
    expect(plan.get("#plan-list").classes()).toContain("work-fold");
    expect(plan.get("#plan-list .work-fold-inner").element).toBeInstanceOf(HTMLElement);
  });

  it("compacts mobile headers, rows, toolbar and non-interactive status icons without 44px padding", () => {
    const toolMobile = toolCallSource.slice(toolCallSource.indexOf("@media (max-width: 640px)"));
    expect(toolMobile.length).toBeGreaterThan(0);
    expect(toolMobile).toMatch(/\.work-header,\s*\.work-row \{[^}]*min-height: 2rem;/s);
    expect(toolMobile).toMatch(/\.tool-panel-toolbar-button \{[^}]*min-height: 1\.875rem;/s);
    expect(toolMobile).toContain("flex-wrap: nowrap");
    expect(toolMobile).toMatch(/\.tool-status svg \{[^}]*width: 14px;[^}]*height: 14px;/s);
    expect(toolCallSource).not.toMatch(/@media \(pointer: coarse\) \{[\s\S]*?\.tool-status \{[^}]*min-(?:height|width): 2\.75rem;/);
    expect(toolCallSource).not.toContain(".tool-status {\n    min-width: 2.75rem;");
    expect(toolCallSource).toContain('data-test="tool-status-badge"');
    expect(toolCallSource).toContain(':size="14"');

    const reasoningMobile = reasoningSource.slice(reasoningSource.indexOf("@media (max-width: 640px)"));
    expect(reasoningMobile.length).toBeGreaterThan(0);
    expect(reasoningMobile).toMatch(/\.work-header \{[^}]*min-height: 2rem;/s);

    const planMobile = planSource.slice(planSource.indexOf("@media (max-width: 640px)"));
    expect(planMobile.length).toBeGreaterThan(0);
    expect(planMobile).toMatch(/\.plan-panel \.work-header \{[^}]*min-height: 2rem;[^}]*margin-bottom: 0;/s);
  });

  it("collapses the mobile plan to its active step and smoothly reveals the full list on demand", async () => {
    const originalWidth = window.innerWidth;
    Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: 390 });
    try {
      const entries = [
        { content: "Read the diff", status: "completed" as const },
        { content: "Apply the patch", status: "in_progress" as const },
        { content: "Report back", status: "pending" as const },
      ];
      const plan = mount(PlanPanel, { props: { entries } });
      const toggle = plan.get('[data-test="plan-toggle"]');
      expect(toggle.attributes("aria-expanded")).toBe("false");
      expect(plan.find('[data-test="plan-peek"]').text()).toContain("Apply the patch");
      const folds = plan.findAll(".plan-mobile-fold");
      expect(folds).toHaveLength(2);
      expect(folds.every((fold) => !fold.classes().includes("is-open"))).toBe(true);
      expect(folds.every((fold) => fold.attributes("inert") !== undefined)).toBe(true);
      expect(plan.find(".work-chevron").classes()).not.toContain("is-open");

      await toggle.trigger("click");
      expect(toggle.attributes("aria-expanded")).toBe("true");
      expect(plan.findAll(".plan-mobile-fold").every((fold) => fold.classes().includes("is-open"))).toBe(true);
      expect(plan.findAll(".plan-mobile-fold").every((fold) => fold.attributes("inert") === undefined)).toBe(true);
      expect(plan.find(".work-chevron").classes()).toContain("is-open");
      expect(plan.findAll('[data-test="plan-status-completed"]')).toHaveLength(1);
      expect(plan.findAll('[data-test="plan-status-pending"]')).toHaveLength(1);

      await toggle.trigger("click");
      expect(toggle.attributes("aria-expanded")).toBe("false");
      expect(plan.findAll(".plan-mobile-fold").every((fold) => !fold.classes().includes("is-open"))).toBe(true);

      const settled = mount(PlanPanel, {
        props: { entries: [{ content: "Read the diff", status: "completed" as const }, { content: "Report back", status: "pending" as const }] },
      });
      expect(settled.find('[data-test="plan-peek"]').exists()).toBe(false);
      expect(settled.get('[data-test="plan-toggle"]').attributes("aria-expanded")).toBe("false");
      expect(settled.findAll(".plan-mobile-fold").every((fold) => fold.attributes("inert") !== undefined)).toBe(true);
      await settled.get('[data-test="plan-toggle"]').trigger("click");
      expect(settled.findAll(".plan-mobile-fold").every((fold) => fold.classes().includes("is-open"))).toBe(true);
      expect(settled.findAll('[data-test="plan-status-completed"]')).toHaveLength(1);
      expect(settled.findAll('[data-test="plan-status-pending"]')).toHaveLength(1);
    } finally {
      Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: originalWidth });
    }
  });

  it("clears inert and aria-hidden when the desktop plan is expanded again or resized to mobile", async () => {
    const originalWidth = window.innerWidth;
    Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: 1024 });
    try {
      const plan = mount(PlanPanel, {
        props: {
          entries: [
            { content: "Read the diff", status: "completed" as const },
            { content: "Apply the patch", status: "in_progress" as const },
          ],
        },
      });
      const list = plan.get("#plan-list");
      expect(list.attributes("inert")).toBeUndefined();
      expect(list.attributes("aria-hidden")).toBeUndefined();

      await plan.get('[data-test="plan-toggle"]').trigger("click");
      expect(list.attributes("inert")).toBeDefined();
      expect(list.attributes("aria-hidden")).toBe("true");
      expect(list.element.hasAttribute("inert")).toBe(true);

      await plan.get('[data-test="plan-toggle"]').trigger("click");
      expect(list.attributes("inert")).toBeUndefined();
      expect(list.attributes("aria-hidden")).toBeUndefined();
      expect(list.element.hasAttribute("inert")).toBe(false);
      expect(list.element.getAttribute("aria-hidden")).toBeNull();
      expect(plan.get('[data-test="plan-toggle"]').attributes("aria-expanded")).toBe("true");
      expect(plan.findAll("#plan-list li")).toHaveLength(2);

      await plan.get('[data-test="plan-toggle"]').trigger("click");
      expect(list.attributes("inert")).toBeDefined();
      expect(list.attributes("aria-hidden")).toBe("true");
      Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: 390 });
      window.dispatchEvent(new Event("resize"));
      await nextTick();
      expect(list.attributes("inert")).toBeUndefined();
      expect(list.attributes("aria-hidden")).toBeUndefined();
      expect(list.element.hasAttribute("inert")).toBe(false);
      expect(plan.findAll(".plan-mobile-fold").every((fold) => fold.attributes("inert") !== undefined)).toBe(true);
    } finally {
      Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: originalWidth });
    }
  });

  it("fades the mobile plan fold with the same spring timing and cuts it under reduced motion", () => {
    expect(planSource).toMatch(/\.plan-mobile-fold \{[^}]*opacity: 0;[^}]*transition: grid-template-rows var\(--dur-base, 180ms\) var\(--ease-spring, cubic-bezier\(0\.22, 1, 0\.36, 1\)\), opacity var\(--dur-base, 180ms\) var\(--ease-spring, cubic-bezier\(0\.22, 1, 0\.36, 1\)\);/s);
    expect(planSource).toMatch(/\.plan-mobile-fold\.is-open \{[^}]*grid-template-rows: 1fr;[^}]*opacity: 1;/s);
    const reduce = planSource.slice(planSource.lastIndexOf("@media (prefers-reduced-motion: reduce)"));
    expect(reduce).toMatch(/\.plan-mobile-fold,[\s\S]*?\{[^}]*transition: none;/);
  });
});
