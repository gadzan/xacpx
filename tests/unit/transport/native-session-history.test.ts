import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { AcpSessionStore } from "../../../src/acp/acp-session-store";
import type { AcpSessionMessage, AcpSessionMessagePart } from "../../../src/acp/acp-session-store";
import {
  mapAcpxMessagesToHistory,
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
          tool: {
            toolCallId: "t1",
            toolName: "Read File",
            kind: "read",
            rawInput: { path: "a.ts" },
            rawOutput: "export const x",
            content: [{ type: "text", text: "export const x" }],
            status: "success",
          },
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
      tool: { toolCallId: "t1", toolName: "Display one", kind: "other", status: "success" },
    },
    {
      type: "tool",
      tool: {
        toolCallId: "t2",
        toolName: "Display two",
        kind: "execute",
        rawInput: { path: "xd://mcp__xacpx_agent_send" },
        status: "success",
      },
    },
    {
      type: "tool",
      tool: {
        toolCallId: "t3",
        toolName: "Display three",
        kind: "execute",
        rawOutput: { details: { xdev: { tool: "mcp__terminal" } } },
        status: "success",
      },
    },
    {
      type: "tool",
      _meta: { claudeCode: { toolName: "Read" } },
      tool: { toolCallId: "t4", toolName: "Display four", kind: "read", status: "success" },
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
    { role: "agent", parts: [null, { type: "image" }, { type: "tool", tool: null }] },
  ] as unknown as AcpSessionMessage[])).toEqual([{ role: "agent", text: "" }]);
});

test("maps acpx User/Agent messages into neutral history (text, reasoning, tool)", () => {
  const messages = [
    { User: { id: "u1", content: [{ Text: "summarize the repo" }] } },
    {
      Agent: {
        content: [
          { Thinking: { text: "let me look" } },
          { ToolUse: { id: "t1", name: "Read File", input: { path: "a.ts" }, raw_input: "{}", is_input_complete: true } },
          { Text: "Done — it's a CLI." },
        ],
        tool_results: { t1: { tool_use_id: "t1", tool_name: "Read File", is_error: false, content: { Text: "export const x" } } },
      },
    },
    "Resume",
  ];
  const history = mapAcpxMessagesToHistory(messages);
  expect(history.map((m) => m.role)).toEqual(["user", "agent"]); // Resume dropped
  expect(history[0]).toEqual({ role: "user", text: "summarize the repo" });
  const agent = history[1]!;
  expect(agent.text).toBe("Done — it's a CLI.");
  expect(agent.parts?.map((p) => p.kind)).toEqual(["reasoning", "tool", "text"]);
  const tool = agent.parts!.find((p) => p.kind === "tool") as Extract<NonNullable<typeof agent.parts>[number], { kind: "tool" }>;
  expect(tool.tool).toMatchObject({ toolCallId: "t1", toolName: "Read File", kind: "read", status: "success" });
  expect(tool.tool.rawOutput).toBe("export const x");
});

test("a failed tool result maps to error status", () => {
  const history = mapAcpxMessagesToHistory([
    { Agent: { content: [{ ToolUse: { id: "t9", name: "Bash" } }], tool_results: { t9: { is_error: true, output: "boom" } } } },
  ]);
  const tool = history[0]!.parts!.find((p) => p.kind === "tool") as { kind: "tool"; tool: { status: string; kind: string } };
  expect(tool.tool.status).toBe("error");
  expect(tool.tool.kind).toBe("execute");
});

const OMP_TOOL_INPUT = {
  path: "xd://mcp__xacpx_agent_send",
  content: JSON.stringify({ to: "agent:node_1:endpoint_peer", message: "ping" }),
};
const OMP_RECEIPT_TEXT = "Peer message msg_history_1 accepted with status=queued.\n"
  + "xacpx-agent-send-receipt:v1 {\"messageId\":\"msg_history_1\",\"status\":\"queued\"}";
const OMP_TOOL_OUTPUT = {
  content: [
    { type: "text", text: "MCP call completed." },
    { type: "content", content: { type: "text", text: OMP_RECEIPT_TEXT } },
  ],
  details: {
    xdev: {
      tool: "mcp__xacpx_agent_send",
      mode: "execute",
      inner: { structuredContent: { messageId: "msg_history_1", status: "queued" } },
    },
  },
};

function ompHistoryMessages(): unknown[] {
  return [{
    Agent: {
      content: [{
        ToolUse: {
          id: "call_omp_1",
          name: "Send comm test to release agent",
          raw_input: JSON.stringify(OMP_TOOL_INPUT),
          input: OMP_TOOL_INPUT,
          is_input_complete: true,
        },
      }],
      tool_results: {
        call_omp_1: {
          tool_use_id: "call_omp_1",
          tool_name: "Send comm test to release agent",
          is_error: false,
          content: { Text: JSON.stringify(OMP_TOOL_OUTPUT) },
          output: OMP_TOOL_OUTPUT,
        },
      },
    },
  }];
}

function firstHistoryTool(messages: unknown[]): ToolUseEvent {
  const history = mapAcpxMessagesToHistory(messages);
  return (history[0]!.parts!.find((p) => p.kind === "tool") as { kind: "tool"; tool: ToolUseEvent }).tool;
}

test("omp persisted history keeps machine identity and structured input/output instead of flattening rawOutput", () => {
  const tool = firstHistoryTool(ompHistoryMessages());
  expect(tool).toMatchObject({
    toolCallId: "call_omp_1",
    toolName: "Send comm test to release agent",
    machineToolName: "mcp__xacpx_agent_send",
    rawInput: OMP_TOOL_INPUT,
    rawOutput: OMP_TOOL_OUTPUT,
    content: OMP_TOOL_OUTPUT.content,
    status: "success",
  });
});

test("toolResultText accepts content arrays, wrapped blocks, raw_output and structured result objects", () => {
  const content = [
    { type: "text", text: "one" },
    { type: "content", content: { type: "text", text: "two" } },
  ];
  const wrapped = { type: "content", content: { type: "text", text: "wrapped" } };
  const cases: Array<{ name: string; result: unknown; rawOutput: unknown; content?: unknown; machineToolName?: string }> = [
    { name: "content array", result: { is_error: false, content }, rawOutput: "one\ntwo", content },
    { name: "wrapped content", result: { is_error: false, content: wrapped }, rawOutput: "wrapped", content: wrapped },
    { name: "raw_output string", result: { is_error: false, raw_output: "raw output" }, rawOutput: "raw output" },
    { name: "raw_output object", result: { is_error: false, raw_output: OMP_TOOL_OUTPUT }, rawOutput: OMP_TOOL_OUTPUT, content: OMP_TOOL_OUTPUT.content, machineToolName: "mcp__xacpx_agent_send" },
    { name: "structured result", result: OMP_TOOL_OUTPUT, rawOutput: OMP_TOOL_OUTPUT, content: OMP_TOOL_OUTPUT.content, machineToolName: "mcp__xacpx_agent_send" },
    { name: "structuredContent result", result: { structuredContent: { messageId: "msg_history_1", status: "queued" } }, rawOutput: { structuredContent: { messageId: "msg_history_1", status: "queued" } } },
  ];
  for (const entry of cases) {
    const tool = firstHistoryTool([{
      Agent: {
        content: [{ ToolUse: { id: "t1", name: "Read", input: {} } }],
        tool_results: { t1: entry.result },
      },
    }]);
    expect({ name: entry.name, rawOutput: tool.rawOutput, content: tool.content, machineToolName: tool.machineToolName }).toEqual({
      name: entry.name,
      rawOutput: entry.rawOutput,
      content: entry.content,
      machineToolName: entry.machineToolName,
    });
  }
});

test("structuredContent-only history results remain usable for receipt correlation", () => {
  const tool = firstHistoryTool([{
    Agent: {
      content: [{ ToolUse: { id: "t1", name: "mcp.xacpx.agent_send", input: { server: "xacpx", tool: "agent_send" } } }],
      tool_results: { t1: { structuredContent: { messageId: "msg_history_1", status: "queued" } } },
    },
  }]);
  expect(tool.machineToolName).toBe("agent_send");
  const rows = historyMessagesToRows([{ role: "agent", text: "", parts: [{ kind: "tool", tool }] }]);
  expect(rows[0]?.structured?.toolSteps?.[0]?.agentMessageId).toBe("msg_history_1");
});

test("omp ACP store history recovery preserves agent_send receipt through historyMessagesToRows", async () => {
  const dir = mkdtempSync(join(tmpdir(), "acp-sessions-"));
  try {
    await saveAcpRecord(dir, "src", "ses_omp", [{
      role: "agent",
      parts: [{
        type: "tool",
        tool: {
          toolCallId: "call_omp_1",
          toolName: "Send comm test to release agent",
          kind: "execute",
          rawInput: OMP_TOOL_INPUT,
          rawOutput: OMP_TOOL_OUTPUT,
          content: OMP_TOOL_OUTPUT.content,
          status: "success",
        },
      }],
    }]);

    const history = await readNativeSessionHistory({ agentSessionId: "ses_omp", sessionsDir: dir });
    const rows = historyMessagesToRows(history);
    expect(rows[0]?.structured?.toolSteps?.[0]).toMatchObject({
      toolCallId: "call_omp_1",
      toolName: "Send comm test to release agent",
      agentMessageId: "msg_history_1",
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("non-array / junk input yields empty history without throwing", () => {
  expect(mapAcpxMessagesToHistory(null)).toEqual([]);
  expect(mapAcpxMessagesToHistory({})).toEqual([]);
  expect(mapAcpxMessagesToHistory([42, "Resume", { Unknown: 1 }])).toEqual([]);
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
