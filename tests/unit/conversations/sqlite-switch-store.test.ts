import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { snapshotBotProfile } from "../../../src/bots/bot-types";
import { SqliteConversationStore } from "../../../src/conversations/sqlite-conversation-store";
import { createSqlDriver } from "../../../src/conversations/sql-driver";
import { createDirectConversationId, createDirectTopicId } from "../../../src/domain/ids";
import { ConversationError } from "../../../src/conversations/conversation-error";
import { projectConversationTimeline } from "../../../src/conversations/conversation-timeline";
import { parkedEngineKeyOf } from "../../../src/handoff/parked-engines";

const NOW = "2026-12-01T00:00:00.000Z";
const BOT = "bot_reviewer";
const CONV = createDirectConversationId(BOT);
const TOPIC = createDirectTopicId(BOT);

function snapshot() {
  return snapshotBotProfile({ id: BOT, name: "Reviewer", agent: "codex", workspace: "backend", enabled: true, profileRevision: 1, createdAt: NOW, updatedAt: NOW }, NOW);
}

function tempDb(): string {
  return join(mkdtempSync(join(tmpdir(), "xacpx-switch-store-")), "conversation.sqlite");
}

async function acceptedStore(path = ":memory:") {
  const store = await SqliteConversationStore.open(path);
  const accepted = store.acceptRequest({ conversationId: CONV, topicId: TOPIC, requestId: "req-1", botId: BOT, content: "start", profileSnapshot: snapshot(), now: NOW });
  return { store, accepted };
}

const from = { instanceId: "a", agent: "codex", model: "gpt-5" };
const to = { instanceId: "a", agent: "claude", model: "sonnet" };

describe("topic switch persistence", () => {
  test("legacy schema upgrades without losing history and new tables are usable", async () => {
    const path = tempDb();
    const { store, accepted } = await acceptedStore(path);
    store.close();
    const db = await createSqlDriver(path);
    db.exec("DROP TABLE topic_pending_switches; DROP TABLE topic_agent_switches; DROP TABLE topic_parked_engines; ALTER TABLE messages DROP COLUMN agent_switch_json;");
    db.close();
    const migrated = await SqliteConversationStore.open(path);
    try {
      expect(migrated.listMessages({ conversationId: CONV, topicId: TOPIC, limit: 10 })[0]!.id).toBe(accepted.message.id);
      const pending = migrated.setPendingTopicSwitch({ topicId: TOPIC, target: to });
      expect(pending.revision).toBe(1);
      expect(migrated.getPendingTopicSwitch(TOPIC)?.target).toEqual(to);
    } finally {
      migrated.close();
      rmSync(dirname(path), { recursive: true, force: true });
    }
  });

  test("explicit default-reset flags survive pending and committed switch reloads", async () => {
    const path = tempDb();
    const { store } = await acceptedStore(path);
    const target = { agent: "codex", resetModel: true, resetEffort: true } as const;
    store.setPendingTopicSwitch({ topicId: TOPIC, target });
    store.close();
    const reopened = await SqliteConversationStore.open(path);
    try {
      const pending = reopened.getPendingTopicSwitch(TOPIC)!;
      expect(pending.target).toEqual(target);
      reopened.recordAgentSwitchCommit({ switchId: "switch-reset", topicId: TOPIC, fromTarget: from, toTarget: target, handoffText: "H", handoffMode: "full", expectedRevision: pending.revision, now: NOW });
      reopened.close();
      const reloaded = await SqliteConversationStore.open(path);
      try {
        expect(reloaded.getLatestTopicAgentSwitch(TOPIC)?.toTarget).toEqual(target);
      } finally { reloaded.close(); }
    } finally {
      reopened.close();
      rmSync(dirname(path), { recursive: true, force: true });
    }
  });

  test("pending reselection is monotonic and send-boundary CAS rejects stale revisions", async () => {
    const { store } = await acceptedStore();
    try {
      const first = store.setPendingTopicSwitch({ topicId: TOPIC, target: { agent: "codex", model: "a" } });
      const second = store.setPendingTopicSwitch({ topicId: TOPIC, target: { agent: "codex", model: "b" } });
      expect([first.revision, second.revision]).toEqual([1, 2]);
      expect(store.commitPendingTopicSwitchCas(TOPIC, 2).target.model).toBe("b");
      expect(() => store.commitPendingTopicSwitchCas(TOPIC, 1)).toThrow(ConversationError);
      expect(store.getPendingTopicSwitch(TOPIC)?.revision).toBe(2);
    } finally { store.close(); }
  });

  test("a cancelled revision is never reused by the next selection", async () => {
    const { store } = await acceptedStore();
    try {
      const first = store.setPendingTopicSwitch({ topicId: TOPIC, target: { agent: "codex", model: "a" } });
      expect(first.revision).toBe(1);
      store.clearPendingTopicSwitch(TOPIC);
      const second = store.setPendingTopicSwitch({ topicId: TOPIC, target: { agent: "codex", model: "b" } });
      expect(second.revision).toBe(2);
      expect(() => store.commitPendingTopicSwitchCas(TOPIC, first.revision)).toThrow(ConversationError);
      expect(store.commitPendingTopicSwitchCas(TOPIC, second.revision).target.model).toBe("b");
    } finally { store.close(); }
  });

  test("commit atomically writes audit + system boundary, clears pending, and is idempotent", async () => {
    const { store, accepted } = await acceptedStore();
    try {
      const pending = store.setPendingTopicSwitch({ topicId: TOPIC, target: to });
      const before = store.listMessages({ conversationId: CONV, topicId: TOPIC, limit: 10 }).length;
      expect(() => store.recordAgentSwitchCommit({ switchId: "stale", topicId: TOPIC, fromTarget: from, toTarget: to, handoffText: "H", handoffMode: "full", expectedRevision: 99 })).toThrow(ConversationError);
      expect(store.listMessages({ conversationId: CONV, topicId: TOPIC, limit: 10 })).toHaveLength(before);
      expect(store.getPendingTopicSwitch(TOPIC)?.revision).toBe(pending.revision);

      const input = { switchId: "switch-1", topicId: TOPIC, fromTarget: from, toTarget: to, handoffText: "<<<HISTORY\nH\n>>>END HISTORY", handoffMode: "full" as const, expectedRevision: pending.revision, now: NOW };
      const message = store.recordAgentSwitchCommit(input);
      expect(message.role).toBe("system");
      expect(message.agentSwitch).toMatchObject({ switchId: "switch-1", fromTarget: from, toTarget: to, handoffMode: "full", clearEpoch: 1 });
      expect(store.getPendingTopicSwitch(TOPIC)).toBeUndefined();
      expect(store.getLatestTopicAgentSwitch(TOPIC)?.switchId).toBe("switch-1");
      store.markAgentSwitchResumeUsed("switch-1");
      store.updateAgentSwitchHandoff("switch-1", "UPDATED", "delta");
      expect(store.getLatestTopicAgentSwitch(TOPIC)).toMatchObject({ resumeUsed: true, handoffText: "UPDATED", handoffMode: "delta" });
      expect(store.getMessage(message.id)?.agentSwitch).toMatchObject({ resumeUsed: true, handoffMode: "delta" });
      expect(store.recordAgentSwitchCommit(input).id).toBe(message.id);
      expect(store.listMessages({ conversationId: CONV, topicId: TOPIC, limit: 10 })).toHaveLength(before + 1);
      expect(accepted.message.id).toBeTruthy();
    } finally { store.close(); }
  });

  test("peek and consumption are idempotent; an unconsumed handoff survives command turns", async () => {
    const { store, accepted } = await acceptedStore();
    try {
      const pending = store.setPendingTopicSwitch({ topicId: TOPIC, target: to });
      const message = store.recordAgentSwitchCommit({ switchId: "switch-2", topicId: TOPIC, fromTarget: from, toTarget: to, handoffText: "HANDOFF", handoffMode: "delta", expectedRevision: pending.revision, now: NOW });
      expect(store.peekUnconsumedAgentSwitchHandoff(TOPIC)?.handoffText).toBe("HANDOFF");
      const registry = store.rebuildPendingSwitchHandoffs(TOPIC);
      expect(registry.peek(TOPIC, 1)?.text).toBe("HANDOFF");
      store.markAgentSwitchConsumed("switch-2", NOW);
      store.markAgentSwitchConsumed("switch-2", "2026-12-02T00:00:00.000Z");
      expect(store.peekUnconsumedAgentSwitchHandoff(TOPIC)).toBeUndefined();
      expect(store.rebuildPendingSwitchHandoffs(TOPIC).peek(TOPIC, 1)).toBeUndefined();

      const p2 = store.setPendingTopicSwitch({ topicId: TOPIC, target: { agent: "codex" } });
      store.recordAgentSwitchCommit({ switchId: "switch-3", topicId: TOPIC, fromTarget: to, toTarget: { agent: "codex" }, handoffText: "NEW", handoffMode: "full", expectedRevision: p2.revision, now: NOW });
      expect(store.rebuildPendingSwitchHandoffs(TOPIC).peek(TOPIC, 1)?.text).toBe("NEW");
      store.cancelRun(accepted.run.id, NOW);
      store.acceptRequest({ conversationId: CONV, topicId: TOPIC, requestId: "req-2", botId: BOT, content: "new user", profileSnapshot: snapshot(), now: NOW });
      expect(store.peekUnconsumedAgentSwitchHandoff(TOPIC)?.switchId).toBe("switch-3");
      expect(store.rebuildPendingSwitchHandoffs(TOPIC).peek(TOPIC, 1)?.text).toBe("NEW");
      store.markAgentSwitchConsumed("switch-3", NOW);
      expect(store.rebuildPendingSwitchHandoffs(TOPIC).peek(TOPIC, 1)).toBeUndefined();
      expect(message.agentSwitch?.switchId).toBe("switch-2");
    } finally { store.close(); }
  });

  test("clear advances epoch and invalidates pending handoff, boundary, and parked engines", async () => {
    const { store } = await acceptedStore();
    try {
      const pending = store.setPendingTopicSwitch({ topicId: TOPIC, target: to });
      store.recordAgentSwitchCommit({ switchId: "switch-clear", topicId: TOPIC, fromTarget: from, toTarget: to, handoffText: "OLD", handoffMode: "full", expectedRevision: pending.revision, now: NOW });
      store.setPendingTopicSwitch({ topicId: TOPIC, target: { agent: "codex", model: "next" } });
      const anchor = { instanceId: "a", agent: "codex", agentLaunchKey: "codex --v1", cwd: "/tmp/ws", agentSessionId: "sess-1", anchorSeq: 1, parkedAt: NOW };
      const key = parkedEngineKeyOf(anchor);
      store.parkTopicEngine({ topicId: TOPIC, anchor });
      expect(store.getTopicParkedEngine(TOPIC, key)?.agentSessionId).toBe("sess-1");
      const receipt = store.retireTopicContext({ conversationId: CONV, topicId: TOPIC, requestId: "clear-1", releaseBindings: false, now: NOW });
      expect(receipt.contextGeneration).toBe(2);
      expect(store.topicContextGeneration(TOPIC)).toBe(2);
      expect(store.getPendingTopicSwitch(TOPIC)).toBeUndefined();
      expect(store.peekUnconsumedAgentSwitchHandoff(TOPIC)).toBeUndefined();
      expect(store.getTopicParkedEngine(TOPIC, key)).toBeUndefined();
      expect(store.listTopicParkedEngines(TOPIC)).toEqual([]);
      expect(store.rebuildPendingSwitchHandoffs(TOPIC).peek(TOPIC, 2)).toBeUndefined();
      expect(store.retireTopicContext({ conversationId: CONV, topicId: TOPIC, requestId: "clear-1", releaseBindings: false, now: NOW }).reused).toBe(true);
      expect(store.topicContextGeneration(TOPIC)).toBe(2);
    } finally { store.close(); }
  });

  test("timeline projects switch as structured system metadata without claiming Bot turns", async () => {
    const { store, accepted } = await acceptedStore();
    try {
      const pending = store.setPendingTopicSwitch({ topicId: TOPIC, target: to });
      const boundary = store.recordAgentSwitchCommit({ switchId: "switch-timeline", topicId: TOPIC, fromTarget: from, toTarget: to, handoffText: "H", handoffMode: "full", expectedRevision: pending.revision, now: NOW });
      const botMessage = { ...accepted.message, id: "bot-message", role: "bot" as const, senderBotId: BOT, memberTurnId: accepted.memberTurn!.id, runId: accepted.run.id, seq: boundary.seq + 1, content: "bot reply" };
      const timeline = projectConversationTimeline({
        conversationId: CONV, topicId: TOPIC,
        messages: [accepted.message, boundary, botMessage], runs: [accepted.run], memberTurns: [accepted.memberTurn!],
        hasMoreBefore: false, hasMoreAfter: false,
      });
      const switchEntry = timeline.entries.find((entry) => entry.kind === "message" && entry.message.agentSwitch)!;
      expect(switchEntry.kind).toBe("message");
      if (switchEntry.kind === "message") {
        expect(switchEntry.message.agentSwitch?.switchId).toBe("switch-timeline");
        expect(switchEntry.memberTurnId).toBeUndefined();
        expect(switchEntry.ownership).toBeUndefined();
      }
      const botEntry = timeline.entries.find((entry) => entry.kind === "message" && entry.message.id === "bot-message")!;
      expect(botEntry).toMatchObject({ ownership: "exact", memberTurnId: accepted.memberTurn!.id });
    } finally { store.close(); }
  });

  test("parked engines persist across reopen and evict on resume failure", async () => {
    const path = tempDb();
    const { store } = await acceptedStore(path);
    const anchor = { instanceId: "a", agent: "codex", agentLaunchKey: "codex --v1", cwd: "/tmp/ws", agentSessionId: "sess-persist", anchorSeq: 9, parkedAt: NOW };
    const key = parkedEngineKeyOf(anchor);
    store.parkTopicEngine({ topicId: TOPIC, anchor });
    store.close();
    const reopened = await SqliteConversationStore.open(path);
    try {
      expect(reopened.getTopicParkedEngine(TOPIC, key)?.agentSessionId).toBe("sess-persist");
      expect(reopened.evictTopicParkedEngine(TOPIC, key)).toBe(true);
      expect(reopened.evictTopicParkedEngine(TOPIC, key)).toBe(false);
    } finally {
      reopened.close();
      rmSync(dirname(path), { recursive: true, force: true });
    }
  });
});
