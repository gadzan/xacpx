import { expect, test } from "bun:test";

import {
  CORE_RPCS,
  createRpcClient,
  defineRpc,
  RpcError,
  RpcRegistry,
  s,
  type RealtimeEvent,
} from "@ganglion/xacpx-relay-protocol";
import { createRpcGateway } from "@ganglion/xacpx-control-bridge";

import { createXacpxKernel } from "../../../../src/kernel/index.js";

test("gateway returns { ok, data } for a validated core RPC and { ok, error } for failures", async () => {
  const rpc = new RpcRegistry();
  rpc.register(CORE_RPCS["runtime.health.get"], (input) => ({
    status: { instanceId: input.instanceId, online: true, capabilities: [] },
  }));
  const gateway = createRpcGateway({ rpc });

  await expect(gateway.handle({
    name: "runtime.health.get",
    input: { instanceId: "local" },
  })).resolves.toEqual({
    ok: true,
    data: { status: { instanceId: "local", online: true, capabilities: [] } },
  });

  await expect(gateway.handle({ name: "runtime.health.get", input: { instanceId: 42 } }))
    .resolves.toMatchObject({ ok: false, code: "schema-error" });
  await expect(gateway.handle({ name: "unknown.rpc", input: {} }))
    .resolves.toMatchObject({ ok: false, code: "unknown-rpc" });
  await expect(gateway.handle({ nope: true }))
    .resolves.toMatchObject({ ok: false, code: "invalid-request" });
});

test("gateway preserves RpcError codes and bridges only valid realtime envelopes", async () => {
  const rpc = new RpcRegistry();
  rpc.register(
    defineRpc("plugin.acme.fail", "acme", s.object({}), s.object({ ok: s.boolean() })),
    () => {
      throw new RpcError("acme-failed", "the acme plugin refused");
    },
  );
  const gateway = createRpcGateway({ rpc });
  const received: RealtimeEvent[] = [];
  const unsubscribe = gateway.subscribe((event) => received.push(event));

  await expect(gateway.handle({ name: "plugin.acme.fail", input: {} })).resolves.toEqual({
    ok: false,
    error: "the acme plugin refused",
    code: "acme-failed",
  });

  expect(gateway.publish({ type: "plugin.changed", pluginId: "acme", enabled: true, revision: 2 }))
    .toEqual({ type: "plugin.changed", pluginId: "acme", enabled: true, revision: 2 });
  expect(gateway.publish({ kind: "legacy-event" })).toBeUndefined();
  expect(received).toEqual([{ type: "plugin.changed", pluginId: "acme", enabled: true, revision: 2 }]);
  unsubscribe();
});

test("createRpcClient drives the gateway into Cordis, including hot-plugged plugin RPCs", async () => {
  const kernel = await createXacpxKernel({
    runtime: { createEngine: () => ({ start: () => {}, dispose: async () => {} }) },
  });
  const gateway = createRpcGateway({ rpc: kernel.rpc });
  const client = createRpcClient(async (name, input) => {
    const response = await gateway.handle({ name, input });
    if (!response.ok) throw new Error(response.code);
    return response.data;
  });

  const acme = (ctx: import("cordis").Context) => {
    ctx.rpc.register(
      defineRpc("plugin.acme.echo", "acme", s.object({ text: s.string() }), s.object({ text: s.string() })),
      (input) => ({ text: input.text }),
    );
  };
  acme.inject = ["rpc"];

  try {
    expect(await client["plugins.list"]({})).toEqual({ plugins: [] });
    const fiber = await kernel.plugin(acme);
    await expect(client["plugin.acme.echo"]({ text: "hello" })).resolves.toEqual({ text: "hello" });
    await fiber.dispose();
    await expect(client["plugin.acme.echo"]({ text: "again" })).rejects.toThrow("unknown-rpc");
  } finally {
    await kernel.stop();
  }
});
