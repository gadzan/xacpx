import { setActivePinia, createPinia } from "pinia";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { flushPromises } from "@vue/test-utils";
import type {
  ConversationRunDto,
  MemberTurnSummaryDto,
} from "@ganglion/xacpx-relay-protocol";

const mockRpc = vi.fn();
const mockApiGet = vi.fn();
vi.mock("../api/client", () => ({
  ApiError: class ApiError extends Error {
    constructor(public code: string, public status: number) {
      super(code);
    }
  },
  api: {
    rpc: (instanceId: string, type: string, payload?: unknown) => mockRpc(instanceId, type, payload),
    get: (path: string) => mockApiGet(path),
  },
}));

import { useDirectBotsStore, type DirectBotLiveTurn } from "../stores/direct-bots";

type Store = ReturnType<typeof useDirectBotsStore>;

function runRow(id: string, state: string, requestId = `req_${id}`) {
  return {
    id,
    conversationId: "conv_1",
    topicId: "top_1",
    requestMessageId: `msg_${id}`,
    requestId,
    mode: "explicit",
    state,
    profileRevision: 1,
    createdAt: "2026-01-01T00:00:00.000Z",
  };
}

function memberRow(id: string, runId: string, state = "running") {
  return {
    id,
    runId,
    conversationId: "conv_1",
    topicId: "top_1",
    botId: "bot_1",
    batch: 1,
    attempt: 1,
    origin: "human-explicit",
    state,
    createdAt: "2026-01-01T00:00:00.000Z",
  };
}

function corr(runId: string, memberTurnId: string) {
  return {
    conversationId: "conv_1",
    topicId: "top_1",
    botId: "bot_1",
    runId,
    memberTurnId,
    attempt: 1,
  };
}

function seedSelection(store: Store) {
  store.instanceId = "inst_1";
  store.selectedBotId = "bot_1";
  store.activeConversationId = "conv_1";
  store.activeTopicId = "top_1";
  store.topicReady = true;
  store.ownershipUncertain = false;
  store.botsByInstance["inst_1"] = [
    { id: "bot_1", name: "Bot", agent: "codex", workspace: "repo", enabled: true, updatedAt: "now" },
  ];
}

function activeRunOf(store: Store): ConversationRunDto | null {
  return store.activeRun as unknown as ConversationRunDto | null;
}

function activeMemberOf(store: Store): MemberTurnSummaryDto | null {
  return store.activeMemberTurn as unknown as MemberTurnSummaryDto | null;
}

function liveOf(store: Store): DirectBotLiveTurn | null {
  return store.liveTurn as unknown as DirectBotLiveTurn | null;
}

describe("direct-bots peer live buffering", () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    mockRpc.mockReset();
    mockApiGet.mockReset();
    mockApiGet.mockRejectedValue(new Error("not configured"));
    localStorage.clear();
  });

  it("buffers a peer Run while activeRun holds an old completed Run and restores after discovery", async () => {
    const store = useDirectBotsStore();
    seedSelection(store);
    store.activeRun = { ...runRow("run_A", "completed", "req_A") } as unknown as ConversationRunDto;
    store.activeMemberTurn = null;
    store.liveTurn = null;

    const runB = { ...runRow("run_B", "running", "req_foreign_B") };
    const turnB = { ...memberRow("turn_B", "run_B") };
    mockRpc.mockImplementation((_inst: string, type: string) => {
      if (type === "control.conversation.history") {
        return Promise.resolve({
          conversationId: "conv_1",
          topicId: "top_1",
          messages: [],
          hasMoreBefore: false,
          hasMoreAfter: false,
        });
      }
      if (type === "control.runs.list") {
        return Promise.resolve({
          conversationId: "conv_1",
          topicId: "top_1",
          runs: [runB],
          activeRunId: "run_B",
          activeRun: runB,
        });
      }
      if (type === "control.runs.get") {
        return Promise.resolve({ run: { ...runB, memberTurns: [turnB] } });
      }
      return Promise.resolve({});
    });

    // Peer start arrives while the old completed Run still occupies activeRun.
    store.applyEvent({
      kind: "control-event",
      instanceId: "inst_1",
      event: { type: "member-turn-started", run: runB, memberTurn: turnB },
    } as never);

    // Fence holds: no blind adopt, admission closes for authoritative discovery.
    expect(activeRunOf(store)?.id).toBe("run_A");
    expect(store.ownershipUncertain).toBe(true);
    expect(liveOf(store)).toBeNull();

    // Live frames for the peer Run must be buffered, not dropped or projected.
    store.applyEvent({
      kind: "control-event",
      instanceId: "inst_1",
      event: {
        type: "turn-thought",
        chatKey: "rk",
        sessionAlias: "s",
        chunk: "peer thought",
        conversation: corr("run_B", "turn_B"),
      },
    } as never);
    store.applyEvent({
      kind: "control-event",
      instanceId: "inst_1",
      event: {
        type: "turn-output",
        chatKey: "rk",
        sessionAlias: "s",
        chunk: "peer text",
        conversation: corr("run_B", "turn_B"),
      },
    } as never);
    store.applyEvent({
      kind: "control-event",
      instanceId: "inst_1",
      event: {
        type: "tool-event",
        chatKey: "rk",
        sessionAlias: "s",
        step: { toolCallId: "call_1", name: "read", input: {}, status: "running" },
        conversation: corr("run_B", "turn_B"),
      },
    } as never);
    expect(liveOf(store)).toBeNull();
    expect(activeRunOf(store)?.id).toBe("run_A");

    // Authoritative discovery adopts B and restores the buffered frames.
    for (let i = 0; i < 10; i += 1) await flushPromises();
    expect(activeRunOf(store)?.id).toBe("run_B");
    expect(activeMemberOf(store)?.id).toBe("turn_B");
    const live = liveOf(store);
    expect(live).not.toBeNull();
    const liveParts = (live as DirectBotLiveTurn).parts;
    expect((live as DirectBotLiveTurn).runId).toBe("run_B");
    const kinds = liveParts.map((p) => p.type);
    expect(kinds).toContain("reasoning");
    expect(kinds).toContain("text");
    expect(kinds).toContain("tool");
    expect(liveParts.length).toBe(3);

    // turn-finished for the adopted owner keeps the projection (no loss).
    store.applyEvent({
      kind: "control-event",
      instanceId: "inst_1",
      event: { type: "turn-finished", chatKey: "rk", sessionAlias: "s", conversation: corr("run_B", "turn_B") },
    } as never);
    expect(liveOf(store)?.parts.length).toBe(3);

    // A foreign finished frame must not steal the adopted owner.
    store.applyEvent({
      kind: "control-event",
      instanceId: "inst_1",
      event: {
        type: "member-turn-finished",
        run: { ...runRow("run_A", "completed", "req_A") },
        memberTurn: { ...memberRow("turn_A", "run_A", "completed") },
      },
    } as never);
    expect(activeRunOf(store)?.id).toBe("run_B");
    expect(liveOf(store)?.parts.length).toBe(3);
  });

  it("buffers a peer Run when activeRun is null and restores after discovery", async () => {
    const store = useDirectBotsStore();
    seedSelection(store);
    store.activeRun = null;
    store.activeMemberTurn = null;
    store.liveTurn = null;

    const runN = { ...runRow("run_N", "running", "req_foreign_N") };
    const turnN = { ...memberRow("turn_N", "run_N") };
    mockRpc.mockImplementation((_inst: string, type: string) => {
      if (type === "control.conversation.history") {
        return Promise.resolve({
          conversationId: "conv_1",
          topicId: "top_1",
          messages: [],
          hasMoreBefore: false,
          hasMoreAfter: false,
        });
      }
      if (type === "control.runs.list") {
        return Promise.resolve({
          conversationId: "conv_1",
          topicId: "top_1",
          runs: [runN],
          activeRunId: "run_N",
          activeRun: runN,
        });
      }
      if (type === "control.runs.get") {
        return Promise.resolve({ run: { ...runN, memberTurns: [turnN] } });
      }
      return Promise.resolve({});
    });

    store.applyEvent({
      kind: "control-event",
      instanceId: "inst_1",
      event: { type: "member-turn-started", run: runN, memberTurn: turnN },
    } as never);
    store.applyEvent({
      kind: "control-event",
      instanceId: "inst_1",
      event: {
        type: "turn-output",
        chatKey: "rk",
        sessionAlias: "s",
        chunk: "hello peer",
        conversation: corr("run_N", "turn_N"),
      },
    } as never);
    // Still fenced before discovery: nothing projected yet, nothing lost.
    expect(activeRunOf(store)).toBeNull();
    expect(liveOf(store)).toBeNull();

    for (let i = 0; i < 10; i += 1) await flushPromises();
    expect(activeRunOf(store)?.id).toBe("run_N");
    expect(liveOf(store)?.parts).toEqual([{ type: "text", text: "hello peer" }]);
  });

  it("discovery of an already-running Run seeds liveTurn without a start frame", async () => {
    const store = useDirectBotsStore();
    seedSelection(store);
    store.activeRun = null;
    store.liveTurn = null;
    const runR = { ...runRow("run_R", "running", "req_R") };
    const turnR = { ...memberRow("turn_R", "run_R") };
    mockRpc.mockImplementation((_inst: string, type: string) => {
      if (type === "control.conversation.history") {
        return Promise.resolve({
          conversationId: "conv_1",
          topicId: "top_1",
          messages: [],
          hasMoreBefore: false,
          hasMoreAfter: false,
        });
      }
      if (type === "control.runs.list") {
        return Promise.resolve({
          conversationId: "conv_1",
          topicId: "top_1",
          runs: [runR],
          activeRunId: "run_R",
          activeRun: runR,
        });
      }
      if (type === "control.runs.get") {
        return Promise.resolve({ run: { ...runR, memberTurns: [turnR] } });
      }
      return Promise.resolve({});
    });

    await store.loadHistory("inst_1", "conv_1", "top_1");
    for (let i = 0; i < 5; i += 1) await flushPromises();
    expect(activeRunOf(store)?.id).toBe("run_R");
    expect(activeMemberOf(store)?.id).toBe("turn_R");
    const live = liveOf(store);
    expect(live).not.toBeNull();
    expect((live as DirectBotLiveTurn).runId).toBe("run_R");
  });

  it("scoped column buffers early frames and discoverScopedRun restores them", async () => {
    const store = useDirectBotsStore();
    const runS = {
      id: "run_S",
      conversationId: "c1",
      topicId: "t1",
      requestMessageId: "m1",
      requestId: "req_S",
      mode: "explicit",
      state: "running",
      profileRevision: 1,
      createdAt: "now",
    };
    const turnS = {
      id: "mt_S",
      runId: "run_S",
      conversationId: "c1",
      topicId: "t1",
      botId: "b1",
      batch: 1,
      attempt: 1,
      origin: "human-explicit",
      state: "running",
      createdAt: "now",
    };
    mockRpc.mockImplementation((_inst: string, type: string) => {
      if (type === "control.runs.list") {
        return Promise.resolve({ runs: [runS], activeRunId: "run_S", activeRun: runS });
      }
      return Promise.resolve({});
    });

    // Stream arrives before the start frame: buffered, not yet projected.
    store.applyEvent({
      kind: "control-event",
      instanceId: "i1",
      event: {
        type: "turn-output",
        chatKey: "c",
        sessionAlias: "s",
        chunk: "scoped early",
        conversation: {
          conversationId: "c1",
          topicId: "t1",
          botId: "b1",
          runId: "run_S",
          memberTurnId: "mt_S",
          attempt: 1,
        },
      },
    } as never);
    expect(store.liveTurnForTopic("i1", "c1", "t1")).toBeNull();

    // Start adopts the same Run and must preserve the early frame.
    store.applyEvent({
      kind: "control-event",
      instanceId: "i1",
      event: { type: "member-turn-started", run: runS, memberTurn: turnS },
    } as never);
    const scoped = store.liveTurnForTopic("i1", "c1", "t1") as DirectBotLiveTurn | null;
    expect(scoped).not.toBeNull();
    expect((scoped as DirectBotLiveTurn).parts).toEqual([{ type: "text", text: "scoped early" }]);

    // Discovery of the same running Run must not wipe the projection.
    const adopted = await store.discoverScopedRun("i1", "c1", "t1");
    expect((adopted as unknown as { id: string } | null)?.id).toBe("run_S");
    expect(store.liveTurnForTopic("i1", "c1", "t1")?.parts).toEqual([
      { type: "text", text: "scoped early" },
    ]);
    // Selection stays untouched by the scoped path.
    expect(activeRunOf(store)).toBeNull();
    expect(liveOf(store)).toBeNull();
  });
});
