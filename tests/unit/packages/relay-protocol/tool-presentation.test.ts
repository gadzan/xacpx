import { expect, test } from "bun:test";

import {
  toolUseEventToStepDto,
  type PublicToolUseEvent,
} from "../../../../packages/relay-protocol/src/tool-presentation";

const MSG_ID = "msg_3f2a9c1e-7b4d-4e5f-8a6b-2c1d0e9f8a7b";
const RECEIPT = { messageId: MSG_ID, status: "queued" };
const MARKER_TEXT = `Peer message ${MSG_ID} accepted with status=queued.\nxacpx-agent-send-receipt:v1 ${JSON.stringify(RECEIPT)}`;

function agentSendEvent(overrides: Partial<PublicToolUseEvent> = {}): PublicToolUseEvent {
  return {
    toolCallId: "send-1",
    toolName: "agent_send",
    kind: "other",
    status: "success",
    rawInput: { to: "agent:node_1:endpoint_peer", message: "ping" },
    ...overrides,
  };
}

for (const status of ["injected", "queued", "failed"] as const) {
  for (const [shape, wrap] of [
    ["rawOutput", (receipt: unknown) => receipt],
    ["structuredContent", (receipt: unknown) => ({ structuredContent: receipt })],
    ["result", (receipt: unknown) => ({ result: receipt })],
    ["result.structuredContent", (receipt: unknown) => ({ result: { structuredContent: receipt } })],
  ] as const) {
    test(`agent_send accepts ${status} receipts from ${shape}`, () => {
      const receipt = { messageId: MSG_ID, status };
      expect(toolUseEventToStepDto(agentSendEvent({ rawOutput: wrap(receipt) })).agentMessageId).toBe(MSG_ID);
    });
  }
}

for (const [surface, withContent] of [
  ["event.content", (content: unknown) => ({ content })],
  ["rawOutput.content", (content: unknown) => ({ rawOutput: { content } })],
  ["rawOutput.result.content", (content: unknown) => ({ rawOutput: { result: { content } } })],
] as const) {
  for (const wrapped of [false, true]) {
    for (const [format, text] of [
      ["marker", MARKER_TEXT],
      ["JSON", JSON.stringify(RECEIPT)],
    ] as const) {
      test(`agent_send scans non-first ${wrapped ? "wrapped" : "bare"} ${format} blocks in ${surface}`, () => {
        const block = wrapped ? { type: "content", content: { type: "text", text } } : { type: "text", text };
        const step = toolUseEventToStepDto(agentSendEvent(withContent([
          { type: "text", text: "Progress output without a receipt." },
          { type: "image", data: "not-text" },
          block,
        ])));
        expect(step.agentMessageId).toBe(MSG_ID);
      });
    }
  }
}

test("omp xd:// identity plus details.xdev accepts a wrapped non-first rawOutput.content receipt", () => {
  const step = toolUseEventToStepDto(agentSendEvent({
    toolName: "Send comm test to release agent",
    machineToolName: "mcp__xacpx_agent_send",
    rawInput: {
      path: "xd://mcp__xacpx_agent_send",
      content: JSON.stringify({ to: "agent:node_1:endpoint_peer", message: "ping" }),
    },
    rawOutput: {
      content: [
        { type: "text", text: "MCP call completed." },
        { type: "content", content: { type: "text", text: MARKER_TEXT } },
      ],
      details: { xdev: { tool: "mcp__xacpx_agent_send", mode: "execute" } },
    },
  }));
  expect(step.agentMessageId).toBe(MSG_ID);
});

for (const rawOutput of [
  MARKER_TEXT,
  JSON.stringify(RECEIPT),
  { output: MARKER_TEXT },
  { text: JSON.stringify(RECEIPT) },
]) {
  test(`agent_send accepts a compliant rawOutput text shape: ${JSON.stringify(rawOutput).slice(0, 60)}`, () => {
    expect(toolUseEventToStepDto(agentSendEvent({ rawOutput })).agentMessageId).toBe(MSG_ID);
  });
}

for (const toolName of [
  "agent_send",
  "mcp__xacpx__agent_send",
  "mcp__xacpx_agent_send",
  "mcp.xacpx.agent_send",
  "mcp:xacpx:agent_send",
  "mcp/xacpx/agent_send",
  "mcp-xacpx-agent_send",
]) {
  test(`agent_send recognizes the named tool identity ${toolName}`, () => {
    const step = toolUseEventToStepDto(agentSendEvent({
      toolName,
      rawOutput: { structuredContent: RECEIPT },
    }));
    expect(step.agentMessageId).toBe(MSG_ID);
  });
}

for (const toolName of [
  "Call agent_send for updates",
  "agent_send for updates",
  "agent_send_extra",
  "myagent_send",
  "WebSearch",
]) {
  test(`agent_send does not recognize the non-tool identity ${toolName}`, () => {
    const step = toolUseEventToStepDto(agentSendEvent({
      toolName,
      rawOutput: { structuredContent: RECEIPT },
    }));
    expect(step.agentMessageId).toBeUndefined();
  });
}

test("machine tool identity takes precedence over a display title mentioning agent_send", () => {
  const step = toolUseEventToStepDto(agentSendEvent({
    toolName: "Call agent_send for updates",
    machineToolName: "WebSearch",
    rawOutput: { structuredContent: RECEIPT },
  }));
  expect(step.agentMessageId).toBeUndefined();
});

test("agent_send ignores human display lines without a versioned receipt marker", () => {
  const display = `Peer message ${MSG_ID} accepted with status=queued`;
  for (const event of [
    { rawOutput: display },
    { rawOutput: { output: display, details: { status: "queued" } } },
    { content: [{ type: "content", content: { type: "text", text: display } }] },
    { rawOutput: { result: { content: [{ type: "text", text: display }] } } },
  ]) {
    expect(toolUseEventToStepDto(agentSendEvent(event)).agentMessageId).toBeUndefined();
  }
});

test("agent_send ignores malformed receipt markers", () => {
  for (const text of [
    "xacpx-agent-send-receipt:v1 {not-json}",
    `xacpx-agent-send-receipt:v1 ${JSON.stringify({ ...RECEIPT, status: "unknown" })}`,
  ]) {
    const step = toolUseEventToStepDto(agentSendEvent({
      rawOutput: { content: [{ type: "content", content: { type: "text", text } }] },
    }));
    expect(step.agentMessageId).toBeUndefined();
  }
});
