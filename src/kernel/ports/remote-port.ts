import type { RuntimeStatus } from "@ganglion/xacpx-relay-protocol";

import type { RemoteAgent, RemotePluginOptions } from "../plugins/remote-plugin";

export interface RemotePortHost {
  instances?(includeOffline: boolean): RuntimeStatus[] | Promise<RuntimeStatus[]>;
  agents?(executionInstanceId: string): readonly RemoteAgent[] | Promise<readonly RemoteAgent[]>;
}

/** Remote discovery stays execution-machine-owned; absent callbacks register the RPCs but fail closed. */
export function createRemotePort(host: RemotePortHost = {}): RemotePluginOptions {
  return {
    ...(host.instances ? { listInstances: (includeOffline) => Promise.resolve(host.instances!(includeOffline)) } : {}),
    ...(host.agents ? { listAgents: async (id) => await host.agents!(id) } : {}),
  };
}
