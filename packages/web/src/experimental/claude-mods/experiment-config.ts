export interface ClaudeModExperimentConfig {
  bridgeUrl: string;
}

const DEFAULT_BRIDGE_URL = "http://127.0.0.1:43127";

export function parseClaudeModExperimentConfig(search: string): ClaudeModExperimentConfig | null {
  const params = new URLSearchParams(search);
  if (params.get("expClaudeModPane") !== "1") return null;
  const raw = params.get("claudeModBridge")?.trim() || DEFAULT_BRIDGE_URL;
  try {
    const url = new URL(raw);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    return { bridgeUrl: url.toString().replace(/\/$/, "") };
  } catch {
    return null;
  }
}
