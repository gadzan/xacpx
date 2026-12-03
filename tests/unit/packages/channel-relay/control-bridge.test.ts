import { dirname } from "node:path";
import { expect, test, mock } from "bun:test";

import {
  MSG,
  RELAY_PROTOCOL_VERSION,
  type RelayEnvelope,
} from "../../../../packages/relay-protocol/src/index";
import {
  createControlBridge,
  scheduledTaskToDto,
  subscribeControlEvents,
} from "../../../../packages/channel-relay/src/control-bridge";

const req = (type: string, payload: unknown): RelayEnvelope => ({
  protocolVersion: RELAY_PROTOCOL_VERSION,
  kind: "req",
  id: "r-1",
  type,
  payload,
});

function makeFakeControl(overrides: Record<string, unknown> = {}) {
  const calls: Record<string, unknown[]> = {};
  const record = (name: string, args: unknown) => {
    (calls[name] ??= []).push(args);
  };
  const listeners: Array<(event: unknown) => void> = [];
  const control = {
    listSessions: () => [
      {
        alias: "a",
        agent: "claude",
        workspace: "/ws",
        transportSession: "t",
        running: false,
      },
    ],
    createSession: async (alias: string, agent: string, workspace: string) => {
      record("createSession", { alias, agent, workspace });
      return { alias, agent, workspace, transportSession: "t", running: false };
    },
    removeSession: async (alias: string) => {
      record("removeSession", alias);
      return { wasActive: false };
    },
    listAgents: () => [
      { name: "codex", driver: "codex" },
      { name: "claude", driver: "claude" },
    ],
    listWorkspaces: () => [{ name: "home", cwd: "/home", description: "h" }],
    browseDirectories: async (path?: string) => {
      record("browseDirectories", path);
      return {
        path: path ?? "/home",
        sep: "/",
        parent: path ? dirname(path) : "/",
        home: "/home",
        dirs: [{ name: "proj", path: `${path ?? "/home"}/proj` }],
        truncated: false,
      };
    },
    createWorkspace: async (
      name: string,
      cwd: string,
      description?: string,
    ) => {
      record("createWorkspace", { name, cwd, description });
      return { name, cwd, ...(description ? { description } : {}) };
    },
    prompt: async (input: unknown) => {
      record("prompt", input);
      return { ok: true, text: "done" };
    },
    fsWrite: async (
      workspace: string,
      path: string,
      content: string,
      expected: unknown,
    ) => {
      record("fsWrite", { workspace, path, content, expected });
      return { path, mtimeMs: 2, size: content.length };
    },
    workspaceGitStatus: async (workspace: string) => ({
      workspace,
      branch: "main",
      detached: false,
      ahead: 0,
      behind: 0,
      worktree: { root: "/repo", linked: false },
      files: [],
      branches: [],
      worktrees: [],
    }),
    gitStage: async (workspace: string, paths: string[]) => {
      record("gitStage", { workspace, paths });
    },
    gitUnstage: async (workspace: string, paths: string[]) => {
      record("gitUnstage", { workspace, paths });
    },
    gitUntrack: async (workspace: string, paths: string[]) => {
      record("gitUntrack", { workspace, paths });
    },
    gitDiscard: async (workspace: string, paths: string[]) => {
      record("gitDiscard", { workspace, paths });
    },
    gitCommit: async (workspace: string, message: string) => {
      record("gitCommit", { workspace, message });
      return { hash: "abcdef123456", shortHash: "abcdef1", summary: message };
    },
    gitFetch: async (workspace: string, remote?: string) => {
      record("gitFetch", { workspace, remote });
    },
    gitPull: async (workspace: string) => {
      record("gitPull", { workspace });
    },
    gitPush: async (workspace: string, options?: unknown) => {
      record("gitPush", { workspace, options });
    },
    gitCheckout: async (workspace: string, options: unknown) => {
      record("gitCheckout", { workspace, options });
    },
    gitCreateWorktree: async (
      workspace: string,
      input: { workspaceName: string; branch: string },
    ) => {
      record("gitCreateWorktree", { workspace, input });
      return {
        worktree: { path: "/managed/wt", branch: input.branch, linked: true },
        workspace: { name: input.workspaceName, cwd: "/managed/wt" },
      };
    },
    cancelTurn: (chatKey: string, alias: string) => {
      record("cancelTurn", { chatKey, alias });
      return true;
    },
    cancelQueuedItem: (chatKey: string, alias: string, itemId: string) => {
      record("cancelQueuedItem", { chatKey, alias, itemId });
      return { cancelled: true };
    },
    executeCommand: async (input: unknown) => {
      record("executeCommand", input);
      return "output";
    },
    getSessionEffort: async () => ({
      current: "medium",
      available: ["low", "medium", "high"],
    }),
    setSessionEffort: async (
      _chatKey: string,
      _alias: string,
      effort: string,
    ) => ({ current: effort, applied: true }),
    listScheduledTasks: (chatKey: string) => [
      {
        id: "ab12",
        chat_key: chatKey,
        session_alias: "a",
        execute_at: "2026-06-14T10:00:00.000Z",
        message: "m",
        status: "pending",
        created_at: "2026-06-13T10:00:00.000Z",
      },
    ],
    createScheduledTask: async (input: {
      chatKey: string;
      executeAt: Date;
    }) => {
      record("createScheduledTask", input);
      return {
        id: "cd34",
        chat_key: input.chatKey,
        session_alias: "a",
        execute_at: input.executeAt.toISOString(),
        message: "m",
        status: "pending",
        created_at: "2026-06-13T10:00:00.000Z",
      };
    },
    cancelScheduledTask: async () => true,
    listOrchestrationTasks: async () => [
      {
        taskId: "t1",
        status: "running",
        targetAgent: "claude",
        workspace: "/ws",
        task: "do",
        summary: "s",
        createdAt: "x",
        updatedAt: "y",
        sourceHandle: "h",
        sourceKind: "human",
        coordinatorSession: "c",
        resultText: "",
      },
    ],
    getOrchestrationTask: async () => null,
    cancelOrchestrationTask: async () => ({
      taskId: "t1",
      status: "cancelled",
      targetAgent: "claude",
      workspace: "/ws",
      task: "do",
      summary: "s",
      createdAt: "x",
      updatedAt: "y",
      sourceHandle: "h",
      sourceKind: "human",
      coordinatorSession: "c",
      resultText: "",
    }),
    events: {
      subscribe: (listener: (event: unknown) => void) => {
        listeners.push(listener);
        return () => {};
      },
    },
    ...overrides,
  };
  return {
    control,
    calls,
    emit: (event: unknown) => listeners.forEach((l) => l(event)),
  };
}

async function dispatch(
  bridge: ReturnType<typeof createControlBridge>,
  envelope: RelayEnvelope,
): Promise<unknown> {
  return await new Promise((resolve) => bridge(envelope, resolve));
}

test("Bot avatar configs traverse connector writes and reads with field-specific rejection", async () => {
  const avatar = { version: 1, kind: "character", shape: "nuage", color: "bleu", expression: "curieux", motion: "auto" };
  const profile = { id: "bot_1", name: "Reviewer", agent: "codex", workspace: "backend", avatar };
  const creates: unknown[] = [];
  const patches: unknown[] = [];
  const { control } = makeFakeControl({
    createBot: async (input: unknown) => { creates.push(input); return profile; },
    updateBot: async (id: string, patch: unknown) => { patches.push({ id, patch }); return profile; },
    getBot: () => profile,
    listBots: () => [profile],
  });
  const bridge = createControlBridge(control as never);
  const create = { name: "Reviewer", agent: "codex", workspace: "backend", avatar };
  expect(await dispatch(bridge, req(MSG.botsCreate, create))).toEqual({ bot: profile });
  expect(creates).toEqual([create]);
  expect(await dispatch(bridge, req(MSG.botsUpdate, { id: "bot_1", avatar }))).toEqual({ bot: profile });
  expect(await dispatch(bridge, req(MSG.botsUpdate, { id: "bot_1", avatar: null }))).toEqual({ bot: profile });
  expect(await dispatch(bridge, req(MSG.botsUpdate, { id: "bot_1", name: "Renamed" }))).toEqual({ bot: profile });
  expect(patches).toEqual([
    { id: "bot_1", patch: { avatar } }, { id: "bot_1", patch: { avatar: null } },
    { id: "bot_1", patch: { name: "Renamed" } },
  ]);
  expect(await dispatch(bridge, req(MSG.botsGet, { id: "bot_1" }))).toEqual({ bot: profile });
  expect(await dispatch(bridge, req(MSG.botsList, {}))).toEqual({ bots: [profile] });
  for (const invalid of ["🤖", { ...avatar, version: 2 }, { ...avatar, shape: "unknown" }]) {
    expect(await dispatch(bridge, req(MSG.botsCreate, { ...create, avatar: invalid })))
      .toMatchObject({ error: { code: "avatar_invalid" } });
    expect(await dispatch(bridge, req(MSG.botsUpdate, { id: "bot_1", avatar: invalid })))
      .toMatchObject({ error: { code: "avatar_invalid" } });
  }
  expect(creates).toHaveLength(1);
  expect(patches).toHaveLength(3);
});

test("conversation router get returns the availability and rejects extra fields", async () => {
  const availability = {
    status: "disabled-by-config",
    configPath: "conversations.router",
    reason: { code: "disabled", message: "Automatic collaboration is off." },
  };
  const { control } = makeFakeControl({
    getConversationRouterAvailability: () => availability,
  });
  const bridge = createControlBridge(control as never);
  expect(await dispatch(bridge, req(MSG.conversationRouterGet, { command: "/tmp/router" }))).toMatchObject({
    error: { code: "invalid-payload" },
  });
  expect(await dispatch(bridge, req(MSG.conversationRouterGet, {}))).toEqual(availability);
});

test("conversation router set forwards only the boolean and returns the resolved availability", async () => {
  const seen: unknown[] = [];
  const ready = { status: "ready", configPath: "conversations.router" };
  const { control } = makeFakeControl({
    setConversationRouterEnabled: async (enabled: unknown) => {
      seen.push(enabled);
      return ready;
    },
  });
  const bridge = createControlBridge(control as never);
  for (const payload of [{}, { enabled: "true" }, { enabled: true, command: "/tmp/router" }, null]) {
    expect(await dispatch(bridge, req(MSG.conversationRouterSet, payload))).toMatchObject({
      error: { code: "invalid-payload" },
    });
  }
  expect(await dispatch(bridge, req(MSG.conversationRouterSet, { enabled: true }))).toEqual(ready);
  expect(await dispatch(bridge, req(MSG.conversationRouterSet, { enabled: false }))).toEqual(ready);
  expect(seen).toEqual([true, false]);
});

test("conversation router update forwards the parsed patch and returns the state", async () => {
  const seen: unknown[] = [];
  const state = {
    availability: { status: "ready", configPath: "conversations.router" },
    config: { enabled: true, command: "/usr/bin/router", authEnv: "ROUTER_TOKEN" },
  };
  const { control } = makeFakeControl({
    updateConversationRouter: async (patch: unknown) => {
      seen.push(patch);
      return state;
    },
  });
  const bridge = createControlBridge(control as never);

  // An empty patch is the pure read; a blank command still crosses the wire so
  // the config layer can reject it with the better message.
  for (const payload of [{}, { command: "" }, { command: "/opt/router", authEnv: null }, { enabled: false }]) {
    expect(await dispatch(bridge, req(MSG.conversationRouterUpdate, payload))).toEqual(state);
  }
  expect(seen).toEqual([{}, { command: "" }, { command: "/opt/router", authEnv: null }, { enabled: false }]);

  for (const bad of [null, undefined, [], { enabled: "true" }, { command: 5 }, { command: "/x", extra: 1 }]) {
    expect(await dispatch(bridge, req(MSG.conversationRouterUpdate, bad))).toMatchObject({
      error: { code: "invalid-payload" },
    });
  }
  expect(seen).toHaveLength(4);
});

test("agent capability get forwards only agent, workspace, bot id, and probe", async () => {
  const seen: unknown[] = [];
  const { control } = makeFakeControl({
    getAgentCapabilities: async (input: unknown) => {
      seen.push(input);
      return {
        status: "needs-setup",
        reason: { code: "discovery-available", message: "no saved model list" },
        recovery: "Fetch the model list.",
        fetchedAt: "2026-10-09T00:00:00.000Z",
        suggestions: [],
        efforts: { status: "unavailable" },
        effect: { kind: "default" },
      };
    },
  });
  const bridge = createControlBridge(control as never);
  expect(await dispatch(bridge, req(MSG.agentsCapabilitiesGet, {
    agent: "codex",
    workspace: "backend",
    botId: "bot-1",
    probe: true,
    sessionAlias: "brt_hidden",
  }))).toMatchObject({ error: { code: "invalid-payload" } });
  expect(await dispatch(bridge, req(MSG.agentsCapabilitiesGet, {
    agent: "codex",
    workspace: "backend",
    botId: "bot-1",
    probe: true,
  }))).toMatchObject({ status: "needs-setup" });
  expect(seen).toEqual([{ agent: "codex", workspace: "backend", botId: "bot-1", probe: true }]);
  expect(JSON.stringify(seen)).not.toContain("brt_hidden");
});

test("worktree RPC rejects old daemons instead of falling back to generic Git", async () => {
  const { control } = makeFakeControl();
  expect(await dispatch(createControlBridge(control as never), req(MSG.conversationWorktree, { action: "cleanup", runId: "r" })))
    .toMatchObject({ error: { code: "unsupported-worktree-operation" } });
});

test("worktree RPC forwards only validated action and snapshot authorization", async () => {
  const seen: unknown[] = [];
  const { control } = makeFakeControl({ operateConversationWorktree: async (input: unknown) => { seen.push(input); return { runId: "r" }; } });
  const bridge = createControlBridge(control as never);
  const payload = { action: "integrate", runId: "r", requestId: "q", previewId: "p", snapshotUncommitted: true };
  expect(await dispatch(bridge, req(MSG.conversationWorktree, payload))).toEqual({ worktree: { runId: "r" } });
  expect(seen).toEqual([payload]);
  expect(await dispatch(bridge, req(MSG.conversationWorktree, { ...payload, worktreePath: "/injected" }))).toMatchObject({ error: { code: "invalid-payload" } });
  expect(seen).toHaveLength(1);
});

test("new policy RPC cannot fall back to an old core or old trusted callback", async () => {
  let oldCalls = 0;
  const { control } = makeFakeControl({ promptConversation: async () => { oldCalls++; } });
  const bridge = createControlBridge(control as never, { trustedConversationPrompt: async () => { oldCalls++; return {} as never; } });
  const result = await dispatch(bridge, req(MSG.conversationPromptWithPolicy, {
    conversationId: "c", topicId: "t", requestId: "r", text: "review", memberPolicies: [{ botId: "a", filesystem: "read-only" }],
    humanIngress: { chatKey: "relay:a", senderId: "a", accountId: "a", isOwner: true },
  }));
  expect(result).toMatchObject({ error: { code: "unsupported-effect-policy" } }); expect(oldCalls).toBe(0);
});

for (const human of [false, true]) {
  test(`new policy RPC retains the ${human ? "trusted human" : "public orchestration"} producer path`, async () => {
    const calls: unknown[] = [];
    const { control } = makeFakeControl({ promptConversationWithPolicy: async (input: unknown) => { calls.push(["public", input]); return { effective: "ack" }; } });
    const bridge = createControlBridge(control as never, {
      trustedConversationPolicyPrompt: async (input, ingress) => { calls.push(["trusted", input, ingress]); return { effective: "ack" } as never; },
      trustedConversationPrompt: async () => { throw new Error("cannot use old policy-blind ingress"); },
    });
    const payload = { conversationId: "c", topicId: "t", requestId: "r", text: "review", memberPolicies: [{ botId: "a", filesystem: "read-only" }],
      ...(human ? { humanIngress: { chatKey: "relay:a", senderId: "a", accountId: "a", isOwner: true } } : {}) };
    expect(await dispatch(bridge, req(MSG.conversationPromptWithPolicy, payload))).toEqual({ effective: "ack" });
    expect(calls).toHaveLength(1); expect((calls[0] as unknown[])[0]).toBe(human ? "trusted" : "public");
    expect((calls[0] as unknown[])[1]).toMatchObject({ memberPolicies: payload.memberPolicies });
  });
}

for (const policy of [false, true]) {
  for (const human of [false, true]) {
    test(`${policy ? "policy" : "normal"} conversation prompt preserves attachment refs for ${human ? "human" : "public"} ingress`, async () => {
      const calls: unknown[] = [];
      const accept = async (input: unknown) => { calls.push(input); return { ok: true } as never; };
      const { control } = makeFakeControl({ promptConversation: accept, promptConversationWithPolicy: accept });
      const bridge = createControlBridge(control as never, { trustedConversationPrompt: accept, trustedConversationPolicyPrompt: accept });
      const media = [{ id: "upload", filePath: "/uploads/photo.png", fileName: "photo.png", mimeType: "image/png", kind: "image", size: 4, previewUrl: "data:image/png;base64,AAAA" }];
      const input = { conversationId: "c", topicId: "t", requestId: "attachment", text: "", media,
        ...(policy ? { memberPolicies: [{ botId: "b", filesystem: "read-write" }] } : {}) };
      const payload = { ...input, ...(human ? { humanIngress: { chatKey: "relay:a", senderId: "a", accountId: "a", isOwner: true } } : {}) };
      expect(await dispatch(bridge, req(policy ? MSG.conversationPromptWithPolicy : MSG.conversationPrompt, payload))).toEqual({ ok: true });
      expect(calls).toEqual([input]);
    });
  }
}

test("policy RPC with trusted ingress rejects a missing dedicated callback without public downgrade", async () => {
  let publicCalls = 0, oldTrustedCalls = 0;
  const { control } = makeFakeControl({ promptConversationWithPolicy: async () => { publicCalls++; return {} as never; } });
  const bridge = createControlBridge(control as never, {
    trustedConversationPrompt: async () => { oldTrustedCalls++; return {} as never; },
  });
  expect(await dispatch(bridge, req(MSG.conversationPromptWithPolicy, {
    conversationId: "c", topicId: "t", requestId: "r", text: "review",
    memberPolicies: [{ botId: "a", filesystem: "read-only" }],
    humanIngress: { chatKey: "relay:a", senderId: "a", accountId: "a", isOwner: true },
  }))).toMatchObject({ error: { code: "unsupported-effect-policy" } });
  expect(publicCalls).toBe(0); expect(oldTrustedCalls).toBe(0);
});

test("sessions.list / prompt / command.execute dispatch and shape results", async () => {
  const { control, calls } = makeFakeControl();
  const bridge = createControlBridge(control as never);
  expect(
    await dispatch(bridge, req(MSG.sessionsList, { chatKey: "relay:acct" })),
  ).toEqual({
    sessions: [
      {
        alias: "a",
        agent: "claude",
        workspace: "/ws",
        transportSession: "t",
        running: false,
      },
    ],
  });
  const promptResult = await dispatch(
    bridge,
    req(MSG.prompt, {
      chatKey: "relay:acct",
      sessionAlias: "a",
      text: "hi",
      senderId: "acct",
      isOwner: true,
    }),
  );
  expect(promptResult).toEqual({ ok: true, text: "done" });
  expect(calls.prompt?.[0]).toEqual({
    chatKey: "relay:acct",
    sessionAlias: "a",
    text: "hi",
    senderId: "acct",
    isOwner: true,
  });
  expect(
    await dispatch(
      bridge,
      req(MSG.commandExecute, {
        chatKey: "k",
        text: "/status",
        senderId: "acct",
      }),
    ),
  ).toEqual({ output: "output" });
});

test("sessions.list routes filter-only payloads to the paginated path and passes filters through", async () => {
  const paged: Array<Record<string, unknown>> = [];
  const { control } = makeFakeControl({
    listSessionsPage: (
      chatKey: string,
      offset: number | undefined,
      limit: number | undefined,
      includeArchived: boolean | undefined,
      filters: unknown,
    ) => {
      paged.push({ chatKey, offset, limit, includeArchived, filters });
      return { sessions: [], hasMore: false, nextOffset: 0 };
    },
  });
  const bridge = createControlBridge(control as never);

  // archivedOnly + workspace without offset/limit must still hit the paginated path.
  expect(
    await dispatch(
      bridge,
      req(MSG.sessionsList, {
        chatKey: "relay:acct",
        archivedOnly: true,
        workspace: "/ws",
        limit: 5,
      }),
    ),
  ).toEqual({ sessions: [], hasMore: false, nextOffset: 0 });
  expect(paged).toEqual([
    {
      chatKey: "relay:acct",
      offset: undefined,
      limit: 5,
      includeArchived: undefined,
      filters: { archivedOnly: true, workspace: "/ws", agent: undefined },
    },
  ]);

  // includeArchived alone also takes the paginated path (previously ignored without offset/limit).
  await dispatch(
    bridge,
    req(MSG.sessionsList, { chatKey: "relay:acct", includeArchived: true }),
  );
  expect(paged[1]).toMatchObject({
    includeArchived: true,
    filters: {
      archivedOnly: undefined,
      workspace: undefined,
      agent: undefined,
    },
  });

  // A bare payload keeps the full-list path.
  expect(
    await dispatch(bridge, req(MSG.sessionsList, { chatKey: "relay:acct" })),
  ).toEqual({
    sessions: [
      {
        alias: "a",
        agent: "claude",
        workspace: "/ws",
        transportSession: "t",
        running: false,
      },
    ],
  });
  expect(paged).toHaveLength(2);
});

test("queue.cancel dispatches to cancelQueuedItem and returns its result", async () => {
  const { control, calls } = makeFakeControl();
  const bridge = createControlBridge(control as never);
  const result = await dispatch(
    bridge,
    req(MSG.queueCancel, {
      chatKey: "relay:acct",
      sessionAlias: "a",
      itemId: "q1",
    }),
  );
  expect(result).toEqual({ cancelled: true });
  expect(calls.cancelQueuedItem?.[0]).toEqual({
    chatKey: "relay:acct",
    alias: "a",
    itemId: "q1",
  });
});

test("git.status dispatches through the structured ControlService method", async () => {
  const { control } = makeFakeControl();
  const bridge = createControlBridge(control as never);
  expect(
    await dispatch(bridge, req(MSG.gitStatus, { workspace: "project" })),
  ).toEqual({
    workspace: "project",
    branch: "main",
    detached: false,
    ahead: 0,
    behind: 0,
    worktree: { root: "/repo", linked: false },
    files: [],
    branches: [],
    worktrees: [],
  });
});

test("structured Git mutation RPCs dispatch without accepting raw commands", async () => {
  const { control, calls } = makeFakeControl();
  const bridge = createControlBridge(control as never);

  expect(
    await dispatch(
      bridge,
      req(MSG.gitStage, { workspace: "project", paths: ["a.ts"] }),
    ),
  ).toEqual({ ok: true });
  expect(
    await dispatch(
      bridge,
      req(MSG.gitUnstage, { workspace: "project", paths: ["a.ts"] }),
    ),
  ).toEqual({ ok: true });
  expect(
    await dispatch(
      bridge,
      req(MSG.gitUntrack, { workspace: "project", paths: ["a.ts"] }),
    ),
  ).toEqual({ ok: true });
  expect(
    await dispatch(
      bridge,
      req(MSG.gitDiscard, { workspace: "project", paths: ["a.ts"] }),
    ),
  ).toEqual({ ok: true });
  expect(
    await dispatch(
      bridge,
      req(MSG.gitCommit, { workspace: "project", message: "feat: x" }),
    ),
  ).toMatchObject({ shortHash: "abcdef1" });
  expect(
    await dispatch(
      bridge,
      req(MSG.gitFetch, { workspace: "project", remote: "origin" }),
    ),
  ).toEqual({ ok: true });
  expect(
    await dispatch(bridge, req(MSG.gitPull, { workspace: "project" })),
  ).toEqual({ ok: true });
  expect(
    await dispatch(
      bridge,
      req(MSG.gitPush, {
        workspace: "project",
        setUpstream: true,
        remote: "origin",
      }),
    ),
  ).toEqual({ ok: true });
  expect(
    await dispatch(
      bridge,
      req(MSG.gitCheckout, {
        workspace: "project",
        branch: "feature",
        create: true,
        startPoint: "main",
      }),
    ),
  ).toEqual({ ok: true });
  expect(
    await dispatch(
      bridge,
      req(MSG.gitWorktreeCreate, {
        workspace: "project",
        workspaceName: "project-feature",
        branch: "feature",
        createBranch: true,
      }),
    ),
  ).toMatchObject({ workspace: { name: "project-feature" } });

  expect(calls.gitStage?.[0]).toEqual({
    workspace: "project",
    paths: ["a.ts"],
  });
  expect(calls.gitUntrack?.[0]).toEqual({
    workspace: "project",
    paths: ["a.ts"],
  });
  expect(calls.gitDiscard?.[0]).toEqual({
    workspace: "project",
    paths: ["a.ts"],
  });
  expect(calls.gitPush?.[0]).toEqual({
    workspace: "project",
    options: { setUpstream: true, remote: "origin" },
  });
  expect(calls.gitCheckout?.[0]).toEqual({
    workspace: "project",
    options: { branch: "feature", create: true, startPoint: "main" },
  });
  expect(
    await dispatch(
      bridge,
      req(MSG.gitWorktreeCreate, {
        workspace: "project",
        workspaceName: "escape",
        branch: "feature",
        path: "/tmp/escape",
      }),
    ),
  ).toEqual({
    error: {
      code: "invalid-payload",
      message: `${MSG.gitWorktreeCreate}: malformed payload`,
    },
  });
});

test("session.model.set returns the authoritative reconciled model", async () => {
  const { control } = makeFakeControl({
    setSessionModel: async () => ({
      current: "provider/fallback-model",
      applied: false,
    }),
  });
  const bridge = createControlBridge(control as never);

  expect(
    await dispatch(
      bridge,
      req(MSG.sessionModelSet, {
        chatKey: "relay:acct",
        sessionAlias: "a",
        modelId: "requested-model",
      }),
    ),
  ).toEqual({ ok: false, current: "provider/fallback-model" });
});

test("session.model.get forwards the optional refresh flag to the control method", async () => {
  const calls: unknown[][] = [];
  const { control } = makeFakeControl({
    getSessionModel: async (...args: unknown[]) => {
      calls.push(args);
      return { current: "fresh-a", available: ["fresh-a", "fresh-b"] };
    },
  });
  const bridge = createControlBridge(control as never);

  expect(
    await dispatch(bridge, req(MSG.sessionModelGet, {
      chatKey: "relay:acct",
      sessionAlias: "a",
      refresh: true,
    })),
  ).toEqual({ current: "fresh-a", available: ["fresh-a", "fresh-b"] });
  expect(calls).toEqual([["relay:acct", "a", { refresh: true }]]);

  expect(
    await dispatch(bridge, req(MSG.sessionModelGet, {
      chatKey: "relay:acct",
      sessionAlias: "a",
    })),
  ).toEqual({ current: "fresh-a", available: ["fresh-a", "fresh-b"] });
  expect(calls[1]).toEqual(["relay:acct", "a", undefined]);
});

test("session.model.get rejects a non-boolean refresh before reaching the control method", async () => {
  let called = 0;
  const { control } = makeFakeControl({
    getSessionModel: async () => {
      called += 1;
      return { current: "fresh-a", available: [] };
    },
  });
  const bridge = createControlBridge(control as never);

  expect(
    await dispatch(bridge, req(MSG.sessionModelGet, {
      chatKey: "relay:acct",
      sessionAlias: "a",
      refresh: "yes",
    })),
  ).toMatchObject({ error: { code: "invalid-payload" } });
  expect(called).toBe(0);
});

test("session effort get/set dispatch through the structured control methods", async () => {
  const calls: unknown[][] = [];
  const { control } = makeFakeControl({
    getSessionEffort: async (...args: unknown[]) => {
      calls.push(["get", ...args]);
      return { current: "medium", available: ["low", "medium", "high"] };
    },
    setSessionEffort: async (...args: unknown[]) => {
      calls.push(["set", ...args]);
      return { current: "high", applied: true };
    },
  });
  const bridge = createControlBridge(control as never);

  await expect(
    dispatch(
      bridge,
      req(MSG.sessionEffortGet, {
        chatKey: "relay:acct",
        sessionAlias: "a",
      }),
    ),
  ).resolves.toEqual({
    current: "medium",
    available: ["low", "medium", "high"],
  });
  await expect(
    dispatch(
      bridge,
      req(MSG.sessionEffortSet, {
        chatKey: "relay:acct",
        sessionAlias: "a",
        effort: "high",
      }),
    ),
  ).resolves.toEqual({ ok: true, current: "high" });
  expect(calls).toEqual([
    ["get", "relay:acct", "a"],
    ["set", "relay:acct", "a", "high"],
  ]);
});

test("session.model.set uses the earlier of the Hub deadline and connector work budget", async () => {
  const calls: unknown[][] = [];
  const { control } = makeFakeControl({
    setSessionModel: async (...args: unknown[]) => {
      calls.push(args);
      return { current: "model-b", applied: true };
    },
  });
  const bridge = createControlBridge(
    control as never,
    { now: () => 5_000 } as never,
  );
  const envelope = {
    ...req(MSG.sessionModelSet, {
      chatKey: "relay:acct",
      sessionAlias: "a",
      modelId: "model-b",
    }),
    requestDeadlineAt: 120_000,
    requestBudgetMs: 105_000,
  } as RelayEnvelope;

  await dispatch(bridge, envelope);

  expect(calls).toEqual([
    ["relay:acct", "a", "model-b", { deadlineAt: 110_000 }],
  ]);
});

test("session.model.set delivery delay cannot consume the Hub response reserve", async () => {
  const calls: unknown[][] = [];
  const { control } = makeFakeControl({
    setSessionModel: async (...args: unknown[]) => {
      calls.push(args);
      return { current: "model-b", applied: true };
    },
  });
  // Hub H=0, timeout=45s and reserve=15s: both wire fields carry a 30s
  // work allowance. Delivery at t=20s must retain the absolute t=30s cutoff,
  // rather than restart a fresh 30s budget at the connector.
  const bridge = createControlBridge(
    control as never,
    { now: () => 20_000 } as never,
  );
  await dispatch(bridge, {
    ...req(MSG.sessionModelSet, {
      chatKey: "relay:acct",
      sessionAlias: "a",
      modelId: "model-b",
    }),
    requestDeadlineAt: 30_000,
    requestBudgetMs: 30_000,
  });

  expect(calls[0]?.[3]).toEqual({ deadlineAt: 30_000 });
});

test("session.model.set fails closed when an older Hub omits its request deadline", async () => {
  const calls: unknown[][] = [];
  const { control } = makeFakeControl({
    setSessionModel: async (...args: unknown[]) => {
      calls.push(args);
      return { current: "model-b", applied: true };
    },
  });
  const bridge = createControlBridge(
    control as never,
    { now: () => 5_000 } as never,
  );

  await dispatch(
    bridge,
    req(MSG.sessionModelSet, {
      chatKey: "relay:acct",
      sessionAlias: "a",
      modelId: "model-b",
    }),
  );

  expect(calls[0]?.[3]).toEqual({ deadlineAt: 5_000 });
});

test("session.model.set fails closed when either Hub deadline field is missing", async () => {
  const deadlines: unknown[] = [];
  const { control } = makeFakeControl({
    setSessionModel: async (...args: unknown[]) => {
      deadlines.push(args[3]);
      return { current: "model-b", applied: true };
    },
  });
  const bridge = createControlBridge(
    control as never,
    { now: () => 5_000 } as never,
  );
  const payload = {
    chatKey: "relay:acct",
    sessionAlias: "a",
    modelId: "model-b",
  };

  await dispatch(bridge, {
    ...req(MSG.sessionModelSet, payload),
    requestDeadlineAt: 100_000,
  });
  await dispatch(bridge, {
    ...req(MSG.sessionModelSet, payload),
    requestBudgetMs: 95_000,
  });

  expect(deadlines).toEqual([{ deadlineAt: 5_000 }, { deadlineAt: 5_000 }]);
});

test("sessions.native.list lists, and sessions.create forwards agentSessionId for native resume", async () => {
  const created: unknown[] = [];
  const { control } = makeFakeControl({
    listNativeSessions: async (
      _chatKey: string,
      _agent: string,
      _workspace: string,
    ) => [
      {
        sessionId: "ses_1",
        title: "Old",
        updatedAt: "2026-06-10T00:00:00Z",
        cwd: "/ws",
      },
    ],
    createSession: async (
      chatKey: string,
      alias: string,
      agent: string,
      workspace: string,
      agentSessionId?: string,
    ) => {
      created.push({ chatKey, alias, agent, workspace, agentSessionId });
      return { alias, agent, workspace, transportSession: "t", running: false };
    },
  });
  const bridge = createControlBridge(control as never);

  expect(
    await dispatch(
      bridge,
      req(MSG.sessionsNativeList, {
        chatKey: "relay:acct",
        agent: "codex",
        workspace: "backend",
      }),
    ),
  ).toEqual({
    sessions: [
      {
        sessionId: "ses_1",
        title: "Old",
        updatedAt: "2026-06-10T00:00:00Z",
        cwd: "/ws",
      },
    ],
  });

  await dispatch(
    bridge,
    req(MSG.sessionsCreate, {
      chatKey: "relay:acct",
      alias: "resumed",
      agent: "codex",
      workspace: "backend",
      agentSessionId: "ses_1",
    }),
  );
  expect(created).toEqual([
    {
      chatKey: "relay:acct",
      alias: "resumed",
      agent: "codex",
      workspace: "backend",
      agentSessionId: "ses_1",
    },
  ]);
});

test("agentMessageDeliver fails closed with ROUTE_UNAVAILABLE when deliverAgentMessage is not implemented", async () => {
  const { control } = makeFakeControl();
  const bridge = createControlBridge(control as never);

  const res = await dispatch(
    bridge,
    req(MSG.agentMessageDeliver, {
      sourceNodeId: "node_a",
      sourceEndpointId: "ep_a",
      targetEndpointId: "ep_b",
      messageId: "msg_123",
      content: "hello",
      requestedMode: "auto",
      replyable: true,
    }),
  );

  expect(res).toEqual({
    error: {
      code: "ROUTE_UNAVAILABLE",
      message:
        "Remote agent message delivery is not implemented in this connector runtime",
    },
  });
});

test("scheduled list/create map records to camelCase DTOs; executeAt parsed to Date", async () => {
  const { control, calls } = makeFakeControl();
  const bridge = createControlBridge(control as never);
  expect(
    await dispatch(bridge, req(MSG.scheduledList, { chatKey: "relay:acct" })),
  ).toEqual({
    tasks: [
      {
        id: "ab12",
        sessionAlias: "a",
        executeAt: "2026-06-14T10:00:00.000Z",
        message: "m",
        status: "pending",
        createdAt: "2026-06-13T10:00:00.000Z",
      },
    ],
  });
  await dispatch(
    bridge,
    req(MSG.scheduledCreate, {
      chatKey: "relay:acct",
      sessionAlias: "a",
      executeAt: "2026-06-14T10:00:00.000Z",
      message: "m",
    }),
  );
  const createInput = calls.createScheduledTask?.[0] as { executeAt: Date };
  expect(createInput.executeAt instanceof Date).toBe(true);
});

test("returns bad-request for an invalid executeAt on scheduled.create", async () => {
  const { control, calls } = makeFakeControl();
  const bridge = createControlBridge(control as never);
  expect(
    await dispatch(
      bridge,
      req(MSG.scheduledCreate, {
        chatKey: "relay:acct",
        sessionAlias: "a",
        executeAt: "not-a-date",
        message: "m",
      }),
    ),
  ).toEqual({
    error: {
      code: "bad-request",
      message: "executeAt is not a valid ISO timestamp",
    },
  });
  expect(calls.createScheduledTask).toBeUndefined(); // never forwarded to the control service
});

test("explicit remote agent discovery never falls back to the local agent list", async () => {
  const { control } = makeFakeControl();
  const bridge = createControlBridge(control as never);
  expect(await dispatch(bridge, req(MSG.agentsList, { instanceId: "instance-b" }))).toEqual({
    error: { code: "unsupported-rpc", message: "remote agent discovery is unavailable" },
  });
});

test("agents.list / workspaces.list / workspaces.create dispatch and shape results", async () => {
  const { control, calls } = makeFakeControl();
  const bridge = createControlBridge(control as never);
  expect(await dispatch(bridge, req(MSG.agentsList, {}))).toEqual({
    agents: [
      { name: "codex", driver: "codex" },
      { name: "claude", driver: "claude" },
    ],
  });
  expect(await dispatch(bridge, req(MSG.workspacesList, {}))).toEqual({
    workspaces: [{ name: "home", cwd: "/home", description: "h" }],
  });
  expect(
    await dispatch(
      bridge,
      req(MSG.workspacesCreate, {
        name: "backend",
        cwd: "/srv/backend",
        description: "api",
      }),
    ),
  ).toEqual({
    workspace: { name: "backend", cwd: "/srv/backend", description: "api" },
  });
  expect(calls.createWorkspace?.[0]).toEqual({
    name: "backend",
    cwd: "/srv/backend",
    description: "api",
  });
});

test("workspaces.create rejects missing name or cwd with bad-request", async () => {
  const { control, calls } = makeFakeControl();
  const bridge = createControlBridge(control as never);
  expect(
    await dispatch(
      bridge,
      req(MSG.workspacesCreate, { name: "  ", cwd: "/x" }),
    ),
  ).toEqual({
    error: {
      code: "bad-request",
      message: "workspace name and cwd are required",
    },
  });
  expect(
    await dispatch(bridge, req(MSG.workspacesCreate, { name: "x", cwd: "" })),
  ).toEqual({
    error: {
      code: "bad-request",
      message: "workspace name and cwd are required",
    },
  });
  expect(calls.createWorkspace).toBeUndefined();
});

test("agents.catalog returns the control catalog", async () => {
  const { control } = makeFakeControl({
    listAgentCatalog: () => [
      { driver: "gemini", configured: false, installed: "unknown" },
    ],
  });
  const bridge = createControlBridge(control as never);
  expect(await dispatch(bridge, req(MSG.agentsCatalog, {}))).toEqual({
    agents: [{ driver: "gemini", configured: false, installed: "unknown" }],
  });
});

test("agents.create requires name and driver", async () => {
  const { control } = makeFakeControl({
    createAgent: async (name: string, driver: string) => ({ name, driver }),
  });
  const bridge = createControlBridge(control as never);
  expect(
    await dispatch(
      bridge,
      req(MSG.agentsCreate, { name: "", driver: "gemini" }),
    ),
  ).toMatchObject({
    error: { code: "bad-request" },
  });
  expect(
    await dispatch(
      bridge,
      req(MSG.agentsCreate, { name: "gemini", driver: "gemini" }),
    ),
  ).toEqual({
    agent: { name: "gemini", driver: "gemini" },
  });
});

test("agents.remove and workspaces.remove return ok", async () => {
  const removed: string[] = [];
  const { control } = makeFakeControl({
    removeAgent: async (name: string) => {
      removed.push(`a:${name}`);
    },
    removeWorkspace: async (name: string) => {
      removed.push(`w:${name}`);
    },
  });
  const bridge = createControlBridge(control as never);
  expect(
    await dispatch(bridge, req(MSG.agentsRemove, { name: "gemini" })),
  ).toEqual({ ok: true });
  expect(
    await dispatch(bridge, req(MSG.workspacesRemove, { name: "ws1" })),
  ).toEqual({ ok: true });
  expect(removed).toEqual(["a:gemini", "w:ws1"]);
});

test("control.upload dispatches to uploadFile and returns UploadResult", async () => {
  const uploadResult = {
    id: "u1",
    path: "/tmp/u1.png",
    filename: "photo.png",
    mimeType: "image/png",
    size: 1024,
  };
  const { control } = makeFakeControl({
    uploadFile: async (input: unknown) => uploadResult,
  });
  const bridge = createControlBridge(control as never);

  // happy path: all fields present → returns UploadResult
  expect(
    await dispatch(
      bridge,
      req(MSG.upload, {
        filename: "photo.png",
        content: "abc123",
        mimeType: "image/png",
      }),
    ),
  ).toEqual(uploadResult);

  // missing mimeType fails wire-shape validation (mimeType is a required field) → invalid-payload
  expect(
    await dispatch(
      bridge,
      req(MSG.upload, { filename: "photo.png", content: "abc123" }),
    ),
  ).toEqual({
    error: {
      code: "invalid-payload",
      message: expect.stringContaining(MSG.upload),
    },
  });
});

test("sessions.rename dispatches to setSessionDisplayName and returns ok", async () => {
  const calls: unknown[] = [];
  const { control } = makeFakeControl({
    setSessionDisplayName: async (
      chatKey: string,
      alias: string,
      displayName: string,
    ) => {
      calls.push([chatKey, alias, displayName]);
    },
  });
  const bridge = createControlBridge(control as never);
  const result = await dispatch(
    bridge,
    req(MSG.sessionsRename, {
      chatKey: "relay:acc",
      alias: "backend",
      displayName: "My label",
    }),
  );
  expect(result).toEqual({ ok: true });
  expect(calls).toEqual([["relay:acc", "backend", "My label"]]);
});

test("fs.search passes advanced search options through to control.searchWorkspace", async () => {
  const calls: unknown[] = [];
  const { control } = makeFakeControl({
    searchWorkspace: async (workspace: string, opts: unknown) => {
      calls.push([workspace, opts]);
      return { workspace, query: "x", matches: [], hits: [], truncated: false };
    },
  });
  const bridge = createControlBridge(control as never);
  const result = await dispatch(
    bridge,
    req(MSG.fsSearch, {
      workspace: "w",
      query: "x",
      mode: "content",
      regex: true,
      include: "**/*.ts",
      exclude: "dist/**",
      path: "src",
      matchCase: true,
      wholeWord: true,
    }),
  );
  expect(result).toEqual({
    workspace: "w",
    query: "x",
    matches: [],
    hits: [],
    truncated: false,
  });
  expect(calls).toEqual([
    [
      "w",
      {
        query: "x",
        mode: "content",
        matchCase: true,
        wholeWord: true,
        regex: true,
        include: "**/*.ts",
        exclude: "dist/**",
        path: "src",
      },
    ],
  ]);
});

test("fs.search rejects a missing workspace (required wire field) as invalid-payload", async () => {
  const { control, calls } = makeFakeControl({
    searchWorkspace: async (workspace: string, opts: unknown) => {
      calls.searchWorkspace ??= [];
      calls.searchWorkspace.push([workspace, opts]);
      return { workspace, query: "x", matches: [], hits: [], truncated: false };
    },
  });
  const bridge = createControlBridge(control as never);
  expect(await dispatch(bridge, req(MSG.fsSearch, { query: "x" }))).toEqual({
    error: {
      code: "invalid-payload",
      message: expect.stringContaining(MSG.fsSearch),
    },
  });
  expect(calls.searchWorkspace).toBeUndefined();
});

test("sessions.rename returns bad-request when alias is missing", async () => {
  const { control } = makeFakeControl({
    setSessionDisplayName: async () => {},
  });
  const bridge = createControlBridge(control as never);
  expect(
    await dispatch(
      bridge,
      req(MSG.sessionsRename, {
        chatKey: "relay:acc",
        alias: "",
        displayName: "x",
      }),
    ),
  ).toEqual({
    error: { code: "bad-request", message: "alias is required" },
  });
});

test("unknown type and thrown errors become error payloads", async () => {
  const { control } = makeFakeControl();
  const broken = {
    ...control,
    listSessions: () => {
      throw new Error("boom");
    },
  };
  const bridge = createControlBridge(broken as never);
  expect(await dispatch(bridge, req("control.nope", {}))).toEqual({
    error: {
      code: "unknown-type",
      message: "unsupported rpc type: control.nope",
    },
  });
  expect(
    await dispatch(bridge, req(MSG.sessionsList, { chatKey: "relay:acct" })),
  ).toEqual({ error: { code: "internal", message: "boom" } });
});

test("subscribeControlEvents maps queue-overflow-tip to instance.notice and does not forward a control-event", () => {
  const { control, emit } = makeFakeControl();
  const sent: Array<{ type: string; payload: unknown }> = [];
  subscribeControlEvents(control as never, (type, payload) =>
    sent.push({ type, payload }),
  );
  emit({
    type: "queue-overflow-tip",
    chatKey: "relay:acct",
    sessionAlias: "relay:demo",
    confirmed: true,
    text: "Reply was truncated for size — you can continue.",
  });
  expect(sent).toEqual([
    {
      type: MSG.instanceNotice,
      payload: {
        kind: "queue-overflow",
        text: "Reply was truncated for size — you can continue.",
        chatKey: "relay:acct",
      },
    },
  ]);
});

test("subscribeControlEvents forwards events and unsubscribes", () => {
  const { control, emit } = makeFakeControl();
  const sent: Array<{ type: string; payload: unknown }> = [];
  subscribeControlEvents(control as never, (type, payload) =>
    sent.push({ type, payload }),
  );
  emit({
    type: "sessions-changed",
    readySessionAlias: "docs-2",
    readyTransportSession: "xacpx-docs-2",
  });
  emit({ type: "conversation-router-changed" });
  expect(sent).toEqual([
    {
      type: MSG.instanceEvent,
      payload: {
        event: {
          type: "sessions-changed",
          readySessionAlias: "docs-2",
          readyTransportSession: "xacpx-docs-2",
        },
      },
    },
    {
      type: MSG.instanceEvent,
      payload: { event: { type: "conversation-router-changed" } },
    },
  ]);
});

test("scheduledTaskToDto maps snake_case record", () => {
  expect(
    scheduledTaskToDto({
      id: "i",
      chat_key: "k",
      session_alias: "s",
      execute_at: "e",
      message: "m",
      status: "pending",
      created_at: "c",
    } as never),
  ).toEqual({
    id: "i",
    sessionAlias: "s",
    executeAt: "e",
    message: "m",
    status: "pending",
    createdAt: "c",
  });
});

test("scheduledTaskToDto carries terminal-run fields so the web shows Done/Failed", () => {
  expect(
    scheduledTaskToDto({
      id: "i",
      chat_key: "k",
      session_alias: "s",
      execute_at: "e",
      message: "m",
      status: "failed",
      created_at: "c",
      executed_at: undefined,
      failed_at: "f",
      last_error: "boom",
    } as never),
  ).toEqual({
    id: "i",
    sessionAlias: "s",
    executeAt: "e",
    message: "m",
    status: "failed",
    createdAt: "c",
    failedAt: "f",
    lastError: "boom",
  });
  expect(
    scheduledTaskToDto({
      id: "i",
      chat_key: "k",
      session_alias: "s",
      execute_at: "e",
      message: "m",
      status: "executed",
      created_at: "c",
      executed_at: "x",
    } as never),
  ).toEqual({
    id: "i",
    sessionAlias: "s",
    executeAt: "e",
    message: "m",
    status: "executed",
    createdAt: "c",
    executedAt: "x",
  });
});

import { createControlEventBus } from "../../../../src/control/control-event-bus";

test("subscribeControlEvents maps native session-history into persisted-shaped wire rows", () => {
  const events = createControlEventBus();
  const sent: Array<{ type: string; payload: any }> = [];
  const control = { events } as never;
  const stop = subscribeControlEvents(control, (type, payload) =>
    sent.push({ type, payload }),
  );

  events.emit({
    type: "session-history",
    chatKey: "relay:a",
    sessionAlias: "backend",
    messages: [
      { role: "user", text: "summarize" },
      {
        role: "agent",
        text: "it's a CLI",
        parts: [
          { kind: "reasoning", text: "thinking" },
          {
            kind: "tool",
            tool: {
              toolCallId: "t1",
              toolName: "Read",
              kind: "read",
              status: "success",
              rawInput: { path: "a.ts" },
            },
          },
          { kind: "text", text: "it's a CLI" },
        ],
      },
    ],
  } as never);
  stop();

  const ev = sent[0]!.payload.event;
  expect(ev.type).toBe("session-history");
  expect(ev.sessionAlias).toBe("backend");
  expect(ev.messages[0]).toEqual({ direction: "in", text: "summarize" });
  const agent = ev.messages[1];
  expect(agent.direction).toBe("out");
  expect(agent.text).toBe("it's a CLI");
  expect(agent.structured.parts.map((p: any) => p.type)).toEqual([
    "reasoning",
    "tool",
    "text",
  ]);
  expect(agent.structured.toolSteps[0]).toMatchObject({
    toolCallId: "t1",
    kind: "read",
  });
  expect(agent.structured.reasoning).toBe("thinking");
});

test("subscribeControlEvents normalizes tool-event into a step DTO", () => {
  const events = createControlEventBus();
  const sent: Array<{ type: string; payload: any }> = [];
  const control = { events } as never;
  const stop = subscribeControlEvents(control, (type, payload) =>
    sent.push({ type, payload }),
  );

  events.emit({ type: "turn-started", chatKey: "c", sessionAlias: "s" });
  events.emit({
    type: "tool-event",
    chatKey: "c",
    sessionAlias: "s",
    event: {
      toolCallId: "t1",
      toolName: "Bash",
      kind: "execute",
      status: "success",
      rawInput: { command: "ls" },
    },
  });
  events.emit({
    type: "tool-event",
    chatKey: "c",
    sessionAlias: "s",
    event: {
      toolCallId: "t2",
      toolName: "agent_send",
      kind: "other",
      status: "success",
      rawInput: { to: "agent:node_1:endpoint_peer", message: "ping" },
      rawOutput: { messageId: "msg_3f2a9c1e-7b4d-4e5f-8a6b-2c1d0e9f8a7b", status: "queued", route: "local" },
    },
  });

  expect(sent[0].payload.event).toEqual({
    type: "turn-started",
    chatKey: "c",
    sessionAlias: "s",
  });
  const tool = sent[1].payload.event;
  expect(tool.type).toBe("tool-event");
  expect(tool.step).toMatchObject({
    toolCallId: "t1",
    kind: "execute",
    title: "ls",
  });
  expect(tool.step.detail).toBeUndefined();
  // agent_send receipt correlation must survive the forwarding into the wire step.
  const agentSend = sent[2].payload.event;
  expect(agentSend.type).toBe("tool-event");
  expect(agentSend.step.agentMessageId).toBe("msg_3f2a9c1e-7b4d-4e5f-8a6b-2c1d0e9f8a7b");
  expect(tool.event).toBeUndefined();
});

test("terminal.attach RPC forwards to attachTerminal and returns its result", async () => {
  const { control } = makeFakeControl({
    attachTerminal: mock((id: string) => ({
      ok: true,
      buffer: "SCROLL",
      lastSeq: 3,
    })),
  });
  const bridge = createControlBridge(control as never);
  expect(
    await dispatch(bridge, req(MSG.terminalAttach, { terminalId: "t1" })),
  ).toEqual({ ok: true, buffer: "SCROLL", lastSeq: 3 });
  expect(
    (control.attachTerminal as ReturnType<typeof mock>).mock.calls[0],
  ).toEqual(["t1"]);
});

test("terminal.attach RPC without terminalId is rejected as invalid-payload (terminalId is a required wire field)", async () => {
  const { control } = makeFakeControl({
    attachTerminal: mock(() => ({ ok: false })),
  });
  const bridge = createControlBridge(control as never);
  expect(await dispatch(bridge, req(MSG.terminalAttach, {}))).toEqual({
    error: {
      code: "invalid-payload",
      message: expect.stringContaining(MSG.terminalAttach),
    },
  });
  expect(
    (control.attachTerminal as ReturnType<typeof mock>).mock.calls.length,
  ).toBe(0);
});

test("boundary A: malformed fsWrite is rejected and never touches the filesystem", async () => {
  const { control, calls } = makeFakeControl();
  const bridge = createControlBridge(control as never);
  // missing `content` and `expected` → invalid shape
  const result = await dispatch(
    bridge,
    req(MSG.fsWrite, { workspace: "home", path: "a.txt" }),
  );
  expect(result).toEqual({
    error: {
      code: "invalid-payload",
      message: expect.stringContaining(MSG.fsWrite),
    },
  });
  expect(calls.fsWrite).toBeUndefined();
});

test("boundary A: malformed prompt is rejected and control.prompt is never called", async () => {
  const { control, calls } = makeFakeControl();
  const bridge = createControlBridge(control as never);
  const result = await dispatch(
    bridge,
    req(MSG.prompt, {
      chatKey: "relay:a1",
      sessionAlias: "s" /* no text/senderId */,
    }),
  );
  expect(result).toEqual({
    error: {
      code: "invalid-payload",
      message: expect.stringContaining(MSG.prompt),
    },
  });
  expect(calls.prompt).toBeUndefined();
});

test("boundary A: a well-formed prompt still dispatches to control.prompt", async () => {
  const { control, calls } = makeFakeControl();
  const bridge = createControlBridge(control as never);
  const result = await dispatch(
    bridge,
    req(MSG.prompt, {
      chatKey: "relay:a1",
      sessionAlias: "s",
      text: "hi",
      senderId: "u",
    }),
  );
  expect(result).toEqual({ ok: true, text: "done" });
  expect(calls.prompt?.length).toBe(1);
});

// ── connector-side RPC dispatch timeout ──────────────────────────────────────

type ArmedTimer = { fn: () => void; ms: number };

function makeTimerSeams() {
  const armed: ArmedTimer[] = [];
  const cleared: unknown[] = [];
  return {
    armed,
    cleared,
    setTimeoutFn: (fn: () => void, ms: number) => {
      const timer = { fn, ms };
      armed.push(timer);
      return timer;
    },
    clearTimeoutFn: (timer: unknown) => {
      cleared.push(timer);
    },
  };
}

test("a hung control call responds with a timeout errorPayload instead of hanging the hub pending entry", async () => {
  const seams = makeTimerSeams();
  const { control } = makeFakeControl({
    // Never settles — equivalent to a wedged transport underneath the control API.
    removeSession: () => new Promise(() => {}),
  });
  const bridge = createControlBridge(control as never, seams);

  const responses: unknown[] = [];
  bridge(
    req(MSG.sessionsRemove, { chatKey: "relay:acct", alias: "a" }),
    (payload) => responses.push(payload),
  );

  expect(seams.armed).toHaveLength(1);
  expect(seams.armed[0]!.ms).toBe(60_000);

  seams.armed[0]!.fn();
  expect(responses).toEqual([
    {
      error: {
        code: "timeout",
        message: `rpc ${MSG.sessionsRemove} timed out after 60000ms in the connector`,
      },
    },
  ]);
});

test("core-bounded / long RPC types are exempt from the connector timeout", async () => {
  const seams = makeTimerSeams();
  const { control } = makeFakeControl({
    // Each of these wraps a core operation with its own ceiling (session-init
    // 120s) or is prompt-like; a connector timeout would preempt legit slow
    // work without cancelling it. The hub's 120s request timeout is the backstop.
    createSession: () => new Promise(() => {}),
    listNativeSessions: () => new Promise(() => {}),
    executeCommand: () => new Promise(() => {}),
    setSessionModel: () => new Promise(() => {}),
    setSessionEffort: () => new Promise(() => {}),
  });
  const bridge = createControlBridge(control as never, seams);

  bridge(
    req(MSG.sessionsCreate, {
      chatKey: "relay:acct",
      alias: "a",
      agent: "codex",
      workspace: "ws",
    }),
    () => {},
  );
  bridge(
    req(MSG.sessionsNativeList, {
      chatKey: "relay:acct",
      agent: "codex",
      workspace: "ws",
    }),
    () => {},
  );
  bridge(
    req(MSG.commandExecute, { chatKey: "relay:acct", command: "/status" }),
    () => {},
  );
  bridge(
    req(MSG.sessionModelSet, {
      chatKey: "relay:acct",
      sessionAlias: "a",
      modelId: "model-b",
    }),
    () => {},
  );
  bridge(
    req(MSG.sessionEffortSet, {
      chatKey: "relay:acct",
      sessionAlias: "a",
      effort: "high",
    }),
    () => {},
  );

  // No timer armed for any exempt type.
  expect(seams.armed).toHaveLength(0);
});

test("session archive is bounded by the default connector timeout (core-bounded at 30s)", async () => {
  const seams = makeTimerSeams();
  const { control } = makeFakeControl({
    archiveSession: () => new Promise(() => {}),
  });
  const bridge = createControlBridge(control as never, seams);

  bridge(
    req(MSG.sessionsArchive, { chatKey: "relay:acct", alias: "a" }),
    () => {},
  );

  expect(seams.armed.map((timer) => timer.ms)).toEqual([60_000]);
});

test("prompt dispatch is never bounded by the connector timeout (interactive turn)", async () => {
  const seams = makeTimerSeams();
  const { control } = makeFakeControl();
  const bridge = createControlBridge(control as never, seams);

  const result = await dispatch(
    bridge,
    req(MSG.prompt, {
      chatKey: "relay:acct",
      sessionAlias: "a",
      text: "hi",
      senderId: "acct",
      isOwner: true,
    }),
  );

  expect(result).toEqual({ ok: true, text: "done" });
  expect(seams.armed).toHaveLength(0);
});

test("a dispatch that resolves in time clears its timer and a late timeout fire is a no-op", async () => {
  const seams = makeTimerSeams();
  const { control } = makeFakeControl();
  const bridge = createControlBridge(control as never, seams);

  const responses: unknown[] = [];
  await new Promise((resolve) =>
    bridge(req(MSG.sessionsList, {}), (payload) => {
      responses.push(payload);
      resolve(undefined);
    }),
  );

  expect(seams.cleared).toEqual([seams.armed[0]]);
  // Even if the timer somehow fired afterwards, respond must not run twice.
  seams.armed[0]!.fn();
  expect(responses).toHaveLength(1);
});

test("a late resolution after the timeout fired does not respond a second time", async () => {
  const seams = makeTimerSeams();
  let settle: ((value: unknown) => void) | undefined;
  const { control } = makeFakeControl({
    removeSession: () =>
      new Promise((resolve) => {
        settle = resolve;
      }),
  });
  const bridge = createControlBridge(control as never, seams);

  const responses: unknown[] = [];
  bridge(
    req(MSG.sessionsRemove, { chatKey: "relay:acct", alias: "a" }),
    (payload) => responses.push(payload),
  );

  seams.armed[0]!.fn();
  settle!({ wasActive: false });
  // Let the .then(respondOnce) microtask run.
  await Promise.resolve();
  await Promise.resolve();

  expect(responses).toHaveLength(1);
  expect((responses[0] as { error: { code: string } }).error.code).toBe(
    "timeout",
  );
});

test("custom timeout value overrides the default for bounded RPCs", async () => {
  const seams = makeTimerSeams();
  const { control } = makeFakeControl({
    removeSession: () => new Promise(() => {}),
    archiveSession: () => new Promise(() => {}),
  });
  const bridge = createControlBridge(control as never, {
    ...seams,
    timeoutMs: 1_000,
  });

  bridge(
    req(MSG.sessionsRemove, { chatKey: "relay:acct", alias: "a" }),
    () => {},
  );
  bridge(
    req(MSG.sessionsArchive, { chatKey: "relay:acct", alias: "a" }),
    () => {},
  );

  expect(seams.armed.map((timer) => timer.ms)).toEqual([1_000, 1_000]);
});

test("fsBrowse maps to browseDirectories and rejects malformed payloads", async () => {
  const { control, calls } = makeFakeControl();
  const bridge = createControlBridge(control as never);
  const ok = await dispatch(bridge, req(MSG.fsBrowse, { path: "/srv" }));
  expect(calls.browseDirectories).toEqual(["/srv"]);
  expect((ok as { path: string }).path).toBe("/srv");
  const bad = await dispatch(bridge, req(MSG.fsBrowse, { path: 7 }));
  expect(bad).toMatchObject({ error: { code: "invalid-payload" } });
  expect(await dispatch(bridge, req(MSG.fsBrowse, {}))).toMatchObject({
    path: "/home",
  });
});

test("Bot and Conversation RPCs dispatch to Control product IDs", async () => {
  const prompts: unknown[] = [];
  const cancels: string[] = [];
  const { control } = makeFakeControl({
    listBots: () => [{ id: "bot_1", name: "Reviewer", agent: "codex", workspace: "backend", enabled: true, updatedAt: "t" }],
    promptConversation: async (input: unknown) => {
      prompts.push(input);
      return {
        reused: false,
        conversationId: "conversation_1",
        topicId: "topic_1",
        requestId: "req",
        run: { id: "run_1", conversationId: "conversation_1", topicId: "topic_1", requestMessageId: "cmsg", requestId: "req", mode: "explicit", state: "queued", profileRevision: 1, createdAt: "t" },
        message: { id: "cmsg", conversationId: "conversation_1", topicId: "topic_1", seq: 1, role: "human", content: "hi", createdAt: "t" },
        memberTurn: { id: "mturn_1", runId: "run_1", conversationId: "conversation_1", topicId: "topic_1", botId: "bot_1", batch: 0, attempt: 1, origin: "human-explicit", state: "queued", createdAt: "t" },
      };
    },
    cancelRun: async (runId: string) => {
      cancels.push(runId);
      return { id: runId, conversationId: "conversation_1", topicId: "topic_1", requestMessageId: "cmsg", requestId: "req", mode: "explicit", state: "cancelled", profileRevision: 1, createdAt: "t", memberTurns: [] };
    },
  });
  const bridge = createControlBridge(control as never);
  expect(await dispatch(bridge, req(MSG.botsList, {}))).toEqual({
    bots: [expect.objectContaining({ id: "bot_1" })],
  });
  expect(await dispatch(bridge, req(MSG.conversationPrompt, {
    conversationId: "conversation_1",
    topicId: "topic_1",
    requestId: "req",
    text: "hi",
  }))).toMatchObject({ run: { id: "run_1" } });
  expect(prompts[0]).toEqual({
    conversationId: "conversation_1",
    topicId: "topic_1",
    requestId: "req",
    text: "hi",
  });
  expect(await dispatch(bridge, req(MSG.runsCancel, { runId: "run_1" }))).toMatchObject({
    run: { id: "run_1", state: "cancelled" },
  });
  expect(cancels).toEqual(["run_1"]);
});

test("scoped member cancellation dispatches both product IDs and preserves the Run response", async () => {
  const cancels: unknown[] = [];
  const run = { id: "run_1", state: "running", memberTurns: [{ id: "mturn_1", state: "cancelled" }] };
  const { control } = makeFakeControl({
    cancelMemberTurn: async (runId: string, memberTurnId: string) => {
      cancels.push([runId, memberTurnId]);
      return run;
    },
  });
  const bridge = createControlBridge(control as never);
  expect(await dispatch(bridge, req(MSG.runsCancelMember, { runId: "run_1", memberTurnId: "mturn_1" }))).toEqual({ run });
  expect(cancels).toEqual([["run_1", "mturn_1"]]);
  for (const payload of [{ runId: "run_1" }, { runId: "run_1", memberTurnId: "mturn_1", extra: true }]) {
    expect(await dispatch(bridge, req(MSG.runsCancelMember, payload))).toMatchObject({ error: { code: "invalid-payload" } });
  }
  expect(cancels).toHaveLength(1);
});

test("scoped member cancellation reports unsupported-rpc on older cores", async () => {
  const { control } = makeFakeControl();
  const bridge = createControlBridge(control as never);
  expect(await dispatch(bridge, req(MSG.runsCancelMember, { runId: "run_1", memberTurnId: "mturn_1" }))).toMatchObject({
    error: { code: "unsupported-rpc" },
  });
});

test("pause and resume dispatch their CAS payload and preserve the Run response", async () => {
  const calls: unknown[] = [];
  const run = { id: "run_1", state: "paused", controlRevision: 4, memberTurns: [] };
  const { control } = makeFakeControl({
    pauseRun: async (input: unknown) => {
      calls.push(["pause", input]);
      return { changed: true, run };
    },
    resumeRun: async (input: unknown) => {
      calls.push(["resume", input]);
      return { changed: true, run: { ...run, state: "running" } };
    },
  });
  const bridge = createControlBridge(control as never);
  expect(await dispatch(bridge, req(MSG.runsPause, {
    runId: "run_1", requestId: "ctl_1", controlRevision: 3,
  }))).toEqual({ changed: true, run });
  expect(await dispatch(bridge, req(MSG.runsResume, {
    runId: "run_1", requestId: "ctl_2", controlRevision: 4,
  }))).toEqual({ changed: true, run: { ...run, state: "running" } });
  expect(calls).toEqual([
    ["pause", { runId: "run_1", requestId: "ctl_1", controlRevision: 3 }],
    ["resume", { runId: "run_1", requestId: "ctl_2", controlRevision: 4 }],
  ]);
  for (const payload of [
    { runId: "run_1", requestId: "ctl_3" },
    { runId: "run_1", requestId: "ctl_3", controlRevision: -1 },
    { runId: "run_1", requestId: "ctl_3", controlRevision: 1, extra: true },
  ]) {
    expect(await dispatch(bridge, req(MSG.runsPause, payload))).toMatchObject({ error: { code: "invalid-payload" } });
  }
  expect(calls).toHaveLength(2);
});

test("pause and resume report unsupported-rpc on older cores instead of a silent no-op", async () => {
  const { control } = makeFakeControl();
  const bridge = createControlBridge(control as never);
  expect(await dispatch(bridge, req(MSG.runsPause, {
    runId: "run_1", requestId: "ctl_1", controlRevision: 0,
  }))).toMatchObject({ error: { code: "unsupported-rpc" } });
  expect(await dispatch(bridge, req(MSG.runsResume, {
    runId: "run_1", requestId: "ctl_2", controlRevision: 0,
  }))).toMatchObject({ error: { code: "unsupported-rpc" } });
});

test("conversation history direction and topic runs list dispatch with product IDs", async () => {
  const history: unknown[] = [];
  const { control } = makeFakeControl({
    conversationHistory: (input: unknown) => {
      history.push(input);
      return { conversationId: "conversation_1", topicId: "topic_1", messages: [], hasMoreBefore: false, hasMoreAfter: false };
    },
    listTopicRuns: (conversationId: string, topicId: string, limit?: number) => ({
      runs: [{ id: "run_tail", conversationId, topicId, requestMessageId: "cmsg", requestId: "req", mode: "explicit", state: "completed", profileRevision: 1, createdAt: "t", ...(limit === 1 ? { limited: true } : {}) }],
      activeRunId: "run_tail",
    }),
  });
  const bridge = createControlBridge(control as never);
  const tail = await dispatch(bridge, req(MSG.conversationHistory, {
    conversationId: "conversation_1",
    topicId: "topic_1",
    limit: 20,
    direction: "newest-first",
  }));
  expect(history[0]).toMatchObject({ direction: "newest-first" });
  expect(tail).toMatchObject({ hasMoreBefore: false });
  expect(await dispatch(bridge, req(MSG.runsList, {
    conversationId: "conversation_1",
    topicId: "topic_1",
  }))).toMatchObject({
    conversationId: "conversation_1",
    topicId: "topic_1",
    runs: [{ id: "run_tail" }],
    activeRunId: "run_tail",
  });
  expect(await dispatch(bridge, req(MSG.runsList, {
    conversationId: "conversation_1",
    topicId: "other",
  }))).toMatchObject({ runs: [{ id: "run_tail" }] });
  expect(await dispatch(bridge, req(MSG.runsList, {
    conversationId: "conversation_1",
    topicId: "topic_1",
    limit: 1,
  }))).toMatchObject({ runs: [{ id: "run_tail" }] });
  expect(await dispatch(bridge, req(MSG.runsList, {
    conversationId: "conversation_1",
    topicId: "topic_1",
    limit: "many",
  }))).toMatchObject({ error: { code: "invalid-payload" } });
});

test("Conversation binding management dispatches sanitized payloads without execution authority", async () => {
  const bindings = [{ chatKey: "discord:default:g:channel", conversationId: "g", topicId: "t" }];
  const set: unknown[] = [], removed: unknown[] = [];
  const { control } = makeFakeControl({ listConversationBindings: () => bindings,
    bindConversation: async (input: unknown) => { set.push(input); return input; },
    unbindConversation: async (chatKey: string) => { removed.push(chatKey); },
  });
  const bridge = createControlBridge(control as never);
  expect(await dispatch(bridge, req(MSG.conversationBindingsList, {}))).toEqual({ bindings });
  expect(await dispatch(bridge, req(MSG.conversationBindingsSet, { ...bindings[0], humanIngress: { senderId: "forged" } })))
    .toEqual({ binding: bindings[0] });
  expect(set).toEqual([bindings[0]]);
  expect(await dispatch(bridge, req(MSG.conversationBindingsDelete, { chatKey: bindings[0]!.chatKey }))).toEqual({ ok: true });
  expect(removed).toEqual([bindings[0]!.chatKey]);
  expect(await dispatch(bridge, req(MSG.conversationBindingsSet, { chatKey: 5 }))).toMatchObject({ error: { code: "invalid-payload" } });
});

test("conversation.prompt with Hub-stamped ingress uses trusted accept, not public promptConversation", async () => {
  const publicPrompts: unknown[] = [];
  const trusted: Array<{ input: unknown; ingress: unknown }> = [];
  const { control } = makeFakeControl({
    promptConversation: async (input: unknown) => {
      publicPrompts.push(input);
      return {
        reused: false,
        conversationId: "conversation_1",
        topicId: "topic_1",
        requestId: "req",
        run: { id: "run_public", conversationId: "conversation_1", topicId: "topic_1", requestMessageId: "cmsg", requestId: "req", mode: "explicit", state: "queued", profileRevision: 1, createdAt: "t" },
        message: { id: "cmsg", conversationId: "conversation_1", topicId: "topic_1", seq: 1, role: "human", content: "hi", createdAt: "t" },
        memberTurn: { id: "mturn_1", runId: "run_public", conversationId: "conversation_1", topicId: "topic_1", botId: "bot_1", batch: 0, attempt: 1, origin: "recovery", state: "queued", createdAt: "t" },
      };
    },
  });
  const ingress = {
    chatKey: "relay:acct",
    senderId: "acct",
    accountId: "acct",
    senderName: "Ada",
    isOwner: true,
  };
  const bridge = createControlBridge(control as never, {
    trustedConversationPrompt: async (input, nextIngress) => {
      trusted.push({ input, ingress: nextIngress });
      return {
        reused: false,
        conversationId: input.conversationId,
        topicId: input.topicId,
        requestId: input.requestId,
        run: { id: "run_trusted", conversationId: input.conversationId, topicId: input.topicId, requestMessageId: "cmsg", requestId: input.requestId, mode: "explicit", state: "queued", profileRevision: 1, createdAt: "t" },
        message: { id: "cmsg", conversationId: input.conversationId, topicId: input.topicId, seq: 1, role: "human", content: input.text, createdAt: "t" },
        memberTurn: { id: "mturn_t", runId: "run_trusted", conversationId: input.conversationId, topicId: input.topicId, botId: "bot_1", batch: 0, attempt: 1, origin: "human-explicit", state: "queued", createdAt: "t" },
      };
    },
  });
  expect(await dispatch(bridge, req(MSG.conversationPrompt, {
    conversationId: "conversation_1",
    topicId: "topic_1",
    requestId: "req",
    text: "hi",
    humanIngress: ingress,
    executionOrigin: "human",
  }))).toMatchObject({ run: { id: "run_trusted" } });
  expect(publicPrompts).toHaveLength(0);
  expect(trusted).toEqual([{
    input: {
      conversationId: "conversation_1",
      topicId: "topic_1",
      requestId: "req",
      text: "hi",
    },
    ingress,
  }]);
});

test("conversation.prompt without Hub ingress stays on public promptConversation", async () => {
  const publicPrompts: unknown[] = [];
  const { control } = makeFakeControl({
    promptConversation: async (input: unknown) => {
      publicPrompts.push(input);
      return {
        reused: false,
        conversationId: "conversation_1",
        topicId: "topic_1",
        requestId: "req",
        run: { id: "run_public", conversationId: "conversation_1", topicId: "topic_1", requestMessageId: "cmsg", requestId: "req", mode: "explicit", state: "queued", profileRevision: 1, createdAt: "t" },
        message: { id: "cmsg", conversationId: "conversation_1", topicId: "topic_1", seq: 1, role: "human", content: "hi", createdAt: "t" },
        memberTurn: { id: "mturn_1", runId: "run_public", conversationId: "conversation_1", topicId: "topic_1", botId: "bot_1", batch: 0, attempt: 1, origin: "recovery", state: "queued", createdAt: "t" },
      };
    },
  });
  const bridge = createControlBridge(control as never, {
    trustedConversationPrompt: async () => {
      throw new Error("trusted path must not run without Hub ingress");
    },
  });
  expect(await dispatch(bridge, req(MSG.conversationPrompt, {
    conversationId: "conversation_1",
    topicId: "topic_1",
    requestId: "req",
    text: "hi",
    humanIngress: { chatKey: "bot:conversation_1:topic_1", senderId: "acct" },
  }))).toMatchObject({ run: { id: "run_public" } });
  expect(publicPrompts).toEqual([{
    conversationId: "conversation_1",
    topicId: "topic_1",
    requestId: "req",
    text: "hi",
  }]);
});
test("Topic creation bridge forwards optional concurrency policy and rejects invalid values", async () => {
  const calls: unknown[][] = [];
  const create = async (...args: unknown[]) => { calls.push(args); return { id: "topic" }; };
  const { control } = makeFakeControl({ createTopic: create, createGroupTopic: create });
  const bridge = createControlBridge(control as never);
  for (const kind of [MSG.topicsCreate, MSG.groupTopicsCreate]) {
    const base = { conversationId: "c", title: "t", ...(kind === MSG.groupTopicsCreate
      ? { target: { workspace: "backend", isolation: "shared" } } : {}) };
    expect(await dispatch(bridge, req(kind, { ...base, maxConcurrentMemberTurns: 2 }))).toMatchObject({ topic: { id: "topic" } });
    expect(calls.at(-1)?.at(-1)).toEqual({ maxConcurrentMemberTurns: 2 });
    expect(await dispatch(bridge, req(kind, { ...base, maxConcurrentMemberTurns: 0 }))).toMatchObject({ error: { code: "invalid-payload" } });
  }
  expect(calls).toHaveLength(2);
});

test("group CRUD and topic lifecycle dispatch with product IDs", async () => {
  const calls: Record<string, unknown[]> = {};
  const record = (name: string, arg: unknown) => {
    (calls[name] ??= []).push(arg);
  };
  const { control } = makeFakeControl({
    createGroup: async (input: unknown) => {
      record("createGroup", input);
      return { id: "conversation_g", kind: "group", title: "Release Team", botIds: ["bot_a", "bot_b"], createdAt: "t", updatedAt: "t" };
    },
    updateGroup: async (id: string, patch: unknown) => {
      record("updateGroup", { id, patch });
      return { id, kind: "group", title: "Release Team", botIds: ["bot_a", "bot_b"], createdAt: "t", updatedAt: "t" };
    },
    deleteGroup: async (id: string) => {
      record("deleteGroup", id);
      return { ok: true };
    },
    getGroup: (id: string) => ({
      id, kind: "group", title: "Release Team", botIds: ["bot_a", "bot_b"], topics: [], createdAt: "t", updatedAt: "t",
    }),
    createGroupTopic: async (conversationId: string, title: string, target: unknown) => {
      record("createGroupTopic", { conversationId, title, target });
      return { id: "topic_1", conversationId, title, status: "active", createdAt: "t", updatedAt: "t" };
    },
    setGroupTopicIsolation: async (conversationId: string, topicId: string, isolation: string) => {
      record("setGroupTopicIsolation", { conversationId, topicId, isolation });
      return {
        id: topicId, conversationId, title: "T", status: "active", createdAt: "t", updatedAt: "t",
        executionTarget: { workspace: "backend", isolation },
      };
    },
    archiveGroupTopic: async (conversationId: string, topicId: string) => {
      record("archiveGroupTopic", { conversationId, topicId });
      return { id: topicId, conversationId, title: "T", status: "archived", createdAt: "t", updatedAt: "t" };
    },
    teardownGroupTopic: async (conversationId: string, topicId: string) => {
      record("teardownGroupTopic", { conversationId, topicId });
      return { ok: true };
    },
  });
  const bridge = createControlBridge(control as never);
  expect(await dispatch(bridge, req(MSG.groupsCreate, {
    title: "Release Team", botIds: ["bot_a", "bot_b"], leadBotId: "bot_a",
  }))).toMatchObject({ group: { id: "conversation_g" } });
  expect(await dispatch(bridge, req(MSG.groupsUpdate, { id: "conversation_g", title: "Renamed" }))).toMatchObject({
    group: { id: "conversation_g" },
  });
  expect(await dispatch(bridge, req(MSG.groupsGet, { id: "conversation_g" }))).toMatchObject({
    group: { id: "conversation_g" },
  });
  expect(await dispatch(bridge, req(MSG.groupTopicsCreate, {
    conversationId: "conversation_g", title: "Sprint 1",
    target: { workspace: "backend", isolation: "shared-single-writer" },
  }))).toMatchObject({ topic: { id: "topic_1" } });
  expect(await dispatch(bridge, req(MSG.groupTopicsSetIsolation, {
    conversationId: "conversation_g", topicId: "topic_1", isolation: "worktree-per-member",
  }))).toMatchObject({ topic: { executionTarget: { isolation: "worktree-per-member" } } });
  expect(await dispatch(bridge, req(MSG.groupTopicsArchive, {
    conversationId: "conversation_g", topicId: "topic_1",
  }))).toMatchObject({ topic: { status: "archived" } });
  expect(await dispatch(bridge, req(MSG.groupTopicsTeardown, {
    conversationId: "conversation_g", topicId: "topic_1",
  }))).toEqual({ ok: true });
  // Malformed payloads fail closed at the wire validator, never reach control.
  // (min-two membership is a domain rule in BotService; the wire only checks shape.)
  expect(await dispatch(bridge, req(MSG.groupsCreate, { title: "Solo", botIds: "only" }))).toMatchObject({
    error: { code: "invalid-payload" },
  });
  expect(await dispatch(bridge, req(MSG.groupTopicsCreate, {
    conversationId: "conversation_g", title: "Bad", target: { workspace: "backend", isolation: "mesh" },
  }))).toMatchObject({ error: { code: "invalid-payload" } });
  expect(await dispatch(bridge, req(MSG.groupTopicsSetIsolation, {
    conversationId: "conversation_g", topicId: "topic_1", isolation: "mesh",
  }))).toMatchObject({ error: { code: "invalid-payload" } });
  await dispatch(bridge, req(MSG.groupsDelete, { id: "conversation_g" }));
  expect(calls.deleteGroup).toEqual(["conversation_g"]);
  expect(calls.setGroupTopicIsolation).toEqual([
    { conversationId: "conversation_g", topicId: "topic_1", isolation: "worktree-per-member" },
  ]);
});

test("PR7 groups.list dispatches and structured prompt target passes through", async () => {
  const prompts: unknown[] = [];
  const { control } = makeFakeControl({
    listGroups: () => [{ id: "conversation_g", kind: "group", title: "Team", botIds: ["bot_a", "bot_b"] }],
    promptConversation: async (input: unknown) => {
      prompts.push(input);
      return { ok: true };
    },
  });
  const bridge = createControlBridge(control as never);
  expect(await dispatch(bridge, req(MSG.groupsList, {}))).toMatchObject({
    groups: [{ id: "conversation_g" }],
  });
  expect(await dispatch(bridge, req(MSG.conversationPrompt, {
    conversationId: "conversation_g",
    topicId: "topic_1",
    requestId: "req",
    text: "ship it",
    target: { mode: "members", botIds: ["bot_a", "bot_b"] },
  }))).toMatchObject({ ok: true });
  expect(prompts).toEqual([{
    conversationId: "conversation_g",
    topicId: "topic_1",
    requestId: "req",
    text: "ship it",
    target: { mode: "members", botIds: ["bot_a", "bot_b"] },
  }]);
  expect(await dispatch(bridge, req(MSG.conversationPrompt, {
    conversationId: "conversation_g",
    topicId: "topic_1",
    requestId: "req",
    text: "bad",
    target: { mode: "members", botIds: [] },
  }))).toMatchObject({ error: { code: "invalid-payload" } });
});

test("Direct completion query and references are validated and never silently downgraded", async () => {
  const calls:unknown[]=[];
  const {control}=makeFakeControl({getConversationCompletions:async(input:unknown)=>{calls.push(input);return {version:1};},promptConversation:async(input:unknown)=>{calls.push(input);return {ok:true};}});
  const bridge=createControlBridge(control as never);
  const scope={conversationId:"c",topicId:"t"};
  expect(await dispatch(bridge,req(MSG.conversationCompletionsGet,{...scope,query:"same",cursor:64}))).toEqual({version:1});
  expect(calls[0]).toEqual({...scope,query:"same",cursor:64});
  expect(await dispatch(bridge,req(MSG.conversationCompletionsGet,{...scope,sessionAlias:"hidden"}))).toMatchObject({error:{code:"invalid-payload"}});
  const input={...scope,requestId:"r",text:" 😀 @B ",agentMentions:[{range:[4,6],handle:"agent:n:b"}]};
  expect(await dispatch(bridge,req(MSG.conversationPrompt,input))).toEqual({ok:true});expect(calls[1]).toEqual(input);
  const old=createControlBridge(makeFakeControl({promptConversation:async()=>{throw new Error("must not reach old daemon");}}).control as never);
  expect(await dispatch(old,req(MSG.conversationPrompt,input))).toMatchObject({error:{code:"unsupported-agent-mentions"}});
  expect(await dispatch(old,req(MSG.conversationCompletionsGet,scope))).toMatchObject({error:{code:"unsupported"}});
});

test("private peer correlated streams never reach Relay reconnect mirrors",()=>{
  const {control,emit}=makeFakeControl({isPrivateConversationTopic:(id:string)=>id==="peer"});
  const forwarded:unknown[]=[];subscribeControlEvents(control as never,(type,payload)=>forwarded.push({type,payload}));
  const event={type:"agent-commands",chatKey:"bot:c:peer",sessionAlias:"hidden",commands:[{name:"private"}],conversation:{conversationId:"c",topicId:"peer",botId:"b",runId:"r",memberTurnId:"m"}};
  emit(event);expect(forwarded).toHaveLength(0);
  emit({...event,conversation:{...event.conversation,topicId:"human"}});expect(forwarded).toHaveLength(1);
});

test("jev get forwards an empty read and returns the masked settings", async () => {
  const seen: unknown[] = [];
  const settings = {
    endpoint: "https://api.typesafe.ai/v1/systemone",
    model: "jev-1.13.0",
    keyConfigured: true,
    keyMasked: "sk-…abcd",
  };
  const { control } = makeFakeControl({
    getJevSettings: async () => {
      seen.push("get");
      return settings;
    },
  });
  const bridge = createControlBridge(control as never);
  expect(await dispatch(bridge, req(MSG.jevGet, {}))).toEqual(settings);
  // A non-empty payload is refused; an absent payload reads as the empty read
  // (the same shape `control.conversations.router.get` accepts).
  expect(await dispatch(bridge, req(MSG.jevGet, { apiKey: "sk-x" }))).toMatchObject({
    error: { code: "invalid-payload" },
  });
  expect(seen).toEqual(["get"]);
});

test("jev update forwards the parsed patch and returns the new settings", async () => {
  const seen: unknown[] = [];
  const settings = {
    endpoint: "https://api.typesafe.ai/v1/systemone",
    model: "jev-1.13.0",
    keyConfigured: true,
    keyMasked: "sk-…1234",
  };
  const { control } = makeFakeControl({
    updateJevSettings: async (patch: unknown) => {
      seen.push(patch);
      return settings;
    },
  });
  const bridge = createControlBridge(control as never);
  for (const payload of [{}, { endpoint: "https://x/v1" }, { apiKey: null }, { proxyUrl: null }, { apiKey: "sk-new" }]) {
    expect(await dispatch(bridge, req(MSG.jevUpdate, payload))).toEqual(settings);
  }
  expect(seen).toEqual([{}, { endpoint: "https://x/v1" }, { apiKey: null }, { proxyUrl: null }, { apiKey: "sk-new" }]);
  for (const bad of [null, [], { endpoint: 5 }, { apiKey: 5 }, { enabled: true }]) {
    expect(await dispatch(bridge, req(MSG.jevUpdate, bad))).toMatchObject({
      error: { code: "invalid-payload" },
    });
  }
  expect(seen).toHaveLength(5);
});

test("jev test forwards the optional unsaved key and returns the classified result", async () => {
  const seen: unknown[] = [];
  const { control } = makeFakeControl({
    testJevConnection: async (payload: unknown) => {
      seen.push(payload);
      return { ok: false, code: "region-blocked", message: "blocked" };
    },
  });
  const bridge = createControlBridge(control as never);
  expect(await dispatch(bridge, req(MSG.jevTest, {}))).toEqual({ ok: false, code: "region-blocked", message: "blocked" });
  expect(await dispatch(bridge, req(MSG.jevTest, { apiKey: "sk-unsaved" }))).toEqual({ ok: false, code: "region-blocked", message: "blocked" });
  expect(seen).toEqual([{}, { apiKey: "sk-unsaved" }]);
  for (const bad of [{ apiKey: 5 }, { endpoint: "https://x" }]) {
    expect(await dispatch(bridge, req(MSG.jevTest, bad))).toMatchObject({
      error: { code: "invalid-payload" },
    });
  }
});

test("a connector without the Jev RPCs answers unsupported instead of a blank form", async () => {
  const { control } = makeFakeControl({});
  delete (control as Record<string, unknown>).getJevSettings;
  delete (control as Record<string, unknown>).updateJevSettings;
  delete (control as Record<string, unknown>).testJevConnection;
  const bridge = createControlBridge(control as never);
  for (const [type, payload] of [[MSG.jevGet, {}], [MSG.jevUpdate, { endpoint: "https://x" }], [MSG.jevTest, {}]] as const) {
    expect(await dispatch(bridge, req(type, payload))).toMatchObject({
      error: { code: "unsupported" },
    });
  }
});

test("group.topics.fork dispatches, maps malformed payloads, and refuses old cores", async () => {
  const forks: unknown[] = [];
  const { control } = makeFakeControl({
    forkGroupTopic: async (input: unknown) => {
      forks.push(input);
      return { id: "topic_dst", conversationId: "conversation_g", title: "Fork", status: "active" };
    },
  });
  const bridge = createControlBridge(control as never);
  const input = {
    conversationId: "conversation_g",
    sourceTopicId: "topic_src",
    targetTopicId: "topic_dst",
    requestId: "fork-1",
    sourcePoint: { type: "run", runId: "run_1" },
  };
  expect(await dispatch(bridge, req(MSG.groupTopicsFork, input))).toMatchObject({ topic: { id: "topic_dst" } });
  expect(forks).toEqual([input]);
  expect(await dispatch(bridge, req(MSG.groupTopicsFork, { ...input, sourcePoint: { type: "nope" } }))).toMatchObject({
    error: { code: "invalid-payload" },
  });
  const old = createControlBridge(makeFakeControl().control as never);
  expect(await dispatch(old, req(MSG.groupTopicsFork, input))).toMatchObject({
    error: { code: "unsupported-rpc" },
  });
});

test("direct.topics.fork dispatches, maps malformed payloads, and refuses old cores", async () => {
  const forks: unknown[] = [];
  const { control } = makeFakeControl({
    forkDirectTopic: async (input: unknown) => {
      forks.push(input);
      return { id: "topic_dst", conversationId: "conversation_d", title: "Fork", status: "active" };
    },
  });
  const bridge = createControlBridge(control as never);
  const input = {
    conversationId: "conversation_d",
    sourceTopicId: "topic_src",
    targetTopicId: "topic_dst",
    requestId: "fork-1",
    sourcePoint: { type: "run", runId: "run_1" },
  };
  expect(await dispatch(bridge, req(MSG.directTopicsFork, input))).toMatchObject({ topic: { id: "topic_dst" } });
  expect(forks).toEqual([input]);
  expect(await dispatch(bridge, req(MSG.directTopicsFork, { ...input, sourcePoint: { type: "nope" } }))).toMatchObject({
    error: { code: "invalid-payload" },
  });
  // A core that only knows the Group fork must answer `unsupported-rpc`, which
  // is what keeps the Web's Direct entry hidden behind the capability.
  const old = createControlBridge(makeFakeControl().control as never);
  expect(await dispatch(old, req(MSG.directTopicsFork, input))).toMatchObject({
    error: { code: "unsupported-rpc" },
  });
});
