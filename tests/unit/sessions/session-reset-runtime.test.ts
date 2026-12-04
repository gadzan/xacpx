import { beforeEach, expect, test } from "bun:test";
import type { RuntimeEngineContract, EnginePromptResult, EngineSessionInput } from "../../../src/bridge/engine/runtime-engine-contract";
import { CommandRouter } from "../../../src/commands/command-router";
import { SessionService } from "../../../src/sessions/session-service";
import { createEmptyState, type AppState } from "../../../src/state/types";
import type { AppConfig } from "../../../src/config/types";
import type { SessionTransport, ResolvedSession } from "../../../src/transport/types";
import { setLocale, t } from "../../../src/i18n";

beforeEach(() => {
  setLocale("zh");
});

function createConfig(): AppConfig {
  return {
    transport: {
      type: "acpx-bridge",
      permissionMode: "approve-all",
      nonInteractivePermissions: "deny",
    },
    logging: { level: "info", maxSizeBytes: 1024, maxFiles: 2, retentionDays: 1 },
    channel: { type: "weixin", replyMode: "stream" },
    channels: [{ id: "weixin", type: "weixin", enabled: true }],
    agents: {
      codex: { driver: "codex" },
    },
    workspaces: {
      backend: { cwd: "/tmp/backend" },
    },
    orchestration: {
      maxPendingAgentRequestsPerCoordinator: 3,
      allowWorkerChainedRequests: false,
      allowedAgentRequestTargets: [],
      allowedAgentRequestRoles: [],
    },
  };
}

class MemoryStateStore {
  public savedStates: AppState[] = [];

  async save(state: AppState): Promise<void> {
    this.savedStates.push(structuredClone(state));
  }

  async saveNow(state: AppState): Promise<void> {
    this.savedStates.push(structuredClone(state));
  }
}

/** The single Runtime engine, recording every call it receives. */
function createMockEngine(calls: string[]): RuntimeEngineContract {
  return {
    kind: "runtime",
    async hasSession(input: EngineSessionInput) {
      calls.push(`hasSession:${input.name}:${input.logicalSessionId}`);
      return { exists: true };
    },
    async ensureSession(input: EngineSessionInput) {
      calls.push(`ensureSession:${input.name}:${input.logicalSessionId}`);
    },
    async prompt(input: EngineSessionInput & { text: string }): Promise<EnginePromptResult> {
      calls.push(`prompt:${input.name}:${input.logicalSessionId}:${input.text}`);
      return { text: `reply:${input.text}` };
    },
    async isSessionWarm(input: EngineSessionInput) {
      calls.push(`isSessionWarm:${input.name}:${input.logicalSessionId}`);
      return { warm: true };
    },
    async removeSession(input: EngineSessionInput) {
      calls.push(`removeSession:${input.name}:${input.logicalSessionId}`);
    },
    async releaseLogicalSession(input: EngineSessionInput) {
      calls.push(`releaseLogicalSession:${input.name}:${input.logicalSessionId}`);
      return {};
    },
    async tailSessionHistory() {
      return { lines: [] };
    },
    async listAgentSessions() {
      return undefined;
    },
    async resumeAgentSession() {},
    async injectMessage() {
      return { ok: true, messageId: "msg-1" };
    },
    async setMode() {},
    async setModel() {},
    async getSessionModel() {
      return { available: [] };
    },
    async setSessionEffort() {},
    async getSessionEffort() {
      return { available: [] };
    },
    async cancel() {
      return { cancelled: true, message: "ok" };
    },
    async deleteSession() {},
    async freeWarmProcess() {},
    async getAgentSessionId() {
      return undefined;
    },
    async shutdown() {
      return {};
    },
  };
}

function createEngineTransport(engine: RuntimeEngineContract): SessionTransport {
  const toInput = (session: ResolvedSession) => ({
    name: session.transportSession,
    agent: session.agent,
    cwd: session.cwd,
    logicalSessionId: session.logicalSessionId,
  });
  return {
    async ensureSession(session: ResolvedSession) {
      await engine.ensureSession(toInput(session));
    },
    async prompt(session: ResolvedSession, text: string) {
      const res = await engine.prompt({ ...toInput(session), text });
      return { text: res.text };
    },
    async hasSession(session: ResolvedSession) {
      const res = await engine.hasSession(toInput(session));
      return res.exists;
    },
    async removeSession(session: ResolvedSession) {
      await engine.removeSession(toInput(session));
    },
    async releaseLogicalSession(session: ResolvedSession) {
      await engine.releaseLogicalSession?.(toInput(session));
    },
    async isSessionWarm(session: ResolvedSession) {
      const res = await engine.isSessionWarm(toInput(session));
      return res.warm;
    },
    async tailSessionHistory() {
      return { text: "" };
    },
    async cancel() {
      return { cancelled: true, message: "ok" };
    },
    async setMode() {},
  };
}

function seedRuntimeSession(state: AppState, lid: string): void {
  state.sessions["main"] = {
    alias: "main",
    agent: "codex",
    workspace: "backend",
    transport_session: "backend:main",
    logical_session_id: lid,
    transport_engine: "runtime",
    created_at: new Date().toISOString(),
    last_used_at: new Date().toISOString(),
  };
  state.chat_contexts["wx:user"] = {
    current_session: "main",
  };
}

test("warm Runtime session -> /clear -> new LID, old LID released, prompt works on the new one", async () => {
  const state = createEmptyState();
  const initialLid = "lid-warm-1";
  seedRuntimeSession(state, initialLid);

  const sessions = new SessionService(createConfig(), new MemoryStateStore(), state);
  const calls: string[] = [];
  const config = createConfig();
  const commandRouter = new CommandRouter(sessions, createEngineTransport(createMockEngine(calls)), config);

  // 1. Initial warm prompt runs under the initial LID
  const prompt1 = await commandRouter.handle("wx:user", "initial prompt");
  expect(prompt1.text).toBe("reply:initial prompt");
  expect(calls).toContain(`prompt:backend:main:${initialLid}:initial prompt`);

  // 2. /clear invalidates ordinary-session switch state before replacing the row.
  const beforeClear = sessions.getLogicalSessionRecord("main")!;
  beforeClear.pending_switch = {
    target: { agent: "codex", model: "model-b" }, revision: 1, clearEpoch: 0, createdAt: new Date().toISOString(),
  };
  beforeClear.parked_engines = {
    anchor: {
      instanceId: "local", agent: "codex", agentLaunchKey: "codex", cwd: "/tmp/backend",
      agentSessionId: "native-old", anchorSeq: 1, parkedAt: new Date().toISOString(),
    },
  };
  const clearReply = await commandRouter.handle("wx:user", "/clear");
  expect(clearReply.text).toBe(t().misc.sessionResetSuccess("main"));

  const afterReset = await sessions.getCurrentSession("wx:user");
  expect(afterReset).not.toBeNull();
  expect(afterReset!.alias).toBe("main");
  expect(afterReset!.logicalSessionId).toBeDefined();
  expect(afterReset!.logicalSessionId).not.toBe(initialLid);
  expect(afterReset!.transportEngine).toBe("runtime");
  expect(afterReset!.transportSession).toMatch(/^backend:main:reset-/);
  expect(sessions.getLogicalSessionRecord("main")?.clear_epoch).toBe(1);
  expect(sessions.getLogicalSessionRecord("main")?.pending_switch).toBeUndefined();
  expect(sessions.getLogicalSessionRecord("main")?.parked_engines).toEqual({});
  // The retired incarnation is released, not left running under a "reset" alias.
  expect(calls).toContain(`releaseLogicalSession:backend:main:${initialLid}`);

  // 3. The next prompt runs under the fresh LID
  const prompt2 = await commandRouter.handle("wx:user", "second prompt");
  expect(prompt2.text).toBe("reply:second prompt");
  expect(calls).toContain(
    `prompt:${afterReset!.transportSession}:${afterReset!.logicalSessionId}:second prompt`,
  );
});

test("cold restart -> /clear -> new LID, still the Runtime engine, prompt works", async () => {
  const state = createEmptyState();
  const initialLid = "lid-cold-1";
  seedRuntimeSession(state, initialLid);

  const config = createConfig();
  // Cold restart: a brand-new service with no in-memory engine state.
  const sessions = new SessionService(config, new MemoryStateStore(), state);
  const calls: string[] = [];
  const commandRouter = new CommandRouter(sessions, createEngineTransport(createMockEngine(calls)), config);

  const clearReply = await commandRouter.handle("wx:user", "/clear");
  expect(clearReply.text).toBe(t().misc.sessionResetSuccess("main"));

  const afterReset = await sessions.getCurrentSession("wx:user");
  expect(afterReset).not.toBeNull();
  expect(afterReset!.alias).toBe("main");
  expect(afterReset!.logicalSessionId).toBeDefined();
  expect(afterReset!.logicalSessionId).not.toBe(initialLid);
  expect(afterReset!.transportEngine).toBe("runtime");

  const prompt = await commandRouter.handle("wx:user", "after cold reset");
  expect(prompt.text).toBe("reply:after cold reset");
  expect(calls).toContain(
    `prompt:${afterReset!.transportSession}:${afterReset!.logicalSessionId}:after cold reset`,
  );
});
