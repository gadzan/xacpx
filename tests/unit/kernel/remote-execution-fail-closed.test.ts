import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { afterEach, expect, test } from "bun:test";

import { bootXacpxKernel, type BootedXacpxKernel, type BootXacpxKernelOptions } from "../../../src/kernel/bootstrap";
import { RuntimeEngine } from "../../../src/bridge/engine/runtime-engine";
import type { EngineSessionInput } from "../../../src/bridge/engine/runtime-engine-contract";
import { RuntimeTransport } from "../../../src/transport/runtime-transport";
import type { AcpClientOptions, AcpRuntimeEvent } from "../../../src/acp/acp-client";
import type { NativeAcpClient } from "../../../src/acp/native-acp-runtime";

const INSTANCE = "local-remote-target";
const MOCK_AGENT = resolve(import.meta.dir, "../../fixtures/mock-acp-agent.mjs");

let kernel: BootedXacpxKernel | undefined;
let root = "";

afterEach(async () => {
  if (kernel) {
    await kernel.stop();
    kernel = undefined;
  }
  if (root) {
    for (let attempt = 0; attempt < 20; attempt += 1) {
      try { rmSync(root, { recursive: true, force: true }); break; } catch { await Bun.sleep(25); }
    }
    root = "";
  }
});

async function boot(): Promise<BootedXacpxKernel> {
  root = mkdtempSync(join(tmpdir(), "xacpx-remote-target-"));
  mkdirSync(join(root, "home"), { recursive: true });
  const options: BootXacpxKernelOptions = {
    instanceId: INSTANCE,
    stateDir: root,
    dbPath: join(root, "xacpx.sqlite"),
    workspaces: [{ name: "home", cwd: join(root, "home") }],
    config: {
      agents: { mock: { driver: "mock", argv: [process.execPath, MOCK_AGENT] } },
      transport: {},
      channel: { ownerIds: [] },
      channels: [],
    } as never,
    runtime: {
      stateDir: join(root, "acp-sessions"),
      durableRootDir: root,
      queueDir: join(root, "runtime-queue"),
      permissionMode: "approve-all",
      sessionInitTimeoutMs: 15_000,
      idleTtlMs: 60_000,
    },
    scheduler: { intervalMs: 5, leaseMs: 5_000, maxConcurrent: 2 },
    schedulerPlugin: false,
    mcpPlugin: false,
    marketPlugin: false,
    webShellPlugin: false,
    autoUpdate: false,
  };
  return await bootXacpxKernel(options);
}

async function waitTerminal(threadId: string, runId: string): Promise<void> {
  for (let index = 0; index < 2000; index += 1) {
    const run = await kernel!.rpc.dispatch("turns.runs.get", {
      instanceId: INSTANCE, threadId, runId,
    }) as { turn: { state: string } };
    if (run.turn.state === "terminal") return;
    await Bun.sleep(10);
  }
  throw new Error("turn did not become terminal");
}

function fakeClient(calls: { init: number; newSession: number; prompt: number }): NativeAcpClient {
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
    cancel: async () => {},
    setMode: async () => ({}),
    setModel: async () => ({ configOptions: [] }),
    setConfigOption: async () => ({ configOptions: [] }),
    closeSession: async () => ({}),
    listSessions: async () => ({ sessions: [] }),
    close: async () => {},
  } as NativeAcpClient;
}

test("RuntimeEngine refuses a non-local execution target before constructing a local ACP session", async () => {
  const dir = mkdtempSync(join(tmpdir(), "xacpx-remote-engine-"));
  const calls = { init: 0, newSession: 0, prompt: 0 };
  const engine = new RuntimeEngine({
    stateDir: join(dir, "sessions"),
    queueDir: join(dir, "queue"),
    permissionMode: "approve-all",
    clientFactory: (_options: AcpClientOptions) => fakeClient(calls),
  });
  try {
    engine.start();
    const input = {
      agent: "mock",
      cwd: dir,
      name: "remote-session",
      logicalSessionId: "remote-session",
      agentArgv: ["mock-agent", "--acp"],
      executionInstanceId: "instance-b",
    } as EngineSessionInput;
    await expect(engine.ensureSession(input)).rejects.toThrow("remote-execution-unsupported");
    await expect(engine.prompt({ ...input, text: "hello" })).rejects.toThrow("remote-execution-unsupported");
    const transport = new RuntimeTransport(engine);
    await expect(transport.ensureSession({
      alias: "remote-alias",
      agent: "mock",
      driver: "mock",
      workspace: dir,
      transportSession: "remote-session",
      cwd: dir,
      executionInstanceId: "instance-b",
    })).rejects.toThrow("remote-execution-unsupported");
    expect(calls).toEqual({ init: 0, newSession: 0, prompt: 0 });
  } finally {
    await engine.dispose();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a turn whose persisted target switches execution to another instance fails closed without spawning the owner's local agent", async () => {
  kernel = await boot();
  const created = await kernel.rpc.dispatch("threads.create", {
    instanceId: INSTANCE, kind: "session", agent: "mock", workspace: "home", title: "Remote target",
  }) as { thread: { id: string; revision: number } };
  const threadId = created.thread.id;
  const switched = await kernel.rpc.dispatch("threads.switch.set", {
    instanceId: INSTANCE,
    threadId,
    expectedRevision: created.thread.revision,
    target: { agent: "mock", executionInstanceId: "instance-b" },
  }) as { thread: { revision: number } };
  expect(switched.thread.revision).toBe(created.thread.revision + 1);

  const sent = await kernel.rpc.dispatch("turns.send", {
    instanceId: INSTANCE, threadId, text: "must not run locally", requestId: "remote-must-fail",
  }) as { turn: { id: string } };
  await waitTerminal(threadId, sent.turn.id);
  const failure = await kernel.rpc.dispatch("turns.trace.get", {
    instanceId: INSTANCE, threadId, runId: sent.turn.id,
  }) as { trace?: { error?: string }; events?: Array<{ kind: string; payload?: { status?: string; result?: { error?: string } } }> };
  const timeline = await kernel.rpc.dispatch("threads.timeline.get", {
    instanceId: INSTANCE, threadId, afterSeq: 0, limit: 100,
  }) as { events: Array<{ kind: string; payload?: { status?: string; result?: { error?: string } } }> };
  const errors = JSON.stringify({ failure, timeline });
  expect(errors).toContain("remote-execution-unsupported");
  expect(existsSync(join(root, "home", ".mock-agent-prompts.json"))).toBe(false);
});
