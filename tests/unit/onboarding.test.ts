import { expect, test } from "bun:test";
import type { AppConfig } from "../../src/config/types";
import { t } from "../../src/i18n";
import { isFirstUse, maybeRunFirstUseOnboarding } from "../../src/onboarding";

function config(): AppConfig {
  return {
    transport: { type: "acpx-bridge", permissionMode: "approve-all", nonInteractivePermissions: "deny" },
    logging: { level: "info", maxSizeBytes: 1, maxFiles: 1, retentionDays: 1 },
    channel: { type: "weixin", replyMode: "stream" },
    channels: [],
    plugins: [],
    agents: {},
    workspaces: {},
    orchestration: { maxPendingAgentRequestsPerCoordinator: 1, allowWorkerChainedRequests: false, allowedAgentRequestTargets: [], allowedAgentRequestRoles: [], progressHeartbeatSeconds: 0 },
  };
}

const emptyState = { threadCount: 0 };
const deps = {
  cwd: () => "/tmp/myrepo",
  print: (_line: string) => {},
  isInteractive: () => true,
  promptText: async () => "",
};

test("isFirstUse treats a config carrying only the seeded home workspace and no threads as first use", () => {
  const cfg = config();
  cfg.workspaces = { home: { cwd: "/Users/test" } };
  expect(isFirstUse(cfg, emptyState)).toBe(true);
  expect(isFirstUse(cfg, { threadCount: 1 })).toBe(false);
});

test("isFirstUse is false once a non-default workspace exists", () => {
  const cfg = config();
  cfg.workspaces = { home: { cwd: "/Users/test" }, myrepo: { cwd: "/tmp/myrepo" } };
  expect(isFirstUse(cfg, emptyState)).toBe(false);
});

test("interactive onboarding still fires when only the seeded home workspace is present", async () => {
  const cfg = config();
  cfg.workspaces = { home: { cwd: "/Users/test" } };
  const result = await maybeRunFirstUseOnboarding({ config: cfg, state: emptyState, saveFirstRunConfig: async () => {}, deps });
  expect(result).toMatchObject({ created: true, workspace: "myrepo", alias: "myrepo:codex" });
  expect(Object.keys(cfg.workspaces).sort()).toEqual(["home", "myrepo"]);
});

test("first-use onboarding creates current directory workspace and persists only created entries", async () => {
  const cfg = config();
  const answers = ["", "1"];
  const savedEntries: unknown[] = [];
  const result = await maybeRunFirstUseOnboarding({
    config: cfg,
    state: emptyState,
    saveFirstRunConfig: async (entries) => { savedEntries.push(entries); },
    deps: { ...deps, promptText: async () => answers.shift() ?? "" },
  });
  expect(result.created).toBe(true);
  expect(cfg.workspaces.myrepo?.cwd).toBe("/tmp/myrepo");
  expect(savedEntries).toEqual([{
    workspace: { name: "myrepo", cwd: "/tmp/myrepo" },
    agent: { name: "codex", config: { driver: "codex" } },
  }]);
  expect(result).toMatchObject({
    created: true,
    alias: "myrepo:codex",
    agent: "codex",
    workspace: "myrepo",
    workspaceCwd: "/tmp/myrepo",
    rollback: { workspaceExisted: false, agentExisted: false },
  });
});

test("first-use onboarding returns normalized workspace cwd for rollback", async () => {
  const result = await maybeRunFirstUseOnboarding({
    config: config(),
    state: emptyState,
    saveFirstRunConfig: async () => {},
    deps,
  });
  expect(result).toMatchObject({ workspaceCwd: "/tmp/myrepo", rollback: { workspaceExisted: false } });
});

test("first-use onboarding skips non-interactive mode and existing threads", async () => {
  for (const [state, isInteractive] of [[emptyState, false], [{ threadCount: 1 }, true]] as const) {
    const cfg = config();
    const result = await maybeRunFirstUseOnboarding({
      config: cfg,
      state,
      saveFirstRunConfig: async () => { throw new Error("should not save"); },
      deps: { ...deps, isInteractive: () => isInteractive },
    });
    expect(result).toEqual({ created: false });
    expect(cfg.workspaces).toEqual({});
  }
});

test("first-use onboarding sanitizes workspace names for session aliases", async () => {
  const result = await maybeRunFirstUseOnboarding({
    config: config(),
    state: emptyState,
    saveFirstRunConfig: async () => {},
    deps: { ...deps, cwd: () => "/tmp/my repo!" },
  });
  expect(result).toMatchObject({ created: true, workspace: "my-repo", alias: "my-repo:codex" });
});

test("first-use onboarding is skipped with a notice when the cwd name has no letters or digits", async () => {
  const lines: string[] = [];
  let prompted = false;
  const result = await maybeRunFirstUseOnboarding({
    config: config(),
    state: emptyState,
    saveFirstRunConfig: async () => { throw new Error("should not save"); },
    deps: {
      ...deps,
      cwd: () => "/tmp/!!!",
      print: (line) => lines.push(line),
      promptText: async () => { prompted = true; return ""; },
    },
  });
  expect(result).toEqual({ created: false });
  expect(lines).toEqual([t().misc.onboardingWorkspaceNameUnderivable("/tmp/!!!")]);
  expect(prompted).toBe(false);
});

test("first-use onboarding records rollback metadata for existing agents", async () => {
  const cfg = config();
  cfg.agents.codex = { driver: "codex" };
  const result = await maybeRunFirstUseOnboarding({ config: cfg, state: emptyState, saveFirstRunConfig: async () => {}, deps });
  expect(result).toMatchObject({ created: true, rollback: { workspaceExisted: false, agentExisted: true } });
});
