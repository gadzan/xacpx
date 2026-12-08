import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { isExecutableOnPath } from "../../config/local-agent-bin";
import type { AppConfig } from "../../config/types";
import { antigravityLegacyBinary } from "../../acp/antigravity";
import type { DoctorCheckResult } from "../doctor-types";
const PRIMARY_BINARY = "agy";
const SETTINGS_RELATIVE_PATH = join("antigravity-acp", "settings.json");
const UNATTENDED_AUTH_TYPES: Record<string, true> = {
  "oauth-personal": true,
  "api-key": true,
  cached_token: true,
};
export interface AntigravityCheckOptions {
  config: AppConfig;
  home?: string;
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  onPath?: (binary: string) => boolean;
  readSettings?: (path: string) => Promise<string | null>;
}
async function defaultReadSettings(path: string): Promise<string | null> {
  try {
    return await readFile(path, "utf8");
  } catch {
    return null;
  }
}
function readAuthType(settings: string | null): string | undefined {
  if (settings === null) return undefined;
  try {
    const parsed = JSON.parse(settings) as { auth?: { type?: unknown } };
    const type = parsed.auth?.type;
    return typeof type === "string" && type.length > 0 ? type : undefined;
  } catch {
    return undefined;
  }
}
export async function checkAntigravity(options: AntigravityCheckOptions): Promise<DoctorCheckResult> {
  const id = "antigravity";
  const label = "Antigravity";
  if (!Object.values(options.config.agents ?? {}).some((agent) => agent.driver === "antigravity")) {
    return {
      id,
      label,
      severity: "skip",
      summary: "no configured agent uses the antigravity driver",
    };
  }
  const platform = options.platform ?? process.platform;
  const legacyBinary = antigravityLegacyBinary(platform);
  const onPath = options.onPath ?? ((name: string) => isExecutableOnPath(name));
  const readSettings = options.readSettings ?? defaultReadSettings;
  const problems: string[] = [];
  const suggestions: string[] = [];
  const runtime = onPath(PRIMARY_BINARY)
    ? `${PRIMARY_BINARY} acp`
    : onPath(legacyBinary) ? legacyBinary : undefined;
  if (runtime === undefined) {
    problems.push(`ACP runtime executable not found on PATH: ${PRIMARY_BINARY} or ${legacyBinary}`);
    suggestions.push(
      `install the Antigravity CLI so ${PRIMARY_BINARY} acp is on PATH, or download the legacy standalone ACP runtime ${legacyBinary} from the official ACP registry and put it on PATH (xacpx does not fetch either)`,
    );
  }
  const home = options.env?.GEMINI_HOME ?? process.env.GEMINI_HOME ?? options.home ?? homedir();
  const settingsPath = join(home, SETTINGS_RELATIVE_PATH);
  const authType = readAuthType(await readSettings(settingsPath));
  if (authType === undefined) {
    problems.push(`no readable auth settings at ${settingsPath}`);
    suggestions.push(
      'complete sign-in once through an interactive ACP client, then select personal Google-account authentication in <GEMINI_HOME>/antigravity-acp/settings.json: { "auth": { "type": "oauth-personal" } }',
    );
  } else if (UNATTENDED_AUTH_TYPES[authType] !== true) {
    problems.push(`auth type "${authType}" cannot start unattended`);
    suggestions.push(`switch <GEMINI_HOME>/antigravity-acp/settings.json to "oauth-personal" (or an API key); a browser sign-in needs a human at an interactive client`);
  }
  if (problems.length === 0) {
    return {
      id,
      label,
      severity: "pass",
      summary: `ACP runtime on PATH (${runtime}) and signed in as ${authType}`,
      details: [`runtime: ${runtime}`, `auth profile: ${settingsPath}`],
    };
  }
  return {
    id,
    label,
    severity: "fail",
    summary: problems.length === 1 ? problems[0]! : `${problems.length} prerequisites are missing`,
    details: problems,
    suggestions,
  };
}
