import { mkdir, readFile, realpath, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join, relative, resolve, sep } from "node:path";

import { RpcError, SchemaError, s } from "@ganglion/xacpx-relay-protocol";

import type { Context } from "../context";
import { coreHomeDir } from "../../runtime/core-home";
import { expandHome } from "../../util/path";
import type { McpPlugin } from "./mcp-plugin";

const PLUGIN_ID = /^[a-z0-9][a-z0-9-]{0,47}$/;
const MANIFEST = "xacpx-plugin.json";
const idSchema = s.string().min(1).max(48).pattern(PLUGIN_ID);

const SDK_DOCS = `# xacpx local plugin SDK

## Manifest: xacpx-plugin.json
\`\`\`json
{
  "id": "my-plugin",
  "name": "My plugin",
  "version": "0.1.0",
  "description": "What it does",
  "server": "server.mjs",
  "web": "web.js",
  "style": "style.css",
  "configSchema": { "type": "object", "properties": {} }
}
\`\`\`
id matches ^[a-z0-9][a-z0-9-]{0,47}$. server/web/style are optional paths relative to the plugin root without dot segments or backslashes.

\`plugin_scaffold\` defaults to includeWeb=true, includeServer=true, includeStyle=false. \`targetDir\` is the exact plugin directory; without it the plugin is written to <xacpxHome>/plugins/local/<id>.

## Web entry: zero-build ESM
\`\`\`js
export default function activate(ui) { /* may be async */ }
export { activate };
\`\`\`
The host calls the named \`activate\` export.

Named slots (20): topbar.left, topbar.center, topbar.right, sidebar.top, sidebar.sections, sidebar.bottom, sidebar.thread-actions, pane.header.actions, pane.banner, pane.empty, timeline.before, timeline.message-actions, timeline.after, composer.above, composer.toolbar, composer.below, drawer.right, panel.bottom, modal.overlay, workbench.view.

UI signatures:
- ui.slot(name: string, render: (el: HTMLElement, ctx: PluginRenderContext) => void | (() => void)): void
- ui.override(name: string, render: PluginRender): void
- ui.messageRenderer(kind: string, render: PluginRender): void
- ui.style(css: string): void
- ui.rpc<T = unknown>(name: string, input?: unknown): Promise<T>
- ui.on(event: string, fn: (payload?: unknown) => void): () => void
- ui.getState(): { safeMode: boolean; activeScope: { instanceId: string; threadId: string } | null; activeView: string | null; locale: string; theme: "dark" | "light" }
- ui.toast(message: string, options?: { duration?: number; action?: { label: string; run: () => void } }): void
- ui.openDrawer(title: string, render: PluginRender): void
- ui.registerView(id: string, view: { title: string; icon?: string; render: PluginRender }): void
- ui.effect(cleanup: () => void): void — run cleanup on deactivate/unload.
\`PluginRenderContext\` is \`{ state, scope?, thread?, event?, [key: string]: unknown }\`.

End-to-end web example:
\`\`\`js
export default function activate(ui) {
  ui.slot("topbar.right", (el) => {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = "Ping";
    const onClick = async () => {
      try {
        const result = await ui.rpc("plugin.my_plugin.ping", {});
        ui.toast(JSON.stringify(result));
      } catch (error) {
        ui.toast(String(error), { duration: 8000 });
      }
    };
    button.addEventListener("click", onClick);
    el.append(button);
    return () => button.removeEventListener("click", onClick);
  });
  ui.style("[data-plugin='my-plugin'] { opacity: .9; }");
}
export { activate };
\`\`\`

## Backend entry: Cordis server.mjs
\`\`\`js
import { defineRpc, s } from "@ganglion/xacpx-relay-protocol";

function plugin(ctx) {
  ctx.rpc.register(
    defineRpc("plugin.my_plugin.ping", "my-plugin", s.object({}), s.object({ pong: s.boolean() })),
    () => ({ pong: true }),
  );
  ctx.commands.register({ name: "/my-plugin", description: "Say hello" }, () => "hello");
  ctx.mcp.registerTool(
    { name: "my_plugin.ping", description: "Ping", inputSchema: { type: "object" } },
    () => ({ pong: true }),
  );
  ctx.on("thread/turn.before", (event) => { /* observe or annotate event.input.text */ });
}
plugin.inject = ["rpc", "commands", "mcp"];
export default plugin;
\`\`\`

## Plugin storage: isolated SQLite, KV and files
Every plugin gets its own persistent space at \`<coreHome>/plugin-data/<pluginId>/\`. Access it through \`ctx.storage\`; never open the core \`xacpx.sqlite\` or another plugin's directory. The host closes every SQLite/KV handle when the plugin is disabled, replaced, unloaded or the kernel stops, while keeping the data on disk.

- \`ctx.storage.pluginId\`, \`ctx.storage.dataDir\`, \`ctx.storage.ephemeral\`
- \`ctx.storage.openSqlite(name = "plugin")\` → \`<dataDir>/<name>.sqlite\` (WAL + busy_timeout=5000; \`name\` matches \`^[a-z0-9][a-z0-9_-]{0,47}$\`)
- \`ctx.storage.kv\` → \`get(key)\`, \`set(key, value)\`, \`delete(key)\`, \`list(prefix?)\`, \`clear()\`; persisted in \`_kv.sqlite\`
- \`ctx.storage.readJson(path)\` / \`writeJson(path, value)\` (atomic), \`readFile\` / \`writeFile\` / \`remove\`
- \`ctx.storage.resolve(relativePath)\` validates confinement; absolute paths, backslashes, \`..\` and symlink escapes are rejected

SQLite and KV are independent databases: do not attempt cross-database transactions with the core database.

\`\`\`js
import { defineRpc, s } from "@ganglion/xacpx-relay-protocol";

function plugin(ctx) {
  const db = ctx.storage.openSqlite("notes");
  db.exec("CREATE TABLE IF NOT EXISTS notes(id INTEGER PRIMARY KEY, body TEXT NOT NULL)");
  ctx.storage.kv.set("last-open", Date.now());
  await ctx.storage.writeJson("meta.json", { version: 1 });

  ctx.rpc.register(
    defineRpc("plugin.my_plugin.notes", "my-plugin", s.object({}), s.object({ count: s.number() })),
    () => ({ count: db.get("SELECT COUNT(*) AS count FROM notes").count }),
  );
}
plugin.inject = ["rpc"];
export default plugin;
\`\`\`

Operators can inspect the space with \`xacpx plugin data <id>\`. Uninstalling keeps data by default; \`xacpx plugin remove <id> --purge-data\` removes it explicitly.

## Emergency removal
Run \`xacpx plugin remove <id>\`. If the Web UI is broken, append \`?safe=1\` to the workbench URL to disable plugin web activation for recovery.
`;

function assertPluginId(value: unknown): asserts value is string {
  if (typeof value !== "string" || !PLUGIN_ID.test(value)) {
    throw new RpcError("invalid-plugin-id", "plugin id must match ^[a-z0-9][a-z0-9-]{0,47}$");
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function marketCall(ctx: Context, name: string, input: unknown): Promise<unknown> {
  try {
    return await ctx.rpc.dispatch(name, input);
  } catch (error) {
    if (error instanceof RpcError || error instanceof SchemaError) throw error;
    throw new RpcError("plugin-market-failed", messageOf(error));
  }
}

function webTemplate(id: string, name: string): string {
  return `export default function activate(ui) {
  ui.slot("topbar.right", (el) => {
    const button = document.createElement("button");
    button.type = "button";
    button.dataset.plugin = ${JSON.stringify(id)};
    button.textContent = ${JSON.stringify(name)};
    const onClick = () => ui.toast(${JSON.stringify(`${id} ready`)});
    button.addEventListener("click", onClick);
    el.append(button);
    return () => button.removeEventListener("click", onClick);
  });
}
export { activate };
`;
}

function serverTemplate(id: string): string {
  return `function plugin(ctx) {
  ctx.commands.register({ name: "/${id}", description: "Run ${id}" }, () => "${id} ready");
  ctx.mcp.registerTool(
    { name: "${id.replaceAll("-", "_")}.ping", description: "Ping ${id}", inputSchema: { type: "object" } },
    () => ({ pong: true }),
  );
  ctx.on("thread/turn.before", () => {});
}
plugin.inject = ["commands", "mcp"];
export default plugin;
`;
}

async function inspectLocalPlugin(path: string): Promise<{ root: string; manifest: Record<string, unknown> }> {
  let root: string;
  try {
    root = await realpath(resolve(expandHome(path)));
  } catch (error) {
    throw new RpcError("invalid-plugin-path", `cannot open local plugin: ${messageOf(error)}`);
  }
  let raw: string;
  try {
    raw = await readFile(join(root, MANIFEST), "utf8");
  } catch (error) {
    throw new RpcError("invalid-plugin-manifest", `cannot read ${MANIFEST}: ${messageOf(error)}`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    throw new RpcError("invalid-plugin-manifest", `${MANIFEST} is not valid JSON: ${messageOf(error)}`);
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new RpcError("invalid-plugin-manifest", `${MANIFEST} must contain an object`);
  }
  const manifest = parsed as Record<string, unknown>;
  assertPluginId(manifest.id);
  if (typeof manifest.name !== "string" || !manifest.name.trim()) {
    throw new RpcError("invalid-plugin-manifest", `${MANIFEST}.name must be a non-empty string`);
  }
  if (typeof manifest.version !== "string" || !manifest.version.trim()) {
    throw new RpcError("invalid-plugin-manifest", `${MANIFEST}.version must be a non-empty string`);
  }
  for (const key of ["server", "web", "style"] as const) {
    const declared = manifest[key];
    if (declared === undefined) continue;
    if (typeof declared !== "string" || declared.length === 0) {
      throw new RpcError("invalid-plugin-manifest", `${MANIFEST}.${key} must be a non-empty relative path`);
    }
    const parts = declared.split("/");
    if (isAbsolute(declared) || declared.includes("\\") || declared.includes("\0") || parts.some((part) => part === "." || part === ".." || part === "")) {
      throw new RpcError("plugin-file-outside-root", `${key} must be a relative path without dot segments: ${declared}`);
    }
    const target = resolve(root, declared);
    const rel = relative(root, target);
    if (rel === "" || rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
      throw new RpcError("plugin-file-outside-root", `${key} file escapes the plugin root: ${declared}`);
    }
    let realTarget: string;
    try {
      realTarget = await realpath(target);
    } catch (error) {
      throw new RpcError("missing-plugin-file", `${key} file does not exist: ${declared} (${messageOf(error)})`);
    }
    const realRel = relative(root, realTarget);
    if (realRel === "" || realRel === ".." || realRel.startsWith(`..${sep}`) || isAbsolute(realRel)) {
      throw new RpcError("plugin-file-outside-root", `${key} file escapes the plugin root: ${declared}`);
    }
    if (!(await stat(realTarget)).isFile()) {
      throw new RpcError("invalid-plugin-file", `${key} must point to a file: ${declared}`);
    }
  }
  return { root, manifest };
}

export interface PluginAuthoringToolsOptions {
  /** Defaults to <xacpxHome>/plugins/local. */
  xacpxHome?: string;
}

export function registerPluginAuthoringTools(mcp: McpPlugin, ctx: Context, options: PluginAuthoringToolsOptions = {}): void {
  const xacpxHome = options.xacpxHome ?? coreHomeDir(homedir());
  const scaffoldSchema = s.object({
    id: idSchema,
    name: s.string().min(1).max(100),
    description: s.string().max(500).optional(),
    includeServer: s.boolean().optional(),
    includeWeb: s.boolean().optional(),
    includeStyle: s.boolean().optional(),
    targetDir: s.string().min(1).max(4_096).optional(),
  });

  mcp.registerTool({
    name: "plugin_sdk_docs",
    description: "Read the concise xacpx local plugin SDK, slots, UI API, and examples",
    inputSchema: s.object({}).toJsonSchema(),
  }, () => ({ docs: SDK_DOCS }));

  mcp.registerTool({
    name: "plugin_scaffold",
    description: "Create a minimal local xacpx plugin template",
    inputSchema: scaffoldSchema.toJsonSchema(),
  }, async (raw) => {
    const input = scaffoldSchema.parse(raw);
    const root = input.targetDir ? resolve(expandHome(input.targetDir)) : join(xacpxHome, "plugins", "local", input.id);
    const includeServer = input.includeServer ?? true;
    const includeWeb = input.includeWeb ?? true;
    const includeStyle = input.includeStyle ?? false;
    const manifest = {
      id: input.id,
      name: input.name,
      version: "0.1.0",
      description: input.description ?? `Local xacpx plugin ${input.id}`,
      ...(includeServer ? { server: "server.mjs" } : {}),
      ...(includeWeb ? { web: "web.js" } : {}),
      ...(includeStyle ? { style: "style.css" } : {}),
    };
    const files: Array<{ path: string; content: string }> = [{ path: join(root, MANIFEST), content: JSON.stringify(manifest, null, 2) + "\n" }];
    if (includeServer) files.push({ path: join(root, "server.mjs"), content: serverTemplate(input.id) });
    if (includeWeb) files.push({ path: join(root, "web.js"), content: webTemplate(input.id, input.name) });
    if (includeStyle) files.push({ path: join(root, "style.css"), content: `.xacpx-plugin-${input.id} { opacity: .9; }\n` });
    try {
      await mkdir(root, { recursive: true });
      for (const file of files) await writeFile(file.path, file.content, { encoding: "utf8", flag: "wx" });
    } catch (error) {
      throw new RpcError("scaffold-failed", messageOf(error));
    }
    return { pluginId: input.id, path: root, files: files.map((file) => file.path) };
  });

  mcp.registerTool({
    name: "plugin_install_local",
    description: "Validate and hot-install a local xacpx plugin",
    inputSchema: s.object({
      path: s.string().min(1).max(4_096),
      enable: s.boolean().optional(),
    }).toJsonSchema(),
  }, async (raw) => {
    const input = s.object({ path: s.string().min(1).max(4_096), enable: s.boolean().optional() }).parse(raw);
    const { root } = await inspectLocalPlugin(input.path);
    return await marketCall(ctx, "plugin.market.install", {
      source: { kind: "local", path: root },
      enable: input.enable ?? true,
    });
  });

  mcp.registerTool({
    name: "plugin_reload",
    description: "Hot-reload an installed plugin and bump its web revision",
    inputSchema: s.object({ pluginId: idSchema }).toJsonSchema(),
  }, async (raw) => {
    const input = s.object({ pluginId: idSchema }).parse(raw);
    return await marketCall(ctx, "plugin.market.reload", input);
  });

  mcp.registerTool({
    name: "plugin_uninstall",
    description: "Uninstall a plugin and optionally purge its local files",
    inputSchema: s.object({ pluginId: idSchema, purgeFiles: s.boolean().optional() }).toJsonSchema(),
  }, async (raw) => {
    const input = s.object({ pluginId: idSchema, purgeFiles: s.boolean().optional() }).parse(raw);
    return await marketCall(ctx, "plugin.market.uninstall", input);
  });

  mcp.registerTool({
    name: "plugin_list",
    description: "List installed and official market plugins",
    inputSchema: s.object({}).toJsonSchema(),
  }, async () => await marketCall(ctx, "plugin.market.catalog", {}));
}
