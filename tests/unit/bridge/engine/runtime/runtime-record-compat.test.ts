import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { access, mkdtemp, readFile, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { AcpSessionStore, type AcpSessionMessage } from "../../../../../src/acp/acp-session-store";
import { findAcpSessionRecordId } from "../../../../../src/bridge/engine/runtime-engine";
import { rmTemp } from "../../../../helpers/rm-temp";

/**
 * Native Runtime record compatibility: the Runtime-shaped record is owned by
 * AcpSessionStore and must remain readable across store instances without the
 * legacy acpx CLI or ~/.acpx/sessions sharing its on-disk format.
 */

const sessionKey = "wx:test/native-runtime";
const cwd = "D:\\workspace\\project";
const agentCommand = "mock-acp --stdio";
const messages: AcpSessionMessage[] = [
  {
    id: "user-1",
    role: "user",
    parts: [{ type: "text", text: "read README.md" }],
  },
  {
    id: "agent-1",
    role: "agent",
    parts: [
      { type: "reasoning", text: "I should inspect the file first." },
      { type: "text", text: "The file contains hello." },
      {
        type: "tool_call",
        toolCallId: "tool-1",
        machineToolName: "Read",
        rawInput: { file_path: "README.md" },
        rawOutput: { content: "hello" },
        _meta: { claudeCode: { toolName: "Read" } },
      },
    ],
  },
];

async function withStore(run: (stateDir: string, store: AcpSessionStore) => Promise<void>): Promise<void> {
  const directory = await mkdtemp(join(tmpdir(), "xacpx-native-record-"));
  const stateDir = join(directory, "acp-sessions");
  try {
    await run(stateDir, new AcpSessionStore(stateDir));
  } finally {
    await rmTemp(directory);
  }
}

test("a Runtime-shaped record is byte-for-byte readable by a second store instance", async () => {
  await withStore(async (stateDir, store) => {
    const saved = await store.save({
      sessionKey,
      acpSessionId: "acp-native-1",
      agent: "mock",
      agentCommand,
      cwd,
      model: "mock-model",
      effort: "high",
      modeId: "code",
      messages,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:01.000Z",
    });
    const filename = `${createHash("sha256").update(sessionKey).digest("hex")}.json`;
    const recordFile = join(stateDir, filename);
    const firstBytes = await readFile(recordFile, "utf8");

    const reopened = new AcpSessionStore(stateDir);
    expect(await reopened.load(sessionKey)).toEqual(saved);
    expect(await readFile(join(reopened.stateDir, filename), "utf8")).toBe(firstBytes);
  });
});

test("text, reasoning and tool parts including machineToolName survive save → load", async () => {
  await withStore(async (_stateDir, store) => {
    const saved = await store.save({
      sessionKey,
      acpSessionId: "acp-native-2",
      agent: "mock",
      agentCommand,
      cwd,
    });
    for (const message of messages) {
      await store.appendMessage(saved.sessionKey, message);
    }

    const loaded = await new AcpSessionStore(store.stateDir).load(sessionKey);
    expect(loaded?.messages).toEqual(messages);
    expect(loaded?.messages[1]?.parts[2]).toMatchObject({
      type: "tool_call",
      machineToolName: "Read",
      rawInput: { file_path: "README.md" },
    });
  });
});

test("findAcpSessionRecordId resolves sessionKey + cwd + agentCommand and rejects a different cwd", async () => {
  await withStore(async (stateDir, store) => {
    await store.save({
      sessionKey,
      acpSessionId: "acp-native-3",
      agent: "mock",
      agentCommand,
      cwd,
      messages,
    });

    expect(await findAcpSessionRecordId({ name: sessionKey, cwd, agentCommand }, stateDir)).toEqual({
      kind: "found",
      recordId: sessionKey,
    });
    expect(await findAcpSessionRecordId({ name: sessionKey, cwd: "D:\\workspace\\other", agentCommand }, stateDir)).toEqual({
      kind: "absent",
    });
  });
});

test("remove leaves no record behind for that sessionKey", async () => {
  await withStore(async (stateDir, store) => {
    await store.save({
      sessionKey,
      acpSessionId: "acp-native-4",
      agent: "mock",
      agentCommand,
      cwd,
      messages,
    });
    const recordFile = join(stateDir, `${createHash("sha256").update(sessionKey).digest("hex")}.json`);
    expect(await store.remove(sessionKey)).toBe(true);
    await expect(access(recordFile)).rejects.toThrow();
    expect(await new AcpSessionStore(stateDir).load(sessionKey)).toBeUndefined();
    expect(await readdir(stateDir)).toEqual([]);
  });
});
