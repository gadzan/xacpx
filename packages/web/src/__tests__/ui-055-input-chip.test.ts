import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * UI-056 input-focus tail + chip selected-state + right-rail thin-scroll
 * unification (UI-055 baseline):
 * C) one selected recipe for option chips/pills (border-hover edge,
 *    fill-strong fill, fg text, 600) with B-tier keyboard rings kept;
 * F) the last four text-input focus leftovers converge to a single
 *    --border-focus edge with no 2px ring;
 * S) right-rail scroll containers mount .thin-scroll.
 */
const HERE = dirname(fileURLToPath(import.meta.url));
const src = (rel: string) => readFileSync(join(HERE, "..", rel), "utf8");

const SEL = "border-color: var(--border-hover); background: var(--fill-strong); color: var(--fg); font-weight: 600;";

describe("UI-056 C: chip selected state converges to one recipe, no pure accent edge", () => {
  const cases: Array<[string, string[]]> = [
    ["thread/right-sidebar/tabs/NewWorkerPanel.vue", [".nw-chip.is-selected"]],
    ["thread/right-sidebar/tabs/TeamPresetPanel.vue", [".tp-preset-card.is-selected"]],
    ["components/SubagentTraceDialog.vue", [".subagent-filter.is-active"]],
    ["components/ScheduledTasksPanel.vue", [".task-actions button.task-action-neutral.is-active"]],
    ["components/DirectoryPicker.vue", [".directory-picker-roots button.active"]],
    ["thread/ThreadSwitchControl.vue", [".thread-switch-mobile-segments button.is-selected"]],
  ];
  for (const [rel, selectors] of cases) {
    for (const sel of selectors) {
      it(`${rel} ${sel}: unified selected recipe, zero pure accent`, () => {
        const s = src(rel);
        const block = s.match(new RegExp(`${sel.replace(/[.*+?^${"{}"}()|[\]\\]/g, "\\$&")} \\{([^}]*)`))?.[1] ?? "";
        expect(block, `${rel} ${sel}`).toContain("border-color: var(--border-hover)");
        expect(block, `${rel} ${sel}`).toContain("background: var(--fill-strong)");
        expect(block, `${rel} ${sel}`).toContain("color: var(--fg)");
        expect(block, `${rel} ${sel}`).toContain("font-weight: 600");
        expect(block, `${rel} ${sel}`).not.toContain("var(--accent)");
      });
    }
  }
  it("C4 hover is split from is-active and stays soft on its own", () => {
    const s = src("components/ScheduledTasksPanel.vue");
    const hover = s.match(/\.task-actions button\.task-action-neutral:hover:not\(:disabled\) \{([^}]*)\}/)?.[1] ?? "";
    expect(hover).toContain("border-color: var(--border-hover)");
    expect(hover).toContain("background: var(--fill-hover)");
    expect(hover).toContain("color: var(--fg)");
    expect(hover).not.toContain("var(--accent)");
    expect(s).not.toContain(".task-action-neutral.is-active { border-color: var(--accent)");
  });
  it("keeps B-tier keyboard rings and already-qualified faces untouched", () => {
    expect(src("thread/right-sidebar/tabs/NewWorkerPanel.vue")).toContain(".nw-chip:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }");
    expect(src("components/SubagentTraceDialog.vue")).toContain(".subagent-filter:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }");
    expect(src("thread/ThreadSwitchControl.vue")).toContain("--fill-strong");
    // Primary solid fills stay lawful.
    expect(src("thread/right-sidebar/tabs/NewWorkerPanel.vue")).toContain("background: var(--accent)");
  });
});

describe("UI-056 F: last text-input focus leftovers converge to a single soft edge", () => {
  it("F1 ThreadInteractionForm: text focus is one --border-focus edge, no 2px ring", () => {
    const s = src("thread/ThreadInteractionForm.vue");
    const block = s.match(/\.thread-interaction-input:focus \{([^}]*)\}/)?.[1] ?? "";
    expect(block).toContain("border-color: var(--border-focus);");
    expect(block).toContain("outline: none;");
    expect(block).toContain("box-shadow: none;");
    expect(block).not.toContain("2px");
    expect(s).not.toContain("color-mix(in srgb, var(--accent) 60%");
  });
  it("F2 LoginView: the visible 1px input owns normal and invalid focus edges, no halo", () => {
    const s = src("views/LoginView.vue");
    // The container has no border width; the <input> with border border-hairline
    // is the element that actually paints the 1px edge.
    const inputStart = s.indexOf('id="access-token"');
    expect(inputStart).toBeGreaterThan(-1);
    const inputTag = s.slice(inputStart, s.indexOf("/>", inputStart));
    expect(inputTag).toContain('data-test="token-input"');
    expect(inputTag).toContain("border border-hairline");

    const focus = s.match(/\.token-field input#access-token:focus,\s*\.token-field input#access-token:focus-visible \{([^}]*)\}/)?.[1] ?? "";
    expect(focus).toContain("border-color: var(--border-focus);");
    expect(focus).toContain("outline: none;");
    expect(focus).toContain("box-shadow: none;");
    expect(focus).not.toContain("2px");

    const err = s.match(/\.token-field\.is-invalid input#access-token,\s*\.token-field\.is-invalid input#access-token:focus,\s*\.token-field\.is-invalid input#access-token:focus-visible \{([^}]*)\}/)?.[1] ?? "";
    expect(err).toContain("border-color: color-mix(in srgb, var(--danger) 55%, var(--hairline));");
    expect(err).toContain("outline: none;");
    expect(err).toContain("box-shadow: none;");
    expect(err).not.toContain("2px");
    expect(s).not.toContain("0 0 0 2px color-mix(in srgb, var(--accent) 26%");
    expect(s).not.toContain("0 0 0 2px color-mix(in srgb, var(--danger) 22%");
    expect(s).not.toMatch(/\.token-field\.is-invalid :deep\(input\)/);
  });
  it("F3 FindInThreadBar: input drops its ring; the bar container owns the soft edge; buttons keep B rings", () => {
    const s = src("components/FindInThreadBar.vue");
    const input = s.match(/\.find-in-thread-input:focus-visible \{([^}]*)\}/)?.[1] ?? "";
    expect(input).toContain("outline: none;");
    expect(input).not.toContain("2px");
    expect(s).toMatch(/\.find-in-thread-bar:focus-within \{\s*border-color: var\(--border-focus\);/);
    expect(s).toContain(".find-in-thread-button:focus-visible {");
  });
  it("F4 FilesPanel: both legacy color-mix focus edges now read --border-focus", () => {
    const s = src("components/FilesPanel.vue");
    expect(s).not.toContain("color-mix(in srgb, var(--fg) 32%, var(--border))");
    expect(s).not.toContain("color-mix(in srgb, var(--fg) 30%, var(--border))");
    expect(s).toContain("border-color: var(--border-focus);");
  });
});

describe("UI-056 S: right-rail scroll containers mount .thin-scroll", () => {
  const cases: Array<[string, string]> = [
    ["thread/right-sidebar/tabs/NewWorkerPanel.vue", 'class="nw-body thin-scroll"'],
    ["thread/right-sidebar/tabs/TeamPresetPanel.vue", 'class="tp-body thin-scroll"'],
    ["thread/right-sidebar/tabs/TeamPartnerPicker.vue", 'class="team-partner-list thin-scroll"'],
    ["thread/right-sidebar/tabs/BackgroundTasksTabBody.vue", 'class="rsb-tasks-list thin-scroll"'],
    ["thread/right-sidebar/tabs/ReviewTabBody.vue", 'class="rsb-review-groups thin-scroll"'],
    ["thread/right-sidebar/tabs/ReviewTabBody.vue", 'class="rsb-review-diff-body thin-scroll"'],
    ["thread/right-sidebar/tabs/SideChatTabBody.vue", 'class="rsb-side-messages thin-scroll"'],
    ["thread/right-sidebar/tabs/SaveTeamTemplatePanel.vue", 'class="st-body thin-scroll"'],
    ["thread/right-sidebar/tabs/TeamMemberDetachDialog.vue", 'class="team-detach-dialog thin-scroll"'],
    ["thread/right-sidebar/tabs/TeamMemberRoleDialog.vue", 'class="mri-body thin-scroll"'],
    ["thread/right-sidebar/AddTabDropdown.vue", 'class="rsb-add-menu thin-scroll"'],
    ["thread/right-sidebar/EmptyState.vue", 'class="rsb-empty thin-scroll"'],
  ];
  for (const [rel, needle] of cases) {
    it(`${rel}: mounts ${needle}`, () => {
      expect(src(rel)).toContain(needle);
    });
  }
});
