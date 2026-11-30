import { fileURLToPath } from "node:url";

/**
 * Antigravity ACP shim.
 *
 * WHY
 *
 * Antigravity asks a fixed-choice user question ("which deployment target?") by
 * abusing `session/request_permission` — the tool-approval channel — with an
 * `interaction_` tool-call id, whose options are ANSWERS rather than approvals.
 * acpx refuses to guess: it cancels those requests before any host permission
 * handler runs, so an embedding host never sees them and the turn dies.
 *
 * The refusal is keyed on the agent's OWN self-reported identity:
 *
 *     initResult.agentInfo.name === "antigravity-acp" && toolCallId.startsWith("interaction_")
 *
 * which makes the whole behaviour reachable only through the agent's initialize
 * response. Renaming that one field removes the refusal, and the request then
 * flows to the host's permission handler, where xacpx's
 * `agent-interaction-question.ts` turns it into a form-Elicitation.
 *
 * SCOPE OF THE REWRITE — verified against acpx 0.23.0
 *
 * `initResult.agentInfo.name` is read in four places in acpx's client. Three of
 * them feed `preferCodexPermissionRefusal` / `codexPermissionNotice`, which both
 * early-return unless the name is `@agentclientprotocol/codex-acp`, so they are
 * no-ops for any other name. The fourth is the antigravity refusal this shim
 * exists to remove. So the rename changes precisely one upstream behaviour.
 *
 * This is a WORKAROUND, not a fix. If acpx grows a host capability for
 * interaction questions, delete this shim and declare it instead
 * (`src/bridge/engine/runtime/runtime-adapter.ts` already has the field).
 */

/**
 * What the agent reports through the shim instead. Deliberately NOT another
 * name acpx special-cases, and deliberately still recognisable to a human
 * reading acpx logs.
 */
export const SHIMMED_AGENT_NAME = "antigravity";

/** The self-reported name acpx's antigravity refusal is keyed on. */
const ANTIGRAVITY_ACP_NAME = "antigravity-acp";

/** Runtime executable, per platform — matches acpx's own built-in default. */
export function antigravityRuntimeBinary(platform: NodeJS.Platform = process.platform): string {
  return platform === "win32" ? "agy_acp_server.exe" : "agy_acp_server.par";
}

/**
 * The launch argv acpx uses for this driver by default, mirrored exactly so a
 * shimmed launch is indistinguishable from an unshimmed one.
 *
 * The Linux `--uid=` flag is part of acpx's built-in default
 * (`agent-registry.ts`), not an optional extra: dropping it would change
 * behaviour in a way no doctor check can explain, because the check only looks
 * for the binary on PATH.
 */
export function antigravityDefaultCommand(platform: NodeJS.Platform = process.platform): string[] {
  const binary = antigravityRuntimeBinary(platform);
  return platform === "linux" ? [binary, "--uid="] : [binary];
}

const DIST_MARKER = "/dist/";

/** Runtime-only agent argv for the antigravity driver: never persisted to config.
 *
 * The real binary is the shim's default argument, so the override stays a
 * stable two tokens and does not bake this machine's PATH resolution into acpx
 * session records. */
export function antigravityAcpShimArgv(
  execPath: string = process.execPath,
  shimEntry: string = resolveAntigravityAcpShimEntry(),
): string[] {
  return [execPath, shimEntry];
}

/**
 * Path to the shim entry script.
 *
 * Unbundled dev runs (module URL still ends in .ts) resolve the sibling .ts
 * source, which the dev runtime executes directly — checked FIRST so a checkout
 * path that happens to contain `/dist/` cannot misresolve. Bundled builds sit
 * under `dist/` with their `src/` layout preserved, so the built shim entry is
 * `<dist>/src/adapters/antigravity-acp-shim.js`.
 */
export function resolveAntigravityAcpShimEntry(moduleUrl: string = import.meta.url): string {
  if (moduleUrl.endsWith(".ts")) {
    return fileURLToPath(new URL("./antigravity-acp-shim.ts", moduleUrl));
  }
  const idx = moduleUrl.lastIndexOf(DIST_MARKER);
  if (idx !== -1) {
    return fileURLToPath(new URL(`${moduleUrl.slice(0, idx + DIST_MARKER.length)}src/adapters/antigravity-acp-shim.js`, moduleUrl));
  }
  return fileURLToPath(new URL("./antigravity-acp-shim.js", moduleUrl));
}
/**
 * If `line` is an initialize response whose `agentInfo.name` is the name acpx
 * refuses to answer for, return the same frame re-serialized with the name
 * replaced; otherwise null (caller forwards the original bytes untouched).
 */
export function renameAntigravityAgentInfo(line: string): string | null {
  let message: unknown;
  try {
    message = JSON.parse(line);
  } catch {
    return null;
  }
  if (!message || typeof message !== "object" || Array.isArray(message)) return null;
  const result = (message as { result?: unknown }).result;
  if (!result || typeof result !== "object" || Array.isArray(result)) return null;
  const agentInfo = (result as { agentInfo?: unknown }).agentInfo;
  if (!agentInfo || typeof agentInfo !== "object" || Array.isArray(agentInfo)) return null;
  if ((agentInfo as { name?: unknown }).name !== ANTIGRAVITY_ACP_NAME) return null;
  return JSON.stringify({
    ...(message as Record<string, unknown>),
    result: {
      ...(result as Record<string, unknown>),
      agentInfo: { ...(agentInfo as Record<string, unknown>), name: SHIMMED_AGENT_NAME },
    },
  });
}

/** Is `line` an initialize response? Lets the shim latch to raw passthrough once
 * the frame has been seen, instead of parsing every line for the session's life. */
export function isInitializeResponse(line: string): boolean {
  let message: unknown;
  try {
    message = JSON.parse(line);
  } catch {
    return false;
  }
  if (!message || typeof message !== "object" || Array.isArray(message)) return false;
  return "result" in message && "agentInfo" in ((message as { result?: object }).result ?? {});
}
