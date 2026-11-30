import { describe, expect, test } from "bun:test";

import { MSG } from "@ganglion/xacpx-relay-protocol";

import { createLocalWebApp } from "../../../../packages/channel-web/src/app";
import { eventChatKey, isLocalScope } from "../../../../packages/channel-web/src/events";

function control() {
  return { events: { subscribe: () => () => undefined } } as never;
}

function local() {
  return createLocalWebApp({
    config: { host: "127.0.0.1", port: 7138, terminal: { enabled: false } },
    port: 7138,
    control: control(),
    now: () => 1_700_000_000_000,
  });
}

function headers(): Record<string, string> {
  return { host: "127.0.0.1:7138" };
}

async function history(app: ReturnType<typeof local>) {
  const response = await app.app.request("/api/instances/local/sessions/demo/messages", { headers: headers() });
  return (await response.json()).messages as Array<{
    id?: number;
    direction: string;
    text: string;
    nodeId?: string;
    startedAt?: number;
    slotAfterId?: number;
    structured?: {
      agentMessage?: { messageId: string; completionStatus?: string };
      toolSteps?: Array<{ toolCallId: string }>;
      reasoning?: string;
      parts?: Array<{ type: string }>;
      peerTriggerMessageId?: string;
      turnStatus?: string;
    };
  }>;
}

function peerStart(overrides: Record<string, unknown> = {}) {
  return {
    type: "turn-started" as const,
    chatKey: "relay:agent-message:demo",
    sessionAlias: "demo",
    nodeId: "node-1",
    peerOrigin: { requestMessageId: "peer-1", completion: "result" as const },
    ...overrides,
  };
}

function received(overrides: Record<string, unknown> = {}) {
  return {
    type: "agent-message" as const,
    chatKey: "relay:agent-message:demo",
    sessionAlias: "demo",
    message: {
      kind: "agent_message" as const,
      direction: "received" as const,
      messageId: "peer-1",
      conversationId: "c1",
      peer: { nodeId: "n2", endpointId: "session:other", handle: "other", displayName: "Other", agent: "codex" },
      content: "please check",
      createdAt: 1_700_000_000_500,
    },
    ...overrides,
  };
}

describe("web channel scope gate", () => {
  test("admits peer-triggered turns and keeps other relay accounts out", () => {
    // Peer turns (Bot ↔ Bot, Session → Bot) run under this exact prefix; dropping
    // them here loses every interconnect reply in the local console.
    expect(isLocalScope("relay:agent-message:demo")).toBe(true);
    expect(isLocalScope("web:local")).toBe(true);
    expect(isLocalScope("bot:bot_1")).toBe(true);
    expect(isLocalScope("")).toBe(true);
    expect(isLocalScope(undefined)).toBe(true);
    // A plain relay account key names someone else's traffic and stays excluded.
    expect(isLocalScope("relay:acct_2")).toBe(false);
    expect(isLocalScope("weixin:chat")).toBe(false);
  });

  test("reads the chat key off the event the connector sends", () => {
    const payload = { event: { chatKey: "relay:agent-message:demo" } };
    expect(eventChatKey(MSG.instanceEvent, payload)).toBe("relay:agent-message:demo");
    expect(eventChatKey(MSG.prompt, { chatKey: "web:local" })).toBe("web:local");
    expect(eventChatKey(MSG.prompt, null)).toBeUndefined();
  });
});

describe("local projection of interconnect turns", () => {
  test("an idle peer turn keeps the card above its reply", async () => {
    const app = local();
    // Idle delivery: the turn starts, THEN the card row is written.
    app.project(peerStart() as never);
    app.project(received() as never);
    app.project({ type: "turn-output", chatKey: "relay:agent-message:demo", sessionAlias: "demo", chunk: "done" } as never);
    app.project({
      type: "turn-finished",
      chatKey: "relay:agent-message:demo",
      sessionAlias: "demo",
      ok: true,
      text: "done",
    } as never);

    const rows = await history(app);
    expect(rows.map((r) => `${r.direction}:${r.text}`)).toEqual(["in:please check", "out:done"]);
    // The row keeps the peer card and the core's node id so a per-message fork works.
    expect(rows[0]?.structured?.agentMessage?.messageId).toBe("peer-1");
    expect(rows[0]?.nodeId).toBe("node-1");
    // The reply names the card that caused it — history keeps the card above it.
    expect(rows[1]?.structured?.peerTriggerMessageId).toBe("peer-1");
    expect(rows[1]?.structured?.turnStatus).toBe("done");
  });

  test("a busy target keeps the card above the reply that follows it", async () => {
    const app = local();
    // Busy delivery: the card lands while some OTHER turn is live, so the buffer
    // must NOT stamp its node id onto this card; the reply's turn-start does.
    app.project({ type: "turn-started", chatKey: "web:local", sessionAlias: "demo" } as never);
    app.project(received() as never);
    app.project({ type: "turn-finished", chatKey: "web:local", sessionAlias: "demo", ok: true, text: "earlier" } as never);
    app.project(peerStart() as never);
    app.project({ type: "turn-output", chatKey: "relay:agent-message:demo", sessionAlias: "demo", chunk: "later" } as never);
    app.project({
      type: "turn-finished",
      chatKey: "relay:agent-message:demo",
      sessionAlias: "demo",
      ok: true,
      text: "later",
    } as never);

    const rows = await history(app);
    expect(rows.map((r) => `${r.direction}:${r.text}`)).toEqual(["in:please check", "out:earlier", "out:later"]);
    expect(rows[1]?.structured?.peerTriggerMessageId).toBeUndefined();
    expect(rows[2]?.structured?.peerTriggerMessageId).toBe("peer-1");
  });

  test("persists tool steps, reasoning and ordered parts of a peer reply", async () => {
    const app = local();
    app.project(peerStart() as never);
    app.project({ type: "turn-thought", chatKey: "relay:agent-message:demo", sessionAlias: "demo", chunk: "thinking" } as never);
    app.project({
      type: "tool-event",
      chatKey: "relay:agent-message:demo",
      sessionAlias: "demo",
      step: { toolCallId: "t1", toolName: "Read", kind: "read", status: "success", title: "a.ts" },
    } as never);
    app.project({ type: "turn-output", chatKey: "relay:agent-message:demo", sessionAlias: "demo", chunk: "done" } as never);
    app.project({ type: "turn-finished", chatKey: "relay:agent-message:demo", sessionAlias: "demo", ok: true } as never);

    const rows = await history(app);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.structured?.toolSteps?.map((s) => s.toolCallId)).toEqual(["t1"]);
    expect(rows[0]?.structured?.reasoning).toBe("thinking");
    expect(rows[0]?.structured?.parts?.map((p) => p.type)).toEqual(["reasoning", "tool", "text"]);
    // Hub-stamped turn start survives, so the web's trace key stays stable.
    expect(rows[0]?.startedAt).toBe(1_700_000_000_000);
  });

  test("a failed turn without a reply still closes its prompt with the error", async () => {
    const app = local();
    app.project({ type: "turn-started", chatKey: "relay:agent-message:demo", sessionAlias: "demo", prompt: "go" } as never);
    app.project({
      type: "turn-finished",
      chatKey: "relay:agent-message:demo",
      sessionAlias: "demo",
      ok: false,
      errorMessage: "agent crashed",
    } as never);

    const rows = await history(app);
    expect(rows.map((r) => `${r.direction}:${r.text}`)).toEqual(["in:go", "out:agent crashed"]);
    expect(rows[1]?.structured?.turnStatus).toBe("error");
  });

  test("a silent overflow tip persists no empty reply", async () => {
    const app = local();
    app.project({ type: "turn-started", chatKey: "web:local", sessionAlias: "demo" } as never);
    app.project({
      type: "turn-finished",
      chatKey: "web:local",
      sessionAlias: "demo",
      ok: true,
      silent: true,
      text: "",
    } as never);
    expect(await history(app)).toEqual([]);
  });

  test("an empty successful turn is still a reply", async () => {
    const app = local();
    app.project({ type: "turn-started", chatKey: "web:local", sessionAlias: "demo", prompt: "ping" } as never);
    app.project({ type: "turn-finished", chatKey: "web:local", sessionAlias: "demo", ok: true } as never);
    const rows = await history(app);
    expect(rows.map((r) => `${r.direction}:${r.text}`)).toEqual(["in:ping", "out:"]);
    expect(rows[1]?.structured?.turnStatus).toBe("done");
  });

  test("updates a peer card in place and patches its completion status", async () => {
    const app = local();
    app.project(peerStart() as never);
    app.project(received() as never);
    // A later event for the SAME peer message updates the row instead of adding one.
    app.project({
      ...received(),
      message: { ...(received() as { message: object }).message, content: "please check harder" },
    } as never);
    app.project({
      type: "agent-message-completion",
      sessionAlias: "demo",
      messageId: "peer-1",
      completionStatus: "completed",
    } as never);

    const rows = await history(app);
    expect(rows).toHaveLength(1);
    // updateAgentMessage rewrites the structured card (what the UI renders),
    // never the row text — same as the relay SQL store.
    expect(rows[0]?.structured?.agentMessage?.messageId).toBe("peer-1");
    expect(rows[0]?.text).toBe("please check");
    expect(rows[0]?.structured?.agentMessage).toMatchObject({ content: "please check harder" });
    expect(rows[0]?.structured?.agentMessage?.completionStatus).toBe("completed");
  });

  test("a busy turn's reply keeps the slot it started from, not the later peer card", async () => {
    const app = local();
    // Turn 1 starts from prompt p0 and streams while a peer card lands mid-turn.
    app.project({ type: "turn-started", chatKey: "web:local", sessionAlias: "demo", prompt: "p0" } as never);
    app.project({ type: "turn-output", chatKey: "web:local", sessionAlias: "demo", chunk: "r1" } as never);
    app.project(received() as never);
    app.project({ type: "turn-finished", chatKey: "web:local", sessionAlias: "demo", ok: true } as never);

    const rows = await history(app);
    expect(rows.map((r) => `${r.direction}:${r.text}`)).toEqual(["in:p0", "in:please check", "out:r1"]);
    const prompt = rows.find((r) => r.text === "p0");
    const reply = rows.find((r) => r.text === "r1");
    // The reply is anchored to the prompt row it started from. History keeps it
    // directly after p0 (by slotAfterId), so the later peer card still sits
    // directly above the reply of the turn it will cause — triggerCardAbove holds.
    expect(prompt?.direction).toBe("in");
    expect(reply?.structured?.turnStatus).toBe("done");
    expect(reply?.slotAfterId).toBe(prompt?.id);
    expect(typeof reply?.slotAfterId).toBe("number");
  });

  test("reports the streaming transcript and its peer trigger on active-turns", async () => {
    const app = local();
    app.project(peerStart() as never);
    app.project({ type: "turn-thought", chatKey: "relay:agent-message:demo", sessionAlias: "demo", chunk: "why" } as never);
    app.project({
      type: "tool-event",
      chatKey: "relay:agent-message:demo",
      sessionAlias: "demo",
      step: { toolCallId: "t1", toolName: "Read", kind: "read", status: "success", title: "a.ts" },
    } as never);
    app.project({ type: "turn-output", chatKey: "relay:agent-message:demo", sessionAlias: "demo", chunk: "hi" } as never);

    const response = await app.app.request("/api/active-turns", { headers: headers() });
    const [turn] = (await response.json()).turns as Array<{
      sessionAlias: string;
      status: string;
      peerTriggerMessageId?: string;
      parts: Array<{ type: string }>;
    }>;
    expect(turn?.sessionAlias).toBe("demo");
    expect(turn?.status).toBe("streaming");
    expect(turn?.peerTriggerMessageId).toBe("peer-1");
    // The live bubble is slotted after the (empty) transcript: 0 = start.
    expect(turn?.slotAfterId).toBe(0);
    // A refresh mid-turn must restore the whole process, not just its text.
    expect(turn?.parts.map((p) => p.type)).toEqual(["reasoning", "tool", "text"]);
  });

  test("a background turn does not restamp an unrelated live card", async () => {
    const app = local();
    // Card arrives while a HUMAN turn is live, then a peer turn starts for a
    // DIFFERENT peer message: the human buffer's node id must not stick to it.
    app.project({ type: "turn-started", chatKey: "web:local", sessionAlias: "demo", nodeId: "node-human" } as never);
    app.project(received() as never);
    app.project({
      type: "turn-started",
      chatKey: "relay:agent-message:demo",
      sessionAlias: "demo",
      nodeId: "node-peer",
      peerOrigin: { requestMessageId: "peer-2", completion: "result" },
    } as never);
    app.project({ type: "turn-finished", chatKey: "relay:agent-message:demo", sessionAlias: "demo", ok: true, text: "ok" } as never);

    const rows = await history(app);
    expect(rows[0]?.nodeId).toBeUndefined();
  });
});
