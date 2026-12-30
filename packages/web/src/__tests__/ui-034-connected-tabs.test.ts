import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * UI-034 connected window tabs (UI-033 baseline): the desktop toolbar sits
 * on the shell ground (--bg), the active WindowTabStrip tab is 36px tall
 * with 8px top corners, canvas-coloured fill, hairline top/side borders,
 * no shadow, and 10px reverse-radius fillets at its bottom corners.
 * The 1px overlap onto the toolbar bottom border is lifted to the strip
 * level so the scroller's overflow-x cannot clip it. Computed geometry
 * is pinned in the dual-project E2E; CenterTabStrip stays untouched.
 */
const HERE = dirname(fileURLToPath(import.meta.url));
const src = (rel: string) => readFileSync(join(HERE, "..", rel), "utf8");

const shell = src("thread/WorkbenchShell.vue");
const strip = src("components/WindowTabStrip.vue");

function rule(source: string, selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return source.match(new RegExp(`${escaped} \\{([^}]*)\\}`))?.[1] ?? "";
}

describe("UI-034 shell toolbar: sunken --bg trough at 40px", () => {
  it("toolbar rides --bg, keeps the hairline bottom border, drops to 2.5rem", () => {
    const bar = rule(shell, ".workbench-toolbar");
    expect(bar).toContain("background: var(--bg);");
    expect(bar).toContain("min-height: 2.5rem;");
    expect(bar).toContain("border-bottom: 1px solid var(--hairline);");
    expect(bar).not.toContain("background: transparent");
    expect(bar).not.toContain("2.75rem");
  });

  it("center cell stretches to the bottom edge, side groups stay centered", () => {
    const center = rule(shell, ".workbench-toolbar-center");
    expect(center).toContain("align-self: stretch;");
    expect(center).toContain("align-items: flex-end;");
    const group = rule(shell, ".workbench-toolbar-group");
    expect(group).toContain("align-items: center;");
    // Canvas colours are untouched: light raised, dark surface.
    expect(rule(shell, ".workbench-main")).toContain("background: var(--raised);");
    expect(shell).toMatch(/\.dark \.workbench-main \{[^}]*background: var\(--surface\);/);
  });

  it("mobile toolbar stays unrendered (v-if !isMobile) and CenterTabStrip is untouched", () => {
    expect(shell).toContain('<header v-if="!isMobile" class="workbench-toolbar">');
    expect(shell).toContain("CenterTabStrip");
  });
});

describe("UI-034 active tab: 36px connected body on the canvas colour", () => {
  it("is 2.25rem tall with 8px square top corners and a local canvas variable shared with the fillets", () => {
    const active = rule(strip, ".window-tab.is-active");
    expect(active).toContain("height: 2.25rem;");
    expect(active).toContain("border-radius: 8px 8px 0 0;");
    expect(active).toContain("background: var(--tab-active-bg);");
    expect(active).toContain("box-shadow: none;");
    expect(active).toContain("border-bottom: 0;");
    expect(active).toContain("position: relative;");
    expect(active).toContain("z-index: 1;");
    expect(active).not.toContain("var(--shadow-select)");
    expect(strip).toContain("--tab-active-bg: var(--raised);");
    expect(strip).toMatch(/\.dark \.window-tab\.is-active[^}]*--tab-active-bg: var\(--surface\);/s);
    // Both fillet gradients consume the same local variable (dark redefines it).
    expect(strip.match(/var\(--tab-active-bg\)/g)?.length).toBeGreaterThanOrEqual(3);
  });

  it("carries hairline top/side borders only (light c-border, dark hairline)", () => {
    const active = rule(strip, ".window-tab.is-active");
    expect(active).toContain("border-top: 1px solid rgb(var(--c-border));");
    expect(active).toContain("border-left: 1px solid rgb(var(--c-border));");
    expect(active).toContain("border-right: 1px solid rgb(var(--c-border));");
    expect(strip).toMatch(/\.dark \.window-tab\.is-active \{[^}]*border-top-color: var\(--hairline\);/);
    expect(strip).toMatch(/\.dark \.window-tab\.is-active \{[^}]*border-left-color: var\(--hairline\);/);
    expect(strip).toMatch(/\.dark \.window-tab\.is-active \{[^}]*border-right-color: var\(--hairline\);/);
  });

  it("lifts the -1px bottom overlap to strip level so overflow-x cannot clip it", () => {
    const stripRule = rule(strip, ".window-tab-strip");
    expect(stripRule).toContain("margin-bottom: -1px;");
    const active = rule(strip, ".window-tab.is-active");
    expect(active).not.toContain("margin-bottom");
    // The strip fills the stretched center cell down to the toolbar edge.
    expect(stripRule).toContain("height: 100%;");
    expect(stripRule).toContain("align-items: flex-end;");
  });
});

describe("UI-034 reverse-radius fillets: 10px radial gradients tangent to the bottom corners", () => {
  it("left fillet: 10px cell left of the tab, transparent quarter centred at its top-left corner", () => {
    const before = rule(strip, ".window-tab.is-active::before");
    expect(before).toContain("left: -10px;");
    expect(before).toContain("radial-gradient(circle at 0 0, transparent 8.75px, var(--tab-active-border) 9px, var(--tab-active-border) 9.75px, var(--tab-active-bg) 10px)");
  });

  it("right fillet mirrors the left with the centre at its top-right corner", () => {
    const after = strip.match(/\.window-tab\.is-active::after \{\s*right: -10px;([^}]*)\}/)?.[0] ?? "";
    expect(after).toContain("right: -10px;");
    expect(after).toContain("radial-gradient(circle at 100% 0, transparent 8.75px, var(--tab-active-border) 9px, var(--tab-active-border) 9.75px, var(--tab-active-bg) 10px)");
  });

  it("shared fillet cell is a 10px square pinned to the bottom edge, click-through", () => {
    const cell = strip.match(/\.window-tab\.is-active::before,\s*\.window-tab\.is-active::after \{([^}]*)\}/)?.[1] ?? "";
    expect(cell).toContain("width: 10px;");
    expect(cell).toContain("height: 10px;");
    expect(cell).toContain("bottom: 0;");
    expect(cell).toContain("pointer-events: none;");
  });

  it("fillets only exist on the active tab", () => {
    expect(strip).not.toMatch(/\.window-tab:not\(\.is-active\)::/);
    expect(strip).not.toMatch(/\.window-tab::before/);
  });
});

describe("UI-034 scroller: fillet room, no mask fade, bottom-anchored row", () => {
  it("pads inline by the fillet radius, drops the mask, aligns tabs to the bottom", () => {
    const scroller = rule(strip, ".window-tab-scroller");
    expect(scroller).toContain("padding-inline: 10px;");
    expect(scroller).toContain("align-items: flex-end;");
    expect(scroller).not.toContain("mask-image");
    expect(strip).not.toContain("mask-image");
    expect(scroller).toContain("overflow-x: auto;");
  });

  it("inactive pills keep the 30px 8px shape, top-aligned with the active tab", () => {
    const tab = rule(strip, ".window-tab");
    expect(tab).toContain("height: 1.875rem;");
    expect(tab).toContain("border-radius: 0.5625rem;");
    const inactive = rule(strip, ".window-tab:not(.is-active)");
    expect(inactive).toContain("margin-bottom: 6px;");
  });

  it("drag-over target is a 2px ink left line, not a fill wash", () => {
    const over = rule(strip, ".window-tab.is-over");
    expect(over).toContain("box-shadow: inset 2px 0 0 var(--focus);");
    expect(over).not.toContain("background: var(--fill-hover)");
  });
});

describe("UI-034 red lines: focus, coarse, reduced motion, close affordance", () => {
  it("keeps the inset focus ring, keyboard handlers, dots and close rules", () => {
    expect(strip).toContain(".window-tab-main:focus-visible");
    expect(strip).toContain("outline-offset: -2px;");
    expect(strip).toContain("onTabKeydown");
    expect(strip).toContain(".window-tab-activity.is-running");
    expect(strip).toContain(".window-tab-activity.is-pending");
    expect(strip).toContain(".window-tab-dirty");
    expect(strip).toContain(".window-tab.is-active .window-tab-close");
    expect(strip).toContain("data-test=\"workbench-window-tab-close\"");
  });

  it("coarse layer still lifts tabs to 40px with a 36px always-visible close", () => {
    expect(strip).toMatch(/@media \(pointer: coarse\) \{[^}]*\.window-tab \{[^}]*height: 2\.5rem;/s);
    expect(strip).toContain("width: 2.25rem;");
  });

  it("R2: coarse layer beats active specificity — active tab 40px, inactive margin cancelled", () => {
    // UI-037 blocker: `.window-tab.is-active` (0,2,0) height 2.25rem used to
    // beat the coarse `.window-tab` (0,1,0) 2.5rem, and the inactive 6px
    // bottom margin survived, misaligning top edges by 10px on touch.
    const coarse = strip.match(/@media \(pointer: coarse\) \{([^]*?)\n\}\n@keyframes/)?.[1] ?? "";
    expect(coarse).toContain(".window-tab.is-active {");
    expect(coarse).toContain("height: 2.5rem;");
    expect(coarse).toContain(".window-tab:not(.is-active) {");
    expect(coarse).toContain("margin-bottom: 0;");
    // Fine-pointer geometry stays exactly as R1 shipped it.
    expect(strip).toContain("height: 2.25rem;");
    expect(strip).toContain("margin-bottom: 6px;");
  });

  it("UI-060: tab colour paints never transition — activation is one atomic frame", () => {
    // The departing tab used to keep fading its white fill/border for
    // ~140ms after its geometry snapped back to a pill, and the arriving
    // tab grew white fillets over a still-grey body. Colours must settle
    // in the same 0ms frame as height/radius/fillets.
    const base = rule(strip, ".window-tab");
    expect(base).toContain("transition:");
    expect(base).not.toContain("background-color");
    expect(base).not.toContain("border-color");
    expect(base).not.toContain("color var(--dur");
    expect(base).not.toContain("transition: all");
    expect(base).toContain("box-shadow var(--dur-fast)");
    expect(base).toContain("opacity var(--dur-fast)");
    const active = rule(strip, ".window-tab.is-active");
    expect(active).not.toContain("background-color");
    expect(active).not.toContain("border-color");
    expect(active).not.toContain("color var(--dur");
    expect(active).not.toContain("transition: all");
    // Hover paint is scoped to inactive tabs only; active tabs never repaint.
    expect(strip).toContain(".window-tab:not(.is-active):hover");
    expect(strip).not.toMatch(/\.window-tab:hover\s*\{/);
  });

  it("reduced motion still kills transitions and smooth scroll", () => {
    expect(strip).toMatch(/@media \(prefers-reduced-motion: reduce\) \{[^}]*\.window-tab-scroller \{[^}]*scroll-behavior: auto;/s);
    expect(strip).toMatch(/@media \(prefers-reduced-motion: reduce\) \{[\s\S]*?\.window-tab,[\s\S]*?transition: none;/);
  });
});
