import { describe, expect, it } from "vitest";
import { mount } from "@vue/test-utils";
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
});
