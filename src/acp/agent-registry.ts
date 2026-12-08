import type { AgentCommandRegistry } from "../config/agent-catalog";
import { isExecutableOnPath } from "../config/local-agent-bin";
import { ANTIGRAVITY_PRIMARY_ARGV, resolveAntigravityArgv } from "./antigravity";

export {
  ANTIGRAVITY_PRIMARY_ARGV,
  antigravityLegacyArgv,
  antigravityLegacyBinary,
  resolveAntigravityArgv,
  type ResolveAntigravityArgvOptions,
} from "./antigravity";

/** ACP adapter ranges from acpx 0.23.0's agent-registry command table. */
const ACP_ADAPTER_PACKAGE_RANGES = {
  pi: "^0.0.33",
  codex: "^1.1.5",
  claude: "^0.95.0",
  mux: "^0.28.0",
} as const;

/**
 * Node-native copy of the pinned acpx launch table, plus xacpx's command-free
 * local fallbacks. Keep argv structured: joining and re-splitting loses paths
 * containing spaces and is unnecessary at the spawn boundary.
 */
const AGENT_DEFINITIONS: Record<string, readonly string[]> = {
  pi: ["npx", `--package=pi-acp@${ACP_ADAPTER_PACKAGE_RANGES.pi}`, "--", "pi-acp"],
  openclaw: ["openclaw", "acp"],
  codex: [
    "npx",
    "-y",
    `--package=@agentclientprotocol/codex-acp@${ACP_ADAPTER_PACKAGE_RANGES.codex}`,
    "--",
    "codex-acp",
  ],
  claude: [
    "npx",
    "-y",
    `--package=@agentclientprotocol/claude-agent-acp@${ACP_ADAPTER_PACKAGE_RANGES.claude}`,
    "--",
    "claude-agent-acp",
  ],
  gemini: ["gemini", "--acp"],
  cursor: ["cursor-agent", "acp"],
  copilot: ["copilot", "--acp", "--stdio"],
  ante: ["ante", "acp"],
  antigravity: [...ANTIGRAVITY_PRIMARY_ARGV],
  "deepseek-harness": ["dsh", "--profile", "acp"],
  devin: ["devin", "acp"],
  droid: ["droid", "exec", "--output-format", "acp"],
  "fast-agent": ["uvx", "fast-agent-mcp", "acp"],
  fx: ["fx", "acp"],
  goose: ["goose", "acp"],
  "grok-build": ["grok", "agent", "stdio"],
  iflow: ["iflow", "--experimental-acp"],
  junie: ["junie", "--acp=true"],
  kilocode: ["npx", "-y", "--package=@kilocode/cli", "--", "kilo", "acp"],
  kimi: ["kimi", "acp"],
  kiro: ["kiro-cli-chat", "acp"],
  mcode: ["mcode", "acp"],
  mux: ["npx", "-y", `--package=mux@${ACP_ADAPTER_PACKAGE_RANGES.mux}`, "--", "mux", "acp"],
  octomind: ["octomind", "acp", "developer:general"],
  opencode: ["npx", "-y", "--package=opencode-ai", "--", "opencode", "acp"],
  pool: ["pool", "acp"],
  qoder: ["qodercli", "--acp"],
  qwen: ["qwen", "--acp"],
  trae: ["traecli", "acp", "serve"],
  zeroclaw: ["zeroclaw", "acp"],
  // xacpx-local fallbacks; these have no entry in the pinned acpx table.
  hermes: ["hermes", "acp"],
  omp: ["omp", "acp"],
  reasonix: ["reasonix", "acp"],
};

export const AGENT_ARGV_REGISTRY: Record<string, string[]> = Object.fromEntries(
  Object.entries(AGENT_DEFINITIONS).map(([name, argv]) => [name, [...argv]]),
);

export const AGENT_REGISTRY: Record<string, string> = Object.fromEntries(
  Object.entries(AGENT_DEFINITIONS).map(([name, argv]) => [name, argv.join(" ")]),
);

export const AGENT_ALIASES: Readonly<Record<string, string>> = {
  "factory-droid": "droid",
  factorydroid: "droid",
};

export const DEFAULT_AGENT_NAME = "codex";

export function normalizeAgentName(value: string): string {
  return value.trim().toLowerCase();
}

export function resolveCanonicalAgentName(value: string): string {
  const normalized = normalizeAgentName(value);
  return Object.hasOwn(AGENT_ALIASES, normalized) ? AGENT_ALIASES[normalized]! : normalized;
}

function findAgentEntry<T>(registry: Record<string, T>, agentName: string): T | undefined {
  const normalized = normalizeAgentName(agentName);
  if (Object.hasOwn(registry, normalized)) return registry[normalized];
  const canonical = resolveCanonicalAgentName(agentName);
  return Object.hasOwn(registry, canonical) ? registry[canonical] : undefined;
}

export function resolveAgentArgv(agentName: string): string[] | undefined {
  const argv = findAgentEntry(AGENT_ARGV_REGISTRY, agentName);
  return argv ? [...argv] : undefined;
}

export function resolveAgentCommand(
  agentName: string,
  overrides?: Record<string, string>,
): string {
  return findAgentEntry(mergeAgentRegistry(overrides), agentName) ?? agentName;
}

export function mergeAgentRegistry(overrides?: Record<string, string>): Record<string, string> {
  const entries = Object.entries(AGENT_REGISTRY);
  for (const [name, command] of Object.entries(overrides ?? {})) {
    const normalized = normalizeAgentName(name);
    if (!normalized || !command.trim()) continue;
    entries.push([normalized, command.trim()]);
  }
  return Object.fromEntries(entries);
}

export interface CreateAgentRegistryOptions {
  overrides?: Record<string, string | string[]>;
  platform?: NodeJS.Platform;
  onPath?: (binary: string) => boolean;
}

/** Structurally compatible with acpx's AgentCommandRegistry (without importing acpx).
 *  The extra `list()` helper is additive: call sites typed as AgentCommandRegistry
 *  still accept the result. */
export function createAgentRegistry(options: CreateAgentRegistryOptions = {}): AgentCommandRegistry & { list(): string[] } {
  const overrides: Record<string, string | string[]> = {};
  const platform = options.platform ?? process.platform;
  const onPath = options.onPath ?? ((binary: string) => isExecutableOnPath(binary));
  for (const [name, value] of Object.entries(options.overrides ?? {})) {
    const normalized = normalizeAgentName(name);
    if (!normalized) continue;
    const command = typeof value === "string" ? value.trim() : value;
    if (typeof command === "string" ? !command : command.length === 0 || !command[0]) continue;
    overrides[normalized] = typeof command === "string" ? command : [...command];
  }

  return {
    resolve(agentName: string): string | string[] {
      const override = findAgentEntry(overrides, agentName);
      if (Array.isArray(override)) return [...override];
      if (override !== undefined) return override;
      if (resolveCanonicalAgentName(agentName) === "antigravity") {
        return resolveAntigravityArgv({ platform, onPath });
      }
      return resolveAgentArgv(agentName) ?? resolveAgentCommand(agentName);
    },
    list(): string[] {
      return [...new Set([...Object.keys(AGENT_ARGV_REGISTRY), ...Object.keys(overrides)])];
    },
  };
}
