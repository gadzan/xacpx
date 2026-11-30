import { setActivePinia, createPinia } from "pinia";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { flushPromises } from "@vue/test-utils";

const rpc = vi.fn();
vi.mock("../api/client", () => ({
  ApiError: class ApiError extends Error {
    constructor(public code: string, public status: number) {
      super(code);
    }
  },
  api: {
    get: async (path: string) => {
      const res = await fetch(path, { credentials: "include" });
      return res.json();
    },
    rpc: (instanceId: string, type: string, payload?: unknown) => rpc(instanceId, type, payload),
  },
}));

import { useChatStore } from "../stores/chat";

function controlEvent(instanceId: string, event: Record<string, unknown>): never {
  return { kind: "control-event", instanceId, event } as never;
}

function stubFetch(handler: (path: string) => unknown): void {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (path: string) => new Response(JSON.stringify(handler(path)), { status: 200 })),
  );
}

function emptyFetch(): void {
  stubFetch((path) =>
    path.includes("view=pending") ? { items: [] } : { messages: [], hasMore: false },
  );
}

beforeEach(() => {
  setActivePinia(createPinia());
  rpc.mockReset();
  localStorage.clear();
  emptyFetch();
});

describe("chat split-pane interconnect updates", () => {
  it("a turn-started on a loaded background pane records its prompt without touching the selection", () => {
    const store = useChatStore();
    store.select("i1", "A");
    // Split column B is mounted (its pane record exists) while A stays selected.
    store.getSessionState("i1", "B");

    store.applyEvent(controlEvent("i1", {
      type: "turn-started",
      chatKey: "relay:agent-message:B",
      sessionAlias: "B",
      queueItemId: "q1",
      prompt: "hello from peer",
      peerOrigin: { requestMessageId: "peer-1", completion: "result" },
    }));

    expect(store.sessionAlias).toBe("A");
    expect(store.messages).toEqual([]);
    expect(store.liveTurnFor("i1", "A")).toBeNull();
    const pane = store.getSessionState("i1", "B");
    expect(pane.messages.map((m) => `${m.direction}:${m.text}`)).toEqual(["in:hello from peer"]);
    expect(pane.messages[0]?.queueItemId).toBe("q1");
    const live = store.liveTurnFor("i1", "B");
    expect(live?.peerTriggerMessageId).toBe("peer-1");
    expect(live?.slotAfterIndex).toBe(0);
  });

  it("a received card lands in the background pane at its peer slot and keeps the unread rule", () => {
    const store = useChatStore();
    store.select("i1", "A");
    store.getSessionState("i1", "B");
    store.applyEvent(controlEvent("i1", {
      type: "turn-started",
      chatKey: "relay:agent-message:B",
      sessionAlias: "B",
      peerOrigin: { requestMessageId: "peer-1", completion: "result" },
    }));

    store.applyEvent(controlEvent("i1", {
      type: "agent-message",
      chatKey: "relay:agent-message:B",
      sessionAlias: "B",
      message: {
        kind: "agent_message",
        direction: "received",
        messageId: "peer-1",
        conversationId: "c1",
        peer: { nodeId: "n", endpointId: "s:o", handle: "o", displayName: "O", agent: "codex" },
        content: "please check",
        createdAt: Date.now(),
      },
    }));

    const pane = store.getSessionState("i1", "B");
    expect(pane.messages.map((m) => `${m.direction}:${m.text}`)).toEqual(["in:please check"]);
    expect(pane.messages[0]?.structured?.agentMessage?.messageId).toBe("peer-1");
    // The selection never sees the card, and the existing unread rule still fires.
    expect(store.messages).toEqual([]);
    expect([...store.unread]).toContain("i1\0B");
  });

  it("patches a background card's completion status without touching the selection", () => {
    const store = useChatStore();
    store.select("i1", "A");
    store.getSessionState("i1", "B");
    store.applyEvent(controlEvent("i1", {
      type: "agent-message",
      chatKey: "relay:agent-message:B",
      sessionAlias: "B",
      message: {
        kind: "agent_message",
        direction: "received",
        messageId: "peer-1",
        conversationId: "c1",
        peer: { nodeId: "n", endpointId: "s:o", handle: "o", displayName: "O", agent: "codex" },
        content: "please check",
        createdAt: Date.now(),
      },
    }));
    store.applyEvent(controlEvent("i1", {
      type: "agent-message-completion",
      sessionAlias: "B",
      messageId: "peer-1",
      completionStatus: "completed",
    }));

    const pane = store.getSessionState("i1", "B");
    expect(pane.messages).toHaveLength(1);
    expect(pane.messages[0]?.structured?.agentMessage?.completionStatus).toBe("completed");
    expect(store.messages).toEqual([]);
  });

  it("a failed background finish surfaces the error on that pane, not the selection", () => {
    const store = useChatStore();
    store.select("i1", "A");
    store.getSessionState("i1", "B");
    store.applyEvent(controlEvent("i1", {
      type: "turn-started", chatKey: "x", sessionAlias: "B",
    }));
    store.applyEvent(controlEvent("i1", {
      type: "turn-output", chatKey: "x", sessionAlias: "B", chunk: "partial",
    }));
    store.applyEvent(controlEvent("i1", {
      type: "turn-finished", chatKey: "x", sessionAlias: "B", ok: false, errorMessage: "boom",
    }));

    expect(store.getSessionState("i1", "B").error).toBe("boom");
    expect(store.error).toBe("");
  });

  it("flushes a background reply exactly once and converges history for that pane", async () => {
    const authoritiative = [
      { id: 7, instanceId: "i1", sessionAlias: "B", direction: "out", text: "reply", createdAt: "t" },
    ];
    stubFetch((path) =>
      path.includes("view=pending") ? { items: [] } : { messages: authoritiative, hasMore: false },
    );
    const store = useChatStore();
    store.select("i1", "A");
    store.getSessionState("i1", "B");
    store.applyEvent(controlEvent("i1", {
      type: "turn-started", chatKey: "x", sessionAlias: "B",
    }));
    store.applyEvent(controlEvent("i1", {
      type: "turn-output", chatKey: "x", sessionAlias: "B", chunk: "reply",
    }));
    store.applyEvent(controlEvent("i1", {
      type: "turn-finished", chatKey: "x", sessionAlias: "B", ok: true,
    }));

    // Synchronous: exactly one flushed row in B, nothing in the selection.
    const pane = store.getSessionState("i1", "B");
    expect(pane.messages.filter((m) => m.direction === "out" && m.text === "reply")).toHaveLength(1);
    expect(store.messages).toEqual([]);
    expect(store.liveTurnFor("i1", "B")).toBeNull();

    // Asynchronous: history converges for B (not via the selected loader),
    // and the flushed row does not duplicate against the authoritative page.
    await flushPromises();
    await flushPromises();
    expect(pane.messages.filter((m) => m.direction === "out" && m.text === "reply")).toHaveLength(1);
    expect(store.messages).toEqual([]);
  });

  it("a background session-history converges that pane's history", async () => {
    const store = useChatStore();
    store.select("i1", "A");
    store.getSessionState("i1", "B");
    const fetchMock = vi.mocked(fetch);

    store.applyEvent(controlEvent("i1", {
      type: "session-history",
      chatKey: "x",
      sessionAlias: "B",
      messages: [],
    }));
    await flushPromises();
    const paths = fetchMock.mock.calls.map((call) => String(call[0]));
    expect(paths.some((p) => p.includes("/sessions/B/messages?"))).toBe(true);
    expect(paths.some((p) => p.includes("/sessions/A/messages?"))).toBe(false);
  });

  it("an unloaded session still only tracks the live turn and marks unread", () => {
    const store = useChatStore();
    store.select("i1", "A");
    // No pane record for C: nothing is materialized for it.
    store.applyEvent(controlEvent("i1", {
      type: "turn-started", chatKey: "x", sessionAlias: "C",
    }));
    store.applyEvent(controlEvent("i1", {
      type: "turn-output", chatKey: "x", sessionAlias: "C", chunk: "bg",
    }));
    expect(store.getSessionState("i1", "C").messages).toEqual([]);
    expect(store.liveTurnFor("i1", "C")?.parts.map((p) => p.type)).toEqual(["text"]);

    store.applyEvent(controlEvent("i1", {
      type: "turn-finished", chatKey: "x", sessionAlias: "C", ok: true,
    }));
    expect(store.liveTurnFor("i1", "C")).toBeNull();
    expect([...store.unread]).toContain("i1\0C");
    expect(store.messages).toEqual([]);
  });
});
