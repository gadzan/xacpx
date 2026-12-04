import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

import type { AppConfig } from "../config/types";
import type { ConfigStore } from "../config/config-store";
import type { DesktopHost } from "./plugins/desktop-plugin";
import type { SettingsStore } from "./plugins/settings-plugin";
import type { RuntimeServiceOptions } from "./runtime-service";
import { Context, type XacpxKernel } from "./context";
import { createXacpxKernel } from "./index";
import { installBuiltinBlocks } from "./plugins/index";
import type { DbService } from "../threads/db";
import type { KernelPluginDefinition } from "./plugin-host";
import { DbPlugin } from "../threads/plugin/db-plugin";
import { ThreadsPlugin, type ThreadsPluginConfig } from "../threads/plugin/threads-plugin";
import { DefaultRouterPlugin } from "../threads/plugin/default-router-plugin";
import { CommandsPlugin } from "./commands-plugin";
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

export interface BootXacpxKernelOptions {
  instanceId?: string;
  stateDir?: string;
  /** Defaults to `<stateDir>/xacpx.sqlite`; tests pass `:memory:`. */
  dbPath?: string;
  runtime?: RuntimeServiceOptions;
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
}

export interface BootedXacpxKernel extends XacpxKernel {
  readonly rpcGateway: KernelRpcGateway;
  readonly channels: ChannelBridge;
  readonly workspace: WorkspacePort;
  readonly terminal: TerminalPort;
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
 * RPCs, the seven built-in blocks, third-party plugins, channels, and the
 * gateway consumed by channel-web / channel-relay.
 */
export async function bootXacpxKernel(options: BootXacpxKernelOptions = {}): Promise<BootedXacpxKernel> {
  const instanceId = options.instanceId ?? "local";
  const config = options.config ?? (options.configStore ? await options.configStore.load() : undefined);
  const stateDir = options.stateDir ?? join(homedir(), ".xacpx");
  const dbPath = options.dbPath ?? join(stateDir, "xacpx.sqlite");
  if (dbPath !== ":memory:") mkdirSync(dirname(dbPath), { recursive: true });

  let gateway: KernelRpcGateway | undefined;
  let channels: ChannelBridge | undefined;
  let workspace: WorkspacePort | undefined;
  let terminal: TerminalPort | undefined;

  const kernel = await createXacpxKernel({
    ...(options.runtime ? { runtime: options.runtime } : {}),
    setup: async (ctx: Context) => {
      await ctx.plugin(DbPlugin, { path: dbPath });
      await ctx.plugin(ThreadsPlugin, {
        instanceId,
        ...(options.scheduler !== undefined ? { scheduler: options.scheduler } : {}),
      });
      await ctx.plugin(DefaultRouterPlugin);
      await ctx.plugin(CommandsPlugin, { instanceId });

      const db = ctx.db as unknown as DbService;
      const syncWorkspace = {
        create: (seed: WorkspaceSeed): void => {
          const now = new Date().toISOString();
          db.transaction((session) => session.run(
            `INSERT INTO workspaces (id, name, path, kind, execution_instance_id, created_at, updated_at)
             VALUES (?, ?, ?, 'registered', ?, ?, ?)
             ON CONFLICT(id) DO UPDATE SET name = excluded.name, path = excluded.path, updated_at = excluded.updated_at`,
            [seed.name, seed.name, seed.cwd, instanceId, now, now],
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
        localInstanceId: instanceId,
        initial: workspaceSeeds(options, config),
        ...(options.configStore ? { store: options.configStore } : {}),
        sync: syncWorkspace,
      });
      for (const seed of workspace.refs()) syncWorkspace.create(seed);
      const settings = options.settings ?? createSettingsStore(ctx.db as unknown as DbService);
      const terminalInput = options.terminal ?? {};
      terminal = createTerminalPort({
        ...terminalInput,
        localInstanceId: instanceId,
        enabled: terminalInput.enabled ?? config?.terminal?.enabled ?? false,
        idleTimeoutSeconds: terminalInput.idleTimeoutSeconds ?? config?.terminal?.idleTimeoutSeconds,
        ...(terminalInput.shell ? {} : config?.terminal?.shell ? { shell: () => config.terminal?.shell } : {}),
      });
      ctx.effect(() => () => terminal?.dispose(), "kernel-terminal-port");

      await installBuiltinBlocks(ctx, {
        runtime: {
          instanceId,
          workspaceCwd: (name) => workspace!.refs().find((ref) => ref.name === name)?.cwd ?? name,
        },
        remote: createRemotePort(options.remote),
        workspaces: workspace.options,
        files: { localInstanceId: instanceId, workspaces: () => workspace!.refs() },
        terminal: terminal.options,
        desktop: createDesktopPort({ localInstanceId: instanceId, ...(options.desktop?.host ? { host: options.desktop.host } : {}) }),
        settings: { store: settings },
      });

      for (const definition of options.plugins ?? []) ctx.plugins.register(definition);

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
      };
      gateway = createKernelRpcGateway(rpc);
      const liveGateway = gateway;

      ctx.on("thread.event", (event) => liveGateway.publish(event));
      ctx.on("interaction.updated", (interaction) => liveGateway.publish({ type: "interaction.updated", interaction }));
      if (terminal.bus) {
        const unsubscribe = terminal.bus.subscribe((event) => {
          if (event.type !== "terminal-output") return;
          liveGateway.publish({
            type: "terminal.output",
            instanceId,
            terminalId: event.terminalId,
            generation: "1",
            epoch: 0,
            sequence: event.seq,
            dataBase64: Buffer.from(event.data, "utf8").toString("base64"),
          });
        });
        ctx.effect(() => () => unsubscribe(), "kernel-terminal-stream");
      }

      const defaultWorkspace = workspace.defaultWorkspace();
      await ctx.plugin(ChannelBridge, {
        instanceId,
        workspace: { id: defaultWorkspace.name, name: defaultWorkspace.name, cwd: defaultWorkspace.cwd },
        ...options.channelBridge,
        ...(options.channels ? { channels: options.channels } : {}),
        ...(options.channelRuntimes ? { runtimes: options.channelRuntimes } : {}),
      } satisfies ChannelBridgeOptions);
      channels = ctx.channelBridge as unknown as ChannelBridge;
      await channels.start();

      liveGateway.publish({
        type: "runtime.status",
        status: { instanceId, online: true, capabilities: [] },
      });
      ctx.effect(() => () => {
        liveGateway.publish({
          type: "runtime.status",
          status: { instanceId, online: false, capabilities: [] },
        });
      }, "kernel-runtime-status");
    },
  });

  if (!gateway || !channels || !workspace || !terminal) {
    await kernel.stop();
    throw new Error("kernel bootstrap did not complete");
  }
  return Object.assign(kernel, { rpcGateway: gateway, channels, workspace, terminal });
}
