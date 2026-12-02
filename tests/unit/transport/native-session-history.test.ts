import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { AcpSessionStore } from "../../../src/acp/acp-session-store";
import type { AcpSessionMessage, AcpSessionMessagePart } from "../../../src/acp/acp-session-store";
import {
  mapAcpSessionMessagesToHistory,
  readNativeSessionHistory,
} from "../../../src/transport/native-session-history";
import { historyMessagesToRows } from "../../../packages/control-bridge/src/control-bridge";
import type { ToolUseEvent } from "../../../src/channels/types";

test("maps ACP store user/agent messages into neutral history with ordered parts", () => {
  const history = mapAcpSessionMessagesToHistory([
    { role: "user", parts: [{ type: "text", text: "hello" }, { type: "text", text: "world" }] },
    {
      role: "agent",
      parts: [
        { type: "text", text: "first" },
        { type: "reasoning", text: "thinking" },
        {
          type: "tool",
          toolCallId: "t1",
          toolName: "Read File",
          kind: "read",
          rawInput: { path: "a.ts" },
          rawOutput: "export const x",
          content: [{ type: "text", text: "export const x" }],
          status: "success",
        },
        { type: "thought", text: "more thinking" },
        { type: "text", text: "second" },
      ],
    },
  ]);

  expect(history[0]).toEqual({ role: "user", text: "hello\nworld" });
  expect(history[1]?.text).toBe("first\n\nsecond");
  expect(history[1]?.parts?.map((part) => part.kind)).toEqual(["text", "reasoning", "tool", "reasoning", "text"]);
  expect(history[1]?.parts?.[2]).toEqual({
    kind: "tool",
    tool: {
      toolCallId: "t1",
      toolName: "Read File",
      kind: "read",
      rawInput: { path: "a.ts" },
      rawOutput: "export const x",
      content: [{ type: "text", text: "export const x" }],
      status: "success",
    },
  });
});

test("ACP store tool parts preserve or recover machineToolName", () => {
  const parts: AcpSessionMessagePart[] = [
    {
      type: "tool",
      machineToolName: "persisted-name",
      toolCallId: "t1",
      toolName: "Display one",
      kind: "other",
      status: "success",
    },
    {
      type: "tool",
      toolCallId: "t2",
      toolName: "Display two",
      kind: "execute",
      rawInput: { path: "xd://mcp__xacpx_agent_send" },
      status: "success",
    },
    {
      type: "tool",
      toolCallId: "t3",
      toolName: "Display three",
      kind: "execute",
      rawOutput: { details: { xdev: { tool: "mcp__terminal" } } },
      status: "success",
    },
    {
      type: "tool",
      _meta: { claudeCode: { toolName: "Read" } },
      toolCallId: "t4",
      toolName: "Display four",
      kind: "read",
      status: "success",
    },
  ];
  const tools = mapAcpSessionMessagesToHistory([{ role: "agent", parts }])[0]!.parts!
    .filter((part): part is { kind: "tool"; tool: ToolUseEvent } => part.kind === "tool")
    .map((part) => part.tool);

  expect(tools.map((tool) => tool.machineToolName)).toEqual([
    "persisted-name",
    "mcp__xacpx_agent_send",
    "mcp__terminal",
    "Read",
  ]);
});

test("ACP store mapper skips unknown shapes without throwing", () => {
  expect(mapAcpSessionMessagesToHistory(null as unknown as AcpSessionMessage[])).toEqual([]);
  expect(mapAcpSessionMessagesToHistory([
    null,
    42,
    { role: "system", parts: [{ type: "text", text: "ignored" }] },
    { role: "agent", parts: [null, { type: "image" }, { type: "tool" }] },
  ] as unknown as AcpSessionMessage[])).toEqual([{ role: "agent", text: "" }]);
});

test("a structuredContent-only tool result stays usable for receipt correlation", () => {
  const [agent] = mapAcpSessionMessagesToHistory([{
    role: "agent",
    parts: [{
      type: "tool",
      toolCallId: "t1",
      toolName: "mcp.xacpx.agent_send",
      kind: "execute",
      rawInput: { server: "xacpx", tool: "agent_send" },
      rawOutput: { structuredContent: { messageId: "msg_history_1", status: "queued" } },
      status: "success",
    }],
  }]);
  const tool = (agent!.parts!.find((part) => part.kind === "tool") as { kind: "tool"; tool: ToolUseEvent }).tool;
  expect(tool.machineToolName).toBe("agent_send");
  const rows = historyMessagesToRows([{ role: "agent", text: "", parts: [{ kind: "tool", tool }] }]);
  expect(rows[0]?.structured?.toolSteps?.[0]?.agentMessageId).toBe("msg_history_1");
});

async function saveAcpRecord(
  dir: string,
  sessionKey: string,
  acpSessionId: string,
  messages: AcpSessionMessage[],
  agentCommand: string | string[] = ["opencode", "acp"],
): Promise<void> {
  await new AcpSessionStore(dir).save({
    sessionKey,
    acpSessionId,
    agent: "opencode",
    agentCommand,
    cwd: "C:\\ws",
    messages,
  });
}

test("readNativeSessionHistory finds ACP store records by acpSessionId", async () => {
  const dir = mkdtempSync(join(tmpdir(), "acp-sessions-"));
  try {
    await saveAcpRecord(dir, "src", "ses_X", [{ role: "user", parts: [{ type: "text", text: "hi" }] }]);
    expect(await readNativeSessionHistory({ agentSessionId: "ses_X", sessionsDir: dir }))
      .toEqual([{ role: "user", text: "hi" }]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("readNativeSessionHistory filters ACP store records by normalized agentCommand", async () => {
  const dir = mkdtempSync(join(tmpdir(), "acp-sessions-"));
  try {
    await saveAcpRecord(dir, "src", "ses_X", [{ role: "user", parts: [{ type: "text", text: "hi" }] }]);
    expect(await readNativeSessionHistory({
      agentSessionId: "ses_X",
      agentCommand: " opencode   acp ",
      sessionsDir: dir,
    })).toEqual([{ role: "user", text: "hi" }]);

    await saveAcpRecord(dir, "string-command", "ses_string", [{ role: "user", parts: [{ type: "text", text: "string command" }] }], "opencode acp");
    expect(await readNativeSessionHistory({
      agentSessionId: "ses_string",
      agentCommand: "opencode acp",
      sessionsDir: dir,
    })).toEqual([{ role: "user", text: "string command" }]);

    const diagnostics: string[] = [];
    expect(await readNativeSessionHistory({
      agentSessionId: "ses_X",
      agentCommand: "codex acp",
      sessionsDir: dir,
      onDiagnostic: (diagnostic) => diagnostics.push(diagnostic),
    })).toEqual([]);
    expect(diagnostics).toEqual([expect.stringContaining("no record matches")]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("readNativeSessionHistory picks the richest ACP store record when ids are shared", async () => {
  const dir = mkdtempSync(join(tmpdir(), "acp-sessions-"));
  try {
    await saveAcpRecord(dir, "src", "ses_X", [{ role: "user", parts: [{ type: "text", text: "real history" }] }]);
    // Save the empty stub last so it is also the most recently updated record.
    await saveAcpRecord(dir, "stub", "ses_X", []);
    expect(await readNativeSessionHistory({ agentSessionId: "ses_X", sessionsDir: dir }))
      .toEqual([{ role: "user", text: "real history" }]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("readNativeSessionHistory reports empty or unmappable ACP store histories", async () => {
  const dir = mkdtempSync(join(tmpdir(), "acp-sessions-"));
  try {
    await saveAcpRecord(dir, "empty", "ses_empty", []);
    await saveAcpRecord(dir, "unmappable", "ses_unmappable", [
      { role: "system", parts: [{ type: "text", text: "ignored" }] } as unknown as AcpSessionMessage,
    ]);
    for (const agentSessionId of ["ses_empty", "ses_unmappable"]) {
      const diagnostics: string[] = [];
      expect(await readNativeSessionHistory({
        agentSessionId,
        sessionsDir: dir,
        onDiagnostic: (diagnostic) => diagnostics.push(diagnostic),
      })).toEqual([]);
      expect(diagnostics).toEqual([expect.stringContaining("hold no mappable messages")]);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("readNativeSessionHistory reports missing and corrupt ACP stores", async () => {
  const root = mkdtempSync(join(tmpdir(), "acp-sessions-"));
  try {
    const diagnostics: string[] = [];
    expect(await readNativeSessionHistory({
      agentSessionId: "ses_missing",
      sessionsDir: join(root, "missing"),
      onDiagnostic: (diagnostic) => diagnostics.push(diagnostic),
    })).toEqual([]);
    expect(diagnostics).toEqual([expect.stringContaining("no record matches")]);
    expect(diagnostics[0]).toContain("ACP store");
    expect(diagnostics[0]).toContain("(0 record(s) scanned)");

    diagnostics.length = 0;
    const corrupt = join(root, "corrupt");
    await saveAcpRecord(corrupt, "valid", "ses_X", []);
    writeFileSync(join(corrupt, "broken.json"), "{");
    expect(await readNativeSessionHistory({
      agentSessionId: "ses_X",
      sessionsDir: corrupt,
      onDiagnostic: (diagnostic) => diagnostics.push(diagnostic),
    })).toEqual([]);
    expect(diagnostics).toEqual([expect.stringContaining("native history read failed")]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
