import { listAgentTemplates } from "../../../config/agent-templates.js";
import type { AgentConfig } from "../../../config/types.js";
import type { AgentPackageSpec } from "./ids.js";

function npmSpec(driver: string, packageName: string, binaryName?: string, minRecommendedVersion?: string): AgentPackageSpec {
  return {
    driver,
    manager: "npm",
    packageName,
    ...(binaryName ? { binaryName } : {}),
    installCmd: ["npm", "install", "-g", packageName],
    upgradeCmd: ["npm", "install", "-g", `${packageName}@latest`],
    ...(minRecommendedVersion ? { minRecommendedVersion } : {}),
  };
}

function uvSpec(driver: string, packageName: string, binaryName?: string, minRecommendedVersion?: string): AgentPackageSpec {
  return {
    driver,
    manager: "uv",
    packageName,
    ...(binaryName ? { binaryName } : {}),
    installCmd: ["uv", "tool", "install", packageName],
    upgradeCmd: ["uv", "tool", "upgrade", packageName],
    ...(minRecommendedVersion ? { minRecommendedVersion } : {}),
  };
}

function brewSpec(driver: string, packageName: string, formula: string, binaryName?: string, minRecommendedVersion?: string): AgentPackageSpec {
  return {
    driver,
    manager: "brew",
    packageName: formula,
    ...(binaryName ? { binaryName } : {}),
    installCmd: ["brew", "install", formula],
    upgradeCmd: ["brew", "upgrade", formula],
    ...(minRecommendedVersion ? { minRecommendedVersion } : {}),
  };
}

function manualSpec(driver: string, binaryName?: string): AgentPackageSpec {
  return {
    driver,
    manager: "manual",
    ...(binaryName ? { binaryName } : {}),
    installCmd: [],
    upgradeCmd: [],
  };
}

/**
 * Allow-listed package specs for mainstream agent CLIs. Drivers without an
 * entry fall back to a manual spec: detectable, but never auto-installed.
 */
export const AGENT_PACKAGE_CATALOG: Readonly<Record<string, AgentPackageSpec>> = {
  codex: npmSpec("codex", "@openai/codex", "codex"),
  claude: npmSpec("claude", "@anthropic-ai/claude-code", "claude"),
  gemini: npmSpec("gemini", "@google/gemini-cli", "gemini", "0.20.0"),
  opencode: npmSpec("opencode", "opencode-ai", "opencode"),
  kilocode: npmSpec("kilocode", "@kilocode/cli", "kilocode"),
  pi: npmSpec("pi", "@earendil-works/pi-coding-agent", "pi", "0.30.0"),
  antigravity: manualSpec("antigravity", "agy"),
  omp: npmSpec("omp", "@oh-my-pi/pi-coding-agent", "omp", "0.30.0"),
  reasonix: npmSpec("reasonix", "reasonix", "reasonix"),
  goose: brewSpec("goose", "goose", "goose", "goose"),
  qwen: npmSpec("qwen", "@qwen-code/qwen-code", "qwen"),
  kimi: uvSpec("kimi", "kimi-cli", "kimi"),
  copilot: npmSpec("copilot", "@github/copilot", "copilot"),
  cursor: manualSpec("cursor", "cursor-agent"),
  droid: npmSpec("droid", "droid", "droid"),
  "factory-droid": npmSpec("factory-droid", "droid", "droid"),
  factorydroid: npmSpec("factorydroid", "droid", "droid"),
  devin: manualSpec("devin", "devin"),
  ante: manualSpec("ante", "ante"),
  junie: manualSpec("junie", "junie"),
  fx: manualSpec("fx", "fx"),
  hermes: uvSpec("hermes", "hermes-agent", "hermes"),
  openclaw: npmSpec("openclaw", "openclaw", "openclaw"),
  iflow: npmSpec("iflow", "@iflow-ai/iflow-cli", "iflow"),
  kiro: manualSpec("kiro", "kiro"),
  mcode: manualSpec("mcode", "mcode"),
  mux: npmSpec("mux", "@mux/cli", "mux"),
  octomind: manualSpec("octomind", "octomind"),
  pool: manualSpec("pool", "pool"),
  qoder: manualSpec("qoder", "qoder"),
  trae: manualSpec("trae", "trae"),
  zeroclaw: manualSpec("zeroclaw", "zeroclaw"),
  "fast-agent": uvSpec("fast-agent", "fast-agent", "fast-agent"),
  "deepseek-harness": manualSpec("deepseek-harness", "deepseek-harness"),
  "grok-build": manualSpec("grok-build", "grok-build"),
};

export function getAgentPackageSpec(driver: string): AgentPackageSpec | undefined {
  return AGENT_PACKAGE_CATALOG[driver];
}

/**
 * Drivers this plugin manages: every catalogued package, every built-in
 * template, and every configured agent — deduplicated, sorted.
 */
export function listManagedDrivers(configuredAgents: Record<string, AgentConfig> = {}): string[] {
  const drivers = new Set<string>([
    ...Object.keys(AGENT_PACKAGE_CATALOG),
    ...listAgentTemplates(),
    ...Object.keys(configuredAgents),
  ]);
  return [...drivers].sort();
}

export function isManagedDriver(driver: string, configuredAgents: Record<string, AgentConfig> = {}): boolean {
  return listManagedDrivers(configuredAgents).includes(driver);
}

/** Display name for a driver: the driver id itself keeps UI/tests stable. */
export function agentDisplayName(driver: string): string {
  return driver;
}
