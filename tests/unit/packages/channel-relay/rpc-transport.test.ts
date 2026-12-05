import { expect, test } from "bun:test";

import { createRpcGateway } from "@ganglion/xacpx-control-bridge";
import { defineRpc, s } from "@ganglion/xacpx-relay-protocol";

import { RelayChannel } from "../../../../packages/channel-relay/src/channel";
import { RELAY_PLUGIN_ASSET_REQUEST_TYPE, RELAY_RPC_EVENT_TYPE, RELAY_RPC_REQUEST_TYPE } from "../../../../packages/channel-relay/src/rpc-transport";
import { createXacpxKernel } from "../../../../src/kernel/index";

class MemoryCredentialStore {
  load() { return { instanceId: "i", credential: "c", relayUrl: "ws://h:1" }; }
  save() {}
  clear() {}
}

async function waitUntil(predicate: () => boolean, label: string): Promise<void> {
  const deadline = Date.now() + 2_000;
  while (!predicate()) {
    if (Date.now() >= deadline) throw new Error(`timed out waiting for ${label}`);
    await Bun.sleep(5);
  }
}

function makeStartInput(overrides: Record<string, unknown> = {}) {
  return {
    agent: { chat: async () => ({ text: "" }) },
    abortSignal: new AbortController().signal,
    quota: {} as never,
    logger: { info: async () => {}, error: async () => {}, debug: async () => {} },
    control: {
      events: { subscribe: () => () => undefined },
      listSessions: () => [],
    },
    coreVersion: "0.11.0",
    ...overrides,
  };
}

test("the connector forwards unified RPC frames and publishes kernel events upward", async () => {
  const kernel = await createXacpxKernel({
    runtime: { createEngine: () => ({ start: () => undefined, dispose: async () => undefined }) },
  });
  const echo = (ctx: import("cordis").Context) => {
    ctx.rpc.register(
      defineRpc("plugin.acme.echo", "acme", s.object({ text: s.string() }), s.object({ text: s.string() })),
      (input) => ({ text: input.text }),
    );
  };
  echo.inject = ["rpc"];
  kernel.plugins.register({ id: "acme", name: "Acme", version: "1.0.0", component: echo });
  await kernel.plugins.set("acme", true);
  const gateway = createRpcGateway({ rpc: kernel.rpc });

  const events: Array<{ type: string; payload: unknown }> = [];
  let options: {
    onRequest: (envelope: { type: string; payload: unknown }, respond: (payload: unknown) => void) => void;
  } | undefined;
  const channel = new RelayChannel({ url: "ws://h:1", pairingToken: "t" }, {
    credentialStore: new MemoryCredentialStore(),
    rpcGateway: gateway,
    createClient: (clientOptions) => {
      options = clientOptions;
      return {
        start: () => undefined,
        stop: () => undefined,
        sendEvent: (type: string, payload: unknown) => { events.push({ type, payload }); },
      };
    },
  });
  const controller = new AbortController();
  const started = channel.start(makeStartInput({ abortSignal: controller.signal }) as never);
  await waitUntil(() => options !== undefined, "client options");

  try {
    const answered = await new Promise<unknown>((resolve) => {
      options!.onRequest(
        { type: RELAY_RPC_REQUEST_TYPE, payload: { name: "plugin.acme.echo", input: { text: "hi" } } },
        resolve,
      );
    });
    expect(answered).toEqual({ ok: true, data: { text: "hi" } });

    gateway.publish({ type: "plugin.changed", pluginId: "acme", enabled: false, revision: 3 });
    await waitUntil(() => events.length > 0, "rpc event");
    expect(events[0]).toEqual({
      type: RELAY_RPC_EVENT_TYPE,
      payload: { event: { type: "plugin.changed", pluginId: "acme", enabled: false, revision: 3 } },
    });
  } finally {
    controller.abort();
    await started;
    await kernel.stop();
  }
});

test("the connector resolves plugin web assets through the kernel gateway", async () => {
  const kernel = await createXacpxKernel({
    runtime: { createEngine: () => ({ start: () => undefined, dispose: async () => undefined }) },
  });
  const gateway = {
    ...createRpcGateway({ rpc: kernel.rpc }),
    resolvePluginWebAsset: async (pluginId: string, relPath: string) => {
      expect({ pluginId, relPath }).toEqual({ pluginId: "demo", relPath: "web/app.js" });
      return { body: new TextEncoder().encode("export const ok = true;"), contentType: "text/javascript; charset=utf-8" };
    },
  };
  let options: { onRequest: (envelope: { type: string; payload: unknown }, respond: (payload: unknown) => void) => void } | undefined;
  const channel = new RelayChannel({ url: "ws://h:1", pairingToken: "t" }, {
    credentialStore: new MemoryCredentialStore(),
    rpcGateway: gateway,
    createClient: (clientOptions) => {
      options = clientOptions;
      return { start: () => undefined, stop: () => undefined, sendEvent: () => undefined };
    },
  });
  const controller = new AbortController();
  const started = channel.start(makeStartInput({ abortSignal: controller.signal }) as never);
  await waitUntil(() => options !== undefined, "client options");
  try {
    const answered = await new Promise<unknown>((resolve) => {
      options!.onRequest({ type: RELAY_PLUGIN_ASSET_REQUEST_TYPE, payload: { pluginId: "demo", path: "web/app.js" } }, resolve);
    });
    expect(answered).toEqual({
      ok: true,
      bodyBase64: Buffer.from("export const ok = true;").toString("base64"),
      contentType: "text/javascript; charset=utf-8",
    });
  } finally {
    controller.abort();
    await started;
    await kernel.stop();
  }
});

test("without a gateway the connector answers rpc-unavailable instead of hanging", async () => {
  let options: { onRequest: (envelope: { type: string; payload: unknown }, respond: (payload: unknown) => void) => void } | undefined;
  const channel = new RelayChannel({ url: "ws://h:1", pairingToken: "t" }, {
    credentialStore: new MemoryCredentialStore(),
    createClient: (clientOptions) => {
      options = clientOptions;
      return { start: () => undefined, stop: () => undefined, sendEvent: () => undefined };
    },
  });
  const controller = new AbortController();
  const started = channel.start(makeStartInput({ abortSignal: controller.signal }) as never);
  await waitUntil(() => options !== undefined, "client options");
  try {
    const answered = await new Promise<unknown>((resolve) => {
      options!.onRequest({ type: RELAY_RPC_REQUEST_TYPE, payload: { name: "plugins.list" } }, resolve);
    });
    expect(answered).toEqual({ ok: false, error: "rpc-unavailable", code: "rpc-unavailable" });
  } finally {
    controller.abort();
    await started;
  }
});
