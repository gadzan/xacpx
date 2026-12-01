import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "bun:test";

import { registerKnownChannelId } from "../../../src/channels/channel-scope";
import type { AppConfig } from "../../../src/config/types";
import { ControlService, conversationKernel } from "../../../src/control/control-service";
import { createControlEventBus, type ControlEvent } from "../../../src/control/control-event-bus";
import { toConversationMessage } from "../../../src/control/conversation-control-dtos";
import type { ConversationMessage } from "../../../src/conversations/conversation-types";
import {
  createConversationRuntime,
  createProductionOwnedSessionRelease,
} from "../../../src/conversations/conversation-composition";
import { DirectMessagingService } from "../../../src/conversations/direct-messaging";
import { createDirectConversationId, createDirectTopicId } from "../../../src/domain/ids";
import { AsyncMutex } from "../../../src/orchestration/async-mutex";
import { SessionService } from "../../../src/sessions/session-service";
import { SqliteConversationStore } from "../../../src/conversations/sqlite-conversation-store";
import { createEmptyState, type AppState, type LogicalSession } from "../../../src/state/types";
import type { Agent } from "../../../src/weixin/agent/interface";
import { validControlEvent } from "@ganglion/xacpx-relay-protocol";

registerKnownChannelId("relay");

class MemoryStateStore {
  public saved: AppState[] = [];
  async save(state: AppState): Promise<void> {
    this.saved.push(structuredClone(state));
  }
  async saveNow(state: AppState): Promise<void> {
    this.saved.push(structuredClone(state));
  }
}

function createConfig(): AppConfig {
  return {
    transport: { type: "acpx-cli", command: "acpx", permissionMode: "approve-all", nonInteractivePermissions: "deny" },
    logging: { level: "info", maxSizeBytes: 1024, maxFiles: 2, retentionDays: 1, perf: { enabled: false } },
    channel: { type: "weixin", replyMode: "stream" },
    channels: [{ id: "weixin", type: "weixin", enabled: true }],
    plugins: [],
    agents: { codex: { driver: "codex" } },
    workspaces: { backend: { cwd: "/tmp/backend" } },
    orchestration: {
      maxPendingAgentRequestsPerCoordinator: 3,
      allowWorkerChainedRequests: false,
      allowedAgentRequestTargets: [],
      allowedAgentRequestRoles: [],
      progressHeartbeatSeconds: 30,
      maxParallelTasksPerAgent: 1,
    },
  };
}

async function compose(stateStore: MemoryStateStore, options: { agent?: Agent } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "xacpx-direct-peer-"));
  const state = createEmptyState();
  const sqlitePath = join(dir, "conversations.sqlite");
  const config = createConfig();
  const stateMutex = new AsyncMutex();
  const sessions = new SessionService(config, stateStore, state, { stateMutex });
  const events = createControlEventBus();
  const seen: ControlEvent[] = [];
  events.subscribe((event) => {
    seen.push(event);
  });
  const control = new ControlService({
    agent: options.agent ?? { chat: async () => ({ text: "ok" }) },
    sessions,
    activeTurns: { isActiveAnywhere: () => false },
    scheduled: {} as never,
    orchestration: {} as never,
    events,
    workspaces: {
      list: () => [{ name: "backend", cwd: "/tmp/backend" }],
      create: async () => ({ name: "backend", cwd: "/tmp/backend" }),
      remove: async () => {},
    },
    uploadStore: { save: async () => ({ id: "u", path: "/tmp/u", filename: "f", mimeType: "text/plain", size: 1 }) },
  } as never);
  const kernel = conversationKernel(control);
  const runtime = await createConversationRuntime({
    config,
    state,
    stateStore,
    sessions,
    control: kernel,
    sqlitePath,
    releaseOwnedSession: createProductionOwnedSessionRelease({
      sessions,
      transport: { async deleteSession() {}, async releaseLogicalSession() {} },
    }),
    onProductEvent: (event) => kernel.emitConversationProduct(event),
    autoKick: false,
    stateMutex,
  });
  kernel.bindConversationRuntime(runtime);
  return { state, sessions, control, runtime, sqlitePath, seen };
}

function fakeSession(alias: string, extra?: Partial<LogicalSession>): LogicalSession {
  return {
    alias,
    agent: "codex",
    workspace: "/tmp/backend",
    transport_session: `backend:${alias}`,
    logical_session_id: `ls-${alias}`,
    ...extra,
  } as unknown as LogicalSession;
}

function systemPeerNotices(store: SqliteConversationStore, conversationId: string, topicId: string) {
  return store
    .listMessages({ conversationId, topicId, limit: 200 })
    .filter((m) => m.role === "system" && m.peerReceipt !== undefined);
}

test("session->bot request projects one received peer card in DTO, live events and timeline", async () => {
  const current = await compose(new MemoryStateStore());
  try {
    const b = await current.control.createBot({ name: "B", agent: "codex", workspace: "backend" });
    current.state.sessions["backend"] = fakeSession("backend");
    const out = await current.runtime.directMessaging.deliverFromSession({
      fromSessionAlias: "backend",
      fromName: "Backend",
      content: "hi bot",
      messageId: "sess-1",
      toBotId: b.id,
    });
    expect(out.messageId).toBe("sess-1");
    const conv = createDirectConversationId(b.id);
    const topic = createDirectTopicId(b.id);
    const requests = current.runtime.store.listRuns(conv, topic);
    expect(requests).toHaveLength(1);
    const request = current.runtime.store.getMessage(requests[0]!.requestMessageId)!;
    expect(request.role).toBe("bot");
    expect(systemPeerNotices(current.runtime.store, conv, topic)).toHaveLength(0);
    const history = current.control.conversationHistory({ conversationId: conv, topicId: topic });
    expect(history.messages).toHaveLength(1);
    expect(history.messages[0]).toMatchObject({
      id: request.id,
      role: "system",
      peerReceipt: {
        messageId: "sess-1",
        direction: "received",
        content: "hi bot",
        peer: { handle: "backend", displayName: "Backend" },
      },
    });
    expect(history.messages[0]!.peerReceipt?.peer.agent).toBe("codex");
    // Live product event for the public timeline (not filtered as private).
    const live = current.seen.filter((e) => e.type === "conversation-message");
    expect(live.some((e) => e.type === "conversation-message" && e.message.peerReceipt?.messageId === "sess-1")).toBe(true);
    // Idempotent replay: same messageId admits the same Run and writes no second notice.
    await current.runtime.directMessaging.deliverFromSession({
      fromSessionAlias: "backend",
      fromName: "Backend",
      content: "hi bot",
      messageId: "sess-1",
      toBotId: b.id,
    });
    expect(systemPeerNotices(current.runtime.store, conv, topic)).toHaveLength(0);
    expect(current.runtime.store.listRuns(conv, topic)).toHaveLength(1);
    // History and timeline share the same DTO projection as the live event.
    const timeline = current.control.conversationTimeline({ conversationId: conv, topicId: topic, limit: 50 });
    const peerEntries = timeline.entries.filter((e) => e.kind === "message" && e.message.peerReceipt !== undefined);
    expect(peerEntries).toHaveLength(1);
    expect(peerEntries[0]!.kind === "message" && peerEntries[0]!.message).toEqual(history.messages[0]);
    const liveMessage = live.find((e) => e.type === "conversation-message" && e.message.peerReceipt?.messageId === "sess-1");
    expect(liveMessage?.type === "conversation-message" && liveMessage.message).toEqual(history.messages[0]);
    expect(validControlEvent(liveMessage)).toBe(true);
  } finally {
    await current.runtime.shutdown();
  }
});

test("legacy peer metadata projects stable non-model agent labels", () => {
  const base: ConversationMessage = {
    id: "m", conversationId: "c", topicId: "t", seq: 1, role: "bot",
    content: "legacy", createdAt: "2026-01-01T00:00:00.000Z",
  };
  expect(toConversationMessage({ ...base, inputMetadata: { version: 1, peer: {
    messageId: "m", sourceBotId: "bot-a", sourceConversationId: "ca", sourceTopicId: "ta", depth: 1,
  } } }).peerReceipt?.peer.agent).toBe("bot");
  expect(toConversationMessage({ ...base, inputMetadata: { version: 1, peer: {
    messageId: "m", sourceSessionAlias: "session-a", sourceChatKey: "chat-a", fromKind: "session", depth: 1,
  } } }).peerReceipt?.peer.agent).toBe("session");
});

test("public peer admissions preserve Topic queue order and orchestration isolation", async () => {
  const prompted: string[] = [];
  const current = await compose(new MemoryStateStore(), { agent: { chat: async (request) => {
    prompted.push(request.text);
    return { text: "ok" };
  } } });
  try {
    const bot = await current.control.createBot({ name: "Queue", agent: "codex", workspace: "backend" });
    current.state.sessions["backend"] = fakeSession("backend");
    for (const [messageId, content] of [["q-1", "first"], ["q-2", "second"]] as const) {
      await current.runtime.directMessaging.deliverFromSession({
        fromSessionAlias: "backend", fromName: "Backend", content, messageId, toBotId: bot.id,
      });
    }
    const conversationId = createDirectConversationId(bot.id);
    const topicId = createDirectTopicId(bot.id);
    const queued = current.runtime.store.listRuns(conversationId, topicId);
    expect(queued.map((run) => run.requestId)).toEqual(["q-1", "q-2"]);
    expect(prompted).toEqual([]);
    await current.runtime.dispatcher.kick();
    expect(prompted).toHaveLength(2);
    expect(prompted[0]).toContain("first");
    expect(prompted[1]).toContain("second");
    for (const run of queued) {
      const member = current.runtime.store.listMemberTurns(run.id)[0]!;
      expect(member.origin).toBe("handoff");
      expect(current.runtime.store.getDispatchForMemberTurn(member.id)?.authorityEpoch).toBeUndefined();
    }
    expect(current.control.conversationHistory({ conversationId, topicId }).messages
      .filter((message) => message.peerReceipt !== undefined)
      .map((message) => message.peerReceipt?.messageId)).toEqual(["q-1", "q-2"]);
  } finally {
    await current.runtime.shutdown();
  }
});

test("peer depth and acknowledgement guards still reject before admission", async () => {
  let rejected: unknown;
  let current!: Awaited<ReturnType<typeof compose>>;
  current = await compose(new MemoryStateStore(), { agent: { chat: async (request) => {
    executionToken = (request.metadata as { directExecutionToken?: string })?.directExecutionToken ?? "";
    try {
      await current.runtime.directMessaging.send(
        { coordinatorSession: executionToken, sourceHandle: executionToken },
        { to: current.runtime.directMessaging.registry.handle(targetId), content: "next task" },
      );
    } catch (error) {
      rejected = error;
    }
    return { text: "guarded" };
  } } });
  let executionToken = "";
  let targetId = "";
  try {
    const source = await current.control.createBot({ name: "Source", agent: "codex", workspace: "backend" });
    const target = await current.control.createBot({ name: "Target", agent: "codex", workspace: "backend" });
    targetId = target.id;
    const conversationId = createDirectConversationId(source.id);
    const topicId = createDirectTopicId(source.id);
    await current.runtime.runs.acceptDirectPrompt({
      botId: source.id, conversationId, topicId, requestId: "depth-8", content: "deep work",
      peerInput: { version: 1, peer: {
        messageId: "deep", sourceBotId: target.id,
        sourceConversationId: createDirectConversationId(target.id), sourceTopicId: createDirectTopicId(target.id),
        fromHandle: current.runtime.directMessaging.registry.handle(target.id), fromName: "Target", fromKind: "bot", depth: 8,
      } },
    });
    await current.runtime.dispatcher.kick();
    expect(rejected).toMatchObject({ code: "message_budget_exceeded" });
    expect(current.runtime.store.listRuns(createDirectConversationId(target.id), createDirectTopicId(target.id))).toHaveLength(0);
  } finally {
    await current.runtime.shutdown();
  }
});

test("bot->bot send keeps one sent receipt and projects the public received request once", async () => {
  let resolveGate!: () => void;
  const gate = new Promise<void>((resolve) => {
    resolveGate = resolve;
  });
  let seen = 0;
  let targetBotId = "";
  let accepted: { run: { id: string } } | undefined;
  let current!: Awaited<ReturnType<typeof compose>>;
  current = await compose(new MemoryStateStore(), {
    agent: {
      chat: async () => {
        if (++seen === 1) {
          const store = current.runtime.store;
          const member = store.listMemberTurns(accepted!.run.id).find((m) => m.state === "running")!;
          const dispatch = store.getDispatchForMemberTurn(member.id)!;
          const dms = new DirectMessagingService({
            state: current.state,
            bots: current.runtime.bots,
            store,
            runs: current.runtime.runs,
            nodeId: "test-node",
            onProductEvent: (event) => conversationKernel(current.control).emitConversationProduct(event),
          });
          const binding = dms.bindExecution({
            memberTurnId: member.id,
            sourceTurnId: member.sourceTurnId!,
            dispatchId: dispatch.id,
            owner: dispatch.owner!,
            generation: dispatch.generation,
          });
          const handle = { coordinatorSession: binding.token, sourceHandle: binding.token };
          const receipt = await dms.send(handle, { to: dms.registry.handle(targetBotId), content: "sync the schema" });
          expect(receipt.status).toBe("queued");
          resolveGate();
          await gate;
        }
        return { text: "ok" };
      },
    },
  });
  try {
    const a = await current.control.createBot({ name: "A", agent: "codex", workspace: "backend" });
    const b = await current.control.createBot({ name: "B", agent: "codex", workspace: "backend" });
    targetBotId = b.id;
    accepted = await current.control.promptConversation({
      conversationId: createDirectConversationId(a.id),
      topicId: createDirectTopicId(a.id),
      requestId: "peer-send-source",
      text: "source work",
    });
    await current.runtime.dispatcher.kick();
    const detail = await current.control.getRun(accepted.run.id);
    expect(detail.state).toBe("completed");
    const convA = createDirectConversationId(a.id);
    const topicA = createDirectTopicId(a.id);
    const sent = systemPeerNotices(current.runtime.store, convA, topicA);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.peerReceipt).toMatchObject({
      direction: "sent",
      content: "sync the schema",
      peerBotId: b.id,
      peer: { displayName: "B" },
    });
    expect(sent[0]!.senderBotId).toBe(a.id);
    const convB = createDirectConversationId(b.id);
    const topicB = createDirectTopicId(b.id);
    expect(systemPeerNotices(current.runtime.store, convB, topicB)).toHaveLength(0);
    const targetRuns = current.runtime.store.listRuns(convB, topicB);
    expect(targetRuns).toHaveLength(1);
    const targetRequest = current.runtime.store.getMessage(targetRuns[0]!.requestMessageId)!;
    expect(targetRequest.role).toBe("bot");
    const targetHistory = current.control.conversationHistory({ conversationId: convB, topicId: topicB });
    const targetPeers = targetHistory.messages.filter((message) => message.peerReceipt !== undefined);
    expect(targetPeers).toHaveLength(1);
    expect(targetPeers[0]).toMatchObject({
      role: "system",
      peerReceipt: {
        direction: "received",
        content: "sync the schema",
        peerBotId: a.id,
        peer: { displayName: "A" },
      },
    });
    expect(targetPeers[0]!.peerReceipt?.peer.agent).toBe("codex");
    // Same delivery id links both sides.
    expect(targetPeers[0]!.peerReceipt?.messageId).toBe(sent[0]!.peerReceipt?.messageId);
    // Both timelines surface the card through the same read model.
    const timelineA = current.runtime.runs.listTimeline({ conversationId: convA, topicId: topicA, limit: 50 });
    expect(timelineA.entries.filter((e) => e.kind === "message" && e.message.peerReceipt?.direction === "sent")).toHaveLength(1);
    const timelineB = current.control.conversationTimeline({ conversationId: convB, topicId: topicB, limit: 50 });
    expect(timelineB.entries.filter((e) => e.kind === "message" && e.message.peerReceipt?.direction === "received")).toHaveLength(1);
    expect(current.control.listTopics(convB).some((t) => t.id.startsWith("topic_peer_"))).toBe(false);
  } finally {
    resolveGate?.();
    await current.runtime.shutdown();
  }
});
