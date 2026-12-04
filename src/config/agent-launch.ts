import { createHash } from "node:crypto";
import { classifyRecordedPreinstalledAdapterCommand, isManagedAdapterId, MANAGED_ADAPTERS } from "../adapters/adapter-catalog";
export interface AgentLaunchSpec {
  acpxAgent: string;
  agentCommand?: string;
  agentArgv?: string[];
  rawCommand?: string;
}
const IDENTITY_SAFE_ARG_RE = /^[A-Za-z0-9_@%+=:,./^~-]+$/u;
export function renderAgentArgvIdentity(argv: readonly string[]): string {
  return argv.map((arg) => (IDENTITY_SAFE_ARG_RE.test(arg) ? arg : JSON.stringify(arg))).join(" ");
}
export function isValidAgentArgv(value: unknown): value is string[] {
  return Array.isArray(value) && value.length > 0 && value.every((entry) => typeof entry === "string") && value[0]!.length > 0;
}
export function deriveAgentAlias(driver: string, argv: readonly string[]): string {
  const identity = renderAgentArgvIdentity(argv);
  const hash = createHash("sha256").update(identity).digest("hex").slice(0, 12);
  return `xacpx-managed-${driver}-${hash}`;
}
export function isDerivedAgentArgv(driver: string, argv: string[] | undefined, runtimeRoot: string, platform: NodeJS.Platform): boolean {
  if (!argv || argv.length === 0) {
    return false;
  }
  if (isManagedAdapterId(driver)) {
    const spec = MANAGED_ADAPTERS[driver];
    return (
      (argv[0] === "npx" && argv[1] === "-y" && argv.some((entry) => entry.startsWith(`${spec.packageName}@`))) ||
      classifyRecordedPreinstalledAdapterCommand(renderAgentArgvIdentity(argv), {
        runtimeRoot,
        platform,
      }) === driver
    );
  }
  if (driver === "hermes") {
    return argv[1]?.includes("hermes-acp-shim.") === true;
  }
  if (driver === "opencode" || driver === "kilocode") {
    return argv.length === 2 && argv[0] === driver && argv[1] === "acp";
  }
  return false;
}
