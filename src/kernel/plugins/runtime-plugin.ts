import { CORE_RPCS, RpcError, type JsonValue, type RuntimeStatus } from "@ganglion/xacpx-relay-protocol";

import type { AgentCapabilityProbeRequest, AgentCapabilityProbeResult, AgentCommand } from "../../transport/types.js";
import type { RuntimeEngineLike } from "../runtime-service.js";
import type { KernelPlugin } from "./shared.js";
import { assertLocalInstance } from "./shared.js";

export interface RuntimePluginOptions {
  instanceId?: string;
  driver?: string;
  capabilities?: readonly string[];
  /** Resolve the workspace id in the RPC to the cwd the capability probe needs. */
  workspaceCwd?: (workspace: string) => string | Promise<string>;
  /** Cold capability probe; production supplies the active transport's probe. */
  probe?: (input: AgentCapabilityProbeRequest) => Promise<AgentCapabilityProbeResult>;
  /** Adapter commands are not part of a capability probe; production supplies its own cache. */
  commands?: (input: AgentCapabilityProbeRequest) => Promise<AgentCommand[] | undefined> | AgentCommand[] | undefined;
  /** Runtime status producer; defaults to a local online snapshot with no advertised capabilities. */
  status?: (instanceId: string) => RuntimeStatus | Promise<RuntimeStatus>;
}

interface ProbeCapableEngine extends RuntimeEngineLike {
  probeAgentCapabilities?: (input: AgentCapabilityProbeRequest) => Promise<AgentCapabilityProbeResult>;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Runtime discovery is a kernel block: the engine owns execution, this block
 * owns only the read-only model/capability/health projections.
 */
export const runtimePlugin: KernelPlugin<RuntimePluginOptions> = (ctx, options = {}) => {
  const engine = ctx.runtimeEngine.engine as ProbeCapableEngine;
  const cwdFor = async (workspace: string): Promise<string> => options.workspaceCwd
    ? await options.workspaceCwd(workspace)
    : workspace;

  const probe = async (input: {
    instanceId: string;
    executionInstanceId?: string;
    agent: string;
    workspace: string;
    refresh?: boolean;
  }): Promise<AgentCapabilityProbeResult> => {
    const requestedInstanceId = input.executionInstanceId === "local" ? options.instanceId : input.executionInstanceId;
    if (requestedInstanceId && options.instanceId && requestedInstanceId !== options.instanceId) {
      throw new RpcError("remote-unavailable", "capability probing must run on the target execution instance");
    }
    try {
      const request: AgentCapabilityProbeRequest = {
        agent: input.agent,
        cwd: await cwdFor(input.workspace),
        ...(input.executionInstanceId ? { executionInstanceId: input.executionInstanceId } : {}),
        ...(input.refresh !== undefined ? { refresh: input.refresh } : {}),
      };
      if (options.probe) return await options.probe(request);
      if (engine.probeAgentCapabilities) return await engine.probeAgentCapabilities(request);
      return { ok: false, failure: "unsupported", message: "this runtime has no cold capability probe" };
    } catch (error) {
      if ((error as { code?: unknown }).code === "remote-unavailable") {
        throw new RpcError("remote-unavailable", messageOf(error));
      }
      return { ok: false, failure: "transport", message: messageOf(error) };
    }
  };

  ctx.rpc.register(CORE_RPCS["runtime.models.get"], async (input) => {
    assertLocalInstance(input.instanceId, options.instanceId);
    const result = await probe(input);
    if (!result.ok) throw new RpcError("runtime-probe-unavailable", result.message);
    return {
      models: result.models.map((model) => ({
        modelId: model.modelId,
        ...(model.name ? { name: model.name } : {}),
        source: model.source ?? "probe",
      })),
    };
  });

  ctx.rpc.register(CORE_RPCS["runtime.capabilities.get"], async (input) => {
    assertLocalInstance(input.instanceId, options.instanceId);
    const result = await probe(input);
    if (!result.ok) throw new RpcError("runtime-probe-unavailable", result.message);
    const commands = typeof options.commands === "function"
      ? await options.commands({
          agent: input.agent,
          cwd: await cwdFor(input.workspace),
          ...(input.executionInstanceId ? { executionInstanceId: input.executionInstanceId } : {}),
        })
      : options.commands;
    const commandRecord: Record<string, JsonValue> = commands
      ? { items: commands as unknown as JsonValue }
      : {};
    return {
      models: result.models.map((model) => ({
        modelId: model.modelId,
        ...(model.name ? { name: model.name } : {}),
        source: model.source ?? "probe",
      })),
      efforts: {
        available: result.efforts,
        ...(result.currentEffort !== undefined ? { current: result.currentEffort } : {}),
        known: result.effortKnown === true,
      },
      commands: commandRecord,
    };
  });

  ctx.rpc.register(CORE_RPCS["runtime.health.get"], async (input) => {
    assertLocalInstance(input.instanceId, options.instanceId);
    const status = options.status
      ? await options.status(input.instanceId)
      : {
          instanceId: input.instanceId,
          online: true,
          capabilities: [...(options.capabilities ?? [])],
          ...(options.driver ? { driver: options.driver } : {}),
        };
    return { status };
  });
};
runtimePlugin.inject = ["rpc", "runtimeEngine"];
