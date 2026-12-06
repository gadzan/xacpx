import { mkdir, readFile } from "node:fs/promises";
import { dirname } from "node:path";

import writeFileAtomic from "write-file-atomic";

import { OFFICIAL_BOT_PLUGIN_IDS } from "./ids.js";

export const BUILTIN_PLUGIN_STATE_FILE = "builtin-plugins.json";

const writes = new Map<string, Promise<void>>();

interface BuiltinPluginState {
  version: 1;
  disabled: string[];
}

/** Missing or malformed state fails open: official plugins stay enabled. */
export async function loadBuiltinPluginState(path: string): Promise<Set<string>> {
  let raw: string;
  try {
    raw = await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return new Set();
    throw error;
  }
  try {
    const parsed = JSON.parse(raw) as Partial<BuiltinPluginState>;
    if (parsed.version !== 1 || !Array.isArray(parsed.disabled)) return new Set();
    return new Set(parsed.disabled.filter((id): id is string => typeof id === "string" && OFFICIAL_BOT_PLUGIN_IDS.has(id)));
  } catch {
    return new Set();
  }
}

export async function persistBuiltinPluginEnabled(path: string, id: string, enabled: boolean): Promise<void> {
  if (!OFFICIAL_BOT_PLUGIN_IDS.has(id)) return;
  const previous = writes.get(path) ?? Promise.resolve();
  const next = previous.catch(() => {}).then(async () => {
    const disabled = await loadBuiltinPluginState(path);
    if (enabled) disabled.delete(id);
    else disabled.add(id);
    await mkdir(dirname(path), { recursive: true, mode: 0o700 });
    const state: BuiltinPluginState = { version: 1, disabled: [...disabled].sort() };
    await writeFileAtomic(path, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
  });
  writes.set(path, next);
  try {
    await next;
  } finally {
    if (writes.get(path) === next) writes.delete(path);
  }
}
