import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

/** UI-045: visual unification hard contracts (UI-043 baseline + UI-044 audit). */
const SRC = resolve(process.cwd(), "src");
const read = (rel: string) => readFileSync(resolve(SRC, rel), "utf8");
const readPkg = (rel: string) => readFileSync(resolve(process.cwd(), rel), "utf8");

describe("UI-045 dead classes & scrollbar single-track", () => {
  it("tailwind defines rounded-menu at 10px", () => {
    const cfg = readPkg("tailwind.config.js");
    expect(cfg).toContain('menu: "10px"');
  });

  it("no dead bg-subtle/text-muted classes remain in snippets", () => {
    const s = read("components/ComposerPastedSnippets.vue");
    expect(s).not.toContain("bg-subtle");
    expect(s).not.toContain("text-muted");
    expect(s).toContain("var(--fill-track)");
    expect(s).toContain("var(--fg-muted)");
  });

  it("thin-scroll is single-track webkit with supports-not fallback and no stable gutter", () => {
    const css = read("style.css");
    const block = css.slice(css.indexOf(".thin-scroll::-webkit-scrollbar"), css.indexOf(".detail-scroll"));
    expect(block).not.toContain("scrollbar-gutter");
    expect(block).toContain("::-webkit-scrollbar { width: 8px");
    expect(block).toContain("@supports not selector(::-webkit-scrollbar)");
    expect(block).toContain("scrollbar-width: thin");
    // No bare standard-property declaration outside the fallback block: the
    // base thin-scroll rules must not carry scrollbar-width directly.
    const beforeFallback = block.slice(0, block.indexOf("@supports not selector(::-webkit-scrollbar)"));
    expect(beforeFallback).not.toContain("scrollbar-width");
    expect(block).toContain("@media (hover: none)");

    const completion = read("components/CompletionMenu.vue");
    const menu = completion.match(/\.completion-menu \{([^}]*)\}/)?.[1] ?? "";
    expect(menu).not.toContain("scrollbar-gutter");
    expect(menu).toContain("padding: 0.25rem;");
  });

  it("all three dropdown panels mount thin-scroll", () => {
    expect(read("components/AgentPicker.vue")).toContain("thin-scroll");
    expect(read("components/ModelPicker.vue")).toContain("thin-scroll");
    expect(read("components/SelectMenu.vue")).toContain("thin-scroll");
  });
});

describe("UI-045 overlay glass purge", () => {
  const surfaces = [
    "components/AgentPicker.vue",
    "components/ModelPicker.vue",
    "components/SelectMenu.vue",
    "components/Tooltip.vue",
    "components/ConfirmDialog.vue",
    "components/BotAvatarQuickView.vue",
    "components/BotGlancePopover.vue",
  ];
  for (const rel of surfaces) {
    it(`${rel} carries no glass trio`, () => {
      const s = read(rel);
      expect(s).not.toContain("bg-glass-strong");
      expect(s).not.toContain("shadow-glass-float");
      expect(s).not.toContain("backdrop-blur-glass");
      expect(s).not.toContain("backdrop-saturate-glass");
    });
  }

  it("three dropdowns use solid raised + pop", () => {
    for (const rel of ["components/AgentPicker.vue", "components/ModelPicker.vue", "components/SelectMenu.vue"]) {
      const s = read(rel);
      expect(s).toContain("bg-raised");
      expect(s).toContain("shadow-pop");
      expect(s).toContain("rounded-menu");
    }
  });

  it("ModelPicker highlight carries the inset ring like its siblings", () => {
    expect(read("components/ModelPicker.vue")).toContain("ring-1 ring-inset ring-hairline-strong");
  });

  it("checks are fg ink in both pickers (no accent-text twin)", () => {
    expect(read("components/AgentPicker.vue")).not.toContain("text-accent-text");
    expect(read("components/ModelPicker.vue")).not.toContain("text-accent-text");
  });
});

describe("UI-045 connected tab layers", () => {
  it("workbench-pane mirrors the main dual canvas (never transparent)", () => {
    const s = read("thread/WorkbenchShell.vue");
    const plain = s.match(/\.workbench-pane \{([^}]*)\}/)?.[1] ?? "";
    expect(plain).toContain("background: var(--raised)");
    expect(plain).not.toContain("background: transparent");
    const dark = s.match(/\.dark \.workbench-pane \{([^}]*)\}/)?.[1] ?? "";
    expect(dark).toContain("background: var(--surface)");
    const mainDark = s.match(/\.dark \.workbench-main \{([^}]*)\}/)?.[1] ?? "";
    expect(mainDark).toContain("background: var(--surface)");
  });

  it("thread-pane is transparent on desktop and keeps --bg on mobile", () => {
    const s = read("thread/ThreadPane.vue");
    expect(s).toContain("background: transparent");
    expect(s).toContain("@media (max-width: 1023px)");
    expect(s).toContain(".thread-pane.has-mobile-chrome");
  });

  it("toolbar establishes the press-line stacking context", () => {
    const s = read("thread/WorkbenchShell.vue");
    expect(s).toContain("position: relative;");
    expect(s).toContain("z-index: 2;");
  });

  it("active tab hover no longer repaints with --raised", () => {
    const s = read("components/WindowTabStrip.vue");
    expect(s).not.toContain(".window-tab.is-active:hover");
    expect(s).toContain("--tab-active-border");
  });
});

describe("UI-045 dialog de-nesting & sidebar create removal", () => {
  it("thread-card carries no frame (pure layout)", () => {
    const s = read("thread/ThreadDialog.vue");
    const block = s.slice(s.indexOf(".thread-card {"), s.indexOf(".thread-grid-2"));
    expect(block).not.toContain("border:");
    expect(block).not.toContain("background:");
    expect(block).not.toContain("border-radius");
    expect(block).not.toContain("padding:");
  });

  it("modes segmented uses Token v2 soft track", () => {
    const s = read("thread/ThreadDialog.vue");
    const block = s.slice(s.indexOf(".thread-dialog-modes {"), s.indexOf(".thread-dialog-modes button {"));
    expect(block).toContain("var(--seg-track-bg)");
    expect(block).not.toContain("1px solid var(--border)");
  });

  it("instance capsule is borderless fill-track", () => {
    const s = read("thread/ThreadDialog.vue");
    const block = s.slice(s.indexOf(".thread-dialog-instance {"), s.indexOf(".thread-dialog-close {"));
    expect(block).toContain("var(--fill-track)");
    expect(block).not.toContain("1px solid");
  });

  it("no thread-sidebar-create residue anywhere", () => {
    const s = read("thread/ThreadSidebar.vue");
    expect(s).not.toContain("thread-sidebar-create");
  });
});
