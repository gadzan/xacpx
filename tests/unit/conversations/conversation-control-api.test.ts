import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "bun:test";
import type { PromptAttachmentRef } from "@ganglion/xacpx-relay-protocol";

import { BotError } from "../../../src/bots/bot-error";
import type { AppConfig } from "../../../src/config/types";
import { ControlService, conversationKernel } from "../../../src/control/control-service";
import { asPublicControl } from "../../../src/control/public-control";
import type { PublicControlPromptInput } from "../../../src/control/public-control";
import {
  createControlEventBus,
  type ControlEvent,
} from "../../../src/control/control-event-bus";
import { ConversationError } from "../../../src/conversations/conversation-error";
import {
  createConversationRuntime,
  createProductionOwnedSessionRelease,
} from "../../../src/conversations/conversation-composition";
import {
  createDirectConversationId,
  createDirectTopicId,
  createScopedDirectBindingId,
  ownedDirectSessionAlias,
} from "../../../src/domain/ids";
import { AsyncMutex } from "../../../src/orchestration/async-mutex";
import { SessionService } from "../../../src/sessions/session-service";
import { createBotDirectOwner } from "../../../src/state/types";
import { createEmptyState, type AppState } from "../../../src/state/types";
import type { ChatRequest } from "../../../src/weixin/agent/interface";

const NOW = "2026-09-16T12:00:00.000Z";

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

async function waitUntil(cond: () => boolean, timeoutMs = 2000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!cond()) {
    if (Date.now() > deadline) throw new Error("waitUntil timed out");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

async function wire(options?: {
  autoKick?: boolean;
  authorityEpoch?: string;
  ownerId?: string;
  sqlitePath?: string;
  chat?: (request: ChatRequest) => Promise<{ text: string }>;
  now?: () => Date;
  stateMutex?: AsyncMutex;
  capabilityContext?: () => unknown;
  prepareCommands?: (session:import("../../../src/transport/types").ResolvedSession)=>Promise<import("../../../src/transport/types").AgentCommand[]|undefined>;
}) {
  const dir = mkdtempSync(join(tmpdir(), "xacpx-ctrl-"));
  const sqlitePath = options?.sqlitePath ?? join(dir, "conversations.sqlite");
  const state = createEmptyState();
  const stateStore = new MemoryStateStore();
  const config = createConfig();
  const now = options?.now ?? (() => new Date(NOW));
  const stateMutex = options?.stateMutex ?? new AsyncMutex();
  const sessions = new SessionService(config, stateStore, state, {
    now: () => now().getTime(),
    stateMutex,
  });
  const physical = {
    deleteCalls: 0,
    releaseCalls: 0,
    async deleteSession() {
      this.deleteCalls += 1;
    },
    async releaseLogicalSession() {
      this.releaseCalls += 1;
    },
  };
  const ordinaryTransportMutations: string[] = [];
  const events = createControlEventBus();
  const seen: ControlEvent[] = [];
  events.subscribe((event) => seen.push(event));
  const origins: Array<string | undefined> = [];
  const control = new ControlService({
    agents: { resolveCapabilityContext: options?.capabilityContext ?? (() => undefined) },
    agent: {
      chat: async (request: ChatRequest) => {
        origins.push(request.metadata?.origin);
        if (options?.chat) return await options.chat(request);
        return { text: "assistant-reply" };
      },
    },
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
    uploadStore: { root: join(dir, "uploads"), save: async () => ({ id: "u", path: "/tmp/u", filename: "f", mimeType: "text/plain", size: 1 }) },
    transport: {
      listRemoteAgents: async () => [{ name: "codex", driver: "codex" }, { name: "claude", driver: "claude" }],
      ...(options?.prepareCommands ? {prepareSessionCommands:options.prepareCommands} : {}),
      setModel: async () => {
        ordinaryTransportMutations.push("setModel");
      },
      getSessionModel: async () => ({ available: ["gpt"] }),
      setSessionEffort: async () => {
        ordinaryTransportMutations.push("setEffort");
      },
      getSessionEffort: async () => ({ available: ["high"] }),
    },
    removeSessionWithTransport: async (internalAlias: string) => {
      ordinaryTransportMutations.push(`remove:${internalAlias}`);
      await sessions.removeSession(internalAlias);
      return { wasActive: false };
    },
    archiveSessionWithTransport: async (internalAlias: string) => {
      ordinaryTransportMutations.push(`archive:${internalAlias}`);
      await sessions.setArchived(internalAlias, true);
    },
    unarchiveSession: async (internalAlias: string) => {
      ordinaryTransportMutations.push(`unarchive:${internalAlias}`);
      await sessions.setArchived(internalAlias, false);
    },
  } as never);
  const kernel = conversationKernel(control);
  const runtime = await createConversationRuntime({
    config,
    state,
    stateStore,
    sessions,
    control: kernel,
    sqlitePath,
    releaseOwnedSession: createProductionOwnedSessionRelease({ sessions, transport: physical }),
    onProductEvent: (event) => kernel.emitConversationProduct(event),
    autoKick: options?.autoKick ?? true,
    stateMutex,
    now,
    ...(options?.authorityEpoch ? { authorityEpoch: options.authorityEpoch } : {}),
    ...(options?.ownerId ? { ownerId: options.ownerId } : {}),
  });
  kernel.bindConversationRuntime(runtime);
  if (options?.autoKick ?? true) {
    await runtime.activateAfterConsumerLock();
  }
  return {
    dir,
    sqlitePath,
    config,
    state,
    sessions,
    control,
    runtime,
    events,
    seen,
    origins,
    physical,
    ordinaryTransportMutations,
  };
}

test("Control Topic creation persists and projects optional concurrency without a hot-edit surface", async () => {
  const { control, runtime, state } = await wire({ autoKick: false });
  const a = await control.createBot({ name: "A", agent: "codex", workspace: "backend" });
  const b = await control.createBot({ name: "B", agent: "codex", workspace: "backend" });
  const group = await control.createGroup({ title: "G", botIds: [a.id, b.id] });
  const topic = await control.createGroupTopic(group.id, "T", { workspace: "backend", isolation: "shared" }, { maxConcurrentMemberTurns: 2 });
  expect(topic.maxConcurrentMemberTurns).toBe(2);
  expect(control.getGroup(group.id).topics.find((t) => t.id === topic.id)?.maxConcurrentMemberTurns).toBe(2);
  expect(state.conversation_topics[topic.id]?.maxConcurrentMemberTurns).toBe(2);
  const direct = await control.createTopic(createDirectConversationId(a.id), "Direct", { maxConcurrentMemberTurns: 1 });
  expect(direct.maxConcurrentMemberTurns).toBe(1);
  await expect(control.createGroupTopic(group.id, "bad", { workspace: "backend", isolation: "shared" }, { maxConcurrentMemberTurns: 0 })).rejects.toMatchObject({ code: "invalid_concurrency_limit" });
  const renamed = await control.updateTopic(group.id, topic.id, "Renamed");
  expect(renamed.title).toBe("Renamed");
  expect(renamed.maxConcurrentMemberTurns).toBe(2);
  expect(state.conversation_topics[topic.id]?.maxConcurrentMemberTurns).toBe(2);
  await runtime.shutdown();
});

test("Control group topic isolation switches in place and reports why it refuses", async () => {
  const { control, runtime, state } = await wire({ autoKick: false });
  const a = await control.createBot({ name: "A", agent: "codex", workspace: "backend" });
  const b = await control.createBot({ name: "B", agent: "codex", workspace: "backend" });
  const group = await control.createGroup({ title: "G", botIds: [a.id, b.id] });
  const topic = await control.createGroupTopic(group.id, "T", { workspace: "backend", isolation: "shared-single-writer" });
  const switched = await control.setGroupTopicIsolation(group.id, topic.id, "shared");
  expect(switched.executionTarget).toEqual({ workspace: "backend", isolation: "shared" });
  expect(control.getGroup(group.id).topics.find((t) => t.id === topic.id)?.executionTarget)
    .toEqual({ workspace: "backend", isolation: "shared" });
  expect(state.conversation_topics[topic.id]?.executionTarget?.isolation).toBe("shared");
  // Same policy is a no-op; an unknown policy fails before any write; worktree
  // mode without a provisioning manager reports the real reason.
  expect(await control.setGroupTopicIsolation(group.id, topic.id, "shared")).toMatchObject({
    id: topic.id, executionTarget: { isolation: "shared" },
  });
  await expect(control.setGroupTopicIsolation(group.id, topic.id, "mesh" as never))
    .rejects.toMatchObject({ code: "invalid-isolation" });
  // A production composition wires the worktree manager, so the worktree policy
  // is accepted here; the manager-less refusal is covered by the scheduling test.
  expect((await control.setGroupTopicIsolation(group.id, topic.id, "worktree-per-member")).executionTarget)
    .toEqual({ workspace: "backend", isolation: "worktree-per-member" });
  expect(state.conversation_topics[topic.id]?.executionTarget?.isolation).toBe("worktree-per-member");
  await runtime.shutdown();
});

test("historical batch details omit private profile fields and preserve Topic ownership", async () => {
  const { control, runtime } = await wire({ autoKick: false });
  try {
    const bot = await control.createBot({ name: "Reviewer", agent: "codex", workspace: "backend" });
    const otherBot = await control.createBot({ name: "Tester", agent: "codex", workspace: "backend" });
    const group = await control.createGroup({ title: "Trace team", botIds: [bot.id, otherBot.id] });
    const topic = await control.createGroupTopic(group.id, "Trace history", { workspace: "backend", isolation: "shared" });
    const conversationId = group.id;
    const topicId = topic.id;
    const accepted = await control.promptConversation({ conversationId, topicId, requestId: "history", text: "review", target: { mode: "members", botIds: [bot.id] } });
    const before = control.listTopicRuns(conversationId, topicId);
    const result = asPublicControl(control).getRunDetailsBatch({ conversationId, topicId, runIds: ["missing", accepted.run.id] });
    expect(result.missingRunIds).toEqual(["missing"]);
    expect(asPublicControl(control).getRunDetailsBatch({ conversationId, topicId, runIds: [accepted.run.id] })).toEqual({ runs: result.runs });
    expect(result.runs[0]?.profileSnapshot).toEqual({
      revision: control.getRun(accepted.run.id).profileSnapshot.revision,
      capturedAt: control.getRun(accepted.run.id).profileSnapshot.capturedAt,
      presentation: control.getRun(accepted.run.id).profileSnapshot.presentation,
    });
    expect(result.runs[0]?.profileSnapshot).not.toHaveProperty("behavior");
    expect(result.runs[0]?.profileSnapshot).not.toHaveProperty("execution");
    expect(control.listTopicRuns(conversationId, topicId)).toEqual(before);
    expect(() => control.getRunDetailsBatch({ conversationId, topicId, runIds: [] })).toThrow();
    expect(() => control.getRunDetailsBatch({ conversationId, topicId, runIds: [accepted.run.id, accepted.run.id] })).toThrow();
    const otherSubject = await control.createBot({ name: "Second", agent: "codex", workspace: "backend" });
    const otherGroup = await control.createGroup({ title: "Other", botIds: [bot.id, otherSubject.id] });
    const other = await control.createGroupTopic(otherGroup.id, "Other", { workspace: "backend", isolation: "shared" });
    expect(() => control.getRunDetailsBatch({ conversationId, topicId: other.id, runIds: [accepted.run.id] })).toThrow();
    expect(() => control.getRunDetailsBatch({ conversationId, topicId: "topic_peer_secret", runIds: [accepted.run.id] })).toThrow();
  } finally { await runtime.shutdown(); }
});

test("legacy trace reads report unavailable and reject foreign member and scope identities", async () => {
  const { control, runtime } = await wire({ autoKick: false });
  try {
    const bot = await control.createBot({ name: "Reviewer", agent: "codex", workspace: "backend" });
    const otherBot = await control.createBot({ name: "Tester", agent: "codex", workspace: "backend" });
    const group = await control.createGroup({ title: "Trace team", botIds: [bot.id, otherBot.id] });
    const topic = await control.createGroupTopic(group.id, "Trace history", { workspace: "backend", isolation: "shared" });
    const conversationId = group.id;
    const topicId = topic.id;
    const accepted = await control.promptConversation({ conversationId, topicId, requestId: "trace", text: "review", target: { mode: "members", botIds: [bot.id] } });
    const member = control.getRun(accepted.run.id).memberTurns[0]!;
    const input = { conversationId, topicId, runId: accepted.run.id, memberTurnId: member.id, attempt: member.attempt };
    expect(control.getRunTrace(input)).toEqual({
      memberTurnId: member.id, attempt: member.attempt,
      recordingState: "unavailable", completenessReason: "not-recorded", events: [], hasMore: false,
    });
    expect(() => control.getRunTrace({ ...input, memberTurnId: "missing" })).toThrow();
    expect(() => control.getRunTrace({ ...input, attempt: member.attempt + 1 })).toThrow();
    expect(() => control.getRunTrace({ ...input, limit: 201 })).toThrow();
    expect(() => control.getRunTrace({ ...input, afterSeq: -1 })).toThrow();
    expect(() => control.getRunTrace({ ...input, topicId: "topic_peer_secret" })).toThrow();
    const otherSubject = await control.createBot({ name: "Second", agent: "codex", workspace: "backend" });
    const otherGroup = await control.createGroup({ title: "Other", botIds: [bot.id, otherSubject.id] });
    const other = await control.createGroupTopic(otherGroup.id, "Other", { workspace: "backend", isolation: "shared" });
    expect(() => control.getRunTrace({ ...input, topicId: other.id })).toThrow();
    const direct = await control.promptConversation({ conversationId: createDirectConversationId(bot.id),
      topicId: createDirectTopicId(bot.id), requestId: "direct-scope", text: "hello" });
    const directDetail = control.getRunDetailsBatch({ conversationId: direct.conversationId, topicId: direct.topicId, runIds: [direct.run.id] });
    expect(directDetail.runs[0]?.id).toBe(direct.run.id);
    const directMember = control.getRun(direct.run.id).memberTurns[0]!;
    expect(control.getRunTrace({ conversationId: direct.conversationId, topicId: direct.topicId,
      runId: direct.run.id, memberTurnId: directMember.id, attempt: directMember.attempt })).toEqual({
      memberTurnId: directMember.id, attempt: directMember.attempt,
      recordingState: "unavailable", completenessReason: "not-recorded", events: [], hasMore: false,
    });
    expect(() => control.getRunTrace({ ...input, conversationId: "conversation_missing", topicId: direct.topicId })).toThrow();
    expect(control.getRun(direct.run.id).id).toBe(direct.run.id);
  } finally { await runtime.shutdown(); }
});

test("dedicated policy Control operation accepts a durable effective ceiling and preserves ingress authority", async () => {
  const { control, runtime, origins, config } = await wire();
  config.transport.adapterVersions = { claude: "0.78.0" };
  try {
    const bot = await control.createBot({ name: "Reviewer", agent: "claude", workspace: "backend" });
    const input = { conversationId: createDirectConversationId(bot.id), topicId: createDirectTopicId(bot.id),
      requestId: "policy-human", text: "review", memberPolicies: [{ botId: bot.id, filesystem: "read-only" as const }] };
    const accepted = await conversationKernel(control).promptConversationWithPolicyFromHumanIngress(input,
      { chatKey: "relay:account", senderId: "owner", accountId: "account", isOwner: true });
    expect(accepted.memberTurn).toMatchObject({ effect: "read-only", effectProvenance: "declared-enforced" });
    await waitUntil(() => control.getRun(accepted.run.id).state === "completed");
    expect(origins).toEqual(["human"]);
    expect((await control.promptConversationWithPolicy(input)).reused).toBe(true);
    const publicView = asPublicControl(control);
    expect("promptConversationWithPolicyFromHumanIngress" in publicView).toBe(false);
    expect(typeof publicView.promptConversationWithPolicy).toBe("function");
  } finally { await runtime.shutdown(); }
});

test("public policy prompts keep attachments through durable accept and execution", async () => {
  const received: ChatRequest[] = [];
  const { control, runtime, dir } = await wire({ autoKick: false, chat: async request => { received.push(request); return { text: "reviewed" }; } });
  try {
    const bot = await control.createBot({ name: "Reviewer", agent: "codex", workspace: "backend" });
    const media: PromptAttachmentRef[] = [{ id: "document", filePath: join(dir, "uploads", "report.txt"), fileName: "report.txt", mimeType: "text/plain", kind: "file", size: 8 }];
    const input = { conversationId: createDirectConversationId(bot.id), topicId: createDirectTopicId(bot.id), requestId: "policy-media", text: "", media,
      memberPolicies: [{ botId: bot.id, filesystem: "read-write" as const }] };
    const accepted = await asPublicControl(control).promptConversationWithPolicy(input);
    expect(runtime.store.getMessage(accepted.message.id)?.media).toEqual(media);
    expect(accepted.message.attachments).toEqual([{ id: "document", filename: "report.txt", mimeType: "text/plain", kind: "file", size: 8 }]);
    await expect(control.promptConversationWithPolicy({ ...input, media: [] })).rejects.toMatchObject({ code: "request_payload_conflict" });
    await runtime.kick();
    await waitUntil(() => control.getRun(accepted.run.id).state === "completed");
    expect(received).toHaveLength(1);
    expect(received[0]!.media).toMatchObject([{ filePath: media[0]!.filePath, kind: "file", fileName: "report.txt", source: { messageId: "document" } }]);
    expect((await control.promptConversationWithPolicy(input)).reused).toBe(true);
  } finally { await runtime.shutdown(); }
});

for (const groupPrompt of [false, true]) {
  test(`${groupPrompt ? "Group" : "Direct"} durable accept validates media before writing a request`, async () => {
    const { control, runtime, dir } = await wire({ autoKick: false });
    try {
      const bot = await control.createBot({ name: "Reviewer", agent: "codex", workspace: "backend" });
      let conversationId = createDirectConversationId(bot.id);
      let topicId = createDirectTopicId(bot.id);
      if (groupPrompt) {
        const other = await control.createBot({ name: "Tester", agent: "codex", workspace: "backend" });
        const group = await control.createGroup({ title: "Media", botIds: [bot.id, other.id] });
        conversationId = group.id;
        topicId = (await control.createGroupTopic(group.id, "Uploads", { workspace: "backend", isolation: "shared" })).id;
      }
      const ref: PromptAttachmentRef = { id: "upload", filePath: join(dir, "uploads", "file.txt"), fileName: "file.txt", mimeType: "text/plain", kind: "file", size: 10 * 1024 * 1024 };
      const input = { conversationId, topicId, requestId: "limits", text: "", target: { botId: bot.id } };
      for (const media of [[{ ...ref, size: ref.size + 1 }], Array.from({ length: 6 }, () => ref), [{ ...ref, filePath: "" }]]) {
        await expect(runtime.runs.acceptConversationPrompt({ ...input, media })).rejects.toMatchObject({ code: "invalid-media" });
      }
      expect(runtime.store.listMessages({ conversationId, topicId, limit: 10 })).toEqual([]);
      const media = Array.from({ length: 5 }, (_, index) => ({ ...ref, id: `upload-${index}` }));
      const accepted = await asPublicControl(control).promptConversation({ ...input, media });
      expect(runtime.store.getMessage(accepted.message.id)?.media).toEqual(media);
      expect(accepted.message.attachments).toHaveLength(5);
    } finally { await runtime.shutdown(); }
  });
}

test("policy Control rejects unsupported adapter and forged proof before creating a Run", async () => {
  const { control, runtime } = await wire({ autoKick: false });
  try {
    const bot = await control.createBot({ name: "Reviewer", agent: "codex", workspace: "backend" });
    const input = { conversationId: createDirectConversationId(bot.id), topicId: createDirectTopicId(bot.id),
      requestId: "unsupported", text: "do not edit", memberPolicies: [{ botId: bot.id, filesystem: "read-only" as const }] };
    await expect(control.promptConversationWithPolicy(input)).rejects.toMatchObject({ code: "effect_policy_unsupported" });
    await expect(control.promptConversationWithPolicy({ ...input,
      memberPolicies: [{ ...input.memberPolicies[0], effectProvenance: "declared-enforced" }] } as never))
      .rejects.toMatchObject({ code: "invalid-effect-policy" });
    expect(control.listTopicRuns(input.conversationId, input.topicId).runs).toHaveLength(0);
  } finally { await runtime.shutdown(); }
});

test("Bot CRUD is a BotService DTO wrapper and rename keeps product IDs", async () => {
  const { control } = await wire({ autoKick: false });
  const created = await control.createBot({
    name: "Reviewer",
    agent: "codex",
    workspace: "backend",
    instructions: "Focus on races.",
  });
  expect(created.id.startsWith("bot_")).toBe(true);
  expect(control.listBots()).toEqual([expect.objectContaining({ id: created.id, name: "Reviewer" })]);
  expect(control.getBot(created.id).instructions).toBe("Focus on races.");
  expect(control.listConversations().map((row) => row.botId)).toEqual([created.id]);
  expect(control.listConversations({ botId: created.id })[0]?.id).toBe(
    createDirectConversationId(created.id),
  );

  const conversationId = createDirectConversationId(created.id);
  const topicId = createDirectTopicId(created.id);
  const detail = control.getConversation(conversationId);
  expect(detail.id).toBe(conversationId);
  expect(detail.botId).toBe(created.id);
  expect(detail.topics[0]?.id).toBe(topicId);

  const renamed = await control.updateBot(created.id, { name: "Senior Reviewer" });
  expect(renamed.id).toBe(created.id);
  expect(renamed.name).toBe("Senior Reviewer");
  expect(control.getConversation(conversationId).id).toBe(conversationId);
  expect(control.getConversation(conversationId).title).toBe("Senior Reviewer");
  expect(control.listTopics(conversationId)[0]?.id).toBe(topicId);

  const accepted = await control.promptConversation({
    conversationId,
    topicId,
    requestId: "req-rename",
    text: "review this",
  });
  expect(accepted.run.conversationId).toBe(conversationId);
  expect(accepted.run.topicId).toBe(topicId);
  expect(accepted.memberTurn.botId).toBe(created.id);
});

test("Direct Topic summaries expose the sticky effective execution target", async () => {
  const { control, runtime } = await wire();
  try {
    const bot = await control.createBot({ name: "Reviewer", agent: "codex", workspace: "backend", executionInstanceId: "remote" });
    const conversationId = createDirectConversationId(bot.id);
    const topicId = createDirectTopicId(bot.id);
    expect(control.listTopics(conversationId)[0]?.effectiveTarget).toEqual({ instanceId: "remote", agent: "codex" });

    await control.setTopicSwitchIntent(conversationId, topicId, { instanceId: "local", agent: "claude" });
    const accepted = await control.promptConversation({ conversationId, topicId, requestId: "effective-target", text: "switch" });
    expect(accepted.run.id).toBeTruthy();
    await waitUntil(() => control.listTopics(conversationId)[0]?.effectiveTarget?.agent === "claude");
    expect(control.listTopics(conversationId)[0]?.effectiveTarget).toEqual({ agent: "claude" });

    await control.setTopicSwitchIntent(conversationId, topicId, { instanceId: "remote-b", agent: "claude" });
    const remote = await control.promptConversation({ conversationId, topicId, requestId: "effective-remote", text: "remote" });
    await waitUntil(() => control.listTopics(conversationId)[0]?.effectiveTarget?.instanceId === "remote-b");
    const next = await control.promptConversation({ conversationId, topicId, requestId: "effective-remote-next", text: "still remote" });
    expect(control.getRun(next.run.id).profileSnapshot.execution.executionInstanceId).toBe("remote-b");
    expect(remote.run.id).toBeTruthy();

    const omitted = await control.setTopicSwitchIntent(conversationId, topicId, { agent: "codex" });
    expect(omitted.target).toEqual({ agent: "codex" });
    await control.cancelTopicSwitchIntent(conversationId, topicId, omitted.revision);
    await expect(control.setTopicSwitchIntent(conversationId, topicId, { agent: "codex", model: "" })).rejects.toThrow("non-empty");
    const reset = await control.setTopicSwitchIntent(conversationId, topicId, { agent: "codex", resetModel: true });
    expect(reset.target).toEqual({ agent: "codex", resetModel: true });
    await expect(control.setTopicSwitchIntent(conversationId, topicId, { agent: "codex", model: "gpt-5", resetModel: true })).rejects.toThrow("both set and reset");
  } finally {
    await runtime.shutdown();
  }
});

test("public requestId retry returns the same Run even after disable and deleting", async () => {
  const { control, runtime } = await wire({ autoKick: false });
  const bot = await control.createBot({ name: "Reviewer", agent: "codex", workspace: "backend" });
  const conversationId = createDirectConversationId(bot.id);
  const topicId = createDirectTopicId(bot.id);
  const first = await control.promptConversation({
    conversationId,
    topicId,
    requestId: "req-dup",
    text: "hello",
  });
  await control.updateBot(bot.id, { enabled: false });
  const retry = await control.promptConversation({
    conversationId,
    topicId,
    requestId: "req-dup",
    text: "hello",
  });
  expect(retry.reused).toBe(true);
  expect(retry.run.id).toBe(first.run.id);
  expect(retry.message.id).toBe(first.message.id);
  expect(retry.memberTurn.id).toBe(first.memberTurn.id);

  await control.updateBot(bot.id, { enabled: true });
  runtime.store.markConversationDeleting(conversationId, NOW);
  const retryDeleting = await control.promptConversation({
    conversationId,
    topicId,
    requestId: "req-dup",
    text: "hello",
  });
  expect(retryDeleting.run.id).toBe(first.run.id);

  await expect(control.promptConversation({
    conversationId,
    topicId,
    requestId: "req-new",
    text: "later",
  })).rejects.toMatchObject({ code: "conversation_deleting" });
});

test("history uses Topic seq cursors and does not duplicate the final assistant message", async () => {
  const { control } = await wire({ autoKick: true });
  const bot = await control.createBot({ name: "Reviewer", agent: "codex", workspace: "backend" });
  const conversationId = createDirectConversationId(bot.id);
  const topicId = createDirectTopicId(bot.id);
  const accepted = await control.promptConversation({
    conversationId,
    topicId,
    requestId: "req-hist",
    text: "hello",
  });
  await waitUntil(() => control.getRun(accepted.run.id).state === "completed");
  const page = control.conversationHistory({ conversationId, topicId, afterSeq: 0, limit: 50 });
  expect(page.messages.map((m) => [m.seq, m.role, m.content])).toEqual([
    [1, "human", "hello"],
    [2, "bot", "assistant-reply"],
  ]);
  expect(page.oldestSeq).toBe(1);
  expect(page.newestSeq).toBe(2);
  expect(page.hasMoreBefore).toBe(false);
  expect(page.hasMoreAfter).toBe(false);
  const replay = control.conversationHistory({ conversationId, topicId, afterSeq: 1, limit: 50 });
  expect(replay.messages).toEqual([expect.objectContaining({ seq: 2, role: "bot", content: "assistant-reply" })]);
  expect(replay.hasMoreBefore).toBe(true);
});

test("history direction cannot be combined with seq cursors", async () => {
  const { control } = await wire({ autoKick: false });
  const bot = await control.createBot({ name: "Reviewer", agent: "codex", workspace: "backend" });
  const conversationId = createDirectConversationId(bot.id);
  const topicId = createDirectTopicId(bot.id);
  await control.promptConversation({ conversationId, topicId, requestId: "req-page", text: "hello" });
  expect(() => control.conversationHistory({ conversationId, topicId, beforeSeq: 5, limit: 2, direction: "newest-first" }))
    .toThrow(/direction/);
  expect(() => control.conversationHistory({ conversationId, topicId, afterSeq: 1, limit: 2, direction: "oldest-first" }))
    .toThrow(/direction/);
});

test("history newest-first tail reaches messages beyond the first page", async () => {
  const { control } = await wire({ autoKick: false });
  const bot = await control.createBot({ name: "Reviewer", agent: "codex", workspace: "backend" });
  const conversationId = createDirectConversationId(bot.id);
  const topicId = createDirectTopicId(bot.id);
  const totalPrompts = 30;
  for (let index = 0; index < totalPrompts; index += 1) {
    await control.promptConversation({
      conversationId,
      topicId,
      requestId: `req-tail-${index}`,
      text: `hello ${index}`,
    });
  }
  const firstPage = control.conversationHistory({ conversationId, topicId, limit: 20 });
  expect(firstPage.messages.map((m) => m.seq)).toEqual(
    Array.from({ length: 20 }, (_, index) => index + 1),
  );
  expect(firstPage.hasMoreAfter).toBe(true);
  expect(firstPage.hasMoreBefore).toBe(false);
  const tail = control.conversationHistory({ conversationId, topicId, limit: 20, direction: "newest-first" });
  expect(tail.messages.map((m) => m.seq)).toEqual(
    Array.from({ length: 20 }, (_, index) => index + 11),
  );
  expect(tail.oldestSeq).toBe(11);
  expect(tail.newestSeq).toBe(30);
  expect(tail.hasMoreBefore).toBe(true);
  expect(tail.hasMoreAfter).toBe(false);
  const older = control.conversationHistory({ conversationId, topicId, beforeSeq: tail.oldestSeq, limit: 20 });
  expect(older.messages.map((m) => m.seq)).toEqual(
    Array.from({ length: 10 }, (_, index) => index + 1),
  );
  expect(older.hasMoreBefore).toBe(false);
});

test("topic runs list only that Topic and preserves newest run identity", async () => {
  const { control } = await wire({ autoKick: false });
  const bot = await control.createBot({ name: "Reviewer", agent: "codex", workspace: "backend" });
  const conversationId = createDirectConversationId(bot.id);
  const topicA = createDirectTopicId(bot.id);
  const topicB = (await control.createTopic(conversationId, "other")).id;
  const runA = await control.promptConversation({ conversationId, topicId: topicA, requestId: "req-a", text: "first" });
  const runB = await control.promptConversation({ conversationId, topicId: topicB, requestId: "req-b", text: "second" });
  const listedA = control.listTopicRuns(conversationId, topicA);
  const listedB = control.listTopicRuns(conversationId, topicB);
  expect(listedA.runs.map((run) => run.id)).toEqual([runA.run.id]);
  expect(listedB.runs.map((run) => run.id)).toEqual([runB.run.id]);
  expect(listedA.runs[0]).toMatchObject({ requestId: "req-a", state: "queued" });
  expect(listedA.activeRunId).toBe(runA.run.id);
  expect(listedB.activeRunId).toBe(runB.run.id);
});

test("topic runs list prefers the executing Run and otherwise the oldest queued Run", async () => {
  const { control, runtime } = await wire({ autoKick: false });
  const bot = await control.createBot({ name: "Reviewer", agent: "codex", workspace: "backend" });
  const conversationId = createDirectConversationId(bot.id);
  const topicId = createDirectTopicId(bot.id);
  const first = await control.promptConversation({ conversationId, topicId, requestId: "req-first", text: "first" });
  const second = await control.promptConversation({ conversationId, topicId, requestId: "req-second", text: "second" });
  const third = await control.promptConversation({ conversationId, topicId, requestId: "req-third", text: "third" });
  // Simulate execution ownership: claim the oldest durable dispatch, then mark
  // it started so the oldest Run is executing while later accepts stay queued.
  const dispatch = runtime.store.getDispatchForRun(first.run.id)!;
  const claimed = runtime.store.claimNextDispatch({
    authorityEpoch: runtime.authorityEpoch,
    now: NOW,
    owner: "test-owner",
    leaseExpiresAt: "2026-09-16T12:01:00.000Z",
  });
  expect(claimed?.run.id).toBe(first.run.id);
  runtime.store.markExecutionStarted({
    dispatchId: dispatch.id,
    owner: "test-owner",
    generation: claimed!.dispatch.generation,
    runId: first.run.id,
    memberTurnId: runtime.store.listMemberTurns(first.run.id)[0]!.id,
    sessionAlias: "alias",
    logicalSessionId: "logical",
    sourceTurnId: "source",
    now: NOW,
  });
  const listed = control.listTopicRuns(conversationId, topicId);
  expect(listed.runs.map((run) => run.id)).toEqual([first.run.id, second.run.id, third.run.id]);
  expect(listed.activeRunId).toBe(first.run.id);
  // Complete (not cancel) the executing Run directly in durable state: a
  // cancel would kick the dispatcher and drain the queued Runs in this test
  // wire, hiding the oldest-queued-next assertion.
  runtime.store.completeExecution({
    runId: first.run.id,
    memberTurnId: runtime.store.listMemberTurns(first.run.id)[0]!.id,
    botId: bot.id,
    content: "done",
    sourceTurn: { sessionAlias: "alias", turnId: "source" },
    now: NOW,
  });
  const afterComplete = control.listTopicRuns(conversationId, topicId);
  expect(afterComplete.activeRunId).toBe(second.run.id);
});

test("prompt accept returns the topic-wide owner, not just the accepted Run", async () => {
  const { control } = await wire({ autoKick: false });
  const bot = await control.createBot({ name: "Reviewer", agent: "codex", workspace: "backend" });
  const conversationId = createDirectConversationId(bot.id);
  const topicId = createDirectTopicId(bot.id);
  const first = await control.promptConversation({ conversationId, topicId, requestId: "req-first", text: "first" });
  const second = await control.promptConversation({ conversationId, topicId, requestId: "req-second", text: "second" });
  // Both accepts are queued, so the oldest durable Run still owns the Topic:
  // the second accept must name the first Run as the topic-wide owner.
  expect(first.activeRunId).toBe(first.run.id);
  expect(first.activeRun?.id).toBe(first.run.id);
  expect(second.run.id).not.toBe(first.run.id);
  expect(second.activeRunId).toBe(first.run.id);
  expect(second.activeRun?.id).toBe(first.run.id);
});

test("topic runs list bounds the returned page while keeping durable active selection", async () => {
  const { control } = await wire({ autoKick: false });
  const bot = await control.createBot({ name: "Reviewer", agent: "codex", workspace: "backend" });
  const conversationId = createDirectConversationId(bot.id);
  const topicId = createDirectTopicId(bot.id);
  for (let index = 0; index < 5; index += 1) {
    await control.promptConversation({ conversationId, topicId, requestId: `req-${index}`, text: `text ${index}` });
  }
  const page = control.listTopicRuns(conversationId, topicId, 2);
  expect(page.runs).toHaveLength(2);
  expect(page.runs.map((run) => run.requestId)).toEqual(["req-3", "req-4"]);
  // Paging bounds the transport payload, never the active identity: the
  // oldest queued Run stays the durable owner even outside the newest page.
  expect(page.activeRunId).toBe(page.activeRun?.id);
  expect(page.activeRun).toMatchObject({ requestId: "req-0", state: "queued" });
});

test("topic runs list reports no active run after completion and newest active after multiple prompts", async () => {
  const { control } = await wire({ autoKick: true, chat: async () => ({ text: "done" }) });
  const bot = await control.createBot({ name: "Reviewer", agent: "codex", workspace: "backend" });
  const conversationId = createDirectConversationId(bot.id);
  const topicId = createDirectTopicId(bot.id);
  const first = await control.promptConversation({ conversationId, topicId, requestId: "req-first", text: "first" });
  await waitUntil(() => control.getRun(first.run.id).state === "completed");
  const idle = control.listTopicRuns(conversationId, topicId);
  expect(idle.runs.map((run) => run.id)).toEqual([first.run.id]);
  expect(idle.activeRunId).toBeUndefined();
});

test("exact run cancel only affects that Run", async () => {
  const { control } = await wire({ autoKick: false });
  const bot = await control.createBot({ name: "Reviewer", agent: "codex", workspace: "backend" });
  const conversationId = createDirectConversationId(bot.id);
  const topicA = createDirectTopicId(bot.id);
  const topicB = (await control.createTopic(conversationId, "other")).id;
  const runA = await control.promptConversation({
    conversationId,
    topicId: topicA,
    requestId: "req-a",
    text: "first",
  });
  const runB = await control.promptConversation({
    conversationId,
    topicId: topicB,
    requestId: "req-b",
    text: "second",
  });
  const cancelled = await control.cancelRun(runA.run.id);
  expect(cancelled.state).toBe("cancelled");
  expect(control.getRun(runB.run.id).state).not.toBe("cancelled");
  expect(control.getRun(runA.run.id).state).toBe("cancelled");
});

test("PublicControlService cancels one member, validates its Run, and preserves stop-all", async () => {
  const { control, runtime } = await wire({ autoKick: false });
  try {
    const publicControl = asPublicControl(control);
    const leader = await publicControl.createBot({ name: "Leader", agent: "codex", workspace: "backend" });
    const worker = await publicControl.createBot({ name: "Worker", agent: "codex", workspace: "backend" });
    const group = await publicControl.createGroup({ title: "Scoped cancellation", botIds: [leader.id, worker.id] });
    const topic = await publicControl.createGroupTopic(group.id, "Review", { workspace: "backend", isolation: "shared-single-writer" });
    const accepted = await publicControl.promptConversation({
      conversationId: group.id, topicId: topic.id, requestId: "scoped-public", text: "review",
      target: { mode: "members", botIds: [leader.id, worker.id] },
    });
    const other = await publicControl.promptConversation({
      conversationId: group.id, topicId: topic.id, requestId: "other-public", text: "other",
      target: { botId: worker.id },
    });
    const leaderTurn = accepted.memberTurns!.find((turn) => turn.botId === leader.id)!;
    const workerTurn = accepted.memberTurns!.find((turn) => turn.botId === worker.id)!;
    runtime.dispatcher.stop();
    await expect(publicControl.cancelMemberTurn(other.run.id, leaderTurn.id))
      .rejects.toMatchObject({ code: "run_member_mismatch" });
    expect(control.getRun(accepted.run.id).memberTurns.every((turn) => turn.state === "queued")).toBe(true);
    const detail = await publicControl.cancelMemberTurn(accepted.run.id, leaderTurn.id);
    expect(detail.id).toBe(accepted.run.id);
    expect(detail.memberTurns.find((turn) => turn.id === leaderTurn.id)?.state).toBe("cancelled");
    expect(detail.memberTurns.find((turn) => turn.id === workerTurn.id)?.state).toBe("queued");
    expect(detail.state).not.toBe("cancelled");
    expect(runtime.store.getRun(accepted.run.id)?.cancellationReason).toBeUndefined();
    const stopped = await publicControl.cancelRun(accepted.run.id);
    expect(stopped.memberTurns.every((turn) => turn.state === "cancelled")).toBe(true);
    expect(stopped.state).toBe("cancelled");
    expect(control.getRun(other.run.id).memberTurns[0]?.state).toBe("queued");
    await expect(publicControl.cancelMemberTurn(accepted.run.id, "missing-member"))
      .rejects.toMatchObject({ code: "member_turn_not_found" });
  } finally {
    await runtime.shutdown();
  }
});

test("Direct prompt refuses Group-shaped structured targets instead of silently routing to the owning Bot", async () => {
  const { control } = await wire({ autoKick: false });
  const bot = await control.createBot({ name: "Reviewer", agent: "codex", workspace: "backend" });
  const conversationId = createDirectConversationId(bot.id);
  for (const target of [
    { mode: "members", botIds: [bot.id] },
    { mode: "members", botIds: ["some-other-bot"] },
    { mode: "everyone" },
    { mode: "automatic" },
  ]) {
    await expect(control.promptConversation({
      conversationId,
      requestId: `req-structured-${JSON.stringify(target)}`,
      text: "hello",
      target,
    })).rejects.toMatchObject({ code: "conversation_target_mismatch" });
  }
  // The refusal must not consume or shadow the (conversation, topic, request)
  // identity space: a legitimate later Direct prompt still works.
  const accepted = await control.promptConversation({
    conversationId,
    requestId: "req-after-refusal",
    text: "hello",
  });
  expect(accepted.memberTurn.botId).toBe(bot.id);
});

test("public Control facade rejects a malformed target instead of silently rewriting the route", async () => {
  // The sanitizer used to DROP an invalid target. For Group that degraded
  // into target_required; for Direct it failed OPEN — an absent target is
  // legal there, so {botId: owningBot, mode: "automatic"} executed the
  // owning bot as an unstructured Direct prompt. A target that is present
  // but not exactly one variant must throw typed invalid-target at the
  // public boundary for BOTH conversation kinds.
  const { control } = await wire({ autoKick: false });
  const publicControl = asPublicControl(control);
  const bot = await control.createBot({ name: "Reviewer", agent: "codex", workspace: "backend" });
  const conversationId = createDirectConversationId(bot.id);
  const malformed = [
    { botId: bot.id, mode: "automatic" },
    { botId: bot.id, mode: "members", botIds: [bot.id] },
    { botId: bot.id, botIds: [bot.id] },
    { mode: "automatic", botIds: [bot.id] },
    { mode: "members", botIds: [bot.id, 42] },
    { mode: "bogus" },
    { botId: 42 },
    {},
  ] as const;
  for (const target of malformed) {
    await expect(publicControl.promptConversation({
      conversationId,
      requestId: `req-public-malformed-${JSON.stringify(target)}`,
      text: "hello",
      target: target as never,
    })).rejects.toMatchObject({ code: "invalid-target" });
  }
  // A Group conversation gets the same typed refusal from the sanitizer —
  // it must not degrade to target_required either.
  const botB = await control.createBot({ name: "Tester", agent: "codex", workspace: "backend" });
  const group = await control.createGroup({ title: "Team", botIds: [bot.id, botB.id], leadBotId: bot.id });
  const topic = await control.createGroupTopic(group.id, "Sprint", {
    workspace: "backend",
    isolation: "shared-single-writer",
  });
  await expect(publicControl.promptConversation({
    conversationId: group.id,
    topicId: topic.id,
    requestId: "req-public-group-mixed",
    text: "ship it",
    target: { botId: bot.id, mode: "automatic" } as never,
  })).rejects.toMatchObject({ code: "invalid-target" });
  // None of the rejected shapes may have consumed durable state: the same
  // requestIds now succeed for well-formed prompts.
  const acceptedDirect = await publicControl.promptConversation({
    conversationId,
    requestId: "req-public-after-malformed",
    text: "hello",
  });
  expect(acceptedDirect.memberTurn.botId).toBe(bot.id);
  const acceptedGroup = await publicControl.promptConversation({
    conversationId: group.id,
    topicId: topic.id,
    requestId: "req-public-group-mixed",
    text: "ship it",
    target: { mode: "members", botIds: [bot.id, botB.id] },
  });
  expect(acceptedGroup.memberTurns?.map((turn) => turn.botId)).toEqual([bot.id, botB.id]);
});

test("Direct target must match the Conversation Bot and cannot inject a hidden alias", async () => {
  const { control } = await wire({ autoKick: false });
  const bot = await control.createBot({ name: "Reviewer", agent: "codex", workspace: "backend" });
  const other = await control.createBot({ name: "Other", agent: "codex", workspace: "backend" });
  const conversationId = createDirectConversationId(bot.id);
  const topicId = createDirectTopicId(bot.id);
  await expect(control.promptConversation({
    conversationId,
    requestId: "req-target",
    text: "hello",
    target: { botId: other.id },
  })).rejects.toMatchObject({ code: "conversation_target_mismatch" });

  const accepted = await control.promptConversation({
    conversationId,
    topicId,
    requestId: "req-ok",
    text: "hello",
    target: { botId: bot.id },
  });
  expect(accepted.memberTurn.botId).toBe(bot.id);
});

test("turn events carry exact Conversation/Run/MemberTurn join identity", async () => {
  const { control, seen } = await wire({ autoKick: true });
  const bot = await control.createBot({ name: "Reviewer", agent: "codex", workspace: "backend" });
  const conversationId = createDirectConversationId(bot.id);
  const topicId = createDirectTopicId(bot.id);
  const accepted = await control.promptConversation({
    conversationId,
    topicId,
    requestId: "req-join",
    text: "hello",
  });
  await waitUntil(() => control.getRun(accepted.run.id).state === "completed");
  const started = seen.find((event) => event.type === "turn-started");
  expect(started?.type === "turn-started" ? started.conversation : undefined).toMatchObject({
    conversationId,
    topicId,
    botId: bot.id,
    runId: accepted.run.id,
    memberTurnId: accepted.memberTurn.id,
    attempt: accepted.memberTurn.attempt,
    sourceTurnId: control.getRun(accepted.run.id).memberTurns[0]?.promptRequestId,
  });
  expect(started?.type === "turn-started" ? started.promptRequestId : undefined).toBe(
    control.getRun(accepted.run.id).memberTurns[0]?.promptRequestId,
  );
  const memberStarted = seen.find((event) => event.type === "member-turn-started");
  expect(memberStarted?.type === "member-turn-started" ? memberStarted.memberTurn.id : undefined)
    .toBe(accepted.memberTurn.id);
});

test("deleteBot stays fail-closed on controller residue cross-kind to a Direct root", async () => {
  const { control, state, sessions } = await wire({ autoKick: false });
  const bot = await control.createBot({ name: "Reviewer", agent: "codex", workspace: "backend" });
  const conversationId = createDirectConversationId(bot.id);
  const topicId = createDirectTopicId(bot.id);
  state.sessions.controller_direct = {
    alias: "controller_direct",
    agent: "codex",
    workspace: "backend",
    transport_session: "backend:controller_direct",
    logical_session_id: "11111111-1111-4111-8111-111111111111",
    created_at: "2026-09-16T12:00:00.000Z",
    last_used_at: "2026-09-16T12:00:00.000Z",
    owner: { kind: "group-controller", bindingId: "missing_binding", conversationId, topicId },
  };
  await expect(control.deleteBot(bot.id)).rejects.toMatchObject({ code: "bot_in_use" });
  // Bot root, hidden session, and zero physical release: the cleanup root
  // survives for the operator instead of orphaning.
  expect(state.bots[bot.id]).toBeDefined();
  expect(sessions.getLogicalSessionRecord("controller_direct")?.alias).toBe("controller_direct");
});

test("deleteBot stays fail-closed while durable ownership exists", async () => {
  const { control } = await wire({ autoKick: false });
  const bot = await control.createBot({ name: "Reviewer", agent: "codex", workspace: "backend" });
  await control.promptConversation({
    conversationId: createDirectConversationId(bot.id),
    topicId: createDirectTopicId(bot.id),
    requestId: "req-own",
    text: "hello",
  });
  await expect(control.deleteBot(bot.id)).rejects.toBeInstanceOf(BotError);
  await expect(control.deleteBot(bot.id)).rejects.toMatchObject({ code: "bot_in_use" });
});

test("ordinary Sessions list hides bot-direct owners and not brt-looking aliases", async () => {
  const { control, sessions } = await wire({ autoKick: true });
  await sessions.createSession("visible", "codex", "backend");
  await sessions.createSession("brt_looks_hidden", "codex", "backend");
  const bot = await control.createBot({ name: "Reviewer", agent: "codex", workspace: "backend" });
  const accepted = await control.promptConversation({
    conversationId: createDirectConversationId(bot.id),
    topicId: createDirectTopicId(bot.id),
    requestId: "req-hide",
    text: "hello",
  });
  await waitUntil(() => control.getRun(accepted.run.id).state === "completed");
  const listed = await sessions.listSessions("wx:user");
  const aliases = listed.map((row) => row.alias);
  expect(aliases).toContain("visible");
  expect(aliases).toContain("brt_looks_hidden");
  expect(aliases.some((alias) => alias.startsWith("brt_") && alias !== "brt_looks_hidden")).toBe(false);
  const ownedAlias = Object.keys(
    (sessions as unknown as { state: { sessions: Record<string, { owner?: { kind?: string }; alias: string }> } }).state.sessions,
  ).find((alias) => sessions.getLogicalSessionRecord(alias)?.owner?.kind === "bot-direct");
  expect(ownedAlias).toBeTruthy();
  expect(aliases).not.toContain(ownedAlias);
  expect(control.listSessions("wx:user").map((row) => row.alias)).toEqual(
    expect.arrayContaining(["visible", "brt_looks_hidden"]),
  );
  expect(control.listSessions("wx:user").map((row) => row.alias)).not.toContain(ownedAlias);

  await expect(control.prompt({
    chatKey: "wx:user",
    sessionAlias: ownedAlias!,
    text: "drive hidden",
    senderId: "user",
  })).rejects.toBeInstanceOf(ConversationError);
});

test("owner metadata, not alias prefix, is the hide rule", async () => {
  const { sessions, control } = await wire({ autoKick: false });
  await sessions.createSession("brt_not_owned", "codex", "backend");
  await sessions.createSession("normal", "codex", "backend", {
    owner: createBotDirectOwner({
      bindingId: "bind_x",
      botId: "bot_x",
      conversationId: "conversation_x",
      topicId: "topic_x",
    }),
  });
  const listed = await sessions.listSessions("wx:user");
  expect(listed.map((row) => row.alias)).toEqual(["brt_not_owned"]);
  expect(control.listSessions("wx:user").map((row) => row.alias)).toEqual(["brt_not_owned"]);
});

test("public APIs fail closed after production shutdown", async () => {
  const { control, runtime, state } = await wire({ autoKick: false });
  const bot = await control.createBot({ name: "Reviewer", agent: "codex", workspace: "backend" });
  const botsBefore = structuredClone(state.bots);
  const conversationsBefore = structuredClone(state.conversations);
  const topicsBefore = structuredClone(state.conversation_topics);
  await runtime.shutdown();
  await expect(control.createBot({ name: "Later", agent: "codex", workspace: "backend" }))
    .rejects.toMatchObject({ code: "runtime_closed" });
  await expect(control.updateBot(bot.id, { name: "Senior" }))
    .rejects.toMatchObject({ code: "runtime_closed" });
  await expect(control.deleteBot(bot.id))
    .rejects.toMatchObject({ code: "runtime_closed" });
  await expect(control.createTopic(createDirectConversationId(bot.id), "extra"))
    .rejects.toMatchObject({ code: "runtime_closed" });
  await expect(control.promptConversation({
    conversationId: createDirectConversationId(bot.id),
    topicId: createDirectTopicId(bot.id),
    requestId: "req-closed",
    text: "hello",
  })).rejects.toMatchObject({ code: "runtime_closed" });
  await expect(control.cancelRun("run_missing")).rejects.toMatchObject({ code: "runtime_closed" });
  await expect(control.cancelMemberTurn("run_missing", "member_missing")).rejects.toMatchObject({ code: "runtime_closed" });
  expect(() => control.conversationHistory({
    conversationId: createDirectConversationId(bot.id),
    topicId: createDirectTopicId(bot.id),
  })).toThrow(/closed/);
  expect(() => control.listBots()).toThrow(/closed/);
  expect(() => control.listConversations()).toThrow(/closed/);
  expect(state.bots).toEqual(botsBefore);
  expect(state.conversations).toEqual(conversationsBefore);
  expect(state.conversation_topics).toEqual(topicsBefore);
  await expect(runtime.bots.createBot({ name: "Direct", agent: "codex", workspace: "backend" }))
    .rejects.toMatchObject({ code: "runtime_closed" });
  expect(state.bots).toEqual(botsBefore);
});

test("public Run DTO keeps indeterminate instead of mapping it to failed", async () => {
  const { toConversationRun } = await import("../../../src/control/conversation-control-dtos");
  const dto = toConversationRun({
    id: "run_1",
    conversationId: "conversation_1",
    topicId: "topic_1",
    requestMessageId: "cmsg_1",
    requestId: "req",
    mode: "explicit",
    state: "indeterminate",
    completionReason: "unproven_side_effects",
    generation: 1,
    maxMemberTurns: 8,
    consumedMemberTurns: 1,
    failedBotIds: [],
    unavailableBotIds: [],
    profileRevision: 1,
    profileSnapshot: {
      revision: 1,
      capturedAt: NOW,
      presentation: { name: "Reviewer" },
      behavior: {},
      execution: { agent: "codex", workspace: "backend" },
    },
    createdAt: NOW,
  });
  expect(dto.state).toBe("indeterminate");
  expect(dto.completionReason).toBe("unproven_side_effects");
});

test("synthetic Conversation and Topic timestamps stay stable across clock advances", async () => {
  let current = Date.parse(NOW);
  const { control } = await wire({
    autoKick: false,
    now: () => new Date(current),
  });
  const bot = await control.createBot({ name: "Reviewer", agent: "codex", workspace: "backend" });
  const conversationId = createDirectConversationId(bot.id);
  const topicId = createDirectTopicId(bot.id);
  const listed = control.listConversations({ botId: bot.id });
  const detail = control.getConversation(conversationId);
  const topics = control.listTopics(conversationId);
  expect(listed[0]?.id).toBe(conversationId);
  expect(listed[0]?.defaultTopicId).toBe(topicId);
  expect(detail.defaultTopicId).toBe(topicId);
  expect(detail.createdAt).toBe(bot.createdAt);
  expect(topics[0]?.id).toBe(topicId);
  expect(topics[0]?.createdAt).toBe(bot.createdAt);

  current += 60_000;
  expect(control.listConversations({ botId: bot.id })).toEqual(listed);
  expect(control.getConversation(conversationId)).toEqual(detail);
  expect(control.listTopics(conversationId)).toEqual(topics);

  const extra = await control.createTopic(conversationId, "other");
  expect(extra.id).not.toBe(topicId);
  expect(control.getConversation(conversationId).defaultTopicId).toBe(topicId);
  expect(control.listConversations({ botId: bot.id })[0]?.defaultTopicId).toBe(topicId);
});

test("idempotent prompt retry does not re-emit acceptance product events", async () => {
  const { control, seen } = await wire({ autoKick: false });
  const bot = await control.createBot({ name: "Reviewer", agent: "codex", workspace: "backend" });
  const conversationId = createDirectConversationId(bot.id);
  const topicId = createDirectTopicId(bot.id);
  const first = await control.promptConversation({
    conversationId,
    topicId,
    requestId: "req-once",
    text: "hello",
  });
  const messagesAfterFirst = seen.filter((event) => event.type === "conversation-message");
  const queuedAfterFirst = seen.filter(
    (event) => event.type === "conversation-run-changed" && event.run.state === "queued",
  );
  expect(messagesAfterFirst).toHaveLength(1);
  expect(queuedAfterFirst).toHaveLength(1);
  expect(messagesAfterFirst[0]?.type === "conversation-message" ? messagesAfterFirst[0].message.id : undefined)
    .toBe(first.message.id);

  const retry = await control.promptConversation({
    conversationId,
    topicId,
    requestId: "req-once",
    text: "hello",
  });
  expect(retry.reused).toBe(true);
  expect(retry.run.id).toBe(first.run.id);
  expect(retry.message.id).toBe(first.message.id);
  expect(retry.memberTurn.id).toBe(first.memberTurn.id);
  expect(seen.filter((event) => event.type === "conversation-message")).toHaveLength(1);
  expect(seen.filter(
    (event) => event.type === "conversation-run-changed" && event.run.state === "queued",
  )).toHaveLength(1);
});

test("ordinary Session mutations reject bot-direct owners without physical release", async () => {
  const { control, sessions, state, runtime, physical, ordinaryTransportMutations } = await wire({
    autoKick: true,
  });
  const bot = await control.createBot({ name: "Reviewer", agent: "codex", workspace: "backend" });
  const conversationId = createDirectConversationId(bot.id);
  const topicId = createDirectTopicId(bot.id);
  const accepted = await control.promptConversation({
    conversationId,
    topicId,
    requestId: "req-guard",
    text: "hello",
  });
  await waitUntil(() => control.getRun(accepted.run.id).state === "completed");
  const bindingId = createScopedDirectBindingId(conversationId, topicId, bot.id);
  const hiddenAlias = ownedDirectSessionAlias(bindingId);
  expect(sessions.getLogicalSessionRecord(hiddenAlias)?.owner?.kind).toBe("bot-direct");
  const bindingBefore = structuredClone(state.bot_runtime_bindings[bindingId]);
  expect(bindingBefore).toBeTruthy();
  const physicalBefore = { deleteCalls: physical.deleteCalls, releaseCalls: physical.releaseCalls };

  const chatKey = "wx:user";
  const ops: Array<{ name: string; run: () => unknown }> = [
    {
      name: "prompt",
      run: () => control.prompt({ chatKey, sessionAlias: hiddenAlias, text: "drive", senderId: "user" }),
    },
    { name: "remove", run: () => control.removeSession(chatKey, hiddenAlias) },
    { name: "archive", run: () => control.archiveSession(chatKey, hiddenAlias) },
    { name: "unarchive", run: () => control.unarchiveSession(chatKey, hiddenAlias) },
    { name: "rename", run: () => control.setSessionDisplayName(chatKey, hiddenAlias, "nope") },
    { name: "model", run: () => control.setSessionModel(chatKey, hiddenAlias, "gpt") },
    { name: "effort", run: () => control.setSessionEffort(chatKey, hiddenAlias, "high") },
    { name: "getModel", run: () => control.getSessionModel(chatKey, hiddenAlias) },
    { name: "cancelTurn", run: () => control.cancelTurn(chatKey, hiddenAlias) },
    { name: "cancelQueuedItem", run: () => control.cancelQueuedItem(chatKey, hiddenAlias, "item") },
    { name: "clearSession", run: () => control.clearSession(chatKey, hiddenAlias) },
  ];
  for (const op of ops) {
    try {
      await op.run();
      throw new Error(`${op.name} addressed a hidden session`);
    } catch (error) {
      expect(error).toBeInstanceOf(ConversationError);
      expect(error).toMatchObject({ code: "hidden_session" });
    }
    expect(sessions.getLogicalSessionRecord(hiddenAlias)?.owner?.kind).toBe("bot-direct");
    expect(state.bot_runtime_bindings[bindingId]).toEqual(bindingBefore);
    expect(physical.deleteCalls).toBe(physicalBefore.deleteCalls);
    expect(physical.releaseCalls).toBe(physicalBefore.releaseCalls);
    expect(ordinaryTransportMutations).toEqual([]);
  }

  await sessions.createSession("plain", "codex", "backend");
  await control.removeSession(chatKey, "plain");
  expect(ordinaryTransportMutations).toEqual(["remove:plain"]);
  expect(sessions.getLogicalSessionRecord("plain")).toBeNull();
  expect(sessions.getLogicalSessionRecord(hiddenAlias)?.owner?.kind).toBe("bot-direct");

  await runtime.runs.teardownDirectConversation(bot.id);
  expect(sessions.getLogicalSessionRecord(hiddenAlias)).toBeNull();
  expect(state.bot_runtime_bindings[bindingId]).toBeUndefined();
  expect(physical.deleteCalls + physical.releaseCalls).toBeGreaterThan(
    physicalBefore.deleteCalls + physicalBefore.releaseCalls,
  );
});

type _PublicPromptForbidden = Extract<
  keyof PublicControlPromptInput,
  "executionOrigin" | "conversation" | "conversationSeam"
>;
const _publicPromptHasNoAuthority: [_PublicPromptForbidden] extends [never] ? true : false = true;
void _publicPromptHasNoAuthority;

type _PublicServiceForbidden = Extract<
  keyof ControlService,
  | "promptImmediate"
  | "cancelTurnForPromptRequest"
  | "inspectPromptRequest"
  | "cancelQueuedConversationItem"
  | "bindConversationRuntime"
  | "emitConversationProduct"
  | "promptConversationFromHumanIngress"
>;
const _publicServiceHasNoTrustedMethods: [_PublicServiceForbidden] extends [never] ? true : false = true;
void _publicServiceHasNoTrustedMethods;

test("public Control facade cannot mint Conversation execution authority", async () => {
  const { control, sessions, seen, origins } = await wire({ autoKick: true });
  const publicControl = asPublicControl(control);
  expect("promptImmediate" in control).toBe(false);
  expect("cancelTurnForPromptRequest" in control).toBe(false);
  expect("inspectPromptRequest" in control).toBe(false);
  expect("cancelQueuedConversationItem" in control).toBe(false);
  expect("bindConversationRuntime" in control).toBe(false);
  expect("emitConversationProduct" in control).toBe(false);
  expect("promptConversationFromHumanIngress" in control).toBe(false);
  expect((control as { promptImmediate?: unknown }).promptImmediate).toBeUndefined();
  expect((control as { cancelQueuedConversationItem?: unknown }).cancelQueuedConversationItem)
    .toBeUndefined();
  expect("promptImmediate" in publicControl).toBe(false);
  expect((publicControl as { promptImmediate?: unknown }).promptImmediate).toBeUndefined();
  expect(typeof conversationKernel(control).promptImmediate).toBe("function");

  await sessions.createSession("plain", "codex", "backend");
  const bot = await control.createBot({ name: "Reviewer", agent: "codex", workspace: "backend" });
  const accepted = await control.promptConversation({
    conversationId: createDirectConversationId(bot.id),
    topicId: createDirectTopicId(bot.id),
    requestId: "req-public-guard",
    text: "hello",
  });
  await waitUntil(() => control.getRun(accepted.run.id).state === "completed");
  const hiddenAlias = Object.keys(
    (sessions as unknown as { state: { sessions: Record<string, { owner?: { kind?: string }; alias: string }> } }).state.sessions,
  ).find((alias) => sessions.getLogicalSessionRecord(alias)?.owner?.kind === "bot-direct");
  expect(hiddenAlias).toBeTruthy();

  const forged = {
    chatKey: "wx:user",
    sessionAlias: hiddenAlias!,
    text: "drive hidden",
    senderId: "user",
    executionOrigin: "human",
    conversation: {
      conversationId: createDirectConversationId(bot.id),
      topicId: createDirectTopicId(bot.id),
      botId: bot.id,
      runId: accepted.run.id,
      memberTurnId: accepted.memberTurn.id,
    },
    conversationSeam: true,
  };
  await expect(publicControl.prompt(forged as never)).rejects.toMatchObject({ code: "hidden_session" });
  await expect(control.prompt(forged as never)).rejects.toMatchObject({ code: "hidden_session" });
  try {
    publicControl.cancelQueuedItem("wx:user", hiddenAlias!, "item", { conversationSeam: true } as never);
    throw new Error("cancelQueuedItem addressed a hidden session");
  } catch (error) {
    expect(error).toMatchObject({ code: "hidden_session" });
  }

  const before = seen.filter((event) => event.type === "turn-started").length;
  const ordinary = await publicControl.prompt({
    chatKey: "wx:user",
    sessionAlias: "plain",
    text: "ok",
    senderId: "user",
    ...({ executionOrigin: "orchestration" } as object),
  } as PublicControlPromptInput);
  expect(ordinary.ok).toBe(true);
  expect(origins.at(-1)).toBe("human");
  await waitUntil(() => seen.filter((event) => event.type === "turn-started").length > before);
  const started = seen.filter((event) => event.type === "turn-started").at(-1);
  expect(started?.type === "turn-started" ? started.sessionAlias : undefined).toBe("plain");
});

test("createBot emits conversations-changed and list includes the Direct Conversation", async () => {
  const { control, seen } = await wire({ autoKick: false });
  const before = seen.filter((event) => event.type === "conversations-changed").length;
  expect(control.listConversations()).toEqual([]);
  const bot = await control.createBot({ name: "Reviewer", agent: "codex", workspace: "backend" });
  const listed = control.listConversations();
  expect(listed).toEqual([
    expect.objectContaining({
      id: createDirectConversationId(bot.id),
      botId: bot.id,
      title: "Reviewer",
    }),
  ]);
  const changed = seen.filter((event) => event.type === "conversations-changed");
  expect(changed.length).toBe(before + 1);
  expect(seen.filter((event) => event.type === "bots-changed").length).toBe(1);
});

test("rename of a synthetic Direct Conversation updates the public projection", async () => {
  const { control, seen } = await wire({ autoKick: false });
  const bot = await control.createBot({ name: "Reviewer", agent: "codex", workspace: "backend" });
  const conversationId = createDirectConversationId(bot.id);
  expect(control.getConversation(conversationId).title).toBe("Reviewer");
  const before = seen.filter((event) => event.type === "conversations-changed").length;
  const renamed = await control.updateBot(bot.id, { name: "Senior" });
  expect(renamed.name).toBe("Senior");
  const projection = control.getConversation(conversationId);
  expect(projection.title).toBe("Senior");
  expect(projection.updatedAt).toBe(renamed.updatedAt);
  expect(projection.id).toBe(conversationId);
  expect(seen.filter((event) => event.type === "conversations-changed").length).toBe(before + 1);
});

test("Direct Conversation presentation matches whether or not runtime materialized", async () => {
  let nowA = Date.parse(NOW);
  const pathA = await wire({ autoKick: false, now: () => new Date(nowA) });
  const botA = await pathA.control.createBot({ name: "Reviewer", agent: "codex", workspace: "backend" });
  const conversationIdA = createDirectConversationId(botA.id);
  const topicIdA = createDirectTopicId(botA.id);
  nowA += 60_000;
  const renamedA = await pathA.control.updateBot(botA.id, { name: "Senior" });
  const summaryA = pathA.control.getConversation(conversationIdA);
  const listedA = pathA.control.listConversations({ botId: botA.id })[0];

  let nowB = Date.parse(NOW);
  const pathB = await wire({ autoKick: false, now: () => new Date(nowB) });
  const botB = await pathB.control.createBot({ name: "Reviewer", agent: "codex", workspace: "backend" });
  const conversationIdB = createDirectConversationId(botB.id);
  const topicIdB = createDirectTopicId(botB.id);
  const accepted = await pathB.control.promptConversation({
    conversationId: conversationIdB,
    topicId: topicIdB,
    requestId: "req-materialize",
    text: "hello",
  });
  const extraTopic = await pathB.control.createTopic(conversationIdB, "other");
  nowB += 60_000;
  const renamedB = await pathB.control.updateBot(botB.id, { name: "Senior" });
  const summaryB = pathB.control.getConversation(conversationIdB);
  const listedB = pathB.control.listConversations({ botId: botB.id })[0];

  expect(summaryA.title).toBe("Senior");
  expect(summaryB.title).toBe("Senior");
  expect(listedA?.title).toBe("Senior");
  expect(listedB?.title).toBe("Senior");
  expect(summaryA.createdAt).toBe(botA.createdAt);
  expect(summaryB.createdAt).toBe(botB.createdAt);
  expect(summaryA.updatedAt).toBe(renamedA.updatedAt);
  expect(summaryB.updatedAt).toBe(renamedB.updatedAt);
  expect(summaryA.id).toBe(conversationIdA);
  expect(summaryB.id).toBe(conversationIdB);
  expect(botA.id).not.toBe(botB.id);
  expect(pathA.control.listTopics(conversationIdA)[0]?.id).toBe(topicIdA);
  expect(pathB.control.listTopics(conversationIdB).map((topic) => topic.id)).toEqual(
    expect.arrayContaining([topicIdB, extraTopic.id]),
  );
  expect(pathB.control.getRun(accepted.run.id).id).toBe(accepted.run.id);
  expect(pathB.control.getConversation(conversationIdB).defaultTopicId).toBe(topicIdB);
  expect(pathB.control.listConversations({ botId: botB.id })[0]?.defaultTopicId).toBe(topicIdB);

  const defaultTopicA = pathA.control.listTopics(conversationIdA)[0];
  const defaultTopicB = pathB.control.listTopics(conversationIdB).find((topic) => topic.id === topicIdB);
  const defaultFromGetA = pathA.control.getConversation(conversationIdA).topics.find((topic) => topic.id === topicIdA);
  const defaultFromGetB = pathB.control.getConversation(conversationIdB).topics.find((topic) => topic.id === topicIdB);
  const expectedDefault = (conversationId: string, topicId: string, createdAt: string) => ({
    id: topicId,
    conversationId,
    title: "Default",
    status: "active" as const,
    createdAt,
    updatedAt: createdAt,
    defaultDirect: true,
    effectiveTarget: { instanceId: "local", agent: "codex" },
  });
  expect(defaultTopicA).toEqual(expectedDefault(conversationIdA, topicIdA, botA.createdAt));
  expect(defaultTopicB).toEqual(expectedDefault(conversationIdB, topicIdB, botB.createdAt));
  expect(defaultTopicA?.updatedAt).not.toBe(renamedA.updatedAt);
  expect(defaultTopicB?.updatedAt).not.toBe(renamedB.updatedAt);
  expect(defaultFromGetA).toEqual(defaultTopicA);
  expect(defaultFromGetB).toEqual(defaultTopicB);
  expect({ ...defaultTopicA, id: "default", conversationId: "c" }).toEqual({
    ...defaultTopicB,
    id: "default",
    conversationId: "c",
  });
});

test("PR3 persisted default Topic clocks overlay to Bot createdAt after upgrade", async () => {
  const t0 = NOW;
  const t1 = "2026-09-16T12:05:00.000Z";
  const { control, state } = await wire({
    autoKick: false,
    now: () => new Date(t0),
  });
  const bot = await control.createBot({ name: "Reviewer", agent: "codex", workspace: "backend" });
  expect(bot.createdAt).toBe(t0);
  const conversationId = createDirectConversationId(bot.id);
  const topicId = createDirectTopicId(bot.id);
  state.conversations[conversationId] = {
    id: conversationId,
    kind: "bot",
    title: "Reviewer",
    botIds: [bot.id],
    createdAt: t1,
    updatedAt: t1,
  };
  state.conversation_topics[topicId] = {
    id: topicId,
    conversationId,
    title: "Default",
    status: "active",
    createdAt: t1,
    updatedAt: t1,
  };

  const listed = control.listTopics(conversationId)[0];
  const fromGet = control.getConversation(conversationId).topics.find((topic) => topic.id === topicId);
  expect(listed).toEqual({
    id: topicId,
    conversationId,
    title: "Default",
    status: "active",
    createdAt: t0,
    updatedAt: t0,
    defaultDirect: true,
    effectiveTarget: { instanceId: "local", agent: "codex" },
  });
  expect(fromGet).toEqual(listed);
  expect(listed?.createdAt).not.toBe(t1);
  expect(listed?.updatedAt).not.toBe(t1);
});

test("public promptConversation cannot mint human ingress; kernel stamp can", async () => {
  const { control, runtime } = await wire({ autoKick: false });
  const bot = await control.createBot({ name: "Reviewer", agent: "codex", workspace: "backend" });
  const publicAccepted = await asPublicControl(control).promptConversation({
    conversationId: createDirectConversationId(bot.id),
    topicId: createDirectTopicId(bot.id),
    requestId: "req-public",
    text: "hello",
    ...({
      humanIngress: { chatKey: "relay:acct", senderId: "acct", isOwner: true },
      executionOrigin: "human",
    } as object),
  } as never);
  await runtime.dispatcher.kick();
  expect(control.getRun(publicAccepted.run.id).memberTurns[0]?.origin).toBe("followup");

  const human = await conversationKernel(control).promptConversationFromHumanIngress({
    conversationId: createDirectConversationId(bot.id),
    topicId: createDirectTopicId(bot.id),
    requestId: "req-trusted",
    text: "hello",
  }, { chatKey: "relay:acct", senderId: "acct", accountId: "acct", isOwner: true });
  await runtime.dispatcher.kick();
  expect(control.getRun(human.run.id).memberTurns[0]?.origin).toBe("human-explicit");

  await expect(conversationKernel(control).promptConversationFromHumanIngress({
    conversationId: createDirectConversationId(bot.id),
    topicId: createDirectTopicId(bot.id),
    requestId: "req-bot-key",
    text: "hello",
  }, { chatKey: `bot:${createDirectConversationId(bot.id)}:${createDirectTopicId(bot.id)}`, senderId: "acct" })).rejects.toMatchObject({
    code: "human_ingress_invalid",
  });
  await runtime.shutdown();
});
test("group CRUD, topic lifecycle, and teardown flow through public Control", async () => {
  const { control, runtime } = await wire({ autoKick: false });
  const botA = await control.createBot({ name: "Reviewer", agent: "codex", workspace: "backend" });
  const botB = await control.createBot({ name: "Tester", agent: "codex", workspace: "backend" });
  const group = await control.createGroup({ title: "Release Team", botIds: [botA.id, botB.id], leadBotId: botA.id });
  expect(group.kind).toBe("group");
  expect(group.botIds).toEqual([botA.id, botB.id]);
  expect(group.leadBotId).toBe(botA.id);
  const renamed = await control.updateGroup(group.id, { title: "Release Team 2" });
  expect(renamed.title).toBe("Release Team 2");
  const detail = control.getGroup(group.id);
  expect(detail.topics).toEqual([]);
  const topic = await control.createGroupTopic(group.id, "Sprint 1", {
    workspace: "backend",
    isolation: "shared-single-writer",
  });
  expect(topic.conversationId).toBe(group.id);
  expect(topic.executionTarget).toEqual({ workspace: "backend", isolation: "shared-single-writer" });
  expect(control.getGroup(group.id).topics.map((t) => t.id)).toContain(topic.id);
  // Member binding materializes on the group topic, isolated from direct bindings.
  const member = await runtime.botRuntime.getOrCreateGroupMemberSession({
    botId: botA.id, conversationId: group.id, topicId: topic.id,
  });
  expect(member.scope).toBe("group-member");
  const archived = await control.archiveGroupTopic(group.id, topic.id);
  expect(archived.status).toBe("archived");
  // Archived topics refuse new member materialize (teardown-adjacent gate).
  await expect(
    runtime.botRuntime.getOrCreateGroupMemberSession({
      botId: botA.id, conversationId: group.id, topicId: topic.id,
    }),
  ).rejects.toMatchObject({ code: "topic_deleting" });
  await control.teardownGroupTopic(group.id, topic.id);
  expect(control.getGroup(group.id).topics.map((t) => t.id)).not.toContain(topic.id);
  // Public deleteGroup runs verified teardown (not the fail-closed metadata
  // delete): a second topic is torn down inline and the group disappears.
  const topic2 = await control.createGroupTopic(group.id, "Sprint 2", {
    workspace: "backend",
    isolation: "shared",
  });
  await control.deleteGroup(group.id);
  expect(() => control.getGroup(group.id)).toThrow();
  await runtime.shutdown();
});

test("a per-member Group is created without a group workspace", async () => {
  const { control, runtime } = await wire({ autoKick: false });
  const botA = await control.createBot({ name: "Reviewer", agent: "codex", workspace: "backend" });
  const botB = await control.createBot({ name: "Tester", agent: "codex", workspace: "backend" });
  const group = await control.createGroup({
    title: "Split", botIds: [botA.id, botB.id], workspaceMode: "per-member",
  });
  expect(group.workspaceMode).toBe("per-member");
  expect(control.getGroup(group.id).workspaceMode).toBe("per-member");
  const topic = await control.createGroupTopic(group.id, "Sprint 1");
  expect(topic.executionTarget).toBeUndefined();
  await expect(control.createGroupTopic(group.id, "Sprint 2", { workspace: "backend", isolation: "shared" }))
    .rejects.toMatchObject({ code: "execution_target_unexpected" });
  await runtime.shutdown();
});

test("toMemberTurnSummary projects timestamps alongside failureReason", async () => {
  const { toMemberTurnSummary } = await import("../../../src/control/conversation-control-dtos");
  const summary = toMemberTurnSummary({
    id: "mturn_1",
    runId: "run_1",
    conversationId: "conversation_1",
    topicId: "topic_1",
    botId: "bot_1",
    batch: 1,
    attempt: 1,
    origin: "human-explicit",
    state: "failed",
    triggerMessageIds: ["cmsg_1"],
    createdAt: "2026-09-16T00:00:00.000Z",
    startedAt: "2026-09-16T00:00:01.000Z",
    finishedAt: "2026-09-16T00:00:02.000Z",
    failureReason: "provider crashed",
  });
  expect(summary.startedAt).toBe("2026-09-16T00:00:01.000Z");
  expect(summary.finishedAt).toBe("2026-09-16T00:00:02.000Z");
  expect(summary.failureReason).toBe("provider crashed");
});

test("toMemberTurnSummary projects the scoped cancellation reason and the followup sender", async () => {
  const { toMemberTurnSummary } = await import("../../../src/control/conversation-control-dtos");
  const base = {
    id: "mturn_1",
    runId: "run_1",
    conversationId: "conversation_1",
    topicId: "topic_1",
    botId: "bot_1",
    batch: 1,
    memberIndex: 0,
    attempt: 1,
    origin: "handoff" as const,
    state: "cancelled" as const,
    triggerMessageIds: ["cmsg_1"],
    createdAt: "2026-10-23T00:00:00.000Z",
  };
  const stopped = toMemberTurnSummary({ ...base, cancellationReason: "human-cancelled" });
  expect(stopped.cancellationReason).toBe("human-cancelled");
  const wake = toMemberTurnSummary({ ...base, origin: "followup" as const, followupSenderMemberTurnId: "mturn_leader" });
  expect(wake.followupSenderMemberTurnId).toBe("mturn_leader");
  // A member that was never stopped and is not a wake carries neither field.
  const plain = toMemberTurnSummary(base);
  expect(plain.cancellationReason).toBeUndefined();
  expect(plain.followupSenderMemberTurnId).toBeUndefined();
  expect(Object.hasOwn(plain, "cancellationReason")).toBe(false);
  expect(Object.hasOwn(plain, "followupSenderMemberTurnId")).toBe(false);
});

test("PR7 control: groups.list stays separate from Direct-only conversations.list", async () => {
  const { control } = await wire({ autoKick: false });
  const botA = await control.createBot({ name: "Reviewer", agent: "codex", workspace: "backend" });
  const botB = await control.createBot({ name: "Tester", agent: "codex", workspace: "backend" });
  const group = await control.createGroup({ title: "Team", botIds: [botA.id, botB.id], leadBotId: botA.id });
  const groups = control.listGroups();
  expect(groups.map((entry) => entry.id)).toContain(group.id);
  expect(groups.find((entry) => entry.id === group.id)?.kind).toBe("group");
  const direct = control.listConversations();
  expect(direct.every((entry) => entry.kind === "bot")).toBe(true);
  expect(direct.map((entry) => entry.id)).not.toContain(group.id);
});

test("PR7 control: Group prompt accepts structured target and projects plural memberTurns", async () => {
  const { control } = await wire({ autoKick: false });
  const botA = await control.createBot({ name: "Reviewer", agent: "codex", workspace: "backend" });
  const botB = await control.createBot({ name: "Tester", agent: "codex", workspace: "backend" });
  const group = await control.createGroup({ title: "Team", botIds: [botA.id, botB.id], leadBotId: botA.id });
  const topic = await control.createGroupTopic(group.id, "Sprint", {
    workspace: "backend",
    isolation: "shared-single-writer",
  });
  const accepted = await control.promptConversation({
    conversationId: group.id,
    topicId: topic.id,
    requestId: "req-pr7-control",
    text: "ship it",
    target: { mode: "members", botIds: [botA.id, botB.id] },
  });
  expect(accepted.memberTurn.botId).toBe(botA.id);
  expect(accepted.memberTurns?.map((turn) => turn.botId)).toEqual([botA.id, botB.id]);
  const retry = await control.promptConversation({
    conversationId: group.id,
    topicId: topic.id,
    requestId: "req-pr7-control",
    text: "ship it",
    target: { mode: "members", botIds: [botA.id, botB.id] },
  });
  expect(retry.reused).toBe(true);
  expect(retry.run.id).toBe(accepted.run.id);
  await expect(control.promptConversation({
    conversationId: group.id,
    topicId: topic.id,
    requestId: "req-pr7-control-bad",
    text: "bad",
    target: { mode: "members", botIds: [] },
  })).rejects.toMatchObject({ code: "empty_target" });
  const direct = await control.promptConversation({
    conversationId: createDirectConversationId(botA.id),
    topicId: createDirectTopicId(botA.id),
    requestId: "req-pr7-direct",
    text: "hello",
  });
  expect(direct.memberTurn.botId).toBe(botA.id);
  expect(direct.memberTurns).toBeUndefined();
});


test("Direct completions share cold materialization, advertise adapter data, and create no Run",async()=>{
 let prepares=0,release!:()=>void;
 const gate=new Promise<void>(r=>{release=r;});
 const w=await wire({autoKick:false,prepareCommands:async session=>{prepares++;expect(session.mcpSourceHandle).toBe("direct-execution:discovery");await gate;return [{name:"review",description:"adapter review"},{name:"plugin:技能",kind:"skill"}];}});
 try{
  const a=await w.control.createBot({name:"A",agent:"codex",workspace:"backend"});
  const b=await w.control.createBot({name:"Same",agent:"claude",workspace:"frontend"});
  await w.control.createBot({name:"Disabled",agent:"codex",workspace:"backend",enabled:false});
  const scope={conversationId:createDirectConversationId(a.id),topicId:createDirectTopicId(a.id)};
  const one=w.control.getConversationCompletions(scope),two=w.control.getConversationCompletions(scope);
  await waitUntil(()=>prepares===1);release();
  const [x,y]=await Promise.all([one,two]);
  expect(x).toEqual(y);expect(x.version).toBe(1);expect(x.commands.status).toBe("ready");expect(x.commands.items[1]?.kind).toBe("skill");expect(x.commands.items[1]?.name).toBe("plugin:技能");
  expect(x.mentions.items).toHaveLength(1);expect(x.mentions.items[0]?.displayName).toBe(b.name);
  expect(JSON.stringify(x)).not.toContain("brt_");expect(w.control.listTopicRuns(scope.conversationId,scope.topicId).runs).toHaveLength(0);
  expect(w.control.conversationHistory(scope).messages).toHaveLength(0);expect(Object.keys(w.state.sessions)).toHaveLength(1);
  await w.control.getConversationCompletions(scope);expect(prepares).toBe(1);
  await w.control.updateBot(a.id,{instructions:"changed"});await w.control.getConversationCompletions(scope);expect(prepares).toBe(2);
  await expect(w.control.getConversationCompletions({...scope,topicId:"foreign"})).rejects.toMatchObject({code:"topic_not_found"});
  // Mention lookups answer from the registry without awaiting command discovery.
  const before=prepares;await w.control.updateBot(a.id,{instructions:"changed again"});
  const m=await w.control.getConversationCompletions({...scope,query:"same"});
  expect(prepares).toBe(before);expect(m.mentions.status).toBe("ready");expect(m.mentions.items[0]?.displayName).toBe(b.name);
 }finally{release();await w.runtime.shutdown();}
});

test("Direct references preserve text and stable identities, freeze replay, and survive SQLite reopen",async()=>{
 const w=await wire({autoKick:false});
 const {SqliteConversationStore}=await import("../../../src/conversations/sqlite-conversation-store");
 try{
  const a=await w.control.createBot({name:"A",agent:"codex",workspace:"backend"});
  const b=await w.control.createBot({name:"B",agent:"codex",workspace:"backend"});
  const scope={conversationId:createDirectConversationId(a.id),topicId:createDirectTopicId(a.id)};
  const handle=w.runtime.directMessaging.registry.handle(b.id),text="  😀 @B work  ";
  const agentMentions=[{range:[5,7] as [number,number],handle}];
  const input={...scope,requestId:"refs-durable",text,agentMentions};
  const accepted=await w.control.promptConversation(input);
  expect(accepted.message.content).toBe(text);expect(accepted.message).not.toHaveProperty("inputMetadata");
  const stored=w.runtime.store.getMessage(accepted.message.id)!;expect(stored.inputMetadata?.mentions?.[0]?.botId).toBe(b.id);
  await w.control.updateBot(b.id,{name:"Renamed"});expect((await w.control.promptConversation(input)).run.id).toBe(accepted.run.id);
  await expect(w.control.promptConversation({...input,text:text+"!"})).rejects.toMatchObject({code:"request_payload_conflict"});
  await expect(w.control.promptConversation({...input,agentMentions:[]})).rejects.toMatchObject({code:"request_payload_conflict"});
  for(const refs of [[{range:[-1,7],handle}],[{range:[5,99],handle}],[{range:[5,7],handle},{range:[6,8],handle}]])await expect(w.control.promptConversation({...input,requestId:"invalid",agentMentions:refs as never})).rejects.toMatchObject({code:"invalid-agent-mentions"});
  await w.runtime.shutdown();
  const reopened=await SqliteConversationStore.open(w.sqlitePath);try{expect(reopened.getMessage(accepted.message.id)?.inputMetadata).toEqual(stored.inputMetadata);}finally{reopened.close();}
 }finally{await w.runtime.shutdown();}
});

test("deleted or changed referenced targets fail closed before provider execution; raw mentions remain text",async()=>{
 let chats=0;
 const w=await wire({autoKick:false,chat:async()=>{chats++;return {text:"result"};}});
 try{
  const a=await w.control.createBot({name:"A",agent:"codex",workspace:"backend"}),b=await w.control.createBot({name:"B",agent:"codex",workspace:"backend"});
  const scope={conversationId:createDirectConversationId(a.id),topicId:createDirectTopicId(a.id)};
  const accepted=await w.control.promptConversation({...scope,requestId:"deleted-ref",text:"@B",agentMentions:[{range:[0,2],handle:w.runtime.directMessaging.registry.handle(b.id)}]});
  await w.control.updateBot(b.id,{enabled:false});await w.runtime.dispatcher.kick();expect(chats).toBe(0);expect(w.runtime.store.getRun(accepted.run.id)?.state).toBe("failed");
  const raw=await w.control.promptConversation({...scope,requestId:"raw-ref",text:"@B"});expect(w.runtime.store.getMessage(raw.message.id)?.inputMetadata).toBeUndefined();
  await w.runtime.dispatcher.kick();expect(chats).toBe(1);
  const group=await w.control.createGroup({title:"G",botIds:[a.id,b.id]}),topic=await w.control.createGroupTopic(group.id,"T",{workspace:"backend",isolation:"shared"});
  await expect(w.control.promptConversation({conversationId:group.id,topicId:topic.id,requestId:"group-ref",text:"@B",target:{botId:a.id},agentMentions:[{range:[0,2],handle:"fake"}]})).rejects.toMatchObject({code:"invalid-agent-mentions"});
 }finally{await w.runtime.shutdown();}
});

test("cold-bot mention lookup answers loading commands without discovery; a later slash request still discovers",async()=>{
 let prepares=0;
 const w=await wire({autoKick:false,prepareCommands:async()=>{prepares++;return [{name:"review"}];}});
 try{
  const a=await w.control.createBot({name:"A",agent:"codex",workspace:"backend"});
  const b=await w.control.createBot({name:"Peer",agent:"claude",workspace:"frontend"});
  const scope={conversationId:createDirectConversationId(a.id),topicId:createDirectTopicId(a.id)};
  const m=await w.control.getConversationCompletions({...scope,query:""});
  expect(m.commands.status).toBe("loading");expect(m.mentions.status).toBe("ready");expect(m.mentions.items[0]?.displayName).toBe(b.name);
  expect(prepares).toBe(0);expect(Object.keys(w.state.sessions)).toHaveLength(0);
  const s=await w.control.getConversationCompletions(scope);
  expect(prepares).toBe(1);expect(s.commands.status).toBe("ready");expect(s.commands.items[0]?.name).toBe("review");
 }finally{await w.runtime.shutdown();}
});
test("unsupported cold discovery is explicit and does not mint a runtime",async()=>{
 const w=await wire({autoKick:false});try{
  const a=await w.control.createBot({name:"A",agent:"codex",workspace:"backend"});
  const result=await w.control.getConversationCompletions({conversationId:createDirectConversationId(a.id),topicId:createDirectTopicId(a.id)});
  expect(result.commands.status).toBe("unavailable");expect(Object.keys(w.state.sessions)).toHaveLength(0);
 }finally{await w.runtime.shutdown();}
});

test("adapter revision changes retire cached and late cold advertisements", async () => {
  let revision = 1, prepares = 0, release!: () => void;
  let pause = false;
  const w = await wire({ autoKick: false, capabilityContext: () => ({ revision }), prepareCommands: async () => {
    prepares++;
    const captured = revision;
    if (pause) await new Promise<void>(resolve => { release = resolve; });
    return [{ name: "revision" + captured }];
  } });
  try {
    const bot = await w.control.createBot({ name: "A", agent: "codex", workspace: "backend" });
    const scope = { conversationId: createDirectConversationId(bot.id), topicId: createDirectTopicId(bot.id) };
    expect((await w.control.getConversationCompletions(scope)).commands.items[0]?.name).toBe("revision1");
    revision = 2;
    expect((await w.control.getConversationCompletions(scope)).commands.items[0]?.name).toBe("revision2");
    expect(prepares).toBe(2);
    revision = 3; pause = true;
    const pending = w.control.getConversationCompletions(scope);
    await waitUntil(() => prepares === 3);
    revision = 4; release();
    expect((await pending).commands).toMatchObject({ status: "unavailable", reason: "scope-changed", items: [] });
    pause = false;
    expect((await w.control.getConversationCompletions(scope)).commands.items[0]?.name).toBe("revision4");
  } finally { release?.(); await w.runtime.shutdown(); }
});
