import { describe, expect, test } from "bun:test";
import { CORE_RPCS } from "../../../../packages/relay-protocol/src/rpc/definitions";
import {
  RpcError,
  RpcRegistry,
  createRpcClient,
  parseRealtimeEvent,
} from "../../../../packages/relay-protocol/src/rpc/registry";
import { defineRpc } from "../../../../packages/relay-protocol/src/rpc/definitions";
import { SchemaError, s } from "../../../../packages/relay-protocol/src/rpc/schema";

const thread = {
  id: "t1",
  kind: "session",
  status: "active",
  clearEpoch: 0,
  nextSeq: 1,
  revision: 1,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
};

describe("RpcRegistry", () => {
  test("registers, dispatches, validates and disposes a core RPC", async () => {
    const registry = new RpcRegistry();
    const dispose = registry.register(CORE_RPCS["threads.get"], () => ({ thread }));
    expect(registry.has("threads.get")).toBe(true);
    expect(await registry.dispatch("threads.get", { instanceId: "i1", threadId: "t1" })).toEqual({ thread });
    await expect(registry.dispatch("threads.get", { instanceId: "i1", threadId: "t1", extra: true })).rejects.toBeInstanceOf(SchemaError);
    expect(() => registry.register(CORE_RPCS["threads.get"], () => ({ thread }))).toThrow(RpcError);
    dispose();
    dispose();
    expect(registry.has("threads.get")).toBe(false);
    await expect(registry.dispatch("threads.get", { instanceId: "i1", threadId: "t1" })).rejects.toMatchObject({ code: "unknown-rpc" });
  });

  test("rejects invalid handler output", async () => {
    const registry = new RpcRegistry();
    registry.register(CORE_RPCS["threads.get"], () => ({ thread: { ...thread, revision: -1 } }));
    await expect(registry.dispatch("threads.get", { instanceId: "i1", threadId: "t1" })).rejects.toBeInstanceOf(SchemaError);
  });

  test("supports plugin RPC namespaces and manifest export", async () => {
    const registry = new RpcRegistry();
    const def = defineRpc("plugin.acme.echo", "plugin.acme", s.object({ message: s.string().max(20) }), s.object({ message: s.string().max(20) }));
    const dispose = registry.register(def, ({ message }) => ({ message }));
    expect(await registry.dispatch("plugin.acme.echo", { message: "hello" })).toEqual({ message: "hello" });
    const manifest = registry.listManifest();
    expect(manifest).toHaveLength(1);
    expect(manifest[0]).toMatchObject({ name: "plugin.acme.echo", domain: "plugin.acme" });
    expect(manifest[0]!.input).toMatchObject({ type: "object", additionalProperties: false });
    expect(manifest[0]!.output).toMatchObject({ type: "object", additionalProperties: false });
    dispose();
    expect(registry.listManifest()).toEqual([]);

    const camel = defineRpc("plugin.acme.runDetail", "plugin.acme", s.object({}), s.object({}));
    const disposeCamel = registry.register(camel, () => ({}));
    expect(registry.listManifest()[0]).toMatchObject({ name: "plugin.acme.runDetail" });
    disposeCamel();
  });

  test("rejects invalid RPC names", () => {
    const registry = new RpcRegistry();
    const def = defineRpc("acme.echo", "acme", s.object({}), s.object({}));
    expect(() => registry.register(def, () => ({}))).toThrow(RpcError);
  });

  test("creates a strongly typed client over a transport", async () => {
    const calls: Array<{ name: string; input: unknown }> = [];
    const client = createRpcClient(async (name, input) => {
      calls.push({ name, input });
      return { thread };
    });
    expect(await client["threads.get"]({ instanceId: "i1", threadId: "t1" })).toEqual({ thread });
    expect(calls).toEqual([{ name: "threads.get", input: { instanceId: "i1", threadId: "t1" } }]);
  });
});

describe("realtime events", () => {
  test("parses the unified thread event envelope", () => {
    const event = {
      type: "thread.event",
      instanceId: "i1",
      threadId: "t1",
      seq: 1,
      event: {
        id: "e1",
        threadId: "t1",
        seq: 1,
        kind: "message",
        payload: { text: "hello" },
        createdAt: "2026-01-01T00:00:00.000Z",
      },
    };
    expect(parseRealtimeEvent(event)).toEqual(event);
  });

  test("parses terminal output and rejects unknown event keys", () => {
    const event = {
      type: "terminal.output",
      instanceId: "i1",
      terminalId: "term1",
      generation: "g1",
      epoch: 0,
      sequence: 1,
      dataBase64: "aGk=",
    };
    expect(parseRealtimeEvent(event)).toEqual(event);
    expect(() => parseRealtimeEvent({ ...event, extra: true })).toThrow(SchemaError);
  });
});
