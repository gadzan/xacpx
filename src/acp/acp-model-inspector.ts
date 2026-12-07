import { createHash } from "node:crypto";

import type { SessionConfigOption, SessionConfigSelectOptions } from "@agentclientprotocol/sdk";

import { createAcpClient } from "./acp-client";
import type { AgentCapabilityProbeResult } from "../transport/types";
import type { AcpClientFactory, NativeAcpClient } from "./native-acp-runtime";

export const NATIVE_ACP_MODEL_INSPECT_TIMEOUT_MS = 75_000;
export const NATIVE_ACP_MODEL_INSPECT_NPX_TIMEOUT_MS = 120_000;
export const ACP_MODEL_INSPECT_TIMEOUT_MS = NATIVE_ACP_MODEL_INSPECT_TIMEOUT_MS;
export const ACP_MODEL_INSPECT_NPX_TIMEOUT_MS = NATIVE_ACP_MODEL_INSPECT_NPX_TIMEOUT_MS;

export function isNpxBasedAgentCommand(agentCommand: readonly string[]): boolean {
  const first = agentCommand[0] ?? "";
  const base = first.split(/[\\/]/u).pop() ?? first;
  return base === "npx" || base === "npx.cmd" || base === "npx.exe";
}

export function resolveNativeAcpModelInspectTimeoutMs(
  agentCommand: readonly string[],
  timeoutMs?: number,
): number {
  return timeoutMs
    ?? (isNpxBasedAgentCommand(agentCommand)
      ? NATIVE_ACP_MODEL_INSPECT_NPX_TIMEOUT_MS
      : NATIVE_ACP_MODEL_INSPECT_TIMEOUT_MS);
}

export interface NativeAcpModelInspectorInput {
  agentCommand: readonly string[];
  cwd: string;
  agentProcessEnv?: Record<string, string>;
  agentProcessEnvAllow?: readonly string[];
  agentProcessEnvBlock?: readonly string[];
  signal?: AbortSignal;
  timeoutMs?: number;
}

export interface NativeAcpModelInspectorDeps {
  clientFactory?: AcpClientFactory;
  log?: (message: string) => void;
}

interface ModelSnapshot {
  currentModelId?: string;
  availableModels: Array<{ modelId: string; name: string }>;
  advertisedCount: number;
}

export async function inspectNativeAcpModels(
  input: NativeAcpModelInspectorInput,
  deps: NativeAcpModelInspectorDeps = {},
): Promise<AgentCapabilityProbeResult> {
  const digest = createHash("sha256")
    .update(JSON.stringify({ argv: input.agentCommand, cwd: input.cwd }))
    .digest("hex")
    .slice(0, 8);
  const timeoutMs = resolveNativeAcpModelInspectTimeoutMs(input.agentCommand, input.timeoutMs);
  let client: NativeAcpClient | undefined;
  let factoryPromise: Promise<NativeAcpClient> | undefined;
  let timedOut = false;
  let removeAbortListener = (): void => {};
  let timer: ReturnType<typeof setTimeout> | undefined;
  let result: AgentCapabilityProbeResult;
  let status: string;

  try {
    if (input.signal?.aborted) throw abortError();
    const factory = deps.clientFactory ?? createAcpClient;
    factoryPromise = Promise.resolve(factory({
      command: input.agentCommand[0]!,
      args: input.agentCommand.slice(1),
      cwd: input.cwd,
      // A cold probe is its own scope: it must never be mistaken for a live
      // Runtime session in the agent-root lease evidence.
      processLaunchScope: { kind: "runtime-probe", agent: input.agentCommand[0]! },
      ...(input.agentProcessEnv ? { agentProcessEnv: input.agentProcessEnv } : {}),
      ...(input.agentProcessEnvAllow ? { agentProcessEnvAllow: input.agentProcessEnvAllow } : {}),
      ...(input.agentProcessEnvBlock ? { agentProcessEnvBlock: input.agentProcessEnvBlock } : {}),
    }));
    let rejectInterruption!: (error: unknown) => void;
    const interruption = new Promise<never>((_resolve, reject) => { rejectInterruption = reject; });
    const onAbort = (): void => rejectInterruption(abortError());
    input.signal?.addEventListener("abort", onAbort, { once: true });
    removeAbortListener = () => input.signal?.removeEventListener("abort", onAbort);
    timer = setTimeout(() => {
      timedOut = true;
      rejectInterruption(timeoutError());
    }, timeoutMs);

    client = await Promise.race([factoryPromise, interruption]);
    await Promise.race([client.initialize(), interruption]);
    const response = await Promise.race([client.newSession({ cwd: input.cwd, mcpServers: [] }), interruption]);
    const parsed = parseSessionSnapshot(response.configOptions, response);
    if (parsed.models === undefined) {
      if (parsed.efforts.length > 0 || parsed.currentEffort || parsed.effortKnown) {
        status = "ready";
        result = {
          ok: true,
          models: [],
          efforts: parsed.efforts,
          ...(parsed.currentEffort ? { currentEffort: parsed.currentEffort } : {}),
          ...(parsed.effortKnown ? { effortKnown: true } : {}),
        };
      } else {
        status = "unsupported";
        result = {
          ok: false,
          failure: "unsupported",
          message: "the adapter started but did not advertise any models",
        };
      }
    } else if (parsed.models.availableModels.length === 0 && parsed.models.advertisedCount > 0) {
      status = "transport";
      result = {
        ok: false,
        failure: "transport",
        message: "the adapter advertised models the probe could not parse",
      };
    } else {
      status = parsed.models.availableModels.length === 0 ? "empty" : "ready";
      result = {
        ok: true,
        models: parsed.models.availableModels,
        ...(parsed.models.currentModelId ? { currentModelId: parsed.models.currentModelId } : {}),
        efforts: parsed.efforts,
        ...(parsed.currentEffort ? { currentEffort: parsed.currentEffort } : {}),
        ...(parsed.effortKnown ? { effortKnown: true } : {}),
      };
    }
  } catch (error) {
    const failure = classifyInspectorError(error, input.signal, timedOut);
    status = failure;
    const message = inspectorMessage(error, failure);
    result = {
      ok: false,
      failure,
      message: failure === "timeout" && isNpxBasedAgentCommand(input.agentCommand)
        ? `${message} (npx cold start; preinstall the adapter and retry)`
        : message,
    };
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    removeAbortListener();
    if (client) await client.close().catch(() => {});
    else if (factoryPromise) void factoryPromise.then((lateClient) => lateClient.close()).catch(() => {});
  }

  deps.log?.(`native-acp-model-inspector ${digest} ${status}`);
  return result;
}

function parseSessionSnapshot(
  configOptions: SessionConfigOption[] | null | undefined,
  response: unknown,
): {
  models?: ModelSnapshot & { advertisedCount: number };
  efforts: string[];
  currentEffort?: string;
  effortKnown?: true;
} {
  const options = configOptions ?? [];
  const modelOption = selectConfigOption(options, "model");
  const effortOption = selectConfigOption(options, "thought_level");
  const efforts = effortOption?.type === "select"
    ? flattenSelectOptions(effortOption.options).map((option) => option.value.trim()).filter(Boolean)
    : [];
  const currentEffort = effortOption?.type === "select" && typeof effortOption.currentValue === "string"
    ? effortOption.currentValue.trim() || undefined
    : undefined;

  if (modelOption?.type === "select") {
    const flat = flattenSelectOptions(modelOption.options);
    const advertisedCount = flat.length;
    const availableModels = flat.flatMap((option) => {
      const modelId = option.value.trim();
      if (!modelId) return [];
      return [{ modelId, name: option.name.trim() || modelId }];
    });
    return {
      models: {
        availableModels,
        advertisedCount,
        ...(typeof modelOption.currentValue === "string" && modelOption.currentValue.trim()
          ? { currentModelId: modelOption.currentValue.trim() }
          : {}),
      },
      efforts,
      ...(currentEffort ? { currentEffort } : {}),
      ...(effortOption ? { effortKnown: true as const } : {}),
    };
  }

  const legacy = legacyModelSnapshot(response);
  if (legacy) {
    return {
      models: legacy,
      efforts,
      ...(currentEffort ? { currentEffort } : {}),
      ...(effortOption ? { effortKnown: true as const } : {}),
    };
  }
  return {
    efforts,
    ...(currentEffort ? { currentEffort } : {}),
    ...(effortOption ? { effortKnown: true as const } : {}),
  };
}

/** Flatten `Array<Option> | Array<Group>` into plain options. */
function flattenSelectOptions(
  options: SessionConfigSelectOptions,
): Array<{ value: string; name: string }> {
  const out: Array<{ value: string; name: string }> = [];
  for (const entry of options as Array<Record<string, unknown>>) {
    if (entry && typeof entry === "object" && "group" in entry && Array.isArray((entry as { options?: unknown }).options)) {
      for (const inner of (entry as { options: Array<Record<string, unknown>> }).options) {
        if (inner && typeof inner.value === "string") {
          out.push({ value: inner.value, name: typeof inner.name === "string" ? inner.name : inner.value });
        }
      }
    } else if (entry && typeof entry.value === "string") {
      out.push({ value: entry.value as string, name: typeof entry.name === "string" ? (entry.name as string) : (entry.value as string) });
    }
  }
  return out;
}

function selectConfigOption(
  options: SessionConfigOption[],
  category: "model" | "thought_level",
): SessionConfigOption | undefined {
  let selected: SessionConfigOption | undefined;
  let selectedPriority = -1;
  for (const option of options) {
    if (option.type !== "select") continue;
    const categoryMatch = option.category === category;
    const idMatch = category === "model" ? option.id === "model" : option.id === "effort";
    const priority = categoryMatch ? (idMatch ? 2 : 1) : (idMatch ? 1 : 0);
    if (priority <= 0 || priority <= selectedPriority) continue;
    selected = option;
    selectedPriority = priority;
  }
  return selected;
}

function legacyModelSnapshot(response: unknown): ModelSnapshot | undefined {
  if (!response || typeof response !== "object" || !("models" in response)) return;
  const models = response.models;
  if (!models || typeof models !== "object" || !("availableModels" in models) || !Array.isArray(models.availableModels)) return;
  const availableModels = models.availableModels.flatMap((entry: unknown) => {
    if (!entry || typeof entry !== "object") return [];
    const model = entry as { modelId?: unknown; name?: unknown };
    if (typeof model.modelId !== "string" || !model.modelId.trim()) return [];
    const modelId = model.modelId.trim();
    return [{ modelId, name: typeof model.name === "string" && model.name.trim() ? model.name.trim() : modelId }];
  });
  const currentModelId = "currentModelId" in models && typeof models.currentModelId === "string"
    ? models.currentModelId.trim() || undefined
    : undefined;
  return { availableModels, advertisedCount: models.availableModels.length, ...(currentModelId ? { currentModelId } : {}) };
}

function classifyInspectorError(
  error: unknown,
  signal: AbortSignal | undefined,
  timedOut: boolean,
): "unauthenticated" | "timeout" | "transport" | "unsupported" {
  const message = error instanceof Error ? error.message : String(error);
  if (timedOut || (error instanceof Error && error.name === "TimeoutError") || /timed out/i.test(message)) return "timeout";
  if (signal?.aborted || (error instanceof Error && error.name === "AbortError")) return "transport";
  if (/AUTH_REQUIRED|auth required|authentication required|not authenticated|login required/i.test(message)) {
    return "unauthenticated";
  }
  if (/did not advertise model support|no models|cannot enumerate/i.test(message)) return "unsupported";
  return "transport";
}

function inspectorMessage(
  error: unknown,
  failure: "unauthenticated" | "timeout" | "transport" | "unsupported",
): string {
  if (failure === "timeout") return "the model inspection timed out before the adapter advertised models";
  if (failure === "unauthenticated") return "the adapter requires authentication before it can list models";
  if (failure === "unsupported") return "the adapter cannot enumerate models";
  const raw = error instanceof Error ? error.message : String(error);
  if (/abort/i.test(raw)) return "the model inspection was aborted before the adapter advertised models";
  const detail = raw.trim().slice(0, 400);
  return detail || "model inspection failed";
}

function abortError(): Error {
  const error = new Error("model inspection aborted");
  error.name = "AbortError";
  return error;
}

function timeoutError(): Error {
  const error = new Error("model inspection timed out");
  error.name = "TimeoutError";
  return error;
}
