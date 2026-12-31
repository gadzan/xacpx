import { mkdirSync } from "node:fs";
import { homedir, hostname } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";

import { RpcError, type ChannelStatusSnapshot, type ChannelVerifyResult, type ChannelSaveCredentialsResult, type ChannelSetEnabledResult, type RuntimeStatus, type TeamRemoteHost as TeamRemoteHostContract } from "@ganglion/xacpx-relay-protocol";

import type { AppConfig } from "../config/types";
import { listAgentCatalog } from "../config/agent-catalog";
import type { ConfigStore } from "../config/config-store";
import { createAcpxAgentRegistryLoader } from "../transport/agent-registry";
import type { AgentCapabilityProbeRequest, AgentCapabilityProbeResult, AgentCommand } from "../transport/types";
import { createAgentCapabilityProbe } from "./agent-capability-probe";
import { cachedAgentCommands, loadAgentCommandCache, rememberAgentCommands } from "./agent-command-cache";
import { kernelExtensionsPlugin } from "./extensions";
import type { EngineSessionInput } from "../bridge/engine/runtime-engine-contract";
import type { DesktopHost } from "./plugins/desktop-plugin";
import type { SettingsStore } from "./plugins/settings-plugin";
import type { RuntimeServiceOptions } from "./runtime-service";
import { AutoUpdateService, autoUpdateResultFilePath, type AutoUpdateServiceDeps } from "../updater/auto-update-service.js";
import { Context, type XacpxKernel } from "./context";
import { createXacpxKernel } from "./index";
import { installBuiltinBlocks, officialCapabilityBlockDefinitions } from "./plugins/index";
import {
  BUILTIN_PLUGIN_STATE_FILE,
  loadBuiltinPluginStateSnapshot,
  officialBotPluginDefinitions,
  persistBuiltinPluginEnabled,
} from "./plugins/bot-lego/index";
import { officialCapabilityPluginDefinitions } from "./plugins/capabilities/index";
import { officialWave3PluginDefinitions } from "./plugins/wave3/index";
import type { TopicAutoTitleOptions } from "./plugins/wave3/topic-auto-title";
import { officialWave4PluginDefinitions } from "./plugins/wave4/index";
import { officialWave17PluginDefinitions } from "./plugins/wave17/index";
import { officialRunReceiptsPluginDefinitions } from "./plugins/run-receipts/index";
import { officialWave19AgentNetPluginDefinitions } from "./plugins/wave19-agent-net/index";
import { officialWave19RemoteControlPluginDefinitions } from "./plugins/wave19-remote-control/index";
import { officialWave20SeamlessSwitchPluginDefinitions } from "./plugins/wave20-seamless-switch/index";
import { officialWave21AgentLifecyclePluginDefinitions } from "./plugins/wave21-agent-lifecycle/index";
import { officialWave27DesktopStreamPluginDefinitions } from "./plugins/wave27-desktop-stream/index";
import { OFFICIAL_PLUGIN_IDS } from "./plugins/official-ids";
import {
  OFFICIAL_DEFAULT_DISABLED_PLUGINS,
  buildOfficialPluginDefinitions,
  officialDefaultEnableOrder,
  officialWorkbenchPreset,
  type OfficialPluginFamilies,
  resolveOfficialPluginSelection,
  type OfficialPluginsSelection,
} from "./presets.js";
import { McpPlugin } from "./plugins/mcp-plugin";
import { channelStatusPlugin, type ChannelVerifyRequestInput } from "./plugins/channel-status-plugin";
import { autoReviewPlugin, type AutoReviewProbeFn } from "./plugins/auto-review-plugin";
import { AUTO_REVIEW_DIRECT_SETTINGS_KEY, toDirectAutoReviewConfig } from "./plugins/auto-review-settings";
import { AcpAutoReviewer } from "../bridge/engine/runtime/auto-review-acp-reviewer";
import { probeDirect } from "../bridge/engine/runtime/auto-review-direct";
import { probeUtilityText, type UtilityTextConfig, type UtilityTextDeps } from "../bridge/engine/runtime/utility-text";
import type { AcpReviewerPort } from "../bridge/engine/runtime/auto-review-router";
import {
  officialPromptPredictionPluginDefinitions,
  readPredictionThreadFromDb,
  type PromptPredictionProbeFn,
} from "./plugins/prompt-prediction/index";
import {
  officialClaudePluginsPluginDefinitions,
  type ClaudePluginsScanLocalFn,
} from "./plugins/claude-plugins/index";
import type { ClaudePluginRunCommand, ClaudePluginStore } from "../claude-plugins/index.js";
import { pluginMarket, type PluginMarketApi, type PluginMarketPluginOptions } from "./plugins/market-plugin";
import { webShellPlugin, type WebShellPluginOptions } from "./plugins/web-shell-plugin";
import type { WebShellService } from "../web-shell/web-shell.js";
import { officialSchedulerPluginDefinition, SCHEDULER_PLUGIN_ID, type SchedulerPluginOptions } from "./plugins/scheduler-plugin";
import type { DbService } from "../threads/db";
import type { KernelPluginDefinition } from "./plugin-host";
import { ensureLegacyPluginDataCopied } from "./plugin-storage";
import { DbPlugin } from "../threads/plugin/db-plugin";
import { ThreadsPlugin, type ThreadsPluginConfig } from "../threads/plugin/threads-plugin";
import {
  createTeamRemoteBinding,
  createTeamRemoteHostProxy,
  officialTeamPluginDefinitions,
  type TeamPluginHolders,
} from "./team/plugin-team";
import { CommandsPlugin, type CommandsPluginOptions } from "./commands-plugin";
import {
  ChannelBridge,
  type BridgeRuntime,
  type ChannelBridgeChannel,
  type ChannelBridgeOptions,
} from "./channel-bridge";
import { createDesktopPort } from "./ports/desktop-port";
import { createRemotePort, type RemotePortHost } from "./ports/remote-port";
import { RemoteExecutionRouter } from "../remote-agent/remote-execution-router";
import { createKernelRpcGateway, type KernelRpcGateway } from "./ports/rpc-gateway";
import { createSettingsStore } from "./ports/settings-port";
import { createTerminalPort, type TerminalPort, type TerminalPortInput } from "./ports/terminal-port";
import { createWorkspacePort, type WorkspacePort, type WorkspaceSeed } from "./ports/workspace-port";
import type { WorkspaceRecord } from "./plugins/workspaces-plugin";
import { KernelSessionResourceCatalog } from "./session-resource-catalog";
import type { SessionResourceCatalog } from "../channels/types";

export interface BootXacpxKernelOptions {
  instanceId?: string;
  stateDir?: string;
  /** Defaults to `<stateDir>/xacpx.sqlite`; tests pass `:memory:`. */
  dbPath?: string;
  runtime?: RuntimeServiceOptions;
  /** Test/host seam for cold model discovery; production uses the native ACP inspector. */
  capabilityProbe?: (input: AgentCapabilityProbeRequest) => Promise<AgentCapabilityProbeResult>;
  config?: AppConfig;
  configStore?: ConfigStore;
  workspaces?: readonly WorkspaceSeed[];
  terminal?: Omit<TerminalPortInput, "localInstanceId">;
  desktop?: { host?: DesktopHost };
  remote?: RemotePortHost;
  settings?: SettingsStore;
  plugins?: readonly KernelPluginDefinition[];
  /**
   * Which official plugins to register/enable. Omitted (or "official") boots
   * the full official preset — today's behavior. "minimal" / false boots the
   * microkernel alone (E0 empty shell); a list registers exactly those ids.
   * Scheduler keeps its lazy mount when selected. 100% backward compatible.
   */
  officialPlugins?: OfficialPluginsSelection;
  channels?: readonly ChannelBridgeChannel[];
  channelRuntimes?: readonly BridgeRuntime[];
  channelBridge?: Partial<Pick<ChannelBridgeOptions, "agent" | "driver" | "logger" | "turnTimeoutMs" | "maxTextChars">>;
  scheduler?: ThreadsPluginConfig["scheduler"];
  /** Mounted by default; pass false to leave scheduling to the host. */
  schedulerPlugin?: false | SchedulerPluginOptions;
  /** Mounted by default; pass false to leave the MCP tool registry to the host. */
  mcpPlugin?: false | { instanceId?: string };
  /** Agent Net runtime hooks; defaults wire live instance discovery and safe diagnostics. */
  agentNet?: {
    listInstances?: (includeOffline: boolean) => Promise<import("@ganglion/xacpx-relay-protocol").RuntimeStatus[]> | import("@ganglion/xacpx-relay-protocol").RuntimeStatus[];
    probe?: import("./plugins/wave19-agent-net/agent-net-plugin.js").AgentNetProber;
    dispatcher?: import("./plugins/wave19-agent-net/agent-net-plugin.js").AgentNetDispatcher;
    allowedActions?: readonly string[];
    isActionAllowed?: (action: string, targetInstanceId: string) => boolean;
    capabilities?: readonly string[];
  };
  /** Agent Lifecycle runtime seams: injectable npm lookup + detector overrides for tests. */
  agentLifecycle?: {
    fetchLatestVersion?: import("./plugins/wave21-agent-lifecycle/ids.js").NpmLatestFetcher;
    probe?: import("./plugins/wave21-agent-lifecycle/detector.js").ProbeOptions;
    runCommand?: (command: readonly string[]) => Promise<{ output: string; error?: string }>;
  };
  /** Encoded desktop stream seams: capture/encoder overrides for tests and embeds. */
  desktopStream?: {
    platform?: NodeJS.Platform;
    env?: NodeJS.ProcessEnv;
    probeEncoder?: import("./plugins/wave27-desktop-stream/capture.js").EncoderProbe;
    startCapture?: import("./plugins/wave27-desktop-stream/capture.js").StartCapture;
    captureStill?: import("./plugins/wave27-desktop-stream/capture.js").StillCapture;
    requireLease?: boolean;
    now?: () => number;
  };
  /**
   * Mounted by default; registry and local plugins live under `<stateDir>/plugins`.
   * Passed through to the market plugin as given, so the host (main.ts) can hand
   * it `registeredChannelTypes` — the same registered/built-in channel sample
   * `plugin.channel_status.list` uses, keeping both "installed" answers identical.
   */
  marketPlugin?: false | PluginMarketPluginOptions;
  /**
   * IM-008 B1: host-supplied live channel-status snapshot. When present,
   * bootstrap mounts the read-only `plugin.channel_status.list` RPC bound to
   * this instance; omitted = no channel-status RPC (tests/isolated boots).
   */
  channelStatus?: () => ChannelStatusSnapshot | Promise<ChannelStatusSnapshot>;
  /**
   * IM-018 B2: host-supplied explicit auth-verification service, bound to
   * this instance. When present alongside `channelStatus`, bootstrap also
   * registers `plugin.channel_status.verify` (plugin namespace, never a
   * CORE_RPC); omitted = no verify RPC, even if `channelStatus` is set.
   */
  channelVerify?: (
    request: ChannelVerifyRequestInput,
    opts: { signal?: AbortSignal },
  ) => Promise<ChannelVerifyResult>;
  /**
   * IM-018 follow-up: explicit cancellation for in-flight verifies on this
   * instance (same host binding as `channelVerify`). Passed through only
   * alongside `channelVerify`; omitted = no `plugin.channel_status.cancel`
   * is registered at all (capability-shaped registration, never inert).
   */
  channelCancelVerify?: (request: {
    type: string;
    accountId?: string;
    operationId: string;
  }) => boolean | Promise<boolean>;
  /**
   * IM-043: host-supplied sparse credential save, bound to this instance.
   * When present alongside `channelStatus`, bootstrap also registers
   * `plugin.channel_status.save_credentials` (plugin namespace, never a
   * CORE_RPC); omitted = no save RPC is registered at all
   * (capability-shaped registration, same rule as verify/cancel).
   */
  channelSaveCredentials?: (request: {
    type: string;
    accountId?: string;
    credentials: Record<string, string | null>;
  }) => Promise<ChannelSaveCredentialsResult>;
  /**
   * IM-051: host-supplied channel/account enable-disable switch, bound to
   * this instance. When present alongside `channelStatus`, bootstrap also
   * registers `plugin.channel_status.set_enabled` (plugin namespace, never
   * a CORE_RPC); omitted = no set_enabled RPC is registered at all
   * (capability-shaped registration, same rule as verify/save).
   */
  channelSetEnabled?: (request: {
    type: string;
    enabled: boolean;
    accountId?: string;
  }) => Promise<ChannelSetEnabledResult>;
  /**
   * AUTO-013 R2: host-supplied Tier-2 auto-review probe capability, bound to
   * this instance. Only when truthy does bootstrap register
   * `plugin.auto_review.probe` (plugin namespace, never a CORE_RPC), so an
   * isolated `bootXacpxKernel()` keeps the official 220 RPC snapshot exact
   * (AUTO-001 §6.1; capability-shaped registration like IM-043/IM-051).
   * `true` uses the built-in direct-HTTP probe; a function is the host's
   * own wire probe. Omitted/false = no probe RPC is registered at all.
   * The engine's Tier-2 delegate (`setAutoReviewHost`) is wired regardless.
   */
  autoReviewProbe?: boolean | AutoReviewProbeFn;
  /**
   * PRED-004: host-supplied prompt-prediction probe capability, bound to
   * this instance. Only when truthy does the prediction domain register
   * `plugin.prompt_prediction.probe` (plugin namespace, never a
   * CORE_RPC), so an isolated `bootXacpxKernel()` without the capability
   * keeps the official 220 RPC snapshot exact (AUTO-013 R2 precedent).
   * `true` uses the built-in utility-text probe; a function is the
   * host's own wire probe. The three generation RPCs register with the
   * domain plugin regardless.
   */
  promptPredictionProbe?: boolean | PromptPredictionProbeFn;
  /** PRED-004 host seams for the prediction domain. */
  promptPrediction?: {
    acpReviewer?: AcpReviewerPort;
    deps?: UtilityTextDeps;
    retryDelayMs?: number;
    breakerThreshold?: number;
    breakerWindowMs?: number;
  };
  /** CP-012 host/test seams for the 13th official domain (`plugin-claude-plugins`). */
  claudePlugins?: {
    store?: ClaudePluginStore;
    /** User home for `local_claude.scan` (defaults to the OS home). */
    homeDir?: string;
    /** Explicit ~/.claude override for read-only local scans. */
    claudeConfigDir?: string;
    runCommand?: ClaudePluginRunCommand;
    now?: () => Date;
    scanLocalClaudeConfig?: ClaudePluginsScanLocalFn;
    scanLocalClaudePlugins?: ClaudePluginsScanLocalFn;
    publish?: (event: unknown) => void;
  };
  /** TOPIC-004 host/test seams for bot topic auto-title. */
  topicAutoTitle?: TopicAutoTitleOptions;
  /** Wave 29 idle auto-update seams; pass false to disable the poll loop + RPC. */
  autoUpdate?: false | true | {
    applyUpdate?: AutoUpdateServiceDeps["applyUpdate"];
    fetchLatestVersion?: AutoUpdateServiceDeps["fetchLatestVersion"];
    versionCheckIntervalMs?: AutoUpdateServiceDeps["versionCheckIntervalMs"];
    classifyInput?: AutoUpdateServiceDeps["classifyInput"];
    intervalMs?: number;
  };
  /** Mounted by default; custom shells live under `<stateDir>/web`. */
  webShellPlugin?: false | WebShellPluginOptions;
  /** Host-owned test provider and optional task verifier for run receipts. */
  runReceipts?: {
    provider?: import("./plugins/run-receipts/ids.js").RunReceiptTestProvider;
    verifyTask?: import("./plugins/run-receipts/ids.js").RunReceiptTaskVerifier;
    stepKey?: string;
  };
  /** Defaults to true for durable databases; pass true to persist a memory database too. */
  persistBuiltinPlugins?: boolean;
  /** A-side Relay transport used for explicit non-local execution targets. */
  getRemoteTransport?: () => import("../remote-agent/remote-agent-contract").RemoteSessionTransport | undefined;
  /** Optional override for teamRemote config (tests); defaults to config.teamRemote. */
  teamRemote?: { enabled?: boolean; linkTtlDays?: number };
}

export interface BootedXacpxKernel extends XacpxKernel {
  readonly rpcGateway: KernelRpcGateway;
  readonly channels: ChannelBridge;
  readonly workspace: WorkspacePort;
  readonly terminal: TerminalPort;
  readonly sessionResources: SessionResourceCatalog;
  readonly market?: PluginMarketApi;
  readonly webShell?: WebShellService;
  readonly getInstanceId: () => string;
  /** Re-targets the local blocks after relay pairing, without a daemon restart. */
  readonly setInstanceId: (instanceId: string) => Promise<void>;
  /** B-side remote team host (client of the authenticated RelayChannel bridge).
   *  A stable delegating proxy: forwards to plugin-team-remote's host while
   *  that plugin is enabled, fails closed when it is not. */
  readonly teamRemoteHost: TeamRemoteHostContract;
  /** A-side remote team transport bound by the authenticated relay channel. */
  readonly setTeamRemoteTransport: (transport: import("@ganglion/xacpx-relay-protocol").TeamRemoteTransport) => void;
}

/** Move threads created before pairing off the legacy `local` identity. */
function alignLegacyLocalThreads(db: DbService, instanceId: string): void {
  if (instanceId === "local") return;
  db.transaction((session) => {
    const rows = session.all<{
      id: string;
      policy_json: string;
      switch_target_json: string | null;
    }>("SELECT id, policy_json, switch_target_json FROM threads");
    for (const row of rows) {
      let policy: Record<string, unknown>;
      try {
        policy = JSON.parse(row.policy_json) as Record<string, unknown>;
      } catch {
        continue;
      }
      let changed = false;
      if (policy.instanceId === "local") {
        policy.instanceId = instanceId;
        changed = true;
      }
      let switchTarget = row.switch_target_json;
      if (switchTarget) {
        try {
          const target = JSON.parse(switchTarget) as Record<string, unknown>;
          if (target.executionInstanceId === "local") {
            target.executionInstanceId = instanceId;
            switchTarget = JSON.stringify(target);
            changed = true;
          }
        } catch {
          // Keep an unreadable switch target untouched; the thread itself is still usable.
        }
      }
      if (changed) {
        session.run(
          "UPDATE threads SET policy_json = ?, switch_target_json = ? WHERE id = ?",
          [JSON.stringify(policy), switchTarget, row.id],
        );
      }
    }
    session.run("UPDATE threads SET execution_instance_id = ? WHERE execution_instance_id = 'local'", [instanceId]);
    session.run("UPDATE workspaces SET execution_instance_id = ? WHERE execution_instance_id = 'local'", [instanceId]);
    const columns = session.all<{ name: string }>("PRAGMA table_info(threads)");
    if (columns.some((column) => column.name === "owner_instance_id")) {
      session.run("UPDATE threads SET owner_instance_id = ? WHERE owner_instance_id = 'local'", [instanceId]);
    }
    // Wave 2B: the team_members/team_dispatches alignment moved into
    // plugin-team (its own SQLite file); bootstrap only aligns core rows.
  }, "immediate");
}

interface WorkspaceRow {
  id: string;
  name: string;
  path: string;
  kind: string;
  execution_instance_id: string | null;
  created_at: string;
  updated_at: string;
}

interface ManagedWorkspaceRef {
  id?: string;
  name?: string;
  path?: string;
}

function managedBotWorkspaceRoot(stateDir: string): string {
  return join(stateDir, "plugin-data", "plugin-bots", "workspaces");
}

function inside(root: string, path: string): boolean {
  const rel = relative(resolve(root), resolve(path));
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

function isLegacyBotWorkspace(stateDir: string, path: string, name: string): boolean {
  const legacyRoot = join(stateDir, "plugins", "plugin-bot-lifecycle", "workspaces");
  const isBotName = name.startsWith("bot-") || basename(resolve(path)).startsWith("bot-");
  return isBotName && inside(legacyRoot, path);
}

function samePath(left: string, right: string): boolean {
  const a = resolve(left);
  const b = resolve(right);
  return process.platform === "win32" || process.platform === "darwin" ? a.toLowerCase() === b.toLowerCase() : a === b;
}

function objectValue(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

function managedWorkspaceRefs(db: DbService): ManagedWorkspaceRef[] {
  return db.transaction((session) => session.all<{ policy_json: string }>(
    "SELECT policy_json FROM threads WHERE kind = 'direct'",
  ), "deferred").flatMap((row) => {
    let policy: Record<string, unknown> = {};
    try { policy = objectValue(JSON.parse(row.policy_json)); } catch { return []; }
    const botWorkspace = objectValue(objectValue(policy.settings).botWorkspace);
    if (botWorkspace.managed !== true) return [];
    return [{
      ...(typeof botWorkspace.workspaceId === "string" ? { id: botWorkspace.workspaceId } : {}),
      ...(typeof botWorkspace.name === "string" ? { name: botWorkspace.name } : {}),
      ...(typeof botWorkspace.path === "string" ? { path: botWorkspace.path } : {}),
    }];
  });
}

function matchesManagedRef(row: { id: string; name: string; path: string }, ref: ManagedWorkspaceRef): boolean {
  if (ref.path !== undefined) {
    // When a managed marker records a path, only match rows pointing at that same directory so
    // an unrelated public workspace sharing an id/name can never be reclassified as dedicated.
    return samePath(ref.path, row.path);
  }
  return ref.id === row.id || ref.id === row.name || ref.name === row.name;
}

function dedicatedWorkspaceRecords(db: DbService, stateDir: string): WorkspaceRecord[] {
  const root = managedBotWorkspaceRoot(stateDir);
  const refs = managedWorkspaceRefs(db);
  return db.transaction((session) => {
    const rows = session.all<WorkspaceRow>("SELECT * FROM workspaces");
    const records: WorkspaceRecord[] = rows
      .filter((row) => row.kind === "dedicated"
        || inside(root, row.path)
        || isLegacyBotWorkspace(stateDir, row.path, row.name)
        || refs.some((ref) => matchesManagedRef(row, ref)))
      .map((row) => ({
        id: row.id,
        name: row.name,
        cwd: row.path,
        kind: "dedicated" as const,
        ...(row.execution_instance_id ? { instanceId: row.execution_instance_id } : {}),
        createdAt: row.created_at,
        updatedAt: row.updated_at,
      }));
    const knownIds = new Set(rows.flatMap((row) => [row.id, row.name]));
    for (const ref of refs) {
      if (!ref.id || !ref.path) continue;
      if (records.some((record) => samePath(record.cwd, ref.path!))) continue;
      // If an existing public workspace already owns this id/name at a different path, keep it
      // untouched instead of hijacking its identity for a stale managed marker.
      if (knownIds.has(ref.id) || (ref.name && knownIds.has(ref.name))) continue;
      records.push({ id: ref.id, name: ref.name ?? ref.id, cwd: ref.path, kind: "dedicated", createdAt: "", updatedAt: "" });
      knownIds.add(ref.id);
      if (ref.name) knownIds.add(ref.name);
    }
    return records;
  }, "deferred");
}

function workspaceSeedIsDedicated(seed: WorkspaceSeed, records: readonly WorkspaceRecord[]): boolean {
  return records.some((record) => samePath(record.cwd, seed.cwd));
}

function workspaceSeeds(
  options: BootXacpxKernelOptions,
  config: AppConfig | undefined,
  dedicated: readonly WorkspaceRecord[],
): WorkspaceSeed[] {
  const fromConfig = Object.entries(config?.workspaces ?? {}).map(([name, workspace]) => ({
    name,
    cwd: workspace.cwd,
    ...(workspace.description ? { description: workspace.description } : {}),
  }));
  const seeds = [...(options.workspaces ?? fromConfig)].filter((seed) => !workspaceSeedIsDedicated(seed, dedicated));
  if (seeds.length === 0) seeds.push({ name: "default", cwd: process.cwd() });
  return seeds;
}

/** Move every Bot-private workspace out of config and the public catalog without touching its files. */
async function isolateDedicatedWorkspaces(input: {
  db: DbService;
  stateDir: string;
  instanceId: string;
  config: AppConfig | undefined;
  configStore: ConfigStore | undefined;
  seeds: readonly WorkspaceSeed[];
}): Promise<WorkspaceRecord[]> {
  const root = managedBotWorkspaceRoot(input.stateDir);
  const refs = managedWorkspaceRefs(input.db);
  const desired = new Map<string, WorkspaceSeed>();
  const configEntries = Object.entries(input.config?.workspaces ?? {});
  const candidates: Array<WorkspaceSeed & { dedicated: boolean; fromConfig: boolean }> = [
    ...configEntries.map(([name, workspace]) => ({
      name,
      cwd: workspace.cwd,
      ...(workspace.description ? { description: workspace.description } : {}),
      dedicated: workspace.dedicated === true || inside(root, workspace.cwd)
        || isLegacyBotWorkspace(input.stateDir, workspace.cwd, name)
        || refs.some((ref) => matchesManagedRef({ id: name, name, path: workspace.cwd }, ref)),
      fromConfig: true,
    })),
    ...input.seeds.map((seed) => ({
      ...seed,
      dedicated: inside(root, seed.cwd)
        || isLegacyBotWorkspace(input.stateDir, seed.cwd, seed.name)
        || refs.some((ref) => matchesManagedRef({ id: seed.name, name: seed.name, path: seed.cwd }, ref)),
      fromConfig: false,
    })),
  ];
  for (const candidate of candidates) {
    if (candidate.dedicated) desired.set(candidate.name, candidate);
  }
  for (const record of dedicatedWorkspaceRecords(input.db, input.stateDir)) {
    if (record.id) desired.set(record.id, { name: record.name, cwd: record.cwd });
  }

  input.db.transaction((session) => {
    const timestamp = new Date().toISOString();
    for (const seed of desired.values()) {
      const rows = session.all<WorkspaceRow>("SELECT * FROM workspaces WHERE id = ? OR name = ?", [seed.name, seed.name]);
      const conflicting = rows.find((row) => !samePath(row.path, seed.cwd));
      if (conflicting) {
        // Preserve the existing public workspace row rather than aborting daemon startup or
        // hijacking a user's project directory because of a stale name collision.
        console.warn(`[xacpx] skipping dedicated workspace migration for "${seed.name}": existing workspace "${conflicting.id}" points to a different path`);
        continue;
      }
      const existing = rows[0];
      if (existing) {
        session.run(
          "UPDATE workspaces SET name = ?, path = ?, kind = 'dedicated', execution_instance_id = ?, updated_at = ? WHERE id = ?",
          [seed.name, seed.cwd, input.instanceId, timestamp, existing.id],
        );
      } else {
        session.run(
          `INSERT INTO workspaces (id, name, path, kind, execution_instance_id, created_at, updated_at)
           VALUES (?, ?, ?, 'dedicated', ?, ?, ?)`,
          [seed.name, seed.name, seed.cwd, input.instanceId, timestamp, timestamp],
        );
      }
    }
  }, "immediate");

  const records = dedicatedWorkspaceRecords(input.db, input.stateDir);
  for (const [name, workspace] of configEntries) {
    const collision = records.find((record) => record.id === name || record.name === name);
    if (collision && !samePath(collision.cwd, workspace.cwd)) {
      console.warn(`[xacpx] workspace "${name}" in config.json shares a name with dedicated workspace "${collision.id}" at a different path; keeping public config entry intact`);
    }
  }
  const privateConfigNames = configEntries
    .filter(([name, workspace]) => workspaceSeedIsDedicated({ name, cwd: workspace.cwd }, records)
      || workspace.dedicated === true
      || inside(root, workspace.cwd))
    .map(([name]) => name);
  if (input.configStore) {
    for (const name of privateConfigNames) await input.configStore.removeWorkspace(name);
  }
  return records;
}

/**
 * One call assembles the whole Cordis kernel: storage, threads, the 44 core
 * RPCs, the seven built-in blocks, the five official Bot Lego blocks, scheduler
 * and MCP blocks, third-party plugins, channels, and the gateway consumed by
 * channel-web / channel-relay.
 */
/** Wave 4A legacy fragment data -> domain directory copies (ARCH-005 section 2). */
const LEGACY_PLUGIN_DATA_SOURCES: Readonly<Record<string, readonly string[]>> = {
  "plugin-team": ["plugin-collab-bus/collab.sqlite"],
  "plugin-agent-net": ["plugin-seamless-switch/seamless-switch.sqlite"],
  "plugin-files": ["plugin-attachments"],
  "plugin-workspaces": ["plugin-worktree/worktrees"],
  "plugin-usage": ["plugin-run-receipts/receipts.sqlite"],
  "plugin-bots": [
    "plugin-memory",
    "official-bot-capabilities/bot-caps.sqlite",
    "plugin-bot-lifecycle/workspaces",
    "plugin-agent-lifecycle/agent-lifecycle.sqlite",
  ],
};

export async function bootXacpxKernel(options: BootXacpxKernelOptions = {}): Promise<BootedXacpxKernel> {
  let currentInstanceId = options.instanceId ?? "local";
  const config = options.config ?? (options.configStore ? await options.configStore.load() : undefined);
  const stateDir = options.stateDir ?? join(homedir(), ".xacpx");
  const dbPath = options.dbPath ?? join(stateDir, "xacpx.sqlite");
  if (dbPath !== ":memory:") mkdirSync(dirname(dbPath), { recursive: true });
  const pluginHome = options.marketPlugin === false
    ? join(stateDir, "plugins")
    : options.marketPlugin?.pluginHome ?? join(stateDir, "plugins");
  const builtinPluginStatePath = join(pluginHome, BUILTIN_PLUGIN_STATE_FILE);
  const persistBuiltinPlugins = options.persistBuiltinPlugins ?? dbPath !== ":memory:";
  const builtinPluginState = persistBuiltinPlugins
    ? await loadBuiltinPluginStateSnapshot(builtinPluginStatePath)
    : { disabled: new Set<string>(), inheritedDisabled: new Set<string>(), legacyDisabled: new Set<string>() };
  const disabledOfficialPlugins = builtinPluginState.disabled;
  await loadAgentCommandCache(join(stateDir, "runtime", "agent-commands.json"));

  let gateway: KernelRpcGateway | undefined;
  let channels: ChannelBridge | undefined;
  let workspace: WorkspacePort | undefined;
  let terminal: TerminalPort | undefined;
  let sessionResources: KernelSessionResourceCatalog | undefined;
  let market: PluginMarketApi | undefined;
  let marketOptions: PluginMarketPluginOptions | undefined;
  let mcpService: McpPlugin | undefined;
  let webShell: WebShellService | undefined;
  let webShellOptions: WebShellPluginOptions | undefined;
  let applyInstanceId: ((instanceId: string) => void) | undefined;
  let alignLegacyThreads: ((instanceId: string) => void) | undefined;
  let autoUpdateService: AutoUpdateService | undefined;
  // Wave 2B: team service/host are first-class plugins (stage 2 below).
  // Bootstrap only owns the cross-plugin holders, the pending-transport
  // binding, and the stable channel-facing host proxy.
  const teamHolders: TeamPluginHolders = {};
  const teamBinding = createTeamRemoteBinding();
  const teamRemoteHostProxy = createTeamRemoteHostProxy(teamHolders);
  const teamRemoteEnabled = (options.teamRemote?.enabled ?? config?.teamRemote?.enabled) === true;
  const teamRemoteLinkTtlDays = options.teamRemote?.linkTtlDays ?? config?.teamRemote?.linkTtlDays;

  const kernel = await createXacpxKernel({
    runtime: {
      ...(options.runtime ?? {}),
      onAgentCommands: options.runtime?.onAgentCommands ?? ((input: EngineSessionInput, commands: AgentCommand[]) => {
        rememberAgentCommands(currentInstanceId, input.agent, input.cwd, commands);
      }),
    },
    storage: { rootDir: join(stateDir, "plugin-data"), ephemeral: dbPath === ":memory:" },
    setup: async (ctx: Context) => {
      await ctx.plugin(DbPlugin, { path: dbPath });
      await ctx.plugin(ThreadsPlugin, {
        instanceId: currentInstanceId,
        getInstanceId: () => currentInstanceId,
        ...(config ? { config } : {}),
        runtimeRoot: stateDir,
        dedicatedWorkspaceRoot: managedBotWorkspaceRoot(stateDir),
        ...(options.scheduler !== undefined ? { scheduler: options.scheduler } : {}),
        ...(options.getRemoteTransport ? { getRemoteTransport: options.getRemoteTransport } : {}),
      });
      await ctx.plugin(kernelExtensionsPlugin, {});
      const schedulerOptions: SchedulerPluginOptions | undefined = options.schedulerPlugin === false
        ? undefined
        : {
            ...(options.schedulerPlugin ?? {}),
            getInstanceId: () => currentInstanceId,
          };
      // PRED-004: the settings store is created below (after the families
      // literal); the prediction domain captures this forwarding holder
      // and reads through it once the real store exists.
      const predictionSettingsRef: { current?: SettingsStore } = {};
      const predictionSettingsStore: SettingsStore = {
        get: (scope, instanceId, key) => predictionSettingsRef.current!.get(scope, instanceId, key),
        update: (scope, instanceId, key, value, expectedRevision) =>
          predictionSettingsRef.current!.update(scope, instanceId, key, value, expectedRevision),
      };
      const officialFamilies: OfficialPluginFamilies = {
        ...(schedulerOptions ? { scheduler: [officialSchedulerPluginDefinition(schedulerOptions)] } : {}),
        bot: officialBotPluginDefinitions({ getInstanceId: () => currentInstanceId }),
        capabilities: officialCapabilityPluginDefinitions({
          getInstanceId: () => currentInstanceId,
          ...(config ? { config } : {}),
          runtimeRoot: stateDir,
        }),
        wave3: officialWave3PluginDefinitions({
          getInstanceId: () => currentInstanceId,
          stateDir,
          store: predictionSettingsStore,
          ...(options.topicAutoTitle ? { autoTitle: options.topicAutoTitle } : {}),
        }),
        wave4: officialWave4PluginDefinitions({
          getInstanceId: () => currentInstanceId,
          stateDir,
          workspaces: () => workspace?.refs() ?? [],
          ...(config ? { config } : {}),
          ...(options.configStore ? { configStore: options.configStore } : {}),
          terminalService: () => terminal?.options.terminal,
          filesWriteEnabled: config?.files?.writeEnabled ?? true,
          desktopAvailable: config?.desktop?.enabled !== false && Boolean(options.desktop?.host),
          ...(autoUpdateService ? { autoUpdateService } : {}),
        }),
        wave17: officialWave17PluginDefinitions({ getInstanceId: () => currentInstanceId, stateDir }),
        runReceipts: officialRunReceiptsPluginDefinitions({
          getInstanceId: () => currentInstanceId,
          ...(options.runReceipts?.provider ? { provider: options.runReceipts.provider } : {}),
          ...(options.runReceipts?.verifyTask ? { verifyTask: options.runReceipts.verifyTask } : {}),
          ...(options.runReceipts?.stepKey ? { stepKey: options.runReceipts.stepKey } : {}),
        }),
        agentNet: officialWave19AgentNetPluginDefinitions({
          getInstanceId: () => currentInstanceId,
          stateDir,
          capabilities: [
            ...(options.agentNet?.capabilities ?? []),
            "agent-net",
            "rpc",
            ...(config?.desktop?.enabled !== false && Boolean(options.desktop?.host) ? ["desktop"] : []),
          ],
          listInstances: options.agentNet?.listInstances ?? (async (includeOffline: boolean) => {
            try {
              const dispatched = await ctx.rpc.dispatch("remote.instances.list", { includeOffline });
              const instances = (dispatched as { instances?: unknown[] }).instances;
              return (Array.isArray(instances) ? instances : []).filter(
                (entry): entry is import("@ganglion/xacpx-relay-protocol").RuntimeStatus =>
                  typeof entry === "object" && entry !== null
                  && typeof (entry as { instanceId?: unknown }).instanceId === "string"
                  && typeof (entry as { online?: unknown }).online === "boolean"
                  && Array.isArray((entry as { capabilities?: unknown }).capabilities),
              );
            } catch {
              return [];
            }
          }),
          ...(options.agentNet?.probe ? { probe: options.agentNet.probe } : {}),
          allowedActions: options.agentNet?.allowedActions ?? ["ping", "telemetry"],
          ...(options.agentNet?.isActionAllowed ? { isActionAllowed: options.agentNet.isActionAllowed } : {}),
          dispatcher: options.agentNet?.dispatcher ?? (async ({ action, targetInstanceId }) => {
            if (action === "ping") return { pong: true, targetInstanceId, at: new Date().toISOString() };
            if (action === "telemetry") {
              try {
                const dispatched = await ctx.rpc.dispatch("remote.instances.list", { includeOffline: false });
                const instances = (dispatched as { instances?: unknown[] }).instances;
                return { targetInstanceId, instances: Array.isArray(instances) ? instances.length : 0 };
              } catch {
                return { targetInstanceId, instances: 0 };
              }
            }
            throw new Error(`unsupported agent-net action: ${action}`);
          }),
        }),
        remoteControl: officialWave19RemoteControlPluginDefinitions({
          getInstanceId: () => currentInstanceId,
          stateDir,
          desktopAvailable: config?.desktop?.enabled !== false && Boolean(options.desktop?.host),
        }),
        seamlessSwitch: officialWave20SeamlessSwitchPluginDefinitions({ getInstanceId: () => currentInstanceId, stateDir }),
        agentLifecycle: officialWave21AgentLifecyclePluginDefinitions({
          getInstanceId: () => currentInstanceId,
          // Live config wins over the boot snapshot so agents added at runtime
          // are visible to scan/doctor immediately.
          getConfig: options.configStore
            ? async () => ({ agents: (await options.configStore!.load()).agents })
            : undefined,
          ...(config ? { config } : {}),
          ...(options.agentLifecycle ? {
            ...(options.agentLifecycle.fetchLatestVersion ? { fetchLatestVersion: options.agentLifecycle.fetchLatestVersion } : {}),
            ...(options.agentLifecycle.probe ? { probe: options.agentLifecycle.probe } : {}),
            ...(options.agentLifecycle.runCommand ? { runCommand: options.agentLifecycle.runCommand } : {}),
          } : {}),
        }),
        desktopStream: officialWave27DesktopStreamPluginDefinitions({
          getInstanceId: () => currentInstanceId,
          ...(options.desktopStream ? {
            ...(options.desktopStream.platform ? { platform: options.desktopStream.platform } : {}),
            ...(options.desktopStream.env ? { env: options.desktopStream.env } : {}),
            ...(options.desktopStream.probeEncoder ? { probeEncoder: options.desktopStream.probeEncoder } : {}),
            ...(options.desktopStream.startCapture ? { startCapture: options.desktopStream.startCapture } : {}),
            ...(options.desktopStream.captureStill ? { captureStill: options.desktopStream.captureStill } : {}),
            ...(options.desktopStream.requireLease !== undefined ? { requireLease: options.desktopStream.requireLease } : {}),
            ...(options.desktopStream.now ? { now: options.desktopStream.now } : {}),
          } : {}),
        }),
        promptPrediction: officialPromptPredictionPluginDefinitions({
          store: predictionSettingsStore,
          getInstanceId: () => currentInstanceId,
          readThread: (threadId) => readPredictionThreadFromDb(ctx.db as unknown as DbService, threadId),
          ...(options.promptPrediction?.acpReviewer ? { acpReviewer: options.promptPrediction.acpReviewer } : {}),
          ...(options.promptPrediction?.deps ? { deps: options.promptPrediction.deps } : {}),
          ...(options.promptPrediction?.retryDelayMs !== undefined ? { retryDelayMs: options.promptPrediction.retryDelayMs } : {}),
          ...(options.promptPrediction?.breakerThreshold !== undefined ? { breakerThreshold: options.promptPrediction.breakerThreshold } : {}),
          ...(options.promptPrediction?.breakerWindowMs !== undefined ? { breakerWindowMs: options.promptPrediction.breakerWindowMs } : {}),
          ...(options.promptPredictionProbe ? {
            probe: (typeof options.promptPredictionProbe === "function"
              ? options.promptPredictionProbe
              : async (config: UtilityTextConfig) => probeUtilityText(config, options.promptPrediction?.deps ?? {})) as PromptPredictionProbeFn,
          } : {}),
        }),
        claudePlugins: officialClaudePluginsPluginDefinitions({
          stateDir,
          getInstanceId: () => currentInstanceId,
          publish: options.claudePlugins?.publish ?? ((event) => gateway?.publish(event)),
          ...(options.claudePlugins?.store ? { store: options.claudePlugins.store } : {}),
          ...(options.claudePlugins?.homeDir ? { homeDir: options.claudePlugins.homeDir } : {}),
          ...(options.claudePlugins?.claudeConfigDir ? { claudeConfigDir: options.claudePlugins.claudeConfigDir } : {}),
          ...(options.claudePlugins?.runCommand ? { runCommand: options.claudePlugins.runCommand } : {}),
          ...(options.claudePlugins?.now ? { now: options.claudePlugins.now } : {}),
          ...(options.claudePlugins?.scanLocalClaudeConfig ? { scanLocalClaudeConfig: options.claudePlugins.scanLocalClaudeConfig } : {}),
          ...(options.claudePlugins?.scanLocalClaudePlugins ? { scanLocalClaudePlugins: options.claudePlugins.scanLocalClaudePlugins } : {}),
        }),
      };
      const officialPlugins = buildOfficialPluginDefinitions(officialFamilies);
      // Wave 4A: selection, registration and the single enableMany happen
      // after the capability ports exist (stage-2 assembly below); the
      // fragment definitions above are not registered individually any more.
      const ownerIds = [...new Set([
        ...(config?.channel.ownerIds ?? []),
        ...(config?.channels ?? []).flatMap((channel) => channel.ownerIds ?? []),
      ])];
      const commandsOptions: CommandsPluginOptions = {
        instanceId: currentInstanceId,
        ...(ownerIds.length > 0 ? { ownerIds } : {}),
      };
      await ctx.plugin(CommandsPlugin, commandsOptions);

      const db = ctx.db as unknown as DbService;
      alignLegacyThreads = (instanceId: string): void => alignLegacyLocalThreads(db, instanceId);
      alignLegacyThreads(currentInstanceId);
      const dedicatedRecords = await isolateDedicatedWorkspaces({
        db,
        stateDir,
        instanceId: currentInstanceId,
        config,
        configStore: options.configStore,
        seeds: workspaceSeeds(options, config, []),
      });
      const syncWorkspace = {
        create: (seed: WorkspaceSeed): void => {
          const now = new Date().toISOString();
          db.transaction((session) => session.run(
            `INSERT INTO workspaces (id, name, path, kind, execution_instance_id, created_at, updated_at)
             VALUES (?, ?, ?, 'registered', ?, ?, ?)
             ON CONFLICT(id) DO UPDATE SET name = excluded.name, path = excluded.path, updated_at = excluded.updated_at
             WHERE workspaces.kind <> 'dedicated'`,
            [seed.name, seed.name, seed.cwd, currentInstanceId, now, now],
          ), "immediate");
        },
        rename: (id: string, name: string, cwd: string): void => {
          db.transaction((session) => session.run(
            "UPDATE workspaces SET name = ?, path = ?, updated_at = ? WHERE id = ?",
            [name, cwd, new Date().toISOString(), id],
          ), "immediate");
        },
      };
      workspace = createWorkspacePort({
        localInstanceId: currentInstanceId,
        initial: workspaceSeeds(options, config, dedicatedRecords),
        ...(options.configStore ? { store: options.configStore } : {}),
        sync: syncWorkspace,
        dedicatedRoot: managedBotWorkspaceRoot(stateDir),
        dedicated: () => dedicatedWorkspaceRecords(db, stateDir),
      });
      for (const seed of workspace.publicRefs()) syncWorkspace.create(seed);
      const settings = options.settings ?? createSettingsStore(ctx.db as unknown as DbService);
      predictionSettingsRef.current = settings;
      sessionResources = new KernelSessionResourceCatalog({
        ctx,
        db,
        workspaces: () => workspace!.refs(),
      });
      ctx.effect(() => () => sessionResources?.dispose(), "kernel-session-resources");
      const terminalInput = {
        ...(options.terminal ?? {}),
        cwd: options.terminal?.cwd ?? (({ threadId }: { instanceId: string; threadId?: string }): string => {
          if (!threadId) return workspace!.defaultWorkspace().cwd;
          const row = db.transaction((session) => session.get<{ path: string }>(
            "SELECT w.path FROM threads t JOIN workspaces w ON w.id = t.workspace_id WHERE t.id = ?",
            [threadId],
          ), "deferred");
          if (!row) throw new RpcError("unknown-thread", `thread not found: ${threadId}`);
          return row.path;
        }),
      };
      terminal = createTerminalPort({
        ...terminalInput,
        localInstanceId: currentInstanceId,
        enabled: terminalInput.enabled ?? config?.terminal?.enabled ?? false,
        idleTimeoutSeconds: terminalInput.idleTimeoutSeconds ?? config?.terminal?.idleTimeoutSeconds,
        ...(terminalInput.shell ? {} : config?.terminal?.shell ? { shell: () => config.terminal?.shell } : {}),
      });
      ctx.effect(() => () => terminal?.dispose(), "kernel-terminal-port");

      const webChannel = (config?.channels ?? []).find((channel) =>
        (channel.type === "web" || channel.id === "web") && channel.enabled !== false,
      ) ?? (config?.channel?.type === "web" ? config.channel : undefined);
      const configuredName = webChannel?.options?.name ?? webChannel?.options?.instanceName;
      const instanceName = (typeof configuredName === "string" && configuredName.trim()
        ? configuredName.trim()
        : hostname()).slice(0, 200);
      const desktopEnabled = config?.desktop?.enabled !== false;
      const desktopAvailable = desktopEnabled && Boolean(options.desktop?.host);
      const localStatus = (): RuntimeStatus => ({
        instanceId: currentInstanceId,
        name: instanceName,
        online: true,
        capabilities: [
          ...(terminal!.enabled ? ["terminal"] : []),
          ...(desktopEnabled ? ["desktop"] : []),
          "webShell",
          ...workspace!.publicRefs().map((ref) => `workspace:${ref.name}`),
        ],
      });
      const loadAgentRegistry = createAcpxAgentRegistryLoader();
      const runtimeOptions = {
        instanceId: currentInstanceId,
        workspaceCwd: (name: string) => {
          const ref = workspace!.resolveRef(name);
          if (!ref) throw new Error(`unknown workspace: ${name}`);
          return ref.cwd;
        },
        ...(options.capabilityProbe || config
          ? { probe: options.capabilityProbe ?? createAgentCapabilityProbe({ instanceId: currentInstanceId, config, runtimeRoot: stateDir, loadAgentRegistry }) }
          : {}),
        commands: (input: { agent: string; cwd: string }) => {
          return cachedAgentCommands(currentInstanceId, input.agent, input.cwd)?.commands;
        },
        status: localStatus,
      };
      const filesOptions = {
        localInstanceId: currentInstanceId,
        workspaces: () => workspace!.refs(),
        writeEnabled: config?.files?.writeEnabled ?? true,
      };
      const desktopOptions = createDesktopPort({
        localInstanceId: currentInstanceId,
        ...(desktopAvailable && options.desktop?.host ? { host: options.desktop.host } : {}),
      });
      const settingsOptions = { store: settings, localInstanceId: currentInstanceId };
      const explicitRemote = createRemotePort(options.remote);
      const remoteAgentDirectory = !explicitRemote.listAgents && options.getRemoteTransport
        ? new RemoteExecutionRouter({
            getRemoteTransport: options.getRemoteTransport,
            getLocalInstanceId: () => currentInstanceId,
          })
        : undefined;
      if (remoteAgentDirectory) {
        ctx.effect(() => () => remoteAgentDirectory.dispose(), "kernel-remote-agent-directory");
      }
      // Kernel primitives stay mounted directly (runtime + settings KV).
      await installBuiltinBlocks(ctx, {
        runtime: runtimeOptions,
        settings: settingsOptions,
      });
      // Wave 2A: the five capability blocks are first-class official plugins.
      // Each carries a live getInstanceId so setInstanceId re-targets them in
      // place; reinstalling their Fibers would close active PTY/desktop streams.
      const capabilityBlocks = officialCapabilityBlockDefinitions({
        files: {
          ...filesOptions,
          getInstanceId: () => currentInstanceId,
        },
        terminal: {
          ...terminal.options,
          getInstanceId: () => currentInstanceId,
        },
        desktop: {
          ...desktopOptions,
          getInstanceId: () => currentInstanceId,
        },
        workspaces: {
          ...workspace.options,
          getInstanceId: () => currentInstanceId,
        },
        remote: {
          ...explicitRemote,
          localInstance: localStatus,
          ...(remoteAgentDirectory ? {
            listAgents: async (executionInstanceId: string) => {
              try {
                return await remoteAgentDirectory.listRemoteAgents(executionInstanceId);
              } catch (error) {
                if (error instanceof RpcError) throw error;
                const errorCode = (error as { code?: unknown } | null)?.code;
                const code = typeof errorCode === "string" && errorCode.length > 0 ? errorCode : "remote-unavailable";
                throw new RpcError(code, error instanceof Error ? error.message : String(error));
              }
            },
          } : {}),
          localAgents: () => {
            const workspaceNames = workspace!.publicRefs().map((ref) => ref.name);
            const catalogConfig = config ?? { agents: {}, workspaces: {} } as AppConfig;
            const catalog = listAgentCatalog(catalogConfig, { registry: loadAgentRegistry() });
            const installedByDriver = new Map(catalog.map((entry) => [entry.driver, entry.installed]));
            const configuredAgents = Object.entries(catalogConfig.agents ?? {}).map(([name, agent]) => {
              const modelCandidates = [...new Set([
                ...(agent.modelCandidates ?? []),
                ...(agent.model ? [agent.model] : []),
              ]
                .map((value) => value.trim())
                .filter((value) => value.length > 0 && value.length <= 200)
                .slice(0, 200))];
              return {
                name,
                driver: agent.driver,
                ...(workspaceNames.length > 0 ? { workspaces: workspaceNames } : {}),
                configured: true,
                installed: installedByDriver.get(agent.driver) ?? "unknown" as const,
                ...(modelCandidates.length > 0 ? { modelCandidates } : {}),
              };
            });
            const configuredNames = new Set(configuredAgents.map((agent) => agent.name));
            const configuredDrivers = new Set(configuredAgents.map((agent) => agent.driver));
            const discoveredAgents = catalog
              .filter((entry) => !configuredNames.has(entry.driver) && !configuredDrivers.has(entry.driver)
                && (entry.installed === "yes" || entry.installed === "builtin"))
              .sort((left, right) => left.installed === right.installed ? 0 : left.installed === "yes" ? -1 : 1)
              .map((entry) => ({
                name: entry.driver,
                driver: entry.driver,
                ...(workspaceNames.length > 0 ? { workspaces: workspaceNames } : {}),
                configured: false,
                installed: entry.installed,
              }));
            return [...configuredAgents, ...discoveredAgents];
          },
        },
      });
      const teamPluginDefinitions = officialTeamPluginDefinitions({
        getInstanceId: () => currentInstanceId,
        ...(config ? { config } : {}),
        isTeamRemoteEnabled: () => teamRemoteEnabled,
        ...(teamRemoteLinkTtlDays !== undefined ? { linkTtlDays: teamRemoteLinkTtlDays } : {}),
        binding: teamBinding,
        holders: teamHolders,
      });
      // Wave 4A (ARCH-004 section 2.3): copy legacy fragment data into the
      // domain directories before any domain mounts. Target-nonempty skips,
      // missing sources pass through, failures warn (never block the boot);
      // legacy directories are left intact for rollback.
      {
        const pluginHost = ctx.plugins as unknown as { storageDir(id: string): string };
        const targetRoot = dirname(pluginHost.storageDir("plugin-bots"));
        const sourceRoot = join(stateDir, "plugin-data");
        for (const [domainId, sources] of Object.entries(LEGACY_PLUGIN_DATA_SOURCES)) {
          try {
            ensureLegacyPluginDataCopied({ sourceRoot, targetRoot, domainId, sources });
          } catch (error) {
            ctx.logger.warn(`legacy plugin data copy for "${domainId}" failed: ${error instanceof Error ? error.message : String(error)}`);
          }
        }
      }
      // Wave 4A: assemble the 11 capability domains and enable them in one
      // dependency-ordered batch (CR-016 P3-3: the stage-1/stage-2/team
      // enableMany calls collapse into this one). The pruning loop keeps
      // the Wave 2B semantics: a domain whose hard dependencies are
      // unselected or persisted-disabled stays registered-but-disabled
      // (warned) instead of failing the whole boot.
      const { definitions: domainDefinitions } = officialWorkbenchPreset({
        ...officialFamilies,
        capabilityBlocks,
        team: teamPluginDefinitions,
      });
      {
        const ownedPrefixes = new Set(domainDefinitions.flatMap((d) => d.rpcPrefixes ?? []));
        const unconsumed = [...officialPlugins, ...capabilityBlocks, ...teamPluginDefinitions]
          .map((d) => d.id)
          .filter((fragmentId) => !ownedPrefixes.has(`plugin.${fragmentId}.`));
        if (unconsumed.length > 0) {
          throw new Error(`official fragments not consumed by any Wave 4A domain: ${unconsumed.join(", ")}`);
        }
      }
      const selectedOfficialIds = resolveOfficialPluginSelection(
        options.officialPlugins,
        domainDefinitions.map((definition) => definition.id),
      ).register;
      if (Array.isArray(options.officialPlugins)) {
        const available = new Set(domainDefinitions.map((definition) => definition.id));
        for (const id of options.officialPlugins) {
          if (!available.has(id)) {
            ctx.logger.warn(`officialPlugins selection names unknown plugin "${id}"; ignored (Wave 4A selections use domain ids)`);
          }
        }
      }
      const selectedOfficial = new Set(selectedOfficialIds);
      const selectedDomains = domainDefinitions.filter((definition) => selectedOfficial.has(definition.id));
      for (const definition of selectedDomains) {
        if (builtinPluginState.inheritedDisabled.has(definition.id)) definition.inheritedDisabled = true;
      }
      for (const definition of selectedDomains) ctx.plugins.register(definition);
      const enableLater = new Set([...OFFICIAL_DEFAULT_DISABLED_PLUGINS, ...disabledOfficialPlugins]);
      {
        const alreadyEnabled = new Set(
          (await ctx.plugins.list()).filter((plugin) => plugin.enabled).map((plugin) => plugin.id),
        );
        const requested = new Set(officialDefaultEnableOrder(selectedDomains, enableLater));
        let pruned = true;
        while (pruned) {
          pruned = false;
          for (const id of [...requested]) {
            const definition = selectedDomains.find((candidate) => candidate.id === id)!;
            const missing = (definition.requires ?? []).filter(
              (dependency) => !requested.has(dependency) && !alreadyEnabled.has(dependency),
            );
            if (missing.length > 0) {
              requested.delete(id);
              pruned = true;
              ctx.logger.warn(`plugin "${id}" stays disabled: requires ${missing.join(", ")}`);
            }
          }
        }
        await ctx.plugins.enableMany([...requested]);
      }
      // Without the market block, persist explicit enable/disable changes here.
      if (options.marketPlugin === false && persistBuiltinPlugins) {
        ctx.plugins.onChange(async (plugin) => {
          if (OFFICIAL_PLUGIN_IDS.has(plugin.id)) {
            await persistBuiltinPluginEnabled(builtinPluginStatePath, plugin.id, plugin.enabled);
          }
        });
      }
      if (schedulerOptions && selectedOfficial.has(SCHEDULER_PLUGIN_ID) && !disabledOfficialPlugins.has(SCHEDULER_PLUGIN_ID)) {
        await ctx.plugins.set(SCHEDULER_PLUGIN_ID, true);
      }

      const mcpOptions = options.mcpPlugin === false
        ? undefined
        : { ...(options.mcpPlugin ?? {}), instanceId: currentInstanceId };
      if (mcpOptions) {
        await ctx.plugin(McpPlugin, mcpOptions);
        mcpService = ctx.mcp;
      }

      marketOptions = options.marketPlugin === false
        ? undefined
        : {
            ...(options.marketPlugin ?? {}),
            pluginHome,
            localInstanceId: currentInstanceId,
            persistBuiltinPlugins,
            publish: (event) => gateway?.publish(event),
            onApi: (api) => { market = api; },
          };
      if (marketOptions) {
        await ctx.plugin(pluginMarket, marketOptions);
      }

      // PR-2: wire the Tier-2 auto-review delegate into the engine when a
      // direct config exists or the pooled ACP reviewer can be borrowed.
      // The engine instance here is host-built (main.ts createEngine seam);
      // attach via the optional setter when present, mirroring team tools.
      {
        const engine = ctx.runtimeEngine?.engine as unknown as {
          setAutoReviewHost?: (host: NonNullable<import("../bridge/engine/runtime-engine").RuntimeEngineOptions["autoReview"]> & { db?: unknown }) => void;
          options?: Record<string, unknown>;
        } | undefined;
        const acpReviewer = new AcpAutoReviewer({
          engine: engine as never,
        });
        const delegate = {
          getDirectConfig: async () => {
            const stored = await settings.get("instance", currentInstanceId, AUTO_REVIEW_DIRECT_SETTINGS_KEY);
            return toDirectAutoReviewConfig(stored);
          },
          acpReviewer,
        };
        if (engine) engine.setAutoReviewHost?.({
          ...delegate,
          db: ctx.db as unknown as DbService,
        } as never);
        // AUTO-013 R2: capability-shaped registration — the probe RPC is
        // mounted only when the host explicitly supplies the capability
        // (mirrors the adjacent `if (options.channelStatus)` gate), so
        // default/isolated boots keep the official 220 RPC snapshot.
        // The real daemon passes `autoReviewProbe: true` (src/main.ts).
        if (options.autoReviewProbe) {
          const probeFn: AutoReviewProbeFn = typeof options.autoReviewProbe === "function"
            ? options.autoReviewProbe
            : async (config) => probeDirect({
                enabled: true,
                transport: config.transport,
                baseUrl: config.baseUrl,
                model: config.model,
                apiKey: config.apiKey,
                ...(config.timeoutMs !== undefined ? { timeoutMs: config.timeoutMs } : {}),
              });
          await ctx.plugin(autoReviewPlugin, {
            store: settings,
            probe: probeFn,
            getInstanceId: () => currentInstanceId,
          });
        }
      }

      if (options.channelStatus) {
        await ctx.plugin(channelStatusPlugin, {
          snapshot: options.channelStatus,
          ...(options.channelVerify ? { verify: options.channelVerify } : {}),
          ...(options.channelVerify && options.channelCancelVerify ? { cancelVerify: options.channelCancelVerify } : {}),
          ...(options.channelSaveCredentials ? { saveCredentials: options.channelSaveCredentials } : {}),
          ...(options.channelSetEnabled ? { setEnabled: options.channelSetEnabled } : {}),
          getInstanceId: () => currentInstanceId,
        });
      }

      webShellOptions = options.webShellPlugin === false
        ? undefined
        : {
            ...(options.webShellPlugin ?? {}),
            stateDir,
            localInstanceId: currentInstanceId,
            ...(mcpService ? { mcp: mcpService } : {}),
            onApi: (api) => { webShell = api; },
          };
      if (webShellOptions) await ctx.plugin(webShellPlugin, webShellOptions);

      const defaultWorkspace = workspace.defaultWorkspace();
      const channelOptions: ChannelBridgeOptions = {
        instanceId: currentInstanceId,
        workspace: { id: defaultWorkspace.name, name: defaultWorkspace.name, cwd: defaultWorkspace.cwd },
        startInput: {
          sessionResources,
          getInstanceId: () => currentInstanceId,
          terminalEnabled: terminal.enabled,
          teamRemoteHost: teamRemoteHostProxy,
          teamRemoteEnabled,
          teamRemoteTransportReady: ({ transport }: { transport: import("@ganglion/xacpx-relay-protocol").TeamRemoteTransport }) => {
            teamBinding.bind(transport);
          },
        },
        ...options.channelBridge,
        ...(options.channels ? { channels: options.channels } : {}),
        ...(options.channelRuntimes ? { runtimes: options.channelRuntimes } : {}),
      };

      // Capability blocks resolve the instance live via getInstanceId, so
      // no plugin-side double-write remains (CR-016 P3-1/P3-4). The two
      // port writes below are the ports' own live options objects.
      applyInstanceId = (next: string): void => {
        commandsOptions.instanceId = next;
        runtimeOptions.instanceId = next;
        workspace!.options.localInstanceId = next;
        terminal!.options.localInstanceId = next;
        settingsOptions.localInstanceId = next;
        if (mcpOptions) mcpOptions.instanceId = next;
        if (marketOptions) marketOptions.localInstanceId = next;
        if (webShellOptions) webShellOptions.localInstanceId = next;
        channelOptions.instanceId = next;
        alignLegacyThreads?.(next);
        teamHolders.teamService?.alignInstanceId(next);
      };

      for (const definition of options.plugins ?? []) {
        if (!OFFICIAL_PLUGIN_IDS.has(definition.id)) ctx.plugins.register(definition);
      }

      const pluginQueues = new Map<string, Promise<void>>();
      const rpc = {
        dispatch: (name: string, input: unknown) => {
          if (name !== "plugins.set") return ctx.rpc.dispatch(name, input);
          const pluginId = String((input as { pluginId?: unknown }).pluginId ?? "");
          const previous = pluginQueues.get(pluginId) ?? Promise.resolve();
          const next = previous.then(async () => {
            const result = await ctx.rpc.dispatch(name, input);
            const plugin = (result as { plugin?: { id: string; enabled: boolean; revision: number } }).plugin;
            if (plugin) gateway?.publish({
              type: "plugin.changed", pluginId: plugin.id, enabled: plugin.enabled, revision: plugin.revision,
            });
            return result;
          });
          pluginQueues.set(pluginId, next.then(() => undefined, () => undefined));
          return next;
        },
        listManifest: () => ctx.rpc.listManifest(),
      };
      gateway = createKernelRpcGateway(rpc, (pluginId, relPath) => {
        if (!market) throw new Error("plugin market is not configured");
        return market.resolveAsset(pluginId, relPath);
      }, webShell ? {
        resolveWebShellAsset: (target, relPath) => webShell!.resolveAsset(target, relPath),
        getWebShellStatus: () => webShell!.status(),
      } : undefined);
      const liveGateway = gateway;
      channelOptions.startInput = {
        ...channelOptions.startInput,
        rpcGateway: liveGateway,
      };

      ctx.on("thread.event", (event) => liveGateway.publish(event));
      // Cascaded dependency stops happen inside the plugin host rather than in a
      // `plugins.set` reply, so they surface through this event instead.
      ctx.on("plugins.changed", (plugin) => liveGateway.publish({
        type: "plugin.changed", pluginId: plugin.id, enabled: plugin.enabled, revision: plugin.revision,
      }));
      ctx.on("interaction.updated", (interaction) => liveGateway.publish({ type: "interaction.updated", interaction }));
      if (terminal.bus) {
        const unsubscribe = terminal.bus.subscribe((event) => {
          if (event.type !== "terminal-output") return;
          liveGateway.publish({
            type: "terminal.output",
            instanceId: currentInstanceId,
            terminalId: event.terminalId,
            generation: "1",
            epoch: 0,
            sequence: event.seq,
            dataBase64: Buffer.from(event.data, "utf8").toString("base64"),
          });
        });
        ctx.effect(() => () => unsubscribe(), "kernel-terminal-stream");
      }

      await ctx.plugin(ChannelBridge, channelOptions);
      channels = ctx.channelBridge as unknown as ChannelBridge;
      await channels.start();

      // Wave 29 phase 2: idle auto-update poll loop (~30s). Config is re-read
      // every round, so a hot config update takes effect next round. The
      // loop only runs when this kernel has a config store (real daemon) or
      // the host explicitly enabled it; tests pass autoUpdate:false or fake
      // seams. Failures ledger persists under plugin-data scoped storage.
      if (options.autoUpdate !== false && (options.configStore || options.autoUpdate)) {
        const autoUpdateOptions = (options.autoUpdate && typeof options.autoUpdate === "object") ? options.autoUpdate : {};
        autoUpdateService = new AutoUpdateService({
          loadConfig: async () => options.configStore ? await options.configStore.load() : (config ?? ({} as AppConfig)),
          activitySnapshot: () => {
            const engine = ctx.runtimeEngine?.engine as { activitySnapshot?: () => { busy: boolean } } | undefined;
            if (!engine?.activitySnapshot) throw new Error("runtime engine has no activity snapshot");
            return engine.activitySnapshot();
          },
          cliEntryPath: process.argv[1],
          cwd: process.cwd(),
          // Helper outcome state file in the runtime dir; the relaunched
          // daemon folds it into the failure ledger on startup.
          resultFile: autoUpdateResultFilePath(stateDir),
          ...(autoUpdateOptions.applyUpdate ? { applyUpdate: autoUpdateOptions.applyUpdate } : {}),
          ...(autoUpdateOptions.fetchLatestVersion ? { fetchLatestVersion: autoUpdateOptions.fetchLatestVersion } : {}),
          ...(autoUpdateOptions.versionCheckIntervalMs !== undefined ? { versionCheckIntervalMs: autoUpdateOptions.versionCheckIntervalMs } : {}),
          ...(autoUpdateOptions.classifyInput ? { classifyInput: autoUpdateOptions.classifyInput } : {}),
          loadFailures: async () => {
            try {
              const record = await ctx.storage?.readJson<{ version: string; count: number; nextRetryAtMs: number | null }>("auto-update-failures.json");
              return record && typeof record.version === "string" && typeof record.count === "number"
                ? { version: record.version, count: record.count, nextRetryAtMs: record.nextRetryAtMs ?? null }
                : null;
            } catch { return null; }
          },
          saveFailures: async (record) => {
            try { await ctx.storage?.writeJson("auto-update-failures.json", record); } catch {}
          },
        });
        autoUpdateService.start(autoUpdateOptions.intervalMs);
        ctx.effect(() => () => autoUpdateService?.dispose(), "kernel-auto-update");
      }

      liveGateway.publish({
        type: "runtime.status",
        status: { instanceId: currentInstanceId, online: true, capabilities: [] },
      });
      ctx.effect(() => () => {
        liveGateway.publish({
          type: "runtime.status",
          status: { instanceId: currentInstanceId, online: false, capabilities: [] },
        });
      }, "kernel-runtime-status");
    },
  });

  if (!gateway || !channels || !workspace || !terminal || !sessionResources) {
    await kernel.stop();
    throw new Error("kernel bootstrap did not complete");
  }

  let identityTail = Promise.resolve();
  const setInstanceId = (instanceId: string): Promise<void> => {
    const next = instanceId.trim();
    const apply = async (): Promise<void> => {
      if (!next) throw new Error("instanceId must not be empty");
      if (next === currentInstanceId) return;
      const previous = currentInstanceId;
      currentInstanceId = next;
      applyInstanceId?.(next);
      gateway!.publish({ type: "runtime.status", status: { instanceId: previous, online: false, capabilities: [] } });
      gateway!.publish({ type: "runtime.status", status: { instanceId: next, online: true, capabilities: [] } });
    };
    identityTail = identityTail.then(apply, apply);
    return identityTail;
  };

  return Object.assign(kernel, {
    rpcGateway: gateway,
    channels,
    workspace,
    terminal,
    sessionResources,
    ...(market ? { market } : {}),
    ...(webShell ? { webShell } : {}),
    getInstanceId: () => currentInstanceId,
    setInstanceId,
    teamRemoteHost: teamRemoteHostProxy,
    setTeamRemoteTransport: (transport: import("@ganglion/xacpx-relay-protocol").TeamRemoteTransport) => {
      teamBinding.bind(transport);
    },
  });
}
