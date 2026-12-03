import { expect, test } from "bun:test";

import type { AppConfig } from "../../../src/config/types";
import { parkedEngineKeyOf, type ParkedEngineAnchor } from "../../../src/handoff/parked-engines";
import { SessionService } from "../../../src/sessions/session-service";
import { createEmptyState, type AppState } from "../../../src/state/types";
import type { StateStore } from "../../../src/state/state-store";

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

async function fixture() {
  const state = createEmptyState();
  const store = new MemoryStore();
  const sessions = new SessionService(config(), store, state);
  const created = await sessions.createSession("relay:backend", "codex", "backend", {
    model: "model-a",
    effort: "medium",
  });
  return { state, store, sessions, created };
}

test("intent claim and cancel are revision-CAS and preserve a newer reselection", async () => {
  const { sessions } = await fixture();
  const first = await sessions.registerSessionSwitchIntent("relay:backend", { agent: "codex", model: "model-b" });
  const second = await sessions.registerSessionSwitchIntent("relay:backend", { agent: "codex", model: "model-c" });

  expect(second.revision).toBe(first.revision + 1);
  expect(await sessions.claimSessionSwitchIntent("relay:backend", first.revision, first.clearEpoch)).toBeNull();
  expect(await sessions.claimSessionSwitchIntent("relay:backend", second.revision, second.clearEpoch)).toEqual(second);
  expect(await sessions.cancelSessionSwitchIntent("relay:backend", first.revision)).toBe(false);
  expect(sessions.getLogicalSessionRecord("relay:backend")?.pending_switch?.revision).toBe(second.revision);
  expect(await sessions.cancelSessionSwitchIntent("relay:backend", second.revision)).toBe(true);
  expect(sessions.getLogicalSessionRecord("relay:backend")?.pending_switch).toBeUndefined();
});

test("a cancelled revision is never reused by the next selection", async () => {
  const { sessions } = await fixture();
  const first = await sessions.registerSessionSwitchIntent("relay:backend", { agent: "codex", model: "model-b" });
  expect(first.revision).toBe(1);
  expect(await sessions.cancelSessionSwitchIntent("relay:backend", first.revision)).toBe(true);
  const second = await sessions.registerSessionSwitchIntent("relay:backend", { agent: "codex", model: "model-c" });
  expect(second.revision).toBe(2);
  expect(await sessions.cancelSessionSwitchIntent("relay:backend", first.revision)).toBe(false);
  expect(sessions.getLogicalSessionRecord("relay:backend")?.pending_switch?.revision).toBe(2);
});

test("session creation and switch rebinding carry the execution instance", async () => {
  const { sessions } = await fixture();
  const remote = await sessions.createSession("relay:remote", "codex", "backend", { executionInstanceId: "instance-b" });
  expect(remote.executionInstanceId).toBe("instance-b");
  expect(sessions.getLogicalSessionRecord(remote.alias)?.execution_instance_id).toBe("instance-b");
  const candidate = sessions.resolveSession(remote.alias, "claude", "backend", "fresh-remote");
  await sessions.replaceSessionSwitchBinding(remote.alias, candidate, { agent: "claude", instanceId: "instance-c" });
  expect(sessions.getLogicalSessionRecord(remote.alias)?.execution_instance_id).toBe("instance-c");
});

test("parked anchors persist and evict by engine key", async () => {
  const { sessions, store } = await fixture();
  const anchor: ParkedEngineAnchor = {
    instanceId: "local",
    agent: "codex",
    agentLaunchKey: "codex-launch",
    cwd: "/tmp/backend",
    agentSessionId: "native-a",
    transportSession: "old",
    anchorSeq: 4,
    parkedAt: new Date().toISOString(),
  };
  const key = await sessions.parkSessionEngine("relay:backend", anchor);
  expect(key).toBe(parkedEngineKeyOf(anchor));
  expect(store.states.at(-1)?.sessions["relay:backend"]?.parked_engines?.[key]).toMatchObject({ agentSessionId: "native-a" });
  expect(await sessions.evictParkedSessionEngine("relay:backend", key)).toBe(true);
  expect(sessions.getLogicalSessionRecord("relay:backend")?.parked_engines).toEqual({});
});

test("clear epoch advance invalidates pending intents and parked anchors", async () => {
  const { sessions } = await fixture();
  await sessions.registerSessionSwitchIntent("relay:backend", { agent: "claude" });
  await sessions.parkSessionEngine("relay:backend", {
    instanceId: "local", agent: "codex", agentLaunchKey: "codex", cwd: "/tmp/backend",
    agentSessionId: "native-a", anchorSeq: 1, parkedAt: new Date().toISOString(),
  });
  expect(await sessions.advanceSessionClearEpoch("relay:backend")).toBe(1);
  const record = sessions.getLogicalSessionRecord("relay:backend");
  expect(record?.pending_switch).toBeUndefined();
  expect(record?.parked_engines).toEqual({});
  expect(record?.clear_epoch).toBe(1);
});

test("engine rebinding preserves alias, LID, ownership and presentation", async () => {
  const { sessions, created } = await fixture();
  const before = sessions.getLogicalSessionRecord("relay:backend")!;
  before.owner = { kind: "group-controller", bindingId: "binding" };
  before.display_name = "Backend";
  const candidate = sessions.resolveSession("relay:backend", "claude", "backend", "fresh-transport");
  const fresh = await sessions.replaceSessionSwitchBinding("relay:backend", candidate, { agent: "claude" });
  const after = sessions.getLogicalSessionRecord("relay:backend")!;

  expect(fresh.alias).toBe(created.alias);
  expect(fresh.logicalSessionId).toBe(created.logicalSessionId);
  expect(fresh.transportSession).toBe("fresh-transport");
  expect(after.agent).toBe("claude");
  expect(after.owner).toEqual(before.owner);
  expect(after.display_name).toBe("Backend");
  expect(after.model).toBeUndefined();
});
