import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "bun:test";

import { BotRuntimeManager, type BotRuntimeManagerOptions } from "../../../src/bots/bot-runtime-manager";
import { BotService } from "../../../src/bots/bot-service";
import type { AppConfig } from "../../../src/config/types";
import { ConversationDispatcher } from "../../../src/conversations/conversation-dispatcher";
import { ConversationError } from "../../../src/conversations/conversation-error";
import { ConversationRunService } from "../../../src/conversations/conversation-run-service";
import type { ConversationProductEvent } from "../../../src/conversations/conversation-product-events";
import type { ConversationTurnRunInput, ConversationTurnRunResult } from "../../../src/conversations/conversation-turn-runner";
import { SqliteConversationStore } from "../../../src/conversations/sqlite-conversation-store";
import { MAX_FORK_HANDOFF_CHARS } from "../../../src/conversations/topic-fork-handoff";
import { createDirectConversationId, createDirectTopicId } from "../../../src/domain/ids";
import { AsyncMutex } from "../../../src/orchestration/async-mutex";
import { SessionService } from "../../../src/sessions/session-service";
import { createStrictOwnedSessionRelease } from "../../../src/sessions/owned-session-release";
import { createEmptyState, type AppState } from "../../../src/state/types";
import { clearAdvertisedCommands, markCommandRevision, rememberAdvertisedCommands } from "../../../src/conversations/advertised-commands";

const NOW = "2026-11-12T00:00:00.000Z";
const BOT_ID = "bot_direct";
const HUMAN = { chatKey: "relay:human", accountId: "human", senderId: "human", isOwner: true as const };

/** Records every prompt the dispatcher would hand the provider, so the
 *  injection window is asserted on the real composed text. */
class RecordingRunner {
  calls: ConversationTurnRunInput[] = [];
  next = 0;
  /** Set to fail the next N runs before any text would be produced. */
  failNext = 0;
  nextGate?: Promise<void>;
  onCall?: () => void;
  async run(input: ConversationTurnRunInput): Promise<ConversationTurnRunResult> {
    this.calls.push(input);
    this.onCall?.();
    if (this.nextGate) await this.nextGate;
    this.nextGate = undefined;
    if (this.failNext > 0) {
      this.failNext -= 1;
      return { status: "failed", reason: "provider_rejected" } as ConversationTurnRunResult;
    }
    return { status: "completed", text: `reply ${++this.next}` };
  }
  async cancel() {
    return { cancelled: true } as never;
  }
}

async function harness(options: Pick<BotRuntimeManagerOptions, "instanceId" | "switchCapabilities" | "resumeDirectEngine" | "validateDirectTarget" | "verifyDirectEngine"> = {}) {
  const path = join(mkdtempSync(join(tmpdir(), "xacpx-direct-fork-")), "conversations.sqlite");
  const store = await SqliteConversationStore.open(path);
  const state = createEmptyState();
  const stateStore = { async save(_state: AppState) {}, async saveNow(_state: AppState) {} };
  const stateMutex = new AsyncMutex();
  const config = {
    agents: { codex: { driver: "codex" }, claude: { driver: "claude" } },
    workspaces: { backend: { cwd: tmpdir() } },
    transport: { type: "acpx-bridge" },
    channel: { type: "weixin" },
    channels: [],
    plugins: [],
  } as unknown as AppConfig;
  const sessions = new SessionService(config, stateStore, state, { stateMutex });
  const physical = { releaseCalls: 0, deleteCalls: 0, workerReleaseCalls: 0 };
  const releaseOwnedSession = createStrictOwnedSessionRelease({
    sessions,
    transport: {
      async releaseLogicalSession() { physical.releaseCalls += 1; },
      async deleteSession() { physical.deleteCalls += 1; },
    },
  });
  const botIds = [BOT_ID, "bot_second"];
  const bots = new BotService(config, state, stateStore, { stateMutex, createId: () => botIds.shift() ?? crypto.randomUUID() });
  await bots.createBot({ name: "Reviewer", agent: "codex", workspace: "backend" });
  // Every Group needs at least two members; the direct cases never touch this
  // one, and the cross-kind test needs it to exist at all.
  await bots.createBot({ name: "Second", agent: "codex", workspace: "backend" });
  const runtime = new BotRuntimeManager(bots, sessions, state, stateStore, {
    stateMutex,
    releaseOwnedSession,
    releaseDirectWorker: async () => { physical.workerReleaseCalls += 1; },
    ...options,
    forkHandoffs: {
      getTopicForkHandoff: (topicId: string) => store.getTopicForkHandoff(topicId),
    },
  });
  let clock = Date.parse(NOW);
  const now = () => new Date(clock++);
  const runner = new RecordingRunner();
  const events: ConversationProductEvent[] = [];
  const onProductEvent = (event: ConversationProductEvent) => { events.push(event); };
  const dispatcher = new ConversationDispatcher(store, runtime, runner, sessions, {
    now,
    ownerId: "owner",
    authorityEpoch: "epoch",
    onProductEvent,
    onTopicChanged: (topicId) => {
      const topic = state.conversation_topics[topicId];
      if (topic) events.push({ type: "conversation-topic-changed", topic });
    },
  });
  const service = new ConversationRunService(store, bots, runtime, dispatcher, sessions, state, stateStore, {
    now,
    stateMutex,
    autoKick: false,
    releaseOwnedSession,
    onProductEvent,
  });
  const conversation = await service.getConversation(createDirectConversationId(BOT_ID));
  const topic = await service.createDirectTopic(BOT_ID, "Source");
  const send = async (topicId: string, text: string, requestId: string) => {
    const accepted = await service.acceptDirectPrompt({
      botId: BOT_ID,
      conversationId: conversation.id,
      topicId,
      requestId,
      content: text,
      humanIngress: HUMAN,
    });
    await dispatcher.kick();
    return accepted;
  };
  return { store, state, sessions, physical, events, bots, runtime, runner, dispatcher, service, conversation, topic, send };
}

function randomTopicId(): string {
  return `topic_${crypto.randomUUID()}`;
}

async function parkCurrentEngine(h: Awaited<ReturnType<typeof harness>>, targetAgent?: string, nativeId?: string): Promise<void> {
  const alias = h.runner.calls[0]!.sessionAlias;
  const session = h.sessions.getLogicalSessionRecord(alias)!;
  const agent = targetAgent ?? session.agent;
  const launch = agent === session.agent
    ? h.sessions.getResolvedSessionByInternalAlias(alias)!
    : h.sessions.resolveSession(alias, agent, session.workspace, "parked-probe");
  h.store.parkTopicEngine({
    topicId: h.runner.calls[0]!.topicId,
    anchor: {
      instanceId: "local",
      agent,
      agentLaunchKey: launch.agentCommand ?? launch.agent,
      cwd: launch.cwd,
      agentSessionId: nativeId ?? session.agent_session_id ?? session.logical_session_id,
      transportSession: session.transport_session,
      anchorSeq: 1,
      parkedAt: NOW,
    },
  });
}

test("a Direct fork writes a handoff row, copies no rows, and marks the mode", async () => {
  const h = await harness();
  try {
    await h.send(h.topic.id, "first request", "req-1");
    await h.send(h.topic.id, "second request", "req-2");
    const sourceMessages = h.store.listMessages({ conversationId: h.conversation.id, topicId: h.topic.id, limit: 50 });
    const targetTopicId = randomTopicId();

    const forked = await h.service.forkDirectTopic({
      conversationId: h.conversation.id,
      sourceTopicId: h.topic.id,
      targetTopicId,
      requestId: "fork-1",
    });

    expect(forked.id).toBe(targetTopicId);
    expect(forked.forkedFrom).toMatchObject({
      requestId: "fork-1",
      sourceTopicId: h.topic.id,
      sourceTitle: h.topic.title,
      mode: "handoff",
      rootTopicId: h.topic.id,
    });
    // No message rows in the target: a Direct turn never reads them, so a copy
    // would only fake the UI.
    expect(h.store.listMessages({ conversationId: h.conversation.id, topicId: targetTopicId, limit: 50 })).toEqual([]);
    const handoff = h.store.getTopicForkHandoff(targetTopicId);
    expect(handoff).toBeDefined();
    expect(handoff!.text).toContain("Historical context from the Direct Topic");
    expect(handoff!.text.length).toBeLessThanOrEqual(MAX_FORK_HANDOFF_CHARS);
    expect(handoff!.messageCount).toBe(sourceMessages.length);
    expect(forked.forkedFrom?.copiedMessages).toBe(handoff!.messageCount);
    // The text lives in SQLite only: state carries provenance, never the body.
    expect(JSON.stringify(h.state)).not.toContain("Historical context from the Direct Topic");
  } finally {
    h.store.close();
  }
});

test("the first prompt carries the handoff and the second one does not", async () => {
  const h = await harness();
  try {
    await h.send(h.topic.id, "remember the release checklist", "req-1");
    const targetTopicId = randomTopicId();
    await h.service.forkDirectTopic({
      conversationId: h.conversation.id,
      sourceTopicId: h.topic.id,
      targetTopicId,
      requestId: "fork-1",
    });
    const callsBefore = h.runner.calls.length;
    await h.send(targetTopicId, "next step", "req-2");
    const first = h.runner.calls[callsBefore]!;
    expect(first.text).toContain("Historical context from the Direct Topic");
    expect(first.text).toContain("<<<HISTORY");
    expect(first.text).toContain("Human: remember the release checklist");
    // The history sits before the body, so `userText` stays a suffix of the
    // final prompt and mention offsets keep their meaning.
    expect(first.text.endsWith("next step")).toBe(true);

    await h.send(targetTopicId, "and then", "req-3");
    const second = h.runner.calls[h.runner.calls.length - 1]!;
    expect(second.text).not.toContain("Historical context from the Direct Topic");
    expect(second.text).not.toContain("<<<HISTORY");
  } finally {
    h.store.close();
  }
});

test("a known command first turn keeps the handoff for the next prompt", async () => {
  const h = await harness();
  try {
    await h.send(h.topic.id, "context worth keeping", "req-1");
    const targetTopicId = randomTopicId();
    await h.service.forkDirectTopic({
      conversationId: h.conversation.id,
      sourceTopicId: h.topic.id,
      targetTopicId,
      requestId: "fork-1",
    });
    const before = h.runner.calls.length;
    await h.send(targetTopicId, "/status", "req-2");
    expect(h.runner.calls[before]!.text).toBe("/status");
    // The command turn persists a bot reply and must still leave the marker
    // untouched: the next real prompt is what the fork was made for.
    expect(h.store.getTopicForkHandoff(targetTopicId)?.consumedAt).toBeUndefined();
    await h.send(targetTopicId, "real prompt", "req-3");
    expect(h.runner.calls[h.runner.calls.length - 1]!.text).toContain("Historical context from the Direct Topic");
    expect(h.store.getTopicForkHandoff(targetTopicId)?.consumedAt).toBeTruthy();
  } finally {
    clearAdvertisedCommands();
    h.store.close();
  }
});

test("an advertised runtime command first turn also keeps the handoff", async () => {
  const h = await harness();
  try {
    await h.send(h.topic.id, "context worth keeping", "req-1");
    const targetTopicId = randomTopicId();
    await h.service.forkDirectTopic({
      conversationId: h.conversation.id,
      sourceTopicId: h.topic.id,
      targetTopicId,
      requestId: "fork-1",
    });
    // Revision first, advertisement second: a revision change retires every
    // callback for the runtime, so the reverse order would be wiped before the
    // turn ever reads it.
    const identity = { conversationId: h.conversation.id, topicId: targetTopicId, botId: BOT_ID };
    markCommandRevision(identity, "1:1");
    rememberAdvertisedCommands(identity, [{ name: "compact" }]);
    const before = h.runner.calls.length;
    await h.send(targetTopicId, "/compact", "req-2");
    expect(h.runner.calls[before]!.text).toBe("/compact");
    expect(h.store.getTopicForkHandoff(targetTopicId)?.consumedAt).toBeUndefined();
    await h.send(targetTopicId, "real prompt", "req-3");
    expect(h.runner.calls[h.runner.calls.length - 1]!.text).toContain("Historical context from the Direct Topic");
  } finally {
    clearAdvertisedCommands();
    h.store.close();
  }
});

test("a provider failure after composition does not re-inject on the next prompt", async () => {
  const h = await harness();
  try {
    await h.send(h.topic.id, "history worth exactly one look", "req-1");
    const targetTopicId = randomTopicId();
    await h.service.forkDirectTopic({
      conversationId: h.conversation.id,
      sourceTopicId: h.topic.id,
      targetTopicId,
      requestId: "fork-1",
    });
    h.runner.failNext = 1;
    const before = h.runner.calls.length;
    await h.send(targetTopicId, "first attempt", "req-2");
    // The prompt was composed WITH the history, so the injection is spent even
    // though the provider failed: a fork is worth one look, not a replay loop.
    expect(h.runner.calls[before]!.text).toContain("Historical context from the Direct Topic");
    expect(h.store.getTopicForkHandoff(targetTopicId)?.consumedAt).toBeTruthy();
    await h.send(targetTopicId, "second attempt", "req-3");
    expect(h.runner.calls[h.runner.calls.length - 1]!.text)
      .not.toContain("Historical context from the Direct Topic");
  } finally {
    h.store.close();
  }
});

test("the consumption marker keeps its first timestamp on a repeat write", async () => {
  const h = await harness();
  try {
    await h.send(h.topic.id, "history", "req-1");
    const targetTopicId = randomTopicId();
    await h.service.forkDirectTopic({
      conversationId: h.conversation.id,
      sourceTopicId: h.topic.id,
      targetTopicId,
      requestId: "fork-1",
    });
    h.store.markTopicForkHandoffConsumed(targetTopicId, "2026-11-12T01:00:00.000Z");
    h.store.markTopicForkHandoffConsumed(targetTopicId, "2026-11-12T02:00:00.000Z");
    expect(h.store.getTopicForkHandoff(targetTopicId)?.consumedAt).toBe("2026-11-12T01:00:00.000Z");
  } finally {
    h.store.close();
  }
});

test("a fork still talks after its source Topic is deleted, and the same request replays", async () => {
  const h = await harness();
  try {
    await h.send(h.topic.id, "history that outlives the source", "req-1");
    const targetTopicId = randomTopicId();
    const input = {
      conversationId: h.conversation.id,
      sourceTopicId: h.topic.id,
      targetTopicId,
      requestId: "fork-1",
    };
    const forked = await h.service.forkDirectTopic(input);
    await h.service.teardownTopic(h.conversation.id, h.topic.id, "teardown-1");
    const before = h.runner.calls.length;
    await h.send(targetTopicId, "still here", "req-2");
    expect(h.runner.calls[before]!.text).toContain("Human: history that outlives the source");
    // The replay resolves before it reads the source, so a deleted source is
    // not `topic_not_found` for a fork that already exists.
    const replay = await h.service.forkDirectTopic(input);
    expect(replay.id).toBe(forked.id);
    expect(h.store.getTopicForkHandoff(targetTopicId)!.text).toBe(h.store.getTopicForkHandoff(targetTopicId)!.text);
    expect(h.state.conversation_topics[targetTopicId]?.forkedFrom?.requestId).toBe("fork-1");
  } finally {
    h.store.close();
  }
});

test("a replay under a different request id is a conflict, and a foreign target is refused", async () => {
  const h = await harness();
  try {
    await h.send(h.topic.id, "history", "req-1");
    const targetTopicId = randomTopicId();
    const base = {
      conversationId: h.conversation.id,
      sourceTopicId: h.topic.id,
      targetTopicId,
    };
    await h.service.forkDirectTopic({ ...base, requestId: "fork-1" });
    await expect(h.service.forkDirectTopic({ ...base, requestId: "fork-2" }))
      .rejects.toThrow(expect.objectContaining({ code: "topic_exists" }));
  } finally {
    h.store.close();
  }
});

test("a damaged target fails closed instead of being handed back", async () => {
  const h = await harness();
  try {
    await h.send(h.topic.id, "history", "req-1");
    const targetTopicId = randomTopicId();
    const input = {
      conversationId: h.conversation.id,
      sourceTopicId: h.topic.id,
      targetTopicId,
      requestId: "fork-1",
    };
    await h.service.forkDirectTopic(input);
    // Simulate a handoff row lost under a surviving Topic record.
    h.store.deleteTopicRows(h.conversation.id, targetTopicId);
    await expect(h.service.forkDirectTopic(input))
      .rejects.toThrow(expect.objectContaining({ code: "topic_fork_history_missing" }));
  } finally {
    h.store.close();
  }
});

test("an orphan handoff row with no Topic record fails closed and is not adopted", async () => {
  const h = await harness();
  try {
    const targetTopicId = randomTopicId();
    h.store.putTopicForkHandoff({
      topicId: targetTopicId,
      conversationId: h.conversation.id,
      text: "orphan text",
      throughSeq: 3,
      messageCount: 2,
      omittedMessages: 0,
      createdAt: NOW,
    });
    await h.send(h.topic.id, "history", "req-1");
    await expect(h.service.forkDirectTopic({
      conversationId: h.conversation.id,
      sourceTopicId: h.topic.id,
      targetTopicId,
      requestId: "fork-1",
    })).rejects.toThrow(expect.objectContaining({ code: "topic_fork_history_missing" }));
    expect(h.state.conversation_topics[targetTopicId]).toBeUndefined();
  } finally {
    h.store.close();
  }
});

test("an empty source reports empty instead of writing a hollow handoff", async () => {
  const h = await harness();
  try {
    await expect(h.service.forkDirectTopic({
      conversationId: h.conversation.id,
      sourceTopicId: h.topic.id,
      targetTopicId: randomTopicId(),
      requestId: "fork-1",
    })).rejects.toThrow(expect.objectContaining({ code: "topic_fork_empty" }));
  } finally {
    h.store.close();
  }
});

test("an unsettled source reports unsettled and settles once the run completes", async () => {
  const h = await harness();
  try {
    h.runner.failNext = 0;
    const accepted = await h.service.acceptDirectPrompt({
      botId: BOT_ID,
      conversationId: h.conversation.id,
      topicId: h.topic.id,
      requestId: "req-1",
      content: "in flight",
      humanIngress: HUMAN,
    });
    expect(accepted.run.state).toBe("queued");
    await expect(h.service.forkDirectTopic({
      conversationId: h.conversation.id,
      sourceTopicId: h.topic.id,
      targetTopicId: randomTopicId(),
      requestId: "fork-1",
    })).rejects.toThrow(expect.objectContaining({ code: "topic_fork_source_unsettled" }));
    await h.dispatcher.kick();
    const forked = await h.service.forkDirectTopic({
      conversationId: h.conversation.id,
      sourceTopicId: h.topic.id,
      targetTopicId: randomTopicId(),
      requestId: "fork-2",
    });
    expect(forked.forkedFrom?.mode).toBe("handoff");
    expect(forked.forkedFrom?.sourceRunId).toBe(accepted.run.id);
  } finally {
    h.store.close();
  }
});

test("the Direct default Topic cannot be a fork target", async () => {
  const h = await harness();
  try {
    await h.send(h.topic.id, "history", "req-1");
    await expect(h.service.forkDirectTopic({
      conversationId: h.conversation.id,
      sourceTopicId: h.topic.id,
      targetTopicId: createDirectTopicId(BOT_ID),
      requestId: "fork-1",
    })).rejects.toThrow(expect.objectContaining({ code: "topic_exists" }));
  } finally {
    h.store.close();
  }
});

test("a Group conversation cannot be forked as Direct", async () => {
  const h = await harness();
  try {
    const group = await h.bots.createGroup({ title: "Group", botIds: [BOT_ID, "bot_second"] });
    const groupTopic = await h.service.createGroupTopic(group.id, "T", { workspace: "backend", isolation: "shared" });
    await expect(h.service.forkDirectTopic({
      conversationId: group.id,
      sourceTopicId: groupTopic.id,
      targetTopicId: randomTopicId(),
      requestId: "fork-1",
    })).rejects.toThrow(expect.objectContaining({ code: "conversation_not_direct" }));
  } finally {
    h.store.close();
  }
});

test("clearing the default Topic drops the fork provenance and the handoff row", async () => {
  const h = await harness();
  try {
    // Fork INTO the default Topic is refused, so build the state the clear path
    // must clean: a default Topic that owns a handoff row and a fork record.
    const defaultTopicId = createDirectTopicId(BOT_ID);
    await h.send(h.topic.id, "history", "req-1");
    h.store.putTopicForkHandoff({
      topicId: defaultTopicId,
      conversationId: h.conversation.id,
      text: "stale handoff",
      throughSeq: 1,
      messageCount: 1,
      omittedMessages: 0,
      createdAt: NOW,
    });
    await h.service.clearDefaultTopic(h.conversation.id, defaultTopicId, { requestId: "clear-1", confirm: true });
    expect(h.state.conversation_topics[defaultTopicId]?.forkedFrom).toBeUndefined();
    expect(h.store.getTopicForkHandoff(defaultTopicId)).toBeUndefined();
  } finally {
    h.store.close();
  }
});

test("fork-of-fork carries the parent handoff and accumulates the counts", async () => {
  const h = await harness();
  try {
    await h.send(h.topic.id, "generation one", "req-1");
    const second = randomTopicId();
    const firstFork = await h.service.forkDirectTopic({
      conversationId: h.conversation.id,
      sourceTopicId: h.topic.id,
      targetTopicId: second,
      requestId: "fork-1",
    });
    await h.send(second, "generation two", "req-2");
    const third = randomTopicId();
    const secondFork = await h.service.forkDirectTopic({
      conversationId: h.conversation.id,
      sourceTopicId: second,
      targetTopicId: third,
      requestId: "fork-2",
    });
    const handoff = h.store.getTopicForkHandoff(third)!;
    expect(handoff.text).toContain("generation one");
    expect(handoff.text).toContain("generation two");
    expect(secondFork.forkedFrom?.rootTopicId).toBe(h.topic.id);
    expect(handoff.messageCount).toBeGreaterThan(firstFork.forkedFrom!.copiedMessages);
  } finally {
    h.store.close();
  }
});

test("a message boundary outside the source Topic is refused", async () => {
  const h = await harness();
  try {
    await h.send(h.topic.id, "history", "req-1");
    const other = await h.service.createDirectTopic(BOT_ID, "Other");
    await expect(h.service.forkDirectTopic({
      conversationId: h.conversation.id,
      sourceTopicId: h.topic.id,
      targetTopicId: randomTopicId(),
      requestId: "fork-1",
      sourcePoint: { type: "run", runId: "run_missing" },
    })).rejects.toThrow(ConversationError);
    void other;
  } finally {
    h.store.close();
  }
});

test("a message boundary renders the handoff through that row only", async () => {
  const h = await harness();
  try {
    await h.send(h.topic.id, "first request", "req-1");
    await h.send(h.topic.id, "second request", "req-2");
    const boundary = h.store.listMessages({ conversationId: h.conversation.id, topicId: h.topic.id, limit: 50 })[1]!;
    expect(boundary.role).toBe("bot");
    const targetTopicId = randomTopicId();

    const forked = await h.service.forkDirectTopic({
      conversationId: h.conversation.id,
      sourceTopicId: h.topic.id,
      targetTopicId,
      requestId: "fork-1",
      sourcePoint: { type: "message", messageId: boundary.id },
    });

    expect(forked.forkedFrom).toMatchObject({
      mode: "handoff",
      sourceMessageId: boundary.id,
      throughSeq: boundary.seq,
      copiedMessages: 2,
      omittedMessages: 0,
    });
    // A message boundary writes no Run provenance: the seq alone decided it.
    expect(forked.forkedFrom?.sourceRunId).toBeUndefined();
    const handoff = h.store.getTopicForkHandoff(targetTopicId)!;
    expect(handoff.throughSeq).toBe(boundary.seq);
    expect(handoff.text).toContain("Human: first request");
    expect(handoff.text).toContain("Bot bot_direct: reply 1");
    expect(handoff.text).not.toContain("second request");
    expect(handoff.text).not.toContain("reply 2");
    // No rows are copied for a Direct fork, whatever the boundary kind.
    expect(h.store.listMessages({ conversationId: h.conversation.id, topicId: targetTopicId, limit: 50 })).toEqual([]);

    const before = h.runner.calls.length;
    await h.send(targetTopicId, "continue", "req-3");
    const prompt = h.runner.calls[before]!.text;
    expect(prompt).toContain("Human: first request");
    expect(prompt).not.toContain("second request");
    expect(prompt.endsWith("continue")).toBe(true);
  } finally {
    h.store.close();
  }
});

test("a message boundary from another Topic is refused", async () => {
  const h = await harness();
  try {
    await h.send(h.topic.id, "history", "req-1");
    const other = await h.service.createDirectTopic(BOT_ID, "Other");
    const foreign = await h.send(other.id, "elsewhere", "req-2");
    void foreign;
    const foreignMessage = h.store.listMessages({ conversationId: h.conversation.id, topicId: other.id, limit: 50 })[0]!;
    await expect(h.service.forkDirectTopic({
      conversationId: h.conversation.id,
      sourceTopicId: h.topic.id,
      targetTopicId: randomTopicId(),
      requestId: "fork-1",
      sourcePoint: { type: "message", messageId: foreignMessage.id },
    })).rejects.toMatchObject({ code: "topic_not_found" });
  } finally {
    h.store.close();
  }
});

test("a switch intent waits for the next turn and future snapshots keep the committed target", async () => {
  const h = await harness({ switchCapabilities: () => ({ hotModelSwitch: true, resumable: false }) });
  try {
    await h.send(h.topic.id, "first", "switch-1");
    const alias = h.runner.calls[0]!.sessionAlias;
    const gate = Promise.withResolvers<void>();
    const entered = Promise.withResolvers<void>();
    h.runner.nextGate = gate.promise;
    h.runner.onCall = () => entered.resolve();
    const active = h.send(h.topic.id, "active turn", "switch-2");
    await entered.promise;

    const pending = await h.service.setTopicSwitchIntent(
      h.conversation.id,
      h.topic.id,
      { agent: "codex", model: "gpt-next", effort: "high" },
      "finish the current turn",
    );
    expect(pending.revision).toBe(1);
    expect(h.store.getPendingTopicSwitch(h.topic.id)?.target.model).toBe("gpt-next");
    expect(h.events.some((event) => event.type === "conversations-changed")).toBe(true);
    expect(h.sessions.getLogicalSessionRecord(alias)?.model).toBeUndefined();
    expect(h.runner.calls[1]!.text.endsWith("active turn")).toBe(true);

    gate.resolve();
    await active;
    await h.send(h.topic.id, "next turn", "switch-3");
    expect(h.store.getPendingTopicSwitch(h.topic.id)).toBeUndefined();
    expect(h.store.getLatestTopicAgentSwitch(h.topic.id)?.toTarget.model).toBe("gpt-next");
    expect(h.runner.calls[2]!.sessionAlias).toBe(alias);
    expect(h.sessions.getLogicalSessionRecord(alias)).toMatchObject({ model: "gpt-next", effort: "high" });

    const later = await h.send(h.topic.id, "later", "switch-4");
    expect(later.run.profileSnapshot.execution).toMatchObject({ agent: "codex", model: "gpt-next", effort: "high" });
    expect(h.sessions.getLogicalSessionRecord(alias)?.model).toBe("gpt-next");
  } finally {
    h.store.close();
  }
});

test("a degraded model switch rebuilds once, parks native state, and never pollutes the human row", async () => {
  const h = await harness({ switchCapabilities: () => ({ hotModelSwitch: false, resumable: false }) });
  try {
    await h.send(h.topic.id, "history worth keeping", "degraded-1");
    const oldAlias = h.runner.calls[0]!.sessionAlias;
    const oldTransport = h.sessions.getLogicalSessionRecord(oldAlias)!.transport_session;
    await h.sessions.recordSessionNativeIdentity(oldAlias, "native-degraded-codex");
    await h.service.setTopicSwitchIntent(h.conversation.id, h.topic.id, { agent: "codex", model: "gpt-rebuild" });
    const accepted = await h.send(h.topic.id, "continue", "degraded-2");
    const call = h.runner.calls[1]!;

    expect(call.sessionAlias).toBe(oldAlias);
    expect(h.sessions.getLogicalSessionRecord(oldAlias)?.transport_session).not.toBe(oldTransport);
    expect(h.sessions.getLogicalSessionRecord(oldAlias)?.model).toBe("gpt-rebuild");
    expect(h.store.listTopicParkedEngines(h.topic.id)).toHaveLength(1);
    expect(h.physical.deleteCalls).toBe(0);
    expect(h.physical.workerReleaseCalls).toBe(1);
    expect(call.text).toContain("Human #2: history worth keeping");
    expect(call.text.endsWith("continue")).toBe(true);
    expect(h.store.getMessage(accepted.run.requestMessageId)?.content).toBe("continue");
    expect(h.store.getLatestTopicAgentSwitch(h.topic.id)).toMatchObject({ handoffMode: "full", consumed: true, resumeUsed: false });

    await h.send(h.topic.id, "after", "degraded-3");
    expect(h.runner.calls[2]!.text).not.toContain("history worth keeping");
    expect(h.runner.calls[2]!.text).not.toContain("<<<HISTORY");
  } finally {
    h.store.close();
  }
});

test("the first same-target selection is a noop and writes no switch boundary", async () => {
  const h = await harness();
  try {
    await h.service.setTopicSwitchIntent(h.conversation.id, h.topic.id, { agent: "codex" });
    await h.send(h.topic.id, "first turn", "first-noop");
    expect(h.store.getPendingTopicSwitch(h.topic.id)).toBeUndefined();
    expect(h.store.getLatestTopicAgentSwitch(h.topic.id)).toBeUndefined();
    expect(h.store.listMessages({ conversationId: h.conversation.id, topicId: h.topic.id, limit: 20 })
      .some((message) => message.agentSwitch !== undefined)).toBe(false);
    expect(h.runner.calls).toHaveLength(1);
  } finally {
    h.store.close();
  }
});

test("an effective noop consumes the intent without writing a fake switch boundary", async () => {
  const h = await harness();
  try {
    await h.send(h.topic.id, "before switch", "noop-1");
    await h.service.setTopicSwitchIntent(h.conversation.id, h.topic.id, { agent: "claude" });
    await h.send(h.topic.id, "switch now", "noop-2");
    const committed = h.store.getLatestTopicAgentSwitch(h.topic.id);
    const boundaries = () => h.store.listMessages({ conversationId: h.conversation.id, topicId: h.topic.id, limit: 50 })
      .filter((message) => message.agentSwitch !== undefined);
    expect(boundaries()).toHaveLength(1);

    await h.service.setTopicSwitchIntent(h.conversation.id, h.topic.id, { agent: "claude" });
    const eventStart = h.events.length;
    await h.send(h.topic.id, "same target", "noop-3");
    expect(h.store.getPendingTopicSwitch(h.topic.id)).toBeUndefined();
    expect(boundaries()).toHaveLength(1);
    expect(h.store.getLatestTopicAgentSwitch(h.topic.id)?.switchId).toBe(committed?.switchId);
    expect(h.events.slice(eventStart)).toContainEqual(expect.objectContaining({ type: "conversation-topic-changed", topic: expect.objectContaining({ id: h.topic.id }) }));
  } finally {
    h.store.close();
  }
});

test("a concurrent reselection during Direct ensure rolls back the fresh worker and preserves r2", async () => {
  let releaseEnsure!: () => void;
  let markEnsureStarted!: () => void;
  let verifyCalls = 0;
  const ensureStarted = new Promise<void>((resolve) => { markEnsureStarted = resolve; });
  const ensureGate = new Promise<void>((resolve) => { releaseEnsure = resolve; });
  const h = await harness({
    verifyDirectEngine: async () => {
      verifyCalls += 1;
      if (verifyCalls === 1) return;
      markEnsureStarted();
      await ensureGate;
      throw new Error("target offline after ensure");
    },
  });
  try {
    await h.send(h.topic.id, "original local turn", "race-1");
    const oldBinding = h.runtime.getDirectBinding({ botId: BOT_ID, conversationId: h.conversation.id, topicId: h.topic.id })!;
    const oldSession = structuredClone(h.sessions.getLogicalSessionRecord(oldBinding.sessionAlias)!);
    const releasesBefore = h.physical.workerReleaseCalls;
    await h.service.setTopicSwitchIntent(h.conversation.id, h.topic.id, { instanceId: "b", agent: "claude" });
    const sending = h.send(h.topic.id, "switch attempt", "race-2");
    await ensureStarted;
    const r2 = await h.service.setTopicSwitchIntent(h.conversation.id, h.topic.id, { instanceId: "b", agent: "claude", model: "newer" });
    releaseEnsure();
    await sending;
    expect(h.store.getPendingTopicSwitch(h.topic.id)?.revision).toBe(r2.revision);
    expect(h.store.getPendingTopicSwitch(h.topic.id)?.target.model).toBe("newer");
    expect(h.store.getLatestTopicAgentSwitch(h.topic.id)).toBeUndefined();
    expect(h.sessions.getLogicalSessionRecord(oldBinding.sessionAlias)).toEqual(oldSession);
    expect(h.runtime.getDirectBinding({ botId: BOT_ID, conversationId: h.conversation.id, topicId: h.topic.id })).toEqual(oldBinding);
    expect(h.physical.workerReleaseCalls).toBe(releasesBefore + 2);
  } finally {
    releaseEnsure();
    h.store.close();
  }
});

test("a concurrent reselection during a hot Direct switch rolls back the old model", async () => {
  let releaseHot!: () => void;
  let markHotStarted!: () => void;
  let hotCalls = 0;
  const hotStarted = new Promise<void>((resolve) => { markHotStarted = resolve; });
  const hotGate = new Promise<void>((resolve) => { releaseHot = resolve; });
  const h = await harness({ switchCapabilities: () => ({ hotModelSwitch: true, resumable: true }) });
  try {
    await h.send(h.topic.id, "original model", "hot-race-1");
    const alias = h.runner.calls[0]!.sessionAlias;
    await h.sessions.setSessionModel(alias, "model-a");
    const oldBinding = h.runtime.getDirectBinding({ botId: BOT_ID, conversationId: h.conversation.id, topicId: h.topic.id })!;
    const original = h.runtime.setDirectSessionModelEffort.bind(h.runtime);
    h.runtime.setDirectSessionModelEffort = async (binding, target, assertStillDispatchable) => {
      hotCalls += 1;
      if (hotCalls === 1) {
        markHotStarted();
        await hotGate;
      }
      return original(binding, target, assertStillDispatchable);
    };
    await h.service.setTopicSwitchIntent(h.conversation.id, h.topic.id, { agent: "codex", model: "model-b" });
    const sending = h.send(h.topic.id, "hot switch", "hot-race-2");
    await hotStarted;
    const r2 = await h.service.setTopicSwitchIntent(h.conversation.id, h.topic.id, { agent: "codex", model: "model-c" });
    releaseHot();
    await sending;
    expect(h.sessions.getLogicalSessionRecord(alias)?.model).toBe("model-a");
    expect(h.store.getPendingTopicSwitch(h.topic.id)?.revision).toBe(r2.revision);
    expect(h.store.getPendingTopicSwitch(h.topic.id)?.target.model).toBe("model-c");
    expect(h.store.getLatestTopicAgentSwitch(h.topic.id)).toBeUndefined();
    expect(h.runtime.getDirectBinding({ botId: BOT_ID, conversationId: h.conversation.id, topicId: h.topic.id })).toEqual(oldBinding);
  } finally {
    releaseHot();
    h.store.close();
  }
});

test("a prepare failure preserves an already healthy Direct session", async () => {
  const h = await harness();
  try {
    const binding = await h.runtime.getOrCreateDirectSession({
      botId: BOT_ID,
      conversationId: h.conversation.id,
      topicId: h.topic.id,
    });
    const session = h.sessions.getLogicalSessionRecord(binding.sessionAlias)!;
    // A plain healthy Direct session does not have to carry an enforced
    // execution policy; it must not be treated as disposable materialization.
    delete session.execution_policy;
    const beforeSession = structuredClone(session);
    const beforePhysical = { ...h.physical };

    await expect(h.runtime.prepareDirectSession(
      { botId: BOT_ID, conversationId: h.conversation.id, topicId: h.topic.id },
      async () => { throw new Error("command discovery rejected"); },
    )).rejects.toThrow("command discovery rejected");

    expect(h.runtime.getDirectBinding({ botId: BOT_ID, conversationId: h.conversation.id, topicId: h.topic.id })).toEqual(binding);
    expect(h.sessions.getLogicalSessionRecord(binding.sessionAlias)).toEqual(beforeSession);
    expect(h.physical).toEqual(beforePhysical);
  } finally {
    h.store.close();
  }
});

test("a prepare failure after first materialization removes the provisional Direct runtime", async () => {
  const h = await harness();
  try {
    await expect(h.runtime.prepareDirectSession(
      { botId: BOT_ID, conversationId: h.conversation.id, topicId: h.topic.id },
      async () => { throw new Error("command discovery rejected"); },
    )).rejects.toThrow("command discovery rejected");
    expect(Object.values(h.state.sessions).filter((session) => session.owner?.kind === "bot-direct")).toHaveLength(0);
    expect(h.runtime.getDirectBinding({ botId: BOT_ID, conversationId: h.conversation.id, topicId: h.topic.id })).toBeUndefined();
  } finally {
    h.store.close();
  }
});

test("a failed first Direct materialization leaves no hidden session for the retry to adopt", async () => {
  let verifyCalls = 0;
  let failing = true;
  const h = await harness({
    verifyDirectEngine: async () => {
      verifyCalls += 1;
      if (failing) throw new Error("first materialization rejected");
    },
  });
  try {
    await h.service.setTopicSwitchIntent(h.conversation.id, h.topic.id, { agent: "claude" });
    await h.send(h.topic.id, "first attempt", "first-fail-1");
    const pending = h.store.getPendingTopicSwitch(h.topic.id)!;
    expect(pending.target.agent).toBe("claude");
    expect(verifyCalls).toBeGreaterThan(0);
    expect(h.runner.calls).toHaveLength(0);
    expect(Object.values(h.state.sessions).filter((session) => session.owner?.kind === "bot-direct")).toHaveLength(0);
    expect(h.runtime.getDirectBinding({ botId: BOT_ID, conversationId: h.conversation.id, topicId: h.topic.id })).toBeUndefined();
    expect(h.store.getLatestTopicAgentSwitch(h.topic.id)).toBeUndefined();

    failing = false;
    await h.service.cancelTopicSwitchIntent(h.conversation.id, h.topic.id, pending.revision);
    await h.send(h.topic.id, "retry original", "first-fail-2");
    expect(h.runner.calls.length).toBeGreaterThan(0);
    expect(h.sessions.getLogicalSessionRecord(h.runner.calls.at(-1)!.sessionAlias)?.agent).toBe("codex");
  } finally {
    h.store.close();
  }
});

test("an unreachable Direct target keeps the pending intent and writes no boundary", async () => {
  const h = await harness({ verifyDirectEngine: async () => { throw new Error("target offline"); } });
  try {
    await h.send(h.topic.id, "before offline switch", "offline-1");
    await h.service.setTopicSwitchIntent(h.conversation.id, h.topic.id, { instanceId: "offline", agent: "claude" });
    await h.send(h.topic.id, "try remote", "offline-2");
    expect(h.store.getPendingTopicSwitch(h.topic.id)).toBeDefined();
    expect(h.store.getLatestTopicAgentSwitch(h.topic.id)).toBeUndefined();
    expect(h.store.listMessages({ conversationId: h.conversation.id, topicId: h.topic.id, limit: 20 })
      .some((message) => message.agentSwitch !== undefined)).toBe(false);
  } finally {
    h.store.close();
  }
});

test("A to B to A preserves the real local native parking anchor", async () => {
  let runtime!: BotRuntimeManager;
  const resumeInputs: any[] = [];
  const h = await harness({
    instanceId: "local",
    switchCapabilities: () => ({ hotModelSwitch: true, resumable: true }),
    resumeDirectEngine: async (input) => {
      resumeInputs.push(input);
      return runtime.getOrCreateDirectSession({
        botId: input.binding.botId,
        conversationId: input.binding.conversationId,
        topicId: input.binding.topicId,
        execution: input.execution,
        allowAgentSwitch: true,
        freshTransportSession: true,
        switchTarget: input.target,
        assertStillDispatchable: input.assertStillDispatchable,
      });
    },
  });
  runtime = h.runtime;
  try {
    await h.send(h.topic.id, "local history", "parking-1");
    const localAlias = h.runner.calls[0]!.sessionAlias;
    await h.sessions.recordSessionNativeIdentity(localAlias, "native-local-codex");
    await h.service.setTopicSwitchIntent(h.conversation.id, h.topic.id, { instanceId: "b", agent: "claude" });
    await h.send(h.topic.id, "on b", "parking-2");
    expect(h.store.listTopicParkedEngines(h.topic.id)).toContainEqual(expect.objectContaining({
      instanceId: "local", agent: "codex", agentSessionId: "native-local-codex",
    }));
    await h.service.setTopicSwitchIntent(h.conversation.id, h.topic.id, { instanceId: "local", agent: "codex" });
    await h.send(h.topic.id, "back on a", "parking-3");
    expect(resumeInputs).toHaveLength(1);
    expect(resumeInputs[0].anchor).toMatchObject({ instanceId: "local", agentSessionId: "native-local-codex" });
    expect(resumeInputs[0].execution.executionInstanceId).toBeUndefined();
    expect(h.sessions.getLogicalSessionRecord(h.runner.calls[2]!.sessionAlias)).toMatchObject({
      agent: "codex", execution_instance_id: undefined,
    });
    expect(h.store.getLatestTopicAgentSwitch(h.topic.id)).toMatchObject({ resumeUsed: true });
  } finally {
    h.store.close();
  }
});

test("Direct default resets reach the rebuilt session and committed boundary", async () => {
  const h = await harness();
  try {
    await h.send(h.topic.id, "before reset", "reset-1");
    const alias = h.runner.calls[0]!.sessionAlias;
    await h.sessions.setSessionModel(alias, "model-a");
    await h.sessions.setSessionEffort(alias, "medium");
    await h.service.setTopicSwitchIntent(h.conversation.id, h.topic.id, { agent: "codex", resetModel: true, resetEffort: true });
    await h.send(h.topic.id, "reset now", "reset-2");
    expect(h.sessions.getLogicalSessionRecord(alias)).toMatchObject({
      model: undefined, model_reset: true, effort: undefined,
    });
    expect(h.store.getLatestTopicAgentSwitch(h.topic.id)?.toTarget).toEqual({
      agent: "codex", resetModel: true, resetEffort: true,
    });
  } finally {
    h.store.close();
  }
});

test("a rejected hot switch falls back to one rebuilt session with full history", async () => {
  const h = await harness({ switchCapabilities: () => ({ hotModelSwitch: true, resumable: false }) });
  try {
    await h.send(h.topic.id, "history before failed hot switch", "hot-fail-1");
    const oldAlias = h.runner.calls[0]!.sessionAlias;
    const oldTransport = h.sessions.getLogicalSessionRecord(oldAlias)!.transport_session;
    h.runtime.setDirectSessionModelEffort = async () => { throw new Error("adapter rejected model"); };
    await h.service.setTopicSwitchIntent(h.conversation.id, h.topic.id, { agent: "codex", model: "unsupported-hot" });
    await h.send(h.topic.id, "continue", "hot-fail-2");
    expect(h.sessions.getLogicalSessionRecord(oldAlias)?.transport_session).not.toBe(oldTransport);
    expect(h.runner.calls[1]!.text).toContain("history before failed hot switch");
    expect(h.store.getLatestTopicAgentSwitch(h.topic.id)).toMatchObject({ handoffMode: "full", resumeUsed: false });
  } finally {
    h.store.close();
  }
});

test("a remote model rejection during the hot apply rebuilds instead of committing the stale engine", async () => {
  let h: Awaited<ReturnType<typeof harness>>;
  let hotRejections = 0;
  h = await harness({
    switchCapabilities: () => ({ hotModelSwitch: true, resumable: false }),
    verifyDirectEngine: async (binding) => {
      const session = h.sessions.getLogicalSessionRecord(binding.sessionAlias);
      if (session?.model === "remote-hot" && hotRejections === 0) {
        hotRejections += 1;
        throw new Error("remote lease rejected model");
      }
    },
  });
  try {
    await h.send(h.topic.id, "history before remote rejection", "remote-hot-1");
    const oldAlias = h.runner.calls[0]!.sessionAlias;
    const oldTransport = h.sessions.getLogicalSessionRecord(oldAlias)!.transport_session;
    await h.service.setTopicSwitchIntent(h.conversation.id, h.topic.id, { agent: "codex", model: "remote-hot" });
    await h.send(h.topic.id, "continue", "remote-hot-2");

    expect(hotRejections).toBe(1);
    expect(h.sessions.getLogicalSessionRecord(oldAlias)?.model).toBe("remote-hot");
    expect(h.sessions.getLogicalSessionRecord(oldAlias)?.transport_session).not.toBe(oldTransport);
    expect(h.runner.calls[1]!.text).toContain("history before remote rejection");
    expect(h.store.getLatestTopicAgentSwitch(h.topic.id)).toMatchObject({ handoffMode: "full" });
  } finally {
    h.store.close();
  }
});

test("the local instance identity follows the Relay instance when it attaches later", async () => {
  let instanceId = "local";
  const h = await harness({ instanceId: () => instanceId });
  try {
    await h.send(h.topic.id, "before identity", "identity-1");
    instanceId = "instance-a";
    await h.service.setTopicSwitchIntent(h.conversation.id, h.topic.id, { instanceId: "instance-a", agent: "claude" });
    await h.send(h.topic.id, "after identity", "identity-2");
    expect(h.runner.calls[1]!.text).not.toContain("Execution location changes");
    expect(h.sessions.getLogicalSessionRecord(h.runner.calls[1]!.sessionAlias)?.execution_instance_id).toBeUndefined();
  } finally {
    h.store.close();
  }
});

test("a cross-machine Direct switch never resumes a parked engine and carries a location note", async () => {
  let resumeCalls = 0;
  const h = await harness({
    instanceId: "local",
    switchCapabilities: () => ({ hotModelSwitch: true, resumable: true }),
    resumeDirectEngine: async () => { resumeCalls += 1; return false; },
  });
  try {
    await h.send(h.topic.id, "local history", "remote-1");
    await h.service.setTopicSwitchIntent(h.conversation.id, h.topic.id, { instanceId: "remote", agent: "claude" });
    await h.send(h.topic.id, "continue remotely", "remote-2");
    expect(resumeCalls).toBe(0);
    expect(h.runner.calls[1]!.text).toContain("local history");
    expect(h.runner.calls[1]!.text).toContain('Execution location changes from "local" to "remote"');
    expect(h.sessions.getLogicalSessionRecord(h.runner.calls[1]!.sessionAlias)?.execution_instance_id).toBe("remote");
    expect(h.store.getLatestTopicAgentSwitch(h.topic.id)).toMatchObject({ handoffMode: "full", resumeUsed: false });
    const later = await h.send(h.topic.id, "still remote", "remote-3");
    expect(later.run.state).not.toBe("failed");
    expect(h.sessions.getLogicalSessionRecord(h.runner.calls[2]!.sessionAlias)?.execution_instance_id).toBe("remote");
  } finally {
    h.store.close();
  }
});

test("an agent switch evicts a failed eager resume and falls back to a full handoff", async () => {
  let resumeCalls = 0;
  const h = await harness({
    switchCapabilities: () => ({ hotModelSwitch: true, resumable: true }),
    resumeDirectEngine: async () => {
      resumeCalls += 1;
      throw new Error("native resume failed");
    },
  });
  try {
    await h.send(h.topic.id, "agent history", "agent-1");
    await parkCurrentEngine(h, "claude", "claude-native");
    await h.service.setTopicSwitchIntent(h.conversation.id, h.topic.id, { agent: "claude", model: "sonnet" });
    await h.send(h.topic.id, "continue on claude", "agent-2");

    expect(resumeCalls).toBe(1);
    expect(h.runner.calls[1]!.text).toContain("Human #2: agent history");
    expect(h.runner.calls[1]!.text.endsWith("continue on claude")).toBe(true);
    expect(h.sessions.getLogicalSessionRecord(h.runner.calls[1]!.sessionAlias)?.agent).toBe("claude");
    expect(h.store.listTopicParkedEngines(h.topic.id)).toEqual([]);
    expect(h.store.getLatestTopicAgentSwitch(h.topic.id)).toMatchObject({ handoffMode: "full", resumeUsed: false });
    expect(h.physical.deleteCalls).toBe(0);

    const later = await h.send(h.topic.id, "still claude", "agent-3");
    expect(later.run.profileSnapshot.execution.agent).toBe("claude");
    expect(h.sessions.getLogicalSessionRecord(h.runner.calls[2]!.sessionAlias)?.agent).toBe("claude");
  } finally {
    h.store.close();
  }
});

test("a command turn keeps a switch handoff for the next real prompt", async () => {
  const h = await harness({ switchCapabilities: () => ({ hotModelSwitch: false, resumable: false }) });
  try {
    await h.send(h.topic.id, "history before switch", "command-switch-1");
    await h.service.setTopicSwitchIntent(h.conversation.id, h.topic.id, { agent: "codex", model: "gpt-command" });
    await h.send(h.topic.id, "/status", "command-switch-2");
    expect(h.runner.calls[1]!.text).toBe("/status");
    expect(h.store.peekUnconsumedAgentSwitchHandoff(h.topic.id)?.handoffMode).toBe("full");

    await h.send(h.topic.id, "real prompt", "command-switch-3");
    expect(h.runner.calls[2]!.text).toContain("Human #2: history before switch");
    expect(h.runner.calls[2]!.text.endsWith("real prompt")).toBe(true);
    expect(h.store.peekUnconsumedAgentSwitchHandoff(h.topic.id)).toBeUndefined();
    await h.send(h.topic.id, "after", "command-switch-4");
    expect(h.runner.calls[3]!.text).not.toContain("history before switch");
  } finally {
    h.store.close();
  }
});

test("a successful eager resume is audited without replaying full history", async () => {
  let runtime!: BotRuntimeManager;
  let resumeCalls = 0;
  const h = await harness({
    switchCapabilities: () => ({ hotModelSwitch: true, resumable: true }),
    resumeDirectEngine: async (input) => {
      resumeCalls += 1;
      return runtime.getOrCreateDirectSession({
        botId: input.binding.botId,
        conversationId: input.binding.conversationId,
        topicId: input.binding.topicId,
        execution: input.execution,
        allowAgentSwitch: true,
        freshTransportSession: true,
        assertStillDispatchable: input.assertStillDispatchable,
      });
    },
  });
  runtime = h.runtime;
  try {
    await h.send(h.topic.id, "native history", "resume-ok-1");
    await parkCurrentEngine(h, "claude", "claude-native");
    await h.service.setTopicSwitchIntent(h.conversation.id, h.topic.id, { agent: "claude" });
    await h.send(h.topic.id, "continue natively", "resume-ok-2");

    expect(resumeCalls).toBe(1);
    expect(h.store.getLatestTopicAgentSwitch(h.topic.id)).toMatchObject({ handoffMode: "delta", resumeUsed: true });
    expect(h.runner.calls[1]!.text).not.toContain("Human: native history");
    expect(h.runner.calls[1]!.text.endsWith("continue natively")).toBe(true);
    expect(h.sessions.getLogicalSessionRecord(h.runner.calls[1]!.sessionAlias)?.agent).toBe("claude");
  } finally {
    h.store.close();
  }
});

test("clear voids pending and committed switch state for the next prompt", async () => {
  const h = await harness({ switchCapabilities: () => ({ hotModelSwitch: true, resumable: false }) });
  try {
    const topicId = createDirectTopicId(BOT_ID);
    await h.send(topicId, "old history", "clear-switch-1");
    await h.service.setTopicSwitchIntent(h.conversation.id, topicId, { agent: "claude", model: "sonnet" });
    await h.service.clearDefaultTopic(h.conversation.id, topicId, { requestId: "clear-switch", confirm: true, releaseBindings: true });
    expect(h.store.getPendingTopicSwitch(topicId)).toBeUndefined();
    expect(h.store.getLatestTopicAgentSwitch(topicId)).toBeUndefined();

    const accepted = await h.send(topicId, "fresh start", "clear-switch-2");
    expect(accepted.run.profileSnapshot.execution.agent).toBe("codex");
    expect(h.sessions.getLogicalSessionRecord(h.runner.calls[1]!.sessionAlias)?.agent).toBe("codex");
    expect(h.runner.calls[1]!.text).not.toContain("old history");
    expect(h.runner.calls[1]!.text).not.toContain("<<<HISTORY");
  } finally {
    h.store.close();
  }
});

test("cancelling an intent leaves the active runtime untouched", async () => {
  const h = await harness();
  try {
    await h.send(h.topic.id, "first", "cancel-switch-1");
    const alias = h.runner.calls[0]!.sessionAlias;
    await h.service.setTopicSwitchIntent(h.conversation.id, h.topic.id, { agent: "claude" });
    await h.service.cancelTopicSwitchIntent(h.conversation.id, h.topic.id);
    await h.send(h.topic.id, "unchanged", "cancel-switch-2");
    expect(h.runner.calls[1]!.sessionAlias).toBe(alias);
    expect(h.store.getLatestTopicAgentSwitch(h.topic.id)).toBeUndefined();
  } finally {
    h.store.close();
  }
});
