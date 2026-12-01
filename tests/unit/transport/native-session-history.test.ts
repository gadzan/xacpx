import { expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { mapAcpxMessagesToHistory, readNativeSessionHistory } from "../../../src/transport/native-session-history";
import { historyMessagesToRows } from "../../../packages/control-bridge/src/control-bridge";
import type { ToolUseEvent } from "../../../src/channels/types";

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

test("omp disk history recovery preserves agent_send receipt through historyMessagesToRows", async () => {
  const dir = mkdtempSync(join(tmpdir(), "acpx-sessions-"));
  writeFileSync(join(dir, "src.json"), record("src", "ses_omp", ompHistoryMessages()));

  const history = await readNativeSessionHistory({ agentSessionId: "ses_omp", sessionsDir: dir });
  const rows = historyMessagesToRows(history);
  expect(rows[0]?.structured?.toolSteps?.[0]).toMatchObject({
    toolCallId: "call_omp_1",
    toolName: "Send comm test to release agent",
    agentMessageId: "msg_history_1",
  });
});

test("non-array / junk input yields empty history without throwing", () => {
  expect(mapAcpxMessagesToHistory(null)).toEqual([]);
  expect(mapAcpxMessagesToHistory({})).toEqual([]);
  expect(mapAcpxMessagesToHistory([42, "Resume", { Unknown: 1 }])).toEqual([]);
});

function record(acpxRecordId: string, acpSessionId: string, messages: unknown[]): string {
  return JSON.stringify({
    schema: "acpx.session.v1",
    acpx_record_id: acpxRecordId,
    acp_session_id: acpSessionId,
    agent_command: "opencode acp",
    cwd: "C:\\ws",
    name: "demo",
    created_at: "2026-10-01T00:00:00Z",
    last_used_at: "2026-10-02T00:00:00Z",
    last_seq: messages.length,
    updated_at: "2026-10-02T00:00:00Z",
    messages,
  });
}

test("readNativeSessionHistory discovers records by canonical scan without an index, picking the richest match", async () => {
  const dir = mkdtempSync(join(tmpdir(), "acpx-sessions-"));
  // Two records share the acp_session_id: the empty fresh attach stub + the real source.
  writeFileSync(join(dir, "stub.json"), record("stub", "ses_X", []));
  writeFileSync(join(dir, "src.json"), record("src", "ses_X", [{ User: { id: "u", content: [{ Text: "hi" }] } }]));

  const history = await readNativeSessionHistory({ agentSessionId: "ses_X", sessionsDir: dir });
  expect(history).toEqual([{ role: "user", text: "hi" }]); // the non-empty source wins over the stub
});

test("readNativeSessionHistory reports a diagnostic when nothing matches or the directory is unreadable", async () => {
  const diagnostics: string[] = [];
  const dir = mkdtempSync(join(tmpdir(), "acpx-sessions-"));
  writeFileSync(join(dir, "src.json"), record("src", "ses_X", [{ User: { id: "u", content: [{ Text: "hi" }] } }]));

  expect(await readNativeSessionHistory({
    agentSessionId: "ses_missing",
    sessionsDir: dir,
    onDiagnostic: (d) => diagnostics.push(d),
  })).toEqual([]);
  expect(diagnostics).toEqual([expect.stringContaining("no acpx record matches")]);

  diagnostics.length = 0;
  // A regular file is not a readable sessions directory (ENOTDIR) — the failure
  // MUST be observable, never silently identical to "no history".
  expect(await readNativeSessionHistory({
    agentSessionId: "ses_X",
    sessionsDir: join(dir, "src.json"),
    onDiagnostic: (d) => diagnostics.push(d),
  })).toEqual([]);
  expect(diagnostics.some((d) => d.includes("cannot read sessions directory"))).toBe(true);
  // The follow-on no-match line still reports the scan truth (0 records).
  expect(diagnostics.some((d) => d.includes("(0 record(s) scanned)"))).toBe(true);
});
