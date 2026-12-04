import { RpcError } from "@ganglion/xacpx-relay-protocol";

import type { DesktopHost, DesktopPluginOptions } from "../plugins/desktop-plugin";

export interface DesktopPortOptions {
  localInstanceId: string;
  host?: DesktopHost;
}

/** Desktop stream ownership is injected; without a host the RPCs fail closed. */
export function createDesktopPort(input: DesktopPortOptions): DesktopPluginOptions {
  return {
    localInstanceId: input.localInstanceId,
    host: input.host ?? {
      open: () => { throw new RpcError("desktop-unavailable", "desktop support is not configured for this kernel"); },
      close: async () => {},
    },
  };
}
