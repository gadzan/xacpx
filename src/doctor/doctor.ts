import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { coreHomeDir } from "../runtime/core-home";
import { coreEnv } from "../runtime/core-env";
import { loadConfig } from "../config/load-config";
import type { AppConfig } from "../config/types";
import { resolveRuntimeDirFromConfigPath } from "../daemon/daemon-files";
import { resolveRuntimePaths, type RuntimePaths } from "../main";
import { checkAntigravity } from "./checks/antigravity-check";
import { checkBridge } from "./checks/bridge-check";
import { checkClaudePlugins } from "./checks/claude-plugins-check";
import { checkConfig } from "./checks/config-check";
import { checkDaemon } from "./checks/daemon-check";
import { checkLogs } from "./checks/logs-check";
import { checkOrphans } from "./checks/orphan-check";
import { checkPlugins } from "./checks/plugin-check";
import { checkRuntime } from "./checks/runtime-check";
import { checkSqlite } from "./checks/sqlite-check";
import { checkSmoke } from "./checks/smoke-check";
import type { DoctorCheckResult, DoctorFixOutcome, DoctorReport, DoctorRepairOutcome, DoctorRunOptions } from "./doctor-types";
import { renderDoctor } from "./render-doctor";
export interface DoctorRunResult {
  report: DoctorReport;
  output: string[];
  exitCode: number;
}
interface DoctorDeps {
  home?: string;
  resolveRuntimePaths?: () => RuntimePaths;
  loadConfig?: (configPath: string) => Promise<AppConfig>;
  checkConfig?: typeof checkConfig;
  checkRuntime?: typeof checkRuntime;
  checkDaemon?: typeof checkDaemon;
  checkOrphans?: typeof checkOrphans;
  checkLogs?: typeof checkLogs;
  checkAntigravity?: typeof checkAntigravity;
  checkBridge?: typeof checkBridge;
  checkPlugins?: typeof checkPlugins;
  checkClaudePlugins?: typeof checkClaudePlugins;
  checkSqlite?: typeof checkSqlite;
  checkSmoke?: (options: DoctorRunOptions) => Promise<DoctorCheckResult>;
  renderDoctor?: typeof renderDoctor;
}
export async function runDoctor(options: DoctorRunOptions = {}, deps: DoctorDeps = {}): Promise<DoctorRunResult> {
  const home = deps.home ?? process.env.HOME ?? homedir();
  const runtimePaths = resolveDoctorRuntimePaths(home, deps.resolveRuntimePaths);
  const sharedLoadConfig = createSharedLoadConfig(runtimePaths, deps.loadConfig ?? loadConfig);
  const runners: Array<{ id: string; run: () => Promise<DoctorCheckResult> }> = [
    {
      id: "config",
      run: () =>
        (deps.checkConfig ?? checkConfig)({
          loadConfig: sharedLoadConfig,
          resolveRuntimePaths: () => runtimePaths,
        }),
    },
    {
      id: "runtime",
      run: () =>
        (deps.checkRuntime ?? checkRuntime)({
          home,
          configPath: runtimePaths.configPath,
        }),
    },
    {
      id: "logs",
      run: () =>
        (deps.checkLogs ?? checkLogs)({
          home,
          configPath: runtimePaths.configPath,
        }),
    },
    {
      id: "daemon",
      run: () =>
        (deps.checkDaemon ?? checkDaemon)({
          home,
          configPath: runtimePaths.configPath,
        }),
    },
    {
      id: "orphans",
      run: () =>
        (deps.checkOrphans ?? checkOrphans)({
          runtimeDir: resolveRuntimeDirFromConfigPath(runtimePaths.configPath),
        }),
    },
    {
      id: "antigravity",
      run: async () => {
        let config: AppConfig;
        try {
          config = await sharedLoadConfig(runtimePaths.configPath);
        } catch {
          return { id: "antigravity", label: "Antigravity", severity: "skip", summary: "configuration could not be loaded" };
        }
        return await (deps.checkAntigravity ?? checkAntigravity)({ config });
      },
    },
    {
      id: "bridge",
      run: () =>
        (deps.checkBridge ?? checkBridge)({
          verbose: options.verbose,
          loadConfig: sharedLoadConfig,
          resolveRuntimePaths: () => runtimePaths,
        }),
    },
    {
      id: "plugins",
      run: () =>
        (deps.checkPlugins ?? checkPlugins)({
          home,
          loadConfig: sharedLoadConfig,
          resolveRuntimePaths: () => runtimePaths,
        }),
    },
    {
      id: "claude-plugins",
      run: () =>
        (deps.checkClaudePlugins ?? checkClaudePlugins)({
          home,
          xacpxHome: dirname(runtimePaths.configPath),
        }),
    },
    {
      id: "sqlite",
      run: () =>
        (deps.checkSqlite ?? checkSqlite)({
          dbPath: join(dirname(runtimePaths.configPath), "xacpx.sqlite"),
        }),
    },
    {
      id: "smoke",
      run: () =>
        options.smoke === true
          ? (
              deps.checkSmoke ??
              ((runOptions) =>
                defaultCheckSmoke(runOptions, {
                  resolveRuntimePaths: () => runtimePaths,
                  loadConfig: sharedLoadConfig,
                }))
            )(options)
          : Promise.resolve(createSmokeSkipResult("smoke probe not requested")),
    },
  ];
  const runnersById = new Map(runners.map((runner) => [runner.id, runner.run] as const));
  const checks: DoctorCheckResult[] = [];
  for (const runner of runners) {
    checks.push(await runner.run());
  }
  const report: DoctorReport = { checks };
  if (options.fix === true) {
    const { repairs, repairedCheckIds } = await applyRepairs(checks);
    report.repairs = repairs;
    for (const checkId of repairedCheckIds) {
      const index = checks.findIndex((check) => check.id === checkId);
      const rerun = runnersById.get(checkId);
      if (index === -1 || !rerun) {
        continue;
      }
      checks[index] = await rerun();
    }
  }
  const output = (deps.renderDoctor ?? renderDoctor)(report, options);
  return {
    report,
    output,
    exitCode: checks.some((check) => check.severity === "fail") ? 1 : 0,
  };
}
async function applyRepairs(checks: DoctorCheckResult[]): Promise<{ repairs: DoctorRepairOutcome[]; repairedCheckIds: string[] }> {
  const repairs: DoctorRepairOutcome[] = [];
  const repairedCheckIds: string[] = [];
  for (const check of checks) {
    for (const fix of check.fixes ?? []) {
      if (fix.withheld !== undefined) {
        repairs.push({
          checkId: check.id,
          fixId: fix.id,
          title: fix.title,
          status: "skipped",
          message: fix.withheld,
        });
        continue;
      }
      let outcome: DoctorFixOutcome;
      try {
        outcome = await fix.run();
      } catch (error) {
        outcome = { ok: false, message: formatError(error) };
      }
      repairs.push({
        checkId: check.id,
        fixId: fix.id,
        title: fix.title,
        status: outcome.ok ? "applied" : "failed",
        message: outcome.message,
      });
      if (outcome.ok && !repairedCheckIds.includes(check.id)) {
        repairedCheckIds.push(check.id);
      }
    }
  }
  return { repairs, repairedCheckIds };
}
function resolveDoctorRuntimePaths(home: string, resolver?: () => RuntimePaths): RuntimePaths {
  if (resolver) {
    return resolver();
  }
  if (depsUseExplicitRuntimeOverrides()) {
    return resolveRuntimePaths();
  }
  return {
    configPath: join(coreHomeDir(home), "config.json"),
    statePath: join(coreHomeDir(home), "state.json"),
  };
}
function depsUseExplicitRuntimeOverrides(): boolean {
  return Boolean(coreEnv("CONFIG") || coreEnv("STATE"));
}
function createSharedLoadConfig(runtimePaths: RuntimePaths, loader: (configPath: string) => Promise<AppConfig>): (configPath: string) => Promise<AppConfig> {
  let pending: Promise<AppConfig> | undefined;
  return async (configPath: string) => {
    if (configPath !== runtimePaths.configPath) {
      return await loader(configPath);
    }
    pending ??= loader(configPath);
    return await pending;
  };
}
async function defaultCheckSmoke(
  options: DoctorRunOptions,
  deps: {
    resolveRuntimePaths: () => RuntimePaths;
    loadConfig: (configPath: string) => Promise<AppConfig>;
  },
): Promise<DoctorCheckResult> {
  return await checkSmoke(options, {
    resolveRuntimePaths: deps.resolveRuntimePaths,
    loadConfig: deps.loadConfig,
  });
}
function createSmokeSkipResult(summary: string): DoctorCheckResult {
  return {
    id: "smoke",
    label: "Smoke",
    severity: "skip",
    summary,
  };
}
function formatError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
