import type {
  ChannelStartInput,
  ChannelStopReason,
  PublicControlService,
} from "xacpx/plugin-api";

import { parseWebChannelConfig, type WebChannelConfig } from "./config.js";
import { startLocalWebServer, type LocalWebServer } from "./server.js";

/**
 * Local workbench host.
 *
 * The browser talks to the kernel through `/api/rpc` and `/ws/rpc`; there is no
 * second control-event or transcript plane to project. Authentication, static
 * hosting and the RPC socket are all this channel owns.
 */
export class WebChannel {
  readonly id = "web";
  private server: LocalWebServer | null = null;
  private loggedIn = true;

  constructor(private readonly options: Record<string, unknown> = {}) {}

  isLoggedIn(): boolean {
    return this.loggedIn;
  }

  async login(): Promise<string> {
    this.loggedIn = true;
    return "web";
  }

  logout(): void {
    this.loggedIn = false;
  }

  async start(input: ChannelStartInput): Promise<void> {
    const config = parseWebChannelConfig(this.options);
    const webRoot = await resolveDashboard();
    this.server = await startLocalWebServer({
      config,
      port: config.port,
      ...(webRoot ? { webRoot } : {}),
      ...(input.rpcGateway ? { rpcGateway: input.rpcGateway } : {}),
      ...(input.getInstanceId ? { getInstanceId: input.getInstanceId } : {}),
      ...(input.terminalEnabled === undefined ? {} : { terminalEnabled: input.terminalEnabled }),
    });
    const actualPort = this.server.port;
    const host = config.host.includes(":") ? `[${config.host}]` : config.host;
    await input.logger.info?.("web.listening", `local web console at http://${host}:${actualPort}`, {
      host: config.host,
      port: actualPort,
    });
    if (!input.abortSignal.aborted) {
      await new Promise<void>((resolve) => {
        input.abortSignal.addEventListener("abort", () => resolve(), { once: true });
      });
    }
  }

  async stop(_reason?: ChannelStopReason): Promise<void> {
    await this.server?.close();
    this.server = null;
  }

  async notifyTaskCompletion(): Promise<void> {}
  async notifyTaskProgress(): Promise<void> {}
  async sendCoordinatorMessage(): Promise<void> {}

  config(): WebChannelConfig {
    return parseWebChannelConfig(this.options);
  }

  control(): PublicControlService | undefined {
    return undefined;
  }
}

async function resolveDashboard(): Promise<string | undefined> {
  try {
    const web = await import("@ganglion/xacpx-web");
    return typeof web.tryResolveWebRoot === "function" ? web.tryResolveWebRoot() : undefined;
  } catch {
    return undefined;
  }
}
