export const ANTIGRAVITY_PRIMARY_ARGV: readonly string[] = ["agy", "acp"];

export function antigravityLegacyArgv(platform: NodeJS.Platform = process.platform): string[] {
  return platform === "win32"
    ? ["agy_acp_server.exe"]
    : ["agy_acp_server.par", ...(platform === "linux" ? ["--uid="] : [])];
}

export function antigravityLegacyBinary(platform: NodeJS.Platform = process.platform): string {
  return antigravityLegacyArgv(platform)[0]!;
}

export interface ResolveAntigravityArgvOptions {
  platform?: NodeJS.Platform;
  onPath?: (binary: string) => boolean;
}

/** Newer Antigravity CLIs ship `agy acp`; the standalone ACP runtime is the fallback. */
export function resolveAntigravityArgv(
  options: ResolveAntigravityArgvOptions = {},
): string[] {
  const platform = options.platform ?? process.platform;
  const legacy = antigravityLegacyArgv(platform);
  if (!options.onPath || options.onPath("agy")) return [...ANTIGRAVITY_PRIMARY_ARGV];
  return options.onPath(legacy[0]!) ? legacy : [...ANTIGRAVITY_PRIMARY_ARGV];
}
