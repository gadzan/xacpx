import { CORE_RPCS, RpcError, type RuntimeStatus } from "@ganglion/xacpx-relay-protocol";

import type { KernelPlugin } from "./shared.js";

export interface RemoteAgent {
  name: string;
  /** Declared by the execution machine. A local same-named agent is never a fallback. */
  driver?: string;
  workspaces?: readonly string[];
  configured?: boolean;
  installed?: "builtin" | "yes" | "unknown";
  modelCandidates?: readonly string[];
}

export interface RemotePluginOptions {
  listInstances?: (includeOffline: boolean) => RuntimeStatus[] | Promise<RuntimeStatus[]>;
  /** The kernel's own instance, so local discovery never depends on a relay transport. */
  localInstance?: () => RuntimeStatus;
  /** The kernel's own configured agents, served only when executionInstanceId targets this instance. */
  localAgents?: () => readonly RemoteAgent[];
  /** Must query the target instance; missing means remote discovery is unavailable. */
  listAgents?: (executionInstanceId: string) => Promise<readonly RemoteAgent[]>;
}

/**
 * Remote execution data is execution-machine-owned. This block never fills a
 * missing driver or workspace from the owner's local catalog.
 */
export const remotePlugin: KernelPlugin<RemotePluginOptions> = (ctx, options = {}) => {
  ctx.rpc.register(CORE_RPCS["remote.instances.list"], async (input) => {
    const local = options.localInstance?.();
    const discovered = options.listInstances
      ? await options.listInstances(input.includeOffline === true)
      : [];
    const seen = new Set(local ? [local.instanceId] : []);
    const instances = [
      ...(local ? [local] : []),
      ...discovered.filter((instance) => {
        if (seen.has(instance.instanceId)) return false;
        seen.add(instance.instanceId);
        return true;
      }),
    ];
    return { instances: instances.filter((instance) => input.includeOffline === true || instance.online) };
  });

  ctx.rpc.register(CORE_RPCS["remote.agents.list"], async (input) => {
    const local = options.localInstance?.();
    const isLocalTarget = local !== undefined && input.executionInstanceId === local.instanceId;
    let agents: readonly RemoteAgent[];
    if (options.listAgents) {
      agents = await options.listAgents(input.executionInstanceId);
    } else if (isLocalTarget && options.localAgents) {
      agents = options.localAgents();
    } else {
      throw new RpcError("remote-unavailable", "remote agent discovery is unavailable");
    }
    return {
      agents: agents
        .filter((agent) => typeof agent.driver === "string" && agent.driver.length > 0)
        .map((agent) => ({
          name: agent.name,
          driver: agent.driver!,
          ...(agent.workspaces ? { workspaces: [...agent.workspaces] } : {}),
          ...(agent.configured !== undefined ? { configured: agent.configured } : {}),
          ...(agent.installed !== undefined ? { installed: agent.installed } : {}),
          ...(agent.modelCandidates ? { modelCandidates: [...agent.modelCandidates] } : {}),
        })),
    };
  });
};
remotePlugin.inject = ["rpc"];
