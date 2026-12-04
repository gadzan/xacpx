import { fileURLToPath } from "node:url";
const DEFAULT_HERMES_COMMAND = "hermes acp";
export function isDefaultHermesCommand(command: string): boolean {
  return command.trim().replaceAll(/\s+/g, " ") === DEFAULT_HERMES_COMMAND;
}
export function isHermesShimCommand(command: string): boolean {
  return command.includes("/hermes-acp-shim.") || command.includes("\\hermes-acp-shim.");
}
const DIST_MARKER = "/dist/";
export function resolveHermesAcpShimEntry(moduleUrl: string = import.meta.url): string {
  if (moduleUrl.endsWith(".ts")) {
    return fileURLToPath(new URL("./hermes-acp-shim.ts", moduleUrl));
  }
  const idx = moduleUrl.lastIndexOf(DIST_MARKER);
  if (idx !== -1) {
    return fileURLToPath(new URL(`${moduleUrl.slice(0, idx + DIST_MARKER.length)}adapters/hermes-acp-shim.js`));
  }
  return fileURLToPath(new URL("./hermes-acp-shim.js", moduleUrl));
}
export function quoteAgentCommandToken(token: string): string {
  return `"${token.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"`;
}
export function hermesAcpShimArgv(execPath: string = process.execPath, shimEntry: string = resolveHermesAcpShimEntry()): string[] {
  return [execPath, shimEntry, "hermes", "acp"];
}
export function hermesAcpShimCommand(execPath: string = process.execPath, shimEntry: string = resolveHermesAcpShimEntry()): string {
  const [runner, entry, ...rest] = hermesAcpShimArgv(execPath, shimEntry);
  return [quoteAgentCommandToken(runner!), quoteAgentCommandToken(entry!), ...rest].join(" ");
}
export function stripResumeCapability(line: string): string | null {
  let message: unknown;
  try {
    message = JSON.parse(line);
  } catch {
    return null;
  }
  if (!message || typeof message !== "object") return null;
  const result = (message as { result?: unknown }).result;
  if (!result || typeof result !== "object") return null;
  const capabilities = (result as { agentCapabilities?: unknown }).agentCapabilities;
  if (!capabilities || typeof capabilities !== "object") return null;
  const sessionCapabilities = (capabilities as { sessionCapabilities?: unknown }).sessionCapabilities;
  if (!sessionCapabilities || typeof sessionCapabilities !== "object") return null;
  if (!Object.hasOwn(sessionCapabilities, "resume")) return null;
  delete (sessionCapabilities as Record<string, unknown>).resume;
  return JSON.stringify(message);
}
export function isInitializeResponse(line: string): boolean {
  let message: unknown;
  try {
    message = JSON.parse(line);
  } catch {
    return false;
  }
  if (!message || typeof message !== "object") return false;
  const result = (message as { result?: unknown }).result;
  if (!result || typeof result !== "object") return false;
  const capabilities = (result as { agentCapabilities?: unknown }).agentCapabilities;
  return Boolean(capabilities) && typeof capabilities === "object";
}
