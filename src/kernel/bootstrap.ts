import { mkdirSync } from "node:fs";
import { homedir, hostname } from "node:os";
import { dirname, join } from "node:path";

import type { RuntimeStatus } from "@ganglion/xacpx-relay-protocol";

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
import { Context, type Fiber, type XacpxKernel } from "./context";
import { createXacpxKernel } from "./index";
import { installBuiltinBlocks } from "./plugins/index";
import {
  BUILTIN_PLUGIN_STATE_FILE,
  loadBuiltinPluginState,
  officialBotPluginDefinitions,
  persistBuiltinPluginEnabled,
} from "./plugins/bot-lego/index";
import { officialCapabilityPluginDefinitions } from "./plugins/capabilities/index";
import { officialWave3PluginDefinitions } from "./plugins/wave3/index";
import { officialWave4PluginDefinitions } from "./plugins/wave4/index";
import { OFFICIAL_PLUGIN_IDS } from "./plugins/official-ids";
import { McpPlugin } from "./plugins/mcp-plugin";
import { pluginMarket, type PluginMarketApi, type PluginMarketPluginOptions } from "./plugins/market-plugin";
import { webShellPlugin, type WebShellPluginOptions } from "./plugins/web-shell-plugin";
import type { WebShellService } from "../web-shell/web-shell.js";
import { schedulerPlugin, type SchedulerPluginOptions } from "./plugins/scheduler-plugin";
import type { DbService } from "../threads/db";
import type { KernelPluginDefinition } from "./plugin-host";
import { DbPlugin } from "../threads/plugin/db-plugin";
import { ThreadsPlugin, type ThreadsPluginConfig } from "../threads/plugin/threads-plugin";
import { CommandsPlugin, type CommandsPluginOptions } from "./commands-plugin";
import {
  ChannelBridge,
  type BridgeRuntime,
  type ChannelBridgeChannel,
  type ChannelBridgeOptions,
} from "./channel-bridge";
import { createDesktopPort } from "./ports/desktop-port";
import { createRemotePort, type RemotePortHost } from "./ports/remote-port";
import { createKernelRpcGateway, type KernelRpcGateway } from "./ports/rpc-gateway";
import { createSettingsStore } from "./ports/settings-port";
import { createTerminalPort, type TerminalPort, type TerminalPortInput } from "./ports/terminal-port";
import { createWorkspacePort, type WorkspacePort, type WorkspaceSeed } from "./ports/workspace-port";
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
  channels?: readonly ChannelBridgeChannel[];
  channelRuntimes?: readonly BridgeRuntime[];
  channelBridge?: Partial<Pick<ChannelBridgeOptions, "agent" | "driver" | "logger" | "turnTimeoutMs" | "maxTextChars">>;
  scheduler?: ThreadsPluginConfig["scheduler"];
  /** Mounted by default; pass false to leave scheduling to the host. */
  schedulerPlugin?: false | SchedulerPluginOptions;
  /** Mounted by default; pass false to leave the MCP tool registry to the host. */
  mcpPlugin?: false | { instanceId?: string };
  /** Mounted by default; registry and local plugins live under `<stateDir>/plugins`. */
  marketPlugin?: false | PluginMarketPluginOptions;
  /** Mounted by default; custom shells live under `<stateDir>/web`. */
  webShellPlugin?: false | WebShellPluginOptions;
  /** Defaults to true for durable databases; pass true to persist a memory database too. */
  persistBuiltinPlugins?: boolean;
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
  }, "immediate");
}

function workspaceSeeds(options: BootXacpxKernelOptions, config: AppConfig | undefined): WorkspaceSeed[] {
  const fromConfig = Object.entries(config?.workspaces ?? {}).map(([name, workspace]) => ({
    name,
    cwd: workspace.cwd,
    ...(workspace.description ? { description: workspace.description } : {}),
  }));
  const seeds = [...(options.workspaces ?? fromConfig)];
  if (seeds.length === 0) seeds.push({ name: "default", cwd: process.cwd() });
  return seeds;
}

/**
 * One call assembles the whole Cordis kernel: storage, threads, the 44 core
 * RPCs, the seven built-in blocks, the five official Bot Lego blocks, scheduler
 * and MCP blocks, third-party plugins, channels, and the gateway consumed by
 * channel-web / channel-relay.
 */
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
  const disabledOfficialPlugins = persistBuiltinPlugins
    ? await loadBuiltinPluginState(builtinPluginStatePath)
    : new Set<string>();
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
  let schedulerFiber: Fiber | undefined;
  let schedulerOptions: SchedulerPluginOptions | undefined;
  let applyInstanceId: ((instanceId: string) => void) | undefined;
  let alignLegacyThreads: ((instanceId: string) => void) | undefined;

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
        ...(options.scheduler !== undefined ? { scheduler: options.scheduler } : {}),
      });
      await ctx.plugin(kernelExtensionsPlugin, {});
      const officialPlugins = [
        ...officialBotPluginDefinitions({ getInstanceId: () => currentInstanceId }),
        ...officialCapabilityPluginDefinitions({
          getInstanceId: () => currentInstanceId,
          ...(config ? { config } : {}),
          runtimeRoot: stateDir,
        }),
        ...officialWave3PluginDefinitions({ getInstanceId: () => currentInstanceId, stateDir }),
        ...officialWave4PluginDefinitions({
          getInstanceId: () => currentInstanceId,
          stateDir,
          workspaces: () => workspace?.refs() ?? [],
          ...(config ? { config } : {}),
          ...(options.configStore ? { configStore: options.configStore } : {}),
          terminalService: () => terminal?.options.terminal,
          filesWriteEnabled: config?.files?.writeEnabled ?? true,
          desktopAvailable: config?.desktop?.enabled !== false && Boolean(options.desktop?.host),
        }),
      ];
      for (const definition of officialPlugins) ctx.plugins.register(definition);
      for (const definition of officialPlugins) {
        if (!disabledOfficialPlugins.has(definition.id)) await ctx.plugins.set(definition.id, true);
      }
      // Without the market block, persist explicit enable/disable changes here.
      if (options.marketPlugin === false && persistBuiltinPlugins) {
        ctx.plugins.onChange(async (plugin) => {
          if (OFFICIAL_PLUGIN_IDS.has(plugin.id)) {
            await persistBuiltinPluginEnabled(builtinPluginStatePath, plugin.id, plugin.enabled);
          }
        });
      }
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
      const syncWorkspace = {
        create: (seed: WorkspaceSeed): void => {
          const now = new Date().toISOString();
          db.transaction((session) => session.run(
            `INSERT INTO workspaces (id, name, path, kind, execution_instance_id, created_at, updated_at)
             VALUES (?, ?, ?, 'registered', ?, ?, ?)
             ON CONFLICT(id) DO UPDATE SET name = excluded.name, path = excluded.path, updated_at = excluded.updated_at`,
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
        initial: workspaceSeeds(options, config),
        ...(options.configStore ? { store: options.configStore } : {}),
        sync: syncWorkspace,
      });
      for (const seed of workspace.refs()) syncWorkspace.create(seed);
      const settings = options.settings ?? createSettingsStore(ctx.db as unknown as DbService);
      sessionResources = new KernelSessionResourceCatalog({
        ctx,
        db,
        workspaces: () => workspace!.refs(),
      });
      ctx.effect(() => () => sessionResources?.dispose(), "kernel-session-resources");
      const terminalInput = options.terminal ?? {};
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
          ...workspace!.refs().map((ref) => `workspace:${ref.name}`),
        ],
      });
      const loadAgentRegistry = createAcpxAgentRegistryLoader();
      const runtimeOptions = {
        instanceId: currentInstanceId,
        workspaceCwd: (name: string) => {
          const ref = workspace!.refs().find((entry) => entry.name === name);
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
      await installBuiltinBlocks(ctx, {
        runtime: runtimeOptions,
        remote: {
          ...createRemotePort(options.remote),
          localInstance: localStatus,
          localAgents: () => {
            const workspaceNames = workspace!.refs().map((ref) => ref.name);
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
        workspaces: workspace.options,
        files: filesOptions,
        terminal: terminal.options,
        desktop: desktopOptions,
        settings: settingsOptions,
      });

      schedulerOptions = options.schedulerPlugin === false
        ? undefined
        : { ...(options.schedulerPlugin ?? {}), instanceId: currentInstanceId };
      if (schedulerOptions) schedulerFiber = await ctx.plugin(schedulerPlugin, schedulerOptions);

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
        },
        ...options.channelBridge,
        ...(options.channels ? { channels: options.channels } : {}),
        ...(options.channelRuntimes ? { runtimes: options.channelRuntimes } : {}),
      };

      applyInstanceId = (next: string): void => {
        commandsOptions.instanceId = next;
        runtimeOptions.instanceId = next;
        workspace!.options.localInstanceId = next;
        filesOptions.localInstanceId = next;
        terminal!.options.localInstanceId = next;
        desktopOptions.localInstanceId = next;
        settingsOptions.localInstanceId = next;
        if (schedulerOptions) schedulerOptions.instanceId = next;
        if (mcpOptions) mcpOptions.instanceId = next;
        if (marketOptions) marketOptions.localInstanceId = next;
        if (webShellOptions) webShellOptions.localInstanceId = next;
        channelOptions.instanceId = next;
        alignLegacyThreads?.(next);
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
      if (schedulerFiber && schedulerOptions) {
        await schedulerFiber.dispose();
        schedulerFiber = await kernel.plugin(schedulerPlugin, schedulerOptions);
      }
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
  });
}
