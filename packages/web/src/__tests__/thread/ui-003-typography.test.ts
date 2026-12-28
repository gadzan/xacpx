import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { flushPromises, mount, type VueWrapper } from "@vue/test-utils";
import { createPinia, setActivePinia } from "pinia";
import ThreadTimeline from "../../thread/ThreadTimeline.vue";
import ThreadInteractionForm from "../../thread/ThreadInteractionForm.vue";
import ThreadSwitchControl from "../../thread/ThreadSwitchControl.vue";
import AgentsManager from "../../components/AgentsManager.vue";
import { createThreadEngine } from "../../thread/store";
import { fakeClient, makeEvent, makeInteraction, makeThread } from "./helpers";

/**
 * UI-003 (UI-001 baseline + UI-002 matrix): time-left meta row + A-class
 * font-size fixes + B-class heading convergence. jsdom has no layout, so
 * geometry is pinned by source contract; computed font sizes are pinned
 * where the component mounts standalone (A1 empty state, A2 question
 * input). The coarse-pointer 16px guard (style.css) is asserted present
 * and untouched — A2's desktop 13px must never override it.
 */
const HERE = dirname(fileURLToPath(import.meta.url));
const src = (rel: string) => readFileSync(join(HERE, "../..", rel), "utf8");
const mounted: VueWrapper[] = [];

beforeEach(() => {
  setActivePinia(createPinia());
  localStorage.setItem("relay-locale", "en");
});
afterEach(() => {
  for (const w of mounted.splice(0)) w.unmount();
  document.body.replaceChildren();
  window.innerWidth = 1280;
});

async function settle(): Promise<void> {
  await flushPromises();
  await new Promise((r) => setTimeout(r, 0));
  await flushPromises();
}

function mountTracked(component: unknown, options: Record<string, unknown> = {}): VueWrapper {
  const wrapper = mount(component as never, { attachTo: document.body, ...options } as never);
  mounted.push(wrapper);
  return wrapper;
}

/** jsdom does not apply Vue scoped <style> blocks, so inject the SFC's
 *  own <style> text (scoped attrs stripped) into the document before
 *  measuring — the numbers then come from the real cascade. Falls back to
 *  the raw computed value when no style block exists. */
const injectedStyles = new Set<string>();
function injectSfcStyles(rel: string): void {
  if (injectedStyles.has(rel)) return;
  injectedStyles.add(rel);
  const raw = src(rel);
  const blocks = [...raw.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)].map((m) => m[1]!);
  if (!blocks.length) return;
  const el = document.createElement("style");
  el.dataset.ui003 = rel;
  el.textContent = blocks.join("\n").replace(/\[data-v-[a-z0-9]+\]/g, "");
  document.head.appendChild(el);
}
function fontSizeOf(el: Element): string {
  // jsdom returns the declared rem verbatim (no root resolution); normalize
  // rem→px at the documented 16px root so expectations read as real px.
  const raw = getComputedStyle(el as HTMLElement).fontSize;
  const rem = raw.match(/^(-?[0-9.]+)rem$/);
  if (rem) return `${Number.parseFloat(rem[1]!) * 16}px`;
  return raw;
}

describe("UI-003 T: timeline meta actions stay right of the time (source contract)", () => {
  const timeline = src("thread/ThreadTimeline.vue");

  it("no order:-1 and no negative margin on meta actions anywhere", () => {
    expect(timeline).not.toMatch(/\.timeline-meta-actions\s*\{[^}]*order:\s*-1/);
    expect(timeline).not.toMatch(/\.timeline-meta-actions\s*\{[^}]*margin-left:\s*-(0\.5625|0\.9375)rem/);
    expect(timeline).not.toContain("-0.5625rem");
    expect(timeline).not.toContain("-0.9375rem");
  });

  it("own-row redundant rules removed; worked coarse spacing kept", () => {
    expect(timeline).not.toMatch(/\.conversation-row\.items-end \.timeline-meta-actions/);
    expect(timeline).toMatch(/\.timeline-meta-worked \{ margin-left: 0\.25rem; \}/);
  });

  it("A1: empty/loading state carries the 13px step", () => {
    expect(timeline).toMatch(/\.thread-timeline-empty\s*\{[^}]*font-size:\s*0\.8125rem;[^}]*line-height:\s*1\.5;/);
  });
});

describe("UI-003 A: computed font sizes where components mount", () => {
  it("A1: empty timeline renders at 13px", async () => {
    injectSfcStyles("thread/ThreadTimeline.vue");
    const wrapper = mountTracked(ThreadTimeline, {
      props: { events: [], kind: "session", scope: { instanceId: "i1", threadId: "t1" } },
    });
    await settle();
    const empty = wrapper.get('[data-test="thread-timeline-empty"]').element;
    expect(fontSizeOf(empty)).toBe("13px");
  });

  it("A2: question input is 13px on desktop; coarse guard stylesheet untouched", async () => {
    injectSfcStyles("thread/ThreadInteractionForm.vue");
    const wrapper = mountTracked(ThreadInteractionForm, {
      props: { interaction: makeInteraction("t1", { kind: "question", prompt: "Which branch?" }), agentName: "Codex", locale: "en" },
    });
    await settle();
    const input = wrapper.get('[data-test="thread-question-answer"]').element;
    expect(fontSizeOf(input)).toBe("13px");
    // The global coarse-pointer guard must still exist verbatim — A2's
    // local 13px never wins over it (16px !important on coarse pointers).
    const css = src("style.css");
    expect(css).toMatch(/@media\s*\(pointer:\s*coarse\)\s*\{[^}]*font-size:\s*16px\s*!important/);
    const form = src("thread/ThreadInteractionForm.vue");
    expect(form).toMatch(/\.thread-interaction-input\s*\{[^}]*font-size:\s*0\.8125rem;/);
  });
});

describe("UI-003 A3/A4 + B: source pins", () => {
  it("A3: switch apply button carries 13px", () => {
    const sw = src("thread/ThreadSwitchControl.vue");
    expect(sw).toMatch(/\.thread-switch-apply\s*\{[^}]*font: inherit;\s*font-size:\s*0\.8125rem;/);
  });

  it("A4: agents row/form buttons 12px; templates/lifecycle keep their own 11px", () => {
    const agents = src("components/AgentsManager.vue");
    // UI-007 R2: row buttons keep the shared 12px rule; form-actions
    // (UiButton) carries its own 12px step outside the font:inherit rule.
    expect(agents).toMatch(/\.agents-add,\s*\.agents-row button\s*\{[^}]*font: inherit;\s*font-size:\s*0\.75rem;/);
    expect(agents).toMatch(/\.agents-form-actions button\s*\{[^}]*font-size:\s*0.75rem;/);
    // UI-007 R2: template pills live under .agents-templates-wall now.
    expect(src("components/AgentsManager.vue")).toMatch(/\.agents-templates-wall button[^}]*font-size:\s*(?:0\.6875|\.6875)rem;/);
    expect(agents).toMatch(/\.agents-lifecycle-action\s*\{[^}]*font-size:\s*\.6875rem;/);
  });

  it("B1-B10 headings converged; KPI exemptions untouched", () => {
    expect(src("thread/ThreadDialog.vue")).toMatch(/\.thread-dialog-title\s*\{[^}]*font-size:\s*0\.9375rem;/);
    expect(src("views/SettingsView.vue")).toContain('class="truncate font-semibold text-base text-fg"');
    expect(src("views/SettingsView.vue")).not.toContain("text-lg");
    expect(src("thread/right-sidebar/EmptyState.vue")).toMatch(/\.rsb-empty-title\s*\{[^}]*font-size:\s*0\.875rem;/);
    expect(src("thread/WorkbenchShell.vue")).toMatch(/\.mobile-team-empty h2\s*\{[^}]*font-size:\s*0\.9375rem;/);
    expect(src("components/BotRemovalDialog.vue")).toMatch(/\.bot-removal-heading h2\s*\{[^}]*font-size:\s*0\.9375rem;/);
    expect(src("components/GroupRemovalDialog.vue")).toMatch(/\.group-removal-heading h2\s*\{[^}]*font-size:\s*0\.9375rem;/);
    const botEmpty = src("components/BotEmptyState.vue");
    expect(botEmpty).toMatch(/\.bot-empty-name-row h2\s*\{[^}]*font-size:\s*0\.9375rem;/);
    expect(botEmpty).toMatch(/@media \(max-width: 600px\)[\s\S]*?\.bot-empty-name-row h2 \{ font-size: 0.875rem; \}/);
    expect(src("components/BotEditPanel.vue")).toMatch(/\.bot-settings-hero h3\s*\{[^}]*font-size:\s*0\.9375rem;/);
    const home = src("components/EmptySessionState.vue");
    expect(home).toMatch(/\.home-hero h2\s*\{[^}]*font-size:\s*1rem;/);
    expect(home).toMatch(/\.home-hero h2\s*\{[^}]*font-size:\s*0.875rem;/);
    expect(src("thread/ThreadHeader.vue")).toMatch(/\.thread-header-name\s*\{[^}]*font-size:\s*0.875rem;/);
    // Exemptions: numeric displays keep their data-scale sizes.
    expect(home).toMatch(/\.home-stat strong\s*\{[^}]*font-size:\s*1.75rem;/);
    expect(src("components/UsageBody.vue")).toMatch(/\.usage-hero-percent\s*\{[^}]*font-size:\s*1.75rem;/);
    expect(src("settings/UsageDashboardSection.vue")).toMatch(/\.usage-kpi strong\s*\{[^}]*font-size:\s*1.125rem;/);
  });

  it("no remaining oversized heading font-size outside the KPI exemption", () => {
    const files = [
      "thread/ThreadDialog.vue", "thread/right-sidebar/EmptyState.vue", "thread/WorkbenchShell.vue",
      "components/BotRemovalDialog.vue", "components/GroupRemovalDialog.vue", "components/BotEmptyState.vue",
      "components/BotEditPanel.vue", "components/EmptySessionState.vue", "thread/ThreadHeader.vue",
    ];
    for (const f of files) {
      expect(src(f), f).not.toMatch(/font-size:\s*(1\.0625|1\.125|1\.25)rem/);
    }
  });
});

describe("UI-003 A3/A4: mounted components", () => {
  it("A3: switch apply matches trigger computed size", async () => {
    injectSfcStyles("thread/ThreadSwitchControl.vue");
    const fake = fakeClient({
      "remote.agents.list": () => ({ agents: [] }),
      "remote.models.list": () => ({ agents: [] }),
      "remote.efforts.list": () => ({ agents: [] }),
    });
    const store = createThreadEngine(fake.client);
    const thread = makeThread({ id: "t1", workspaceId: "w1" });
    const wrapper = mountTracked(ThreadSwitchControl, {
      props: { store, scope: { instanceId: "i1", threadId: "t1" }, thread, agent: "codex", executionInstanceId: "i1", locale: "en" },
    });
    await settle();
    await wrapper.get('[data-test="thread-switch-trigger"]').trigger("click");
    await settle();
    const triggerSize = fontSizeOf(wrapper.get('[data-test="thread-switch-trigger"]').element);
    const apply = wrapper.find('[data-test="thread-switch-apply"]');
    expect(apply.exists()).toBe(true);
    expect(fontSizeOf(apply.element)).toBe(triggerSize);
    expect(fontSizeOf(apply.element)).toBe("13px");
  });

  it("A4: agents rows render buttons at 12px", async () => {
    injectSfcStyles("components/AgentsManager.vue");
    const fake = fakeClient({
      "plugin.admin.agents.list": () => ({
        agents: [{ name: "codex", driver: "codex", configured: true, executable: true }],
        templates: [],
        catalog: [],
      }),
      "remote.agents.list": () => ({ agents: [] }),
    });
    const store = createThreadEngine(fake.client);
    const wrapper = mountTracked(AgentsManager, { props: { store, instanceId: "i1" } });
    await settle();
    const edit = wrapper.find('[data-test="agents-edit-codex"]');
    expect(edit.exists()).toBe(true);
    expect(fontSizeOf(edit.element)).toBe("12px");
  });
});

describe("UI-003 T: meta row DOM order (time before actions)", () => {
  it("agent row: time/worked precede the actions group in DOM order", async () => {
    const at = (s: number) => new Date(Date.UTC(2026, 11, 4, 0, 0, s)).toISOString();
    const events = [
      makeEvent("t1", 1, { kind: "lifecycle", turnId: "turn-1", createdAt: at(0), payload: { action: "turn.started" } }),
      makeEvent("t1", 2, { kind: "message", turnId: "turn-1", createdAt: at(1), payload: { text: "Agent reply", role: "assistant" } }),
      makeEvent("t1", 3, { kind: "lifecycle", turnId: "turn-1", createdAt: at(19), payload: { action: "turn.settled", turnStatus: "completed" } }),
    ];
    const wrapper = mountTracked(ThreadTimeline, {
      props: { events, kind: "session", scope: { instanceId: "i1", threadId: "t1" } },
    });
    await settle();
    const meta = wrapper.get('[data-test="timeline-meta"]');
    const time = meta.get('[data-test="timeline-meta-time"]');
    const actions = meta.find(".timeline-meta-actions");
    expect(actions.exists()).toBe(true);
    // DOM order: time comes before the actions group (actions are right of
    // the time now that order:-1 is gone). jsdom cannot measure layout, so
    // compareDocumentPosition is the order proof; real geometry is E2E's.
    const position = time.element.compareDocumentPosition(actions.element);
    // Node.DOCUMENT_POSITION_FOLLOWING (4): actions follow the time.
    expect(position & 4).toBe(4);
    const worked = meta.find('[data-test="timeline-meta-worked"]');
    expect(worked.exists()).toBe(true);
    expect(time.element.compareDocumentPosition(worked.element) & 4).toBe(4);
  });
});
