import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * UI-039: `xacpx × libraries.dev` Design Token v2 + first material/motion
 * pilots (UI-038 baseline K1–K14). Source contracts live here; computed
 * light/dark geometry and the K9 dark code-block direction are pinned in
 * e2e/ui-039-token-v2.spec.ts.
 */
const HERE = dirname(fileURLToPath(import.meta.url));
const WEB = join(HERE, "../..");
const src = (rel: string) => readFileSync(join(WEB, rel), "utf8");
const styleCss = src("style.css");
const tailwind = readFileSync(join(WEB, "../tailwind.config.js"), "utf8");

function section(source: string, start: string): string {
  const index = source.indexOf(start);
  if (index < 0) return "";
  const open = source.indexOf("{", index);
  let depth = 0;
  for (let i = open; i < source.length; i += 1) {
    if (source[i] === "{") depth += 1;
    else if (source[i] === "}") {
      depth -= 1;
      if (depth === 0) return source.slice(open + 1, i);
    }
  }
  return "";
}

const rootBlock = section(styleCss, ":root {\n  /* L0");
const darkBlock = section(styleCss, ".dark {\n  --c-bg");
const aliasBlock = section(styleCss, ":root,\n.dark {");
const darkAliasBlock = section(styleCss, "/* Token v2 dark-side aliases");

function channels(block: string): Map<string, [number, number, number]> {
  const map = new Map<string, [number, number, number]>();
  for (const match of block.matchAll(/--c-([a-z0-9-]+):\s*(\d+)\s+(\d+)\s+(\d+);/g)) {
    map.set(match[1]!, [Number(match[2]), Number(match[3]), Number(match[4])]);
  }
  return map;
}
const light = channels(rootBlock);
const dark = channels(darkBlock);
const channel = (name: string, darkMode: boolean): [number, number, number] => {
  const value = (darkMode ? dark : light).get(name);
  if (!value) throw new Error(`missing --c-${name}`);
  return value;
};
function contrast(a: [number, number, number], b: [number, number, number]): number {
  const luminance = ([r, g, ble]: [number, number, number]) => {
    const lin = (c: number) => {
      const s = c / 255;
      return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    };
    return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(ble);
  };
  const [x, y] = [luminance(a), luminance(b)];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

describe("UI-039 K1/K2: token table additions with frozen existing values", () => {
  it("adds the new channel triples in both themes", () => {
    expect(rootBlock).toContain("--c-fg-subtle: 108 104 97;");
    expect(rootBlock).toContain("--c-fg-faint: 142 136 123;");
    expect(rootBlock).toContain("--c-stage: 245 244 240;");
    expect(darkBlock).toContain("--c-fg-subtle: 140 141 147;");
    expect(darkBlock).toContain("--c-fg-faint: 110 112 118;");
    expect(darkBlock).toContain("--c-stage: 13 14 16;");
  });

  it("declares every new alias in the shared :root,.dark block and its dark override", () => {
    for (const line of [
      "--fg-subtle: rgb(var(--c-fg-subtle));",
      "--fg-faint: rgb(var(--c-fg-faint));",
      "--stage: rgb(var(--c-stage));",
      "--stage-border: rgba(60, 56, 48, .16);",
      "--icon-fg: rgb(var(--c-fg));",
      "--icon-muted: rgb(var(--c-fg) / .72);",
      "--chip-bg: rgb(var(--c-surface-2));",
      "--chip-bg-hover: color-mix(in srgb, var(--surface-2) 90%, var(--fg));",
      "--chip-bg-pressed: color-mix(in srgb, var(--surface-2) 82%, var(--fg));",
      "--code-chip-bg: rgb(var(--c-fg) / .045);",
      "--code-chip-ring: var(--hairline);",
      "--seg-track-bg: rgb(var(--c-surface-2));",
      "--seg-pill-bg: rgb(var(--c-raised));",
      "--bevel-control: inset 0 0 0 1px rgb(60 56 48 / .06);",
      "--bevel-pill: inset 0 0 0 1px rgb(60 56 48 / .08);",
      "--ghost-text: rgb(var(--c-fg-faint));",
    ]) {
      expect(aliasBlock, line).toContain(line);
    }
    for (const line of [
      "--stage-border: rgba(255 255 255 / .12);",
      "--seg-pill-bg: rgb(var(--c-selected));",
      "--code-chip-bg: rgb(var(--c-fg) / .06);",
      "--bevel-control: inset 0 1px 0 rgb(255 255 255 / .07), inset 0 0 0 1px rgb(255 255 255 / .05);",
      "--bevel-pill: inset 0 1px 0 rgb(255 255 255 / .09), inset 0 0 0 1px rgb(255 255 255 / .06);",
      "--ghost-text: rgb(var(--c-fg-muted));",
    ]) {
      expect(darkAliasBlock, line).toContain(line);
    }
  });

  it("freezes every pre-existing duration, curve and light shadow value", () => {
    for (const line of [
      "--ease-spring: cubic-bezier(0.22, 1, 0.36, 1);",
      "--ease: cubic-bezier(0.25, 1, 0.5, 1);",
      "--ease-exit: cubic-bezier(0.4, 0, 1, 1);",
      "--ease-sheet: cubic-bezier(0.32, 0.72, 0, 1);",
      "--dur-micro: 100ms;",
      "--dur-fast: 140ms;",
      "--dur-base: 180ms;",
      "--dur-sheet: 260ms;",
      "--dur-overlay-in: 180ms;",
      "--dur-overlay-out: 130ms;",
      "--shadow-pop: 0 8px 32px rgb(0 0 0 / .14);",
      "--shadow-dialog: 0 8px 32px rgb(0 0 0 / .14);",
      "--shadow-select: inset 0 0 0 1px var(--hairline-strong);",
    ]) {
      expect(rootBlock, line).toContain(line);
    }
    expect(styleCss.match(/--shadow-card: none;/g)?.length).toBe(2);
    expect(styleCss.match(/--shadow-btn: none;/g)?.length).toBe(2);
    expect(styleCss.match(/--shadow-composer: none;/g)?.length).toBe(2);
  });

  it("adds the new motion scale beside the frozen one", () => {
    for (const line of [
      "--ease-out-smooth: cubic-bezier(.22,1,.36,1);",
      "--ease-bounce: cubic-bezier(.34,1.4,.4,1);",
      "--dur-stagger: 40ms;",
      "--dur-quick: 150ms;",
      "--dur-resize: 300ms;",
      "--dur-open: 250ms;",
      "--dur-close: 150ms;",
      "--scale-pop-in: .97;",
      "--scale-modal: .96;",
      "--scale-pop-out: .99;",
      "--dist-micro: 2px;",
      "--dist-sm: 4px;",
      "--dist-base: 8px;",
      "--dist-md: 12px;",
      "--blur-micro: 4px;",
      "--blur-sm: 8px;",
    ]) {
      expect(rootBlock, line).toContain(line);
    }
  });

  it("extends tailwind with the v2 utilities without touching existing keys", () => {
    for (const line of [
      '"fg-subtle": "rgb(var(--c-fg-subtle) / <alpha-value>)",',
      '"fg-faint": "rgb(var(--c-fg-faint) / <alpha-value>)",',
      'stage: "rgb(var(--c-stage) / <alpha-value>)",',
      'chip: "var(--chip-bg)",',
      '"chip-hover": "var(--chip-bg-hover)",',
      '"chip-pressed": "var(--chip-bg-pressed)",',
      '"seg-track": "var(--seg-track-bg)",',
      '"seg-pill": "var(--seg-pill-bg)",',
      '"bevel-control": "var(--bevel-control)",',
      '"bevel-pill": "var(--bevel-pill)",',
      'stagger: "var(--dur-stagger)",',
      'quick: "var(--dur-quick)",',
      'resize: "var(--dur-resize)",',
      'open: "var(--dur-open)",',
      'close: "var(--dur-close)",',
      'smooth: "var(--ease-out-smooth)",',
      'bounce: "var(--ease-bounce)",',
      'micro: "var(--blur-micro)",',
      'sm: "var(--blur-sm)",',
    ]) {
      expect(tailwind, line).toContain(line);
    }
    // Existing keys stay exactly as they were.
    expect(tailwind).toContain('pop: "var(--shadow-pop)",');
    expect(tailwind).toContain('dialog: "var(--shadow-dialog)",');
    expect(tailwind).not.toContain('stage: "inset');
  });
});

describe("UI-039 K3/K4: overlay shadow ceiling and dialog sources", () => {
  it("light pop/dialog keep the 14% / 32px ceiling; dark gains the 1px top highlight", () => {
    expect(rootBlock).toContain("--shadow-pop: 0 8px 32px rgb(0 0 0 / .14);");
    expect(rootBlock).toContain("--shadow-dialog: 0 8px 32px rgb(0 0 0 / .14);");
    expect(darkBlock).toContain("--shadow-pop: inset 0 1px 0 rgb(255 255 255 / .06), 0 8px 32px rgb(0 0 0 / .45);");
    expect(darkBlock).toContain("--shadow-dialog: inset 0 1px 0 rgb(255 255 255 / .06), 0 8px 32px rgb(0 0 0 / .45);");
    // The dark lines are the only shadow value change and keep the wide 32px term.
    for (const block of [rootBlock, darkBlock]) {
      const pop = /--shadow-pop: ([^;]+);/.exec(block)?.[1] ?? "";
      expect(pop).toContain("0 8px 32px");
      expect(pop).not.toContain("80px");
    }
  });

  it("keeps the Manage / ThreadDialog shadow source line byte-identical (C3)", () => {
    expect(src("components/ManageInstanceDialog.vue")).toContain("box-shadow: var(--shadow-dialog);");
    expect(src("thread/ThreadDialog.vue")).toContain("box-shadow: var(--shadow-dialog);");
  });

  it("switches the dialog enter animations onto the v2 open band and modal scale", () => {
    const manage = src("components/ManageInstanceDialog.vue");
    expect(manage).toContain("animation: manage-panel-in var(--dur-open) var(--ease-out-smooth) both;");
    expect(manage).toContain("scale(var(--scale-modal))");
    const dialog = src("thread/ThreadDialog.vue");
    expect(dialog).toContain("animation: thread-dialog-panel-in var(--dur-open) var(--ease-out-smooth) both;");
    expect(dialog).toContain("scale(var(--scale-modal))");
    expect(dialog).toMatch(/@media \(prefers-reduced-motion: reduce\) \{[\s\S]*\.thread-dialog \{ animation: none; \}/);
  });
});

describe("UI-039 K5/K6: floating menus and the zero-shadow capsule", () => {
  it("SelectMenu, AddTabDropdown and the window-tab context menu ride --shadow-pop", () => {
    const select = src("components/SelectMenu.vue");
    expect(select).toContain("box-shadow: var(--shadow-pop);");
    expect(select).not.toContain("shadow-glass-float");
    const addMenu = src("thread/right-sidebar/AddTabDropdown.vue");
    expect(addMenu).toContain("box-shadow: var(--shadow-pop);");
    expect(addMenu).not.toContain("var(--shadow-press)");
    const windows = src("components/WindowTabStrip.vue");
    expect(windows).toContain("box-shadow: var(--shadow-pop);");
    expect(windows).not.toContain("var(--shadow-card,");
  });

  it("wraps the three menus in the shared ui-pop transition", () => {
    expect(src("components/SelectMenu.vue")).toContain('<Transition name="ui-pop">');
    expect(src("thread/right-sidebar/TabBar.vue")).toContain('<Transition name="ui-pop">');
    expect(src("components/WindowTabStrip.vue")).toContain('<Transition name="ui-pop">');
  });

  it("CenterTabStrip swaps to the seg tokens with no bevel shadow and zero shadow still (C7)", () => {
    const strip = src("components/CenterTabStrip.vue");
    expect(strip).toContain("background: var(--seg-track-bg);");
    expect(strip).toMatch(/\.center-tab\.active \{[^}]*background: var\(--seg-pill-bg\);/);
    expect(strip).toMatch(/\.center-tab\.active \{[^}]*box-shadow: none;/);
    expect(strip).not.toContain("bevel-pill");
  });
});

describe("UI-039 K7/K8: segmented bevel, kbd faint, inline code chip", () => {
  it("AutoReview segmented gets the bevel pill and track without moving focus or metrics", () => {
    const auto = src("components/settings/AutoReviewSettingsSection.vue");
    expect(auto).toMatch(/\.auto-review-segmented \{[^}]*background: var\(--seg-track-bg\);/);
    expect(auto).toMatch(/\.auto-review-segmented button\[aria-checked="true"\] \{[^}]*box-shadow: var\(--bevel-pill\);/);
    expect(auto).toContain(".auto-review-segmented button:focus-visible { outline: 2px solid var(--focus); outline-offset: -2px; }");
    expect(auto).toMatch(/\.auto-review-segmented button \{[^}]*min-height: 2rem;[^}]*padding: 0 0\.75rem;/);
  });

  it("ThreadSidebar ⌘K glyph moves to --fg-faint with its border and coarse hide intact", () => {
    const sidebar = src("thread/ThreadSidebar.vue");
    const kbd = /\.thread-sidebar-search-kbd \{([^}]*)\}/.exec(sidebar)?.[1] ?? "";
    expect(kbd).toContain("color: var(--fg-faint);");
    expect(kbd).toContain("border: 1px solid var(--hairline-strong);");
    expect(sidebar).toMatch(/@media \(pointer: coarse\) \{[\s\S]*?\.thread-sidebar-search-kbd \{ display: none; \}/);
  });

  it("StreamMarkdown inline code reads the shared chip wash with no border or ring", () => {
    const md = src("components/StreamMarkdown.vue");
    const inline = /\.stream-md code \{([\s\S]*?)\}/.exec(md)?.[1] ?? "";
    expect(inline).toContain("background: var(--code-chip-bg);");
    expect(inline).not.toMatch(/border\s*:/);
    expect(inline).not.toContain("box-shadow");
  });
});

describe("UI-039 K9: recessed stage wells", () => {
  it("markdown pre, fenced shell, mermaid view/source and tool output all ride stage + stage-border", () => {
    const md = src("components/StreamMarkdown.vue");
    expect(md).toMatch(/\.stream-md pre \{[^}]*background: var\(--stage\);[^}]*border: 1px solid var\(--stage-border\);/);
    expect(md).toMatch(/\.stream-md \.md-code-block \{[^}]*border: 1px solid var\(--stage-border\);[^}]*background: var\(--stage\);/);
    expect(md).toMatch(/\.stream-md \.mmd-viewport \{[^}]*background: var\(--stage\);/);
    expect(md).toMatch(/\.stream-md \.mmd-source \{[^}]*background: var\(--stage\);[^}]*border: 1px solid var\(--stage-border\);/);
    // The dark "lift" override is gone: both themes read stage.
    expect(md).not.toContain("rgb(255 255 255 / 0.035)");
    expect(md).not.toContain("rgb(var(--c-bg) / 0.65)");
    const tool = src("components/ToolDetail.vue");
    expect(tool).toMatch(/\.tool-detail-code \{[^}]*border: 1px solid var\(--stage-border\);[^}]*background: var\(--stage\);/);
    expect(tool).toMatch(/\.tool-detail-markdown \{[^}]*border: 1px solid var\(--stage-border\);[^}]*background: var\(--stage\);/);
    expect(tool).not.toContain("rgb(var(--c-bg) / .55)");
  });
});

describe("UI-039 K10/K11: asymmetry, reduced motion, typography", () => {
  it("ui-pop / ui-dialog open on dur-open with pop-in and close on dur-close to .99", () => {
    expect(styleCss).toMatch(/\.ui-pop-enter-active \{\s*transition: opacity var\(--dur-open\) var\(--ease-spring\), transform var\(--dur-open\) var\(--ease-spring\);/);
    expect(styleCss).toMatch(/\.ui-pop-leave-active \{[^}]*transition: opacity var\(--dur-close\) var\(--ease-exit\), transform var\(--dur-close\) var\(--ease-exit\);/);
    expect(styleCss).toContain(".ui-pop-enter-from { opacity: 0; transform: scale(var(--scale-pop-in)); }");
    expect(styleCss).toContain(".ui-pop-leave-to { opacity: 0; transform: scale(var(--scale-pop-out)); }");
    expect(styleCss).toContain(".ui-dialog-enter-from { opacity: 0; transform: translateY(6px) scale(var(--scale-modal)); }");
    expect(styleCss).toContain(".ui-dialog-leave-to { opacity: 0; transform: scale(var(--scale-pop-out)); }");
    // Leave never collapses to zero: no scale(0) anywhere in these recipes.
    expect(styleCss.slice(styleCss.indexOf(".ui-pop-enter-active"))).not.toContain("scale(0)");
  });

  it("zeroes the v2 durations inside the existing trailing reduce block (C6)", () => {
    expect(styleCss.match(/@media \(prefers-reduced-motion: reduce\)/g)?.length).toBe(1);
    const reduceIndex = styleCss.lastIndexOf("@media (prefers-reduced-motion: reduce)");
    expect(styleCss.slice(reduceIndex)).toContain(":root { --dur-stagger:0ms; --dur-quick:0ms; --dur-resize:0ms; --dur-open:0ms; --dur-close:0ms; }");
    expect(styleCss.slice(reduceIndex)).toContain(".ui-pop-enter-from, .ui-pop-leave-to");
    expect(styleCss.slice(reduceIndex)).toContain(".pulse-dot");
  });

  it("adds text-wrap before the verbatim coarse-pointer guard", () => {
    const wrapIndex = styleCss.indexOf("h1, h2, h3, h4 { text-wrap: balance; }");
    const proseIndex = styleCss.indexOf("p, li, blockquote, figcaption { text-wrap: pretty; }");
    const guardIndex = styleCss.indexOf("@media (pointer: coarse) { input, textarea, select { font-size: 16px !important; } }");
    const reduceIndex = styleCss.lastIndexOf("@media (prefers-reduced-motion: reduce)");
    expect(wrapIndex).toBeGreaterThan(0);
    expect(proseIndex).toBeGreaterThan(wrapIndex);
    expect(guardIndex).toBeGreaterThan(proseIndex);
    expect(reduceIndex).toBeGreaterThan(guardIndex);
    // The guard, reduce block and their order stay verbatim (ui-019 pins them too).
    expect(styleCss.slice(reduceIndex)).toContain(".pulse-dot");
  });
});

describe("UI-039 K12: contrast rails for subtle / faint / ghost", () => {
  it("fg-subtle clears AA 4.5 on every face it sits on, including surface-2 / raised", () => {
    for (const darkMode of [false, true]) {
      const subtle = channel("fg-subtle", darkMode);
      expect(contrast(subtle, channel("bg", darkMode)), `subtle/bg dark=${darkMode}`).toBeGreaterThanOrEqual(4.5);
      expect(contrast(subtle, channel("surface", darkMode)), `subtle/surface dark=${darkMode}`).toBeGreaterThanOrEqual(4.5);
      expect(contrast(subtle, channel("surface-2", darkMode)), `subtle/surface-2 dark=${darkMode}`).toBeGreaterThanOrEqual(4.5);
      expect(contrast(subtle, channel("raised", darkMode)), `subtle/raised dark=${darkMode}`).toBeGreaterThanOrEqual(4.5);
      // Still one visible step softer than fg-muted on the same face.
      const muted = channel("fg-muted", darkMode);
      expect(contrast(muted, channel("surface-2", darkMode)), `muted/surface-2 dark=${darkMode}`)
        .toBeGreaterThan(contrast(subtle, channel("surface-2", darkMode)));
    }
  });

  it("ghost-text rides faint in light and muted in dark (PRED-002 single track)", () => {
    expect(aliasBlock).toContain("--ghost-text: rgb(var(--c-fg-faint));");
    expect(darkAliasBlock).toContain("--ghost-text: rgb(var(--c-fg-muted));");
    expect(contrast(channel("fg-muted", true), channel("raised", true))).toBeGreaterThanOrEqual(4.5);
    expect(contrast(channel("fg-faint", false), channel("raised", false))).toBeGreaterThanOrEqual(3);
  });
});

describe("UI-039 K8/K13: contrast and frozen surface tokens stay intact", () => {
  it("existing semantic alias block is untouched for the nine pinned names", () => {
    for (const line of [
      "--bg: rgb(var(--c-bg));",
      "--surface: rgb(var(--c-surface));",
      "--surface-2: rgb(var(--c-surface-2));",
      "--raised: rgb(var(--c-raised));",
      "--border: var(--hairline-strong);",
      "--fg: rgb(var(--c-fg));",
      "--fg-muted: rgb(var(--c-fg-muted));",
      "--accent: rgb(var(--c-accent));",
      "--accent-hover: rgb(var(--c-accent-hover));",
      "--on-accent: rgb(var(--c-on-accent));",
      "--selected: rgb(var(--c-selected));",
      "--edge: rgb(var(--c-edge));",
      "--focus: rgb(var(--c-focus));",
      "--danger: rgb(var(--c-danger-text));",
      "--success: rgb(var(--c-run));",
      "--warning: rgb(var(--c-warn));",
    ]) {
      expect(aliasBlock, line).toContain(line);
    }
  });
});
