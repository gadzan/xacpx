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

function fakeClient(calls: { prompt: number; close: number }): NativeAcpClient {
  return {
    initialize: async () => ({ protocolVersion: 1, agentCapabilities: { promptCapabilities: {} } }) as never,
    newSession: async () => ({ sessionId: "s1", configOptions: [modelOption()] }) as never,
    loadSession: async () => ({ sessionId: "s1", configOptions: [modelOption()] }) as never,
    resumeSession: async () => ({ sessionId: "s1", configOptions: [modelOption()] }) as never,
    prompt: () => {
      calls.prompt += 1;
      return {
        result: Promise.resolve({ stopReason: "end_turn" as const }),
        events: (async function* (): AsyncIterable<AcpRuntimeEvent> {
          yield { type: "text_delta", text: "hi" };
        })(),
      } as never;
    },
    cancel: async () => {},
    setMode: async () => ({}),
    setModel: async () => ({ configOptions: [modelOption()] }),
    setConfigOption: async () => ({ configOptions: [modelOption()] }),
    closeSession: async () => ({}),
    listSessions: async () => ({ sessions: [] }),
    close: async () => { calls.close += 1; },
  } as NativeAcpClient;
}

test("RuntimeEngine clears a warm session's permission policy when switching back to default", async () => {
  const dir = await mkdtemp(join(tmpdir(), "xacpx-in-process-perm-"));
  const calls = { prompt: 0, close: 0 };
  try {
    const engine = new RuntimeEngine({
      stateDir: join(dir, "sessions"),
      queueDir: join(dir, "queue"),
      permissionMode: "approve-all",
      clientFactory: (_options: AcpClientOptions) => fakeClient(calls),
    });
    engine.start();
    const input = {
      agent: "mock",
      cwd: dir,
      name: "demo",
      logicalSessionId: "lid-perm",
      agentArgv: ["mock-agent", "--acp"],
    };
    const readOnly = {
      permissionMode: "approve-reads" as const,
      permissionPolicy: { autoApprove: ["read", "search"], defaultAction: "deny" as const },
    };
    await expect(engine.prompt({ ...input, ...readOnly, text: "read-only turn" })).resolves.toMatchObject({ text: "hi" });
    await expect(engine.prompt({ ...input, text: "default turn" })).resolves.toMatchObject({ text: "hi" });
    await expect(engine.prompt({ ...input, ...readOnly, text: "read-only again" })).resolves.toMatchObject({ text: "hi" });
    await expect(engine.prompt({
      ...input,
      permissionMode: "approve-all",
      permissionPolicy: null,
      text: "explicit null clear",
    })).resolves.toMatchObject({ text: "hi" });
    expect(calls.prompt).toBe(4);
    await engine.dispose();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("RuntimeEngine runs a session in-process with no bridge or worker child", async () => {
  const dir = await mkdtemp(join(tmpdir(), "xacpx-in-process-"));
  const calls = { prompt: 0, close: 0 };
  try {
    const engine = new RuntimeEngine({
      stateDir: join(dir, "sessions"),
      queueDir: join(dir, "queue"),
      permissionMode: "approve-all",
      clientFactory: (_options: AcpClientOptions) => fakeClient(calls),
    });
    const input = {
      agent: "mock",
      cwd: dir,
      name: "demo",
      logicalSessionId: "lid-1",
      agentArgv: ["mock-agent", "--acp"],
    };
    await expect(engine.prompt({ ...input, text: "hello" })).rejects.toThrow("runtime engine is not started");
    engine.start();
    const events: string[] = [];
    const reply = await engine.prompt({ ...input, text: "hello" }, (event) => {
      if (event.type === "prompt.segment") events.push(event.text);
    });
    expect(reply.text).toBe("hi");
    expect(events).toEqual(["hi"]);
    expect(calls.prompt).toBe(1);
    expect((await engine.isSessionWarm(input)).warm).toBe(true);
    await Promise.all([engine.dispose(), engine.dispose()]);
    expect(calls.close).toBe(1);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("CP-005: claude plugins flow to native sessions and fingerprint drift recycles", async () => {
  const dir = await mkdtemp(join(tmpdir(), "xacpx-cp005-engine-"));
  const seen: unknown[] = [];
  const calls = { prompt: 0, close: 0 };
  const factory = ((_options: AcpClientOptions) => ({
    initialize: async () => ({ protocolVersion: 1, agentCapabilities: { promptCapabilities: {} } }) as never,
    newSession: async (params: unknown) => { seen.push(params); return { sessionId: "s1", configOptions: [modelOption()] }; },
    loadSession: async (params: unknown) => { seen.push(params); return { sessionId: "s1", configOptions: [modelOption()] }; },
    resumeSession: async (params: unknown) => { seen.push(params); return { sessionId: "s1", configOptions: [modelOption()] }; },
    prompt: () => { calls.prompt += 1; return { result: Promise.resolve({ stopReason: "end_turn" as const }), events: (async function* () { yield { type: "text_delta", text: "hi" }; })() } as never; },
    cancel: async () => {},
    setMode: async () => ({}),
    setModel: async () => ({ configOptions: [modelOption()] }),
    setConfigOption: async () => ({ configOptions: [modelOption()] }),
    closeSession: async () => ({}),
    listSessions: async () => ({ sessions: [] }),
    close: async () => { calls.close += 1; },
  })) as never;
  try {
    const engine = new RuntimeEngine({
      stateDir: join(dir, "sessions"),
      queueDir: join(dir, "queue"),
      permissionMode: "approve-all",
      clientFactory: factory as never,
    });
    engine.start();
    const base = { agent: "claude", cwd: dir, name: "demo", logicalSessionId: "lid-cp005" };
    const pluginsA = [{ type: "local" as const, path: "/plugins/a" }];
    const pluginsB = [{ type: "local" as const, path: "/plugins/b" }];
    await engine.ensureSession({ ...base, claudePlugins: pluginsA });
    expect(seen.some((p) => JSON.stringify(p).includes("/plugins/a"))).toBe(true);
    const afterFirst = seen.length;
    await engine.ensureSession({ ...base, claudePlugins: pluginsA });
    expect(seen.length).toBe(afterFirst);
    await engine.ensureSession({ ...base, claudePlugins: pluginsB });
    expect(seen.length).toBeGreaterThan(afterFirst);
    expect(seen.some((p) => JSON.stringify(p).includes("/plugins/b"))).toBe(true);
    await engine.ensureSession({ ...base, permissionMode: "approve-reads", claudePlugins: pluginsA });
    const lastParams = JSON.stringify(seen[seen.length - 1] ?? {});
    expect(lastParams.includes("/plugins/")).toBe(false);
    await engine.dispose();
  } finally { await rm(dir, { recursive: true, force: true }); }
});
