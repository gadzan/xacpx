import { expect, test } from "bun:test";

import type { RpcGatewayPort } from "xacpx/plugin-api";

import { RelayChannel } from "../../../../packages/channel-relay/src/channel";
import { RPC_SCHEMA_REQUEST_TYPE, WEB_SHELL_ASSET_REQUEST_TYPE } from "../../../../packages/channel-relay/src/rpc-transport";

class MemoryCredentialStore {
  load() { return { instanceId: "i", credential: "c", relayUrl: "ws://h:1" }; }
  save() {}
  clear() {}
}

function startInput(abortSignal: AbortSignal) {
  return {
    agent: { chat: async () => ({ text: "" }) },
    abortSignal,
    logger: { info: async () => {}, error: async () => {}, debug: async () => {} },
    control: { events: { subscribe: () => () => undefined }, listSessions: () => [] },
    coreVersion: "0.24.11",
  } as never;
}

async function waitUntil(predicate: () => boolean): Promise<void> {
  const deadline = Date.now() + 2_000;
  while (!predicate()) {
    if (Date.now() >= deadline) throw new Error("timed out waiting for connector");
    await Bun.sleep(5);
  }
}

async function withChannel(gateway: RpcGatewayPort | undefined, run: (request: (type: string, payload: unknown) => Promise<unknown>) => Promise<void>) {
  let onRequest: ((type: string, payload: unknown) => Promise<unknown>) | undefined;
  const channel = new RelayChannel({ url: "ws://h:1", pairingToken: "t" }, {
    credentialStore: new MemoryCredentialStore(),
    ...(gateway ? { rpcGateway: gateway } : {}),
    createClient: (options) => {
      onRequest = (type, payload) => new Promise((resolve) => options.onRequest({ type, payload }, resolve));
      return { start: () => undefined, stop: () => undefined, sendEvent: () => undefined };
    },
  });
  const controller = new AbortController();
  const started = channel.start(startInput(controller.signal));
  await waitUntil(() => onRequest !== undefined);
  try {
    await run(onRequest!);
  } finally {
    controller.abort();
    await started;
  }
}

test("the connector forwards web shell assets and RPC schema requests", async () => {
  const assets: Array<{ target: string; path: string }> = [];
  const schema = { version: 1 as const, rpcs: [], realtimeEvents: {} };
  const gateway = {
    subscribe: () => () => undefined,
    resolveWebShellAsset: async (target: "active" | "preview", path: string) => {
      assets.push({ target, path });
      return { body: new TextEncoder().encode(`<h1>${target}</h1>`), contentType: "text/html; charset=utf-8" };
    },
    listRpcSchema: () => schema,
  } as unknown as RpcGatewayPort;
  await withChannel(gateway, async (request) => {
    expect(await request(WEB_SHELL_ASSET_REQUEST_TYPE, { target: "preview", path: "nested/index.html" })).toEqual({
      ok: true,
      bodyBase64: Buffer.from("<h1>preview</h1>").toString("base64"),
      contentType: "text/html; charset=utf-8",
    });
    expect(await request(WEB_SHELL_ASSET_REQUEST_TYPE, {})).toMatchObject({ ok: true });
    expect(assets).toEqual([{ target: "preview", path: "nested/index.html" }, { target: "active", path: "index.html" }]);
    expect(await request(RPC_SCHEMA_REQUEST_TYPE, {})).toEqual({ ok: true, schema });
  });
});

test("the connector preserves web shell and schema errors and fails closed without a gateway", async () => {
  const gateway = {
    subscribe: () => () => undefined,
    resolveWebShellAsset: async () => { throw Object.assign(new Error("missing shell"), { code: "web-shell-asset-not-found" }); },
    listRpcSchema: () => { throw Object.assign(new Error("schema unavailable"), { code: "rpc-schema-unavailable" }); },
  } as unknown as RpcGatewayPort;
  await withChannel(gateway, async (request) => {
    expect(await request(WEB_SHELL_ASSET_REQUEST_TYPE, { path: "missing.js" })).toEqual({ ok: false, error: "missing shell", code: "web-shell-asset-not-found" });
    expect(await request(RPC_SCHEMA_REQUEST_TYPE, {})).toEqual({ ok: false, error: "schema unavailable", code: "rpc-schema-unavailable" });
  });
  await withChannel(undefined, async (request) => {
    expect(await request(WEB_SHELL_ASSET_REQUEST_TYPE, {})).toEqual({ ok: false, error: "web-shell-assets-unavailable", code: "web-shell-assets-unavailable" });
    expect(await request(RPC_SCHEMA_REQUEST_TYPE, {})).toEqual({ ok: false, error: "rpc-schema-unavailable", code: "rpc-schema-unavailable" });
  });
  await withChannel({ subscribe: () => () => undefined } as unknown as RpcGatewayPort, async (request) => {
    expect(await request(WEB_SHELL_ASSET_REQUEST_TYPE, {})).toMatchObject({ ok: false, code: "web-shell-assets-unavailable" });
    expect(await request(RPC_SCHEMA_REQUEST_TYPE, {})).toMatchObject({ ok: false, code: "rpc-schema-unavailable" });
  });
  await withChannel({
    subscribe: () => () => undefined,
    resolveWebShellAsset: () => { throw new Error("sync shell failure"); },
    listRpcSchema: () => { throw new Error("sync schema failure"); },
  } as unknown as RpcGatewayPort, async (request) => {
    expect(await request(WEB_SHELL_ASSET_REQUEST_TYPE, {})).toEqual({ ok: false, error: "sync shell failure", code: "web-shell-asset-not-found" });
    expect(await request(RPC_SCHEMA_REQUEST_TYPE, {})).toEqual({ ok: false, error: "sync schema failure", code: "rpc-schema-failed" });
  });
});
