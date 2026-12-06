import { RpcError, defineRpc, s } from "@ganglion/xacpx-relay-protocol";

import type { Context } from "../context.js";
import { assertLocalInstance, type KernelPlugin } from "./shared.js";
import { WebShellService, WEB_SHELL_DOCS, type WebShellStatus } from "../../web-shell/web-shell.js";

import type { McpPlugin } from "./mcp-plugin.js";

export interface WebShellPluginOptions {
  stateDir?: string;
  localInstanceId?: string;
  mcp?: Pick<McpPlugin, "registerTool">;
  onApi?: (service: WebShellService) => void;
}

const instanceInput = { instanceId: s.string().max(200).optional() };
const statusRpc = defineRpc("plugin.web_shell.status", "web-shell", s.object(instanceInput), s.object({
  mode: s.enum("builtin", "custom"),
  activeDir: s.string().nullable(),
  previewDir: s.string().nullable(),
  webHome: s.string(),
  updatedAt: s.string().nullable(),
}));
const dirRpc = (name: string) => defineRpc(name, "web-shell", s.object({ ...instanceInput, dir: s.string().min(1).max(4096) }), s.object({
  mode: s.enum("builtin", "custom"),
  activeDir: s.string().nullable(),
  previewDir: s.string().nullable(),
  webHome: s.string(),
  updatedAt: s.string().nullable(),
}));
const activateRpc = dirRpc("plugin.web_shell.activate");
const previewRpc = dirRpc("plugin.web_shell.preview");
const resetRpc = defineRpc("plugin.web_shell.reset", "web-shell", s.object(instanceInput), s.object({
  mode: s.enum("builtin", "custom"),
  activeDir: s.string().nullable(),
  previewDir: s.string().nullable(),
  webHome: s.string(),
  updatedAt: s.string().nullable(),
}));
const scaffoldRpc = defineRpc("plugin.web_shell.scaffold", "web-shell", s.object({
  ...instanceInput,
  name: s.string().min(1).max(48).pattern(/^[a-z0-9][a-z0-9-]{0,47}$/),
  template: s.enum("minimal", "blank").optional(),
  activate: s.boolean().optional(),
}), s.object({
  dir: s.string(),
  files: s.array(s.string()).max(100),
  status: s.object({
    mode: s.enum("builtin", "custom"),
    activeDir: s.string().nullable(),
    previewDir: s.string().nullable(),
    webHome: s.string(),
    updatedAt: s.string().nullable(),
  }),
}));

export const webShellPlugin: KernelPlugin<WebShellPluginOptions> = async (ctx, options = {}) => {
  const service = new WebShellService({ stateDir: options.stateDir });
  const localInstanceId = options.localInstanceId ?? "local";
  options.onApi?.(service);
  const changed = async (status: WebShellStatus): Promise<WebShellStatus> => {
    ctx.emit("web-shell.changed", status);
    return status;
  };

  ctx.rpc.register(statusRpc, async (input) => {
    assertLocalInstance(input.instanceId, localInstanceId);
    return await service.status();
  });
  ctx.rpc.register(activateRpc, async (input) => {
    assertLocalInstance(input.instanceId, localInstanceId);
    return await changed(await service.activate(input.dir));
  });
  ctx.rpc.register(previewRpc, async (input) => {
    assertLocalInstance(input.instanceId, localInstanceId);
    return await changed(await service.preview(input.dir));
  });
  ctx.rpc.register(resetRpc, async (input) => {
    assertLocalInstance(input.instanceId, localInstanceId);
    return await changed(await service.reset());
  });
  ctx.rpc.register(scaffoldRpc, async (input) => {
    assertLocalInstance(input.instanceId, localInstanceId);
    const result = await service.scaffold({
      name: input.name,
      template: input.template,
      activate: input.activate,
    });
    return { ...result, status: await changed(result.status) };
  });

  if (options.mcp) {
    const mcp = options.mcp;
    const call = async <T>(fn: () => Promise<T>): Promise<T> => {
      try {
        return await fn();
      } catch (error) {
        if (error instanceof RpcError) throw error;
        throw new RpcError("web-shell-failed", error instanceof Error ? error.message : String(error));
      }
    };
    mcp.registerTool({ name: "web_shell_docs", description: "Read the Open Web Platform SDK, preview, rescue and Relay replacement guide", inputSchema: s.object({}).toJsonSchema() }, () => WEB_SHELL_DOCS);
    mcp.registerTool({ name: "web_shell_status", description: "Show the active, preview and built-in Web Shell state", inputSchema: s.object({}).toJsonSchema() }, () => call(() => service.status()));
    mcp.registerTool({ name: "web_shell_scaffold", description: "Create a zero-build Web Shell under <coreHome>/web", inputSchema: s.object({ name: s.string().min(1).max(48), template: s.enum("minimal", "blank").optional(), activate: s.boolean().optional() }).toJsonSchema() }, (raw) => {
      const input = s.object({ name: s.string().min(1).max(48), template: s.enum("minimal", "blank").optional(), activate: s.boolean().optional() }).parse(raw);
      return call(() => service.scaffold(input));
    });
    mcp.registerTool({ name: "web_shell_activate", description: "Activate a Web Shell directory containing index.html", inputSchema: s.object({ dir: s.string().min(1).max(4096) }).toJsonSchema() }, (raw) => {
      const input = s.object({ dir: s.string().min(1).max(4096) }).parse(raw);
      return call(() => service.activate(input.dir));
    });
    mcp.registerTool({ name: "web_shell_reset", description: "Return to the built-in Web Shell without deleting custom files", inputSchema: s.object({}).toJsonSchema() }, () => call(() => service.reset()));
  }
};
webShellPlugin.inject = ["rpc"] as const;
