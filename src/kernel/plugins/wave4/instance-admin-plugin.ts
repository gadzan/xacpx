import { access, readdir, realpath, stat } from "node:fs/promises";
import { constants, existsSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, parse, resolve } from "node:path";

import { RpcError, defineRpc, s } from "@ganglion/xacpx-relay-protocol";

import type { ConfigStore } from "../../../config/config-store.js";
import { getAgentTemplate, listAgentTemplates } from "../../../config/agent-templates.js";
import type { AgentConfig, AppConfig } from "../../../config/types.js";
import { expandHome } from "../../../util/path.js";
import { assertLocalInstance, type KernelPlugin } from "../shared.js";
import { instanceOf, type Wave4PluginOptions } from "./shared.js";

export interface InstanceAdminPluginOptions extends Wave4PluginOptions {
  config?: AppConfig;
  configStore?: ConfigStore;
}

const AGENT_NAME = /^[A-Za-z0-9][A-Za-z0-9._ -]{0,79}$/;
const DRIVER_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const MAX_BROWSE_ENTRIES = 1000;

const browseEntry = s.object({
  name: s.string().min(1).max(500),
  path: s.string().min(1).max(4096),
  isDir: s.boolean(),
  readable: s.boolean(),
});

const browseRpc = defineRpc(
  "plugin.admin.browseDir",
  "admin",
  s.object({
    instanceId: s.string().min(1).max(200),
    path: s.string().max(4096).optional(),
  }),
  s.object({
    currentPath: s.string().min(1).max(4096),
    parentPath: s.string().max(4096).optional(),
    home: s.string().min(1).max(4096),
    roots: s.array(s.string().min(1).max(4096)).max(100),
    entries: s.array(browseEntry).max(MAX_BROWSE_ENTRIES),
    truncated: s.boolean(),
  }),
);

const agentItem = s.object({
  name: s.string().min(1).max(80),
  driver: s.string().min(1).max(64),
  command: s.string().max(4096).optional(),
  argv: s.array(s.string().max(4096)).max(128).optional(),
  env: s.record(s.string()).optional(),
  model: s.string().max(200).optional(),
  settingsPolicy: s.string().max(40).optional(),
});

const agentsListRpc = defineRpc(
  "plugin.admin.agents.list",
  "admin",
  s.object({ instanceId: s.string().min(1).max(200) }),
  s.object({
    agents: s.array(agentItem).max(500),
    templates: s.array(s.object({ name: s.string().max(80), driver: s.string().max(64) })).max(200),
    catalog: s.array(s.object({ name: s.string().max(80), driver: s.string().max(64) })).max(200),
  }),
);

const agentsUpsertRpc = defineRpc(
  "plugin.admin.agents.upsert",
  "admin",
  s.object({
    instanceId: s.string().min(1).max(200),
    name: s.string().min(1).max(80),
    template: s.string().min(1).max(80).optional(),
    driver: s.string().min(1).max(64).optional(),
    command: s.string().min(1).max(4096).optional(),
    argv: s.array(s.string().min(1).max(4096)).min(1).max(128).optional(),
    args: s.array(s.string().min(1).max(4096)).min(1).max(128).optional(),
    env: s.record(s.string()).optional(),
    model: s.string().max(200).optional(),
    settingsPolicy: s.enum("provider-only", "isolated", "full-user").optional(),
  }),
  s.object({ agent: agentItem }),
);

const agentsRemoveRpc = defineRpc(
  "plugin.admin.agents.remove",
  "admin",
  s.object({
    instanceId: s.string().min(1).max(200),
    name: s.string().min(1).max(80),
  }),
  s.object({ name: s.string().max(80), removed: s.boolean(), ok: s.boolean() }),
);

const featuresShape = {
  permissionMode: s.enum("approve-all", "approve-reads", "deny-all").optional(),
  remote: s.union(
    s.boolean(),
    s.object({
      enabled: s.boolean().optional(),
      allowedAgents: s.array(s.string().min(1).max(200)).max(200).optional(),
    }),
  ).optional(),
  desktop: s.union(s.boolean(), s.object({ enabled: s.boolean().optional() })).optional(),
  terminal: s.union(
    s.boolean(),
    s.object({
      enabled: s.boolean().optional(),
      idleTimeoutSeconds: s.number().int().min(0).max(86_400).optional(),
      shell: s.string().max(4096).optional(),
    }),
  ).optional(),
};

const featureSnapshot = s.object({
  permissionMode: s.enum("approve-all", "approve-reads", "deny-all"),
  remote: s.object({ enabled: s.boolean(), allowedAgents: s.array(s.string().max(200)).max(200) }),
  desktop: s.object({ enabled: s.boolean(), available: s.boolean() }),
  terminal: s.object({ enabled: s.boolean(), idleTimeoutSeconds: s.number().int().min(0), shell: s.string().max(4096).optional() }),
  files: s.object({ writeEnabled: s.boolean() }),
});

const diagnostics = s.object({
  autoCollab: s.object({
    available: s.boolean(),
    configured: s.boolean(),
    config: s.string().max(40),
    probe: s.string().max(40),
    status: s.string().max(40),
    detail: s.string().max(500),
  }),
  jev: s.object({
    available: s.boolean(),
    configured: s.boolean(),
    config: s.string().max(40),
    probe: s.string().max(40),
    status: s.string().max(40),
    detail: s.string().max(500),
  }),
});

const featuresGetRpc = defineRpc(
  "plugin.admin.features.get",
  "admin",
  s.object({ instanceId: s.string().min(1).max(200) }),
  s.object({ features: featureSnapshot, diagnostics }),
);

const featuresUpdateRpc = defineRpc(
  "plugin.admin.features.update",
  "admin",
  s.object({
    instanceId: s.string().min(1).max(200),
    features: s.object(featuresShape),
  }),
  s.object({ features: featureSnapshot, diagnostics, restartRequired: s.boolean(), updated: s.boolean() }),
);

function roots(): string[] {
  const home = homedir();
  const candidates = process.platform === "win32"
    ? Array.from({ length: 26 }, (_, index) => `${String.fromCharCode(65 + index)}:\\`)
    : ["/"];
  return [...new Set([...candidates.filter((root) => existsSync(root)), home])];
}

function validateEnv(env: Record<string, string>): Record<string, string> {
  for (const [key, value] of Object.entries(env)) {
    if (!ENV_NAME.test(key) || value.includes("\0")) {
      throw new RpcError("invalid-agent", "env must contain valid environment variable names and string values");
    }
  }
  return { ...env };
}

function agentOf(name: string, agent: AgentConfig) {
  return {
    name,
    driver: agent.driver,
    ...(agent.command ? { command: agent.command } : {}),
    ...(agent.argv ? { argv: [...agent.argv] } : {}),
    ...(agent.env ? { env: { ...agent.env } } : {}),
    ...(agent.model ? { model: agent.model } : {}),
    ...(agent.settingsPolicy ? { settingsPolicy: agent.settingsPolicy } : {}),
  };
}

function featuresOf(config: AppConfig | undefined, desktopRaw: unknown) {
  return {
    permissionMode: config?.transport.permissionMode ?? "approve-all",
    remote: {
      enabled: config?.remoteExecution?.enabled === true,
      allowedAgents: [...(config?.remoteExecution?.allowedAgents ?? [])].slice(0, 200),
    },
    desktop: {
      enabled: desktopRaw !== false,
      available: true,
    },
    terminal: {
      enabled: config?.terminal?.enabled === true,
      idleTimeoutSeconds: config?.terminal?.idleTimeoutSeconds ?? 900,
      ...(config?.terminal?.shell ? { shell: config.terminal.shell } : {}),
    },
    files: { writeEnabled: config?.files?.writeEnabled === true },
  };
}

function diagnosticsOf(config: AppConfig | undefined) {
  return {
    autoCollab: {
      available: false,
      configured: config?.conversations?.router?.enabled === true,
      config: config?.conversations?.router?.command ? "configured" : "unavailable",
      probe: "unavailable",
      status: "unavailable",
      detail: "Automatic collaboration probe is not configured on this host.",
    },
    jev: {
      available: false,
      configured: false,
      config: "unavailable",
      probe: "unavailable",
      status: "unavailable",
      detail: "JEV probe is not configured on this host.",
    },
  };
}

export const instanceAdminPlugin: KernelPlugin<InstanceAdminPluginOptions> = (ctx, options) => {
  const local = () => instanceOf(options);
  const store = (): ConfigStore => {
    if (!options.configStore) throw new RpcError("admin-unavailable", "configuration store is not available");
    return options.configStore;
  };
  const loadConfig = async (): Promise<AppConfig | undefined> => {
    if (!options.configStore) return options.config;
    return await options.configStore.load();
  };
  const desktopEnabled = async (): Promise<unknown> => {
    if (!options.configStore) return true;
    const value = await options.configStore.getRawValue(["desktop", "enabled"]);
    return value.present ? value.value : true;
  };

  ctx.rpc.register(browseRpc, async (input) => {
    assertLocalInstance(input.instanceId, local());
    const home = homedir();
    const raw = (input.path ?? "").trim();
    if (raw.includes("\0")) throw new RpcError("invalid-path", "path contains a NUL byte");
    const requested = resolve(home, expandHome(raw));
    let currentPath: string;
    try {
      currentPath = await realpath(requested);
      const info = await stat(currentPath);
      if (!info.isDirectory()) throw new RpcError("not-a-directory", "path is not a directory");
    } catch (error) {
      if (error instanceof RpcError) throw error;
      throw new RpcError("not-found", "directory does not exist");
    }
    const dirents = await readdir(currentPath, { withFileTypes: true }).catch(() => {
      throw new RpcError("permission-denied", "directory cannot be read");
    });
    const entries = [];
    let truncated = false;
    for (const dirent of dirents) {
      if (entries.length >= MAX_BROWSE_ENTRIES) {
        truncated = true;
        break;
      }
      const path = join(currentPath, dirent.name);
      let info;
      let readable = true;
      try {
        info = await stat(path);
        await access(path, constants.R_OK);
      } catch {
        readable = false;
        if (!info) continue;
      }
      entries.push({
        name: dirent.name,
        path,
        isDir: info.isDirectory(),
        readable,
      });
    }
    entries.sort((left, right) => (Number(right.isDir) - Number(left.isDir)) || left.name.localeCompare(right.name));
    const parent = parse(currentPath).root === currentPath ? undefined : dirname(currentPath);
    return {
      currentPath,
      ...(parent ? { parentPath: parent } : {}),
      home,
      roots: roots(),
      entries,
      truncated,
    };
  });

  ctx.rpc.register(agentsListRpc, async (input) => {
    assertLocalInstance(input.instanceId, local());
    const config = await loadConfig();
    const templates = listAgentTemplates().map((name) => ({ name, driver: name })).slice(0, 200);
    return {
      agents: Object.entries(config?.agents ?? {}).map(([name, agent]) => agentOf(name, agent)).slice(0, 500),
      templates,
      catalog: templates,
    };
  });

  ctx.rpc.register(agentsUpsertRpc, async (input) => {
    assertLocalInstance(input.instanceId, local());
    const name = input.name.trim();
    if (!AGENT_NAME.test(name) || name === "__proto__" || name === "constructor" || name === "prototype") {
      throw new RpcError("invalid-agent", "agent name is not valid");
    }
    if (input.argv && input.args && input.argv.join("\0") !== input.args.join("\0")) {
      throw new RpcError("invalid-agent", "argv and args disagree");
    }
    if (input.command && (input.argv || input.args)) {
      throw new RpcError("invalid-agent", "command and argv are mutually exclusive");
    }
    const config = await loadConfig();
    const existing = config?.agents[name];
    const template = input.template ? getAgentTemplate(input.template) : undefined;
    if (input.template && !template) throw new RpcError("invalid-agent", `unknown agent template: ${input.template}`);
    const driver = (input.driver ?? template?.driver ?? existing?.driver)?.trim();
    if (!driver || !DRIVER_NAME.test(driver)) throw new RpcError("invalid-agent", "driver is not valid");
    const builtInDriver = template ?? getAgentTemplate(driver) ?? undefined;
    const explicitCommand = input.command;
    const explicitArgv = input.argv ?? input.args;
    const command = explicitCommand ?? (explicitArgv ? undefined : existing?.command);
    const argv = explicitArgv ? [...explicitArgv] : (explicitCommand ? undefined : existing?.argv ? [...existing.argv] : undefined);
    if (explicitCommand && (argv?.length ?? 0) > 0) throw new RpcError("invalid-agent", "command and argv are mutually exclusive");
    if (!builtInDriver && !existing && !command && (!argv || argv.length === 0)) {
      throw new RpcError("invalid-agent", "a custom agent needs a non-empty command or argv");
    }
    const env = input.env ? validateEnv(input.env) : existing?.env ? { ...existing.env } : undefined;
    const model = input.model !== undefined ? input.model.trim() || undefined : existing?.model;
    const agent: AgentConfig = {
      driver,
      ...(command ? { command } : {}),
      ...(argv && argv.length > 0 ? { argv } : {}),
      ...(env && Object.keys(env).length > 0 ? { env } : {}),
      ...(model ? { model } : {}),
      ...(existing?.modelCandidates ? { modelCandidates: [...existing.modelCandidates] } : {}),
      ...(input.settingsPolicy ?? existing?.settingsPolicy
        ? { settingsPolicy: input.settingsPolicy ?? existing!.settingsPolicy! }
        : {}),
    };
    await store().upsertAgent(name, agent);
    return { agent: agentOf(name, agent) };
  });

  ctx.rpc.register(agentsRemoveRpc, async (input) => {
    assertLocalInstance(input.instanceId, local());
    const name = input.name.trim();
    if (!name) throw new RpcError("invalid-agent", "agent name is required");
    await store().removeAgent(name);
    return { name, removed: true, ok: true };
  });

  ctx.rpc.register(featuresGetRpc, async (input) => {
    assertLocalInstance(input.instanceId, local());
    const config = await loadConfig();
    return {
      features: featuresOf(config, await desktopEnabled()),
      diagnostics: diagnosticsOf(config),
    };
  });

  ctx.rpc.register(featuresUpdateRpc, async (input) => {
    assertLocalInstance(input.instanceId, local());
    const patch = input.features;
    if (Object.keys(patch).length === 0) throw new RpcError("invalid-features", "at least one feature switch is required");
    const configStore = store();
    const remote = typeof patch.remote === "boolean" ? { enabled: patch.remote } : patch.remote;
    const desktop = typeof patch.desktop === "boolean" ? { enabled: patch.desktop } : patch.desktop;
    const terminal = typeof patch.terminal === "boolean" ? { enabled: patch.terminal } : patch.terminal;
    if (patch.permissionMode !== undefined) {
      await configStore.setRawValue(["transport", "permissionMode"], patch.permissionMode);
    }
    if (remote?.enabled !== undefined) {
      await configStore.setRawValue(["remoteExecution", "enabled"], remote.enabled);
    }
    if (remote?.allowedAgents !== undefined) {
      await configStore.setRawValue(["remoteExecution", "allowedAgents"], [...remote.allowedAgents]);
    }
    if (desktop?.enabled !== undefined) {
      await configStore.setRawValue(["desktop", "enabled"], desktop.enabled);
    }
    if (terminal?.enabled !== undefined) {
      await configStore.setRawValue(["terminal", "enabled"], terminal.enabled);
    }
    if (terminal?.idleTimeoutSeconds !== undefined) {
      await configStore.setRawValue(["terminal", "idleTimeoutSeconds"], terminal.idleTimeoutSeconds);
    }
    if (terminal?.shell !== undefined) {
      await configStore.setRawValue(["terminal", "shell"], terminal.shell);
    }
    const config = await configStore.load();
    return {
      features: featuresOf(config, await desktopEnabled()),
      diagnostics: diagnosticsOf(config),
      restartRequired: true,
      updated: true,
    };
  });
};

instanceAdminPlugin.inject = ["rpc"];
