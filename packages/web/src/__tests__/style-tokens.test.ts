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
    expect(styleCss).toMatch(/:root,\s*\.dark\s*\{[\s\S]*--selected:\s*rgb\(var\(--c-selected\)\);/);
    expect(styleCss).toMatch(/:root,\s*\.dark\s*\{[\s\S]*--edge:\s*rgb\(var\(--c-edge\)\);/);
    expect(styleCss).toMatch(/:root,\s*\.dark\s*\{[\s\S]*--focus:\s*rgb\(var\(--c-focus\)\);/);
  });
});

describe("form field focus treatment", () => {
  const readSource = (relativePath: string) => readFileSync(join(SRC_ROOT, relativePath), "utf8");
  const styleCss = readSource("style.css");

  it("never forces the accent halo on form fields", () => {
    expect(styleCss).not.toMatch(/box-shadow:\s*0 0 0 2px rgb\(var\(--c-accent\)\)\s*!important/);
  });

  it("clears native and global focus frames on text fields and textareas", () => {
    expect(styleCss).toMatch(
      /input:not\(\[type="checkbox"\]\)[\s\S]*?:focus-visible\s*\{[^}]*outline:\s*none;[^}]*box-shadow:\s*none;/,
    );
    expect(styleCss).toMatch(/textarea:not\(\[data-ring="container"\]\):focus-visible\s*\{[^}]*outline:\s*none;[^}]*box-shadow:\s*none;/);
    expect(styleCss).toMatch(/input\[data-ring="container"\]:focus-visible[\s\S]*?\{[^}]*outline:\s*none;[^}]*box-shadow:\s*none;/);
  });

  it("marks embedded search fields as container-ringed", () => {
    for (const file of [
      "components/CommandPalette.vue",
      "components/ThreadComposer.vue",
      "components/FilesPanel.vue",
      "components/SelectMenu.vue",
      "components/ThreadSidebarRow.vue",
      "components/MobileSplitSheets.vue",
      "components/QuickSwitchSheet.vue",
    ]) {
      expect(readSource(file), file).toContain('data-ring="container"');
    }
  });

  it("keeps core pickers and containers off accent focus frames", () => {
    for (const file of ["components/AgentPicker.vue", "components/ModelPicker.vue", "views/LoginView.vue"]) {
      const source = readSource(file);
      expect(source, file).not.toContain("focus:border-accent");
      expect(source, file).not.toContain("focus:ring-2");
    }
    expect(readSource("components/ThreadComposer.vue")).not.toMatch(/thread-composer-input-frame:focus-within\s*\{[^}]*accent/);
    expect(readSource("components/FilesPanel.vue")).not.toMatch(/files-search-box:focus-within\s*\{[^}]*accent/);
  });
});
