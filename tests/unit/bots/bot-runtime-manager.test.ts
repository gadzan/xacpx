import { expect, test } from "bun:test";

import { BotError } from "../../../src/bots/bot-error";
import { BotRuntimeManager } from "../../../src/bots/bot-runtime-manager";
import { BotService } from "../../../src/bots/bot-service";
import type { BotProfile } from "../../../src/bots/bot-types";
import { sessionMatchesExecution } from "../../../src/bots/bot-types";
import type { AppConfig } from "../../../src/config/types";
import type { ConversationTopic } from "../../../src/conversations/conversation-types";
import { planDirectConversation, presentDefaultDirectTopic } from "../../../src/conversations/direct-conversation";
import { createDirectBindingId, createDirectConversationId, createDirectTopicId, createScopedDirectBindingId } from "../../../src/domain/ids";
import { AsyncMutex } from "../../../src/orchestration/async-mutex";
import { SessionService } from "../../../src/sessions/session-service";
import { parseState, type StateStore } from "../../../src/state/state-store";
import { createBotDirectOwner, createEmptyState, type AppState } from "../../../src/state/types";

const NOW = "2026-09-15T10:00:00.000Z";
const BOT_ID = "bot_reviewer";

function defaultBindingId(botId = BOT_ID): string {
  return createScopedDirectBindingId(
    createDirectConversationId(botId),
    createDirectTopicId(botId),
    botId,
  );
}

function extraBindingId(topicId: string, botId = BOT_ID): string {
  return createScopedDirectBindingId(createDirectConversationId(botId), topicId, botId);
}

class MemoryStateStore implements Pick<StateStore, "save" | "saveNow"> {
  public saved: AppState[] = [];
  async save(state: AppState): Promise<void> {
    this.saved.push(structuredClone(state));
  }
  async saveNow(state: AppState): Promise<void> {
    this.saved.push(structuredClone(state));
  }
}

class CrashBeforeBindingStore extends MemoryStateStore {
  failBindingPublish = false;
  override async saveNow(state: AppState): Promise<void> {
    if (this.failBindingPublish && Object.keys(state.bot_runtime_bindings).length > 0) {
      throw new Error("simulated crash before binding publish");
    }
    await super.saveNow(state);
  }
}

function createConfig(): AppConfig {
  return {
    transport: { type: "acpx-bridge", permissionMode: "approve-all", nonInteractivePermissions: "deny" },
    logging: { level: "info", maxSizeBytes: 1024, maxFiles: 2, retentionDays: 1, perf: { enabled: false } },
    channel: { type: "weixin", replyMode: "stream" },
    channels: [{ id: "weixin", type: "weixin", enabled: true }],
    plugins: [],
    agents: { codex: { driver: "codex" }, claude: { driver: "claude" } },
    workspaces: { backend: { cwd: "/tmp/backend" }, frontend: { cwd: "/tmp/frontend" } },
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

function createHarness(
  store: MemoryStateStore = new MemoryStateStore(),
  state: AppState = createEmptyState(),
  options: {
    stateMutex?: AsyncMutex;
    afterDirectSnapshot?: (bot: BotProfile) => Promise<void>;
    beforeLifecycleMutation?: (input: { botId: string; op: "update" | "delete" }) => Promise<void>;
    releaseOwnedSession?: (alias: string) => Promise<void>;
  } = {},
) {
  const config = createConfig();
  const stateMutex = options.stateMutex ?? new AsyncMutex();
  const sessions = new SessionService(config, store, state, { now: () => Date.parse(NOW), stateMutex });
  let botSeq = 0;
  const bots = new BotService(config, state, store, {
    now: () => new Date(NOW),
    createId: () => (botSeq += 1) === 1 ? BOT_ID : `bot_${botSeq}`,
    stateMutex,
    beforeLifecycleMutation: options.beforeLifecycleMutation,
  });
  const runtime = new BotRuntimeManager(bots, sessions, state, store, {
    now: () => new Date(NOW),
    stateMutex,
    afterDirectSnapshot: options.afterDirectSnapshot,
    releaseOwnedSession: options.releaseOwnedSession ?? (async (alias) => {
      await sessions.removeSession(alias);
    }),
  });
  return { state, store, sessions, bots, runtime, stateMutex };
}

function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

function ownedSessions(state: AppState) {
  return Object.values(state.sessions).filter((session) => session.owner?.kind === "bot-direct");
}

function insertExtraDirectTopic(state: AppState, botId: string, topicId = "topic_manual_second"): string {
  const extra: ConversationTopic = {
    id: topicId,
    conversationId: createDirectConversationId(botId),
    title: "Second",
    status: "active",
    createdAt: NOW,
    updatedAt: NOW,
  };
  state.conversation_topics[topicId] = extra;
  return topicId;
}

test("planDirectConversation does not write live AppState", () => {
  const state = createEmptyState();
  const planned = planDirectConversation(state, { botId: BOT_ID, title: "Reviewer", createdAt: NOW });
  expect(state.conversations).toEqual({});
  expect(state.conversation_topics).toEqual({});
  expect(planned.conversation.id).toBe(createDirectConversationId(BOT_ID));
  expect(planned.topic.id).toBe(createDirectTopicId(BOT_ID));
});

test("planDirectConversation default topic timestamps ignore Bot rename", () => {
  const state = createEmptyState();
  const renamedAt = "2026-09-16T13:00:00.000Z";
  const planned = planDirectConversation(state, {
    botId: BOT_ID,
    title: "Senior",
    createdAt: NOW,
    updatedAt: renamedAt,
  });
  expect(planned.conversation.updatedAt).toBe(renamedAt);
  expect(planned.topic.createdAt).toBe(NOW);
  expect(planned.topic.updatedAt).toBe(NOW);
});

test("presentDefaultDirectTopic overlays PR3 materialize-now updatedAt onto Bot createdAt", () => {
  const presented = presentDefaultDirectTopic(
    {
      id: createDirectTopicId(BOT_ID),
      conversationId: createDirectConversationId(BOT_ID),
      title: "Default",
      status: "active",
      createdAt: "2026-09-16T12:05:00.000Z",
      updatedAt: "2026-09-16T12:05:00.000Z",
    },
    { id: BOT_ID, createdAt: NOW },
  );
  expect(presented.createdAt).toBe(NOW);
  expect(presented.updatedAt).toBe(NOW);
});

test("getOrCreateDirectSession creates a Bot-owned session distinct from ordinary sessions", async () => {
  const { bots, runtime, sessions, state } = createHarness();
  await sessions.createSession("api-fix", "codex", "backend");
  await bots.createBot({ name: "Reviewer", agent: "codex", workspace: "backend" });

  const binding = await runtime.getOrCreateDirectSession({ botId: BOT_ID });
  expect(binding.scope).toBe("bot-direct");
  expect(binding.botId).toBe(BOT_ID);
  expect(binding.conversationId).toBe(createDirectConversationId(BOT_ID));
  expect(binding.id).toBe(defaultBindingId());
  expect(binding.id).not.toBe(BOT_ID);

  const owned = sessions.getLogicalSessionRecord(binding.sessionAlias);
  const ordinary = sessions.getLogicalSessionRecord("api-fix");
  expect(owned?.owner).toEqual(createBotDirectOwner({
    bindingId: defaultBindingId(),
    botId: BOT_ID,
    conversationId: createDirectConversationId(BOT_ID),
    topicId: createDirectTopicId(BOT_ID),
  }));
  expect(ordinary?.owner).toBeUndefined();
  expect(owned?.logical_session_id).not.toBe(ordinary?.logical_session_id);
  expect(state.conversations[binding.conversationId]?.kind).toBe("bot");
});

test("Direct Bot sessions persist and rebuild their remote execution target", async () => {
  const { bots, runtime, sessions } = createHarness();
  await bots.createBot({ name: "Reviewer", agent: "codex", workspace: "backend", executionInstanceId: "instance-b" });
  const first = await runtime.getOrCreateDirectSession({ botId: BOT_ID });
  const firstSession = sessions.getLogicalSessionRecord(first.sessionAlias)!;
  expect(firstSession.execution_instance_id).toBe("instance-b");

  const second = await runtime.getOrCreateDirectSession({
    botId: BOT_ID,
    execution: { agent: "codex", workspace: "backend", executionInstanceId: "instance-c" },
    allowAgentSwitch: true,
  });
  const secondSession = sessions.getLogicalSessionRecord(second.sessionAlias)!;
  expect(secondSession.execution_instance_id).toBe("instance-c");
  expect(secondSession.transport_session).not.toBe(firstSession.transport_session);
  expect(sessionMatchesExecution(secondSession, { agent: "codex", workspace: "backend", executionInstanceId: "instance-c" })).toBe(true);
});

test("getOrCreateDirectSession reuses the binding across Bot rename", async () => {
  const { bots, runtime } = createHarness();
  await bots.createBot({ name: "Reviewer", agent: "codex", workspace: "backend" });
  const first = await runtime.getOrCreateDirectSession({ botId: BOT_ID });
  await bots.updateBot(BOT_ID, { name: "Critic" });
  const second = await runtime.getOrCreateDirectSession({ botId: BOT_ID });
  expect(second.id).toBe(first.id);
  expect(second.logicalSessionId).toBe(first.logicalSessionId);
  expect(second.sessionAlias).toBe(first.sessionAlias);
});

test("stale bindings are repaired by creating a new owned session", async () => {
  const { bots, runtime, state } = createHarness();
  await bots.createBot({ name: "Reviewer", agent: "codex", workspace: "backend" });
  const first = await runtime.getOrCreateDirectSession({ botId: BOT_ID });
  delete state.sessions[first.sessionAlias];
  const repaired = await runtime.getOrCreateDirectSession({ botId: BOT_ID });
  expect(repaired.id).toBe(first.id);
  expect(repaired.logicalSessionId).not.toBe(first.logicalSessionId);
  expect(state.sessions[repaired.sessionAlias]?.owner?.bindingId).toBe(first.id);
  expect(ownedSessions(state)).toHaveLength(1);
});

test("concurrent getOrCreateDirectSession keeps one binding and one owned session", async () => {
  const { bots, runtime, state } = createHarness();
  await bots.createBot({ name: "Reviewer", agent: "codex", workspace: "backend" });
  const [first, second] = await Promise.all([
    runtime.getOrCreateDirectSession({ botId: BOT_ID }),
    runtime.getOrCreateDirectSession({ botId: BOT_ID }),
  ]);
  expect(first.id).toBe(second.id);
  expect(first.logicalSessionId).toBe(second.logicalSessionId);
  expect(Object.values(state.bot_runtime_bindings)).toHaveLength(1);
  expect(ownedSessions(state)).toHaveLength(1);
});

test("a later same-scope caller runs its own fence instead of joining the first authorization", async () => {
  const paused = deferred();
  const resume = deferred();
  const fences: string[] = [];
  const { bots, runtime, state } = createHarness(new MemoryStateStore(), createEmptyState(), {
    afterDirectSnapshot: async () => {
      if (fences.length === 1) {
        paused.resolve();
        await resume.promise;
      }
    },
  });
  await bots.createBot({ name: "Reviewer", agent: "codex", workspace: "backend" });
  const first = runtime.getOrCreateDirectSession({
    botId: BOT_ID,
    assertStillDispatchable: () => {
      fences.push("a");
    },
  });
  await paused.promise;
  let secondSettled = false;
  const second = runtime.getOrCreateDirectSession({
    botId: BOT_ID,
    assertStillDispatchable: () => {
      fences.push("b");
    },
  }).then((binding) => {
    secondSettled = true;
    return binding;
  });
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(secondSettled).toBe(false);
  expect(fences).toEqual(["a"]);
  resume.resolve();
  const [firstBinding, secondBinding] = await Promise.all([first, second]);
  expect(fences).toEqual(["a", "b"]);
  expect(firstBinding.id).toBe(secondBinding.id);
  expect(firstBinding.logicalSessionId).toBe(secondBinding.logicalSessionId);
  expect(Object.values(state.bot_runtime_bindings)).toHaveLength(1);
  expect(ownedSessions(state)).toHaveLength(1);
});

test("a crash after session create repairs the missing binding without orphaning the session", async () => {
  const store = new CrashBeforeBindingStore();
  const first = createHarness(store);
  await first.bots.createBot({ name: "Reviewer", agent: "codex", workspace: "backend" });
  store.failBindingPublish = true;
  await expect(first.runtime.getOrCreateDirectSession({ botId: BOT_ID })).rejects.toThrow("simulated crash");
  expect(first.state.bot_runtime_bindings).toEqual({});
  expect(first.state.conversations).toEqual({});
  expect(ownedSessions(first.state)).toHaveLength(1);

  const durable = store.saved.at(-1);
  expect(durable).toBeDefined();
  const reloaded = parseState(JSON.parse(JSON.stringify(durable)) as Record<string, unknown>, "state.json");
  expect(reloaded.bot_runtime_bindings).toEqual({});
  expect(ownedSessions(reloaded)).toHaveLength(1);

  const recovered = createHarness(new MemoryStateStore(), reloaded);
  const binding = await recovered.runtime.getOrCreateDirectSession({ botId: BOT_ID });
  expect(binding.id).toBe(defaultBindingId());
  expect(ownedSessions(reloaded)).toHaveLength(1);
  expect(Object.values(reloaded.bot_runtime_bindings)).toHaveLength(1);
  expect(reloaded.conversations[binding.conversationId]?.kind).toBe("bot");
});

test("scoped session without a binding still fail-closes deleteBot and repairs the same session", async () => {
  const store = new CrashBeforeBindingStore();
  const first = createHarness(store);
  await first.bots.createBot({ name: "Reviewer", agent: "codex", workspace: "backend" });
  store.failBindingPublish = true;
  await expect(first.runtime.getOrCreateDirectSession({ botId: BOT_ID })).rejects.toThrow("simulated crash");
  expect(first.state.bot_runtime_bindings).toEqual({});
  const durable = store.saved.at(-1);
  const reloaded = parseState(JSON.parse(JSON.stringify(durable)) as Record<string, unknown>, "state.json");
  const recovered = createHarness(new MemoryStateStore(), reloaded);
  await expect(recovered.bots.deleteBot(BOT_ID)).rejects.toMatchObject({ code: "bot_in_use" });
  const alias = ownedSessions(reloaded)[0]?.alias;
  const logicalId = ownedSessions(reloaded)[0]?.logical_session_id;
  const binding = await recovered.runtime.getOrCreateDirectSession({ botId: BOT_ID });
  expect(binding.sessionAlias).toBe(alias);
  expect(binding.logicalSessionId).toBe(logicalId);
  expect(ownedSessions(reloaded)).toHaveLength(1);
});

test("non-default Topic scoped orphan is attributable without a binding", async () => {
  const store = new CrashBeforeBindingStore();
  const first = createHarness(store);
  await first.bots.createBot({ name: "Reviewer", agent: "codex", workspace: "backend" });
  const topicId = insertExtraDirectTopic(first.state, BOT_ID);
  store.failBindingPublish = true;
  await expect(first.runtime.getOrCreateDirectSession({ botId: BOT_ID, topicId })).rejects.toThrow("simulated crash");
  const durable = store.saved.at(-1);
  const reloaded = parseState(JSON.parse(JSON.stringify(durable)) as Record<string, unknown>, "state.json");
  expect(reloaded.bot_runtime_bindings).toEqual({});
  expect(ownedSessions(reloaded)[0]?.owner).toMatchObject({
    kind: "bot-direct",
    botId: BOT_ID,
    topicId,
  });
  const recovered = createHarness(new MemoryStateStore(), reloaded);
  recovered.state.conversation_topics[topicId] = reloaded.conversation_topics[topicId] ?? {
    id: topicId,
    conversationId: createDirectConversationId(BOT_ID),
    title: "Second",
    status: "active",
    createdAt: NOW,
    updatedAt: NOW,
  };
  await expect(recovered.bots.deleteBot(BOT_ID)).rejects.toMatchObject({ code: "bot_in_use" });
  const alias = ownedSessions(reloaded)[0]?.alias;
  const logicalId = ownedSessions(reloaded)[0]?.logical_session_id;
  const binding = await recovered.runtime.getOrCreateDirectSession({ botId: BOT_ID, topicId });
  expect(binding.sessionAlias).toBe(alias);
  expect(binding.logicalSessionId).toBe(logicalId);
  expect(binding.topicId).toBe(topicId);
  expect(ownedSessions(reloaded)).toHaveLength(1);
});

test("scoped orphan with an explicit mismatched topic fails closed before binding publish", async () => {
  const { bots, runtime, sessions, state } = createHarness();
  await bots.createBot({ name: "Reviewer", agent: "codex", workspace: "backend" });
  const requestedTopicId = insertExtraDirectTopic(state, BOT_ID, "topic_requested");
  const foreignTopicId = insertExtraDirectTopic(state, BOT_ID, "topic_foreign");
  const bindingId = extraBindingId(requestedTopicId);
  const alias = `brt_${bindingId}`;
  await sessions.createSession(alias, "codex", "backend", {
    owner: createBotDirectOwner({
      bindingId,
      botId: BOT_ID,
      conversationId: createDirectConversationId(BOT_ID),
      topicId: foreignTopicId,
    }),
  });

  await expect(runtime.getOrCreateDirectSession({
    botId: BOT_ID,
    topicId: requestedTopicId,
  })).rejects.toMatchObject({
    code: "runtime_ownership_conflict",
  });

  expect(state.bot_runtime_bindings).toEqual({});
  expect(state.sessions[alias]?.owner).toMatchObject({
    bindingId,
    botId: BOT_ID,
    conversationId: createDirectConversationId(BOT_ID),
    topicId: foreignTopicId,
  });
});

test("releaseDirectBinding uses verified physical release and keeps ownership on failure", async () => {
  let failPhysical = true;
  const physicalReleased: string[] = [];
  const store = new MemoryStateStore();
  const state = createEmptyState();
  const config = createConfig();
  const stateMutex = new AsyncMutex();
  const sessions = new SessionService(config, store, state, { now: () => Date.parse(NOW), stateMutex });
  const bots = new BotService(config, state, store, {
    now: () => new Date(NOW),
    createId: () => BOT_ID,
    stateMutex,
  });
  const runtime = new BotRuntimeManager(bots, sessions, state, store, {
    now: () => new Date(NOW),
    stateMutex,
    releaseOwnedSession: async (alias) => {
      physicalReleased.push(alias);
      if (failPhysical) {
        throw new Error("injected physical teardown failure");
      }
      await sessions.removeSession(alias);
    },
  });
  await bots.createBot({ name: "Reviewer", agent: "codex", workspace: "backend" });
  const binding = await runtime.getOrCreateDirectSession({ botId: BOT_ID });
  expect(ownedSessions(state)).toHaveLength(1);
  await expect(runtime.releaseDirectBinding(binding.id)).rejects.toThrow("injected physical teardown failure");
  expect(physicalReleased).toEqual([binding.sessionAlias]);
  expect(state.bot_runtime_bindings[binding.id]).toBeDefined();
  expect(ownedSessions(state)).toHaveLength(1);
  failPhysical = false;
  await runtime.releaseDirectBinding(binding.id);
  expect(state.bot_runtime_bindings[binding.id]).toBeUndefined();
  expect(ownedSessions(state)).toHaveLength(0);
});

test("releaseDirectBinding serializes with materialization and does not orphan a replacement", async () => {
  const enteredRelease = deferred();
  const resumeRelease = deferred();
  const store = new MemoryStateStore();
  const state = createEmptyState();
  const config = createConfig();
  const stateMutex = new AsyncMutex();
  const sessions = new SessionService(config, store, state, { now: () => Date.parse(NOW), stateMutex });
  const bots = new BotService(config, state, store, {
    now: () => new Date(NOW),
    createId: () => BOT_ID,
    stateMutex,
  });
  const runtime = new BotRuntimeManager(bots, sessions, state, store, {
    now: () => new Date(NOW),
    stateMutex,
    releaseOwnedSession: async (alias) => {
      await sessions.removeSession(alias);
      enteredRelease.resolve();
      await resumeRelease.promise;
    },
  });
  await bots.createBot({ name: "Reviewer", agent: "codex", workspace: "backend" });
  const binding = await runtime.getOrCreateDirectSession({ botId: BOT_ID });
  const releasing = runtime.releaseDirectBinding(binding.id);
  await enteredRelease.promise;
  let materialized = false;
  const creating = runtime.getOrCreateDirectSession({ botId: BOT_ID }).then((next) => {
    materialized = true;
    return next;
  });
  await new Promise((resolve) => setTimeout(resolve, 30));
  expect(materialized).toBe(false);
  resumeRelease.resolve();
  await releasing;
  const next = await creating;
  expect(materialized).toBe(true);
  expect(state.bot_runtime_bindings[next.id]).toBeDefined();
  expect(ownedSessions(state)).toHaveLength(1);
  expect(ownedSessions(state)[0]?.logical_session_id).toBe(next.logicalSessionId);
  expect(sessions.getLogicalSessionById(next.logicalSessionId)?.alias).toBe(next.sessionAlias);
});

test("getOrCreateDirectSession does not deadlock on the shared session mutex", async () => {
  const mutex = new AsyncMutex();
  let acquiredDuringSnapshot = false;
  const { bots, runtime } = createHarness(new MemoryStateStore(), createEmptyState(), {
    stateMutex: mutex,
    afterDirectSnapshot: async () => {
      await mutex.run(async () => {
        acquiredDuringSnapshot = true;
      });
    },
  });
  await bots.createBot({ name: "Reviewer", agent: "codex", workspace: "backend" });
  const binding = await Promise.race([
    runtime.getOrCreateDirectSession({ botId: BOT_ID }),
    new Promise<never>((_, reject) => {
      setTimeout(() => reject(new Error("deadlocked on shared stateMutex")), 2000);
    }),
  ]);
  expect(acquiredDuringSnapshot).toBe(true);
  expect(binding.sessionAlias).toBe(`brt_${defaultBindingId()}`);
  const reused = await Promise.race([
    runtime.getOrCreateDirectSession({ botId: BOT_ID }),
    new Promise<never>((_, reject) => {
      setTimeout(() => reject(new Error("deadlocked on shared stateMutex reuse")), 2000);
    }),
  ]);
  expect(reused.id).toBe(binding.id);
});

test("getOrCreateDirectSession restores a live binding after state reload", async () => {
  const first = createHarness();
  await first.bots.createBot({ name: "Reviewer", agent: "codex", workspace: "backend" });
  const created = await first.runtime.getOrCreateDirectSession({ botId: BOT_ID });
  const reloaded = parseState(JSON.parse(JSON.stringify(first.state)) as Record<string, unknown>, "state.json");
  const recovered = createHarness(new MemoryStateStore(), reloaded);
  const restored = await recovered.runtime.getOrCreateDirectSession({ botId: BOT_ID });
  expect(restored.id).toBe(created.id);
  expect(restored.logicalSessionId).toBe(created.logicalSessionId);
  expect(restored.sessionAlias).toBe(created.sessionAlias);
  expect(recovered.store.saved).toHaveLength(0);
});

test("planDirectConversation keeps the default topic when another active topic exists", () => {
  const state = createEmptyState();
  const conversationId = createDirectConversationId(BOT_ID);
  state.conversations[conversationId] = {
    id: conversationId,
    kind: "bot",
    title: "Reviewer",
    botIds: [BOT_ID],
    createdAt: NOW,
    updatedAt: NOW,
  };
  insertExtraDirectTopic(state, BOT_ID);
  const planned = planDirectConversation(state, { botId: BOT_ID, title: "Reviewer", createdAt: NOW });
  expect(planned.topic.id).toBe(createDirectTopicId(BOT_ID));
  expect(planned.topic.id).not.toBe("topic_manual_second");
});

test("getOrCreateDirectSession materializes a second topic on its own runtime key", async () => {
  const { bots, runtime, state } = createHarness();
  await bots.createBot({ name: "Reviewer", agent: "codex", workspace: "backend" });
  const extraTopicId = insertExtraDirectTopic(state, BOT_ID);

  const extra = await runtime.getOrCreateDirectSession({ botId: BOT_ID, topicId: extraTopicId });
  expect(extra.topicId).toBe(extraTopicId);
  expect(extra.id).toBe(extraBindingId(extraTopicId));
  expect(extra.sessionAlias).toBe(`brt_${extraBindingId(extraTopicId)}`);
  expect(ownedSessions(state)).toHaveLength(1);
  expect(state.conversations[createDirectConversationId(BOT_ID)]?.kind).toBe("bot");
  expect(state.conversation_topics[createDirectTopicId(BOT_ID)]).toBeUndefined();
});

test("a topic that does not belong to the direct conversation stays topic_not_found", async () => {
  const { bots, runtime, state } = createHarness();
  await bots.createBot({ name: "Reviewer", agent: "codex", workspace: "backend" });
  state.conversation_topics.topic_other = {
    id: "topic_other",
    conversationId: "conversation_someone_else",
    title: "Other",
    status: "active",
    createdAt: NOW,
    updatedAt: NOW,
  };

  await expect(runtime.getOrCreateDirectSession({ botId: BOT_ID, topicId: "topic_other" })).rejects.toMatchObject({
    code: "topic_not_found",
  });
  await expect(runtime.getOrCreateDirectSession({ botId: BOT_ID, topicId: "topic_missing" })).rejects.toMatchObject({
    code: "topic_not_found",
  });
  expect(state.bot_runtime_bindings).toEqual({});
  expect(ownedSessions(state)).toHaveLength(0);
});

test("a second topic does not reuse the default binding after runtime exists", async () => {
  const { bots, runtime, state } = createHarness();
  await bots.createBot({ name: "Reviewer", agent: "codex", workspace: "backend" });
  const created = await runtime.getOrCreateDirectSession({ botId: BOT_ID });
  const extraTopicId = insertExtraDirectTopic(state, BOT_ID);

  const extra = await runtime.getOrCreateDirectSession({ botId: BOT_ID, topicId: extraTopicId });
  expect(extra.id).toBe(extraBindingId(extraTopicId));
  expect(extra.id).not.toBe(created.id);
  expect(extra.sessionAlias).not.toBe(created.sessionAlias);
  expect(extra.logicalSessionId).not.toBe(created.logicalSessionId);
  expect(Object.keys(state.bot_runtime_bindings).sort()).toEqual([defaultBindingId(), extraBindingId(extraTopicId)].sort());
  expect(state.bot_runtime_bindings[defaultBindingId()]?.topicId).toBe(createDirectTopicId(BOT_ID));
  expect(ownedSessions(state)).toHaveLength(2);
});

test("omitting topicId still binds the default topic when another active topic exists", async () => {
  const { bots, runtime, state } = createHarness();
  await bots.createBot({ name: "Reviewer", agent: "codex", workspace: "backend" });
  insertExtraDirectTopic(state, BOT_ID);
  const binding = await runtime.getOrCreateDirectSession({ botId: BOT_ID });
  expect(binding.topicId).toBe(createDirectTopicId(BOT_ID));
  expect(binding.topicId).not.toBe("topic_manual_second");
  expect(Object.keys(state.bot_runtime_bindings)).toEqual([defaultBindingId()]);
  expect(ownedSessions(state)).toHaveLength(1);
});

test("a concurrent second-topic request materializes a distinct scoped binding", async () => {
  const { bots, runtime, state } = createHarness();
  await bots.createBot({ name: "Reviewer", agent: "codex", workspace: "backend" });
  const extraTopicId = insertExtraDirectTopic(state, BOT_ID);
  const [defaultResult, extraResult] = await Promise.allSettled([
    runtime.getOrCreateDirectSession({ botId: BOT_ID }),
    runtime.getOrCreateDirectSession({ botId: BOT_ID, topicId: extraTopicId }),
  ]);
  expect(defaultResult.status).toBe("fulfilled");
  expect(extraResult.status).toBe("fulfilled");
  const defaultBinding = defaultResult.status === "fulfilled" ? defaultResult.value : undefined;
  const extraBinding = extraResult.status === "fulfilled" ? extraResult.value : undefined;
  expect(defaultBinding?.id).toBe(defaultBindingId());
  expect(extraBinding?.id).toBe(extraBindingId(extraTopicId));
  expect(extraBinding?.id).not.toBe(defaultBinding?.id);
  expect(Object.keys(state.bot_runtime_bindings).sort()).toEqual([defaultBindingId(), extraBindingId(extraTopicId)].sort());
  expect(ownedSessions(state)).toHaveLength(2);
});

test("update agent racing first materialization is totally ordered by the lifecycle gate", async () => {
  const snapshot = deferred();
  const resume = deferred();
  const { bots, runtime, state } = createHarness(new MemoryStateStore(), createEmptyState(), {
    afterDirectSnapshot: async (bot) => {
      expect(bot.agent).toBe("codex");
      expect(bot.workspace).toBe("backend");
      snapshot.resolve();
      await resume.promise;
    },
  });
  await bots.createBot({ name: "Reviewer", agent: "codex", workspace: "backend" });
  const materialize = runtime.getOrCreateDirectSession({ botId: BOT_ID });
  await snapshot.promise;
  const update = bots.updateBot(BOT_ID, { agent: "claude" });
  resume.resolve();
  const [runtimeResult, updateResult] = await Promise.allSettled([materialize, update]);
  expect(runtimeResult.status).toBe("fulfilled");
  expect(updateResult.status).toBe("fulfilled");
  expect(bots.getBot(BOT_ID).agent).toBe("claude");
  expect(bots.getBot(BOT_ID).workspace).toBe("backend");
  const owned = ownedSessions(state);
  expect(owned).toHaveLength(1);
  expect(owned[0]?.agent).toBe("codex");
  expect(owned[0]?.workspace).toBe("backend");
  expect(state.bot_runtime_bindings[defaultBindingId()]?.sessionAlias).toBe(owned[0]?.alias);
});

test("accepted sticky identity is checked inside the lifecycle gate before any session is created", async () => {
  const { bots, runtime, state } = createHarness();
  await bots.createBot({ name: "Reviewer", agent: "codex", workspace: "backend" });
  await bots.updateBot(BOT_ID, { agent: "claude", workspace: "frontend" });
  await expect(runtime.getOrCreateDirectSession({
    botId: BOT_ID,
    execution: { agent: "codex", workspace: "backend" },
  })).rejects.toMatchObject({
    name: "BotError",
    code: "runtime_revision_mismatch",
  });
  expect(ownedSessions(state)).toHaveLength(0);
  expect(state.bot_runtime_bindings).toEqual({});
  expect(bots.getBot(BOT_ID).agent).toBe("claude");
  expect(bots.getBot(BOT_ID).workspace).toBe("frontend");
});

test("an identity update that wins the lifecycle gate is used by the first materialization", async () => {
  const entered = deferred();
  const resume = deferred();
  const { bots, runtime, state } = createHarness(new MemoryStateStore(), createEmptyState(), {
    beforeLifecycleMutation: async ({ op }) => {
      if (op !== "update") {
        return;
      }
      entered.resolve();
      await resume.promise;
    },
  });
  await bots.createBot({ name: "Reviewer", agent: "codex", workspace: "backend" });
  const update = bots.updateBot(BOT_ID, { agent: "claude", workspace: "frontend" });
  await entered.promise;
  const materialize = runtime.getOrCreateDirectSession({ botId: BOT_ID });
  resume.resolve();
  await update;
  const binding = await materialize;
  expect(bots.getBot(BOT_ID).agent).toBe("claude");
  expect(bots.getBot(BOT_ID).workspace).toBe("frontend");
  const owned = ownedSessions(state);
  expect(owned).toHaveLength(1);
  expect(owned[0]?.agent).toBe("claude");
  expect(owned[0]?.workspace).toBe("frontend");
  expect(binding.sessionAlias).toBe(owned[0]?.alias);
});

test("delete racing first materialization never leaves dangling ownership", async () => {
  const snapshot = deferred();
  const resume = deferred();
  const { bots, runtime, state } = createHarness(new MemoryStateStore(), createEmptyState(), {
    afterDirectSnapshot: async () => {
      snapshot.resolve();
      await resume.promise;
    },
  });
  await bots.createBot({ name: "Reviewer", agent: "codex", workspace: "backend" });
  const materialize = runtime.getOrCreateDirectSession({ botId: BOT_ID });
  await snapshot.promise;
  const deletion = bots.deleteBot(BOT_ID);
  resume.resolve();
  const [runtimeResult, deleteResult] = await Promise.allSettled([materialize, deletion]);
  expect(runtimeResult.status).toBe("fulfilled");
  expect(deleteResult.status).toBe("rejected");
  expect(deleteResult.status === "rejected" ? deleteResult.reason : undefined).toMatchObject({
    code: "bot_in_use",
  });
  expect(bots.getBot(BOT_ID).id).toBe(BOT_ID);
  expect(Object.keys(state.bot_runtime_bindings)).toEqual([defaultBindingId()]);
  expect(state.conversations[createDirectConversationId(BOT_ID)]?.botIds).toEqual([BOT_ID]);
  expect(ownedSessions(state)).toHaveLength(1);
});

test("a delete that wins the lifecycle gate leaves no Conversation, binding, or owned session", async () => {
  const entered = deferred();
  const resume = deferred();
  const { bots, runtime, state } = createHarness(new MemoryStateStore(), createEmptyState(), {
    beforeLifecycleMutation: async ({ op }) => {
      if (op !== "delete") {
        return;
      }
      entered.resolve();
      await resume.promise;
    },
  });
  await bots.createBot({ name: "Reviewer", agent: "codex", workspace: "backend" });
  const deletion = bots.deleteBot(BOT_ID);
  await entered.promise;
  const materialize = runtime.getOrCreateDirectSession({ botId: BOT_ID });
  resume.resolve();
  await deletion;
  await expect(materialize).rejects.toMatchObject({ code: "bot_not_found" });
  expect(state.bots[BOT_ID]).toBeUndefined();
  expect(state.conversations).toEqual({});
  expect(state.conversation_topics).toEqual({});
  expect(state.bot_runtime_bindings).toEqual({});
  expect(ownedSessions(state)).toHaveLength(0);
});

test("materialization rejects a scoped binding whose stored conversation disagrees with its deterministic id", async () => {
  const { bots, runtime, sessions, state } = createHarness();
  await bots.createBot({ name: "Reviewer", agent: "codex", workspace: "backend" });
  const bindingId = defaultBindingId();
  const alias = `brt_${bindingId}`;
  const foreignConversationId = createDirectConversationId("bot_other");
  await sessions.createSession(alias, "codex", "backend", {
    owner: createBotDirectOwner({
      bindingId,
      botId: BOT_ID,
      conversationId: foreignConversationId,
      topicId: createDirectTopicId(BOT_ID),
    }),
  });
  state.bot_runtime_bindings[bindingId] = {
    id: bindingId,
    scope: "bot-direct",
    conversationId: foreignConversationId,
    topicId: createDirectTopicId(BOT_ID),
    botId: BOT_ID,
    logicalSessionId: state.sessions[alias]!.logical_session_id,
    sessionAlias: alias,
    createdAt: NOW,
    updatedAt: NOW,
  };

  await expect(runtime.getOrCreateDirectSession({ botId: BOT_ID })).rejects.toMatchObject({
    code: "runtime_ownership_conflict",
  });
  expect(state.sessions[alias]).toBeDefined();
  expect(state.bot_runtime_bindings[bindingId]).toBeDefined();
});

test("releaseDirectBinding rejects a self-inconsistent binding even when its session mirrors the bad metadata", async () => {
  const { bots, runtime, sessions, state } = createHarness();
  await bots.createBot({ name: "Reviewer", agent: "codex", workspace: "backend" });
  const bindingId = defaultBindingId();
  const alias = `brt_${bindingId}`;
  const foreignConversationId = createDirectConversationId("bot_other");
  await sessions.createSession(alias, "codex", "backend", {
    owner: createBotDirectOwner({
      bindingId,
      botId: BOT_ID,
      conversationId: foreignConversationId,
      topicId: createDirectTopicId(BOT_ID),
    }),
  });
  state.bot_runtime_bindings[bindingId] = {
    id: bindingId,
    scope: "bot-direct",
    conversationId: foreignConversationId,
    topicId: createDirectTopicId(BOT_ID),
    botId: BOT_ID,
    logicalSessionId: state.sessions[alias]!.logical_session_id,
    sessionAlias: alias,
    createdAt: NOW,
    updatedAt: NOW,
  };

  await expect(runtime.releaseDirectBinding(bindingId)).rejects.toMatchObject({
    code: "runtime_ownership_conflict",
  });
  expect(sessions.getLogicalSessionRecord(alias)).toBeDefined();
  expect(state.bot_runtime_bindings[bindingId]).toBeDefined();
});

test("materialization refuses a target bindingId owned explicitly by another Bot", async () => {
  const { bots, runtime, sessions, state } = createHarness();
  await bots.createBot({ name: "Reviewer", agent: "codex", workspace: "backend" });
  const legacyId = createDirectBindingId(BOT_ID);
  const alias = `brt_${legacyId}`;
  await sessions.createSession(alias, "codex", "backend", {
    owner: {
      kind: "bot-direct",
      bindingId: legacyId,
      botId: "bot_other",
      conversationId: createDirectConversationId(BOT_ID),
    },
  });

  await expect(runtime.getOrCreateDirectSession({ botId: BOT_ID })).rejects.toMatchObject({
    code: "runtime_ownership_conflict",
  });
  expect(state.sessions[alias]?.owner).toMatchObject({ botId: "bot_other", bindingId: legacyId });
  expect(state.bot_runtime_bindings).toEqual({});
  expect(state.conversations).toEqual({});
});

test("releaseDirectBinding refuses to physically release a session whose explicit owner changed", async () => {
  const { bots, runtime, sessions, state } = createHarness();
  await bots.createBot({ name: "Reviewer", agent: "codex", workspace: "backend" });
  const binding = await runtime.getOrCreateDirectSession({ botId: BOT_ID });
  const session = state.sessions[binding.sessionAlias]!;
  session.owner = {
    kind: "bot-direct",
    bindingId: binding.id,
    botId: "bot_other",
    conversationId: binding.conversationId,
    topicId: binding.topicId,
  };

  await expect(runtime.releaseDirectBinding(binding.id)).rejects.toMatchObject({
    code: "runtime_ownership_conflict",
  });
  expect(sessions.getLogicalSessionRecord(binding.sessionAlias)?.logical_session_id).toBe(binding.logicalSessionId);
  expect(state.bot_runtime_bindings[binding.id]).toBeDefined();
});

test("PR2 default binding is adopted onto the scoped key without orphaning the owned session", async () => {
  const { bots, runtime, sessions, state } = createHarness();
  await bots.createBot({ name: "Reviewer", agent: "codex", workspace: "backend" });
  const legacyId = createDirectBindingId(BOT_ID);
  const alias = `brt_${legacyId}`;
  await sessions.createSession(alias, "codex", "backend", {
    owner: { kind: "bot-direct", bindingId: legacyId },
  });
  const owned = sessions.getLogicalSessionRecord(alias);
  expect(owned).toBeDefined();
  state.bot_runtime_bindings[legacyId] = {
    id: legacyId,
    scope: "bot-direct",
    conversationId: createDirectConversationId(BOT_ID),
    topicId: createDirectTopicId(BOT_ID),
    botId: BOT_ID,
    logicalSessionId: owned!.logical_session_id,
    sessionAlias: alias,
    createdAt: NOW,
    updatedAt: NOW,
  };
  state.conversations[createDirectConversationId(BOT_ID)] = {
    id: createDirectConversationId(BOT_ID),
    kind: "bot",
    title: "Reviewer",
    botIds: [BOT_ID],
    createdAt: NOW,
    updatedAt: NOW,
  };
  state.conversation_topics[createDirectTopicId(BOT_ID)] = {
    id: createDirectTopicId(BOT_ID),
    conversationId: createDirectConversationId(BOT_ID),
    title: "Default",
    status: "active",
    createdAt: NOW,
    updatedAt: NOW,
  };

  const binding = await runtime.getOrCreateDirectSession({ botId: BOT_ID });
  expect(binding.id).toBe(defaultBindingId());
  expect(binding.sessionAlias).toBe(alias);
  expect(binding.logicalSessionId).toBe(owned!.logical_session_id);
  expect(state.bot_runtime_bindings[legacyId]).toBeUndefined();
  expect(state.bot_runtime_bindings[defaultBindingId()]?.sessionAlias).toBe(alias);
  expect(ownedSessions(state)).toHaveLength(1);
  expect(sessions.getLogicalSessionRecord(alias)?.owner).toEqual(createBotDirectOwner({
    bindingId: defaultBindingId(),
    botId: BOT_ID,
    conversationId: createDirectConversationId(BOT_ID),
    topicId: createDirectTopicId(BOT_ID),
  }));
});

test("PR2 adoption aligns stale legacy model/effort to the accepted snapshot", async () => {
  const { bots, runtime, sessions, state } = createHarness();
  await bots.createBot({ name: "Reviewer", agent: "codex", workspace: "backend" });
  const legacyId = createDirectBindingId(BOT_ID);
  const alias = `brt_${legacyId}`;
  await sessions.createSession(alias, "codex", "backend", {
    owner: { kind: "bot-direct", bindingId: legacyId },
    model: "gpt-old",
    effort: "low",
  });
  const owned = sessions.getLogicalSessionRecord(alias);
  expect(owned).toBeDefined();
  state.bot_runtime_bindings[legacyId] = {
    id: legacyId,
    scope: "bot-direct",
    conversationId: createDirectConversationId(BOT_ID),
    topicId: createDirectTopicId(BOT_ID),
    botId: BOT_ID,
    logicalSessionId: owned!.logical_session_id,
    sessionAlias: alias,
    createdAt: NOW,
    updatedAt: NOW,
  };
  state.conversations[createDirectConversationId(BOT_ID)] = {
    id: createDirectConversationId(BOT_ID),
    kind: "bot",
    title: "Reviewer",
    botIds: [BOT_ID],
    createdAt: NOW,
    updatedAt: NOW,
  };
  state.conversation_topics[createDirectTopicId(BOT_ID)] = {
    id: createDirectTopicId(BOT_ID),
    conversationId: createDirectConversationId(BOT_ID),
    title: "Default",
    status: "active",
    createdAt: NOW,
    updatedAt: NOW,
  };
  const execution = { agent: "codex", workspace: "backend", model: "gpt-snapshot", effort: "high" };
  const binding = await runtime.getOrCreateDirectSession({ botId: BOT_ID, execution });
  const adopted = sessions.getLogicalSessionRecord(binding.sessionAlias);
  expect(adopted?.model).toBe("gpt-snapshot");
  expect(adopted?.effort).toBe("high");
  expect(sessionMatchesExecution(adopted!, execution)).toBe(true);
  expect(state.bot_runtime_bindings[legacyId]).toBeUndefined();
  expect(binding.sessionAlias).toBe(alias);
});

test("publishing a direct binding fires onRuntimeMaterialized exactly once per publish", async () => {
  const materialized: string[] = [];
  const store = new MemoryStateStore();
  const state = createEmptyState();
  const config = createConfig();
  const stateMutex = new AsyncMutex();
  const sessions = new SessionService(config, store, state, { now: () => Date.parse(NOW), stateMutex });
  const bots = new BotService(config, state, store, {
    now: () => new Date(NOW),
    createId: () => BOT_ID,
    stateMutex,
  });
  const runtime = new BotRuntimeManager(bots, sessions, state, store, {
    now: () => new Date(NOW),
    stateMutex,
    releaseOwnedSession: async (alias) => {
      await sessions.removeSession(alias);
    },
    onRuntimeMaterialized: (botId) => {
      materialized.push(botId);
    },
  });
  await bots.createBot({ name: "Reviewer", agent: "codex", workspace: "backend" });
  await runtime.getOrCreateDirectSession({ botId: BOT_ID });
  expect(materialized).toEqual([BOT_ID]);
});

test("recreates and rebinds direct runtime when bot effort is cleared from high to default", async () => {
  const releasedAliases: string[] = [];
  const { bots, runtime, sessions, state } = createHarness(undefined, undefined, {
    releaseOwnedSession: async (alias) => {
      releasedAliases.push(alias);
      await sessions.removeSession(alias);
    },
  });
  await bots.createBot({ name: "Reviewer", agent: "codex", workspace: "backend", effort: "high" });
  const firstBinding = await runtime.getOrCreateDirectSession({ botId: BOT_ID });
  const firstSession = sessions.getLogicalSessionById(firstBinding.logicalSessionId);
  expect(firstSession?.effort).toBe("high");

  // Bot effort cleared to Default (undefined)
  await bots.updateBot(BOT_ID, { effort: null });
  const updatedBot = bots.getBot(BOT_ID);
  expect(updatedBot.effort).toBeUndefined();

  // Next run materialization must recreate/rebind to drop the warm high process
  const nextBinding = await runtime.getOrCreateDirectSession({ botId: BOT_ID });
  expect(releasedAliases).toContain(firstBinding.sessionAlias);
  expect(nextBinding.logicalSessionId).not.toBe(firstBinding.logicalSessionId);
  const nextSession = sessions.getLogicalSessionById(nextBinding.logicalSessionId);
  expect(nextSession?.effort).toBeUndefined();
  expect(ownedSessions(state)).toHaveLength(1);
});

test("group stale binding is repaired by creating a new owned session", async () => {
  const { bots, runtime, sessions, state } = createHarness();
  await bots.createBot({ name: "Reviewer", agent: "codex", workspace: "backend" });
  await bots.createBot({ name: "Tester", agent: "codex", workspace: "backend" });
  const reviewer = Object.values(state.bots).find((b) => b.name === "Reviewer")!;
  const tester = Object.values(state.bots).find((b) => b.name === "Tester")!;
  const group = await bots.createGroup({ title: "Team", botIds: [reviewer.id, tester.id] });
  const topic = "topic_group_repair";
  state.conversation_topics[topic] = {
    id: topic, conversationId: group.id, title: "T", status: "active", createdAt: NOW, updatedAt: NOW,
    executionTarget: { workspace: "backend", isolation: "shared-single-writer" },
  };
  const first = await runtime.getOrCreateGroupMemberSession({
    botId: reviewer.id, conversationId: group.id, topicId: topic,
  });
  // Crash between session release and binding-row delete: binding survives
  // with both axes missing.
  const staleId = first.logicalSessionId;
  await sessions.removeSession(first.sessionAlias);
  expect(sessions.getLogicalSessionRecord(first.sessionAlias) ?? undefined).toBeUndefined();
  expect(sessions.getLogicalSessionById(staleId) ?? undefined).toBeUndefined();
  const repaired = await runtime.getOrCreateGroupMemberSession({
    botId: reviewer.id, conversationId: group.id, topicId: topic,
  });
  expect(repaired.id).toBe(first.id);
  expect(repaired.logicalSessionId).not.toBe(staleId);
  expect(state.sessions[repaired.sessionAlias]?.owner).toMatchObject({
    kind: "group-member", botId: reviewer.id, conversationId: group.id, topicId: topic,
  });
  expect(Object.values(state.sessions).filter((s) => s.owner?.kind === "group-member")).toHaveLength(1);
  // The repaired binding now resolves exactly: topic teardown succeeds.
  const { ConversationRunService } = await import("../../../src/conversations/conversation-run-service");
  const { SqliteConversationStore } = await import("../../../src/conversations/sqlite-conversation-store");
  const { ConversationDispatcher } = await import("../../../src/conversations/conversation-dispatcher");
  const store = await SqliteConversationStore.open(":memory:");
  const fakeRunner = { run: async () => ({ status: "completed" as const, text: "done" }), cancel: async () => ({ outcome: "cancelled" as const }) };
  const dispatcher = new ConversationDispatcher(store, runtime, fakeRunner as never, sessions, {});
  const runs = new ConversationRunService(store, bots, runtime, dispatcher, sessions, state, new MemoryStateStore(), {
    releaseOwnedSession: async (alias: string) => {
      await sessions.removeSession(alias);
    },
  });
  await runs.teardownGroupTopic(group.id, topic);
  expect(state.conversation_topics[topic]).toBeUndefined();
  expect(state.bot_runtime_bindings[first.id]).toBeUndefined();
  store.close();
});

test("duplicated logical id fails group materialize closed with zero release", async () => {
  let releases = 0;
  const { bots, runtime, state } = createHarness(new MemoryStateStore(), createEmptyState(), {
    releaseOwnedSession: async () => {
      releases += 1;
    },
  });
  await bots.createBot({ name: "Reviewer", agent: "codex", workspace: "backend" });
  await bots.createBot({ name: "Tester", agent: "codex", workspace: "backend" });
  const reviewer = Object.values(state.bots).find((b) => b.name === "Reviewer")!;
  const tester = Object.values(state.bots).find((b) => b.name === "Tester")!;
  const group = await bots.createGroup({ title: "Team", botIds: [reviewer.id, tester.id] });
  const topic = "topic_group_dup";
  state.conversation_topics[topic] = {
    id: topic, conversationId: group.id, title: "T", status: "active", createdAt: NOW, updatedAt: NOW,
    executionTarget: { workspace: "backend", isolation: "shared-single-writer" },
  };
  const first = await runtime.getOrCreateGroupMemberSession({
    botId: reviewer.id, conversationId: group.id, topicId: topic,
  });
  const live = state.sessions[first.sessionAlias]!;
  state.sessions.duplicate_shadow = { ...structuredClone(live), alias: "duplicate_shadow" };
  await expect(
    runtime.getOrCreateGroupMemberSession({ botId: reviewer.id, conversationId: group.id, topicId: topic }),
  ).rejects.toMatchObject({ code: "runtime_ownership_conflict" });
  expect(releases).toBe(0);
  expect(state.bot_runtime_bindings[first.id]).toMatchObject({ logicalSessionId: first.logicalSessionId });
  expect(state.sessions[first.sessionAlias]).toBeDefined();
  expect(state.sessions.duplicate_shadow).toBeDefined();
});

test("duplicated logical id fails group effort-clear recreate closed with zero release", async () => {
  let releases = 0;
  const { bots, runtime, state } = createHarness(new MemoryStateStore(), createEmptyState(), {
    releaseOwnedSession: async () => {
      releases += 1;
    },
  });
  await bots.createBot({ name: "Reviewer", agent: "codex", workspace: "backend", effort: "high" });
  await bots.createBot({ name: "Tester", agent: "codex", workspace: "backend" });
  const reviewer = Object.values(state.bots).find((b) => b.name === "Reviewer")!;
  const tester = Object.values(state.bots).find((b) => b.name === "Tester")!;
  const group = await bots.createGroup({ title: "Team", botIds: [reviewer.id, tester.id] });
  const topic = "topic_group_effort";
  state.conversation_topics[topic] = {
    id: topic, conversationId: group.id, title: "T", status: "active", createdAt: NOW, updatedAt: NOW,
    executionTarget: { workspace: "backend", isolation: "shared-single-writer" },
  };
  const first = await runtime.getOrCreateGroupMemberSession({
    botId: reviewer.id, conversationId: group.id, topicId: topic,
  });
  expect(state.sessions[first.sessionAlias]?.effort).toBe("high");
  const live = state.sessions[first.sessionAlias]!;
  state.sessions.duplicate_shadow = { ...structuredClone(live), alias: "duplicate_shadow" };
  // Effective effort unset (explicit execution without effort) triggers the
  // effort-clear recreate branch — which must conflict before releasing.
  await expect(
    runtime.getOrCreateGroupMemberSession({
      botId: reviewer.id, conversationId: group.id, topicId: topic,
      execution: { agent: reviewer.agent, workspace: "backend" },
    }),
  ).rejects.toMatchObject({ code: "runtime_ownership_conflict" });
  expect(releases).toBe(0);
  expect(state.bot_runtime_bindings[first.id]).toMatchObject({ logicalSessionId: first.logicalSessionId });
});

test("getOrCreateGroupMemberSession isolates direct vs group, group A vs B, topic A vs B", async () => {
  const { bots, runtime, state } = createHarness();
  await bots.createBot({ name: "Reviewer", agent: "codex", workspace: "backend" });
  await bots.createBot({ name: "Tester", agent: "codex", workspace: "backend" });
  const reviewer = Object.values(state.bots).find((b) => b.name === "Reviewer")!;
  const tester = Object.values(state.bots).find((b) => b.name === "Tester")!;
  const groupA = await bots.createGroup({ title: "Team A", botIds: [reviewer.id, tester.id], leadBotId: reviewer.id });
  const groupB = await bots.createGroup({ title: "Team B", botIds: [reviewer.id, tester.id] });
  // Seed group topics directly (run-service createGroupTopic is covered separately).
  const topicA = "topic_group_a_1";
  const topicB = "topic_group_b_1";
  const topicA2 = "topic_group_a_2";
  state.conversation_topics[topicA] = {
    id: topicA, conversationId: groupA.id, title: "A1", status: "active", createdAt: NOW, updatedAt: NOW,
    executionTarget: { workspace: "backend", isolation: "shared-single-writer" },
  };
  state.conversation_topics[topicB] = {
    id: topicB, conversationId: groupB.id, title: "B1", status: "active", createdAt: NOW, updatedAt: NOW,
    executionTarget: { workspace: "backend", isolation: "shared-single-writer" },
  };
  state.conversation_topics[topicA2] = {
    id: topicA2, conversationId: groupA.id, title: "A2", status: "active", createdAt: NOW, updatedAt: NOW,
    executionTarget: { workspace: "backend", isolation: "shared-single-writer" },
  };
  const direct = await runtime.getOrCreateDirectSession({ botId: reviewer.id });
  const memberA = await runtime.getOrCreateGroupMemberSession({
    botId: reviewer.id, conversationId: groupA.id, topicId: topicA,
  });
  const memberA2 = await runtime.getOrCreateGroupMemberSession({
    botId: reviewer.id, conversationId: groupA.id, topicId: topicA,
  });
  const memberB = await runtime.getOrCreateGroupMemberSession({
    botId: reviewer.id, conversationId: groupB.id, topicId: topicB,
  });
  const memberAOtherTopic = await runtime.getOrCreateGroupMemberSession({
    botId: reviewer.id, conversationId: groupA.id, topicId: topicA2,
  });
  const memberTester = await runtime.getOrCreateGroupMemberSession({
    botId: tester.id, conversationId: groupA.id, topicId: topicA,
  });
  // Same triple reuses; every other axis isolates.
  expect(memberA2.id).toBe(memberA.id);
  expect(memberA.sessionAlias).not.toBe(direct.sessionAlias);
  expect(memberB.sessionAlias).not.toBe(memberA.sessionAlias);
  expect(memberAOtherTopic.sessionAlias).not.toBe(memberA.sessionAlias);
  expect(memberTester.sessionAlias).not.toBe(memberA.sessionAlias);
  expect(memberA.scope).toBe("group-member");
  const owner = state.sessions[memberA.sessionAlias]?.owner;
  expect(owner).toMatchObject({
    kind: "group-member", botId: reviewer.id, conversationId: groupA.id, topicId: topicA,
  });
  // Non-member and wrong-conversation fail closed by id, never by name.
  const outsider = await bots.createBot({ name: "Outsider", agent: "codex", workspace: "backend" });
  await expect(
    runtime.getOrCreateGroupMemberSession({ botId: outsider.id, conversationId: groupA.id, topicId: topicA }),
  ).rejects.toMatchObject({ code: "group_member_not_member" });
  await expect(
    runtime.getOrCreateGroupMemberSession({ botId: reviewer.id, conversationId: groupA.id, topicId: topicB }),
  ).rejects.toMatchObject({ code: "topic_not_found" });
});

test("the next group turn aligns a reused member session to the Bot's updated model", async () => {
  const { bots, runtime, sessions, state } = createHarness();
  const reviewer = await bots.createBot({
    name: "Reviewer",
    agent: "codex",
    workspace: "backend",
    model: "gpt-before",
  });
  const tester = await bots.createBot({ name: "Tester", agent: "codex", workspace: "backend" });
  const group = await bots.createGroup({ title: "Team", botIds: [reviewer.id, tester.id] });
  const topicId = "topic_group_model_refresh";
  state.conversation_topics[topicId] = {
    id: topicId,
    conversationId: group.id,
    title: "Model refresh",
    status: "active",
    createdAt: NOW,
    updatedAt: NOW,
    executionTarget: { workspace: "backend", isolation: "shared-single-writer" },
  };

  const first = await runtime.getOrCreateGroupMemberSession({
    botId: reviewer.id,
    conversationId: group.id,
    topicId,
  });
  expect(sessions.getLogicalSessionRecord(first.sessionAlias)?.model).toBe("gpt-before");

  await bots.updateBot(reviewer.id, { model: "gpt-after" });
  const next = await runtime.getOrCreateGroupMemberSession({
    botId: reviewer.id,
    conversationId: group.id,
    topicId,
  });

  expect(next.id).toBe(first.id);
  expect(sessions.getLogicalSessionRecord(next.sessionAlias)?.model).toBe("gpt-after");
});

test("getOrCreateGroupMemberSession refuses a disabled member Bot", async () => {
  const { bots, runtime, state } = createHarness();
  await bots.createBot({ name: "Reviewer", agent: "codex", workspace: "backend" });
  await bots.createBot({ name: "Tester", agent: "codex", workspace: "backend" });
  const reviewer = Object.values(state.bots).find((b) => b.name === "Reviewer")!;
  const tester = Object.values(state.bots).find((b) => b.name === "Tester")!;
  const group = await bots.createGroup({ title: "Team", botIds: [reviewer.id, tester.id] });
  const topic = "topic_group_1";
  state.conversation_topics[topic] = {
    id: topic, conversationId: group.id, title: "T", status: "active", createdAt: NOW, updatedAt: NOW,
    executionTarget: { workspace: "backend", isolation: "shared" },
  };
  await bots.updateBot(tester.id, { enabled: false });
  await expect(
    runtime.getOrCreateGroupMemberSession({ botId: tester.id, conversationId: group.id, topicId: topic }),
  ).rejects.toMatchObject({ code: "bot_disabled" });
});

test("materialize past the deleting barrier fails closed on every path", async () => {
  // Gate-held barrier contract: teardown linearizes against materialization
  // on the Bot lifecycle gate, so a publish paused mid-flight cannot be
  // overtaken by the barrier — the barrier either runs first (materialize
  // then fails at scope check) or second (teardown sweeps the published
  // session). Both directions fail closed; nothing is resurrected.
  const { bots, runtime, sessions, state } = createHarness();
  await bots.createBot({ name: "Reviewer", agent: "codex", workspace: "backend" });
  const tester = await bots.createBot({ name: "Tester", agent: "codex", workspace: "backend" });
  const reviewer = Object.values(state.bots).find((b) => b.name === "Reviewer")!;
  const group = await bots.createGroup({ title: "Release Team", botIds: [reviewer.id, tester.id] });
  const topicId = "topic_gate_1";
  state.conversation_topics[topicId] = {
    id: topicId,
    conversationId: group.id,
    title: "Gated",
    status: "active",
    createdAt: NOW,
    updatedAt: NOW,
    executionTarget: { workspace: "backend", isolation: "shared-single-writer" },
  };
  // Fresh binding first, so the reuse path (not just scope check) is covered.
  const first = await runtime.getOrCreateGroupMemberSession({
    botId: reviewer.id, conversationId: group.id, topicId,
  });
  expect(first.sessionAlias).toBeDefined();
  // Full teardown, then every materialize path must reject.
  const { ConversationRunService } = await import("../../../src/conversations/conversation-run-service");
  const { SqliteConversationStore } = await import("../../../src/conversations/sqlite-conversation-store");
  const { ConversationDispatcher } = await import("../../../src/conversations/conversation-dispatcher");
  const store = await SqliteConversationStore.open(":memory:");
  const fakeRunner = { run: async () => ({ status: "completed" as const, text: "done" }), cancel: async () => ({ outcome: "cancelled" as const }) };
  const dispatcher = new ConversationDispatcher(store, runtime, fakeRunner as never, sessions, {});
  const runs = new ConversationRunService(store, bots, runtime, dispatcher, sessions, state, new MemoryStateStore(), {
    releaseOwnedSession: async (alias: string) => {
      await sessions.removeSession(alias);
    },
  });
  await runs.teardownGroupConversation(group.id);
  expect(state.conversations[group.id]).toBeUndefined();
  expect(state.conversation_topics[topicId]).toBeUndefined();
  expect(Object.values(state.bot_runtime_bindings).filter((b) => b.conversationId === group.id)).toEqual([]);
  expect(
    Object.values(state.sessions).filter((session) => session.owner?.kind === "group-member"),
  ).toEqual([]);
  await expect(
    runtime.getOrCreateGroupMemberSession({ botId: reviewer.id, conversationId: group.id, topicId }),
  ).rejects.toBeInstanceOf(Error);
  expect(state.conversations[group.id]).toBeUndefined();
  expect(state.conversation_topics[topicId]).toBeUndefined();
  expect(Object.values(state.bot_runtime_bindings).filter((b) => b.conversationId === group.id)).toEqual([]);
  expect(
    Object.values(state.sessions).filter((session) => session.owner?.kind === "group-member"),
  ).toEqual([]);
  store.close();
});

test("reuse past a topic deleting barrier never returns a stale binding", async () => {
  // The reuse path runs its own commit-time fence: with a live binding but a
  // deleting topic, getOrCreate must reject instead of returning the stale
  // binding to dispatch.
  const { bots, runtime, state } = createHarness();
  await bots.createBot({ name: "Reviewer", agent: "codex", workspace: "backend" });
  const tester = await bots.createBot({ name: "Tester", agent: "codex", workspace: "backend" });
  const reviewer = Object.values(state.bots).find((b) => b.name === "Reviewer")!;
  const group = await bots.createGroup({ title: "Release Team", botIds: [reviewer.id, tester.id] });
  const topicId = "topic_reuse_1";
  state.conversation_topics[topicId] = {
    id: topicId,
    conversationId: group.id,
    title: "Reuse",
    status: "active",
    createdAt: NOW,
    updatedAt: NOW,
    executionTarget: { workspace: "backend", isolation: "shared-single-writer" },
  };
  const first = await runtime.getOrCreateGroupMemberSession({
    botId: reviewer.id, conversationId: group.id, topicId,
  });
  state.conversation_topics[topicId] = { ...state.conversation_topics[topicId]!, status: "deleting" };
  await expect(
    runtime.getOrCreateGroupMemberSession({ botId: reviewer.id, conversationId: group.id, topicId }),
  ).rejects.toMatchObject({ code: "topic_deleting" });
  expect(state.bot_runtime_bindings[first.id]).toBeDefined();
});
