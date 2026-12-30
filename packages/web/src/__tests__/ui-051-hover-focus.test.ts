import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * UI-051 hover/focus unification (UI-049 baseline + UI-050 audit):
 * A) semantic --border-focus / --border-hover tokens in style.css;
 * B) whole-site hover recipe (fill-hover + border-hover, colour back to fg)
 *    and text-input focus recipe (single --border-focus edge, no outline,
 *    no shadow), TopicSwitcher main scene;
 * C) WindowTabStrip fillet cells tuck the full 10px so the side border
 *    has no straight leg below the arc.
 */
const HERE = dirname(fileURLToPath(import.meta.url));
const src = (rel: string) => readFileSync(join(HERE, "..", rel), "utf8");

describe("UI-051 A: semantic border tokens", () => {
  it("defines --border-focus light/dark at the UI-029 values and --border-hover as the hairline-strong alias", () => {
    const css = src("style.css");
    expect(css).toContain("--border-focus: rgb(24 24 27 / 0.28);");
    expect(css).toContain("--border-hover: var(--hairline-strong);");
    expect(css).toMatch(/\.dark \{[^}]*--border-focus: rgb\(255 255 255 \/ 0\.26\);/);
    // The two pre-existing hardcoded sites now read the token (same values).
    expect(src("thread/ThreadSidebar.vue")).toContain("border-color: var(--border-focus);");
    expect(src("components/ThreadComposer.vue")).toContain("border-color: var(--border-focus);");
    expect(src("thread/ThreadSidebar.vue")).not.toContain("rgb(24 24 27 / 0.28)");
    expect(src("thread/ThreadSidebar.vue")).not.toContain("rgb(255 255 255 / 0.26)");
    expect(src("components/ThreadComposer.vue")).not.toContain("rgb(24 24 27 / 0.28)");
    expect(src("components/ThreadComposer.vue")).not.toContain("rgb(255 255 255 / 0.26)");
    // Global text-field rule uses the token; B-tier button ring untouched.
    expect(css).toContain("border-color: var(--border-focus);");
    expect(css).toContain("box-shadow: 0 0 0 2px rgb(var(--c-bg)), 0 0 0 4px rgb(var(--c-focus));");
  });
});

describe("UI-051 B: TopicSwitcher main scene", () => {
  const t = src("components/TopicSwitcher.vue");
  it("trigger hover/open use fill-hover + border-hover, zero accent edge, zero shadow", () => {
    expect(t).toContain(".topic-switcher-trigger:hover, .topic-switcher-trigger[aria-expanded=\"true\"] { background: var(--fill-hover); border-color: var(--border-hover); }");
    expect(t).not.toContain("border-color: var(--accent)");
    expect(t).not.toContain("box-shadow: 0 0 0 2px var(--focus)");
  });
  it("search focus-within is a single soft edge; clear button fills on hover; panel mounts thin-scroll; topic-new returns to fg", () => {
    expect(t).toContain(".topic-search:focus-within { border-color: var(--border-focus); outline: none; box-shadow: none; }");
    expect(t).toContain(".topic-search-clear:hover { background: var(--fill-hover); color: var(--fg); }");
    expect(t).toContain('class="topic-switcher-panel thin-scroll"');
    expect(t).toContain(".topic-row.topic-new { color: var(--fg);");
    expect(t).not.toContain(".topic-row.topic-new { color: var(--accent);");
    // Keyboard row ring and selected mixes survive.
    expect(t).toContain(".topic-row:focus-visible, .topic-search-clear:focus-visible, .topic-retry:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }");
    expect(t).toContain(".topic-topic-row.is-active { border-color: color-mix(in srgb, var(--accent) 25%, var(--hairline));");
  });
});

describe("UI-051 B: whole-site H-tier hover edges converged", () => {
  const files: Array<[string, string[]]> = [
    ["components/AgentsManager.vue", [".agents-templates-toggle:hover", ".agents-templates-wall button:hover", ".agents-lifecycle-action:hover:not(:disabled)"].map((s) => `${s} {`)],
    ["components/BotEmptyState.vue", [".bot-empty-starter:hover {"]],
    ["components/DispatchedSessionCard.vue", [".dispatched-open:hover {"]],
    ["components/GroupMemberDialog.vue", [".group-member-state-action:hover {"]],
    ["components/GroupMemberPanel.vue", [".group-member-add:hover {"]],
    ["thread/ThreadTimeline.vue", ["button.timeline-scheduler-origin:hover {"]],
  ];
  for (const [rel, selectors] of files) {
    it(`${rel}: no hover rule carries an accent border`, () => {
      const s = src(rel);
      for (const sel of selectors) {
        const block = s.match(new RegExp(`${sel.replace(/[.*+?^${"{}"}()|[\]\\]/g, "\\$&")}([^}]*)`))?.[1] ?? "";
        expect(block, `${rel} ${sel}`).toContain("background: var(--fill-hover)");
        expect(block, `${rel} ${sel}`).toContain("border-color: var(--border-hover)");
        expect(block, `${rel} ${sel}`).not.toContain("var(--accent)");
      }
    });
  }
  it("BotMemoryList splits hover (converged) from :focus-visible (ring kept)", () => {
    const s = src("components/bot-memory/BotMemoryList.vue");
    expect(s).toContain(".memory-card:hover { background: var(--fill-hover); border-color: var(--border-hover); }");
    expect(s).toContain(".memory-card:focus-visible { border-color: var(--accent); }");
  });
  it("keeps lawful steady/primary accent states (never touched)", () => {
    const a = src("components/AgentsManager.vue");
    expect(a).toContain(".agents-lifecycle-action.is-primary { border-color: var(--accent); color: var(--accent); }");
    expect(a).toContain(".agents-status.is-ok { color: var(--accent); border-color: var(--accent); }");
  });
});

describe("UI-051 B: A-tier text-input focus converged to a single soft edge", () => {
  const cases: Array<[string, string]> = [
    ["thread/right-sidebar/tabs/TeamPartnerPicker.vue", ".team-partner-search:focus-within"],
    ["thread/ThreadDialog.vue", ".thread-field input:focus,"],
    ["components/AddInstanceDialog.vue", ".field input:focus-visible"],
    ["components/ForkTopicDialog.vue", ".fork-field input:focus"],
    ["components/GroupMemberDialog.vue", ".group-member-search:focus-within"],
    ["components/GroupMemberPanel.vue", ".group-member-search:focus-within"],
    ["components/GroupPolicyPanel.vue", ".group-policy-field textarea:focus"],
    ["components/InstanceFeaturesPanel.vue", ".feature-field input:focus-visible,"],
    ["components/ManageInstanceDialog.vue", ".field input:focus-visible"],
    ["components/NeedsYouInbox.vue", ".inbox-search:focus-within"],
    ["components/settings/AutoReviewSettingsSection.vue", ".auto-review-fields input:focus-visible"],
    ["components/settings/PromptPredictionSettingsSection.vue", ".prompt-prediction-fields input:focus-visible"],
    ["settings/AgentNetSection.vue", ".agent-net-field input:focus-visible"],
    ["components/settings/ChannelSettingsSection.vue", ".channel-cred-input:focus-visible"],
    ["thread/right-sidebar/tabs/NewWorkerPanel.vue", ".nw-field input:focus-visible,"],
    ["thread/right-sidebar/tabs/SaveTeamTemplatePanel.vue", ".st-field input:focus-visible"],
  ];
  for (const [rel, marker] of cases) {
    it(`${rel}: ${marker.slice(0, 40)}... is soft, no thick ring`, () => {
      const s = src(rel);
      const idx = s.indexOf(marker);
      expect(idx, `${rel} marker`).toBeGreaterThan(-1);
      const block = s.slice(idx).match(/\{([^}]*)\}/)?.[1] ?? "";
      expect(block).toContain("border-color: var(--border-focus)");
      expect(block).toContain("outline: none");
      expect(block).toContain("box-shadow: none");
      expect(block).not.toContain("0 0 0 3px");
      expect(block).not.toContain("0 0 0 2px");
      expect(block).not.toContain("--accent) 14%");
    });
  }
  it("preset-select button keeps its B-tier keyboard ring (A18 judged a button, not a select)", () => {
    expect(src("thread/right-sidebar/tabs/TeamPresetPanel.vue")).toContain(".tp-preset-select:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }");
  });
});

describe("UI-051 C: fillet cells tuck the full 10px (no straight leg)", () => {
  const s = src("components/WindowTabStrip.vue");
  it("pins left/right -10px and never the calc(-10px - 1px) offset in code", () => {
    expect(s).toContain("left: -10px;");
    expect(s).toContain("right: -10px;");
    const code = s.replace(/\/\* UI-045 A \+ UI-051 C:[\s\S]*?\*\//, "");
    expect(code).not.toContain("calc(-10px - 1px)");
    // Concentric double gradient and coarse geometry survive untouched.
    expect(s).toContain("transparent 8.75px, var(--tab-active-border) 9px, var(--tab-active-border) 9.75px, var(--tab-active-bg) 10px");
    expect(s).toMatch(/\.window-tab\.is-active \{\s*height: 2\.5rem;/);
  });
});
