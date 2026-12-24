import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { listAllTabKinds } from "../../thread/right-sidebar/registry";
import {
  KERNEL_RESIDENT_BODY_KINDS,
  listRightSidebarBodies,
  rightSidebarBodyFor,
} from "../../thread/right-sidebar/bodies";
import { PLUGIN_ID } from "../../thread/plugin-gate";

const WEB_ROOT = resolve(__dirname, "../../..");
const SHELL = join(WEB_ROOT, "src/thread/WorkbenchShell.vue");
const KERNEL_IDS_SOURCE = resolve(WEB_ROOT, "../../src/kernel/plugins/official-ids.ts");
const SIDEBAR_TABS_DIR = join(WEB_ROOT, "src/thread/right-sidebar/tabs");

/** Read one source file once per suite: these are static facts, not behaviour. */
const shellSource = readFileSync(SHELL, "utf8");

/** Import specifiers of every `import … from "…"` line in a Vue SFC script. */
function importSpecifiers(source: string): string[] {
  const specifiers: string[] = [];
  for (const match of source.matchAll(/^\s*import\s+(?:type\s+)?[^'"]*?from\s+["']([^"']+)["']/gm)) {
    specifiers.push(match[1]!);
  }
  return specifiers;
}

/**
 * The body components the shell must not import directly: every renderer that
 * `right-sidebar/bodies.ts` registers for a plugin-owned kind, by file name.
 * Overlay panels (NewWorker, presets, role dialogs) are not `#body` renderers
 * and stay direct imports; only the tab bodies moved behind the registry.
 */
const PLUGIN_OWNED_BODY_FILES = ["FilesPanel.vue", "BackgroundTasksTabBody.vue", "TeamMemberTabBody.vue"];

describe("G-S4 plugin slot guard", () => {
  it("declares a pluginId (or an explicit kernel-owned undefined) for every tab kind", () => {
    for (const meta of listAllTabKinds()) {
      expect(meta, `tab kind ${meta.kind} must declare pluginId, even when it is a kernel surface`)
        .toHaveProperty("pluginId");
      if (KERNEL_RESIDENT_BODY_KINDS.has(meta.kind)) {
        // A kernel surface is declared, not merely forgotten.
        expect(meta.pluginId, `${meta.kind} is kernel-resident`).toBeUndefined();
      } else {
        expect(typeof meta.pluginId, `${meta.kind} must name its owning plugin`).toBe("string");
      }
    }
  });

  it("never imports a plugin-owned tab body from the workbench shell", () => {
    const imported = importSpecifiers(shellSource);
    const kernelExceptions = new Set<string>();
    // Kernel-resident bodies are the only allowed direct imports, and each one
    // has to be a registered kernel kind with `pluginId: undefined`.
    for (const meta of listAllTabKinds()) {
      if (!KERNEL_RESIDENT_BODY_KINDS.has(meta.kind)) continue;
      expect(meta.pluginId).toBeUndefined();
      kernelExceptions.add(`./right-sidebar/tabs/${bodyFileFor(meta.kind)}`);
    }
    expect(kernelExceptions.size).toBeGreaterThan(0);

    for (const fileName of PLUGIN_OWNED_BODY_FILES) {
      const candidates = [
        `./right-sidebar/tabs/${fileName}`,
        `../components/${fileName}`,
      ];
      for (const specifier of candidates) {
        expect(imported, `WorkbenchShell.vue must not import plugin-owned body ${fileName}; register it in right-sidebar/bodies.ts`)
          .not.toContain(specifier);
      }
    }
  });

  it("renders every plugin-owned kind through the registry, not a v-if chain", () => {
    for (const kind of listRightSidebarBodies()) {
      const meta = listAllTabKinds().find((candidate) => candidate.kind === kind);
      if (!meta) continue;
      if (KERNEL_RESIDENT_BODY_KINDS.has(kind)) continue;
      expect(rightSidebarBodyFor(kind), `${kind} must have a registered body`).toBeDefined();
      expect(shellSource, `${kind} must be dispatched through the registry`)
        .toContain(`rightSidebarBodyFor('${kind}')`);
    }
  });

  it("binds the non-tab surfaces the spec names to their owning plugin", () => {
    // Desktop entries, device UI and the three settings cards live outside the
    // tab registry, so their bindings are asserted on source: a surface that
    // forgets its plugin id would keep working while its plugin is off.
    for (const marker of [
      'const desktopPluginOn = computed(',
      'const remotePluginOn = computed(',
      'const schedulerPluginOn = computed(',
      'const filesPluginOn = computed(',
      'const terminalPluginOn = computed(',
      'const teamPluginOn = computed(',
    ]) {
      expect(shellSource, `WorkbenchShell must gate on ${marker}`).toContain(marker);
    }
    const settingsSource = readFileSync(join(WEB_ROOT, "src/settings/machine-settings.ts"), "utf8");
    expect(settingsSource).toContain("pluginId: PLUGIN_ID.agentNet");
    expect(settingsSource).toContain("pluginId: PLUGIN_ID.remoteControl");
    expect(settingsSource).toContain("pluginId: PLUGIN_ID.usage");
    // The settings view probes only what the registry still allows.
    const viewSource = readFileSync(join(WEB_ROOT, "src/views/SettingsView.vue"), "utf8");
    expect(viewSource).toContain("machinePluginOn");
    expect(viewSource).toContain("FOLDABLE_MACHINE_SECTION_PLUGINS");
  });

  it("keeps every pluginId identical to the kernel's own official plugin ids", () => {
    const kernelSource = readFileSync(KERNEL_IDS_SOURCE, "utf8");
    /** Every `const NAME = "value"` / `export const NAME = "value"` in the kernel ids module. */
    const kernelIds = new Set<string>();
    for (const match of kernelSource.matchAll(/=\s*"([a-z][a-z0-9-]*)"/g)) kernelIds.add(match[1]!);
    // The capability blocks list their ids through the wave modules.
    for (const file of officialIdModules()) {
      const source = readFileSync(file, "utf8");
      for (const match of source.matchAll(/=\s*"([a-z][a-z0-9-]*)"/g)) kernelIds.add(match[1]!);
    }

    // Every id the Web UI binds must exist in the kernel — no exceptions: Wave
    // 2B shipped `plugin-team` as a first-class plugin, so the team binding is
    // held to the same literal-match rule as files, terminal and the rest.
    for (const [name, pluginId] of Object.entries(PLUGIN_ID)) {
      expect(kernelIds.has(pluginId), `PLUGIN_ID.${name} = "${pluginId}" is not an official kernel plugin id`)
        .toBe(true);
    }
    for (const meta of listAllTabKinds()) {
      if (!meta.pluginId) continue;
      expect(kernelIds.has(meta.pluginId), `tab kind ${meta.kind} binds unknown plugin ${meta.pluginId}`).toBe(true);
    }
  });
});

/** The official id modules the front end is allowed to reference by name. */
function officialIdModules(): string[] {
  const officialPlugins = resolve(WEB_ROOT, "../../src/kernel/plugins");
  const files: string[] = [KERNEL_IDS_SOURCE];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir)) {
      const path = join(dir, entry);
      if (statSync(path).isDirectory()) { walk(path); continue; }
      // `ids.ts` modules plus the plugins that export their id from the
      // implementation file itself (scheduler predates the split).
      if (path.endsWith("ids.ts") || path.endsWith("scheduler-plugin.ts")) files.push(path);
    }
  };
  walk(officialPlugins);
  return files;
}

/** `plugin.<kind>` body file name for the kernel-resident kinds. */
function bodyFileFor(kind: string): string {
  return kind === "review" ? "ReviewTabBody.vue" : "SideChatTabBody.vue";
}
