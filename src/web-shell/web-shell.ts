import { access, lstat, mkdir, readFile, readdir, realpath, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, extname, isAbsolute, join, relative, resolve, sep } from "node:path";

import { RpcError } from "@ganglion/xacpx-relay-protocol";
import writeFileAtomic from "write-file-atomic";

import { coreEnv } from "../runtime/core-env.js";
import { coreHomeDir } from "../runtime/core-home.js";
import { expandHome } from "../util/path.js";

export interface WebShellConfig {
  mode: "builtin" | "custom";
  activeDir: string | null;
  previewDir: string | null;
  updatedAt: string | null;
}

export interface WebShellStatus {
  mode: "builtin" | "custom";
  activeDir: string | null;
  previewDir: string | null;
  webHome: string;
  updatedAt: string | null;
}

export interface WebShellAsset {
  body: Uint8Array;
  contentType: string;
}

export interface ScaffoldWebShellOptions {
  stateDir?: string;
  name: string;
  template?: "minimal" | "blank";
  activate?: boolean;
  overwrite?: boolean;
  now?: () => Date;
}

const NAME_RE = /^[a-z0-9][a-z0-9-]{0,47}$/;
const MAX_ASSET_BYTES = 16 * 1024 * 1024;

function defaultConfig(): WebShellConfig {
  return { mode: "builtin", activeDir: null, previewDir: null, updatedAt: null };
}

export function resolveWebShellHome(): string {
  const configPath = coreEnv("CONFIG");
  return configPath ? dirname(resolve(configPath)) : coreHomeDir(homedir());
}

function contentTypeFor(path: string): string {
  switch (extname(path).toLowerCase()) {
    case ".html":
    case ".htm": return "text/html; charset=utf-8";
    case ".js":
    case ".mjs": return "text/javascript; charset=utf-8";
    case ".css": return "text/css; charset=utf-8";
    case ".json":
    case ".map": return "application/json; charset=utf-8";
    case ".svg": return "image/svg+xml";
    case ".png": return "image/png";
    case ".jpg":
    case ".jpeg": return "image/jpeg";
    case ".gif": return "image/gif";
    case ".webp": return "image/webp";
    case ".ico": return "image/x-icon";
    case ".woff": return "font/woff";
    case ".woff2": return "font/woff2";
    case ".wasm": return "application/wasm";
    case ".txt": return "text/plain; charset=utf-8";
    default: return "application/octet-stream";
  }
}

function within(root: string, candidate: string): boolean {
  const rel = relative(root, candidate);
  return rel === "" || (!rel.startsWith(`..${sep}`) && rel !== ".." && !isAbsolute(rel));
}

function assetPath(relPath: string): string {
  let decoded: string;
  try {
    decoded = decodeURIComponent(relPath);
  } catch {
    throw new RpcError("invalid-web-shell-asset", "invalid web shell asset path");
  }
  if (!decoded || decoded.includes("\u0000") || decoded.includes("\\") || isAbsolute(decoded)) {
    if (!decoded) return "index.html";
    throw new RpcError("invalid-web-shell-asset", "invalid web shell asset path");
  }
  if (decoded.split("/").some((part) => part === ".." || part === ".")) {
    throw new RpcError("invalid-web-shell-asset", "invalid web shell asset path");
  }
  return decoded.endsWith("/") ? `${decoded}index.html` : decoded;
}

export class WebShellService {
  readonly stateDir: string;
  readonly webHome: string;
  private readonly configPath: string;
  private readonly now: () => Date;

  constructor(options: { stateDir?: string; now?: () => Date } = {}) {
    this.stateDir = options.stateDir ?? resolveWebShellHome();
    this.webHome = join(this.stateDir, "web");
    this.configPath = join(this.stateDir, "web-shell.json");
    this.now = options.now ?? (() => new Date());
  }

  async readConfig(): Promise<WebShellConfig> {
    let raw: string;
    try {
      raw = await readFile(this.configPath, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return defaultConfig();
      throw error;
    }
    const value = JSON.parse(raw) as Partial<WebShellConfig>;
    if (value.mode !== "builtin" && value.mode !== "custom") throw new RpcError("invalid-web-shell-config", "invalid web shell mode");
    return {
      mode: value.mode,
      activeDir: typeof value.activeDir === "string" ? value.activeDir : null,
      previewDir: typeof value.previewDir === "string" ? value.previewDir : null,
      updatedAt: typeof value.updatedAt === "string" ? value.updatedAt : null,
    };
  }

  private async writeConfig(config: WebShellConfig): Promise<void> {
    await mkdir(this.stateDir, { recursive: true });
    await writeFileAtomic(this.configPath, `${JSON.stringify(config, null, 2)}\n`);
  }

  async status(): Promise<WebShellStatus> {
    const config = await this.readConfig();
    return { ...config, webHome: this.webHome };
  }

  async assertShellDir(dir: string): Promise<string> {
    let root: string;
    try {
      root = await realpath(resolve(expandHome(dir)));
      if (!(await stat(root)).isDirectory()) throw new Error("not a directory");
      await access(join(root, "index.html"));
    } catch (error) {
      throw new RpcError("invalid-web-shell-dir", `web shell directory must contain index.html: ${error instanceof Error ? error.message : String(error)}`);
    }
    return root;
  }

  async activate(dir: string): Promise<WebShellStatus> {
    const activeDir = await this.assertShellDir(dir);
    await this.writeConfig({ mode: "custom", activeDir, previewDir: null, updatedAt: this.now().toISOString() });
    return await this.status();
  }

  async preview(dir: string): Promise<WebShellStatus> {
    const previewDir = await this.assertShellDir(dir);
    const config = await this.readConfig();
    await this.writeConfig({ ...config, previewDir, updatedAt: this.now().toISOString() });
    return await this.status();
  }

  async reset(): Promise<WebShellStatus> {
    await this.writeConfig({ ...defaultConfig(), updatedAt: this.now().toISOString() });
    return await this.status();
  }

  async scaffold(options: Omit<ScaffoldWebShellOptions, "stateDir">): Promise<{ dir: string; files: string[]; status: WebShellStatus }> {
    if (!NAME_RE.test(options.name)) throw new RpcError("invalid-web-shell-name", "name must match ^[a-z0-9][a-z0-9-]{0,47}$");
    const dir = join(this.webHome, options.name);
    await mkdir(this.webHome, { recursive: true });
    const info = await lstat(dir).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return undefined;
      throw error;
    });
    if (info?.isSymbolicLink()) {
      if (!within(await realpath(this.webHome), await realpath(dir))) {
        throw new RpcError("invalid-web-shell-dir", "scaffold target must stay inside the web shell home");
      }
    } else if (info && !info.isDirectory()) {
      throw new RpcError("web-shell-already-exists", `scaffold target is not a directory: ${dir}`);
    }
    if (info && !options.overwrite) {
      const entries = await readdir(dir);
      if (entries.length > 0) throw new RpcError("web-shell-already-exists", `scaffold target is not empty: ${dir} (pass overwrite to replace it)`);
    }
    await mkdir(dir, { recursive: true });
    const files: string[] = [];
    const write = async (name: string, body: string): Promise<void> => {
      await writeFile(join(dir, name), body);
      files.push(name);
    };
    if (options.template === "blank") {
      await write("index.html", `<!doctype html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${options.name}</title>
</head>
<body>
  <main id="app">Replace this app.</main>
  <a href="/?safe=1">Safe mode</a>
</body>
</html>
`);
    } else {
      await write("index.html", MINIMAL_HTML);
      await write("app.js", MINIMAL_APP);
      await write("style.css", MINIMAL_CSS);
    }
    const config = await this.readConfig();
    const activate = options.activate ?? false;
    await this.writeConfig({
      ...config,
      mode: activate ? "custom" : config.mode,
      activeDir: activate ? dir : config.activeDir,
      previewDir: activate ? null : dir,
      updatedAt: this.now().toISOString(),
    });
    return { dir, files, status: await this.status() };
  }

  async resolveAsset(target: "active" | "preview", relPath: string): Promise<WebShellAsset> {
    const config = await this.readConfig();
    const configured = target === "active" ? config.activeDir : config.previewDir;
    if (!configured) throw new RpcError("web-shell-not-configured", `${target} web shell is not configured`);
    const root = await realpath(configured);
    const safePath = assetPath(relPath);
    let candidate: string;
    try {
      candidate = await realpath(resolve(root, safePath));
      if ((await stat(candidate)).isDirectory()) candidate = await realpath(join(candidate, "index.html"));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT" && (error as NodeJS.ErrnoException).code !== "ENOTDIR") throw error;
      if (extname(safePath)) throw new RpcError("web-shell-asset-not-found", `web shell asset not found: ${safePath}`);
      candidate = await realpath(join(root, "index.html"));
    }
    if (!within(root, candidate)) throw new RpcError("invalid-web-shell-asset", "web shell asset escapes its root");
    const info = await stat(candidate).catch(() => undefined);
    if (!info?.isFile()) throw new RpcError("web-shell-asset-not-found", "web shell asset not found");
    if (info.size > MAX_ASSET_BYTES) throw new RpcError("web-shell-asset-too-large", "web shell asset is too large");
    const body = await readFile(candidate);
    return { body: new Uint8Array(body), contentType: contentTypeFor(candidate) };
  }
}

export async function scaffoldWebShell(options: ScaffoldWebShellOptions) {
  return await new WebShellService({ stateDir: options.stateDir, now: options.now }).scaffold(options);
}

const MINIMAL_HTML = `<!doctype html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>xacpx Web Shell</title>
  <link rel="stylesheet" href="./style.css">
</head>
<body>
  <header><strong>xacpx Web Shell</strong><a href="/?safe=1&webShellRollback=1">Safe mode / rescue</a></header>
  <main id="app"><p>Loading the live kernel…</p></main>
  <script type="module" src="./app.js"></script>
</body>
</html>
`;

const MINIMAL_APP = `import { createXacpxClient } from "/sdk/xacpx-client.js";
import "/sdk/xacpx-elements.js";

const client = createXacpxClient();
const app = document.querySelector("#app");
client.on("thread.event", () => {});
await client.ready();
const threads = await client.rpc("threads.list", {});
app.innerHTML = "<xacpx-markdown></xacpx-markdown>";
app.querySelector("xacpx-markdown").textContent = threads.items?.map((thread) => thread.title ?? thread.id).join("\\n") || "No threads yet";
app.append(document.createElement("xacpx-terminal"));
`;

const MINIMAL_CSS = `:root{color-scheme:dark;font-family:Inter,system-ui,sans-serif;background:#0b1020;color:#e8edf7}body{margin:0}header{display:flex;justify-content:space-between;padding:16px 24px;border-bottom:1px solid #26314d}main{max-width:960px;margin:40px auto;padding:0 24px}a{color:#79b8ff}xacpx-terminal{display:block;margin-top:24px}\n`;

export const WEB_SHELL_DOCS = `# Open Web Platform

The built-in workbench can be replaced without rebuilding xacpx.

- GET /api/rpc/schema returns every RPC input/output schema plus realtime event schemas.
- GET /sdk/xacpx-client.js exposes createXacpxClient(), client.rpc(), client.on(), client.ready().
- GET /sdk/xacpx-elements.js registers Web Components such as <xacpx-markdown> and <xacpx-terminal>.
- The SDK PR-B also provides ui.replaceApp(), scoped plugin cleanup and rollback UI.

Manage the shell offline with xacpx web status|use|preview|reset|scaffold. The state lives in <coreHome>/web-shell.json; files stay under <coreHome>/web.

GET /__preview/ serves previewDir without activation. GET /__rescue always serves the built-in shell. Append ?safe=1 to any HTML navigation to bypass custom code. A custom index that never calls window.__xacpxWebReady() within 6s, or throws before ready, automatically redirects to /?safe=1&webShellRollback=1&reason=...

Relay users replace only their own instance shell; the shell files remain on the connector and Relay forwards authenticated requests.
`;
