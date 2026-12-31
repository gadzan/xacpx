import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { ClaudeModPaneBridge } from "./bridge";
import {
  ClaudeModExperimentDisabledError,
  type ClaudeModAction,
  type ClaudeModPaneSnapshot,
} from "./protocol";

export interface ClaudeModPaneServerOptions {
  enabled: boolean;
  claudeBinary: string;
  pluginDir?: string;
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  host?: string;
  port?: number;
}

export interface RunningClaudeModPaneServer {
  url: string;
  bridge: ClaudeModPaneBridge;
  state: () => ClaudeModPaneSnapshot;
  close: () => Promise<void>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseAction(value: unknown): ClaudeModAction {
  if (!isRecord(value) || typeof value.type !== "string") throw new Error("Invalid action: expected an object with a type");
  if (typeof value.plugin !== "string" || value.plugin.length === 0) throw new Error("Invalid action: plugin must be a string");
  if (typeof value.handle !== "number" || !Number.isInteger(value.handle)) throw new Error("Invalid action: handle must be an integer");
  if (value.key !== undefined && typeof value.key !== "string") throw new Error("Invalid action: key must be a string");
  const base = {
    plugin: value.plugin,
    handle: value.handle,
    ...(value.key !== undefined ? { key: value.key } : {}),
  };
  if (value.type === "press") return { type: "press", ...base };
  if (value.type === "input") {
    if (value.kind !== "change" && value.kind !== "submit") throw new Error("Invalid action: input kind must be change or submit");
    if (typeof value.value !== "string" || value.value.length > 16_384) throw new Error("Invalid action: input value must be a string of at most 16384 characters");
    if (value.component !== undefined && typeof value.component !== "string") throw new Error("Invalid action: component must be a string");
    if (value.instanceId !== undefined && typeof value.instanceId !== "string") throw new Error("Invalid action: instanceId must be a string");
    return {
      type: "input",
      ...base,
      kind: value.kind,
      value: value.value,
      ...(value.component !== undefined ? { component: value.component } : {}),
      ...(value.instanceId !== undefined ? { instanceId: value.instanceId } : {}),
    };
  }
  if (value.type === "select") {
    if (typeof value.value !== "string" || value.value.length > 16_384) throw new Error("Invalid action: select value must be a string of at most 16384 characters");
    if (value.component !== undefined && typeof value.component !== "string") throw new Error("Invalid action: component must be a string");
    if (value.instanceId !== undefined && typeof value.instanceId !== "string") throw new Error("Invalid action: instanceId must be a string");
    return {
      type: "select",
      ...base,
      value: value.value,
      ...(value.component !== undefined ? { component: value.component } : {}),
      ...(value.instanceId !== undefined ? { instanceId: value.instanceId } : {}),
    };
  }
  throw new Error(`Invalid action: unsupported type ${value.type}`);
}

async function readJsonBody(request: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    bytes += buffer.length;
    if (bytes > 64 * 1024) throw new Error("Request body too large");
    chunks.push(buffer);
  }
  if (bytes === 0) return undefined;
  return JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
}

function writeJson(response: ServerResponse, status: number, payload: unknown): void {
  response.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "access-control-allow-origin": "*",
    "access-control-allow-methods": "GET,POST,OPTIONS",
    "access-control-allow-headers": "content-type",
    "cache-control": "no-store",
  });
  response.end(JSON.stringify(payload));
}

export async function startClaudeModPaneServer(
  options: ClaudeModPaneServerOptions,
): Promise<RunningClaudeModPaneServer> {
  if (options.enabled !== true) throw new ClaudeModExperimentDisabledError();
  const bridge = new ClaudeModPaneBridge({
    enabled: options.enabled,
    claudeBinary: options.claudeBinary,
    pluginDir: options.pluginDir,
    cwd: options.cwd,
    env: options.env,
    surface: "desktop",
    clientId: "xacpx-exp-web",
    viewport: { columns: 100, rows: 40, isFullscreen: false },
    draws: ["Input", "Select", "Progress"],
    paneId: "pane-probe",
  });
  await bridge.start();

  const server = createServer((request, response) => {
    void (async () => {
      const url = new URL(request.url ?? "/", "http://127.0.0.1");
      if (request.method === "OPTIONS") {
        response.writeHead(204, {
          "access-control-allow-origin": "*",
          "access-control-allow-methods": "GET,POST,OPTIONS",
          "access-control-allow-headers": "content-type",
        });
        response.end();
        return;
      }
      if (request.method === "GET" && url.pathname === "/health") {
        writeJson(response, 200, { ok: true, experiment: "claude-pane-mods" });
        return;
      }
      if (request.method === "GET" && url.pathname === "/state") {
        writeJson(response, 200, { ok: true, state: bridge.snapshot() });
        return;
      }
      if (request.method === "POST" && url.pathname === "/action") {
        try {
          const action = parseAction(await readJsonBody(request));
          const state = await bridge.applyAction(action);
          writeJson(response, 200, { ok: true, state });
        } catch (error) {
          writeJson(response, 400, { ok: false, error: error instanceof Error ? error.message : String(error), state: bridge.snapshot() });
        }
        return;
      }
      writeJson(response, 404, { ok: false, error: "not-found" });
    })().catch((error) => {
      if (!response.headersSent) {
        writeJson(response, 500, { ok: false, error: error instanceof Error ? error.message : String(error) });
      } else {
        response.end();
      }
    });
  });

  const host = options.host ?? "127.0.0.1";
  const port = options.port ?? 0;
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => {
      server.off("error", reject);
      resolve();
    });
  });
  const address = server.address() as AddressInfo;
  const url = `http://${host}:${address.port}`;

  return {
    url,
    bridge,
    state: () => bridge.snapshot(),
    async close() {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await bridge.close();
    },
  };
}
