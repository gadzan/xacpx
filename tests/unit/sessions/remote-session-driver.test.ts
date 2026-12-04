import { expect, test } from "bun:test";

import type { AppConfig } from "../../../src/config/types";
import { SessionService } from "../../../src/sessions/session-service";
import { createEmptyState, type AppState } from "../../../src/state/types";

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

test("resolved drivers are local-config only for local sessions and target-confirmed for remote sessions", async () => {
  const service = new SessionService(config(), new MemoryStateStore(), createEmptyState(), {
    localInstanceId: () => "a",
  });

  expect((await service.createSession("local", "alpha", "backend")).driver).toBe("codex");
  expect((await service.createSession("local-id", "alpha", "backend", { executionInstanceId: "a" })).driver).toBe("codex");
  expect((await service.createSession("remote", "alpha", "backend", { executionInstanceId: "b" })).driver).toBeUndefined();
  expect((await service.createSession("remote-only", "beta", "backend", { executionInstanceId: "b" })).driver).toBeUndefined();

  const confirmed = await service.setExecutionDriver("remote", "omp", { agent: "alpha", executionInstanceId: "b" });
  expect(confirmed.driver).toBe("omp");
  expect((await service.getSession("remote"))?.driver).toBe("omp");
});

test("switching execution target clears the previous target's confirmed driver", async () => {
  const service = new SessionService(config(), new MemoryStateStore(), createEmptyState(), {
    localInstanceId: () => "a",
  });
  await service.createSession("remote", "alpha", "backend", { executionInstanceId: "b" });
  await service.setExecutionDriver("remote", "omp", { agent: "alpha", executionInstanceId: "b" });

  const sameTarget = service.resolveSession("remote", "alpha", "backend", "backend:remote", { executionInstanceId: "b" });
  expect((await service.replaceSessionSwitchBinding("remote", sameTarget, { instanceId: "b", agent: "alpha" }, "a")).driver).toBe("omp");

  const nextTarget = service.resolveSession("remote", "alpha", "backend", "backend:remote-b2", { executionInstanceId: "b2" });
  expect((await service.replaceSessionSwitchBinding("remote", nextTarget, { instanceId: "b2", agent: "alpha" }, "a")).driver).toBeUndefined();
});
