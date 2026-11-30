import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// Redesign PR2 §3.3: focus/accent rings must be solid accent (translucent rings
// like ring-accent/40 fall below the 3:1 non-text contrast minimum).
const SRC = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    if (name === "__tests__" || name === "node_modules") return [];
    const p = join(dir, name);
    return statSync(p).isDirectory() ? walk(p) : /\.(vue|ts|css)$/.test(name) ? [p] : [];
  });
}

describe("focus ring tokens", () => {
  it("has no translucent ring-accent/<n> utilities in src", () => {
    const hits = walk(SRC).flatMap((f) =>
      readFileSync(f, "utf8").split("\n").flatMap((line, i) =>
        /ring-accent\/[0-9]+/.test(line) ? [`${f}:${i + 1}`] : []));
    expect(hits).toEqual([]);
  });

  it("form-field focus rule uses a 2px solid accent ring", () => {
    const css = readFileSync(join(SRC, "style.css"), "utf8");
    expect(css).toContain("box-shadow: 0 0 0 2px rgb(var(--c-accent)) !important;");
  });

  it("global field ring excludes data-ring=\"container\" fields", () => {
    const css = readFileSync(join(SRC, "style.css"), "utf8");
    const rule = css.match(/([^{}]*)\{[^}]*box-shadow: 0 0 0 2px rgb\(var\(--c-accent\)\) !important;/);
    expect(rule).not.toBeNull();
    const selectors = rule![1].replace(/\/\*[\s\S]*?\*\//g, "").split(",").map((x) => x.trim()).filter(Boolean);
    expect(selectors.length).toBeGreaterThan(0);
    for (const sel of selectors) expect(sel).toContain(':not([data-ring="container"])');
    expect(selectors.some((sel) => sel.startsWith("input"))).toBe(true);
    expect(selectors.some((sel) => sel.startsWith("textarea"))).toBe(true);
  });

  it("global field ring excludes invalid fields, which paint a danger focus ring", () => {
    const css = readFileSync(join(SRC, "style.css"), "utf8");
    const rule = css.match(/([^{}]*)\{[^}]*box-shadow: 0 0 0 2px rgb\(var\(--c-accent\)\) !important;/);
    const selectors = rule![1].replace(/\/\*[\s\S]*?\*\//g, "").split(",").map((x) => x.trim()).filter(Boolean);
    for (const sel of selectors) expect(sel).toContain(':not([aria-invalid="true"])');
    // Every aria-invalid field in src must carry its own danger focus ring and
    // drop the browser outline itself (the excluded global rule no longer does),
    // otherwise focus shows the default outline plus the red ring.
    const missing = walk(SRC).filter((f) => f.endsWith(".vue")).flatMap((f) =>
      [...readFileSync(f, "utf8").matchAll(/<(?:input|textarea|select)\b[^>]*aria-invalid[^>]*>/g)]
        .filter((m) => !m[0].includes("focus-visible:ring-danger") || !/(?:^|[\s"'])outline-none(?:[\s"']|$)/.test(m[0]))
        .map(() => f));
    expect(missing).toEqual([]);
  });

  it("signals composer focus without a blue frame", () => {
    // Decision (2026-11-28): a focused conversation surface no longer draws an
    // accent box. Tapping the composer on a phone framed the whole card in 2px
    // accent, which read as a selection state rather than "this field is
    // active". It now lifts its face and strengthens its hairline instead.
    const composer = readFileSync(join(SRC, "components/ConversationComposer.vue"), "utf8");
    const textarea = composer.match(/<textarea[\s\S]*?>/)?.[0] ?? "";
    expect(textarea).toContain('data-ring="container"');
    expect(composer).toContain("focus-within:bg-raised");
    expect(composer).toContain("focus-within:ring-hairline-strong");
    expect(composer).not.toContain("focus-within:ring-accent");
  });

  it("draws no ring on the focused split column", () => {
    // The focused column used to carry a ring (accent, then a neutral hairline).
    // Which pane is primary is already stated by the column header, and the ring
    // read as a selection box; `focusColumn` keeps tracking for the layout
    // primary, so nothing but the paint goes away.
    const split = readFileSync(join(SRC, "components/SplitWorkbench.vue"), "utf8");
    expect(split).toContain("focusColumn(column.id)");
    expect(split).not.toContain("ring-inset");
    expect(split).not.toMatch(/focusedColumnId \?/);
  });

  it("transparent fields inside ringed containers opt out via data-ring=\"container\"", () => {
    const composer = readFileSync(join(SRC, "components/ConversationComposer.vue"), "utf8");
    const textarea = composer.match(/<textarea[\s\S]*?>/)?.[0] ?? "";
    expect(textarea).toContain('data-ring="container"');

    const palette = readFileSync(join(SRC, "components/CommandPalette.vue"), "utf8");
    const input = palette.match(/<input[^>]*data-test="palette-input"[\s\S]*?>/)?.[0] ?? "";
    expect(input).toContain('data-ring="container"');
  });
});
