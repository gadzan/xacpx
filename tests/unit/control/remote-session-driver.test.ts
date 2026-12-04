import { expect, test } from "bun:test";

import type { AppConfig } from "../../../src/config/types";
import { registerKnownChannelId } from "../../../src/channels/channel-scope";
import { ControlService } from "../../../src/control/control-service";
import { createControlEventBus } from "../../../src/control/control-event-bus";
import { SessionService } from "../../../src/sessions/session-service";
import { createEmptyState, type AppState } from "../../../src/state/types";

registerKnownChannelId("relay");

class MemoryStateStore {
  async save(_state: AppState): Promise<void> {}
  async saveNow(_state: AppState): Promise<void> {}
}

function config(): AppConfig {
  return {
    transport: { type: "acpx-cli", command: "acpx", permissionMode: "approve-all", nonInteractivePermissions: "deny" },
    logging: { level: "info", maxSizeBytes: 1024, maxFiles: 2, retentionDays: 1 },
    channel: { type: "weixin", replyMode: "stream" },
    channels: [{ id: "weixin", type: "weixin", enabled: true }],
    agents: { alpha: { driver: "codex" } },
    workspaces: { backend: { cwd: "/tmp/backend" } },
    orchestration: {
      maxPendingAgentRequestsPerCoordinator: 3,
      allowWorkerChainedRequests: false,
      allowedAgentRequestTargets: [],
      allowedAgentRequestRoles: [],
    },
  };
}

test("remote Session DTOs never borrow A's driver or use a B-only agent name", async () => {
  const sessions = new SessionService(config(), new MemoryStateStore(), createEmptyState(), {
    localInstanceId: () => "a",
  });
  const events = createControlEventBus();
  const control = new ControlService({
    instanceId: "a",
    agent: { chat: async () => ({ text: "" }) },
    sessions,
    agents: {
      list: () => [{ name: "alpha", driver: "codex" }],
      catalog: () => [],
      create: async () => { throw new Error("unused"); },
      remove: async () => {},
    },
    workspaces: {
      list: () => [{ name: "backend", cwd: "/tmp/backend" }],
      create: async () => { throw new Error("unused"); },
      remove: async () => {},
    },
    transport: {
      listRemoteAgents: async () => [
        { name: "alpha", driver: "omp" },
        { name: "beta", driver: undefined },
      ],
    },
    createSessionWithTransport: async (alias, agent, workspace, _model, executionInstanceId) => {
      const probe = sessions.resolveSession(alias, agent, workspace, `${workspace}:${alias}`, {
        ...(executionInstanceId ? { executionInstanceId } : {}),
      });
      return await sessions.attachSession(
        alias,
        agent,
        workspace,
        probe.transportSession,
        probe.agentCommand,
        probe.acpxAgent,
        probe.agentArgv,
        executionInstanceId,
      );
    },
    activeTurns: { isActiveAnywhere: () => false },
    scheduled: { listPending: () => [], createTask: async () => { throw new Error("unused"); }, cancelPending: async () => false },
    orchestration: { listTasks: async () => [], getTask: async () => null, requestTaskCancellation: async () => { throw new Error("unused"); } },
    events,
  } as never);

  const alpha = await control.createSession("relay:acct", "alpha-remote", "alpha", "backend", undefined, undefined, "b");
  expect(alpha.driver).toBe("omp");
  expect(alpha.driver).not.toBe("codex");

  const beta = await control.createSession("relay:acct", "beta-remote", "beta", "backend", undefined, undefined, "b");
  expect(beta.driver).toBeUndefined();
  expect("driver" in beta).toBe(false);

  const rows = control.listSessions("relay:acct");
  expect(rows.find((row) => row.alias === "alpha-remote")?.driver).toBe("omp");
  const betaRow = rows.find((row) => row.alias === "beta-remote")!;
  expect(betaRow.driver).toBeUndefined();
  expect("driver" in betaRow).toBe(false);
  expect(JSON.stringify(rows)).not.toContain('"driver":"codex"');
  expect(JSON.stringify(rows)).not.toContain('"driver":"beta"');
});
