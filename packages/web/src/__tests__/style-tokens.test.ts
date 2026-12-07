import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const SRC_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

function collectFiles(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== "__tests__" && entry.name !== "node_modules") collectFiles(full, out);
    } else if (entry.name.endsWith(".vue") || entry.name.endsWith(".css")) {
      out.push(full);
    }
  }
  return out;
}

describe("workbench CSS design tokens", () => {
  it("defines every semantic CSS variable consumed by thread workbench components", () => {
    const styleCss = readFileSync(join(SRC_ROOT, "style.css"), "utf8");
    const defined = new Set<string>();
    for (const match of styleCss.matchAll(/(--[a-zA-Z0-9_-]+)\s*:/g)) {
      defined.add(match[1]!);
    }

    const threadFiles = collectFiles(join(SRC_ROOT, "thread"));
    const missing = new Set<string>();
    for (const file of threadFiles) {
      const source = readFileSync(file, "utf8");
      // Any `var(--name)` without a fallback must be declared in style.css so
      // backgrounds, borders, and text never silently collapse to transparent.
      for (const match of source.matchAll(/var\(\s*(--[a-zA-Z0-9_-]+)\s*\)/g)) {
        const token = match[1]!;
        if (!defined.has(token)) missing.add(token);
      }
    }

    expect([...missing].sort()).toEqual([]);
  });

  it("re-declares semantic color aliases for both :root and .dark", () => {
    const styleCss = readFileSync(join(SRC_ROOT, "style.css"), "utf8");
    expect(styleCss).toMatch(/:root,\s*\.dark\s*\{[\s\S]*--bg:\s*rgb\(var\(--c-bg\)\);/);
    expect(styleCss).toMatch(/:root,\s*\.dark\s*\{[\s\S]*--surface:\s*rgb\(var\(--c-surface\)\);/);
    expect(styleCss).toMatch(/:root,\s*\.dark\s*\{[\s\S]*--border:\s*var\(--hairline-strong\);/);
    expect(styleCss).toMatch(/:root,\s*\.dark\s*\{[\s\S]*--fg:\s*rgb\(var\(--c-fg\)\);/);
    expect(styleCss).toMatch(/:root,\s*\.dark\s*\{[\s\S]*--fg-muted:\s*rgb\(var\(--c-fg-muted\)\);/);
    expect(styleCss).toMatch(/:root,\s*\.dark\s*\{[\s\S]*--accent:\s*rgb\(var\(--c-accent\)\);/);
  });
});
