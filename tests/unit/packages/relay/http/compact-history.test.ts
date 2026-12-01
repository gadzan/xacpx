import { expect, test } from "bun:test";
import type { MessageRecordDto, ToolStepDto } from "../../../../../packages/relay-protocol/src/index";
import { compactHistoryMessage } from "../../../../../packages/control-bridge/src/compact-history";

const base: MessageRecordDto = {
  id: 1,
  instanceId: "i1",
  sessionAlias: "s",
  direction: "out",
  text: "done",
  createdAt: "t",
};

const readStep: ToolStepDto = {
  toolCallId: "t1",
  toolName: "Read",
  kind: "read",
  status: "success",
  title: "a.ts",
  detail: { type: "read", path: "a.ts", preview: "const x = 1;\n".repeat(40) },
};

test("leaves a text-only row unchanged", () => {
  expect(compactHistoryMessage(base)).toEqual(base);
});

test("leaves startedAt in place (compact must not drop HUD telemetry)", () => {
  const row: MessageRecordDto = { ...base, startedAt: 1_700_000_000_000 };
  expect(compactHistoryMessage(row).startedAt).toBe(1_700_000_000_000);
});

test("leaves slotAfterId and startedAfterSeq in place (compact must not drop the slot anchor)", () => {
  const row: MessageRecordDto = { ...base, slotAfterId: 7, startedAfterSeq: 3, startedAt: 1_700_000_000_000 };
  const compact = compactHistoryMessage(row);
  expect(compact.slotAfterId).toBe(7);
  expect(compact.startedAfterSeq).toBe(3);
  expect(compact.startedAt).toBe(1_700_000_000_000);
});

test("keeps slotAfterId when stripping heavy tool details", () => {
  const row: MessageRecordDto = {
    ...base,
    startedAt: 42,
    slotAfterId: 9,
    startedAfterSeq: 2,
    structured: {
      parts: [{ type: "tool", step: readStep }],
    },
  };
  const compact = compactHistoryMessage(row);
  expect(compact.slotAfterId).toBe(9);
  expect(compact.startedAfterSeq).toBe(2);
  expect(compact.startedAt).toBe(42);
  expect(compact.structured?.compact).toBe(true);
});

test("drops duplicate toolSteps when parts already carry them and strips heavy detail", () => {
  const row: MessageRecordDto = {
    ...base,
    structured: {
      toolSteps: [readStep],
      parts: [
        { type: "text", text: "done" },
        { type: "tool", step: readStep },
      ],
    },
  };
  const compact = compactHistoryMessage(row);
  expect(compact.structured?.compact).toBe(true);
  expect(compact.structured?.toolSteps).toBeUndefined();
  const tool = compact.structured?.parts?.find((p) => p.type === "tool");
  expect(tool?.type === "tool" ? tool.step.detail : undefined).toEqual({ type: "read", path: "a.ts" });
  expect(row.structured?.toolSteps?.[0]?.detail).toEqual(readStep.detail);
});

test("strips command output on legacy toolSteps-only rows", () => {
  const row: MessageRecordDto = {
    ...base,
    structured: {
      toolSteps: [{
        toolCallId: "t1",
        toolName: "Bash",
        kind: "execute",
        status: "success",
        title: "npm test",
        detail: { type: "command", command: "npm test", output: "passed\n".repeat(20), exitCode: 0 },
      }],
    },
  };
  const compact = compactHistoryMessage(row);
  expect(compact.structured?.compact).toBe(true);
  expect(compact.structured?.toolSteps?.[0]?.detail).toEqual({
    type: "command",
    command: "npm test",
    exitCode: 0,
  });
});

test("keeps a short subagent output snippet for the collapsed card", () => {
  const row: MessageRecordDto = {
    ...base,
    structured: {
      parts: [{
        type: "tool",
        step: {
          toolCallId: "agent",
          toolName: "Agent",
          kind: "other",
          status: "success",
          title: "explore",
          isSubagent: true,
          detail: {
            type: "text",
            text: "Search the repo",
            output: `${"x".repeat(300)}\nfinal report line`,
          },
        },
      }],
    },
  };
  const compact = compactHistoryMessage(row);
  expect(compact.structured?.compact).toBe(true);
  const tool = compact.structured?.parts?.[0];
  expect(tool?.type === "tool" ? tool.step.detail : undefined).toEqual({
    type: "text",
    text: "Search the repo",
    output: "final report line",
  });
});

test("does not mark compact when parts exist but there is no heavy detail", () => {
  const light: ToolStepDto = {
    toolCallId: "t1",
    toolName: "Read",
    kind: "read",
    status: "success",
    title: "a.ts",
  };
  const row: MessageRecordDto = {
    ...base,
    structured: {
      toolSteps: [light],
      parts: [{ type: "tool", step: light }],
    },
  };
  const compact = compactHistoryMessage(row);
  expect(compact.structured?.compact).toBeUndefined();
  expect(compact.structured?.toolSteps).toBeUndefined();
  expect(compact.structured?.parts).toEqual([{ type: "tool", step: light }]);
});

test("compact history retains agent_send receipt correlation and the peer card row", () => {
  const sendStep: ToolStepDto = {
    toolCallId: "send-1",
    toolName: "Send peer message to Worker B",
    kind: "other",
    status: "success",
    title: "Send peer message to Worker B",
    agentMessageId: "msg_sent",
    detail: { type: "text", text: "ping", output: "x".repeat(300) },
  };
  const row: MessageRecordDto = {
    ...base,
    structured: {
      toolSteps: [sendStep],
      parts: [{ type: "text", text: "done" }, { type: "tool", step: sendStep }],
    },
  };
  const compact = compactHistoryMessage(row);
  expect(compact.structured?.compact).toBe(true);
  expect(compact.structured?.toolSteps).toBeUndefined();
  const part = compact.structured?.parts?.find((p) => p.type === "tool");
  expect(part?.type === "tool" ? part.step.agentMessageId : undefined).toBe("msg_sent");
  expect(part?.type === "tool" ? part.step.detail : undefined).toEqual({
    type: "text", text: "ping",
  });

  const card: MessageRecordDto = {
    ...base,
    id: 2,
    direction: "out",
    text: "ping",
    structured: {
      agentMessage: {
        kind: "agent_message", direction: "sent", messageId: "msg_sent", conversationId: "conv_1",
        peer: { handle: "agent:node_2:endpoint_b", displayName: "Worker B", agent: "omp" },
        content: "ping", createdAt: 1_000, status: "sent",
      },
    },
  };
  expect(compactHistoryMessage(card)).toEqual(card);

  const legacy = compactHistoryMessage({ ...base, structured: { toolSteps: [sendStep] } });
  expect(legacy.structured?.toolSteps?.[0]?.agentMessageId).toBe("msg_sent");
});

test("compact history retains structured output metadata", () => {
  const row = {
    id: 7, instanceId: "i1", sessionAlias: "s", direction: "out" as const, text: "done", createdAt: "2026-09-20T00:00:00Z",
    structured: {
      parts: [
        { type: "tool" as const, step: {
          toolCallId: "t1", toolName: "Bash", kind: "execute" as const, status: "success" as const, title: "npm test",
          detail: { type: "command" as const, command: "npm test", output: "x".repeat(50), exitCode: 0, truncated: true },
        } },
        { type: "tool" as const, step: {
          toolCallId: "t2", toolName: "Grep", kind: "search" as const, status: "success" as const, title: "rg foo",
          detail: { type: "search" as const, query: "rg foo", output: "a".repeat(50), count: 19, truncated: false },
        } },
      ],
    },
  };

  const compacted = compactHistoryMessage(row);
  expect(compacted.structured?.compact).toBe(true);
  const steps = compacted.structured!.parts!.map((p) => (p as { step: { detail: Record<string, unknown> } }).step.detail);
  // Cheap metadata survives compaction; bulky bodies are dropped.
  expect(steps[0]).toMatchObject({ command: "npm test", exitCode: 0, truncated: true });
  expect(steps[0]!.output).toBeUndefined();
  expect(steps[1]).toMatchObject({ query: "rg foo", count: 19, truncated: false });
  expect(steps[1]!.output).toBeUndefined();
});
