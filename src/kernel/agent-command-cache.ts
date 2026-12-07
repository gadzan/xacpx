import { mkdirSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { dirname } from "node:path";

import writeFileAtomic from "write-file-atomic";

import type { AgentCommand } from "../transport/types.js";

interface CachedCommands {
  commands: AgentCommand[];
  updatedAt: string;
}

interface PersistedCache {
  version: 1;
  entries: Array<{
    instanceId: string;
    agent: string;
    cwd: string;
    commands: AgentCommand[];
    updatedAt: string;
  }>;
}

const cache = new Map<string, CachedCommands>();
const MAX_ENTRIES = 256;
let cachePath: string | undefined;

export function agentCommandKey(instanceId: string, agent: string, cwd: string): string {
  return `${instanceId}\u0000${agent}\u0000${cwd}`;
}

function sanitizeCommands(commands: readonly AgentCommand[]): AgentCommand[] {
  return commands
    .filter((command) => typeof command?.name === "string" && /^[^\s/\u0000-\u001f\u007f]{1,128}$/.test(command.name))
    .slice(0, 200)
    .map((command) => ({
      name: command.name,
      ...(typeof command.description === "string" ? { description: command.description.slice(0, 2_000) } : {}),
      ...(command.hasInput !== undefined ? { hasInput: command.hasInput } : {}),
      ...(command.kind === "skill" || command.kind === "command" ? { kind: command.kind } : {}),
    }));
}

function persist(): void {
  const path = cachePath;
  if (!path) return;
  const entries = [...cache.entries()].map(([key, value]) => {
    const [instanceId = "", agent = "", ...cwd] = key.split("\u0000");
    return { instanceId, agent, cwd: cwd.join("\u0000"), commands: value.commands, updatedAt: value.updatedAt };
  });
  const payload: PersistedCache = { version: 1, entries };
  try {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    writeFileAtomic.sync(path, JSON.stringify(payload), { mode: 0o600 });
  } catch {
    // A later advertisement retries; a cold start simply has no snapshot.
  }
}

/** Load the durable snapshots written by previous daemon runs. */
export async function loadAgentCommandCache(path: string): Promise<void> {
  cachePath = path;
  cache.clear();
  try {
    const parsed = JSON.parse(await readFile(path, "utf8")) as Partial<PersistedCache>;
    if (parsed.version !== 1 || !Array.isArray(parsed.entries)) return;
    for (const entry of parsed.entries) {
      if (!entry || typeof entry.instanceId !== "string" || typeof entry.agent !== "string" || typeof entry.cwd !== "string") continue;
      if (!Array.isArray(entry.commands)) continue;
      cache.set(agentCommandKey(entry.instanceId, entry.agent, entry.cwd), {
        commands: sanitizeCommands(entry.commands as AgentCommand[]),
        updatedAt: typeof entry.updatedAt === "string" ? entry.updatedAt : new Date().toISOString(),
      });
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      console.warn(`[agent-command-cache] ignoring an unreadable command cache: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
}

/** Remember the replace-latest advertisement for one instance/agent/cwd. */
export function rememberAgentCommands(instanceId: string, agent: string, cwd: string, commands: readonly AgentCommand[]): void {
  const key = agentCommandKey(instanceId, agent, cwd);
  cache.delete(key);
  cache.set(key, { commands: sanitizeCommands(commands), updatedAt: new Date().toISOString() });
  while (cache.size > MAX_ENTRIES) cache.delete(cache.keys().next().value!);
  persist();
}

export function cachedAgentCommands(instanceId: string, agent: string, cwd: string): CachedCommands | undefined {
  return cache.get(agentCommandKey(instanceId, agent, cwd));
}
