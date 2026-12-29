import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * UI-019 PR-A (UI-017 baseline §1/§2, UI-018 matrix A-01..A-14): warm
 * paper-stone / obsidian-ink tokens, rounded inset canvas, reshaped left
 * sidebar. Geometry and computed colours are re-pinned in the dual-project
 * E2E; here we pin the token table, the WCAG ratios recomputed from the
 * channel values, and the structural source contracts.
 */
const HERE = dirname(fileURLToPath(import.meta.url));
const src = (rel: string) => readFileSync(join(HERE, "../..", rel), "utf8");

const styleCss = src("style.css");
const shell = src("thread/WorkbenchShell.vue");
const sidebar = src("thread/ThreadSidebar.vue");
const row = src("components/ThreadSidebarRow.vue");

function channel(name: string, dark: boolean): [number, number, number] {
  const blocks = [...styleCss.matchAll(/(:root|\.dark) \{([^}]*)\}/g)];
  const block = dark
    ? blocks.find((b) => b[1] === ".dark")?.[2] ?? ""
    : (blocks.find((b) => b[1] === ":root")?.[2] ?? "");
  const match = new RegExp(`--${name}:\\s*(\\d+) (\\d+) (\\d+)`).exec(block);
  if (!match) throw new Error(`token --${name} (${dark ? "dark" : "light"}) missing`);
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

function luminance([r, g, b]: [number, number, number]): number {
  const lin = (c: number) => {
    const s = c / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

function contrast(a: [number, number, number], b: [number, number, number]): number {
  const [hi, lo] = luminance(a) >= luminance(b) ? [luminance(a), luminance(b)] : [luminance(b), luminance(a)];
  return (hi + 0.05) / (lo + 0.05);
}

describe("UI-019 A1: Scheme A token table", () => {
  it("pins the light paper-stone channels exactly (UI-017 §1.1)", () => {
    expect(channel("c-bg", false)).toEqual([247, 246, 243]);
    expect(channel("c-surface", false)).toEqual([250, 249, 247]);
    expect(channel("c-surface-2", false)).toEqual([236, 234, 228]);
    expect(channel("c-raised", false)).toEqual([255, 255, 255]);
    expect(channel("c-border", false)).toEqual([230, 228, 223]);
    expect(channel("c-edge", false)).toEqual([142, 136, 123]);
    expect(channel("c-selected", false)).toEqual([236, 234, 228]);
    expect(channel("c-fg", false)).toEqual([24, 24, 27]);
    expect(channel("c-fg-muted", false)).toEqual([98, 95, 89]);
    expect(channel("c-accent", false)).toEqual([24, 24, 27]);
    expect(channel("c-accent-hover", false)).toEqual([39, 39, 42]);
    expect(channel("c-accent-text", false)).toEqual([24, 24, 27]);
    expect(channel("c-focus", false)).toEqual([24, 24, 27]);
    expect(channel("c-on-accent", false)).toEqual([255, 255, 255]);
    expect(channel("c-info", false)).toEqual([24, 24, 27]);
  });

  it("pins the dark obsidian channels exactly (UI-017 §1.2)", () => {
    expect(channel("c-bg", true)).toEqual([17, 18, 20]);
    expect(channel("c-surface", true)).toEqual([23, 24, 27]);
    expect(channel("c-surface-2", true)).toEqual([34, 36, 40]);
    expect(channel("c-raised", true)).toEqual([34, 36, 40]);
    expect(channel("c-border", true)).toEqual([46, 47, 51]);
    expect(channel("c-edge", true)).toEqual([122, 124, 130]);
    expect(channel("c-selected", true)).toEqual([34, 36, 40]);
    expect(channel("c-fg", true)).toEqual([244, 244, 245]);
    expect(channel("c-fg-muted", true)).toEqual([161, 161, 166]);
    expect(channel("c-accent", true)).toEqual([244, 244, 245]);
    expect(channel("c-accent-hover", true)).toEqual([228, 228, 231]);
    expect(channel("c-accent-text", true)).toEqual([244, 244, 245]);
    expect(channel("c-focus", true)).toEqual([244, 244, 245]);
    expect(channel("c-on-accent", true)).toEqual([24, 24, 27]);
    expect(channel("c-info", true)).toEqual([244, 244, 245]);
  });

  it("keeps status, syntax and brand colours on their preserved values", () => {
    expect(channel("c-run", false)).toEqual([10, 124, 82]);
    expect(channel("c-run-bright", false)).toEqual([31, 176, 116]);
    expect(channel("c-warn", false)).toEqual([154, 91, 0]);
    expect(channel("c-danger", false)).toEqual([217, 45, 32]);
    expect(channel("c-run", true)).toEqual([52, 211, 153]);
    expect(channel("c-warn", true)).toEqual([255, 159, 10]);
    expect(channel("c-danger", true)).toEqual([255, 105, 97]);
    expect(styleCss).toContain("--brand-from: #4F9BF5;");
    expect(styleCss).toContain("--brand-to: #69D689;");
    expect(styleCss).toContain("--c-syn-keyword: #cf222e;");
    expect(styleCss).toContain("--c-syn-keyword: #ff7b72;");
  });

  it("converges resting shadows and caps overlay shadows", () => {
    for (const token of ["--shadow-card", "--shadow-btn", "--shadow-composer"]) {
      expect(styleCss.match(new RegExp(`${token}: none;`, "g"))?.length, token).toBe(2);
    }
    expect(styleCss).toContain("--shadow-select: inset 0 0 0 1px var(--hairline-strong);");
    expect(styleCss.match(/--shadow-select: inset 0 0 0 1px var\(--hairline-strong\);/g)?.length).toBe(2);
    expect(styleCss).toContain("--shadow-pop: 0 8px 32px rgb(0 0 0 / .14);");
    expect(styleCss).toContain("--shadow-pop: inset 0 1px 0 rgb(255 255 255 / .06), 0 8px 32px rgb(0 0 0 / .45);");
    expect(styleCss).not.toContain("0 113 227");
    expect(styleCss).not.toContain("64 156 255");
    expect(styleCss).not.toContain("0 84 168");
  });

  it("recomputes WCAG ratios from the channel table (text >= 4.5, capsule >= 7, edge >= 3)", () => {
    for (const dark of [false, true]) {
      const bg = channel("c-bg", dark);
      const canvas = dark ? channel("c-surface", dark) : channel("c-raised", dark);
      const capsule = channel("c-selected", dark);
      const fg = channel("c-fg", dark);
      const muted = channel("c-fg-muted", dark);
      const edge = channel("c-edge", dark);
      expect(contrast(fg, bg), `fg/bg dark=${dark}`).toBeGreaterThanOrEqual(4.5);
      expect(contrast(fg, canvas), `fg/canvas dark=${dark}`).toBeGreaterThanOrEqual(4.5);
      expect(contrast(muted, bg), `muted/bg dark=${dark}`).toBeGreaterThanOrEqual(4.5);
      expect(contrast(muted, canvas), `muted/canvas dark=${dark}`).toBeGreaterThanOrEqual(4.5);
      expect(contrast(muted, capsule), `muted/capsule dark=${dark}`).toBeGreaterThanOrEqual(4.5);
      expect(contrast(fg, capsule), `fg/capsule dark=${dark}`).toBeGreaterThanOrEqual(7);
      expect(contrast(channel("c-on-accent", dark), channel("c-accent", dark)), `on-accent/accent dark=${dark}`).toBeGreaterThanOrEqual(4.5);
      expect(contrast(edge, bg), `edge/bg dark=${dark}`).toBeGreaterThanOrEqual(3);
      expect(contrast(edge, canvas), `edge/canvas dark=${dark}`).toBeGreaterThanOrEqual(3);
      expect(contrast(channel("c-focus", dark), canvas), `focus/canvas dark=${dark}`).toBeGreaterThanOrEqual(3);
    }
  });

  it("keeps the coarse-pointer 16px guard verbatim and the reduced-motion block last", () => {
    expect(styleCss).toContain("@media (pointer: coarse) { input, textarea, select { font-size: 16px !important; } }");
    const guardIndex = styleCss.indexOf("font-size: 16px !important");
    const reduceIndex = styleCss.lastIndexOf("@media (prefers-reduced-motion: reduce)");
    expect(reduceIndex).toBeGreaterThan(guardIndex);
    expect(styleCss.slice(reduceIndex)).toContain(".pulse-dot");
  });
});

describe("UI-019 A2: inset canvas shell", () => {
  it("widens the sidebar to 16rem on the shell ground and retargets docked files offsets", () => {
    const sidebarRule = shell.match(/\.workbench-sidebar \{([^}]*)\}/)?.[1] ?? "";
    expect(sidebarRule).toContain("width: 16rem;");
    expect(sidebarRule).toContain("background: var(--bg);");
    expect(shell).not.toContain("14.5rem");
    expect(shell).toContain("left: 16rem");
    expect(shell).toContain("inset: 0 auto 0 16rem");
  });

  it("gives the canvas a 12px radius, warm border and zero shadow in both themes", () => {
    const main = shell.match(/\.workbench-main \{([^}]*)\}/)?.[1] ?? "";
    expect(main).toContain("border: 1px solid rgb(var(--c-border));");
    expect(main).toContain("border-radius: 12px;");
    expect(main).toContain("box-shadow: none;");
    expect(main).not.toContain("var(--shadow-card)");
    expect(shell).toMatch(/\.dark \.workbench-main \{[^}]*background: var\(--surface\);/);
  });
});

describe("UI-019 A3: sidebar reshaping", () => {
  it("turns the search pill into a 10px card with a ⌘K hint hidden on coarse pointers", () => {
    expect(sidebar).toContain('<kbd class="thread-sidebar-search-kbd" aria-hidden="true">⌘K</kbd>');
    const searchRule = sidebar.match(/\.thread-sidebar-search \{([^}]*)\}/)?.[1] ?? "";
    expect(searchRule).toContain("border-radius: 10px;");
    expect(searchRule).toContain("border: 1px solid rgb(var(--c-border));");
    expect(searchRule).toContain("background: var(--surface-2);");
    expect(sidebar).toMatch(/@media \(pointer: coarse\) \{[^}]*\.thread-sidebar-search-kbd \{ display: none; \}/);
    const scroll = sidebar.match(/\.thread-sidebar-scroll \{([^}]*)\}/)?.[1] ?? "";
    expect(scroll).toContain("flex: 1;");
  });

  it("R2 B-1 superseded by UI-029: search focus is a single soft 1px neutral border, no ring", () => {
    const focusWithin = sidebar.match(/\.thread-sidebar-search:focus-within \{([^}]*)\}/)?.[1] ?? "";
    expect(focusWithin).toContain("border-color: rgb(24 24 27 / 0.28);");
    expect(focusWithin).toContain("outline: none;");
    expect(focusWithin).toContain("background: var(--raised);");
    expect(focusWithin).toContain("box-shadow: none;");
    expect(focusWithin).not.toContain("2px");
    expect(sidebar).toMatch(/\.dark \.thread-sidebar-search:focus-within \{[^}]*border-color: rgb\(255 255 255 \/ 0\.26\);[^}]*background: var\(--surface\);/);
    const searchRule = sidebar.match(/\.thread-sidebar-search \{([^}]*)\}/)?.[1] ?? "";
    expect(searchRule).toContain("border-color 120ms ease");
    expect(sidebar).toMatch(/@media \(prefers-reduced-motion: reduce\) \{[\s\S]*?\.thread-sidebar-search, \.thread-sidebar-icon \{ transition: none; \}/);
  });

  it("R2 B-2: footer pads the bottom safe area so the gear clears the home indicator", () => {
    const footer = sidebar.match(/\.thread-sidebar-footer \{([^}]*)\}/)?.[1] ?? "";
    expect(footer).toContain("padding: 0.5rem 0.75rem calc(0.5rem + env(safe-area-inset-bottom, 0px));");
  });

  it("adds the desktop footer with a unique settings entry and no healthy green dot", () => {
    expect(sidebar.match(/data-test="sidebar-settings"/g)).toHaveLength(1);
    expect(sidebar).toContain('data-test="sidebar-footer"');
    expect(sidebar).toContain('data-test="sidebar-footer-dot"');
    expect(sidebar).toContain('href="/settings"');
    expect(sidebar).toMatch(/<footer v-if="!home" class="thread-sidebar-footer"/);
    expect(sidebar).not.toContain('data-test="connection-badge"');
    const dot = sidebar.match(/\.thread-sidebar-footer-dot \{([^}]*)\}/)?.[1] ?? "";
    expect(dot).toContain("width: 6px;");
    expect(dot).toContain("background: rgb(var(--c-warn-dot));");
    expect(sidebar).toMatch(/\.thread-sidebar-footer-dot\.is-offline \{ background: rgb\(var\(--c-danger\)\); \}/);
    expect(sidebar).toMatch(/v-if="footerStatus !== 'healthy'"/);
  });

  it("restyles the brand row: stone mark, 13px/500 name, mark-only logo, no env pill (UI-029 P0-1)", () => {
    expect(sidebar).toContain('<BrandLogo :size="16" mark-only />');
    expect(sidebar).not.toContain('class="thread-sidebar-env-pill"');
    expect(sidebar).toContain('class="thread-sidebar-brand-mark"');
    const mark = sidebar.match(/\.thread-sidebar-brand-mark \{([^}]*)\}/)?.[1] ?? "";
    expect(mark).toContain("border-radius: 8px;");
    expect(mark).toContain("background: var(--selected);");
    expect(mark).toContain("box-shadow: none;");
    const title = sidebar.match(/\.thread-sidebar-title \{([^}]*)\}/)?.[1] ?? "";
    expect(title).toContain("font-size: 0.8125rem;");
    expect(title).toContain("font-weight: 500;");
  });

  it("selects rows with the matte stone capsule at zero shadow and 8px radius", () => {
    const active = row.match(/\.thread-row\.active \{([^}]*)\}/)?.[1] ?? "";
    expect(active).toContain("background: var(--selected);");
    expect(active).toContain("box-shadow: none;");
    expect(active).toContain("border-radius: 8px;");
  });

  it("draws nested rows with a rounded L guide instead of the rotated wedge", () => {
    const nested = row.match(/\.thread-row-nested \.thread-row-main::before \{([^}]*)\}/)?.[1] ?? "";
    expect(nested).toContain("border-left: 1px solid var(--hairline-strong);");
    expect(nested).toContain("border-bottom: 1px solid var(--hairline-strong);");
    expect(nested).toContain("border-bottom-left-radius: 6px;");
    expect(nested).not.toContain("rotate");
  });

  it("reveals row actions in place (opacity only) and keeps them visible on touch", () => {
    const actions = row.match(/\.thread-row-actions \{([^}]*)\}/)?.[1] ?? "";
    expect(actions).toContain("opacity: 0;");
    expect(actions).toContain("pointer-events: none;");
    expect(actions).not.toContain("display: none");
    expect(row).toMatch(/\.thread-row:hover \.thread-row-actions,[\s\S]*?opacity: 1;/);
    expect(row).toMatch(/@media \(hover: none\) \{[\s\S]*?\.thread-row-actions \{[^}]*opacity: 1;/);
    expect(row).toMatch(/@media \(max-width: 1023px\) \{[\s\S]*?\.thread-row-actions \{[^}]*opacity: 1;/);
    const badges = row.match(/\.thread-row-badges \{([^}]*)\}/)?.[1] ?? "";
    expect(badges).toContain("font-variant-numeric: tabular-nums;");
  });
});
