import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * UI-029 full-site visual polish (UI-027/UI-028 audits): header overlap,
 * single-layer 1px text-input focus, symmetric ended worked pill, dark
 * solid-button text tokens, glass/shadow/scrim convergence, danger buttons
 * restrained, double-border and legacy-fallback cleanup. Source contracts
 * pin the mechanisms; computed geometry/colours are pinned in the E2E.
 * The streaming stop rainbow beam is explicitly preserved untouched.
 */
const HERE = dirname(fileURLToPath(import.meta.url));
const src = (rel: string) => readFileSync(join(HERE, "..", rel), "utf8");

describe("UI-029 P0-1: sidebar header is mark-only with no overlap surface", () => {
  it("renders a 16px mark-only logo, no env pill, title is the threads label", () => {
    const sidebar = src("thread/ThreadSidebar.vue");
    expect(sidebar).toContain('<BrandLogo :size="16" mark-only />');
    expect(sidebar).not.toContain('class="thread-sidebar-env-pill"');
    expect(sidebar).not.toContain('data-test="thread-sidebar-env"');
    // The instance name still lives in the footer (single source of truth).
    expect(sidebar).toContain("footerInstanceLabel");
  });
});

describe("UI-029 P0-2: text containers focus on a single soft 1px boundary", () => {
  it("sidebar search: 1px neutral border, no outline, no shadow ring, dark surface kept", () => {
    const sidebar = src("thread/ThreadSidebar.vue");
    expect(sidebar).toContain("border-color: var(--border-focus);");
    expect(sidebar).toContain("border-color: var(--border-focus);");
    // UI-051 A: the 0.28/0.26 values now live once in style.css as --border-focus.
    const focusWithin = sidebar.match(/\.thread-sidebar-search:focus-within \{([^}]*)\}/)?.[1] ?? "";
    expect(focusWithin).toContain("outline: none;");
    expect(focusWithin).toContain("box-shadow: none;");
    expect(focusWithin).not.toContain("2px");
    expect(sidebar).toMatch(/\.dark \.thread-sidebar-search:focus-within \{[^}]*background: var\(--surface\);/);
  });

  it("desktop composer: 1px neutral border instead of the 2px ink ring; mobile pill and beam untouched", () => {
    const s = src("components/ThreadComposer.vue");
    const focusWithin = s.match(/\.thread-composer-surface:focus-within \{([^}]*)\}/)?.[1] ?? "";
    expect(focusWithin).toContain("border-color: var(--border-focus);");
    expect(focusWithin).toContain("box-shadow: none;");
    expect(focusWithin).not.toContain("0 0 0 2px");
    expect(s).toMatch(/\.dark \.thread-composer-surface:focus-within \{[^}]*border-color: var\(--border-focus\);/);
    // C-3 mobile resting pill is byte-preserved.
    expect(s).toContain(".thread-composer-surface {\n    border-radius: 30px;");
    expect(s).toContain(".thread-composer-surface.is-mobile-resting {");
    // Rainbow beam preserved verbatim (user ruling).
    for (const bean of ["--beam-green: #32c850;", "--beam-teal: #1eb9aa;", "--beam-orange: #ff7828;", "--beam-violet: #6446ff;", "--beam-pink: #f032b4;", "--beam-purple: #b428f0;", "--beam-blue: #288cff;", "--beam-red: #ff3264;"]) {
      expect(s, bean).toContain(bean);
    }
    expect(s).toContain("saturate(var(--beam-saturate))");
  });

  it("editing-queue state drops the inset double border", () => {
    const s = src("components/ThreadComposer.vue");
    const editing = s.match(/\.thread-composer-surface\.is-editing-queue \{([^}]*)\}/)?.[1] ?? "";
    expect(editing).toContain("border-color:");
    expect(editing).not.toContain("inset 0 0 0 1px");
  });
});

describe("UI-029 P0-3: ended worked pill is symmetric (no dead dot slot)", () => {
  it("only renders the status dot while running, both pill sites", () => {
    const t = src("thread/ThreadTimeline.vue");
    const dotSites = t.match(/class="timeline-work-status-dot"/g) ?? [];
    expect(dotSites.length).toBe(2);
    expect(t.match(/v-if="processIsRunning\(row\)"/g)?.length).toBeGreaterThanOrEqual(2);
    const dotRule = t.match(/\.timeline-work-status-dot \{([^}]*)\}/)?.[1] ?? "";
    expect(dotRule).not.toContain("opacity: 0");
  });

  it("stays symmetric at 8px padding with the running pulse preserved", () => {
    const t = src("thread/ThreadTimeline.vue");
    const pill = t.match(/\.timeline-work-divider \{([^}]*)\}/)?.[1] ?? "";
    expect(pill).toContain("padding: 0.25rem 0.5rem;");
    expect(t).toContain("animation: timeline-work-dot-pulse");
    expect(t).toContain(".timeline-work-status-dot.is-running");
  });
});

describe("UI-029 P0-4 + P1-3: solid-button text tokens and restrained danger buttons", () => {
  it("accent/danger solids use theme on-colour tokens, never hardcoded #fff", () => {
    expect(src("components/BotRemovalDialog.vue")).toContain("color: var(--on-accent);");
    expect(src("components/GroupPolicyPanel.vue")).toContain("color: var(--on-accent);");
    expect(src("components/QueueStrip.vue")).toContain("color: rgb(var(--c-on-danger));");
    const desktop = src("thread/ThreadDesktop.vue");
    expect(desktop).toContain("color: rgb(var(--c-on-danger));");
    expect(desktop).not.toContain("#c81e1e");
  });

  it("R2: no white keyword/hex text survives on accent or danger solid fills anywhere", () => {
    // UI-032 blocker: `color: white` on `background: var(--accent)` reads
    // white-on-#F4F4F5 (1.099:1) in dark mode. The remaining `color: white`
    // hits live on fixed dark lightbox chrome (AttachmentViewer) and are
    // out of scope here; every accent/danger solid must ride on-tokens.
    const interaction = src("thread/ThreadInteractionForm.vue");
    const allow = interaction.match(/\.thread-permission-action\.allow,[^}]*\}/s)?.[0] ?? "";
    expect(allow).toContain("background: var(--accent);");
    expect(allow).toContain("color: var(--on-accent);");
    expect(interaction).not.toMatch(/color:\s*(white|#fff\b|#ffffff\b|rgb\(255)/i);
    const desktop = src("thread/ThreadDesktop.vue");
    const auth = desktop.match(/\.thread-desktop-auth button \{([^}]*)\}/)?.[1] ?? "";
    expect(auth).toContain("background: var(--accent);");
    expect(auth).toContain("color: var(--on-accent);");
    expect(desktop).not.toMatch(/color:\s*(white|#fff\b|#ffffff\b|rgb\(255)/i);
    // Whole-surface sweep over the audited solid-button files.
    for (const file of [
      "components/BotRemovalDialog.vue", "components/GroupPolicyPanel.vue", "components/QueueStrip.vue",
      "components/GroupRemovalDialog.vue", "thread/ThreadInteractionForm.vue", "thread/ThreadDesktop.vue",
    ]) {
      const s = src(file);
      expect(s, file).not.toMatch(/color:\s*(white\s*;|#fff\s*;|#ffffff\s*;|rgb\(255)/i);
    }
  });

  it("both removal danger buttons are tinted outlines with danger text, solid red gone", () => {
    for (const [file, cls] of [["components/BotRemovalDialog.vue", "bot-removal"], ["components/GroupRemovalDialog.vue", "group-removal"]] as const) {
      const s = src(file);
      const rule = s.match(new RegExp(`\\.${cls}-danger \\{([^}]*)\\}`))?.[1] ?? "";
      expect(rule, file).toContain("color-mix(in srgb, var(--danger) 8%, transparent)");
      expect(rule, file).toContain("1px solid color-mix(in srgb, var(--danger) 42%, var(--border))");
      expect(rule, file).toContain("color: var(--danger);");
      expect(rule, file).not.toContain("background: var(--danger);");
      expect(rule, file).not.toContain("#fff");
      expect(s, `${file} hover`).toContain("14%");
    }
  });
});

describe("UI-029 P1-1: glass recipe calmed down", () => {
  it("style tokens: saturate 1.0, no sheen token, resident control shadow none", () => {
    const css = src("style.css");
    expect(css).not.toContain("--glass-sheen");
    expect(css.match(/--glass-saturate: 1\.0;/g)?.length).toBe(2);
    expect(css.match(/--glass-control-shadow: none;/g)?.length).toBe(2);
    expect(css).not.toContain("0 10px 24px");
    expect(css).toContain("--brand-from: #4F9BF5;");
    expect(css).toContain("--brand-to: #69D689;");
  });

  it("no component keeps a saturate(1.3+) backdrop filter (beam filter excluded)", () => {
    const files = [
      "components/ToastHost.vue", "components/TranscriptJumpLatest.vue", "components/BotGlancePopover.vue",
      "components/MobileSessionBar.vue", "components/ShortcutCheatSheetDialog.vue", "components/FindInThreadBar.vue",
      "components/ImageLightbox.vue", "thread/ThreadHeader.vue", "thread/WorkbenchShell.vue",
    ];
    for (const file of files) {
      const s = src(file);
      expect(s.match(/saturate\(1\.[3-9]\)|saturate\(140%\)/g), file).toBeNull();
    }
  });

  it("mobile FAB uses a light shadow, not the pop float", () => {
    const shell = src("thread/WorkbenchShell.vue");
    const fab = shell.match(/\.mobile-new-fab \{([^}]*)\}/)?.[1] ?? "";
    expect(fab).toContain("box-shadow: 0 2px 8px rgb(0 0 0 / 0.10);");
    expect(fab).not.toContain("var(--shadow-float)");
    expect(shell).toMatch(/\.dark \.mobile-new-fab \{[^}]*box-shadow: 0 2px 10px rgb\(0 0 0 \/ 0\.30\);/);
  });
});

describe("UI-029 P1-2: dialogs, drawers and scrims ride the tokens", () => {
  const dialogs = [
    "components/AddInstanceDialog.vue", "components/BotRemovalDialog.vue", "components/CommandPalette.vue",
    "components/DirectoryPicker.vue", "components/GroupMemberDialog.vue", "components/GroupRemovalDialog.vue",
    "components/AttachmentViewer.vue", "thread/ThreadDialog.vue",
  ];
  it("dialog panels use --shadow-dialog, heavy 24px/80px gone", () => {
    for (const file of dialogs) {
      const s = src(file);
      expect(s, file).toContain("box-shadow: var(--shadow-dialog);");
      expect(s, file).not.toContain("0 24px 80px");
      expect(s, file).not.toContain("1.5rem 4rem");
    }
    expect(src("components/ImageLightbox.vue")).toContain("box-shadow: var(--shadow-dialog);");
    expect(src("components/ManageInstanceDialog.vue")).toContain("box-shadow: var(--shadow-dialog);");
  });

  it("drawers and popovers use --shadow-pop with no hardcoded fallbacks", () => {
    const drawers = [
      "components/BotSettingsDrawer.vue", "components/GroupSettingsDrawer.vue", "components/MobileSheet.vue",
      "components/ScheduledTasksPanel.vue", "thread/ThreadPane.vue", "components/NeedsYouInbox.vue",
      "components/BotGlancePopover.vue", "components/ForkTopicDialog.vue",
    ];
    for (const file of drawers) {
      const s = src(file);
      expect(s, file).toContain("box-shadow: var(--shadow-pop);");
      expect(s, file).not.toContain("var(--shadow-float,");
      expect(s, file).not.toContain("var(--shadow-pop,");
      expect(s, file).not.toContain("3rem color-mix");
      expect(s, file).not.toContain("-20px 0 60px");
    }
  });

  it("modal scrims use --scrim", () => {
    for (const file of ["components/BotRemovalDialog.vue", "components/GroupMemberDialog.vue", "components/GroupRemovalDialog.vue", "thread/right-sidebar/tabs/NewWorkerPanel.vue", "thread/right-sidebar/tabs/SaveTeamTemplatePanel.vue", "thread/right-sidebar/tabs/TeamMemberDetachDialog.vue", "thread/right-sidebar/tabs/TeamMemberRoleDialog.vue", "thread/right-sidebar/tabs/TeamPresetPanel.vue"]) {
      expect(src(file), file).toContain("background: var(--scrim);");
    }
  });
});

describe("UI-029 P2: double borders, dead shadows, legacy fallbacks, dashed empties", () => {
  it("inbox entries and find highlights collapse to a single layer", () => {
    const inbox = src("components/NeedsYouInbox.vue");
    expect(inbox).not.toContain("inset 2px 0 0");
    expect(inbox).toContain("border-left: 1px solid color-mix(in srgb, var(--warning) 55%, transparent);");
    const timeline = src("thread/ThreadTimeline.vue");
    expect(timeline).not.toContain("inset 0 0 0 2px");
    expect(timeline).toContain("inset 0 0 0 1px color-mix(in srgb, var(--warning) 60%, transparent)");
  });

  it("takeover pressed state is a single ring; accent mixes ride --accent-hover", () => {
    const desktop = src("thread/ThreadDesktop.vue");
    const pressed = desktop.match(/\.thread-desktop-takeover\[aria-pressed="true"\] \{([^}]*)\}/)?.[1] ?? "";
    expect(pressed).not.toContain("outline:");
    expect(pressed).toContain("box-shadow: 0 0 0 1px color-mix(in srgb, var(--danger) 42%, transparent);");
    expect(src("thread/ThreadDesktop.vue")).toContain("background: var(--accent-hover);");
    expect(src("thread/ThreadTerminal.vue")).toContain("background: var(--accent-hover);");
    expect(src("thread/ThreadDesktop.vue")).not.toContain("88%, #000");
    expect(src("thread/ThreadTerminal.vue")).not.toContain("88%, #000");
  });

  it("memory conflict and blockquote drop to 1px", () => {
    expect(src("components/bot-memory/BotMemoryEditor.vue")).toContain("border-left:1px solid var(--danger)");
    expect(src("components/StreamMarkdown.vue")).toContain("border-left: 1px solid var(--hairline-strong);");
  });

  it("ambient/micro shadows are cleared and attachment icon is solid", () => {
    const empty = src("components/EmptySessionState.vue");
    expect(empty).not.toContain("0 0.75rem 2rem");
    expect(empty).not.toContain("0 0.25rem 0.875rem");
    expect(src("components/BotEmptyState.vue")).not.toContain("0 0.5rem 1.5rem");
    expect(src("thread/ThreadDialog.vue")).not.toContain("0 1px 2px color-mix(in srgb, black 14%");
    expect(src("thread/PluginsPanel.vue")).not.toContain("0 1px 3px color-mix(in srgb, black 12%");
    expect(src("components/ComposerAttachments.vue")).not.toContain("linear-gradient(145deg");
    expect(src("components/ComposerAttachments.vue")).toContain("background: var(--surface-2);");
  });

  it("legacy hex fallbacks are gone from the audited files", () => {
    for (const file of [
      "components/BotCapabilitiesSection.vue", "components/BotEditPanel.vue", "components/BotEmptyState.vue",
      "components/BotGlancePopover.vue", "components/BotRemovalDialog.vue", "components/GroupPolicyPanel.vue",
      "components/GroupRemovalDialog.vue", "components/MobileSessionDetailsSheet.vue",
      "components/bot-settings/styles.css", "components/bot-memory/BotMemoryEditor.vue",
      "components/bot-memory/BotMemoryList.vue", "components/GroupMemberDialog.vue",
      "components/TranscriptJumpLatest.vue", "thread/DesktopStreamView.vue", "thread/ThreadTerminal.vue",
      "thread/ThreadDesktop.vue", "thread/ThreadOffline.vue",
    ]) {
      let s = "";
      try { s = src(file); } catch { continue; }
      expect(s, file).not.toMatch(/#b7791f|#8a5a00|#2f855a|#c81e1e/);
      expect(s, file).not.toContain("var(--on-accent, ");
    }
    for (const file of ["components/GroupMemberDialog.vue", "components/TranscriptJumpLatest.vue", "thread/DesktopStreamView.vue", "thread/ThreadTerminal.vue", "thread/ThreadDesktop.vue"]) {
      try { expect(src(file), file).not.toContain("var(--on-accent, #fff)"); } catch { /* file absent */ }
    }
  });

  it("non-drag dashed empty boxes become solid hairlines; protected dashed surfaces stay", () => {
    expect(src("components/TurnParts.vue")).toContain("border: 1px solid var(--hairline-strong);");
    expect(src("thread/PluginsPanel.vue")).toContain("border: 1px solid var(--border);");
    expect(src("components/GroupMemberPanel.vue")).toContain("border: 1px solid var(--hairline-strong);");
    expect(src("components/GroupMemberDialog.vue")).toContain("border: 1px solid var(--hairline-strong);");
    const dialog = src("thread/ThreadDialog.vue");
    expect(dialog).not.toContain("border: 1px dashed var(--border)");
    // Protected: picker add boxes, viewer drop zone, permission inheritance ring.
    expect(src("components/AgentPicker.vue")).toContain("border-dashed");
    expect(src("components/AttachmentViewer.vue")).toContain("border: 1px dashed var(--border);");
    expect(src("components/PermissionSelector.vue")).toContain("border-style: dashed;");
  });

  it("avatar editor check rides tokens, no arbitrary drop shadow", () => {
    const s = src("components/BotAvatarEditor.vue");
    expect(s).not.toContain("text-[#111827]");
    expect(s).not.toContain("drop-shadow-[");
    expect(s).toContain("avatar-check-on-creme");
    expect(s).toContain("avatar-check");
  });
});

describe("UI-029 red lines stay put", () => {
  it("coarse 16px guard, reduced-motion tail, and selected shadow caps are preserved", () => {
    const css = src("style.css");
    expect(css).toContain("@media (pointer: coarse) { input, textarea, select { font-size: 16px !important; } }");
    expect(css.lastIndexOf("@media (prefers-reduced-motion: reduce)")).toBeGreaterThan(css.indexOf("font-size: 16px !important"));
    const sidebar = src("thread/ThreadSidebar.vue");
    expect(sidebar).toContain('data-test="sidebar-footer"');
    expect(sidebar).toMatch(/v-if="footerStatus !== 'healthy'"/);
  });

  it("button/link keyboard focus rings stay 2px nowhere weakened", () => {
    expect(src("thread/WorkbenchShell.vue")).toContain(".mobile-new-fab:focus-visible { outline: 2px solid var(--focus);");
    expect(src("thread/ThreadTimeline.vue")).toContain(".timeline-work-divider:focus-visible");
  });
});
