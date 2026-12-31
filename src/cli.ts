#!/usr/bin/env node
import { access } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, sep } from "node:path";
import { fileURLToPath } from "node:url";

import { coreEnv } from "./runtime/core-env";
import { migrateCoreHome } from "./runtime/migrate-core-home";

import { ConfigStore } from "./config/config-store";
import { resolveConfigPathForCurrentEnv } from "./config/config-path";
import { loadConfig } from "./config/load-config";
import { ensureConfigExists } from "./config/ensure-config";
import { getAgentTemplate, listAgentTemplates, sameAgentConfig } from "./config/agent-templates";
import { createDaemonController } from "./daemon/create-daemon-controller";
import {
  resolveDaemonPaths,
  resolveRuntimeConsumerLockPath,
  resolveRuntimeDirFromConfigPath,
} from "./daemon/daemon-files";
import type { DaemonController, DaemonState } from "./daemon/daemon-controller";
import { DaemonRuntime } from "./daemon/daemon-runtime";
import type { DaemonStatus } from "./daemon/daemon-status";
import { createRuntimeConsumerLock } from "./daemon/runtime-consumer-lock";
import { initializeWindowsDaemonRuntime } from "./daemon/windows-daemon-runtime";
import type { DoctorRunOptions } from "./doctor/doctor-types";
import {
  allocateWorkspaceName,
  basenameForWorkspacePath,
  isWorkspaceNameValid,
  normalizeWorkspacePath,
  quoteWorkspaceNameIfNeeded,
  sanitizeWorkspaceName,
  sameWorkspacePath,
} from "./config/workspace-helpers";
import type { ConsumerLock, MessageChannelRuntime } from "./channels/types";
import { SqliteDbService } from "./threads/db";
import type { ScheduleTrigger } from "./kernel/plugins/scheduler-plugin";
import { maybeRunFirstUseOnboarding, type FirstRunOnboardingPlan } from "./onboarding.js";
import { handleUpdateCli, type UpdateCliDeps } from "./cli-update.js";
import { defaultAutoUpdateCliDeps, runAutoUpdateCli } from "./cli-auto-update.js";
import { handleAdapterCli, type AdapterCliDeps } from "./adapters/adapter-cli";
import { getAdapterNpmVersion } from "./adapters/adapter-npm";
import { verifyAdapterVersion } from "./adapters/adapter-verifier";
import { listInstalledAdapterReleases, preinstallAdapter } from "./adapters/adapter-preinstall";
import { withAdapterOperationLock } from "./adapters/adapter-locks";
import { garbageCollectAdapterReleases } from "./adapters/adapter-gc";
import { OrphanRegistry } from "./transport/orphan-registry";
import { killWindowsOrphansWithConfirmation } from "./transport/manual-orphan-kill";
import { readVersion } from "./version.js";
import { handleChannelCli, type ChannelCliDeps } from "./channels/cli/channel-cli";
import { applyLocalWebDefault, localWebAddress, resolveLocalWebChannel } from "./channels/local-web-default";
import { handlePluginCli, type PluginCliDeps } from "./plugins/plugin-cli";
import { handleClaudePluginCli, type ClaudePluginCliDeps } from "./claude-plugins/cli";
import { handleWebCli, type WebCliDeps } from "./cli/web-cli.js";
import { createStartupWaitUi } from "./cli/startup-wait-ui";
import type { DaemonStartupWait } from "./daemon/daemon-controller";
import { setLocale, resolveLocale, getLocale, t } from "./i18n";

interface StatusStopped {
  state: "stopped";
  stale?: boolean;
}

interface StatusRunning {
  state: "running";
  pid: number;
  status: DaemonStatus;
}

interface StartStarted {
  state: "started";
  pid: number;
}

interface StartAlreadyRunning {
  state: "already-running";
  pid: number;
}

interface StopStopped {
  state: "stopped";
  detail: "not-running" | "stopped";
}

interface CliController {
  getStatus: DaemonController["getStatus"];
  start: (options?: { firstRunOnboarding?: FirstRunOnboardingPlan; startupWait?: DaemonStartupWait }) => Promise<StartStarted | StartAlreadyRunning>;
  stop: () => Promise<StopStopped>;
}

interface CliDeps {
  run?: (options?: { firstRunOnboarding?: FirstRunOnboardingPlan; print?: (line: string) => void }) => Promise<void>;
  update?: (args: string[]) => Promise<number | null>;
  readVersion?: () => string;
  doctor?: (options: DoctorRunOptions) => number | Promise<number>;
  mcpStdio?: (args: string[]) => number | Promise<number>;
  controller?: CliController;
  print?: (line: string) => void;
  stderr?: (text: string) => void;
  cwd?: () => string;
  channelCliDeps?: Partial<ChannelCliDeps>;
  pluginCliDeps?: Partial<PluginCliDeps>;
  claudePluginCliDeps?: Partial<ClaudePluginCliDeps>;
  webCliDeps?: Partial<WebCliDeps>;
  updateCliDeps?: Partial<UpdateCliDeps>;
  /** Test seam for `xacpx auto-update ...`; defaults to the local CLI. */
  autoUpdate?: (args: string[]) => Promise<number>;
  adapterCliDeps?: Partial<AdapterCliDeps>;
  loadConfiguredPluginsForChannelCli?: () => Promise<void>;
  orphansKill?: () => Promise<{ attempted: number; killed: number; retained: number }>;
  isInteractive?: () => boolean;
  promptText?: (message: string) => Promise<string>;
  promptSecret?: (message: string) => Promise<string>;
  isProcessRunning?: (pid: number) => boolean;
}

export function getUsageText(): string {
  return t().cli.helpLines.join("\n");
}

import { bootstrapBuiltinChannels } from "./channels/bootstrap.js";

const INFO_ONLY_COMMANDS = new Set(["version", "--version", "-v", "--help", "-h"]);

export async function runCli(args: string[], deps: CliDeps = {}): Promise<number> {
  {
    let configLanguage: string | undefined;
    try {
      const localePaths = (await import("./main")).resolveRuntimePaths();
      configLanguage = (await loadConfig(localePaths.configPath)).language;
    } catch {
      // Best-effort locale bootstrap: never let config problems break a CLI command.
      // Missing/invalid config falls back to the system locale here; the real config
      // load+validation happens later during command handling and surfaces errors there.
    }
    setLocale(resolveLocale({ configLanguage }));
  }
  bootstrapBuiltinChannels();
  const command = args[0];
  const print = deps.print ?? ((line: string) => console.log(line));

  switch (command) {
    case "version":
    case "--version":
    case "-v":
      print((deps.readVersion ?? readVersion)());
      return 0;
    case "--help":
    case "-h": {
      for (const line of t().cli.helpLines) {
        print(line);
      }
      return 0;
    }
    case "run":
      const onboarding = await runOnboardingBeforeStart({
        print,
        cwd: deps.cwd ?? (() => process.cwd()),
        isInteractive: deps.isInteractive,
        promptText: deps.promptText,
      });
      await (deps.run ?? runDefaultRuntime)({ firstRunOnboarding: onboarding ?? undefined, print });
      return 0;
    case "update": {
      const result = await (deps.update ?? ((subArgs) => defaultUpdate(subArgs, {
        print,
        isInteractive: deps.isInteractive,
        promptText: deps.promptText,
        overrides: {
          // Stop a running daemon before a weacpx→xacpx rename migration, so no
          // old-named daemon is left holding the channel connection.
          stopDaemon: async () => { await (deps.controller ?? createDefaultController(deps)).stop(); },
          ...deps.updateCliDeps,
        },
      })))(args.slice(1));
      if (result === null) {
        for (const line of t().cli.helpLines) print(line);
        return 1;
      }
      return result;
    }
    case "auto-update": {
      if (deps.autoUpdate) {
        return await deps.autoUpdate(args.slice(1));
      }
      const controller = deps.controller ?? createDefaultController(deps);
      return await runAutoUpdateCli(args.slice(1), await defaultAutoUpdateCliDeps({
        print,
        getDaemonState: async () => {
          const state = await controller.getStatus();
          if (state.state === "running") return { state: "running", pid: state.pid };
          if (state.state === "indeterminate") return { state: "indeterminate", pid: state.pid, reason: state.reason };
          if (state.state === "already-running") return { state: "running", pid: state.pid };
          return { state: "stopped", stale: state.stale === true };
        },
      }));
    }
    case "doctor": {
      const parsed = parseDoctorArgs(args.slice(1));
      if (!parsed.ok) {
        for (const line of t().cli.helpLines) {
          print(line);
        }
        return 1;
      }

      return await (deps.doctor ?? defaultDoctor)(parsed.options);
    }
    case "orphans": {
      if (args.length !== 3 || args[1] !== "kill" || args[2] !== "--confirm") {
        print("Usage: xacpx orphans kill --confirm");
        return 1;
      }
      const result = await (deps.orphansKill ?? defaultManualOrphanKill)();
      print(`orphan processes: ${result.killed}/${result.attempted} killed; ${result.retained} retained`);
      return result.retained === 0 ? 0 : 1;
    }
    case "workspace":
    case "ws": {
      const result = await handleWorkspaceCli(args.slice(1), {
        print,
        cwd: deps.cwd ?? (() => process.cwd()),
        // Resolve lazily so list/add never construct a daemon controller.
        getDaemonStatus: () => (deps.controller ?? createDefaultController(deps)).getStatus(),
      });
      if (result === null) {
        for (const line of t().cli.helpLines) {
          print(line);
        }
        return 1;
      }
      return result;
    }
    case "agent":
    case "agents": {
      const result = await handleAgentCli(args.slice(1), { print });
      if (result === null) {
        for (const line of t().cli.helpLines) {
          print(line);
        }
        return 1;
      }
      return result;
    }
    case "adapter": {
      const result = await handleAdapterCli(args.slice(1), createAdapterCliDeps({
        print,
        overrides: deps.adapterCliDeps,
      }));
      if (result === null) {
        for (const line of t().cli.helpLines) print(line);
        return 1;
      }
      return result;
    }
    case "later":
    case "lt": {
      const result = await handleLaterCli(args.slice(1), { print });
      if (result === null) {
        for (const line of t().cli.helpLines) {
          print(line);
        }
        return 1;
      }
      return result;
    }
    case "web": {
      const result = await handleWebCli(args.slice(1), deps.webCliDeps);
      if (result !== 0) {
        for (const line of t().cli.helpLines) print(line);
      }
      return result;
    }
    case "plugin": {
      const result = await handlePluginCli(args.slice(1), await createPluginCliDeps({
        print,
        controller: deps.controller,
        isInteractive: deps.isInteractive,
        promptText: deps.promptText,
        overrides: deps.pluginCliDeps,
      }));
      if (result === null) {
        for (const line of t().cli.helpLines) {
          print(line);
        }
        return 1;
      }
      return result;
    }
    case "claude-plugin": {
      const result = await handleClaudePluginCli(args.slice(1), {
        print,
        ...(deps.claudePluginCliDeps ?? {}),
      });
      if (result === null) {
        for (const line of t().cli.helpLines) {
          print(line);
        }
        return 1;
      }
      return result;
    }
    case "channel":
    case "ch": {
      await (deps.loadConfiguredPluginsForChannelCli ?? defaultLoadConfiguredPluginsForChannelCli)();
      const result = await handleChannelCli(args.slice(1), await createChannelCliDeps({
        print,
        stderr: deps.stderr,
        controller: deps.controller,
        isInteractive: deps.isInteractive,
        promptText: deps.promptText,
        promptSecret: deps.promptSecret,
        overrides: deps.channelCliDeps,
      }));
      if (result === null) {
        for (const line of t().cli.helpLines) {
          print(line);
        }
        return 1;
      }
      return result;
    }
    case "mcp-stdio":
      // mcp-stdio runs as an acpx-spawned child: prefer the parent-injected XACPX_LANG over config.
      setLocale(resolveLocale({ configLanguage: process.env.XACPX_LANG }));
      return await (deps.mcpStdio ?? ((subArgs) => defaultMcpStdio(subArgs, { stderr: deps.stderr })))(args.slice(1));
    case "start": {
      const controller = deps.controller ?? createDefaultController(deps);
      try {
        const isInteractive = deps.isInteractive ?? defaultIsInteractive;
        const status = await controller.getStatus();
        if (status.state === "running") {
          print(t().cli.alreadyRunning);
          print(`PID: ${status.pid}`);
          await printEffectiveLocalWeb(print);
          return 0;
        }
        if (status.state === "indeterminate") {
          throw new Error(`xacpx daemon process is already running (pid ${status.pid}) but daemon metadata is incomplete or inconsistent`);
        }
        const onboarding = await runOnboardingBeforeStart({
          print,
          cwd: deps.cwd ?? (() => process.cwd()),
          isInteractive,
          promptText: deps.promptText,
        });
        const startupWaitUi = onboarding
          ? createStartupWaitUi({ isInteractive })
          : null;
        let result: StartStarted | StartAlreadyRunning;
        try {
          result = await controller.start({
            firstRunOnboarding: onboarding ?? undefined,
            ...(startupWaitUi?.wait ? { startupWait: startupWaitUi.wait } : {}),
          });
        } finally {
          startupWaitUi?.stop();
        }
        if (result.state === "already-running") {
          print(t().cli.alreadyRunning);
          print(`PID: ${result.pid}`);
          await printEffectiveLocalWeb(print);
          return 0;
        }

        print(t().cli.started);
        print(`PID: ${result.pid}`);
        await printEffectiveLocalWeb(print);
        return 0;
      } catch (error) {
        print(t().cli.startFailed(describeFriendlyError(error)));
        printDaemonLogHints(print);
        return 1;
      }
    }
    case "status": {
      const controller = deps.controller ?? createDefaultController(deps);
      const status = await controller.getStatus();
      if (status.state === "indeterminate") {
        print(t().cli.indeterminate);
        print(`PID: ${status.pid}`);
        return 1;
      }

      if (status.state !== "running") {
        print(t().cli.notRunning);
        return 0;
      }

      print(t().cli.running);
      print(`PID: ${status.pid}`);
      print(`Started: ${status.status.started_at}`);
      print(`Heartbeat: ${status.status.heartbeat_at}`);
      print(`Config: ${status.status.config_path}`);
      print(`State: ${status.status.state_path}`);
      print(`App Log: ${status.status.app_log}`);
      print(`Stdout: ${status.status.stdout_log}`);
      print(`Stderr: ${status.status.stderr_log}`);
      await printEffectiveLocalWeb(print);
      return 0;
    }
    case "stop": {
      const controller = deps.controller ?? createDefaultController(deps);
      const result = await controller.stop();
      if (result.detail === "not-running") {
        print(t().cli.notRunning);
        return 0;
      }
      print(t().cli.stopped);
      return 0;
    }
    case "restart": {
      const controller = deps.controller ?? createDefaultController(deps);
      try {
        return await restartDaemonCli(controller, print);
      } catch (error) {
        print(t().cli.restartFailed(describeFriendlyError(error)));
        printDaemonLogHints(print);
        return 1;
      }
    }
    default:
      for (const line of t().cli.helpLines) {
        print(line);
      }
      return 1;
  }
}


async function defaultUpdate(
  args: string[],
  input: {
    print: (line: string) => void;
    isInteractive?: () => boolean;
    promptText?: (message: string) => Promise<string>;
    overrides?: Partial<UpdateCliDeps>;
  },
): Promise<number | null> {
  const store = await createCliConfigStore();
  const deps: UpdateCliDeps = {
    loadConfig: async () => await store.load(),
    savePlugins: async (plugins) => {
      await store.replacePlugins(plugins);
    },
    readCurrentVersion: readVersion,
    print: input.print,
    isInteractive: input.isInteractive ?? defaultIsInteractive,
    promptText: input.promptText ?? defaultPromptText,
    ...input.overrides,
  };
  return await handleUpdateCli(args, deps);
}

async function runOnboardingBeforeStart(input: {
  print: (line: string) => void;
  cwd: () => string;
  isInteractive?: () => boolean;
  promptText?: (message: string) => Promise<string>;
}): Promise<FirstRunOnboardingPlan | null> {
  const runtimePaths = (await import("./main")).resolveRuntimePaths();
  await ensureConfigExists(runtimePaths.configPath);
  const configStore = new ConfigStore(runtimePaths.configPath);
  const config = await configStore.load();
  const dbPath = join(dirname(runtimePaths.configPath), "xacpx.sqlite");
  let threadCount = 0;
  try {
    await access(dbPath);
    const db = new SqliteDbService();
    try {
      db.open(dbPath);
      threadCount = db.transaction(
        (session) => session.get<{ count: number }>("SELECT COUNT(*) AS count FROM threads")?.count ?? 0,
        "deferred",
      );
    } finally {
      db.close();
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  const result = await maybeRunFirstUseOnboarding({
    config,
    state: { threadCount },
    saveFirstRunConfig: async ({ workspace, agent }) => {
      await configStore.upsertWorkspace(workspace.name, workspace.cwd);
      await configStore.upsertAgent(agent.name, agent.config);
    },
    deps: {
      print: input.print,
      cwd: input.cwd,
      isInteractive: input.isInteractive ?? defaultIsInteractive,
      promptText: input.promptText ?? defaultPromptText,
    },
  });
  return result.created
    ? {
        alias: result.alias,
        agent: result.agent,
        workspace: result.workspace,
        workspaceCwd: result.workspaceCwd,
        rollback: result.rollback,
      }
    : null;
}

async function handleWorkspaceCli(
  args: string[],
  deps: {
    print: (line: string) => void;
    cwd: () => string;
    getDaemonStatus: () => Promise<DaemonState>;
  },
): Promise<number | null> {
  const subcommand = args[0];
  switch (subcommand) {
    case "list":
      if (args.length !== 1) return null;
      return await workspaceList(deps.print);
    case "add": {
      const rest = args.slice(1);
      let rawFlag = false;
      let explicit: string | undefined;
      for (const token of rest) {
        if (token === "--raw") {
          if (rawFlag) return null;
          rawFlag = true;
          continue;
        }
        if (explicit !== undefined) return null;
        explicit = token;
      }
      return await workspaceAdd(explicit, { ...deps, raw: rawFlag });
    }
    case "rm":
      if (args.length !== 2 || !args[1]) return null;
      return await workspaceRemove(args[1], deps.print, deps.getDaemonStatus);
    default:
      return null;
  }
}

async function workspaceList(print: (line: string) => void): Promise<number> {
  const store = await createCliConfigStore();
  const config = await store.load();
  const entries = Object.entries(config.workspaces).filter(([, workspace]) => workspace.dedicated !== true);

  if (entries.length === 0) {
    print(t().cli.workspaceEmpty);
    return 0;
  }

  print(t().cli.workspaceListHeader);
  for (const [name, workspace] of entries) {
    print(`- ${name}: ${workspace.cwd}`);
  }
  return 0;
}

async function workspaceAdd(
  rawName: string | undefined,
  deps: {
    print: (line: string) => void;
    cwd: () => string;
    raw: boolean;
  },
): Promise<number> {
  const cwd = normalizeWorkspacePath(deps.cwd());
  const input = rawName === undefined ? basenameForWorkspacePath(cwd) : rawName.trim();
  if (input.length === 0) {
    deps.print(t().cli.workspaceNameEmpty);
    return 1;
  }

  const store = await createCliConfigStore();
  const config = await store.load();

  let name = input;
  if (!deps.raw && !isWorkspaceNameValid(input)) {
    const base = sanitizeWorkspaceName(input);
    if (base === null) {
      deps.print(t().cli.workspaceNameUnderivable(input));
      return 1;
    }
    name = allocateWorkspaceName(base, config.workspaces);
    const sourceLabel = rawName === undefined ? t().cli.workspaceSourceLabelDir : t().cli.workspaceSourceLabelName;
    deps.print(t().cli.workspaceNameSanitized(sourceLabel, input, name));
  }

  const existing = config.workspaces[name];
  if (existing) {
    if (existing.dedicated === true) {
      deps.print(t().cli.workspaceDedicatedConflict(name));
      return 1;
    }
    if (sameWorkspacePath(existing.cwd, cwd)) {
      deps.print(t().cli.workspaceAlreadyExists(name, existing.cwd));
      return 0;
    }

    deps.print(t().cli.workspaceConflictPath(name, existing.cwd));
    deps.print(t().cli.workspaceConflictHint(quoteWorkspaceNameIfNeeded(name)));
    return 1;
  }

  await store.upsertWorkspace(name, cwd);
  deps.print(t().cli.workspaceSaved(name, cwd));
  return 0;
}

async function workspaceRemove(
  rawName: string,
  print: (line: string) => void,
  getDaemonStatus: () => Promise<DaemonState>,
): Promise<number> {
  const name = rawName.trim();
  if (name.length === 0) {
    print(t().cli.workspaceNameEmpty);
    return 1;
  }

  // A live daemon keeps its own config snapshot and worker bindings, and this
  // CLI has no control-IPC route to remove a workspace. Editing config.json
  // behind it would race an in-flight delegation/session bind (the daemon only
  // learns about the removal from its config watcher, long after the write).
  // Refuse while running or indeterminate: fail closed, write nothing.
  let daemon: DaemonState;
  try {
    daemon = await getDaemonStatus();
  } catch (error) {
    print(t().cli.workspaceRemoveDaemonStatusFailed(error instanceof Error ? error.message : String(error)));
    return 1;
  }
  if (daemon.state !== "stopped") {
    print(t().cli.workspaceRemoveDaemonRunning);
    return 1;
  }

  const store = await createCliConfigStore();
  const config = await store.load();
  if (!config.workspaces[name]) {
    print(t().cli.workspaceNotFound(name));
    return 1;
  }
  if (config.workspaces[name]?.dedicated === true) {
    print(t().cli.workspaceDedicatedRemove(name));
    return 1;
  }

  // The daemon is stopped, so nothing can bind concurrently. Persisted
  // threads/profiles still pin the workspace row until they are removed.
  const dbPath = join(dirname(resolveConfigPathForCurrentEnv()), "xacpx.sqlite");
  let workspaceRows: Array<{ id: string }> = [];
  let references: string[] = [];
  try {
    await access(dbPath);
    const db = new SqliteDbService();
    try {
      db.open(dbPath);
      const inspection = db.transaction((session) => {
        const rows = session.all<{ id: string }>("SELECT id FROM workspaces WHERE name = ? OR id = ?", [name, name]);
        if (rows.length === 0) return { rows: [], references: [] };
        const ids = rows.map((row) => row.id);
        const placeholders = ids.map(() => "?").join(", ");
        const threads = session.all<{ id: string }>(`SELECT id FROM threads WHERE workspace_id IN (${placeholders})`, ids);
        const profiles = session.all<{ id: string }>(`SELECT id FROM profiles WHERE workspace_id IN (${placeholders})`, ids);
        return { rows, references: [...threads, ...profiles].map((row) => row.id) };
      }, "deferred");
      workspaceRows = inspection.rows;
      references = inspection.references;
    } finally {
      db.close();
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      print(t().cli.workspaceRemoveStateReadFailed(error instanceof Error ? error.message : String(error)));
      return 1;
    }
  }
  if (references.length > 0) {
    print(t().cli.workspaceRemoveStillReferenced(name, references.join(", ")));
    return 1;
  }

  await store.removeWorkspace(name);
  if (workspaceRows.length > 0) {
    const db = new SqliteDbService();
    try {
      db.open(dbPath);
      db.transaction((session) => session.run("DELETE FROM workspaces WHERE name = ? OR id = ?", [name, name]), "immediate");
    } finally {
      db.close();
    }
  }
  print(t().cli.workspaceRemoved(name));
  return 0;
}

async function handleAgentCli(
  args: string[],
  deps: {
    print: (line: string) => void;
  },
): Promise<number | null> {
  const subcommand = args[0];
  switch (subcommand) {
    case "list":
      if (args.length !== 1) return null;
      return await agentList(deps.print);
    case "templates":
      if (args.length !== 1) return null;
      return agentTemplates(deps.print);
    case "add":
      if (args.length !== 2 || !args[1]) return null;
      return await agentAdd(args[1], deps.print);
    case "rm":
      if (args.length !== 2 || !args[1]) return null;
      return await agentRemove(args[1], deps.print);
    default:
      return null;
  }
}

async function agentList(print: (line: string) => void): Promise<number> {
  const store = await createCliConfigStore();
  const config = await store.load();
  const entries = Object.entries(config.agents);

  if (entries.length === 0) {
    print(t().cli.agentEmpty);
    return 0;
  }

  print(t().cli.agentListHeader);
  for (const [name, agent] of entries) {
    const command = agent.command ? ` command=${agent.command}` : "";
    print(`- ${name}: driver=${agent.driver}${command}`);
  }
  return 0;
}

function agentTemplates(print: (line: string) => void): number {
  print(t().cli.agentTemplatesHeader);
  for (const name of listAgentTemplates()) {
    print(`- ${name}`);
  }
  return 0;
}

async function agentAdd(rawName: string, print: (line: string) => void): Promise<number> {
  const name = rawName.trim();
  if (name.length === 0) {
    print(t().cli.agentNameEmpty);
    return 1;
  }

  const template = getAgentTemplate(name);
  if (!template) {
    print(t().cli.agentUnsupportedTemplate(listAgentTemplates()));
    return 1;
  }

  const store = await createCliConfigStore();
  const config = await store.load();
  const existing = config.agents[name];
  if (existing) {
    if (sameAgentConfig(existing, template)) {
      print(t().cli.agentAlreadyExists(name));
      return 0;
    }
    print(t().cli.agentAlreadyExistsDifferent(name));
    return 1;
  }
  await store.upsertAgent(name, template);
  print(t().cli.agentSaved(name));
  return 0;
}

async function agentRemove(rawName: string, print: (line: string) => void): Promise<number> {
  const name = rawName.trim();
  if (name.length === 0) {
    print(t().cli.agentNameEmpty);
    return 1;
  }

  const store = await createCliConfigStore();
  const config = await store.load();
  if (!config.agents[name]) {
    print(t().cli.agentNotFound(name));
    return 1;
  }

  await store.removeAgent(name);
  print(t().cli.agentRemoved(name));
  return 0;
}

async function handleLaterCli(
  args: string[],
  deps: {
    print: (line: string) => void;
  },
): Promise<number | null> {
  const subcommand = args[0];
  switch (subcommand) {
    case "list":
      if (args.length !== 1) {
        deps.print(t().cli.laterUsage);
        return 1;
      }
      return await laterList(deps.print);
    case "cancel":
      if (args.length !== 2 || !args[1]) {
        deps.print(t().cli.laterUsage);
        return 1;
      }
      return await laterCancel(args[1], deps.print);
    default:
      deps.print(t().cli.laterUsage);
      return 1;
  }
}

interface ScheduledJob {
  id: string;
  name: string;
  nextRunAt: number;
  enabled: boolean;
  trigger: ScheduleTrigger;
}

async function laterList(print: (line: string) => void): Promise<number> {
  await withCliKernel({ schedulerPlugin: { tickMs: 60_000 }, mcpPlugin: false }, async (kernel) => {
    // Local operator surface: the machine owner sees jobs from every thread.
    const { jobs } = await kernel.rpc.dispatch("plugin.scheduler.list", {}) as { jobs: ScheduledJob[] };
    if (jobs.length === 0) {
      print(t().scheduledRender.listEmpty);
      return;
    }
    print(t().scheduledRender.listHeader);
    for (const job of jobs) {
      const trigger = job.trigger.type === "cron" ? job.trigger.expression
        : job.trigger.type === "interval" ? `${job.trigger.ms}ms`
          : job.trigger.at;
      print(`- ${job.id} | next=${new Date(job.nextRunAt).toISOString()} | enabled=${job.enabled} | trigger=${trigger} | ${job.name}`);
    }
  });
  return 0;
}

async function laterCancel(rawId: string, print: (line: string) => void): Promise<number> {
  const id = rawId.trim().replace(/^#/, "").toLowerCase();
  if (id.length === 0) {
    print(t().cli.laterIdEmpty);
    return 1;
  }

  return await withCliKernel({ schedulerPlugin: { tickMs: 60_000 }, mcpPlugin: false }, async (kernel) => {
    const { jobs } = await kernel.rpc.dispatch("plugin.scheduler.list", {}) as { jobs: ScheduledJob[] };
    if (!jobs.some((job) => job.id === id)) {
      print(t().cli.laterNotFound(id));
      print(t().cli.laterNotFoundHint);
      return 1;
    }
    await kernel.rpc.dispatch("plugin.scheduler.delete", { id });
    print(t().cli.laterCancelled(id));
    return 0;
  });
}

async function withCliKernel<T>(
  options: { schedulerPlugin: false | { tickMs: number }; mcpPlugin: false | { instanceId?: string } },
  run: (kernel: import("./kernel/bootstrap").BootedXacpxKernel) => Promise<T>,
): Promise<T> {
  const store = await createCliConfigStore();
  const config = await store.load();
  const { bootXacpxKernel } = await import("./kernel/bootstrap");
  const kernel = await bootXacpxKernel({
    dbPath: join(dirname(resolveConfigPathForCurrentEnv()), "xacpx.sqlite"),
    config,
    channels: [],
    runtime: { createEngine: () => ({ start() {}, dispose: async () => {} }) },
    ...options,
  });
  try {
    return await run(kernel);
  } finally {
    await kernel.stop();
  }
}

function resolveDaemonPathsForCurrentConfig() {
  const configPath = resolveConfigPathForCurrentEnv();
  return resolveDaemonPaths({
    home: requireHome(),
    runtimeDir: resolveRuntimeDirFromConfigPath(configPath),
  });
}

async function createCliConfigStore(): Promise<ConfigStore> {
  const configPath = resolveConfigPathForCurrentEnv();
  await ensureConfigExists(configPath);
  return new ConfigStore(configPath);
}

function createAdapterCliDeps(input: {
  print: (line: string) => void;
  overrides?: Partial<AdapterCliDeps>;
}): AdapterCliDeps {
  let storePromise: Promise<ConfigStore> | undefined;
  const getStore = (): Promise<ConfigStore> => storePromise ??= createCliConfigStore();
  const defaults: AdapterCliDeps = {
    loadVersions: async () => (await (await getStore()).load()).transport.adapterVersions ?? {},
    saveVersions: async (versions) => { await (await getStore()).replaceAdapterVersions(versions); },
    loadRegistry: async () => (await (await getStore()).load()).transport.adapterRegistry,
    saveRegistry: async (registry) => { await (await getStore()).updateTransport({ adapterRegistry: registry }); },
    getLatestVersion: async (id, registry) => await getAdapterNpmVersion(id, undefined, registry),
    versionExists: async (id, version, registry) =>
      await getAdapterNpmVersion(id, version, registry) === version,
    verifyVersion: verifyAdapterVersion,
    preinstall: async (id, version, registry) => {
      const runtimeRoot = dirname(resolveConfigPathForCurrentEnv());
      return await withAdapterOperationLock({ id, runtimeRoot }, async () => {
        const result = await preinstallAdapter({ runtimeRoot, id, version, registry });
        return { releaseId: result.manifest.releaseId };
      });
    },
    listInstalled: async () => await listInstalledAdapterReleases(dirname(resolveConfigPathForCurrentEnv())),
    uninstall: async (id, releaseId) => {
      const runtimeRoot = dirname(resolveConfigPathForCurrentEnv());
      let orphanRegistry: OrphanRegistry | undefined;
      if (process.platform === "win32") {
        orphanRegistry = new OrphanRegistry(join(runtimeRoot, "runtime"));
        await orphanRegistry.initialize();
      }
      const [result] = await garbageCollectAdapterReleases({
        runtimeRoot,
        id,
        releaseId,
        statePath: coreEnv("STATE") ?? join(runtimeRoot, "state.json"),
        ...(orphanRegistry ? { orphanRegistry } : {}),
      });
      return result!.disposition;
    },
    print: input.print,
  };
  return { ...defaults, ...input.overrides, print: input.overrides?.print ?? input.print };
}

async function defaultLoadConfiguredPluginsForChannelCli(): Promise<void> {
  const store = await createCliConfigStore();
  const config = await store.load();
  const { loadConfiguredPlugins } = await import("./plugins/plugin-loader.js");
  await loadConfiguredPlugins({ plugins: config.plugins });
}

const DAEMON_RUN_ENV_SUFFIX = "DAEMON_RUN";

/**
 * One compatibility fence per lock-capable channel, sorted by channel id so two
 * processes take the combined set in the same order. Exported because
 * `runDefaultRuntime` boots the whole console and is not unit-testable.
 */
export function createChannelConsumerLocks(
  lockCreators: ReadonlyArray<{
    channel: { id: string };
    create: NonNullable<MessageChannelRuntime["createConsumerLock"]>;
  }>,
  input: {
    runtimeDir: string;
    onDiagnostic: (
      channelId: string,
      event: string,
      context: Record<string, string | number | boolean | undefined>,
    ) => void | Promise<void>;
  },
): ConsumerLock[] {
  return [...lockCreators]
    .sort((a, b) => a.channel.id.localeCompare(b.channel.id))
    .map(({ channel, create }) => create({
      lockFilePath: `${input.runtimeDir}${sep}${channel.id}-consumer.lock.json`,
      // Keep each channel's own id in the prefix: a conflict must name the
      // channel that actually holds the fence, not the first one registered.
      onDiagnostic: async (event, context) => {
        await input.onDiagnostic(channel.id, event, context);
      },
    }));
}

export function createCliBuildAppAdapter(
  deps: Omit<import("./main").RuntimeDeps, "remoteExecutionState">,
  build: typeof import("./main").buildApp,
) {
  return (paths: Parameters<typeof build>[0], runtimeDeps?: { remoteExecutionState?: import("./main").RemoteExecutionState }) =>
    build(paths, { ...runtimeDeps, ...deps });
}

export async function runDefaultRuntime(options: { firstRunOnboarding?: FirstRunOnboardingPlan; print?: (line: string) => void } = {}): Promise<void> {
  const print = options.print ?? ((line: string) => console.log(line));
  const [{ buildApp, resolveRuntimePaths, prepareChannelMedia }, { runConsole }] = await Promise.all([
    import("./main"),
    import("./run-console"),
  ]);
  const runtimePaths = resolveRuntimePaths();
  await ensureConfigExists(runtimePaths.configPath);
  const loadedConfig = await loadConfig(runtimePaths.configPath);
  const { config, web } = applyLocalWebDefault(loadedConfig);
  const { loadConfiguredPlugins } = await import("./plugins/plugin-loader.js");
  const failedPluginNames: string[] = [];
  await loadConfiguredPlugins({
    plugins: config.plugins,
    onPluginError: ({ name, error }) => {
      failedPluginNames.push(name);
      console.error(
        `[xacpx] skipping plugin ${name}: ${error instanceof Error ? error.message : String(error)}`,
      );
    },
  });
  const { createMessageChannels } = await import("./channels/create-channel.js");
  const { MessageChannelRegistry } = await import("./channels/channel-registry.js");
  const daemonPaths = resolveDaemonPathsForCurrentConfig();
  const daemonRuntime = new DaemonRuntime(daemonPaths, { pid: process.pid });
  const isDaemonRun = coreEnv(DAEMON_RUN_ENV_SUFFIX) === "1";
  if (!isDaemonRun) {
    const current = await createDefaultController().getStatus();
    if (current.state === "running" || current.state === "indeterminate") {
      throw new Error(
        `xacpx daemon process is already running (pid ${current.pid}); stop it before starting a foreground runtime`,
      );
    }
  }
  const windowsDaemonRuntime = isDaemonRun
    ? await initializeWindowsDaemonRuntime({
        configPath: runtimePaths.configPath,
        runtimeDir: daemonPaths.runtimeDir,
      })
    : {};
  const { publishGeneration, ...windowsDaemonRuntimeDeps } = windowsDaemonRuntime;
  let ownsRuntime = false;
  const { channelDeps } = await prepareChannelMedia(runtimePaths.configPath, config);
  const channelRegistry = new MessageChannelRegistry(createMessageChannels(config.channels, channelDeps));
  if (failedPluginNames.length > 0) {
    const { listKnownPlugins } = await import("./plugins/known-plugins.js");
    const knownByPackage = new Map(listKnownPlugins().map((known) => [known.packageName, known.channels]));
    channelRegistry.noteLoadFailedChannels(
      failedPluginNames.flatMap((name) => knownByPackage.get(name) ?? []),
    );
  }
  const lockCreators = channelRegistry.createConsumerLocks();
  if (web) printLocalWebAccess(web.channel, print);

  const firstRunOnboarding = options.firstRunOnboarding ?? decodeFirstRunOnboarding(coreEnv("FIRST_RUN_ONBOARDING"));
  await runConsole(runtimePaths, {
    buildApp: createCliBuildAppAdapter({
      defaultLoggingLevel: resolveCliEntryPath().includes(`${sep}src${sep}`) ? "debug" : "info",
      channel: channelRegistry,
      // Only the console that won the consumer lock may sweep the durable
      // orphan registry; every other process (a one-shot CLI run) must not.
      canReapQueueOwners: () => ownsRuntime,
      ...windowsDaemonRuntimeDeps,
    }, buildApp),
    afterConsumerLockAcquired: async () => {
      await publishGeneration?.();
      ownsRuntime = true;
    },
    beforeReady: firstRunOnboarding
      ? async (runtime) => {
          await createFirstRunSession(runtime, firstRunOnboarding);
        }
      : undefined,
    channels: channelRegistry,
    channelStartupPolicy: isDaemonRun ? "best-effort" : "require-one",
    ...(isDaemonRun ? { daemonRuntime } : {}),
    consumerLockFactory: (runtime) => createRuntimeConsumerLock({
      lockFilePath: resolveRuntimeConsumerLockPath(daemonPaths.runtimeDir),
      channelLocks: createChannelConsumerLocks(lockCreators, {
        runtimeDir: daemonPaths.runtimeDir,
        onDiagnostic: async (channelId, event, context) => {
          await runtime.logger.info(`${channelId}.consumer_lock.${event}`, `${channelId} consumer lock diagnostic`, context);
        },
      }),
      onDiagnostic: async (event, context) => {
        await runtime.logger.info(`runtime.consumer_lock.${event}`, "runtime ownership lock diagnostic", context);
      },
    }),
  });
}

async function createFirstRunSession(
  runtime: Awaited<ReturnType<typeof import("./main").buildApp>>,
  plan: FirstRunOnboardingPlan,
): Promise<void> {
  const kernel = runtime.kernel;
  if (!kernel) throw new Error("first-run onboarding requires the kernel runtime");
  try {
    await kernel.rpcGateway.dispatch("threads.create", {
      instanceId: kernel.getInstanceId(),
      kind: "direct",
      agent: plan.agent,
      workspace: plan.workspace,
      title: plan.alias,
    });
  } catch (error) {
    await rollbackFirstRunConfig(runtime, plan);
    throw error;
  }
  await runtime.logger.info("onboarding.thread_created", "created first-run direct thread", {
    alias: plan.alias,
    agent: plan.agent,
    workspace: plan.workspace,
  });
}

async function rollbackFirstRunConfig(
  runtime: Awaited<ReturnType<typeof import("./main").buildApp>>,
  plan: FirstRunOnboardingPlan,
): Promise<void> {
  try {
    if (!plan.rollback.workspaceExisted) {
      // `workspaceExisted` only reflects the snapshot taken before the write.
      // The expected cwd is the concurrency guard: if another process
      // registered a different directory under the same name in the
      // meantime, removeWorkspace refuses instead of deleting their entry.
      // Plans decoded from older payloads carry no cwd and fall back to
      // name-only removal.
      await runtime.configStore.removeWorkspace(plan.workspace, plan.workspaceCwd);
    }
    if (!plan.rollback.agentExisted) {
      await runtime.configStore.removeAgent(plan.agent);
    }
  } catch (error) {
    await runtime.logger.error("onboarding.rollback_failed", "failed to roll back first-run config", {
      alias: plan.alias,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

async function defaultDoctor(options: DoctorRunOptions): Promise<number> {
  const { main } = await import("./doctor/index");
  return await main(options);
}

async function defaultManualOrphanKill() {
  const configPath = resolveConfigPathForCurrentEnv();
  return await killWindowsOrphansWithConfirmation({
    runtimeDir: resolveRuntimeDirFromConfigPath(configPath),
    confirmed: true,
  });
}

async function defaultMcpStdio(
  _args: string[],
  deps: { stderr?: (text: string) => void } = {},
): Promise<number> {
  const stderr = deps.stderr ?? ((text: string) => process.stderr.write(text));
  try {
    await withCliKernel({ schedulerPlugin: false, mcpPlugin: { instanceId: "local" } }, async (kernel) => {
      const readline = await import("node:readline");
      const lines = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
      for await (const line of lines) {
        if (line.trim().length === 0) continue;
        let id: string | number | null = null;
        try {
          const request = JSON.parse(line) as { id?: string | number | null; method?: string; params?: Record<string, unknown> };
          id = request.id ?? null;
          let result: unknown;
          switch (request.method) {
            case "initialize":
              result = {
                protocolVersion: typeof request.params?.protocolVersion === "string" ? request.params.protocolVersion : "2024-11-05",
                capabilities: { tools: {} },
                serverInfo: { name: "xacpx", version: readVersion() },
              };
              break;
            case "tools/list": {
              const { tools } = await kernel.rpc.dispatch("plugin.mcp.list", {}) as {
                tools: Array<{ name: string; description: string; inputSchema?: Record<string, unknown> }>;
              };
              result = { tools: tools.map((tool) => ({ ...tool, inputSchema: tool.inputSchema ?? { type: "object" } })) };
              break;
            }
            case "tools/call": {
              const name = request.params?.name;
              if (typeof name !== "string" || name.length === 0) {
                if (request.id !== undefined) writeJsonRpc({ jsonrpc: "2.0", id, error: { code: -32602, message: "tools/call requires a tool name" } });
                continue;
              }
              const call = await kernel.rpc.dispatch("plugin.mcp.call", {
                name,
                ...(request.params?.arguments !== undefined ? { input: request.params.arguments } : {}),
              }) as { result: unknown };
              result = call.result;
              break;
            }
            case "notifications/initialized":
            case "notifications/cancelled":
              break;
            default:
              if (request.id !== undefined) writeJsonRpc({ jsonrpc: "2.0", id, error: { code: -32601, message: `Method not found: ${request.method ?? ""}` } });
              continue;
          }
          if (request.id !== undefined) writeJsonRpc({ jsonrpc: "2.0", id, result });
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          stderr(`[xacpx:mcp] ${message}\n`);
          writeJsonRpc({ jsonrpc: "2.0", id, error: { code: id === null ? -32700 : -32603, message } });
        }
      }
    });
    return 0;
  } catch (error) {
    stderr(`${error instanceof Error ? error.message : String(error)}\n`);
    return 2;
  }
}

function writeJsonRpc(message: unknown): void {
  process.stdout.write(`${JSON.stringify(message)}\n`);
}

export async function restartDaemonCli(
  controller: CliController,
  print: (line: string) => void,
): Promise<number> {
  const status = await controller.getStatus();
  if (status.state === "indeterminate") {
    if (status.reason !== "missing-pid") {
      print(t().cli.restartIndeterminate);
      print(`PID: ${status.pid}`);
      print(t().cli.restartIndeterminateHint);
      return 1;
    }
    print(t().cli.restarting);
    await controller.stop();
    print(t().cli.stopped);
  } else if (status.state === "running") {
    print(t().cli.restarting);
    await controller.stop();
    print(t().cli.stopped);
  } else {
    print(t().cli.restartNotRunning);
  }

  const started = await controller.start();
  if (started.state === "already-running") {
    print(t().cli.alreadyRunning);
    print(`PID: ${started.pid}`);
    return 0;
  }

  print(t().cli.started);
  print(`PID: ${started.pid}`);
  return 0;
}

async function createChannelCliDeps(input: {
  print: (line: string) => void;
  stderr?: (text: string) => void;
  controller?: CliController;
  isInteractive?: () => boolean;
  promptText?: (message: string) => Promise<string>;
  promptSecret?: (message: string) => Promise<string>;
  overrides?: Partial<ChannelCliDeps>;
}): Promise<ChannelCliDeps> {
  const store = await createCliConfigStore();
  const controller = input.controller ?? createDefaultController();
  const base: ChannelCliDeps = {
    loadConfig: async () => await store.load(),
    saveChannels: async (channels) => {
      await store.replaceChannels(channels);
    },
    print: input.print,
    stderr: input.stderr ?? ((text: string) => process.stderr.write(text)),
    isInteractive: input.isInteractive ?? defaultIsInteractive,
    promptText: input.promptText ?? defaultPromptText,
    promptSecret: input.promptSecret ?? defaultPromptSecret,
    getDaemonStatus: async () => {
      const status = await controller.getStatus();
      if (status.state === "running") return { state: "running" as const, pid: status.pid };
      if (status.state === "indeterminate") return { state: "indeterminate" as const, pid: status.pid, reason: status.reason };
      return { state: "stopped" as const };
    },
    restartDaemon: async () => await restartDaemonCli(controller, input.print),
    clearChannelCredentials: async (channel) => {
      // Reuse the runtime's declared destructive-removal hook so credential
      // cleanup stays owned by each channel/plugin (relay clears its instance
      // credential; weixin clears its login). Plugins are already loaded for the
      // channel CLI path, so the factory resolves.
      const { createMessageChannel } = await import("./channels/create-channel.js");
      await createMessageChannel(channel.type, channel).logout();
    },
    loginChannel: async (channel) => {
      const { createMessageChannel } = await import("./channels/create-channel.js");
      await createMessageChannel(channel.type, channel).login();
    },
    logoutChannel: async (channel) => {
      const { createMessageChannel } = await import("./channels/create-channel.js");
      await createMessageChannel(channel.type, channel).logout();
    },
    retireChannel: async (channel, reason) => {
      const { invokeChannelRetireHook } = await import("./channels/plugin.js");
      await invokeChannelRetireHook({
        channel,
        reason,
        print: input.print,
        getDaemonStatus: async () => {
          const status = await controller.getStatus();
          if (status.state === "running") return { state: "running" as const };
          if (status.state === "indeterminate") return { state: "indeterminate" as const };
          return { state: "stopped" as const };
        },
      });
    },
  };
  return { ...base, ...input.overrides };
}

async function createPluginCliDeps(input: {
  print: (line: string) => void;
  controller?: CliController;
  isInteractive?: () => boolean;
  promptText?: (message: string) => Promise<string>;
  overrides?: Partial<PluginCliDeps>;
}): Promise<PluginCliDeps> {
  const store = await createCliConfigStore();
  const controller = input.controller ?? createDefaultController();
  const base: PluginCliDeps = {
    loadConfig: async () => await store.load(),
    savePlugins: async (plugins) => {
      await store.replacePlugins(plugins);
    },
    print: input.print,
    isInteractive: input.isInteractive ?? defaultIsInteractive,
    promptText: input.promptText ?? defaultPromptText,
    getDaemonStatus: async () => {
      const status = await controller.getStatus();
      if (status.state === "running") return { state: "running" as const, pid: status.pid };
      if (status.state === "indeterminate") return { state: "indeterminate" as const, pid: status.pid, reason: status.reason };
      return { state: "stopped" as const };
    },
    restartDaemon: async () => await restartDaemonCli(controller, input.print),
    pluginDataRoot: join(dirname(resolveConfigPathForCurrentEnv()), "plugin-data"),
  };
  return { ...base, ...input.overrides };
}

async function defaultPromptText(message: string): Promise<string> {
  const readline = await import("node:readline/promises");
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  try {
    return await rl.question(message);
  } finally {
    rl.close();
  }
}

async function defaultPromptSecret(message: string): Promise<string> {
  if (!process.stdin.isTTY || !process.stdout.isTTY || typeof process.stdin.setRawMode !== "function") {
    return await defaultPromptText(message);
  }

  process.stdout.write(message);
  process.stdin.setRawMode(true);
  process.stdin.resume();

  return await new Promise<string>((resolve, reject) => {
    const chunks: string[] = [];
    let inEscape = false;
    const cleanup = () => {
      process.stdin.off("data", onData);
      process.stdin.setRawMode(false);
      process.stdin.pause();
      process.stdout.write("\n");
    };
    const onData = (buffer: Buffer) => {
      const text = buffer.toString("utf8");
      for (const char of text) {
        if (inEscape) {
          if ((char >= "a" && char <= "z") || (char >= "A" && char <= "Z") || char === "~") {
            inEscape = false;
          }
          continue;
        }
        if (char === "\u001b") {
          inEscape = true;
          continue;
        }
        if (char === "\u0003") {
          cleanup();
          reject(new Error("secret input cancelled"));
          return;
        }
        if (char === "\r" || char === "\n") {
          cleanup();
          resolve(chunks.join(""));
          return;
        }
        if (char === "\u007f" || char === "\b") {
          chunks.pop();
          continue;
        }
        chunks.push(char);
      }
    };
    process.stdin.on("data", onData);
  });
}

function createDefaultController(deps: Pick<CliDeps, "isProcessRunning"> = {}): CliController {
  const daemonPaths = resolveDaemonPathsForCurrentConfig();
  const controller = createDaemonController(daemonPaths, {
    processExecPath: process.execPath,
    cliEntryPath: resolveCliEntryPath(),
    cwd: process.cwd(),
    env: { ...process.env, XACPX_LANG: getLocale() },
    ...(deps.isProcessRunning ? { isProcessRunning: deps.isProcessRunning } : {}),
  });
  return {
    getStatus: () => controller.getStatus(),
    stop: () => controller.stop(),
    start: (options) => controller.start({
      ...(options?.firstRunOnboarding ? { firstRunOnboarding: encodeFirstRunOnboarding(options.firstRunOnboarding) } : {}),
      ...(options?.startupWait ? { startupWait: options.startupWait } : {}),
    }),
  };
}

function encodeFirstRunOnboarding(plan: FirstRunOnboardingPlan): string {
  return Buffer.from(JSON.stringify(plan), "utf8").toString("base64url");
}

function decodeFirstRunOnboarding(raw: string | undefined): FirstRunOnboardingPlan | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(Buffer.from(raw, "base64url").toString("utf8")) as Partial<FirstRunOnboardingPlan>;
    if (typeof parsed.alias === "string" && typeof parsed.agent === "string" && typeof parsed.workspace === "string") {
      const rollback = typeof parsed.rollback === "object" && parsed.rollback !== null
        ? parsed.rollback as Partial<FirstRunOnboardingPlan["rollback"]>
        : {};
      return {
        alias: parsed.alias,
        agent: parsed.agent,
        workspace: parsed.workspace,
        // Older payloads predate workspaceCwd; omitting it keeps rollback on
        // the legacy name-only removal path instead of failing to decode.
        ...(typeof parsed.workspaceCwd === "string" ? { workspaceCwd: parsed.workspaceCwd } : {}),
        rollback: {
          workspaceExisted: rollback.workspaceExisted === true,
          agentExisted: rollback.agentExisted === true,
        },
      };
    }
  } catch {}
  return null;
}

function requireHome(): string {
  const home = process.env.HOME ?? homedir();
  if (!home) {
    throw new Error("Unable to resolve the current user home directory");
  }
  return home;
}

function defaultIsInteractive(): boolean {
  return Boolean(process.stdin.isTTY && process.stdout.isTTY);
}

function describeFriendlyError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function printLocalWebAccess(channel: Parameters<typeof localWebAddress>[0], print: (line: string) => void): void {
  const { url, tokenRequired } = localWebAddress(channel);
  print(t().cli.localWebReady(url, tokenRequired));
}

async function printEffectiveLocalWeb(print: (line: string) => void): Promise<void> {
  try {
    const config = await loadConfig(resolveConfigPathForCurrentEnv());
    const web = resolveLocalWebChannel(config);
    if (web) printLocalWebAccess(web.channel, print);
  } catch {
    // A broken/missing config is reported by start/status itself; never let
    // the convenience URL turn a successful daemon command into a failure.
  }
}

function printDaemonLogHints(print: (line: string) => void): void {
  const paths = safeDaemonLogPaths();
  if (!paths) return;
  print(t().cli.checkAppLog(paths.appLog));
  print(t().cli.checkStderrLog(paths.stderrLog));
}

function safeDaemonLogPaths(): { appLog: string; stderrLog: string } | null {
  try {
    const configPath = resolveConfigPathForCurrentEnv();
    const paths = resolveDaemonPathsForCurrentConfig();
    return {
      appLog: join(dirname(configPath), "runtime", "app.log"),
      stderrLog: paths.stderrLog,
    };
  } catch {
    return null;
  }
}

function resolveCliEntryPath(): string {
  if (process.argv[1]) {
    return process.argv[1];
  }

  return fileURLToPath(import.meta.url);
}

function parseDoctorArgs(args: string[]): { ok: true; options: DoctorRunOptions } | { ok: false } {
  const options: DoctorRunOptions = {};

  for (let index = 0; index < args.length; index++) {
    const arg = args[index];
    switch (arg) {
      case "--verbose":
        options.verbose = true;
        break;
      case "--smoke":
        options.smoke = true;
        break;
      case "--fix":
        options.fix = true;
        break;
      case "--agent": {
        const value = args[index + 1];
        if (!value || value.startsWith("--")) {
          return { ok: false };
        }
        options.agent = value;
        index++;
        break;
      }
      case "--workspace": {
        const value = args[index + 1];
        if (!value || value.startsWith("--")) {
          return { ok: false };
        }
        options.workspace = value;
        index++;
        break;
      }
      default:
        return { ok: false };
    }
  }

  return { ok: true, options };
}

if (import.meta.main) {
  // One-time ~/.weacpx → ~/.xacpx state-directory migration (weacpx→xacpx
  // rename). Runs only in the real CLI process — before runCli resolves any
  // state paths — and is idempotent. Skipped for pure-info commands.
  const entryCommand = process.argv[2];
  if (entryCommand !== undefined && !INFO_ONLY_COMMANDS.has(entryCommand)) {
    migrateCoreHome(requireHome());
  }
  process.exitCode = await runCli(process.argv.slice(2));
}
