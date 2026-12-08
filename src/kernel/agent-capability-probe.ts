import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";

import type { NativeAcpModelInspectorInput } from "../acp/acp-model-inspector.js";
import type { AgentCommandRegistry } from "../config/agent-catalog.js";
import { getAgentTemplate } from "../config/agent-templates.js";
import type { AppConfig } from "../config/types.js";
import type {
  AgentCapabilityProbeRequest,
  AgentCapabilityProbeResult,
} from "../transport/types.js";

export interface AgentCapabilityProbeOptions {
  instanceId: string;
  config?: AppConfig;
  runtimeRoot: string;
  loadAgentRegistry: () => AgentCommandRegistry | null;
  inspect?: (input: NativeAcpModelInspectorInput) => Promise<AgentCapabilityProbeResult>;
  now?: () => number;
  /** @deprecated Non-empty disk entries no longer expire by time. */
  ttlMs?: number;
  failureTtlMs?: number;
  maxEntries?: number;
  maxConcurrent?: number;
}

type CapabilityModel = { modelId: string; name: string; source?: string };
type FailedProbe = Extract<AgentCapabilityProbeResult, { ok: false }>;

interface StoredCacheEntry {
  models: CapabilityModel[];
  efforts: string[];
  currentEffort?: string;
  effortKnown: boolean;
  fetchedAt: number;
}

interface FailureCacheEntry {
  expiresAt: number;
  result: FailedProbe;
}

interface ProbeOutcome {
  result: AgentCapabilityProbeResult;
  /** Present only when a live inspection produced a successful result. */
  cacheEntry?: StoredCacheEntry;
  /** The actual inspection failure, even when configured models cover the output. */
  failure?: FailedProbe;
}

export function createAgentCapabilityProbe(
  options: AgentCapabilityProbeOptions,
): (input: AgentCapabilityProbeRequest) => Promise<AgentCapabilityProbeResult> {
  const inspect = options.inspect ?? (async (input: NativeAcpModelInspectorInput) => {
    const inspector = await import("../acp/acp-model-inspector.js");
    return await inspector.inspectNativeAcpModels(input);
  });
  const now = options.now ?? Date.now;
  const failureTtlMs = options.failureTtlMs ?? 15_000;
  const maxEntries = options.maxEntries ?? 64;
  const maxConcurrent = options.maxConcurrent ?? 2;
  const cacheFile = join(options.runtimeRoot, "capability-cache.json");
  const cache = new Map<string, StoredCacheEntry>();
  const failureCache = new Map<string, FailureCacheEntry>();
  const inFlight = new Map<string, Promise<AgentCapabilityProbeResult>>();
  const inspectionWaiters: Array<() => void> = [];
  let activeInspections = 0;
  let diskLoaded = false;
  let loadDiskPromise: Promise<void> | undefined;
  let persistTail = Promise.resolve();

  const inspectLimited = async (input: NativeAcpModelInspectorInput): Promise<AgentCapabilityProbeResult> => {
    if (activeInspections >= maxConcurrent) {
      await new Promise<void>((resolve) => inspectionWaiters.push(resolve));
    } else {
      activeInspections += 1;
    }
    try {
      return await inspect(input);
    } finally {
      const next = inspectionWaiters.shift();
      if (next) next();
      else activeInspections -= 1;
    }
  };

  const ensureDiskLoaded = async (): Promise<void> => {
    if (diskLoaded) return;
    loadDiskPromise ??= (async () => {
      try {
        const parsed: unknown = JSON.parse(await readFile(cacheFile, "utf8"));
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          for (const [key, value] of Object.entries(parsed)) {
            const entry = storedEntry(value);
            if (entry && !cache.has(key)) cache.set(key, entry);
          }
        }
      } catch {
        // Missing, unreadable, or corrupt cache: probe live and replace it on success.
      } finally {
        diskLoaded = true;
      }
    })();
    await loadDiskPromise;
  };

  const persist = (): Promise<void> => {
    persistTail = persistTail.then(async () => {
      let temporary: string | undefined;
      try {
        const data = JSON.stringify(Object.fromEntries(cache));
        await mkdir(options.runtimeRoot, { recursive: true }).catch(() => undefined);
        temporary = `${cacheFile}.${process.pid}.${randomUUID()}.tmp`;
        await writeFile(temporary, data, "utf8");
        await rename(temporary, cacheFile);
      } catch {
        if (temporary) await unlink(temporary).catch(() => undefined);
      }
    });
    return persistTail;
  };

  return async (input) => {
    const requestedInstanceId = input.executionInstanceId === "local" ? options.instanceId : input.executionInstanceId;
    if (requestedInstanceId && requestedInstanceId !== options.instanceId) {
      throw Object.assign(new Error("remote capability probing must run on the target instance"), { code: "remote-unavailable" });
    }
    const owner = requestedInstanceId ?? options.instanceId;
    const key = cacheKey(options, input, owner);
    const configured = options.config?.agents?.[input.agent];
    const refresh = input.refresh === true;
    await ensureDiskLoaded();

    if (!refresh) {
      const cached = cache.get(key);
      if (cached) {
        const output = cacheOutput(cached, configured);
        if (output.ok && output.models.length > 0) return output;
      }
      const failed = failureCache.get(key);
      if (failed) {
        if (failed.expiresAt > now()) return failedOutput(failed.result, configured);
        failureCache.delete(key);
      }
    }

    const pending = inFlight.get(key);
    if (pending) return pending;

    const request = (async (): Promise<AgentCapabilityProbeResult> => {
      const outcome = await probe(input, options, inspectLimited, now);
      if (outcome.cacheEntry) {
        cache.delete(key);
        cache.set(key, outcome.cacheEntry);
        failureCache.delete(key);
        while (cache.size > maxEntries) {
          const oldestKey = cache.keys().next().value as string | undefined;
          if (oldestKey === undefined) break;
          cache.delete(oldestKey);
        }
        await persist();
      } else if (outcome.failure) {
        failureCache.set(key, { expiresAt: now() + failureTtlMs, result: outcome.failure });
      }
      return outcome.result;
    })();
    inFlight.set(key, request);
    try {
      return await request;
    } finally {
      inFlight.delete(key);
    }
  };
}

function cacheKey(
  options: AgentCapabilityProbeOptions,
  input: AgentCapabilityProbeRequest,
  owner: string,
): string {
  const configured = options.config?.agents?.[input.agent];
  const template = getAgentTemplate(input.agent);
  const fingerprint = {
    driver: input.driver ?? configured?.driver ?? template?.driver,
    settingsPolicy: input.settingsPolicy ?? configured?.settingsPolicy ?? template?.settingsPolicy,
    configuredLaunch: configured
      ? {
          driver: configured.driver,
          command: configured.command,
          argv: configured.argv,
          env: configured.env,
          settingsPolicy: configured.settingsPolicy,
        }
      : undefined,
    template: configured ? undefined : template,
    transport: options.config?.transport,
    agentCommand: input.agentCommand,
    acpxAgent: input.acpxAgent,
    rawCommand: input.rawCommand,
    agentArgv: input.agentArgv,
    agentProcessEnv: input.agentProcessEnv,
    identity: input.identity
      ? {
          driver: input.identity.driver,
          settingsPolicy: input.identity.settingsPolicy,
          launchDigest: input.identity.launchDigest,
          resolvedAgentCommandDigest: input.identity.resolvedAgentCommandDigest,
          adapterVersion: input.identity.adapterVersion,
          adapterRegistryDigest: input.identity.adapterRegistryDigest,
          authRevision: input.identity.authRevision,
        }
      : undefined,
  };
  let launchDigest = "";
  try {
    launchDigest = createHash("sha256").update(JSON.stringify(fingerprint) ?? "").digest("hex");
  } catch {
    launchDigest = randomUUID();
  }
  return createHash("sha256")
    .update(`${options.instanceId}\u0000${owner}\u0000${input.agent}\u0000${launchDigest}`)
    .digest("hex");
}

async function probe(
  input: AgentCapabilityProbeRequest,
  options: AgentCapabilityProbeOptions,
  inspect: (input: NativeAcpModelInspectorInput) => Promise<AgentCapabilityProbeResult>,
  now: () => number,
): Promise<ProbeOutcome> {
  const configured = options.config?.agents?.[input.agent];
  const template = configured ?? getAgentTemplate(input.agent);
  const driver = input.driver ?? template?.driver;
  const configModels = configuredModels(configured);
  const fallback = configModels.length > 0 ? successful(configModels, configured?.model) : undefined;
  if (!driver) {
    const failure: FailedProbe = { ok: false, failure: "unsupported", message: `unknown agent: ${input.agent}` };
    return { result: fallback ?? failure, failure };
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
    const failure: FailedProbe = { ok: false, failure: "transport", message: errorMessage(error) };
    return { result: fallback ?? failure, failure };
  }

  const resolved = resolveModelProbeLaunch(input.agent, {
    cwd: input.cwd,
    driver,
    ...(template?.settingsPolicy ?? input.settingsPolicy
      ? { settingsPolicy: template?.settingsPolicy ?? input.settingsPolicy }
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
    const failure: FailedProbe = { ok: false, failure: "unsupported", message: resolved.message };
    return { result: fallback ?? failure, failure };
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

  if (!inspected.ok) return { result: fallback ?? inspected, failure: inspected };

  const probedModels = inspected.models.map((model) => ({ ...model, source: model.source ?? "probe" }));
  const result: AgentCapabilityProbeResult = {
    ...inspected,
    models: mergeModels(configModels, probedModels),
    currentModelId: inspected.currentModelId ?? configured?.model,
  };
  return {
    result,
    cacheEntry: {
      models: probedModels,
      efforts: inspected.efforts,
      ...(inspected.currentEffort !== undefined ? { currentEffort: inspected.currentEffort } : {}),
      effortKnown: inspected.effortKnown === true,
      fetchedAt: now(),
    },
  };
}

function cacheOutput(
  entry: StoredCacheEntry,
  configured: AppConfig["agents"][string] | undefined,
): AgentCapabilityProbeResult {
  return {
    ok: true,
    models: mergeModels(configuredModels(configured), entry.models),
    efforts: entry.efforts,
    ...(entry.currentEffort !== undefined ? { currentEffort: entry.currentEffort } : {}),
    effortKnown: entry.effortKnown,
    ...(configured?.model ? { currentModelId: configured.model } : {}),
  };
}

function failedOutput(
  failure: FailedProbe,
  configured: AppConfig["agents"][string] | undefined,
): AgentCapabilityProbeResult {
  const models = configuredModels(configured);
  return models.length > 0 ? successful(models, configured?.model) : failure;
}

function mergeModels(
  configured: CapabilityModel[],
  inspected: ReadonlyArray<CapabilityModel>,
): CapabilityModel[] {
  const models = [...configured];
  const seen = new Set(models.map((model) => model.modelId));
  for (const model of inspected) {
    if (seen.has(model.modelId)) continue;
    seen.add(model.modelId);
    models.push({ ...model, source: model.source ?? "probe" });
  }
  return models;
}

function storedEntry(value: unknown): StoredCacheEntry | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const candidate = value as Record<string, unknown>;
  if (!Array.isArray(candidate.models) || !Array.isArray(candidate.efforts)) return undefined;
  if (typeof candidate.fetchedAt !== "number" || !Number.isFinite(candidate.fetchedAt)) return undefined;
  const models: CapabilityModel[] = [];
  for (const model of candidate.models) {
    if (!model || typeof model !== "object" || Array.isArray(model)) continue;
    const item = model as Record<string, unknown>;
    if (typeof item.modelId !== "string" || !item.modelId) continue;
    if (typeof item.name !== "string" || !item.name) continue;
    if (item.source !== undefined && typeof item.source !== "string") continue;
    models.push({
      modelId: item.modelId,
      name: item.name,
      ...(item.source !== undefined ? { source: item.source } : {}),
    });
  }
  return {
    models,
    efforts: candidate.efforts.filter((effort): effort is string => typeof effort === "string"),
    ...(typeof candidate.currentEffort === "string" ? { currentEffort: candidate.currentEffort } : {}),
    effortKnown: candidate.effortKnown === true,
    fetchedAt: candidate.fetchedAt,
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
