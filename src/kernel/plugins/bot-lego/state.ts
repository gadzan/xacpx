import { mkdir, readFile } from "node:fs/promises";
import { dirname } from "node:path";

import writeFileAtomic from "write-file-atomic";

import {
  LEGACY_OFFICIAL_PLUGIN_ALIASES,
  OFFICIAL_PLUGIN_IDS,
} from "../official-ids.js";

export const BUILTIN_PLUGIN_STATE_FILE = "builtin-plugins.json";

const writes = new Map<string, Promise<void>>();

/**
 * Wave 4A v2 (ARCH-004 §2.4): `disabled` holds domain ids only;
 * `legacyDisabled` retains the pre-merge fragment ids that folded into a
 * domain while its inherited disable is still in force. Enabling the
 * domain drops both. Reading accepts v1 (`{version:1, disabled}`) and v2.
 *
 * A18 rollback note: a pre-Wave-4A binary reads only version 1, so booting
 * one against this v2 file enables every official plugin. Stop the daemon
 * and restore the pre-upgrade v1 backup (or rewrite the effective disables
 * as v1 fragment ids) before starting an older build; never start it
 * directly against the v2 file.
 */
interface BuiltinPluginStateV2 {
  version: 2;
  disabled: string[];
  legacyDisabled?: string[];
}

interface BuiltinPluginState {
  version: 1 | 2;
  disabled: string[];
  legacyDisabled?: string[];
}

export interface BuiltinPluginStateSnapshot {
  /** Effective disabled domains (the file's own ids folded through aliases). */
  disabled: Set<string>;
  /** Domains disabled only through a legacy fragment alias (no own-id disable). */
  inheritedDisabled: Set<string>;
  /** Untouched legacy fragment ids retained for write-back. */
  legacyDisabled: Set<string>;
}

function stringIds(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((id): id is string => typeof id === "string")
    : [];
}

function snapshotOf(parsed: Partial<BuiltinPluginState>): BuiltinPluginStateSnapshot {
  const own = new Set(
    stringIds(parsed.disabled).filter((id) => OFFICIAL_PLUGIN_IDS.has(id)),
  );
  const legacy = new Set<string>();
  for (const id of [...stringIds(parsed.disabled), ...stringIds(parsed.legacyDisabled)]) {
    const domain = LEGACY_OFFICIAL_PLUGIN_ALIASES[id];
    if (domain) legacy.add(id);
  }
  const inherited = new Set<string>();
  for (const id of legacy) {
    const domain = LEGACY_OFFICIAL_PLUGIN_ALIASES[id];
    if (domain && !own.has(domain)) inherited.add(domain);
  }
  return { disabled: new Set([...own, ...inherited]), inheritedDisabled: inherited, legacyDisabled: legacy };
}

/** Missing or malformed state fails open: official plugins stay enabled. */
export async function loadBuiltinPluginState(path: string): Promise<Set<string>> {
  return (await loadBuiltinPluginStateSnapshot(path)).disabled;
}

/** Full v2 read: effective disables plus which came only from legacy aliases. */
export async function loadBuiltinPluginStateSnapshot(path: string): Promise<BuiltinPluginStateSnapshot> {
  const empty: BuiltinPluginStateSnapshot = {
    disabled: new Set(), inheritedDisabled: new Set(), legacyDisabled: new Set(),
  };
  let raw: string;
  try {
    raw = await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return empty;
    throw error;
  }
  try {
    const parsed = JSON.parse(raw) as Partial<BuiltinPluginState>;
    if ((parsed.version !== 1 && parsed.version !== 2) || !Array.isArray(parsed.disabled)) return empty;
    return snapshotOf(parsed);
  } catch {
    return empty;
  }
}

export async function persistBuiltinPluginEnabled(path: string, pluginId: string, enabled: boolean): Promise<void> {
  // A pre-Wave-4A fragment id persists as its domain: the market/host
  // only ever toggles domains now, but direct callers with fragment ids
  // must keep working instead of silently no-oping.
  const id = LEGACY_OFFICIAL_PLUGIN_ALIASES[pluginId] ?? pluginId;
  if (!OFFICIAL_PLUGIN_IDS.has(id)) return;
  const previous = writes.get(path) ?? Promise.resolve();
  const next = previous.catch(() => {}).then(async () => {
    const snapshot = await loadBuiltinPluginStateSnapshot(path);
    const disabled = new Set(snapshot.disabled);
    const legacyDisabled = new Set(snapshot.legacyDisabled);
    if (enabled) {
      if (pluginId === id) {
        // Enabling the domain is the explicit escape from an inherited
        // disable: its retained legacy fragments go with it.
        disabled.delete(id);
        for (const legacyId of [...legacyDisabled]) {
          if (LEGACY_OFFICIAL_PLUGIN_ALIASES[legacyId] === id) legacyDisabled.delete(legacyId);
        }
      } else {
        // A fragment-id enable (pre-Wave-4A caller) retires only that
        // fragment marker; other fragments' markers stay, so the domain
        // stays disabled while any of them (or its own-id disable) remains.
        legacyDisabled.delete(pluginId);
        if (![...legacyDisabled].some((legacyId) => LEGACY_OFFICIAL_PLUGIN_ALIASES[legacyId] === id)
          && !stringIds(JSON.parse(await readFile(path, "utf8").catch(() => "{}")).disabled).includes(id)) {
          disabled.delete(id);
        }
      }
    } else {
      disabled.add(id);
      // An explicit own-id disable supersedes any inherited marker.
      for (const legacyId of [...legacyDisabled]) {
        if (LEGACY_OFFICIAL_PLUGIN_ALIASES[legacyId] === id) legacyDisabled.delete(legacyId);
      }
    }
    await mkdir(dirname(path), { recursive: true, mode: 0o700 });
    const state: BuiltinPluginStateV2 = {
      version: 2,
      disabled: [...disabled].sort(),
      ...(legacyDisabled.size > 0 ? { legacyDisabled: [...legacyDisabled].sort() } : {}),
    };
    await writeFileAtomic(path, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
  });
  writes.set(path, next);
  try {
    await next;
  } finally {
    if (writes.get(path) === next) writes.delete(path);
  }
}
