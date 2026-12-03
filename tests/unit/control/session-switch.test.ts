import { expect, test } from "bun:test";

import { ControlService } from "../../../src/control/control-service";
import { CommandTimeoutError } from "../../../src/transport/command-timeouts";
import type { AppConfig } from "../../../src/config/types";
import { SessionService } from "../../../src/sessions/session-service";
import { createEmptyState, type AppState } from "../../../src/state/types";
import type { StateStore } from "../../../src/state/state-store";
import { registerKnownChannelId } from "../../../src/channels/channel-scope";

registerKnownChannelId("relay");

function config(): AppConfig {
  return {
    transport: { type: "acpx-bridge", permissionMode: "approve-all", nonInteractivePermissions: "deny" },
    logging: { level: "info", maxSizeBytes: 1024, maxFiles: 2, retentionDays: 1 },
    channel: { type: "weixin", replyMode: "stream" },
    channels: [{ id: "weixin", type: "weixin", enabled: true }],
    agents: { codex: { driver: "codex" }, claude: { driver: "claude" } },
    workspaces: { backend: { cwd: "/tmp/backend" } },
    orchestration: {
      maxPendingAgentRequestsPerCoordinator: 3,
      allowWorkerChainedRequests: false,
      allowedAgentRequestTargets: [],
      allowedAgentRequestRoles: [],
    },
  };
}

class MemoryStore implements Pick<StateStore, "save" | "saveNow"> {
  states: AppState[] = [];
  async save(state: AppState) { this.states.push(structuredClone(state)); }
  async saveNow(state: AppState) { this.states.push(structuredClone(state)); }
}

async function fixture(options: { remoteAgents?: string[]; failPromptOnce?: boolean; failRelease?: boolean; timeoutModel?: boolean; timeoutEffort?: boolean; rejectModel?: boolean; failFreshEnsure?: boolean; onFreshEnsure?: () => void | Promise<void>; onPrompt?: () => void | Promise<void> } = {}) {
  const state = createEmptyState();
  const sessions = new SessionService(config(), new MemoryStore(), state, { now: () => 1_000 });
  const created = await sessions.createSession("relay:backend", "codex", "backend", { model: "model-a", effort: "medium" });
  const calls: string[] = [];
  const prompts: string[] = [];
  const probes: Array<{ agent: string; executionInstanceId?: string }> = [];
  const events: Array<{ type: string; [key: string]: unknown }> = [];
  let promptCount = 0;
  const transport = {
    ensureSession: async (session: { transportSession: string }) => {
      calls.push(`ensure:${session.transportSession}`);
      if (options.failFreshEnsure && session.transportSession !== created.transportSession) {
        await options.onFreshEnsure?.();
        throw new Error("target offline");
      }
    },
    hasSession: async () => true,
    setModel: async (session: { alias: string }, model: string) => {
      calls.push(`model:${session.alias}:${model}`);
      if (options.rejectModel) throw new Error("adapter rejected model");
      if (options.timeoutModel) throw new CommandTimeoutError(30_000, "acpx set model", { stage: "set-model" });
    },
    getSessionModel: async () => ({ current: "model-b", available: ["model-a", "model-b"] }),
    setSessionEffort: async (session: { alias: string }, effort: string) => {
      calls.push(`effort:${session.alias}:${effort}`);
      if (options.timeoutEffort) throw new CommandTimeoutError(30_000, "acpx set effort", { stage: "set-session-effort" });
    },
    getSessionEffort: async () => ({ current: "high", available: ["medium", "high"] }),
    getAgentSessionId: async (session: { agent: string }) => `${session.agent}-native`,
    listRemoteAgents: async () => (options.remoteAgents ?? ["claude"]).map((name) => ({ name })),
    probeAgentCapabilities: async (input: { agent: string; executionInstanceId?: string }) => {
      probes.push({ agent: input.agent, ...(input.executionInstanceId ? { executionInstanceId: input.executionInstanceId } : {}) });
      return { ok: true as const, models: [{ modelId: "remote-model", name: "Remote" }], efforts: ["high"] };
    },
    resumeAgentSession: async (session: { agent: string }, nativeId: string) => { calls.push(`resume:${session.agent}:${nativeId}`); },
    releaseLogicalSession: async (session: { transportSession: string }) => {
      calls.push(`release:${session.transportSession}`);
      if (options.failRelease && session.transportSession === created.transportSession) throw new Error("release failed");
    },
  };
  const deps = {
    instanceId: "local",
    sessions,
    transport,
    agent: {
      chat: async (request: { text: string }) => {
        prompts.push(request.text);
        promptCount += 1;
        await options.onPrompt?.();
        if (options.failPromptOnce && promptCount === 1) throw new Error("provider rejected");
        return { text: "ok" };
      },
    },
    events: { emit: (event: { type: string; [key: string]: unknown }) => events.push(event) },
    readSessionHistory: async () => [
      { role: "user" as const, text: "original human text" },
      { role: "agent" as const, text: "done", parts: [{ kind: "tool" as const, tool: { toolName: "shell", machineToolName: "functions.exec_command", status: "success" as const } }] },
    ],
    agents: { list: () => [{ name: "codex", driver: "codex" }, { name: "claude", driver: "claude" }] },
    workspaces: { list: () => [{ name: "backend", cwd: "/tmp/backend" }] },
    activeTurns: { isActiveAnywhere: () => false },
    resetSessionContext: async () => "cleared",
  };
  const control = new ControlService(deps as never);
  return { control, sessions, state, calls, prompts, events, created, transport, probes };
}

test("remote switch intents validate the target catalog and normalize the local instance", async () => {
  const { control, probes } = await fixture();
  const remote = await control.setSessionSwitchIntent("relay:acct", "backend", { instanceId: "remote", agent: "claude", model: "remote-model", effort: "high" });
  expect(remote.pending?.target).toEqual({ instanceId: "remote", agent: "claude", model: "remote-model", effort: "high" });
  expect(probes).toEqual([{ agent: "claude", executionInstanceId: "remote" }]);
  await expect(control.setSessionSwitchIntent("relay:acct", "backend", { instanceId: "remote", agent: "codex" })).rejects.toThrow("not allowed");
  const local = await control.setSessionSwitchIntent("relay:acct", "backend", { instanceId: "local", agent: "codex" });
  expect(local.pending?.target).toEqual({ instanceId: "local", agent: "codex" });
});

test("a remote switch target may name an agent that exists only on that instance", async () => {
  const { control, probes } = await fixture({ remoteAgents: ["b-only"] });
  const remote = await control.setSessionSwitchIntent("relay:acct", "backend", { instanceId: "remote", agent: "b-only", effort: "high" });
  expect(remote.pending?.target).toEqual({ instanceId: "remote", agent: "b-only", effort: "high" });
  expect(probes).toEqual([{ agent: "b-only", executionInstanceId: "remote" }]);
  await expect(control.setSessionSwitchIntent("relay:acct", "backend", { instanceId: "local", agent: "b-only" })).rejects.toThrow("not registered");
});

test("ordinary switch targets distinguish omitted values from explicit default resets", async () => {
  const { control } = await fixture();
  const omitted = await control.setSessionSwitchIntent("relay:acct", "backend", { agent: "codex" });
  expect(omitted.pending?.target).toEqual({ agent: "codex" });
  await control.cancelSessionSwitchIntent("relay:acct", "backend", omitted.pending?.revision);
  const reset = await control.setSessionSwitchIntent("relay:acct", "backend", { agent: "codex", resetModel: true });
  expect(reset.pending?.target).toEqual({ agent: "codex", resetModel: true });
  await expect(control.setSessionSwitchIntent("relay:acct", "backend", { agent: "codex", model: "" })).rejects.toThrow("non-empty");
  await expect(control.setSessionSwitchIntent("relay:acct", "backend", { agent: "codex", model: "gpt-5", resetModel: true })).rejects.toThrow("both set and reset");
});

test("omitted model and effort preserve the live same-agent selection", async () => {
  const { control, sessions, calls, created } = await fixture();
  await control.setSessionSwitchIntent("relay:acct", "backend", { agent: "codex" });
  await expect(control.prompt({ chatKey: "relay:acct", sessionAlias: "backend", text: "hello", senderId: "user" })).resolves.toMatchObject({ ok: true });
  expect(calls).toEqual([]);
  expect(await sessions.getSession(created.alias)).toMatchObject({ model: "model-a", effort: "medium", transportSession: created.transportSession });
});

test("an explicit model reset rebuilds on the adapter default", async () => {
  const { control, sessions, calls, created } = await fixture();
  await control.setSessionSwitchIntent("relay:acct", "backend", { agent: "codex", resetModel: true });
  await expect(control.prompt({ chatKey: "relay:acct", sessionAlias: "backend", text: "hello", senderId: "user" })).resolves.toMatchObject({ ok: true });
  const after = await sessions.getSession(created.alias);
  expect(after?.model).toBeUndefined();
  expect(after?.effort).toBe("medium");
  expect(after?.transportSession).not.toBe(created.transportSession);
  expect(calls).toContain(`release:${created.transportSession}`);
});

test("a rejected hot switch rebuilds on a fresh transport session with the full handoff", async () => {
  const { control, sessions, created, prompts, calls } = await fixture({ rejectModel: true });
  await control.setSessionSwitchIntent("relay:acct", "backend", { agent: "codex", model: "model-b" });
  const result = await control.prompt({ chatKey: "relay:acct", sessionAlias: "backend", text: "continue", senderId: "user" });
  expect(result.ok).toBe(true);
  const switched = sessions.getLogicalSessionRecord(created.alias)!;
  expect(switched.transport_session).not.toBe(created.transportSession);
  expect(switched.model).toBe("model-b");
  expect(calls).toContain(`release:${created.transportSession}`);
  expect(prompts.at(-1)).toContain("original human text");
});

test("legacy model and effort RPCs still apply immediately without registering an intent", async () => {
  const { control, sessions, calls, created } = await fixture();
  await expect(control.setSessionModel("relay:acct", "backend", "model-b"))
    .resolves.toMatchObject({ current: "model-b", applied: true });
  await expect(control.setSessionEffort("relay:acct", "backend", "high"))
    .resolves.toMatchObject({ current: "high", applied: true });
  expect(calls).toEqual([`model:${created.alias}:model-b`, `effort:${created.alias}:high`]);
  expect(sessions.getLogicalSessionRecord(created.alias)?.pending_switch).toBeUndefined();
  await expect(sessions.getSession(created.alias)).resolves.toMatchObject({ model: "model-b", effort: "high" });
});

test("a complete switch intent applies both model and effort at the send boundary", async () => {
  const { control, sessions, calls, prompts, events, created } = await fixture();
  await control.setSessionSwitchIntent("relay:acct", "backend", { agent: "codex", model: "model-b", effort: "high" });
  expect(calls).toEqual([]);
  expect(sessions.getLogicalSessionRecord(created.alias)?.pending_switch?.revision).toBe(1);

  await expect(control.prompt({ chatKey: "relay:acct", sessionAlias: "backend", text: "hello", senderId: "user" })).resolves.toMatchObject({ ok: true });
  expect(calls).toEqual([`model:${created.alias}:model-b`, `effort:${created.alias}:high`]);
  expect(prompts).toEqual(["hello"]);
  expect(sessions.getLogicalSessionRecord(created.alias)?.pending_switch).toBeUndefined();
  expect(sessions.getLogicalSessionRecord(created.alias)?.consumed_switch_revision).toBe(1);
  expect(events.find((event) => event.type === "sessions-changed" && event.consumedRevision === 1)).toMatchObject({
    sessionAlias: "backend", effectiveTarget: { agent: "codex", model: "model-b", effort: "high" },
  });
  expect(control.listSessions("relay:acct")[0]).toMatchObject({
    consumedRevision: 1, effectiveTarget: { agent: "codex", model: "model-b", effort: "high" },
  });
  await expect(sessions.getSession(created.alias)).resolves.toMatchObject({ model: "model-b", effort: "high" });
});

test("a noop selection still reports the authoritative consumed revision", async () => {
  const { control, sessions, events, created } = await fixture();
  await control.setSessionSwitchIntent("relay:acct", "backend", { agent: "codex" });
  await expect(control.prompt({ chatKey: "relay:acct", sessionAlias: "backend", text: "hello", senderId: "user" })).resolves.toMatchObject({ ok: true });
  expect(sessions.getLogicalSessionRecord(created.alias)?.consumed_switch_revision).toBe(1);
  expect(events.some((event) => event.type === "sessions-changed" && event.consumedRevision === 1)).toBe(true);
  expect(events.some((event) => event.type === "session-agent-switch")).toBe(false);
});

test("a newer reselection survives an older claimed turn and is never reported consumed", async () => {
  let control: ControlService;
  const fixtureResult = await fixture({
    onPrompt: async () => {
      await control.setSessionSwitchIntent("relay:acct", "backend", { agent: "codex", model: "model-a" });
    },
  });
  control = fixtureResult.control;
  await control.setSessionSwitchIntent("relay:acct", "backend", { agent: "codex", model: "model-b" });
  await expect(control.prompt({ chatKey: "relay:acct", sessionAlias: "backend", text: "hello", senderId: "user" })).resolves.toMatchObject({ ok: true });
  const record = fixtureResult.sessions.getLogicalSessionRecord(fixtureResult.created.alias)!;
  expect(record.pending_switch?.revision).toBe(2);
  expect(record.consumed_switch_revision).toBeUndefined();
  const stateEvent = fixtureResult.events.find((event) => event.type === "sessions-changed" && event.pendingSwitch);
  expect(stateEvent).toMatchObject({ pendingSwitch: { revision: 2 } });
  expect(stateEvent?.consumedRevision).toBeUndefined();
});

test("degraded hot switch rebuilds, releases only the worker, and keeps handoff out of human turn metadata", async () => {
  const { control, sessions, calls, prompts, events, created, transport } = await fixture();
  (transport as { setModel?: unknown }).setModel = undefined;
  await control.setSessionSwitchIntent("relay:acct", "backend", { agent: "codex", model: "model-b" });
  await expect(control.prompt({ chatKey: "relay:acct", sessionAlias: "backend", text: "hello", senderId: "user" })).resolves.toMatchObject({ ok: true });

  const after = await sessions.getSession(created.alias);
  expect(after?.transportSession).not.toBe(created.transportSession);
  expect(after?.logicalSessionId).toBe(created.logicalSessionId);
  expect(calls).toContain(`release:${created.transportSession}`);
  expect(prompts[0]).toContain("<<<HISTORY");
  expect(prompts[0]).toContain("original human text");
  expect(prompts[0]).toContain("functions.exec_command");
  expect(prompts[0]).toContain("hello");
  expect(JSON.stringify(events.find((event) => event.type === "turn-started"))).not.toContain("<<<HISTORY");
  expect(sessions.getLogicalSessionRecord(created.alias)?.pending_switch).toBeUndefined();
});

test("cross-agent switch eagerly resumes a parked native anchor and preserves LID", async () => {
  const { control, sessions, calls, prompts, created } = await fixture();
  const claude = sessions.resolveSession(created.alias, "claude", "backend", "fresh");
  await sessions.parkSessionEngine(created.alias, {
    instanceId: "local", agent: "claude", agentLaunchKey: claude.agentCommand ?? "claude", cwd: "/tmp/backend",
    agentSessionId: "claude-native", anchorSeq: 2, parkedAt: new Date().toISOString(),
  });
  await control.setSessionAgentIntent("relay:acct", "backend", "claude", "new engine");
  await expect(control.prompt({ chatKey: "relay:acct", sessionAlias: "backend", text: "continue", senderId: "user" })).resolves.toMatchObject({ ok: true });

  expect(calls).toContain("resume:claude:claude-native");
  expect(calls).toContain(`release:${created.transportSession}`);
  expect(await sessions.getSession(created.alias)).toMatchObject({ agent: "claude", logicalSessionId: created.logicalSessionId });
  expect(sessions.getLogicalSessionRecord(created.alias)?.agent_session_id).toBe("claude-native");
  expect(prompts).toEqual(["continue"]);
});

test("an explicit local target returns from B and resumes the original local anchor", async () => {
  const { control, sessions, calls, created } = await fixture();
  const codex = sessions.resolveSession(created.alias, "codex", "backend", "parked-probe");
  await sessions.parkSessionEngine(created.alias, {
    instanceId: "local", agent: "codex", agentLaunchKey: codex.agentCommand ?? "codex", cwd: "/tmp/backend",
    agentSessionId: "native-local-codex", transportSession: created.transportSession, anchorSeq: 1, parkedAt: new Date().toISOString(),
  });
  await control.setSessionSwitchIntent("relay:acct", "backend", { instanceId: "remote", agent: "claude" });
  await expect(control.prompt({ chatKey: "relay:acct", sessionAlias: "backend", text: "on b", senderId: "user" })).resolves.toMatchObject({ ok: true });
  expect(sessions.getLogicalSessionRecord(created.alias)?.execution_instance_id).toBe("remote");

  await control.setSessionSwitchIntent("relay:acct", "backend", { instanceId: "local", agent: "codex" });
  await expect(control.prompt({ chatKey: "relay:acct", sessionAlias: "backend", text: "back on a", senderId: "user" })).resolves.toMatchObject({ ok: true });
  expect(calls).toContain("resume:codex:native-local-codex");
  expect(await sessions.getSession(created.alias)).toMatchObject({ agent: "codex", executionInstanceId: undefined });
  expect(sessions.getLogicalSessionRecord(created.alias)?.agent_session_id).toBe("codex-native");
});

test("cross-machine targets never resume a local parked anchor", async () => {
  const { control, sessions, calls, created, prompts, events } = await fixture();
  const claude = sessions.resolveSession(created.alias, "claude", "backend", "fresh");
  await sessions.parkSessionEngine(created.alias, {
    instanceId: "local", agent: "claude", agentLaunchKey: claude.agentCommand ?? "claude", cwd: "/tmp/backend",
    agentSessionId: "claude-native", anchorSeq: 2, parkedAt: new Date().toISOString(),
  });
  await control.setSessionSwitchIntent("relay:acct", "backend", { instanceId: "remote", agent: "claude" }, "move");
  await expect(control.prompt({ chatKey: "relay:acct", sessionAlias: "backend", text: "continue", senderId: "user" })).resolves.toMatchObject({ ok: true });
  expect(calls.some((call) => call.startsWith("resume:"))).toBe(false);
  expect(calls.some((call) => call.startsWith("ensure:"))).toBe(true);
  expect(sessions.getLogicalSessionRecord(created.alias)?.execution_instance_id).toBe("remote");
  expect(prompts[0]).toContain("<<<HISTORY");
  expect(prompts[0]).toContain('Execution location changes from "local" to "remote"');
  const boundary = events.find((event) => event.type === "session-agent-switch");
  expect(boundary).toMatchObject({
    chatKey: "relay:acct",
    sessionAlias: "relay:backend",
    agentSwitch: {
      fromTarget: { instanceId: "local", agent: "codex" },
      toTarget: { instanceId: "remote", agent: "claude" },
      handoffMode: "full",
      resumeUsed: false,
    },
  });
  expect(events.indexOf(boundary!)).toBeGreaterThan(events.findLastIndex((event) => event.type === "turn-finished"));
});

test("an offline switch target rolls back without writing a boundary or losing the pending intent", async () => {
  const { control, sessions, events, created } = await fixture({ failFreshEnsure: true });
  await control.setSessionAgentIntent("relay:acct", "backend", "claude");
  const before = structuredClone(sessions.getLogicalSessionRecord(created.alias));
  await expect(control.prompt({ chatKey: "relay:acct", sessionAlias: "backend", text: "hello", senderId: "user" })).resolves.toMatchObject({ ok: false });
  expect(sessions.getLogicalSessionRecord(created.alias)).toEqual(before);
  expect(events.some((event) => event.type === "session-agent-switch")).toBe(false);
});

test("a failed Session switch preserves a newer pending revision registered during ensure", async () => {
  let control: ControlService;
  const f = await fixture({
    failFreshEnsure: true,
    onFreshEnsure: async () => {
      await control.setSessionSwitchIntent("relay:acct", "backend", { agent: "codex", model: "model-c" });
    },
  });
  control = f.control;
  await control.setSessionSwitchIntent("relay:acct", "backend", { agent: "claude" });
  const before = structuredClone(f.sessions.getLogicalSessionRecord(f.created.alias));
  await expect(control.prompt({ chatKey: "relay:acct", sessionAlias: "backend", text: "hello", senderId: "user" })).resolves.toMatchObject({ ok: false });
  const after = f.sessions.getLogicalSessionRecord(f.created.alias)!;
  expect(after.agent).toBe(before!.agent);
  expect(after.transport_session).toBe(before!.transport_session);
  expect(after.pending_switch?.revision).toBe(2);
  expect(after.pending_switch?.target.model).toBe("model-c");
  expect(after.switch_revision).toBe(2);
  expect(f.events.some((event) => event.type === "session-agent-switch")).toBe(false);
});

test("a failed Session switch does not resurrect an intent cancelled during ensure", async () => {
  let control: ControlService;
  const f = await fixture({
    failFreshEnsure: true,
    onFreshEnsure: async () => {
      await control.cancelSessionSwitchIntent("relay:acct", "backend", 1);
    },
  });
  control = f.control;
  await control.setSessionSwitchIntent("relay:acct", "backend", { agent: "claude" });
  await expect(control.prompt({ chatKey: "relay:acct", sessionAlias: "backend", text: "hello", senderId: "user" })).resolves.toMatchObject({ ok: false });
  expect(f.sessions.getLogicalSessionRecord(f.created.alias)?.pending_switch).toBeUndefined();
  expect(f.sessions.getLogicalSessionRecord(f.created.alias)?.agent).toBe("codex");
});

test("a failed send keeps the handoff pending and retries it with the original human text", async () => {
  const { control, sessions, prompts, events, created } = await fixture({ failPromptOnce: true });
  await control.setSessionAgentIntent("relay:acct", "backend", "claude");
  await expect(control.prompt({ chatKey: "relay:acct", sessionAlias: "backend", text: "first", senderId: "user" })).resolves.toMatchObject({ ok: false });
  expect(sessions.getLogicalSessionRecord(created.alias)?.pending_switch).toBeDefined();
  expect(events.filter((event) => event.type === "session-agent-switch")).toHaveLength(1);
  expect(prompts[0]).toContain("<<<HISTORY");

  await expect(control.prompt({ chatKey: "relay:acct", sessionAlias: "backend", text: "second", senderId: "user" })).resolves.toMatchObject({ ok: true });
  expect(prompts[1]).toContain("<<<HISTORY");
  expect(prompts[1]).toContain("second");
  expect(sessions.getLogicalSessionRecord(created.alias)?.pending_switch).toBeUndefined();
  expect(JSON.stringify(events.filter((event) => event.type === "turn-started"))).not.toContain("<<<HISTORY");
});

test("a model timeout does not let a confirmed effort overwrite the pending switch result", async () => {
  const { control, sessions, created, transport } = await fixture({ timeoutModel: true, timeoutEffort: true });
  (transport as { getSessionModel: unknown }).getSessionModel = async () => ({
    current: "model-a",
    available: ["model-a", "model-b"],
  });
  (transport as { getSessionEffort: unknown }).getSessionEffort = async () => ({
    current: "high",
    available: ["medium", "high"],
  });
  await control.setSessionSwitchIntent("relay:acct", "backend", { agent: "codex", model: "model-b", effort: "high" });
  await expect(control.prompt({ chatKey: "relay:acct", sessionAlias: "backend", text: "hello", senderId: "user" })).resolves.toMatchObject({ ok: true });
  expect(sessions.getLogicalSessionRecord(created.alias)?.pending_switch).toBeDefined();
  await control.whenBackgroundIdle();
  expect(sessions.getLogicalSessionRecord(created.alias)?.pending_switch).toBeDefined();
  await expect(sessions.getSession(created.alias)).resolves.toMatchObject({ model: "model-a", effort: "high" });
});

test("hot model timeout still reconciles authoritative transport state at the send boundary", async () => {
  const { control, sessions, calls, created } = await fixture({ timeoutModel: true });
  await control.setSessionModel("relay:acct", "backend", "model-b");
  await expect(control.prompt({ chatKey: "relay:acct", sessionAlias: "backend", text: "hello", senderId: "user" })).resolves.toMatchObject({ ok: true });
  await control.whenBackgroundIdle();
  expect(calls).toContain(`model:${created.alias}:model-b`);
  expect(await sessions.getSession(created.alias)).toMatchObject({ model: "model-b" });
});

test("hot effort timeout reconciles the authoritative adapter value at send", async () => {
  const { control, sessions, created } = await fixture({ timeoutEffort: true });
  await control.setSessionEffort("relay:acct", "backend", "high");
  await expect(control.prompt({ chatKey: "relay:acct", sessionAlias: "backend", text: "hello", senderId: "user" })).resolves.toMatchObject({ ok: true });
  expect(await sessions.getSession(created.alias)).toMatchObject({ effort: "high" });
  expect(sessions.getLogicalSessionRecord(created.alias)?.pending_switch).toBeUndefined();
});

test("failed old-worker release rolls the logical binding back conservatively", async () => {
  const { control, sessions, created } = await fixture({ failRelease: true });
  await control.setSessionAgentIntent("relay:acct", "backend", "claude");
  await expect(control.prompt({ chatKey: "relay:acct", sessionAlias: "backend", text: "hello", senderId: "user" })).resolves.toMatchObject({ ok: false });
  expect(await sessions.getSession(created.alias)).toMatchObject({ agent: "codex", transportSession: created.transportSession });
  expect(sessions.getLogicalSessionRecord(created.alias)?.pending_switch).toBeDefined();
});
