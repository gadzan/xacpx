import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

import { isExecutableOnPath } from "../../config/local-agent-bin";
import type { AppConfig } from "../../config/types";
import type { DoctorCheckResult } from "../doctor-types";

/**
 * Antigravity prerequisites.
 *
 * The driver itself is an ordinary acpx builtin, but it is the one agent xacpx
 * cannot fully prepare for: the ACP runtime is a SEPARATE download from the
 * Antigravity IDE/CLI, and it owns its own authentication. Both must exist
 * before an unattended prompt can work, and neither can be created by xacpx.
 *
 * This check exists so a user who adds the agent hears exactly which half is
 * missing instead of a spawn error from deep inside acpx. It is SKIPPED unless
 * a configured agent actually uses the `antigravity` driver — the same shape as
 * the Windows-orphans check, which reports nothing on other platforms.
 */

/**
 * Runtime executable acpx launches, per platform (acpx's built-in default).
 * Windows decides executability by extension; POSIX ships one `.par` binary.
 */
const RUNTIME_BINARY_BY_PLATFORM: Record<string, string> = {
  win32: "agy_acp_server.exe",
  default: "agy_acp_server.par",
};

/** Auth settings file inside the profile acpx documents (`GEMINI_HOME`). */
const SETTINGS_RELATIVE_PATH = join("antigravity-acp", "settings.json");

/**
 * `auth.type` values that let the runtime start unattended. A browser sign-in
 * cannot complete without a human at an interactive client, so anything else is
 * reported as "not signed in" rather than guessed at.
 */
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

/** The `auth.type` string, or `undefined` when the profile says nothing usable. */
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
  const binary = RUNTIME_BINARY_BY_PLATFORM[platform] ?? RUNTIME_BINARY_BY_PLATFORM.default!;
  const onPath = options.onPath ?? ((name: string) => isExecutableOnPath(name));
  const readSettings = options.readSettings ?? defaultReadSettings;

  const problems: string[] = [];
  const suggestions: string[] = [];

  if (!onPath(binary)) {
    problems.push(`ACP runtime executable not found on PATH: ${binary}`);
    suggestions.push(
      `download the Antigravity ACP runtime for ${platform} from the official ACP registry and put ${binary} on PATH (it is a separate download from the Antigravity IDE/CLI; xacpx does not fetch it)`,
    );
  }

  // The profile root is `GEMINI_HOME`, NOT `HOME` — acpx documents this, and
  // reading `~/.antigravity-acp` instead would report a false failure.
  //
  // `process.env` is the fallback, not `{}`: the production caller passes only
  // `{ config }`, so an absent `env` must still honour a `GEMINI_HOME` the
  // operator actually set — otherwise the check reads `~/.gemini` and reports a
  // false failure on a correctly configured machine (or a false pass while the
  // runtime, which honours `GEMINI_HOME`, fails at spawn).
  const home = options.env?.GEMINI_HOME ?? process.env.GEMINI_HOME ?? options.home ?? homedir();
  const settingsPath = join(home, SETTINGS_RELATIVE_PATH);
  const authType = readAuthType(await readSettings(settingsPath));
  if (authType === undefined) {
    problems.push(`no readable auth settings at ${settingsPath}`);
    suggestions.push(
      "complete sign-in once through an interactive ACP client, then select personal Google-account authentication in <GEMINI_HOME>/antigravity-acp/settings.json: { \"auth\": { \"type\": \"oauth-personal\" } }",
    );
  } else if (UNATTENDED_AUTH_TYPES[authType] !== true) {
    problems.push(`auth type "${authType}" cannot start unattended`);
    suggestions.push(
      `switch <GEMINI_HOME>/antigravity-acp/settings.json to "oauth-personal" (or an API key); a browser sign-in needs a human at an interactive client`,
    );
  }

  if (problems.length === 0) {
    return {
      id,
      label,
      severity: "pass",
      summary: `ACP runtime on PATH (${binary}) and signed in as ${authType}`,
      details: [`runtime: ${binary}`, `auth profile: ${settingsPath}`],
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
