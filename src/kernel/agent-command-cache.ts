import type { AgentCommand } from "../transport/types.js";

interface CachedCommands {
  commands: AgentCommand[];
  updatedAt: string;
}

const cache = new Map<string, CachedCommands>();
const MAX_ENTRIES = 128;

export function agentCommandKey(agent: string, cwd: string): string {
  return `${agent}\u0000${cwd}`;
}

/** Remember the replace-latest advertisement from a completed ACP session update. */
export function rememberAgentCommands(agent: string, cwd: string, commands: readonly AgentCommand[]): void {
  const safe = commands
    .filter((command) => typeof command?.name === "string" && /^[^\s/\u0000-\u001f\u007f]{1,128}$/.test(command.name))
    .slice(0, 200)
    .map((command) => ({
      name: command.name,
      ...(typeof command.description === "string" ? { description: command.description.slice(0, 2_000) } : {}),
      ...(command.hasInput !== undefined ? { hasInput: command.hasInput } : {}),
      ...(command.kind === "skill" || command.kind === "command" ? { kind: command.kind } : {}),
    }));
  cache.delete(agentCommandKey(agent, cwd));
  cache.set(agentCommandKey(agent, cwd), { commands: safe, updatedAt: new Date().toISOString() });
  while (cache.size > MAX_ENTRIES) cache.delete(cache.keys().next().value!);
}

export function cachedAgentCommands(agent: string, cwd: string): CachedCommands | undefined {
  return cache.get(agentCommandKey(agent, cwd));
}
