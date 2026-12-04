import { CORE_RPCS, RpcError, type RuntimeStatus } from "@ganglion/xacpx-relay-protocol";

import type { KernelPlugin } from "./shared.js";

export interface RemoteAgent {
  name: string;
  /** Declared by the execution machine. A local same-named agent is never a fallback. */
  driver?: string;
  workspaces?: readonly string[];
}

export interface RemotePluginOptions {
  listInstances?: (includeOffline: boolean) => RuntimeStatus[] | Promise<RuntimeStatus[]>;
  /** Must query the target instance; missing means remote discovery is unavailable. */
  listAgents?: (executionInstanceId: string) => Promise<readonly RemoteAgent[]>;
}

/**
 * Remote execution data is execution-machine-owned. This block never fills a
 * missing driver or workspace from the owner's local catalog.
 */
export const remotePlugin: KernelPlugin<RemotePluginOptions> = (ctx, options = {}) => {
  ctx.rpc.register(CORE_RPCS["remote.instances.list"], async (input) => {
    if (!options.listInstances) return { instances: [] };
    const instances = await options.listInstances(input.includeOffline === true);
    return { instances: instances.filter((instance) => input.includeOffline === true || instance.online) };
  });

  ctx.rpc.register(CORE_RPCS["remote.agents.list"], async (input) => {
    if (!options.listAgents) {
      throw new RpcError("remote-unavailable", "remote agent discovery is unavailable");
    }
    const agents = await options.listAgents(input.executionInstanceId);
    return {
      agents: agents
        .filter((agent) => typeof agent.driver === "string" && agent.driver.length > 0)
        .map((agent) => ({
          name: agent.name,
          driver: agent.driver!,
          ...(agent.workspaces ? { workspaces: [...agent.workspaces] } : {}),
        })),
    };
  });
};
remotePlugin.inject = ["rpc"];
