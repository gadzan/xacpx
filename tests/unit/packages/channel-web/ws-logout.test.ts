import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { WebSocket } from "ws";

import { startLocalWebServer, type LocalWebServer } from "../../../../packages/channel-web/src/server";
import { createNoopAppLogger } from "../../../../src/logging/app-logger";
import { bootXacpxKernel, type BootedXacpxKernel } from "../../../../src/kernel/bootstrap";

const resources: Array<{ boot: BootedXacpxKernel; dir: string; server?: LocalWebServer }> = [];

afterEach(async () => {
  while (resources.length > 0) {
    const entry = resources.pop()!;
    await entry.server?.close();
    await entry.boot.stop();
    for (let attempt = 0; attempt < 20; attempt += 1) {
      try {
        rmSync(entry.dir, { recursive: true, force: true });
        break;
      } catch {
        await Bun.sleep(25);
      }
    }
  }
});

async function waitFor(read: () => boolean, label: string): Promise<void> {
  for (let attempt = 0; attempt < 300; attempt += 1) {
    if (read()) return;
    await Bun.sleep(10);
  }
  throw new Error(`timed out waiting for ${label}`);
}

async function login(base: string): Promise<string> {
  const response = await fetch(`${base}/api/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ token: "secret" }),
  });
  return response.headers.get("set-cookie")?.split(";")[0] ?? "";
}

function openSocket(base: string, cookie: string): WebSocket {
  return new WebSocket(`${base.replace("http://", "ws://")}/ws/rpc`, {
    headers: { cookie },
  });
}

test("logout closes only that session's websocket", async () => {
  const root = mkdtempSync(join(tmpdir(), "xacpx-web-logout-"));
  const kernel = await bootXacpxKernel({
    instanceId: "local",
    stateDir: root,
    dbPath: join(root, "kernel.sqlite"),
    workspaces: [{ name: "ws", cwd: root }],
    marketPlugin: false,
    schedulerPlugin: false,
    mcpPlugin: false,
    webShellPlugin: false,
    channelBridge: { logger: createNoopAppLogger() },
  });
  const entry = { boot: kernel, dir: root } as { boot: BootedXacpxKernel; dir: string; server?: LocalWebServer };
  resources.push(entry);
  const server = await startLocalWebServer({
    config: { host: "127.0.0.1", port: 0, token: "secret", terminal: { enabled: false } },
    port: 0,
    rpcGateway: kernel.rpcGateway,
    getInstanceId: () => kernel.getInstanceId(),
  });
  entry.server = server;
  const base = `http://127.0.0.1:${server.port}`;
  const [cookieA, cookieB] = await Promise.all([login(base), login(base)]);
  const messagesA: unknown[] = [];
  const messagesB: unknown[] = [];
  const socketA = openSocket(base, cookieA);
  const socketB = openSocket(base, cookieB);

  try {
    await Promise.all([
      new Promise<void>((resolve, reject) => {
        socketA.once("open", resolve);
        socketA.once("error", reject);
      }),
      new Promise<void>((resolve, reject) => {
        socketB.once("open", resolve);
        socketB.once("error", reject);
      }),
    ]);
    socketA.on("message", (data) => messagesA.push(JSON.parse(String(data))));
    socketB.on("message", (data) => messagesB.push(JSON.parse(String(data))));

    kernel.rpcGateway.publish({ type: "plugin.changed", pluginId: "acme", enabled: true, revision: 1 });
    await waitFor(() => messagesA.length === 1 && messagesB.length === 1, "both sockets receive the first event");

    const logout = await fetch(`${base}/api/logout`, {
      method: "POST",
      headers: { cookie: cookieA, "content-type": "application/json" },
      body: "{}",
    });
    expect(logout.status).toBe(204);
    await waitFor(() => socketA.readyState === WebSocket.CLOSED, "session A socket closed");
    expect(socketB.readyState).toBe(WebSocket.OPEN);

    kernel.rpcGateway.publish({ type: "plugin.changed", pluginId: "acme", enabled: false, revision: 2 });
    await waitFor(() => messagesB.length === 2, "session B receives the second event");
    expect(messagesA).toHaveLength(1);
  } finally {
    socketA.terminate();
    socketB.terminate();
  }
});
