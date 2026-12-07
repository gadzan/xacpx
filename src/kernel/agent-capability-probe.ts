import type { NativeAcpModelInspectorInput } from "../acp/acp-model-inspector.js";
import type { AgentCommandRegistry } from "../config/agent-catalog.js";
import { getAgentTemplate } from "../config/agent-templates.js";
import type { AppConfig } from "../config/types.js";
import type {
  AgentCapabilityProbeRequest,
  AgentCapabilityProbeResult,
} from "../transport/types.js";

export interface AgentCapabilityProbeOptions {
  config?: AppConfig;
  runtimeRoot: string;
  loadAgentRegistry: () => AgentCommandRegistry | null;
  inspect?: (input: NativeAcpModelInspectorInput) => Promise<AgentCapabilityProbeResult>;
  now?: () => number;
  ttlMs?: number;
}

interface CacheEntry {
  expiresAt: number;
  result: AgentCapabilityProbeResult;
}

export function createAgentCapabilityProbe(
  options: AgentCapabilityProbeOptions,
): (input: AgentCapabilityProbeRequest) => Promise<AgentCapabilityProbeResult> {
  const inspect = options.inspect ?? (async (input: NativeAcpModelInspectorInput) => {
    const inspector = await import("../acp/acp-model-inspector.js");
    return await inspector.inspectNativeAcpModels(input);
  });
  const now = options.now ?? Date.now;
  const ttlMs = options.ttlMs ?? 5 * 60_000;
  const cache = new Map<string, CacheEntry>();
  const inFlight = new Map<string, Promise<AgentCapabilityProbeResult>>();

  return async (input) => {
    const key = `${input.agent}\u0000${input.cwd}`;
    const cached = cache.get(key);
    if (cached && cached.expiresAt > now()) return cached.result;
    const pending = inFlight.get(key);
    if (pending) return pending;

    const request = (async (): Promise<AgentCapabilityProbeResult> => {
      const result = await probe(input, options, inspect);
      cache.set(key, { expiresAt: now() + ttlMs, result });
      return result;
    })();
    inFlight.set(key, request);
    try {
      return await request;
    } finally {
      inFlight.delete(key);
    }
  };
}

async function probe(
  input: AgentCapabilityProbeRequest,
  options: AgentCapabilityProbeOptions,
  inspect: (input: NativeAcpModelInspectorInput) => Promise<AgentCapabilityProbeResult>,
): Promise<AgentCapabilityProbeResult> {
  const configured = options.config?.agents?.[input.agent];
  const template = configured ?? getAgentTemplate(input.agent);
  const driver = input.driver ?? template?.driver;
  const configModels = configuredModels(configured);
  if (!driver) {
    return configModels.length > 0
      ? successful(configModels, configured?.model)
      : { ok: false, failure: "unsupported", message: `unknown agent: ${input.agent}` };
  }

  const { resolveConfiguredAgentLaunch, resolveModelProbeLaunch } = await import("../config/resolve-agent-command.js");
  let launch: Parameters<typeof resolveModelProbeLaunch>[1]["launch"];
  try {
    launch = input.agentArgv || input.rawCommand || input.agentCommand || input.acpxAgent
      ? {
          ...(input.agentArgv ? { agentArgv: [...input.agentArgv] } : {}),
          ...(input.rawCommand ? { rawCommand: input.rawCommand } : {}),
          ...(input.agentCommand ? { agentCommand: input.agentCommand } : {}),
          ...(input.acpxAgent ? { acpxAgent: input.acpxAgent } : {}),
        }
      : resolveConfiguredAgentLaunch(template ?? { driver }, options.config?.transport, { runtimeRoot: options.runtimeRoot });
  } catch (error) {
    return configModels.length > 0
      ? successful(configModels, configured?.model)
      : { ok: false, failure: "transport", message: errorMessage(error) };
  }

  const resolved = resolveModelProbeLaunch(input.agent, {
    cwd: input.cwd,
    driver,
    ...(configured?.settingsPolicy ?? input.settingsPolicy
      ? { settingsPolicy: configured?.settingsPolicy ?? input.settingsPolicy }
      : {}),
    ...(configured?.model ? { configuredModel: configured.model } : {}),
    launch,
    configRevision: configured ? JSON.stringify(configured) : driver,
  }, {
    transport: options.config?.transport,
    loadAgentRegistry: options.loadAgentRegistry,
    includeEnv: true,
  });
  if (!resolved.ok) {
    return configModels.length > 0
      ? successful(configModels, configured?.model)
      : { ok: false, failure: "unsupported", message: resolved.message };
  }

  let inspected: AgentCapabilityProbeResult;
  try {
    inspected = await inspect({
      agentCommand: resolved.agentCommand,
      cwd: resolved.cwd,
      ...(resolved.agentProcessEnv || input.agentProcessEnv
        ? { agentProcessEnv: { ...resolved.agentProcessEnv, ...input.agentProcessEnv } }
        : {}),
      ...(options.config?.transport.agentEnvAllow
        ? { agentProcessEnvAllow: options.config.transport.agentEnvAllow }
        : {}),
      ...(options.config?.transport.agentEnvBlock
        ? { agentProcessEnvBlock: options.config.transport.agentEnvBlock }
        : {}),
    });
  } catch (error) {
    inspected = { ok: false, failure: "transport", message: errorMessage(error) };
  }

  if (!inspected.ok) {
    return configModels.length > 0
      ? successful(configModels, configured?.model)
      : inspected;
  }
  const models = [...configModels];
  const seen = new Set(models.map((model) => model.modelId));
  for (const model of inspected.models) {
    if (seen.has(model.modelId)) continue;
    seen.add(model.modelId);
    models.push({ ...model, source: model.source ?? "probe" });
  }
  return {
    ...inspected,
    models,
    currentModelId: inspected.currentModelId ?? configured?.model,
  };
}

function configuredModels(configured: AppConfig["agents"][string] | undefined) {
  if (!configured) return [];
  const ids = [...new Set([
    ...(configured.modelCandidates ?? []),
    ...(configured.model ? [configured.model] : []),
  ]
    .map((value) => value.trim())
    .filter((value) => value.length > 0 && value.length <= 200)
    .slice(0, 200))];
  return ids.map((modelId) => ({ modelId, name: modelId, source: "config" }));
}

function successful(
  models: Array<{ modelId: string; name: string; source: string }>,
  currentModelId?: string,
): AgentCapabilityProbeResult {
  return {
    ok: true,
    models,
    efforts: [],
    ...(currentModelId ? { currentModelId } : {}),
  };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
