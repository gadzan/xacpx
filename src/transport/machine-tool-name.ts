export interface MachineToolNameSource {
  rawInput?: unknown;
  rawOutput?: unknown;
  _meta?: unknown;
}

/** Internal marker cursor-agent injects into `rawInput` to name the tool. */
export const CURSOR_TOOL_NAME_KEY = "_toolName";

/** Extract a stable machine tool identity from provider-owned structured fields.
 *  Display titles are deliberately never consulted. With no driver, every known
 *  structural shape is accepted for native-history recovery; live streaming
 *  applies the explicit driver gates at its call site. */
export function machineToolNameOf(
  source: MachineToolNameSource,
  driver?: string,
): string | undefined {
  if (driver === "claude") return metaToolName(source._meta, "claudeCode");
  if (driver === "qoder") return metaToolName(source._meta, "qoder");
  if (driver === "codex") return codexMachineToolName(source.rawInput);
  if (driver === "cursor") return cursorMachineToolName(source.rawInput);
  if (driver === "omp") return ompMachineToolName(source.rawInput, source.rawOutput);
  if (driver !== undefined) return undefined;

  return metaToolName(source._meta, "claudeCode")
    ?? metaToolName(source._meta, "qoder")
    ?? cursorMachineToolName(source.rawInput)
    ?? codexMachineToolName(source.rawInput)
    ?? ompMachineToolName(source.rawInput, source.rawOutput);
}

function metaToolName(meta: unknown, provider: "claudeCode" | "qoder"): string | undefined {
  return nonEmptyString(record(record(meta)?.[provider])?.toolName);
}

function codexMachineToolName(rawInput: unknown): string | undefined {
  const input = record(rawInput);
  if (!input || nonEmptyString(input.server) === undefined) return undefined;
  return nonEmptyString(input.tool);
}

function cursorMachineToolName(rawInput: unknown): string | undefined {
  return nonEmptyString(record(rawInput)?.[CURSOR_TOOL_NAME_KEY]);
}

/** omp executes MCP tools through xd:// device writes. The start frame names the
 *  tool in rawInput.path; the terminal frame repeats it in details.xdev.tool. */
function ompMachineToolName(rawInput: unknown, rawOutput: unknown): string | undefined {
  const output = record(rawOutput);
  const details = record(output?.details);
  const terminalName = nonEmptyString(record(details?.xdev)?.tool);
  if (terminalName) return terminalName;

  const path = nonEmptyString(record(rawInput)?.path);
  if (!path?.toLowerCase().startsWith("xd://")) return undefined;
  return nonEmptyString(path.slice(5).split(/[/?#]/, 1)[0]);
}

function nonEmptyString(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined;
}
