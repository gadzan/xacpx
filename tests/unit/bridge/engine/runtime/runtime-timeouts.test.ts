import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { SessionConfigOption } from "@agentclientprotocol/sdk";

import type { NativeAcpClient } from "../../../../../src/acp/native-acp-runtime";
import type { AcpClientOptions, AcpRuntimeEvent } from "../../../../../src/acp/acp-client";
import { RuntimeEngine } from "../../../../../src/bridge/engine/runtime-engine";

function modelOption(): SessionConfigOption {
  return {
    type: "select",
    id: "model",
    name: "Model",
    category: "model",
    currentValue: "m1",
    options: [{ value: "m1", name: "M1" }],
  };
}

function fakeClient(overrides: Partial<NativeAcpClient>): NativeAcpClient {
  return {
    initialize: async () => ({ protocolVersion: 1, agentCapabilities: { promptCapabilities: {} } }) as never,
    newSession: async () => ({ sessionId: "s1", configOptions: [modelOption()] }) as never,
    loadSession: async () => ({ sessionId: "s1", configOptions: [modelOption()] }) as never,
    resumeSession: async () => ({ sessionId: "s1", configOptions: [modelOption()] }) as never,
    prompt: () => ({
      result: Promise.resolve({ stopReason: "end_turn" as const }),
      events: (async function* (): AsyncIterable<AcpRuntimeEvent> {})(),
    }) as never,
    cancel: async () => {},
    setMode: async () => ({}),
    setModel: async () => ({ configOptions: [modelOption()] }),
    setConfigOption: async () => ({ configOptions: [modelOption()] }),
    closeSession: async () => ({}),
    listSessions: async () => ({ sessions: [] }),
    close: async () => {},
    ...overrides,
  } as NativeAcpClient;
}

function input(dir: string) {
  return {
    agent: "mock",
    cwd: dir,
    name: "demo",
    logicalSessionId: "lid-1",
    agentArgv: ["mock-agent", "--acp"],
  };
}

test("RuntimeEngine applies sessionInitTimeoutMs to ACP initialization", async () => {
  const dir = await mkdtemp(join(tmpdir(), "xacpx-init-timeout-"));
  let sessions = 0;
  let closes = 0;
  const engine = new RuntimeEngine({
    stateDir: join(dir, "sessions"),
    queueDir: join(dir, "queue"),
    permissionMode: "approve-all",
    sessionInitTimeoutMs: 40,
    clientFactory: (_options: AcpClientOptions) => fakeClient({
      newSession: () => {
        sessions += 1;
        if (sessions > 1) return Promise.resolve({ sessionId: "s1", configOptions: [modelOption()] }) as never;
        return new Promise(() => {});
      },
      close: async () => { closes += 1; },
    }),
  });
  engine.start();
  try {
    await expect(engine.ensureSession(input(dir))).rejects.toMatchObject({ code: "RUNTIME_SESSION_INIT_TIMEOUT" });
    expect(closes).toBeGreaterThanOrEqual(1);
    await expect(engine.ensureSession(input(dir))).resolves.toEqual({});
  } finally {
    await engine.dispose();
    await rm(dir, { recursive: true, force: true });
  }
});

test("RuntimeEngine closes a client created after initialization was aborted", async () => {
  const dir = await mkdtemp(join(tmpdir(), "xacpx-init-abort-"));
  let factories = 0;
  let closes = 0;
  const engine = new RuntimeEngine({
    stateDir: join(dir, "sessions"),
    queueDir: join(dir, "queue"),
    permissionMode: "approve-all",
    sessionInitTimeoutMs: 20,
    sessionQuiescenceTimeoutMs: 50,
    clientFactory: () => {
      factories += 1;
      if (factories > 1) return fakeClient({ close: async () => { closes += 1; } });
      return new Promise((resolve) => setTimeout(() => resolve(fakeClient({
        close: async () => { closes += 1; },
      })), 60));
    },
  });
  engine.start();
  try {
    await expect(engine.ensureSession(input(dir))).rejects.toMatchObject({ code: "RUNTIME_SESSION_INIT_TIMEOUT" });
    await Bun.sleep(100);
    expect(closes).toBeGreaterThanOrEqual(1);
    await expect(engine.ensureSession(input(dir))).resolves.toEqual({});
  } finally {
    await engine.dispose();
    await rm(dir, { recursive: true, force: true });
  }
});

test("RuntimeEngine cancels a silent turn after turnIdleTimeoutSeconds", async () => {
  const dir = await mkdtemp(join(tmpdir(), "xacpx-idle-timeout-"));
  let cancels = 0;
  let promptCalls = 0;
  let clients = 0;
  let closes = 0;
  const engine = new RuntimeEngine({
    stateDir: join(dir, "sessions"),
    queueDir: join(dir, "queue"),
    permissionMode: "approve-all",
    turnIdleTimeoutSeconds: 0.05,
    sessionQuiescenceTimeoutMs: 50,
    clientFactory: (_options: AcpClientOptions) => {
      clients += 1;
      const closeDelay = clients === 1 ? 100 : 0;
      return fakeClient({
        prompt: () => {
          promptCalls += 1;
          if (promptCalls > 1) {
            return {
              result: Promise.resolve({ stopReason: "end_turn" as const }),
              events: (async function* (): AsyncIterable<AcpRuntimeEvent> {})(),
            } as never;
          }
          return {
            result: new Promise(() => {}),
            events: (async function* (): AsyncIterable<AcpRuntimeEvent> {})(),
          } as never;
        },
        cancel: async () => { cancels += 1; },
        close: async () => {
          if (closeDelay > 0) await Bun.sleep(closeDelay);
          closes += 1;
        },
      });
    },
  });
  engine.start();
  try {
    await expect(engine.prompt({ ...input(dir), text: "silent" }))
      .rejects.toMatchObject({ code: "RUNTIME_TURN_IDLE_TIMEOUT" });
    expect(cancels).toBe(1);
    await expect(engine.prompt({ ...input(dir), text: "after timeout" }))
      .resolves.toMatchObject({ text: expect.any(String) });
    expect(closes).toBeGreaterThanOrEqual(1);
  } finally {
    await engine.dispose();
    await rm(dir, { recursive: true, force: true });
  }
});

test("RuntimeEngine fails a follow-up prompt instead of wedging on a stuck shutdown", async () => {
  const dir = await mkdtemp(join(tmpdir(), "xacpx-shutdown-stuck-"));
  const engine = new RuntimeEngine({
    stateDir: join(dir, "sessions"),
    queueDir: join(dir, "queue"),
    permissionMode: "approve-all",
    turnIdleTimeoutSeconds: 0.03,
    sessionQuiescenceTimeoutMs: 30,
    clientFactory: (_options: AcpClientOptions) => fakeClient({
      prompt: () => ({
        result: new Promise(() => {}),
        events: (async function* (): AsyncIterable<AcpRuntimeEvent> {})(),
      }) as never,
      close: () => new Promise(() => {}),
    }),
  });
  engine.start();
  try {
    await expect(engine.prompt({ ...input(dir), text: "silent" }))
      .rejects.toMatchObject({ code: "RUNTIME_TURN_IDLE_TIMEOUT" });
    await expect(engine.prompt({ ...input(dir), text: "after stuck shutdown" }))
      .rejects.toMatchObject({ code: "RUNTIME_WORKER_TEARDOWN_PENDING" });
  } finally {
    await expect(engine.dispose()).rejects.toMatchObject({ code: "RUNTIME_WORKER_TEARDOWN_PENDING" });
    await rm(dir, { recursive: true, force: true });
  }
});

test("RuntimeEngine resets the idle timeout on streamed events", async () => {
  const dir = await mkdtemp(join(tmpdir(), "xacpx-idle-reset-"));
  const engine = new RuntimeEngine({
    stateDir: join(dir, "sessions"),
    queueDir: join(dir, "queue"),
    permissionMode: "approve-all",
    turnIdleTimeoutSeconds: 0.2,
    clientFactory: (_options: AcpClientOptions) => fakeClient({
      prompt: () => ({
        result: new Promise((resolve) => setTimeout(() => resolve({ stopReason: "end_turn" as const }), 350)),
        events: (async function* (): AsyncIterable<AcpRuntimeEvent> {
          for (let index = 0; index < 5; index += 1) {
            await new Promise((resolve) => setTimeout(resolve, 60));
            yield { type: "text_delta", text: `tick-${index}` };
          }
        })(),
      }) as never,
    }),
  });
  engine.start();
  try {
    await expect(engine.prompt({ ...input(dir), text: "streaming" })).resolves.toMatchObject({ text: expect.any(String) });
  } finally {
    await engine.dispose();
    await rm(dir, { recursive: true, force: true });
  }
});
