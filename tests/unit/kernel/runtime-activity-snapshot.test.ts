import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { SessionConfigOption } from "@agentclientprotocol/sdk";

import type { NativeAcpClient } from "../../../src/acp/native-acp-runtime.js";
import type { AcpClientOptions } from "../../../src/acp/acp-client.js";
import { RuntimeEngine } from "../../../src/bridge/engine/runtime-engine.js";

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

function fakeClient(promptResult: Promise<unknown>): NativeAcpClient {
  return {
    initialize: async () => ({ protocolVersion: 1, agentCapabilities: { promptCapabilities: {} } }) as never,
    newSession: async () => ({ sessionId: "s1", configOptions: [modelOption()] }) as never,
    loadSession: async () => ({ sessionId: "s1", configOptions: [modelOption()] }) as never,
    resumeSession: async () => ({ sessionId: "s1", configOptions: [modelOption()] }) as never,
    prompt: () => ({
      result: promptResult,
      events: (async function* (): AsyncIterable<never> {})(),
    }) as never,
    cancel: async () => {},
    setMode: async () => ({}),
    setModel: async () => ({ configOptions: [modelOption()] }),
    setConfigOption: async () => ({ configOptions: [modelOption()] }),
    closeSession: async () => ({}),
    listSessions: async () => ({ sessions: [] }),
    close: async () => {},
  } as NativeAcpClient;
}

test("RuntimeEngine.activitySnapshot is not busy with no activity and busy during an active turn", async () => {
  const dir = await mkdtemp(join(tmpdir(), "xacpx-activity-snapshot-"));
  let releasePrompt!: (value: { stopReason: "end_turn" }) => void;
  const promptGate = new Promise<{ stopReason: "end_turn" }>((resolve) => { releasePrompt = resolve; });
  const engine = new RuntimeEngine({
    stateDir: join(dir, "sessions"),
    queueDir: join(dir, "queue"),
    permissionMode: "approve-all",
    clientFactory: (_options: AcpClientOptions) => fakeClient(promptGate),
  });
  try {
    engine.start();
    expect(engine.activitySnapshot()).toEqual({ busy: false });
    const input = {
      agent: "mock",
      cwd: dir,
      name: "demo",
      logicalSessionId: "lid-1",
      agentArgv: ["mock-agent", "--acp"],
    };
    const pending = engine.prompt({ ...input, text: "hello" });
    // Let the turn actually start executing before sampling.
    for (let i = 0; i < 50 && !engine.activitySnapshot().busy; i += 1) {
      await Bun.sleep(10);
    }
    expect(engine.activitySnapshot()).toEqual({ busy: true });
    releasePrompt({ stopReason: "end_turn" });
    await pending;
    expect(engine.activitySnapshot()).toEqual({ busy: false });
  } finally {
    await engine.dispose();
    await rm(dir, { recursive: true, force: true });
  }
});
