import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { defineRpc, RpcError, s } from "@ganglion/xacpx-relay-protocol";
import { expect, test } from "bun:test";

import { bootXacpxKernel } from "../../../src/kernel/bootstrap.js";
import { McpPlugin } from "../../../src/kernel/plugins/mcp-plugin.js";

test("Plugin Authoring MCP tools scaffold, validate, install, and unload cleanly", async () => {
  const root = mkdtempSync(join(tmpdir(), "xacpx-plugin-authoring-"));
  const calls: Array<{ name: string; input: unknown }> = [];
  let reloadError: RpcError | undefined;
  const boot = await bootXacpxKernel({
    dbPath: join(root, "xacpx.sqlite"),
    stateDir: root,
    instanceId: "i1",
    workspaces: [],
    runtime: { createEngine: () => ({ start() {}, async dispose() {}, async prompt() { return { text: "ok" }; }, async cancel() { return { cancelled: true, message: "cancelled" }; } }) },
    schedulerPlugin: false,
    mcpPlugin: false,
    marketPlugin: false,
  });

  try {
    const mock = (name: string, handler: (input: unknown) => unknown) => {
      boot.rpc.register(defineRpc(name, "market", s.json(), s.json()), (input) => {
        calls.push({ name, input });
        return handler(input);
      });
    };
    mock("plugin.market.install", () => ({ plugin: { id: "demo-plugin", installed: true } }));
    mock("plugin.market.reload", () => {
      if (reloadError) throw reloadError;
      return { plugin: { id: "demo-plugin", enabled: true } };
    });
    mock("plugin.market.uninstall", () => ({ pluginId: "demo-plugin", uninstalled: true }));
    mock("plugin.market.catalog", () => ({ items: [] }));

    const mcpFiber = await boot.plugin(McpPlugin, { instanceId: "i1", xacpxHome: join(root, "xacpx") });
    const mcp = boot.mcp;
    const call = async (name: string, input: unknown) => {
      const result = await mcp.callTool(name, input, { instanceId: "i1" });
      return { result, value: result.isError ? undefined : JSON.parse(result.content[0]!.text) };
    };
    const callError = async (name: string, input: unknown) => {
      const result = await mcp.callTool(name, input, { instanceId: "i1" });
      expect(result.isError).toBe(true);
      return JSON.parse(result.content[0]!.text) as { error: { code: string; message: string } };
    };

    try {
      expect(mcp.listTools().map((tool) => tool.name)).toEqual(expect.arrayContaining([
        "plugin_sdk_docs",
        "plugin_scaffold",
        "plugin_install_local",
        "plugin_reload",
        "plugin_uninstall",
        "plugin_list",
      ]));

      const docs = (await call("plugin_sdk_docs", {})).value as { docs: string };
      expect(docs.docs).toContain("topbar.left");
      expect(docs.docs).toContain("workbench.view");
      expect(docs.docs).toContain("export default function activate(ui)");
      expect(docs.docs).toContain("ctx.rpc.register");
      expect(docs.docs).toContain("xacpx plugin remove");

      const minimal = (await call("plugin_scaffold", { id: "minimal-plugin", name: "Minimal" })).value as { path: string; files: string[] };
      expect(minimal.files).toHaveLength(3);
      expect(JSON.parse(readFileSync(join(minimal.path, "xacpx-plugin.json"), "utf8"))).toMatchObject({
        server: "server.mjs",
        web: "web.js",
      });

      const scaffold = (await call("plugin_scaffold", {
        id: "demo-plugin",
        name: "Demo",
        description: "demo description",
        includeServer: true,
        includeWeb: true,
        includeStyle: true,
      })).value as { path: string; files: string[] };
      expect(scaffold.path).toBe(join(root, "xacpx", "plugins", "local", "demo-plugin"));
      expect(scaffold.files).toHaveLength(4);
      for (const file of scaffold.files) expect(existsSync(file)).toBe(true);
      const manifest = JSON.parse(readFileSync(join(scaffold.path, "xacpx-plugin.json"), "utf8"));
      expect(manifest).toMatchObject({
        id: "demo-plugin",
        name: "Demo",
        version: "0.1.0",
        server: "server.mjs",
        web: "web.js",
        style: "style.css",
      });
      expect(readFileSync(join(scaffold.path, "web.js"), "utf8")).toContain("export default function activate(ui)");
      expect(readFileSync(join(scaffold.path, "server.mjs"), "utf8")).toContain("ctx.mcp.registerTool");
      const webModule = await import(`${pathToFileURL(join(scaffold.path, "web.js")).href}?t=${Date.now()}`);
      expect(typeof webModule.default).toBe("function");
      expect(webModule.activate).toBe(webModule.default);
      const serverModule = await import(`${pathToFileURL(join(scaffold.path, "server.mjs")).href}?t=${Date.now()}`);
      expect(serverModule.default.inject).toEqual(["commands", "mcp"]);

      const installed = (await call("plugin_install_local", { path: scaffold.path, enable: false })).value;
      expect(installed).toEqual({ plugin: { id: "demo-plugin", installed: true } });
      expect(calls.at(-1)).toEqual({
        name: "plugin.market.install",
        input: { source: { kind: "local", path: scaffold.path }, enable: false },
      });

      expect((await call("plugin_reload", { pluginId: "demo-plugin" })).value).toEqual({ plugin: { id: "demo-plugin", enabled: true } });
      expect(calls.at(-1)).toEqual({ name: "plugin.market.reload", input: { pluginId: "demo-plugin" } });
      expect((await call("plugin_uninstall", { pluginId: "demo-plugin", purgeFiles: true })).value).toEqual({ pluginId: "demo-plugin", uninstalled: true });
      expect(calls.at(-1)).toEqual({ name: "plugin.market.uninstall", input: { pluginId: "demo-plugin", purgeFiles: true } });
      expect((await call("plugin_list", {})).value).toEqual({ items: [] });

      const traversal = await callError("plugin_scaffold", { id: "../escape", name: "Escape" });
      expect(traversal.error.code).toBe("schema-error");
      expect(existsSync(join(root, "xacpx", "plugins", "escape"))).toBe(false);

      const before = calls.length;
      const invalidPath = await callError("plugin_install_local", { path: join(root, "missing") });
      expect(invalidPath.error.code).toBe("invalid-plugin-path");
      expect(calls).toHaveLength(before);

      const badRoot = join(root, "bad-plugin");
      mkdirSync(badRoot);
      writeFileSync(join(root, "outside.js"), "export default 1;\n");
      writeFileSync(join(badRoot, "xacpx-plugin.json"), JSON.stringify({ id: "bad-plugin", name: "Bad", version: "0.1.0", web: "../outside.js" }));
      const escaping = await callError("plugin_install_local", { path: badRoot });
      expect(escaping.error.code).toBe("plugin-file-outside-root");
      expect(calls).toHaveLength(before);

      const malformedRoot = join(root, "malformed-plugin");
      mkdirSync(malformedRoot);
      writeFileSync(join(malformedRoot, "xacpx-plugin.json"), "{");
      const malformed = await callError("plugin_install_local", { path: malformedRoot });
      expect(malformed.error.code).toBe("invalid-plugin-manifest");
      expect(calls).toHaveLength(before);

      const missingRoot = join(root, "missing-plugin");
      mkdirSync(missingRoot);
      writeFileSync(join(missingRoot, "xacpx-plugin.json"), JSON.stringify({ id: "missing-plugin", name: "Missing", version: "0.1.0", web: "missing.js" }));
      const missing = await callError("plugin_install_local", { path: missingRoot });
      expect(missing.error.code).toBe("missing-plugin-file");
      expect(calls).toHaveLength(before);

      reloadError = new RpcError("market-boom", "reload failed");
      const failed = await callError("plugin_reload", { pluginId: "demo-plugin" });
      expect(failed.error).toEqual({ code: "market-boom", message: "reload failed" });
    } finally {
      await mcpFiber.dispose();
    }

    expect(mcp.listTools()).toEqual([]);
    expect(boot.rpc.has("plugin.mcp.list")).toBe(false);
    expect(boot.rpc.has("plugin.mcp.call")).toBe(false);
  } finally {
    await boot.stop();
    for (let attempt = 0; attempt < 20; attempt += 1) {
      try {
        rmSync(root, { recursive: true, force: true });
        break;
      } catch {
        await Bun.sleep(25);
      }
    }
  }
}, 15_000);
