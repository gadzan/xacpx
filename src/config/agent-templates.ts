import type { AgentConfig } from "./types";
const TEMPLATES: Record<string, AgentConfig> = {
  codex: {
    driver: "codex",
  },
  claude: {
    driver: "claude",
  },
  ante: {
    driver: "ante",
  },
  devin: {
    driver: "devin",
  },
  fx: {
    driver: "fx",
  },
  junie: {
    driver: "junie",
  },
  antigravity: {
    driver: "antigravity",
  },
  "fast-agent": {
    driver: "fast-agent",
  },
  pi: {
    driver: "pi",
  },
  openclaw: {
    driver: "openclaw",
  },
  gemini: {
    driver: "gemini",
  },
  cursor: {
    driver: "cursor",
  },
  copilot: {
    driver: "copilot",
  },
  droid: {
    driver: "droid",
  },
  "deepseek-harness": {
    driver: "deepseek-harness",
  },
  "factory-droid": {
    driver: "factory-droid",
  },
  factorydroid: {
    driver: "factorydroid",
  },
  goose: {
    driver: "goose",
  },
  "grok-build": {
    driver: "grok-build",
  },
  hermes: {
    driver: "hermes",
  },
  iflow: {
    driver: "iflow",
  },
  kilocode: {
    driver: "kilocode",
  },
  kimi: {
    driver: "kimi",
  },
  kiro: {
    driver: "kiro",
  },
  mcode: {
    driver: "mcode",
  },
  mux: {
    driver: "mux",
  },
  octomind: {
    driver: "octomind",
  },
  omp: {
    driver: "omp",
  },
  opencode: {
    driver: "opencode",
  },
  pool: {
    driver: "pool",
  },
  qoder: {
    driver: "qoder",
  },
  qwen: {
    driver: "qwen",
  },
  reasonix: {
    driver: "reasonix",
  },
  trae: {
    driver: "trae",
  },
  zeroclaw: {
    driver: "zeroclaw",
  },
};
export function getAgentTemplate(name: string): AgentConfig | null {
  const template = TEMPLATES[name];
  if (!template) {
    return null;
  }
  return {
    ...template,
  };
}
export function listAgentTemplates(): string[] {
  return Object.keys(TEMPLATES);
}
export function sameAgentConfig(left: AgentConfig, right: AgentConfig): boolean {
  return left.driver === right.driver && (left.command ?? "") === (right.command ?? "");
}
