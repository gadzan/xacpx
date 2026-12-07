import { RpcError } from "@ganglion/xacpx-relay-protocol";

import { createTerminalEventBus, createTerminalService, type TerminalEventBus, type TerminalService } from "./terminal-service";
import type { TerminalPluginOptions } from "../plugins/terminal-plugin";

export interface TerminalPortInput {
  localInstanceId: string;
  enabled?: boolean;
  service?: TerminalService;
  bus?: TerminalEventBus;
  cwd?: string | ((input: { instanceId: string; threadId?: string }) => string);
  cols?: number;
  rows?: number;
  idleTimeoutSeconds?: number;
  shell?: () => string | undefined;
}

export interface TerminalPort {
  readonly enabled: boolean;
  options: TerminalPluginOptions;
  bus?: TerminalEventBus;
  dispose(): void;
}

function unavailableService(): TerminalService {
  const fail = (): never => {
    throw new RpcError("terminal-unavailable", "terminal support is not configured for this kernel");
  };
  return {
    create: fail,
    attach: fail,
    write: fail,
    resize: fail,
    close: () => {},
    disposeAll: () => {},
  };
}

/** A real PTY host when enabled, otherwise the RPCs stay registered but fail closed. */
export function createTerminalPort(input: TerminalPortInput): TerminalPort {
  if (input.service) {
    return {
      enabled: true,
      options: terminalOptions(input, input.service),
      ...(input.bus ? { bus: input.bus } : {}),
      dispose: () => input.service?.disposeAll(),
    };
  }
  if (input.enabled !== true) {
    return { enabled: false, options: terminalOptions(input, unavailableService()), dispose: () => {} };
  }

  const bus = createTerminalEventBus();
  const service = createTerminalService({
    events: bus,
    idleTimeoutSeconds: () => input.idleTimeoutSeconds ?? 900,
    ...(input.shell ? { shell: input.shell } : {}),
  });
  return {
    enabled: true,
    options: terminalOptions(input, service),
    bus,
    dispose: () => service.disposeAll(),
  };
}

function terminalOptions(input: TerminalPortInput, terminal: TerminalService): TerminalPluginOptions {
  return {
    localInstanceId: input.localInstanceId,
    terminal,
    ...(input.cwd !== undefined ? { cwd: input.cwd } : {}),
    ...(input.cols !== undefined ? { cols: input.cols } : {}),
    ...(input.rows !== undefined ? { rows: input.rows } : {}),
  };
}
