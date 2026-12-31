import type { KernelPluginDefinition } from "./plugin-host.js";
import { SCHEDULER_PLUGIN_ID } from "./plugins/scheduler-plugin.js";
import { buildOfficialDomainDefinitions } from "./plugins/domains.js";

/**
 * Official built-in plugins that are registered but NOT enabled during kernel
 * bootstrap. `plugin-scheduler` is mounted later by `bootXacpxKernel` so it can
 * see the commands registry; every other official plugin is enabled up front.
 */
export const OFFICIAL_DEFAULT_DISABLED_PLUGINS: ReadonlySet<string> = new Set([SCHEDULER_PLUGIN_ID]);

/**
 * The official workbench preset, in registration order.
 *
 * Wave 1 keeps this a pure assembly step: the caller still builds each family
 * with its own options (that is where live kernel deps live), and this function
 * owns the one ordering that everything downstream depends on. Wave 2 can add
 * blocks here without touching `bootXacpxKernel`.
 */
export interface OfficialPluginFamilies {
  capabilityBlocks?: readonly KernelPluginDefinition[];
  team?: readonly KernelPluginDefinition[];
  scheduler?: readonly KernelPluginDefinition[];
  bot?: readonly KernelPluginDefinition[];
  capabilities?: readonly KernelPluginDefinition[];
  wave3?: readonly KernelPluginDefinition[];
  wave4?: readonly KernelPluginDefinition[];
  wave17?: readonly KernelPluginDefinition[];
  runReceipts?: readonly KernelPluginDefinition[];
  agentNet?: readonly KernelPluginDefinition[];
  remoteControl?: readonly KernelPluginDefinition[];
  seamlessSwitch?: readonly KernelPluginDefinition[];
  agentLifecycle?: readonly KernelPluginDefinition[];
  desktopStream?: readonly KernelPluginDefinition[];
  promptPrediction?: readonly KernelPluginDefinition[];
  claudePlugins?: readonly KernelPluginDefinition[];
}

export function buildOfficialPluginDefinitions(families: OfficialPluginFamilies): KernelPluginDefinition[] {
  const definitions = [
    ...(families.capabilityBlocks ?? []),
    ...(families.team ?? []),
    ...(families.scheduler ?? []),
    ...(families.bot ?? []),
    ...(families.capabilities ?? []),
    ...(families.wave3 ?? []),
    ...(families.wave4 ?? []),
    ...(families.wave17 ?? []),
    ...(families.runReceipts ?? []),
    ...(families.agentNet ?? []),
    ...(families.remoteControl ?? []),
    ...(families.seamlessSwitch ?? []),
    ...(families.agentLifecycle ?? []),
    ...(families.desktopStream ?? []),
    ...(families.promptPrediction ?? []),
    ...(families.claudePlugins ?? []),
  ];
  const seen = new Set<string>();
  for (const definition of definitions) {
    if (seen.has(definition.id)) {
      throw new Error(`official plugin preset declares "${definition.id}" twice`);
    }
    seen.add(definition.id);
  }
  return definitions;
}

/**
 * Enable order for the preset: dependency-first, otherwise unchanged from the
 * registration order the kernel used before Wave 1. Messages the bootstrap
 * alone defers (`OFFICIAL_DEFAULT_DISABLED_PLUGINS`) and anything the operator
 * persisted as disabled are filtered out.
 */
/**
 * Which official plugins a boot registers and enables. Omitted (or `true`)
 * means the full official preset — the only mode the daemon ships today.
 * `false` / `"minimal"` boots the microkernel alone (E0 empty shell: no
 * optional capability plugins, yet threads/turns/persistence work). A list
 * registers exactly those ids (hard dependencies still resolve in topology
 * order; scheduler keeps its lazy mount when selected). 100% backward
 * compatible: existing callers pass nothing and get the full preset.
 */
export type OfficialPluginsSelection = boolean | "official" | "minimal" | readonly string[];

export function resolveOfficialPluginSelection(
  selection: OfficialPluginsSelection | undefined,
  availableIds: readonly string[],
): { register: string[] } {
  if (selection === undefined || selection === true || selection === "official") {
    return { register: [...availableIds] };
  }
  if (selection === false || selection === "minimal") return { register: [] };
  const available = new Set(availableIds);
  return { register: selection.filter((id) => available.has(id)) };
}

export function officialDefaultEnableOrder(
  definitions: readonly KernelPluginDefinition[],
  disabled: ReadonlySet<string> = OFFICIAL_DEFAULT_DISABLED_PLUGINS,
): string[] {
  const registered = new Map(definitions.map((definition) => [definition.id, definition]));
  const order: string[] = [];
  const state = new Map<string, "visiting" | "done">();
  const visit = (id: string): void => {
    const mark = state.get(id);
    if (mark === "done") return;
    // A cycle in the official preset is a programming error; dependency-based
    // enabling must never silently drop a plugin, so fail loudly instead.
    if (mark === "visiting") throw new Error(`official plugin preset has a dependency cycle at "${id}"`);
    state.set(id, "visiting");
    for (const dependency of registered.get(id)?.requires ?? []) {
      if (registered.has(dependency)) visit(dependency);
    }
    state.set(id, "done");
    if (!disabled.has(id)) order.push(id);
  };
  for (const definition of definitions) visit(definition.id);
  return order;
}

/**
 * Wave 4A named preset (ARCH-004 section 4.2): the 11-domain official
 * workbench assembly over the same family definitions
 * `buildOfficialPluginDefinitions` flattens -- a thin naming and ordering
 * wrapper, no behaviour change. The daemon boots through this;
 * `buildOfficialPluginDefinitions` remains the fragment-level flattening
 * used by isolated mounts and tests.
 */
export function officialWorkbenchPreset(
  families: OfficialPluginFamilies,
  disabled: ReadonlySet<string> = OFFICIAL_DEFAULT_DISABLED_PLUGINS,
): { definitions: KernelPluginDefinition[]; enableOrder: string[] } {
  const definitions = buildOfficialDomainDefinitions(families);
  return { definitions, enableOrder: officialDefaultEnableOrder(definitions, disabled) };
}
