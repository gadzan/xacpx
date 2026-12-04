import { statSync } from "node:fs";
import { delimiter, join, win32 as win32Path } from "node:path";
const LOCAL_AGENT_BINS: Record<string, { bin: string; args: string[] }> = {
  opencode: { bin: "opencode", args: ["acp"] },
  kilocode: { bin: "kilocode", args: ["acp"] },
  reasonix: { bin: "reasonix", args: ["acp"] },
  omp: { bin: "omp", args: ["acp"] },
};
export function executableExtensions(platform: NodeJS.Platform, env: NodeJS.ProcessEnv): string[] {
  return platform === "win32" ? (env.PATHEXT ?? ".EXE;.CMD;.BAT;.COM").split(";").filter((e) => e.length > 0) : [""];
}
function defaultIsExecutableFile(p: string, platform: NodeJS.Platform = process.platform): boolean {
  try {
    const st = statSync(p);
    if (!st.isFile()) return false;
    return platform === "win32" || (st.mode & 0o111) !== 0;
  } catch {
    return false;
  }
}
export function resolveExecutableOnPath(
  name: string,
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
  isExecutableFile?: (path: string) => boolean,
): string | undefined {
  const pathValue = env.PATH ?? env.Path ?? "";
  if (!pathValue) return undefined;
  const pathJoin = platform === "win32" ? win32Path.join : join;
  const pathEntries = pathValue.split(platform === "win32" ? ";" : delimiter).filter(Boolean);
  const extensions = executableExtensions(platform, env);
  const basename = name.slice(Math.max(name.lastIndexOf("/"), name.lastIndexOf("\\")) + 1);
  const hasExtension = platform === "win32" && /\.[^\\/]+$/u.test(basename);
  const hasPath = /[\\/]/u.test(name) || (platform === "win32" && /^[A-Za-z]:/u.test(name));
  const fileCheck = isExecutableFile ?? ((path: string) => defaultIsExecutableFile(path, platform));
  for (const directory of hasPath ? [""] : pathEntries) {
    const base = hasPath ? name : pathJoin(directory, name);
    const candidates = hasExtension ? [base] : extensions.map((extension) => `${base}${extension}`);
    for (const candidate of candidates) {
      if (fileCheck(candidate)) return candidate;
    }
  }
  return undefined;
}
export function isExecutableOnPath(name: string, env: NodeJS.ProcessEnv = process.env, isExecutableFile: (p: string) => boolean = defaultIsExecutableFile): boolean {
  return resolveExecutableOnPath(name, process.platform, env, isExecutableFile) !== undefined;
}
export function isLocalAgentBinDriver(driver: string): boolean {
  return Object.hasOwn(LOCAL_AGENT_BINS, driver);
}
export function resolveLocalAgentArgv(driver: string, onPath: (name: string) => boolean = (name) => isExecutableOnPath(name)): string[] | undefined {
  const spec = LOCAL_AGENT_BINS[driver];
  if (!spec) return undefined;
  if (!onPath(spec.bin)) return undefined;
  return [spec.bin, ...spec.args];
}
export function resolveLocalAgentCommand(driver: string, onPath: (name: string) => boolean = (name) => isExecutableOnPath(name)): string | undefined {
  return resolveLocalAgentArgv(driver, onPath)?.join(" ");
}
