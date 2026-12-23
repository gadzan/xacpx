import { CORE_RPCS, RpcError } from "@ganglion/xacpx-relay-protocol";

import type { TerminalService } from "../ports/terminal-service.js";
import type { KernelPlugin } from "./shared.js";
import { assertLocalInstance, resolveLocalInstance } from "./shared.js";

export interface TerminalPluginOptions {
  localInstanceId?: string;
  /** Resolve the current identity after relay pairing without a Fiber reinstall. */
  getInstanceId?: () => string | undefined;
  terminal: TerminalService;
  /** cwd for a newly opened PTY; defaults to the daemon process cwd. */
  cwd?: string | ((input: { instanceId: string; threadId?: string }) => string);
  cols?: number;
  rows?: number;
}

/** Thin RPC block over the existing TerminalService; ownership stays in Cordis. */
export const terminalPlugin: KernelPlugin<TerminalPluginOptions> = (ctx, options) => {
  const active = new Set<string>();

  ctx.rpc.register(CORE_RPCS["terminal.open"], async (input) => {
    assertLocalInstance(input.instanceId, resolveLocalInstance(options));
    const cwd = typeof options.cwd === "function"
      ? options.cwd({ instanceId: input.instanceId, ...(input.threadId ? { threadId: input.threadId } : {}) })
      : options.cwd ?? process.cwd();
    const cols = input.cols ?? options.cols ?? 80;
    const rows = input.rows ?? options.rows ?? 24;
    const { terminalId } = options.terminal.create({
      cwd, cols, rows,
      ...(input.threadId ? { threadId: input.threadId } : {}),
      ...(input.exclusive === true ? { exclusive: true } : {}),
    });
    active.add(terminalId);
    return { terminalId, generation: "1", cols, rows };
  });

  ctx.rpc.register(CORE_RPCS["terminal.input"], async (input) => {
    assertLocalInstance(input.instanceId, resolveLocalInstance(options));
    if (!active.has(input.terminalId)) throw new RpcError("unknown-terminal", "terminal is not open");
    options.terminal.write(input.terminalId, Buffer.from(input.dataBase64, "base64").toString("utf8"));
    return { ok: true as const };
  });

  ctx.rpc.register(CORE_RPCS["terminal.resize"], async (input) => {
    assertLocalInstance(input.instanceId, resolveLocalInstance(options));
    if (!active.has(input.terminalId)) throw new RpcError("unknown-terminal", "terminal is not open");
    options.terminal.resize(input.terminalId, input.cols, input.rows);
    return { ok: true as const };
  });

  ctx.rpc.register(CORE_RPCS["terminal.close"], async (input) => {
    assertLocalInstance(input.instanceId, resolveLocalInstance(options));
    options.terminal.close(input.terminalId);
    active.delete(input.terminalId);
    return { ok: true as const };
  });

  ctx.effect(() => () => {
    for (const terminalId of active) options.terminal.close(terminalId);
    active.clear();
  }, "terminal-plugin");
};
terminalPlugin.inject = ["rpc"];
