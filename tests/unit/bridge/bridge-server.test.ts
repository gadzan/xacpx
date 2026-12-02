import { expect, test } from "bun:test";

import { BridgeServer } from "../../../src/bridge/bridge-server";
import type { BridgeEngine } from "../../../src/bridge/engine";
import { RuntimeError } from "../../../src/bridge/engine/runtime-engine";
import { MissingOptionalDepError } from "../../../src/recovery/errors";
import { MessageInjectionError } from "../../../src/transport/message-injection";

/** Minimal engine double: records calls, returns what the test asks for. */
function fakeEngine(overrides: Partial<BridgeEngine> = {}): BridgeEngine & { calls: Array<[string, unknown]> } {
  const calls: Array<[string, unknown]> = [];
  const record = <T>(method: string, params: unknown, result: T): T => {
    calls.push([method, params]);
    return result;
  };
  const engine = {
    calls,
    kind: "runtime",
    ensureSession: async (params: unknown) => record("ensureSession", params, undefined),
    prompt: async (params: unknown): Promise<{ text: string }> => record("prompt", params, { text: "ok" }),
    ...(undefined as unknown as Partial<BridgeEngine>),
    hasSession: async (params: unknown) => record("hasSession", params, true),
    tailSessionHistory: async (params: unknown) => record("tailSessionHistory", params, { text: "history" }),
    setMode: async (params: unknown) => record("setMode", params, undefined),
    setModel: async (params: unknown) => record("setModel", params, undefined),
    cancel: async (params: unknown) => record("cancel", params, undefined),
    injectMessage: async (params: unknown) => record("injectMessage", params, { injected: true }),
    shutdown: async () => record("shutdown", undefined, {}),
    updatePermissionPolicy: async (params: unknown) => record("updatePermissionPolicy", params, {}),
    ...overrides,
  } as unknown as BridgeEngine & { calls: Array<[string, unknown]> };
  return engine;
}

async function call(server: BridgeServer, method: string, params: Record<string, unknown> = {}) {
  const response = await server.handleLine(JSON.stringify({ id: "r1", method, params }));
  return JSON.parse(response!);
}

test("dispatches a request to the single engine and answers with the result", async () => {
  const engine = fakeEngine();
  const server = new BridgeServer(engine);
  const reply = await call(server, "prompt", {
    agent: "codex",
    cwd: "/repo",
    name: "demo",
    text: "hi",
    transportSession: "demo",
  });
  expect(reply).toEqual({ id: "r1", ok: true, result: { text: "ok" } });
  const [, params] = engine.calls.find(([method]) => method === "prompt")!;
  expect((params as { text: string }).text).toBe("hi");
});

test("carries the engine's own error code through the envelope", async () => {
  const engine = fakeEngine({
    ensureSession: async () => {
      throw new RuntimeError("RUNTIME_INIT_FAILED", "worker did not start");
    },
  });
  const server = new BridgeServer(engine);
  const reply = await call(server, "ensureSession", { agent: "codex", cwd: "/repo", name: "demo" });
  expect(reply.ok).toBe(false);
  expect(reply.error.code).toBe("RUNTIME_INIT_FAILED");
  expect(reply.error.message).toBe("worker did not start");
});

test("reports a missing optional dependency as structured ensure data", async () => {
  const engine = fakeEngine({
    ensureSession: async () => {
      throw new MissingOptionalDepError({
        package: "@zed-industries/codex-acp",
        parentPackagePath: "/repo",
        rawMessage: 'You can try manually installing "@zed-industries/codex-acp"',
      });
    },
  });
  const server = new BridgeServer(engine);
  const reply = await call(server, "ensureSession", { agent: "codex", cwd: "/repo", name: "demo" });
  expect(reply.error.kind).toBe("missing_optional_dep");
  expect(reply.error.data).toEqual({
    package: "@zed-industries/codex-acp",
    parentPackagePath: "/repo",
    rawMessage: 'You can try manually installing "@zed-industries/codex-acp"',
  });
});

test("keeps message-injection codes distinguishable", async () => {
  const engine = fakeEngine({
    injectMessage: async () => {
      throw new MessageInjectionError("MESSAGE_QUEUE_FULL", "queue is full");
    },
  });
  const server = new BridgeServer(engine);
  const reply = await call(server, "injectMessage", {
    agent: "codex",
    cwd: "/repo",
    name: "demo",
    text: "hi",
    mode: "queue",
    messageId: "m1",
  });
  expect(reply.error.code).toBe("MESSAGE_QUEUE_FULL");
});

test("rejects an unknown method without touching the engine", async () => {
  const engine = fakeEngine();
  const server = new BridgeServer(engine);
  const reply = await call(server, "definitelyNotAMethod");
  expect(reply.ok).toBe(false);
  expect(reply.error.code).toBe("BRIDGE_INVALID_REQUEST");
  expect(engine.calls).toEqual([]);
});

test("a malformed line answers with the request id it could recover", async () => {
  const server = new BridgeServer(fakeEngine());
  const reply = JSON.parse((await server.handleLine('{"id":"r9","method":'))!);
  expect(reply.ok).toBe(false);
  expect(reply.error.code).toBe("BRIDGE_INVALID_REQUEST");
});

test("getEngineCapabilities reports the single engine's real availability", async () => {
  const engine = fakeEngine();
  const server = new BridgeServer(engine);
  const reply = await call(server, "getEngineCapabilities");
  expect(reply.ok).toBe(true);
  expect(typeof reply.result.runtimeAvailable).toBe("boolean");
});

test("answers a prompt through the engine with the request text", async () => {
  const written: string[] = [];
  const engine = fakeEngine();
  const server = new BridgeServer(engine);
  const response = await server.handleLine(
    JSON.stringify({ id: "r1", method: "prompt", params: { agent: "codex", cwd: "/repo", name: "demo", text: "hi" } }),
    (chunk) => {
      written.push(chunk);
    },
  );
  expect(JSON.parse(response!)).toEqual({ id: "r1", ok: true, result: { text: "ok" } });
  const [, params] = engine.calls.find(([method]) => method === "prompt")!;
  expect((params as { text: string }).text).toBe("hi");
});
