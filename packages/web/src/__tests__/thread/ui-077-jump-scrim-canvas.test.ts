import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parse, compileStyle } from "@vue/compiler-sfc";

const HERE = dirname(fileURLToPath(import.meta.url));
const read = (rel: string) => readFileSync(join(HERE, "../..", rel), "utf8");

function scopedCss(rel: string, id = "data-v-ui077"): string {
  const { descriptor } = parse(read(rel));
  const style = descriptor.styles[0];
  if (!style) return "";
  const result = compileStyle({ source: style.content, filename: rel, id, scoped: true });
  expect(result.errors).toEqual([]);
  return result.code.replace(/\s+/g, " ");
}

describe("UI-077 jump-scrim canvas slot", () => {
  it("paints the scrim from the inherited pane canvas slot with a --c-bg fallback", () => {
    const source = read("components/TranscriptJumpLatest.vue");
    const style = source.slice(source.indexOf("<style"));
    expect(style).toContain("rgb(var(--thread-canvas-rgb, var(--c-bg))) 16%");
    expect(style).toContain("rgb(var(--thread-canvas-rgb, var(--c-bg)) / .82) 52%");
    expect(style).toContain("rgb(var(--thread-canvas-rgb, var(--c-bg)) / 0)");
    expect(style).not.toContain("rgb(var(--c-bg)) 16%");
    expect(style).not.toContain("rgb(var(--c-bg) / .82)");
    expect(style).not.toContain("rgb(var(--c-bg) / 0)");

    const flat = scopedCss("components/TranscriptJumpLatest.vue");
    expect(flat).toContain(
      "background: linear-gradient(to top, rgb(var(--thread-canvas-rgb, var(--c-bg))) 16%, rgb(var(--thread-canvas-rgb, var(--c-bg)) / .82) 52%, rgb(var(--thread-canvas-rgb, var(--c-bg)) / 0));",
    );
  });

  it("defines the pane canvas slot for desktop light/dark, right sidebar, mobile and mobile chrome", () => {
    const flat = scopedCss("thread/ThreadPane.vue", "data-v-pane");

    // Desktop main canvas: raised light sheet, L1 surface in dark.
    expect(flat).toContain(".thread-pane[data-v-pane] { --thread-canvas-rgb: var(--c-raised);");
    expect(flat).toContain(".dark .thread-pane[data-v-pane] { --thread-canvas-rgb: var(--c-surface); }");

    // The right sidebar paints --surface rather than the main raised sheet.
    expect(flat).toContain(
      ".rsb .thread-pane[data-v-pane], .dark .rsb .thread-pane[data-v-pane] { --thread-canvas-rgb: var(--c-surface); }",
    );

    // Mobile and mobile-chrome panes paint --bg themselves in both themes.
    expect(flat).toContain(
      "@media (max-width: 1023px) { .thread-pane[data-v-pane], .dark .thread-pane[data-v-pane], .rsb .thread-pane[data-v-pane], .dark .rsb .thread-pane[data-v-pane] { --thread-canvas-rgb: var(--c-bg); background: var(--bg); } }",
    );
    expect(flat).toContain(
      ".thread-pane.has-mobile-chrome[data-v-pane], .dark .thread-pane.has-mobile-chrome[data-v-pane], .rsb .thread-pane.has-mobile-chrome[data-v-pane], .dark .rsb .thread-pane.has-mobile-chrome[data-v-pane] { --thread-canvas-rgb: var(--c-bg); background: var(--bg); }",
    );

    // The global theme/sidebar ancestors must stay unscoped and not leak bare rules.
    expect(flat).not.toContain(":global");
    expect(flat).not.toMatch(/\.dark \{ --thread-canvas-rgb/);
  });
});
