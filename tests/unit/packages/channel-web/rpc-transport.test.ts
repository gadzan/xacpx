import { expect, test } from "bun:test";

import { WebSocket } from "ws";
import { defineRpc, s } from "@ganglion/xacpx-relay-protocol";
import { createRpcGateway } from "@ganglion/xacpx-control-bridge";

import { createXacpxKernel } from "../../../../src/kernel/index";
import { startLocalWebServer } from "../../../../packages/channel-web/src/server";

const fakeEngine = () => ({
  start: () => undefined,
  dispose: async () => undefined,
});

function control() {
  return {
    events: { subscribe: () => () => undefined },
    sessions: { list: async () => [] },
    prompt: async () => ({ accepted: true }),
  };
}

async function kernelWithEcho() {
  const kernel = await createXacpxKernel({ runtime: { createEngine: fakeEngine } });
  const echo = (ctx: import("cordis").Context) => {
    ctx.rpc.register(
      defineRpc("plugin.acme.echo", "acme", s.object({ text: s.string() }), s.object({ text: s.string() })),
      (input) => ({ text: input.text }),
    );
    ctx.rpc.register(
      defineRpc("plugin.attachments.upload", "attachments", s.object({ contentBase64: s.string() }), s.object({ size: s.number() })),
      (input) => ({ size: input.contentBase64.length }),
    );
  };
  echo.inject = ["rpc"];
  kernel.plugins.register({ id: "acme", name: "Acme", version: "1.0.0", component: echo });
  await kernel.plugins.set("acme", true);
  return kernel;
}

test("POST /api/rpc reaches core and hot-pluggable Cordis RPCs", async () => {
  const kernel = await kernelWithEcho();
  const local = startLocalWebServer({
    config: { host: "127.0.0.1", port: 0, terminal: { enabled: false } },
    port: 0,
    control: control() as never,
    rpcGateway: createRpcGateway({ rpc: kernel.rpc }),
  });
  const server = await local;
  const origin = `http://127.0.0.1:${server.port}`;
  try {
    const core = await fetch(`${origin}/api/rpc`, {
      method: "POST",
      headers: { "content-type": "application/json", host: `127.0.0.1:${server.port}` },
      body: JSON.stringify({ name: "plugins.list", input: {} }),
    });
    expect(core.status).toBe(200);
    expect(await core.json()).toMatchObject({ ok: true, data: { plugins: expect.any(Array) } });

    const echo = await fetch(`${origin}/api/rpc`, {
      method: "POST",
      headers: { "content-type": "application/json", host: `127.0.0.1:${server.port}` },
      body: JSON.stringify({ name: "plugin.acme.echo", input: { text: "hi" } }),
    });
    expect(await echo.json()).toEqual({ ok: true, data: { text: "hi" } });
  } finally {
    await server.close();
    await kernel.stop();
  }
});

test("POST /api/rpc enforces a streaming limit and only raises it for attachment uploads", async () => {
  const kernel = await kernelWithEcho();
  const server = await startLocalWebServer({
    config: { host: "127.0.0.1", port: 0, terminal: { enabled: false } },
    port: 0,
    control: control() as never,
    rpcGateway: createRpcGateway({ rpc: kernel.rpc }),
  });
  const host = `127.0.0.1:${server.port}`;
  const postChunked = async (body: string): Promise<{ status: number; text: string }> => {
    const bytes = new TextEncoder().encode(body);
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(bytes.slice(0, 64 * 1024));
        controller.enqueue(bytes.slice(64 * 1024));
        controller.close();
      },
    });
    const response = await server.local.app.request(`http://${host}/api/rpc`, {
      method: "POST",
      headers: { "content-type": "application/json", host },
      body: stream,
      duplex: "half",
    } as RequestInit);
    return { status: response.status, text: await response.text() };
  };
  try {
    const ordinary = await postChunked(JSON.stringify({ name: "plugins.list", input: {}, padding: "x".repeat(3 * 1024 * 1024) }));
    expect(ordinary.status).toBe(413);

    const substringBypass = await postChunked(JSON.stringify({
      name: "settings.update",
      input: { value: `plugin.attachments.upload${"A".repeat(3 * 1024 * 1024)}` },
    }));
    expect(substringBypass.status).toBe(413);

    const nestedName = await postChunked(JSON.stringify({
      input: { name: "plugin.attachments.upload", padding: "x".repeat(3 * 1024 * 1024) },
    }));
    expect(nestedName.status).toBe(413);

    const shadowedName = await postChunked(`{"name":"plugin.attachments.upload","input":{"contentBase64":"${"x".repeat(3 * 1024 * 1024)}"},"name":"settings.update"}`);
    expect(shadowedName.status).toBe(413);

    const uploadBody = JSON.stringify({ name: "plugin.attachments.upload", input: { contentBase64: "x".repeat(3 * 1024 * 1024) } });
    const uploadResponse = await server.local.app.request(`http://${host}/api/rpc`, {
      method: "POST",
      headers: { "content-type": "application/json", host },
      body: uploadBody,
    });
    const upload = { status: uploadResponse.status, text: await uploadResponse.text() };
    expect(upload.status).toBe(200);
    expect(JSON.parse(upload.text)).toMatchObject({ ok: true, data: { size: 3 * 1024 * 1024 } });
  } finally {
    await server.close();
    await kernel.stop();
  }
});

test("GET /api/plugins/:pluginId/web/* serves confined plugin assets without caching", async () => {
  const kernel = await kernelWithEcho();
  const gateway = createRpcGateway({ rpc: kernel.rpc });
  const server = await startLocalWebServer({
    config: { host: "127.0.0.1", port: 0, terminal: { enabled: false } },
    port: 0,
    control: control() as never,
    rpcGateway: {
      ...gateway,
      resolvePluginWebAsset: async (pluginId, relPath) => {
        if (pluginId !== "demo" || relPath !== "web/app.js") {
          throw Object.assign(new Error("not found"), { code: "invalid-plugin-asset" });
        }
        return { body: new TextEncoder().encode("export const ok = true;"), contentType: "text/javascript; charset=utf-8" };
      },
    },
  });
  const origin = `http://127.0.0.1:${server.port}`;
  try {
    const asset = await fetch(`${origin}/api/plugins/demo/web/web/app.js`, {
      headers: { host: `127.0.0.1:${server.port}` },
    });
    expect(asset.status).toBe(200);
    expect(asset.headers.get("content-type")).toBe("text/javascript; charset=utf-8");
    expect(asset.headers.get("cache-control")).toBe("no-store");
    expect(asset.headers.get("x-content-type-options")).toBe("nosniff");
    expect(await asset.text()).toBe("export const ok = true;");

    const denied = await fetch(`${origin}/api/plugins/demo/web/secret.js`, {
      headers: { host: `127.0.0.1:${server.port}` },
    });
    expect(denied.status).toBe(403);
  } finally {
    await server.close();
    await kernel.stop();
  }
});

test("POST /api/rpc requires the local web session when a token is configured", async () => {
  const kernel = await kernelWithEcho();
  const server = await startLocalWebServer({
    config: { host: "127.0.0.1", port: 0, token: "secret", terminal: { enabled: false } },
    port: 0,
    control: control() as never,
    rpcGateway: createRpcGateway({ rpc: kernel.rpc }),
  });
  const host = `127.0.0.1:${server.port}`;
  try {
    const denied = await fetch(`http://${host}/api/rpc`, {
      method: "POST",
      headers: { "content-type": "application/json", host },
      body: JSON.stringify({ name: "plugins.list", input: {} }),
    });
    expect(denied.status).toBe(401);

    const login = await fetch(`http://${host}/api/login`, {
      method: "POST",
      headers: { "content-type": "application/json", host },
      body: JSON.stringify({ token: "secret" }),
    });
    const cookie = login.headers.get("set-cookie")?.split(";")[0] ?? "";
    const allowed = await fetch(`http://${host}/api/rpc`, {
      method: "POST",
      headers: { "content-type": "application/json", host, cookie },
      body: JSON.stringify({ name: "plugins.list", input: {} }),
    });
    expect(allowed.status).toBe(200);
    expect(await allowed.json()).toMatchObject({ ok: true });
  } finally {
    await server.close();
    await kernel.stop();
  }
});

test("/ws/rpc streams validated realtime events to an authenticated local socket", async () => {
  const kernel = await kernelWithEcho();
  const gateway = createRpcGateway({ rpc: kernel.rpc });
  const server = await startLocalWebServer({
    config: { host: "127.0.0.1", port: 0, token: "secret", terminal: { enabled: false } },
    port: 0,
    control: control() as never,
    rpcGateway: gateway,
  });
  const host = `127.0.0.1:${server.port}`;
  const login = await fetch(`http://${host}/api/login`, {
    method: "POST",
    headers: { "content-type": "application/json", host },
    body: JSON.stringify({ token: "secret" }),
  });
  const cookie = login.headers.get("set-cookie")?.split(";")[0] ?? "";
  const socket = new WebSocket(`ws://${host}/ws/rpc`, { headers: { cookie } });
  try {
    await new Promise<void>((resolve, reject) => {
      socket.once("open", () => resolve());
      socket.once("error", reject);
    });
    const received = new Promise<unknown>((resolve) => {
      socket.once("message", (data) => resolve(JSON.parse(String(data))));
    });
    gateway.publish({ type: "plugin.changed", pluginId: "acme", enabled: false, revision: 2 });
    expect(await received).toEqual({ type: "plugin.changed", pluginId: "acme", enabled: false, revision: 2 });
  } finally {
    socket.close();
    await server.close();
    await kernel.stop();
  }
});
