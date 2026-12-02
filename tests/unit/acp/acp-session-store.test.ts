import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  AcpSessionStore,
  type AcpSessionInput,
  type AcpSessionMessage,
} from "../../../src/acp/acp-session-store";

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((directory) =>
    rm(directory, { recursive: true, force: true }),
  ));
});

async function createStore(): Promise<{ directory: string; store: AcpSessionStore }> {
  const directory = await mkdtemp(join(tmpdir(), "xacpx-acp-store-"));
  temporaryDirectories.push(directory);
  return { directory, store: new AcpSessionStore({ stateDir: join(directory, "state") }) };
}

function sessionInput(overrides: Partial<AcpSessionInput> = {}): AcpSessionInput {
  return {
    sessionKey: "wx:test/session 1",
    acpSessionId: "acp-session-1",
    agent: "claude",
    agentCommand: ["node", "mock agent.mjs"],
    cwd: "D:\\workspace\\project",
    model: "claude-sonnet",
    effort: "high",
    modeId: "code",
    ...overrides,
  };
}

const userMessage: AcpSessionMessage = {
  id: "message-user-1",
  role: "user",
  parts: [{ type: "text", text: "read the file" }],
};

const agentMessage: AcpSessionMessage = {
  id: "message-agent-1",
  role: "agent",
  parts: [
    { type: "text", text: "done" },
    {
      type: "tool_call",
      toolCallId: "tool-1",
      machineToolName: "Read",
      rawInput: { file_path: "README.md" },
      rawOutput: { content: "hello" },
      _meta: { claudeCode: { toolName: "Read" } },
    },
  ],
};

describe("AcpSessionStore", () => {
  test("atomically persists session metadata and structured history", async () => {
    const { directory, store } = await createStore();
    const saved = await store.save(sessionInput({ createdAt: "2026-01-01T00:00:00.000Z" }));
    expect(saved.closed).toBe(false);
    expect(saved.messages).toEqual([]);

    await store.appendMessage(saved.sessionKey, userMessage);
    const updated = await store.appendMessage(saved.sessionKey, agentMessage);

    const reopened = new AcpSessionStore(store.stateDir);
    expect(await reopened.load(saved.sessionKey)).toEqual(updated);
    expect(await reopened.findByAcpSessionId("acp-session-1")).toEqual(updated);
    expect(updated.messages[1]?.parts[1]).toMatchObject({
      machineToolName: "Read",
      rawInput: { file_path: "README.md" },
      rawOutput: { content: "hello" },
      _meta: { claudeCode: { toolName: "Read" } },
    });

    const files = await readdir(directory, { recursive: true });
    expect(files.filter((file) => String(file).endsWith(".json"))).toHaveLength(1);
    expect(files.some((file) => String(file).endsWith(".tmp"))).toBe(false);
  });

  test("preserves createdAt across saves and supports delete/discovery", async () => {
    const { store } = await createStore();
    const first = await store.save(sessionInput({ createdAt: "2026-02-01T00:00:00.000Z" }));
    const second = await store.save(sessionInput({
      acpSessionId: "acp-session-2",
      agent: "codex",
      agentCommand: "codex acp",
      model: "gpt-5",
      closed: true,
    }));
    expect(second.createdAt).toBe(first.createdAt);
    expect(second.updatedAt >= first.updatedAt).toBe(true);

    await store.save(sessionInput({
      sessionKey: "wx:other",
      acpSessionId: "acp-session-3",
      agent: "qoder",
    }));
    expect(await store.list()).toHaveLength(2);
    expect((await store.findByAcpSessionId("acp-session-2"))?.agent).toBe("codex");
    expect(await store.findByAcpSessionId("missing")).toBeUndefined();

    expect(await store.remove(first.sessionKey)).toBe(true);
    expect(await store.load(first.sessionKey)).toBeUndefined();
    expect(await store.remove(first.sessionKey)).toBe(false);
    expect(await store.findByAcpSessionId("acp-session-1")).toBeUndefined();
    expect(await store.list()).toHaveLength(1);
  });
});
