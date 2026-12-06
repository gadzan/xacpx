import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, test } from "bun:test";

import { bootXacpxKernel } from "../../../src/kernel/bootstrap.js";

function cleanup(path: string) { for (let i = 0; i < 40; i++) { try { rmSync(path, { recursive: true, force: true }); return; } catch { Bun.sleepSync(25); } } }

test("web shell plugin exposes five RPCs, five MCP tools, live status and schema introspection", async () => {
  const root = mkdtempSync(join(tmpdir(), "xacpx-web-shell-plugin-"));
  const shell = join(root, "custom");
  mkdirSync(shell, { recursive: true });
  writeFileSync(join(shell, "index.html"), "<!doctype html><html><head></head><body>custom</body></html>");
  const kernel = await bootXacpxKernel({
    dbPath: ":memory:",
    stateDir: root,
    instanceId: "i1",
    workspaces: [],
    runtime: { createEngine: () => ({ start() {}, async dispose() {}, async prompt() { return { text: "ok" }; }, async cancel() { return { cancelled: true, message: "cancelled" }; } }) },
    schedulerPlugin: false,
  });
  try {
    const call = (name: string, input: unknown = {}) => kernel.rpcGateway.dispatch(name, input);
    expect(await call("plugin.web_shell.status", { instanceId: "i1" })).toMatchObject({ mode: "builtin", webHome: join(root, "web") });
    const scaffold = await call("plugin.web_shell.scaffold", { instanceId: "i1", name: "demo-shell", template: "minimal", activate: false }) as { dir: string; files: string[]; status: { previewDir: string } };
    expect(scaffold.files).toEqual(["index.html", "app.js", "style.css"]);
    expect(scaffold.status.previewDir).toBe(scaffold.dir);
    expect(await call("plugin.web_shell.preview", { instanceId: "i1", dir: shell })).toMatchObject({ previewDir: shell });
    expect(await call("plugin.web_shell.activate", { instanceId: "i1", dir: shell })).toMatchObject({ mode: "custom", activeDir: shell });
    expect(await kernel.rpcGateway.getWebShellStatus()).toMatchObject({ mode: "custom", activeDir: shell });
    expect((await kernel.rpcGateway.resolveWebShellAsset("active", "")).contentType).toContain("text/html");

    const tools = await call("plugin.mcp.list") as { tools: Array<{ name: string }> };
    expect(tools.tools.map((tool) => tool.name)).toEqual(expect.arrayContaining([
      "web_shell_docs", "web_shell_status", "web_shell_scaffold", "web_shell_activate", "web_shell_reset",
    ]));
    const docs = await call("plugin.mcp.call", { name: "web_shell_docs", input: {}, instanceId: "i1" }) as { result: { content: Array<{ text: string }> } };
    expect(docs.result.content[0]?.text).toContain("/__preview/");

    const schema = kernel.rpcGateway.listRpcSchema();
    expect(schema.version).toBe(1);
    expect(schema.rpcs.map((rpc) => rpc.name)).toEqual(expect.arrayContaining([
      "plugin.web_shell.status", "plugin.web_shell.activate", "plugin.web_shell.preview", "plugin.web_shell.reset", "plugin.web_shell.scaffold",
    ]));
    expect(schema.realtimeEvents).toBeTypeOf("object");

    expect(await call("plugin.web_shell.reset", { instanceId: "i1" })).toMatchObject({ mode: "builtin", activeDir: null, previewDir: null });
  } finally {
    await kernel.stop();
    cleanup(root);
  }
});
