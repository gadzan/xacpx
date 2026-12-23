import { expect, test } from "bun:test";

import { WebSocket } from "ws";
import { createRpcGateway } from "@ganglion/xacpx-control-bridge";
import { defineRpc, s, decodeEnvelope, encodeEnvelope, RELAY_PROTOCOL_VERSION } from "@ganglion/xacpx-relay-protocol";

import { createSqlDriver, initSchema } from "../../../../packages/relay/src/db";
import { AccountStore } from "../../../../packages/relay/src/stores/accounts";
import { InstanceStore } from "../../../../packages/relay/src/stores/instances";
import { createApp } from "../../../../packages/relay/src/http/app";
import { startRelayServer } from "../../../../packages/relay/src/server";
import { createXacpxKernel } from "../../../../src/kernel/index";

const RELAY_RPC_REQUEST_TYPE = "rpc.unified";
const RELAY_RPC_EVENT_TYPE = "rpc.event";
const INSTANCE_AUTH = "instance.auth";

/**
 * Reads frames in arrival order without losing one that lands before the test
 * starts awaiting it. The hub broadcasts a connector's `runtime.status` edge to
 * every browser socket of its account, so a test that only arms `once("message")`
 * after authenticating can catch that status frame instead of the event under
 * test. Queueing from socket creation keeps both frames observable.
 */
function frameReader(socket: WebSocket) {
  const frames: unknown[] = [];
  const waiters: Array<(frame: unknown) => void> = [];
  socket.on("message", (data) => {
    const frame = JSON.parse(String(data)) as unknown;
    const waiter = waiters.shift();
    if (waiter) waiter(frame);
    else frames.push(frame);
  });
  return {
    next(timeoutMs = 2000): Promise<unknown | "timeout"> {
      if (frames.length) return Promise.resolve(frames.shift());
      return new Promise((resolve) => {
        let timer: ReturnType<typeof setTimeout> | undefined;
        const waiter = (frame: unknown) => {
          if (timer) clearTimeout(timer);
          resolve(frame);
        };
        timer = setTimeout(() => {
          const index = waiters.indexOf(waiter);
          if (index >= 0) waiters.splice(index, 1);
          resolve("timeout");
        }, timeoutMs);
        waiters.push(waiter);
      });
    },
  };
}

async function expectOnlineStatus(
  reader: ReturnType<typeof frameReader>,
  instanceId: string,
): Promise<void> {
  expect(await reader.next()).toMatchObject({
    type: "runtime.status",
    status: { instanceId, online: true },
  });
}

async function kernelWithEcho() {
  const kernel = await createXacpxKernel({
    runtime: { createEngine: () => ({ start: () => undefined, dispose: async () => undefined }) },
  });
  const echo = (ctx: import("cordis").Context) => {
    ctx.rpc.register(
      defineRpc("plugin.acme.echo", "acme", s.object({ text: s.string() }), s.object({ text: s.string() })),
      (input) => ({ text: input.text }),
    );
    ctx.rpc.register(
      defineRpc("plugin.attachments.upload", "acme", s.object({ contentBase64: s.string() }), s.object({ size: s.number() })),
      (input) => ({ size: input.contentBase64.length }),
    );
  };
  echo.inject = ["rpc"];
  kernel.plugins.register({ id: "acme", name: "Acme", version: "1.0.0", component: echo });
  await kernel.plugins.set("acme", true);
  return kernel;
}

async function makeApp(
  gatewayRpc: ReturnType<typeof createRpcGateway>,
  assetResponse?: (payload: unknown) => unknown,
  marketResponse?: (payload: unknown) => unknown,
) {
  const db = await createSqlDriver(":memory:");
  initSchema(db);
  const accounts = new AccountStore(db);
  const instances = new InstanceStore(db);
  const admin = accounts.createAccount("admin");
  const { token: loginToken } = accounts.createLoginToken(admin.id, "test");
  const calls: Array<{ instanceId: string; type: string; payload: unknown }> = [];
  const online = new Set<string>();
  const disconnected: string[] = [];
  const gateway = {
    isOnline: (instanceId: string) => online.has(instanceId),
    disconnect: (instanceId: string) => {
      disconnected.push(instanceId);
      online.delete(instanceId);
    },
    sendRequest: async (instanceId: string, type: string, payload: unknown) => {
      calls.push({ instanceId, type, payload });
      if (type === "plugin.web.asset" && assetResponse) return assetResponse(payload);
      if (type === RELAY_RPC_REQUEST_TYPE && marketResponse && (payload as { name?: string }).name?.startsWith("plugin.market.")) {
        return marketResponse(payload);
      }
      return await gatewayRpc.handle(payload);
    },
  };
  const app = createApp({ accounts, instances, gateway });
  const login = async () => {
    const response = await app.request("/api/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token: loginToken }),
    });
    return response.headers.get("set-cookie")?.split(";")[0] ?? "";
  };
  const pair = async (cookie: string, name: string) => {
    const response = await app.request("/api/instances/pairing-token", {
      method: "POST",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ name }),
    });
    const { token } = (await response.json()) as { token: string };
    const instanceId = instances.redeemPairingToken(token)!.instanceId;
    online.add(instanceId);
    return instanceId;
  };
  return { app, accounts, instances, admin, calls, online, disconnected, login, pair };
}

test("POST /api/instances/:id/rpc forwards { name, input } through the connector gateway", async () => {
  const kernel = await kernelWithEcho();
  const rpc = createRpcGateway({ rpc: kernel.rpc });
  const { app, calls, login, pair } = await makeApp(rpc);
  try {
    const cookie = await login();
    const instanceId = await pair(cookie, "pc");
    const response = await app.request(`/api/instances/${instanceId}/rpc`, {
      method: "POST",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ name: "plugin.acme.echo", input: { text: "hi" } }),
    });
    expect(await response.json()).toEqual({ ok: true, data: { text: "hi" } });
    expect(calls).toEqual([{ instanceId, type: RELAY_RPC_REQUEST_TYPE, payload: { name: "plugin.acme.echo", input: { text: "hi" } } }]);
  } finally {
    await kernel.stop();
  }
});

test("POST /api/instances/:id/rpc enforces the stream limit unless the top-level name is an attachment upload", async () => {
  const kernel = await kernelWithEcho();
  const rpc = createRpcGateway({ rpc: kernel.rpc });
  const { app, login, pair } = await makeApp(rpc);
  try {
    const cookie = await login();
    const instanceId = await pair(cookie, "pc");
    const postChunked = async (body: string): Promise<Response> => {
      const bytes = new TextEncoder().encode(body);
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(bytes.slice(0, 64 * 1024));
          controller.enqueue(bytes.slice(64 * 1024));
          controller.close();
        },
      });
      return app.request(`/api/instances/${instanceId}/rpc`, {
        method: "POST",
        headers: { cookie, "content-type": "application/json" },
        body: stream,
        duplex: "half",
      } as RequestInit);
    };

    const substring = await postChunked(JSON.stringify({
      name: "settings.update",
      input: { value: `plugin.attachments.upload${"A".repeat(3 * 1024 * 1024)}` },
    }));
    expect(substring.status).toBe(413);

    const upload = await app.request(`/api/instances/${instanceId}/rpc`, {
      method: "POST",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ name: "plugin.attachments.upload", input: { contentBase64: "x".repeat(3 * 1024 * 1024) } }),
    });
    expect(upload.status).toBe(200);
    expect(await upload.json()).toEqual({ ok: true, data: { size: 3 * 1024 * 1024 } });
  } finally {
    await kernel.stop();
  }
});

test("POST /api/instances/:id/rpc rewrites plugin market asset URLs onto the instance route", async () => {
  const kernel = await kernelWithEcho();
  const rpc = createRpcGateway({ rpc: kernel.rpc });
  const { app, login, pair } = await makeApp(rpc, undefined, () => ({
    ok: true,
    data: {
      plugins: [{
        id: "demo",
        webAssetUrl: "/api/plugins/demo/web/web/app.js?v=1",
        styleAssetUrl: "/api/plugins/demo/web/web/app.css?v=1",
      }],
    },
  }));
  try {
    const cookie = await login();
    const instanceId = await pair(cookie, "pc");
    const response = await app.request(`/api/instances/${instanceId}/rpc`, {
      method: "POST",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ name: "plugin.market.catalog", input: {} }),
    });
    const body = await response.json() as { data: { plugins: Array<{ webAssetUrl: string; styleAssetUrl: string }> } };
    expect(body.data.plugins[0]?.webAssetUrl).toBe(`/api/instances/${instanceId}/plugins/demo/web/web/app.js?v=1`);
    expect(body.data.plugins[0]?.styleAssetUrl).toBe(`/api/instances/${instanceId}/plugins/demo/web/web/app.css?v=1`);
  } finally {
    await kernel.stop();
  }
});

test("GET /api/instances/:id/plugins/:pluginId/web/* forwards the asset request to the connector", async () => {
  const kernel = await kernelWithEcho();
  const rpc = createRpcGateway({ rpc: kernel.rpc });
  const { app, calls, login, pair } = await makeApp(rpc, (payload) => {
    expect(payload).toEqual({ pluginId: "demo", path: "web/app.js" });
    return { ok: true, bodyBase64: Buffer.from("export const ok = true;").toString("base64"), contentType: "text/javascript; charset=utf-8" };
  });
  try {
    const cookie = await login();
    const instanceId = await pair(cookie, "pc");
    const response = await app.request(`/api/instances/${instanceId}/plugins/demo/web/web/app.js`, { headers: { cookie } });
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("text/javascript; charset=utf-8");
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.text()).toBe("export const ok = true;");
    expect(calls).toEqual([{ instanceId, type: "plugin.web.asset", payload: { pluginId: "demo", path: "web/app.js" } }]);
  } finally {
    await kernel.stop();
  }
});

test("POST /api/rpc names the instance and refuses an instance owned by another account", async () => {
  const kernel = await kernelWithEcho();
  const rpc = createRpcGateway({ rpc: kernel.rpc });
  const { app, accounts, instances, login, pair } = await makeApp(rpc);
  try {
    const cookie = await login();
    const instanceId = await pair(cookie, "pc");
    const ok = await app.request("/api/rpc", {
      method: "POST",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ instanceId, name: "plugin.acme.echo", input: { text: "scoped" } }),
    });
    expect(await ok.json()).toEqual({ ok: true, data: { text: "scoped" } });

    const other = accounts.createAccount("other");
    const otherInstanceId = instances.redeemPairingToken(instances.issuePairingToken(other.id, "other-pc", 60_000).token)!.instanceId;
    const denied = await app.request("/api/rpc", {
      method: "POST",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ instanceId: otherInstanceId, name: "plugin.acme.echo", input: { text: "no" } }),
    });
    expect(denied.status).toBe(404);
  } finally {
    await kernel.stop();
  }
});

test("DELETE /api/instances/:id disconnects the live gateway connection immediately", async () => {
  const kernel = await kernelWithEcho();
  const rpc = createRpcGateway({ rpc: kernel.rpc });
  const { app, login, pair, online, disconnected } = await makeApp(rpc);
  try {
    const cookie = await login();
    const instanceId = await pair(cookie, "live-pc");
    expect(online.has(instanceId)).toBe(true);

    const response = await app.request(`/api/instances/${instanceId}`, {
      method: "DELETE",
      headers: { cookie },
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true });
    expect(online.has(instanceId)).toBe(false);
    expect(disconnected).toEqual([instanceId]);
  } finally {
    await kernel.stop();
  }
});

test("POST /api/rpc remote.instances.list aggregates only the logged-in account", async () => {
  const kernel = await kernelWithEcho();
  const rpc = createRpcGateway({ rpc: kernel.rpc });
  const { app, accounts, instances, login, pair } = await makeApp(rpc);
  try {
    const cookie = await login();
    const a1 = await pair(cookie, "a-1");
    const a2 = await pair(cookie, "a-2");
    instances.setCapabilities(a1, ["terminal", "desktop"]);
    instances.setCapabilities(a2, ["webShell"]);

    const other = accounts.createAccount("other");
    const b1 = instances.redeemPairingToken(instances.issuePairingToken(other.id, "b-1", 60_000).token)!.instanceId;

    const response = await app.request("/api/rpc", {
      method: "POST",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ name: "remote.instances.list", input: { includeOffline: true } }),
    });
    expect(response.status).toBe(200);
    const body = await response.json() as {
      ok: boolean;
      data: { instances: Array<{ instanceId: string; name?: string; online: boolean; capabilities: string[] }> };
    };
    expect(body.ok).toBe(true);
    expect(body.data.instances).toHaveLength(2);
    expect(body.data.instances).toEqual(expect.arrayContaining([
      { instanceId: a1, name: "a-1", online: true, capabilities: ["terminal", "desktop"] },
      { instanceId: a2, name: "a-2", online: true, capabilities: ["webShell"] },
    ]));
    expect(body.data.instances.map((instance) => instance.instanceId)).not.toContain(b1);
  } finally {
    await kernel.stop();
  }
});

test("connector offline surfaces the gateway's error code instead of a bare 500", async () => {
  const app = await (async () => {
    const db = await createSqlDriver(":memory:");
    initSchema(db);
    const accounts = new AccountStore(db);
    const instances = new InstanceStore(db);
    const admin = accounts.createAccount("admin");
    const { token } = accounts.createLoginToken(admin.id, "test");
    return {
      app: createApp({
        accounts,
        instances,
        gateway: {
          isOnline: () => false,
          sendRequest: async () => {
            throw Object.assign(new Error("instance offline"), { code: "instance-offline" });
          },
        },
      }),
      token,
      instances,
    };
  })();
  const login = await app.app.request("/api/login", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ token: app.token }),
  });
  const cookie = login.headers.get("set-cookie")?.split(";")[0] ?? "";
  const pair = await app.app.request("/api/instances/pairing-token", {
    method: "POST",
    headers: { cookie, "content-type": "application/json" },
    body: JSON.stringify({ name: "pc" }),
  });
  const { token: pairingToken } = (await pair.json()) as { token: string };
  const instanceId = app.instances.redeemPairingToken(pairingToken)!.instanceId;
  const response = await app.app.request(`/api/instances/${instanceId}/rpc`, {
    method: "POST",
    headers: { cookie, "content-type": "application/json" },
    body: JSON.stringify({ name: "plugins.list", input: {} }),
  });
  expect(await response.json()).toEqual({ ok: false, error: "instance offline", code: "instance-offline" });
});

test("/ws/rpc is cookie-authenticated and account-scoped", async () => {
  const relay = await startRelayServer({ dbPath: ":memory:", httpPort: 0, host: "127.0.0.1" });
  const base = `http://127.0.0.1:${relay.httpPort}`;
  const account = relay.runtime.accounts.createAccount("admin");
  const { token } = relay.runtime.accounts.createLoginToken(account.id);
  const login = await fetch(`${base}/api/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ token }),
  });
  const cookie = login.headers.get("set-cookie")?.split(";")[0] ?? "";
  const other = relay.runtime.accounts.createAccount("other");

  const refused = new WebSocket(`ws://127.0.0.1:${relay.httpPort}/ws/rpc`);
  const refusedOpen = await new Promise<boolean>((resolve) => {
    refused.on("error", () => resolve(false));
    refused.on("open", () => { refused.close(); resolve(true); });
  });
  expect(refusedOpen).toBe(false);

  const socket = new WebSocket(`ws://127.0.0.1:${relay.httpPort}/ws/rpc`, { headers: { cookie } });
  const browserFrames = frameReader(socket);
  const event = { type: "plugin.changed" as const, pluginId: "acme", enabled: false, revision: 4 };
  let connector: WebSocket | null = null;
  try {
    await new Promise<void>((resolve, reject) => {
      socket.once("open", () => resolve());
      socket.once("error", reject);
    });
    expect(relay.runtime.rpcWeb.broadcast(other.id, event)).toBe(0);

    // The real path: an authenticated connector publishes `rpc.event`, the hub
    // validates it and fans it out to its account's browser socket.
    const redeemed = relay.runtime.instances.redeemPairingToken(
      relay.runtime.instances.issuePairingToken(account.id, "pc", 600_000).token,
    )!;
    const connectorSocket = new WebSocket(`ws://127.0.0.1:${relay.httpPort}/gateway`);
    connector = connectorSocket;
    await new Promise<void>((resolve, reject) => {
      connectorSocket.once("open", () => resolve());
      connectorSocket.once("error", reject);
    });
    const authResponse = new Promise<void>((resolve, reject) => {
      connectorSocket.once("message", (data) => {
        const decoded = decodeEnvelope(String(data));
        decoded.ok && decoded.envelope.kind === "res" ? resolve() : reject(new Error("unexpected auth frame"));
      });
    });
    connectorSocket.send(encodeEnvelope({
      protocolVersion: RELAY_PROTOCOL_VERSION,
      kind: "req",
      id: "auth-1",
      type: INSTANCE_AUTH,
      payload: { instanceId: redeemed.instanceId, credential: redeemed.credential },
    }));
    await authResponse;

    // Authenticating the connector broadcasts its online edge to this account's
    // browser sockets. Consume that frame first so the assertion below still
    // covers the `plugin.changed` fan-out this test is named for.
    await expectOnlineStatus(browserFrames, redeemed.instanceId);
    connectorSocket.send(encodeEnvelope({
      protocolVersion: RELAY_PROTOCOL_VERSION,
      kind: "event",
      type: RELAY_RPC_EVENT_TYPE,
      payload: { event },
    }));
    expect(await browserFrames.next()).toEqual(event);
  } finally {
    connector?.close();
    socket.close();
    await relay.close();
  }
});

test("/ws/rpc plugin.changed attribution reaches only opt-in sockets of the connector account", async () => {
  const relay = await startRelayServer({ dbPath: ":memory:", httpPort: 0, host: "127.0.0.1" });
  const base = `http://127.0.0.1:${relay.httpPort}`;
  const account = relay.runtime.accounts.createAccount("admin");
  const { token } = relay.runtime.accounts.createLoginToken(account.id);
  const login = await fetch(`${base}/api/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ token }),
  });
  const cookie = login.headers.get("set-cookie")?.split(";")[0] ?? "";
  const other = relay.runtime.accounts.createAccount("other");
  const { token: otherToken } = relay.runtime.accounts.createLoginToken(other.id);
  const otherLogin = await fetch(`${base}/api/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ token: otherToken }),
  });
  const otherCookie = otherLogin.headers.get("set-cookie")?.split(";")[0] ?? "";

  const plain = new WebSocket(`ws://127.0.0.1:${relay.httpPort}/ws/rpc`, { headers: { cookie } });
  const optedIn = new WebSocket(`ws://127.0.0.1:${relay.httpPort}/ws/rpc?pluginAttribution=1`, { headers: { cookie } });
  const outsider = new WebSocket(`ws://127.0.0.1:${relay.httpPort}/ws/rpc?pluginAttribution=1`, { headers: { cookie: otherCookie } });
  const sockets = [plain, optedIn, outsider];
  const plainFrames = frameReader(plain);
  const optedInFrames = frameReader(optedIn);
  const outsiderFrames = frameReader(outsider);
  let connector: WebSocket | null = null;
  try {
    for (const socket of sockets) {
      await new Promise<void>((resolve, reject) => {
        socket.once("open", () => resolve());
        socket.once("error", reject);
      });
    }

    const redeemed = relay.runtime.instances.redeemPairingToken(
      relay.runtime.instances.issuePairingToken(account.id, "pc", 600_000).token,
    )!;
    const connectorSocket = new WebSocket(`ws://127.0.0.1:${relay.httpPort}/gateway`);
    connector = connectorSocket;
    await new Promise<void>((resolve, reject) => {
      connectorSocket.once("open", () => resolve());
      connectorSocket.once("error", reject);
    });
    const authResponse = new Promise<void>((resolve, reject) => {
      connectorSocket.once("message", (data) => {
        const decoded = decodeEnvelope(String(data));
        decoded.ok && decoded.envelope.kind === "res" ? resolve() : reject(new Error("unexpected auth frame"));
      });
    });
    connectorSocket.send(encodeEnvelope({
      protocolVersion: RELAY_PROTOCOL_VERSION,
      kind: "req",
      id: "auth-1",
      type: INSTANCE_AUTH,
      payload: { instanceId: redeemed.instanceId, credential: redeemed.credential },
    }));
    await authResponse;

    // The connector's online edge reaches both same-account sockets, and only
    // those: the other account's opted-in socket must stay silent.
    await expectOnlineStatus(plainFrames, redeemed.instanceId);
    await expectOnlineStatus(optedInFrames, redeemed.instanceId);
    expect(await outsiderFrames.next(250)).toBe("timeout");

    const event = { type: "plugin.changed" as const, pluginId: "acme", enabled: false, revision: 4 };
    connectorSocket.send(encodeEnvelope({
      protocolVersion: RELAY_PROTOCOL_VERSION,
      kind: "event",
      type: RELAY_RPC_EVENT_TYPE,
      payload: { event },
    }));
    // Undeclared sockets keep the exact legacy raw frame (strict-schema safe).
    expect(await plainFrames.next()).toEqual(event);
    // Declared sockets get the authenticated source around the same inner event.
    expect(await optedInFrames.next()).toEqual({ data: event, instanceId: redeemed.instanceId });
    // The other account's opted-in socket receives nothing from this connector.
    expect(await outsiderFrames.next(250)).toBe("timeout");

    // Other event types stay raw even on declared sockets.
    const status = { type: "runtime.status" as const, status: { instanceId: redeemed.instanceId, online: true, capabilities: [] } };
    connectorSocket.send(encodeEnvelope({
      protocolVersion: RELAY_PROTOCOL_VERSION,
      kind: "event",
      type: RELAY_RPC_EVENT_TYPE,
      payload: { event: status },
    }));
    expect(await optedInFrames.next()).toEqual(status);
    expect(await plainFrames.next()).toEqual(status);
  } finally {
    connector?.close();
    for (const socket of sockets) socket.close();
    await relay.close();
  }
});
