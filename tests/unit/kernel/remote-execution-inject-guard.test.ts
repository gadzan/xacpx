import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, expect, test } from "bun:test";

import { RuntimeEngine } from "../../../src/bridge/engine/runtime-engine";
import type { EngineInjectInput, EngineSessionInput } from "../../../src/bridge/engine/runtime-engine-contract";
import { RuntimeQueueStore } from "../../../src/bridge/engine/runtime/runtime-queue";
import { RemoteExecutionRouter } from "../../../src/remote-agent/remote-execution-router";
import { RuntimeTransport } from "../../../src/transport/runtime-transport";
import type { AcpClientOptions, AcpRuntimeEvent } from "../../../src/acp/acp-client";
import type { NativeAcpClient } from "../../../src/acp/native-acp-runtime";
import type { ResolvedSession } from "../../../src/transport/types";

const engines: RuntimeEngine[] = [];
const dirs: string[] = [];

afterEach(async () => {
  while (engines.length > 0) {
    const engine = engines.pop()!;
    await engine.dispose().catch(() => {});
  }
  while (dirs.length > 0) {
    const dir = dirs.pop()!;
    for (let attempt = 0; attempt < 20; attempt += 1) {
      try { rmSync(dir, { recursive: true, force: true }); break; } catch { await Bun.sleep(25); }
    }
  }
});

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "xacpx-remote-inject-"));
  dirs.push(dir);
  return dir;
}

function makeEngine(calls: Record<string, number>, clientFactory: (options: AcpClientOptions) => NativeAcpClient): { engine: RuntimeEngine; dir: string; queueDir: string } {
  const dir = tempDir();
  const queueDir = join(dir, "queue");
  const engine = new RuntimeEngine({
    stateDir: join(dir, "sessions"),
    queueDir,
    permissionMode: "approve-all",
    clientFactory,
  });
  engines.push(engine);
  engine.start();
  return { engine, dir, queueDir };
}

function basicClient(calls: Record<string, number>): NativeAcpClient {
  return {
    initialize: async () => {
      calls.init += 1;
      return { protocolVersion: 1, agentCapabilities: { promptCapabilities: {} } } as never;
    },
    newSession: async () => {
      calls.newSession += 1;
      return { sessionId: "s1", configOptions: [] } as never;
    },
    loadSession: async () => {
      calls.newSession += 1;
      return { sessionId: "s1", configOptions: [] } as never;
    },
    resumeSession: async () => ({ sessionId: "s1", configOptions: [] }) as never,
    prompt: () => {
      calls.prompt += 1;
      return {
        result: Promise.resolve({ stopReason: "end_turn" as const }),
        events: (async function* (): AsyncIterable<AcpRuntimeEvent> {
          yield { type: "text_delta", text: "local" };
        })(),
      } as never;
    },
    cancel: async () => { calls.cancel += 1; },
    setMode: async () => ({}),
    setModel: async () => ({ configOptions: [] }),
    setConfigOption: async () => ({ configOptions: [] }),
    closeSession: async () => { calls.closeSession += 1; return {}; },
    listSessions: async () => ({ sessions: [] }),
    close: async () => { calls.close += 1; },
  } as NativeAcpClient;
}

function resolved(transportSession: string, dir: string, executionInstanceId?: string): ResolvedSession {
  return {
    alias: transportSession,
    agent: "mock",
    driver: "mock",
    workspace: dir,
    transportSession,
    cwd: dir,
    ...(executionInstanceId ? { executionInstanceId } : {}),
  };
}

test("transport.injectMessage rejects a remote target before enqueue and never spawns locally", async () => {
  const calls = { init: 0, newSession: 0, prompt: 0, cancel: 0, closeSession: 0, close: 0 };
  const { engine, dir, queueDir } = makeEngine(calls, () => basicClient(calls));
  const transport = new RuntimeTransport(engine);

  await expect(transport.injectMessage(resolved("s", dir, "instance-b"), {
    text: "must not enqueue remotely", messageId: "m1", mode: "queue",
  })).rejects.toThrow("remote-execution-unsupported");
  const direct: EngineInjectInput = {
    agent: "mock", cwd: dir, name: "s", logicalSessionId: "s", executionInstanceId: "instance-b",
    text: "must not enqueue directly", messageId: "m2", mode: "queue",
  } as EngineInjectInput;
  await expect(engine.injectMessage(direct)).rejects.toThrow("remote-execution-unsupported");

  await new Promise((resolve) => setTimeout(resolve, 350));
  expect(calls).toEqual({ init: 0, newSession: 0, prompt: 0, cancel: 0, closeSession: 0, close: 0 });
  expect(await new RuntimeQueueStore(queueDir).load("s")).toBeUndefined();
  expect(existsSync(queueDir)).toBe(false);
});

test("remote ensure failure does not leave a remote catalog that makes inject retry forever", async () => {
  const calls = { init: 0, newSession: 0, prompt: 0, cancel: 0, closeSession: 0, close: 0 };
  const { engine, dir, queueDir } = makeEngine(calls, () => basicClient(calls));
  const transport = new RuntimeTransport(engine);
  const remote = resolved("s", dir, "instance-b");

  await expect(transport.ensureSession(remote)).rejects.toThrow("remote-execution-unsupported");
  await expect(transport.injectMessage(remote, {
    text: "queued after failed ensure", messageId: "m1", mode: "queue",
  })).rejects.toThrow("remote-execution-unsupported");
  await new Promise((resolve) => setTimeout(resolve, 350));
  expect(calls).toEqual({ init: 0, newSession: 0, prompt: 0, cancel: 0, closeSession: 0, close: 0 });
  expect(await new RuntimeQueueStore(queueDir).load("s")).toBeUndefined();
});

test("RemoteExecutionRouter keeps local canonical and legacy local aliases on the local transport", async () => {
  const calls = { init: 0, newSession: 0, prompt: 0, cancel: 0, closeSession: 0, close: 0 };
  const { engine, dir } = makeEngine(calls, () => basicClient(calls));
  const router = new RemoteExecutionRouter({
    localTransport: new RuntimeTransport(engine),
    getRemoteTransport: () => undefined,
    getLocalInstanceId: () => "instance-a",
  });

  const canonical = { ...resolved("canonical-session", dir, "instance-a"), alias: "canonical-session" };
  const legacy = { ...resolved("legacy-local-session", dir, "local"), alias: "legacy-local-session" };
  await expect(router.ensureSession(canonical)).resolves.toBeUndefined();
  await expect(router.prompt(canonical, "local canonical")).resolves.toEqual({ text: "local" });
  await expect(router.ensureSession(legacy)).resolves.toBeUndefined();
  await expect(router.prompt(legacy, "local alias")).resolves.toEqual({ text: "local" });
  expect(calls.init).toBeGreaterThan(0);
  expect(calls.newSession).toBe(2);
  expect(calls.prompt).toBe(2);
});

test("remote non-spawn operations fail closed without touching a warm same-key local session, and local cancel/delete still work", async () => {
  const calls = { init: 0, newSession: 0, prompt: 0, cancel: 0, closeSession: 0, close: 0 };
  let resolvePrompt!: (value: { stopReason: "cancelled" | "end_turn" }) => void;
  const pending = Promise.withResolvers<void>();
  const clientFactory = (): NativeAcpClient => ({
    ...basicClient(calls),
    prompt: () => {
      calls.prompt += 1;
      const result = new Promise<{ stopReason: "cancelled" | "end_turn" }>((resolve) => { resolvePrompt = resolve; });
      const events = (async function* (): AsyncIterable<AcpRuntimeEvent> {
        await pending.promise;
      })();
      return { result, events } as never;
    },
    cancel: async () => {
      calls.cancel += 1;
      pending.resolve();
      resolvePrompt({ stopReason: "cancelled" });
    },
  });
  const { engine, dir } = makeEngine(calls, clientFactory);
  const transport = new RuntimeTransport(engine);
  const local = resolved("s", dir);
  const remoteSameKey = resolved("s", dir, "instance-b");

  await transport.ensureSession(local);
  expect(calls.newSession).toBe(1);
  expect(await transport.hasSession(local)).toBe(true);

  let localPromptError: unknown;
  const localPrompt = transport.prompt(local, "local turn").then(
    () => ({ resolved: true as const }),
    (error) => {
      localPromptError = error;
      return { resolved: false as const };
    },
  );
  for (let index = 0; index < 500; index += 1) {
    if (calls.prompt === 1) break;
    await Bun.sleep(5);
  }
  expect(calls.prompt).toBe(1);

  await expect(transport.cancel(remoteSameKey)).rejects.toThrow("remote-execution-unsupported");
  expect(calls.cancel).toBe(0);
  const settledEarly = await Promise.race([
    localPrompt.then(() => "settled"),
    new Promise<string>((resolve) => setTimeout(() => resolve("pending"), 100)),
  ]);
  expect(settledEarly).toBe("pending");

  await expect(transport.cancel(local)).resolves.toMatchObject({ cancelled: true });
  expect(calls.cancel).toBe(1);
  await expect(localPrompt).resolves.toEqual({ resolved: false });
  expect(String(localPromptError)).toContain("cancelled");
  expect(await transport.hasSession(local)).toBe(true);

  for (const operation of [
    () => transport.deleteSession(remoteSameKey),
    () => transport.removeSession(remoteSameKey),
    () => transport.freeWarmProcess(remoteSameKey),
    () => transport.releaseLogicalSession(remoteSameKey),
    () => transport.hasSession(remoteSameKey),
    () => transport.isSessionWarm(remoteSameKey),
    () => transport.tailSessionHistory(remoteSameKey, 10),
  ]) {
    await expect(operation()).rejects.toThrow("remote-execution-unsupported");
  }
  expect(await transport.hasSession(local)).toBe(true);
  expect(await transport.isSessionWarm(local)).toBe(true);
  expect(await transport.tailSessionHistory(local, 10)).toBeTypeOf("object");

  await expect(transport.deleteSession(local)).resolves.toBeUndefined();
  expect(calls.close).toBeGreaterThan(0);
  expect(await transport.hasSession(local)).toBe(false);
});
