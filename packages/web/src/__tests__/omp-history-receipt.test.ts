import { mount } from "@vue/test-utils";
import { createPinia, setActivePinia } from "pinia";
import { beforeEach, expect, test, vi } from "vitest";
import { IDBFactory } from "fake-indexeddb";
import type { MessageRecordDto, ToolStepDto } from "@ganglion/xacpx-relay-protocol";
import { compactHistoryMessage } from "../../../control-bridge/src/compact-history";
import { resetTailCacheForTests, writeTranscript } from "../lib/session-tail-cache";

vi.mock("../lib/agent-icons", () => ({ agentIconSvg: () => null }));

const getMock = vi.fn();
vi.mock("../api/client", () => ({
  ApiError: class ApiError extends Error {
    constructor(public code: string, public status: number) {
      super(code);
    }
  },
  api: {
    get: (path: string) => getMock(path),
    rpc: vi.fn(),
    post: vi.fn(async () => ({})),
  },
}));

import MessageList from "../components/MessageList.vue";
import { useAuthStore } from "../stores/auth";
import { useChatStore } from "../stores/chat";
import { expandedTraces } from "../lib/trace-expansion";

const base: MessageRecordDto = {
  id: 1,
  instanceId: "i1",
  sessionAlias: "s1",
  direction: "out",
  text: "done",
  createdAt: "2026-11-27T00:00:00.000Z",
  startedAt: 1_700_000_000_000,
};

const fullOutput = "x".repeat(300);
const sendStep = (receipt?: string): ToolStepDto => ({
  toolCallId: "send-1",
  toolName: "Send peer message to Worker B",
  kind: "other",
  status: "success",
  title: "Send peer message to Worker B",
  ...(receipt ? { agentMessageId: receipt } : {}),
  detail: { type: "text", text: "ping", output: fullOutput },
});

const sentCard: MessageRecordDto = {
  ...base,
  id: 2,
  text: "ping",
  structured: {
    agentMessage: {
      kind: "agent_message",
      direction: "sent",
      messageId: "msg_sent",
      conversationId: "conv_1",
      peer: { handle: "agent:node_2:endpoint_b", displayName: "Worker B", agent: "omp" },
      content: "ping",
      createdAt: 1_700_000_000_100,
      status: "sent",
    },
  },
};

beforeEach(async () => {
  setActivePinia(createPinia());
  await resetTailCacheForTests();
  (globalThis as { indexedDB: IDBFactory }).indexedDB = new IDBFactory();
  localStorage.clear();
  getMock.mockReset();
  useAuthStore().account = { username: "alice" };
  expandedTraces.clear();
});

test("compact → IndexedDB → keepRicherStructured → MessageList keeps the OMP sent capsule", async () => {
  // The cache can hold an older full row from before the receipt was attached to
  // the tool step. The authoritative compact page is newer and carries the id.
  const staleFull: MessageRecordDto = {
    ...base,
    structured: {
      parts: [{ type: "tool", step: sendStep() }, { type: "text", text: "done" }],
    },
  };
  const currentFull: MessageRecordDto = {
    ...base,
    structured: {
      toolSteps: [sendStep("msg_sent")],
    },
  };
  const compactRows = [currentFull, sentCard].map(compactHistoryMessage);
  expect(compactRows[0]?.structured?.compact).toBe(true);
  expect(compactRows[0]?.structured?.toolSteps?.[0]?.agentMessageId).toBe("msg_sent");

  await writeTranscript("alice", "i1", "s1", compactRows);
  getMock.mockImplementation((path: string) => Promise.resolve(
    path.includes("view=pending")
      ? { items: [] }
      : { messages: compactRows, hasMore: false },
  ));

  const chat = useChatStore();
  chat.select("i1", "s1");
  await vi.waitFor(() => expect(chat.messages.map((m) => m.id)).toEqual([1, 2]));
  expect(chat.messages[0]?.structured?.toolSteps?.[0]?.agentMessageId).toBe("msg_sent");

  // Model the locally richer (but older) payload that keepRicherStructured must
  // reconcile with the newer compact page without losing its receipt anchor.
  chat.messages = [staleFull, sentCard];
  await chat.loadHistory();

  const turn = chat.messages.find((m) => m.id === 1)!;
  expect(turn.structured?.compact).toBeUndefined();
  expect(turn.structured?.parts?.[0]).toMatchObject({
    type: "tool",
    step: { agentMessageId: "msg_sent", detail: { output: fullOutput } },
  });
  expect(chat.messages.find((m) => m.id === 2)?.structured?.agentMessage?.messageId).toBe("msg_sent");

  const wrapper = mount(MessageList, { props: { messages: chat.messages, liveTurn: null } });
  expect(wrapper.find('[data-test="agent-message-card"]').exists()).toBe(false);
  const capsule = wrapper.get('[data-test="turn-peer-summary"]');
  expect(capsule.get('[data-test="turn-peer-chip"]').attributes("data-arrow")).toBe("right");
  await capsule.trigger("click");
  expect(wrapper.get('[data-test="msg-out"] [data-test="turn-agent-message"]').text()).toContain("ping");
  expect(wrapper.findAll('[data-test="agent-message-card"]')).toHaveLength(1);

  chat.clearSelection();
  expandedTraces.clear();
});
