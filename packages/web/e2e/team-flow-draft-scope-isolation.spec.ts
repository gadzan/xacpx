import type { Page, Response } from "@playwright/test";
import { test, expect, type MockHub } from "./fixtures";

const TEAM_PLUGIN = {
  id: "plugin-team-mode",
  name: "Team",
  version: "1.0.0",
  enabled: true,
  revision: 1,
  rpcs: [],
};

interface FlowDetail {
  flowId: string;
  instanceId: string;
  name: string;
  description: string;
  executionWorkspaceId: string | null;
  roles: Array<{ key: string; title: string; responsibility: string }>;
  tasks: Array<{ id: string; title: string; roleId: string; dependsOn: string[] }>;
  version: number;
  createdAt: string;
  updatedAt: string;
  lastRunAt: string | null;
  lastGoalId: string | null;
  lastBatchSeq: number | null;
  lastRunStatus: string | null;
  roleCount: number;
  taskCount: number;
}

function cloneFlow(flow: FlowDetail): FlowDetail {
  return JSON.parse(JSON.stringify(flow)) as FlowDetail;
}

function makeFlow(): FlowDetail {
  return {
    flowId: "f1",
    instanceId: "local",
    name: "Release flow",
    description: "Ship a release",
    executionWorkspaceId: "w1",
    roles: [
      { key: "lead", title: "Lead", responsibility: "Plan and review" },
      { key: "dev", title: "Developer", responsibility: "Build the slice" },
    ],
    tasks: [
      { id: "plan", title: "Plan", roleId: "lead", dependsOn: [] },
      { id: "ship", title: "Ship", roleId: "dev", dependsOn: ["plan"] },
    ],
    version: 1,
    createdAt: "2026-12-04T00:00:00.000Z",
    updatedAt: "2026-12-04T00:00:00.000Z",
    lastRunAt: null,
    lastGoalId: null,
    lastBatchSeq: null,
    lastRunStatus: null,
    roleCount: 2,
    taskCount: 2,
  };
}

function summaryOf(flow: FlowDetail): Record<string, unknown> {
  return {
    flowId: flow.flowId,
    name: flow.name,
    description: flow.description,
    roleCount: flow.roles.length,
    taskCount: flow.tasks.length,
    version: flow.version,
    updatedAt: flow.updatedAt,
    lastRunAt: flow.lastRunAt,
    lastRunStatus: flow.lastRunStatus,
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

interface FlowHub {
  flow(): FlowDetail;
  advanceServerFlow(title: string, version?: number): void;
  holdNextSaveResponse(): void;
  waitForSaveRequest(): Promise<Record<string, unknown>>;
  releaseSaveResponse(): Promise<void>;
  holdNextGetResponse(): Promise<FlowDetail>;
  releaseGetResponse(): void;
}

function installFlowHub(hub: MockHub): FlowHub {
  let flow = makeFlow();
  let holdSave = false;
  let pendingSave: { input: Record<string, unknown>; gate: ReturnType<typeof deferred<FlowDetail>> } | null = null;
  let saveRequested = deferred<Record<string, unknown>>();
  let heldGet: {
    arrived: ReturnType<typeof deferred<FlowDetail>>;
    gate: ReturnType<typeof deferred<void>>;
    snapshot: FlowDetail | null;
    captured: boolean;
  } | null = null;

  function applySave(input: Record<string, unknown>): FlowDetail {
    if (input.flowId !== flow.flowId) throw new Error(`team flow not found: ${String(input.flowId)}`);
    if (typeof input.expectedVersion === "number" && input.expectedVersion !== flow.version) {
      throw new Error(`team flow version conflict: expected ${input.expectedVersion}, current ${flow.version}`);
    }
    const roles = Array.isArray(input.roles) ? input.roles as FlowDetail["roles"] : flow.roles;
    const tasks = Array.isArray(input.tasks) ? input.tasks as FlowDetail["tasks"] : flow.tasks;
    flow = {
      ...flow,
      name: typeof input.name === "string" ? input.name : flow.name,
      description: typeof input.description === "string" ? input.description : flow.description,
      executionWorkspaceId: typeof input.workspaceId === "string" ? input.workspaceId : flow.executionWorkspaceId,
      roles: roles.map((role) => ({ key: role.key, title: role.title, responsibility: role.responsibility ?? "" })),
      tasks: tasks.map((task) => ({ id: task.id, title: task.title, roleId: task.roleId, dependsOn: [...(task.dependsOn ?? [])] })),
      version: flow.version + 1,
      updatedAt: "2026-12-04T06:00:00.000Z",
      roleCount: roles.length,
      taskCount: tasks.length,
    };
    return cloneFlow(flow);
  }

  const base = hub.handle.bind(hub);
  hub.handle = (name: string, input: Record<string, unknown>) => {
    if (name === "plugins.list") {
      const result = base(name, input) as { plugins?: Array<Record<string, unknown>> };
      const plugins = Array.isArray(result?.plugins) ? [...result.plugins] : [];
      if (!plugins.some((plugin) => plugin.id === TEAM_PLUGIN.id)) plugins.push({ ...TEAM_PLUGIN });
      return { plugins };
    }
    if (name === "plugin.team.goal.list") return { goals: [] };
    if (name === "plugin.team.templates.list") return { templates: [], presets: [] };
    if (name === "plugin.team.flow.list") return { flows: [summaryOf(flow)] };
    if (name === "plugin.team.flow.get") {
      if (input.flowId !== flow.flowId) throw new Error(`team flow not found: ${String(input.flowId)}`);
      if (heldGet && !heldGet.captured) {
        const current = heldGet;
        current.captured = true;
        current.snapshot = cloneFlow(flow);
        current.arrived.resolve(cloneFlow(flow));
        return current.gate.promise.then(() => ({ flow: current.snapshot ?? cloneFlow(flow) }));
      }
      return { flow: cloneFlow(flow) };
    }
    if (name === "plugin.team.flow.save") {
      if (input.flowId !== flow.flowId) throw new Error(`team flow not found: ${String(input.flowId)}`);
      if (holdSave) {
        holdSave = false;
        pendingSave = { input, gate: deferred<FlowDetail>() };
        saveRequested.resolve(input);
        const current = pendingSave;
        return current.gate.promise.then((saved) => ({ flow: saved }));
      }
      return { flow: applySave(input) };
    }
    if (name === "plugin.team.flow.run") {
      return { flowId: String(input.flowId), goalId: "g1", batchSeq: 1, started: true };
    }
    if (name === "plugin.team.goal.progress") {
      return { progress: { goalId: "g1", batches: [] } };
    }
    return base(name, input);
  };

  return {
    flow: () => cloneFlow(flow),
    advanceServerFlow(title: string, version?: number) {
      flow = {
        ...flow,
        version: version ?? flow.version + 1,
        tasks: flow.tasks.map((task) => task.id === "plan" ? { ...task, title } : task),
        updatedAt: "2026-12-04T05:00:00.000Z",
      };
    },
    holdNextSaveResponse() {
      holdSave = true;
      saveRequested = deferred<Record<string, unknown>>();
    },
    waitForSaveRequest() {
      return saveRequested.promise;
    },
    async releaseSaveResponse() {
      if (!pendingSave) throw new Error("no save request is pending");
      const { input, gate } = pendingSave;
      pendingSave = null;
      gate.resolve(applySave(input));
    },
    holdNextGetResponse() {
      const arrived = deferred<FlowDetail>();
      heldGet = {
        arrived,
        gate: deferred<void>(),
        snapshot: null,
        captured: false,
      };
      return arrived.promise;
    },
    releaseGetResponse() {
      if (!heldGet) throw new Error("no flow.get request is pending");
      const current = heldGet;
      heldGet = null;
      current.gate.resolve();
    },
  };
}

function isRpcPath(path: string): boolean {
  return path === "/api/rpc" || (path.startsWith("/api/instances/") && path.endsWith("/rpc"));
}

/**
 * Minimal relay-auth + per-instance RPC shim over the shared fixture. The
 * fixture hardcodes local/no-auth and only forwards /api/rpc; relay account
 * switching needs /api/instances/:id/rpc too. Everything else still goes
 * through the fixture and its MockHub.
 */
async function installRelayAccounts(
  page: Page,
  hub: MockHub,
  tokens: Record<string, string>,
): Promise<void> {
  let signedIn: string | null = null;
  await page.route((url) => {
    const path = new URL(url).pathname;
    return path === "/api/config"
      || path === "/api/me"
      || path === "/api/login"
      || path === "/api/logout"
      || path === "/api/version"
      || (path.startsWith("/api/instances/") && path.endsWith("/rpc"));
  }, async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path.startsWith("/api/instances/") && path.endsWith("/rpc")) {
      const body = JSON.parse(request.postData() ?? "{}") as { name?: string; input?: Record<string, unknown> };
      const name = body.name ?? "";
      const input = body.input ?? {};
      hub.calls.push({ name, input });
      try {
        const data = await hub.handle(name, input);
        return route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({ ok: true, data }),
        });
      } catch (error) {
        return route.fulfill({
          status: 400,
          contentType: "application/json",
          body: JSON.stringify({
            ok: false,
            error: error instanceof Error ? error.message : String(error),
            code: "rpc-failed",
          }),
        });
      }
    }
    if (path === "/api/config") {
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          hostMode: "relay",
          auth: { required: true, mode: "token" },
          capabilities: {
            multiInstance: true,
            pairing: false,
            invites: false,
            webPush: false,
            relayUpdate: false,
            agentDirectory: true,
            terminal: true,
            desktop: false,
          },
          defaultInstanceId: "local",
          historyRetention: { mode: "server-side", days: 30, maxPerSession: 2000 },
        }),
      });
    }
    if (path === "/api/version") {
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ current: "1.0.0", latest: null, updateAvailable: false }),
      });
    }
    if (path === "/api/me") {
      return route.fulfill({
        status: signedIn ? 200 : 401,
        contentType: "application/json",
        body: JSON.stringify(signedIn ? { username: signedIn } : { error: "unauthorized" }),
      });
    }
    if (path === "/api/login") {
      const body = JSON.parse(request.postData() ?? "{}") as { token?: string };
      const username = tokens[body.token ?? ""];
      if (!username) {
        return route.fulfill({
          status: 401,
          contentType: "application/json",
          body: JSON.stringify({ error: "invalid-token" }),
        });
      }
      signedIn = username;
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ username }),
      });
    }
    signedIn = null;
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({}),
    });
  });
}

/** Return a delivery-confirming 400 for the next flow save only. All other RPCs
 *  continue through the shared fixture route (and its MockHub). */
async function installNextFlowSaveConflict(page: Page): Promise<() => void> {
  let conflictNext = false;
  await page.route((url) => isRpcPath(new URL(url).pathname), async (route) => {
    const request = route.request();
    const body = JSON.parse(request.postData() ?? "{}") as { name?: string };
    if (conflictNext && body.name === "plugin.team.flow.save") {
      conflictNext = false;
      return route.fulfill({
        status: 400,
        contentType: "application/json",
        body: JSON.stringify({
          ok: false,
          error: "team flow version conflict: expected 1, current 2",
          code: "flow-version-conflict",
        }),
      });
    }
    await route.fallback();
  });
  return () => { conflictNext = true; };
}

function isMobile(): boolean {
  return test.info().project.name.includes("mobile");
}

async function loginWithToken(page: Page, token: string): Promise<void> {
  await expect(page.getByTestId("login-window")).toBeVisible({ timeout: 20_000 });
  await page.getByTestId("token-input").fill(token);
  await page.getByTestId("signin").click();
  await expect(page.getByTestId("workbench-shell")).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId("thread-row-t1")).toBeAttached();
}

async function signInAs(page: Page, token: string): Promise<void> {
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await loginWithToken(page, token);
}

async function openSettingsInApp(page: Page): Promise<void> {
  // SPA navigation keeps in-flight save/reload fetches alive across an account
  // switch, which is the timing this scope boundary has to survive.
  await page.evaluate(async () => {
    const mod = await import("/src/router/index.ts") as {
      router: { push: (path: string) => Promise<unknown> };
    };
    await mod.router.push("/settings");
  });
  await expect(page.getByTestId("settings-scroll")).toBeVisible();
}

async function signOutAs(page: Page, username: string): Promise<void> {
  await openSettingsInApp(page);
  await expect(page.getByTestId("settings-account-name")).toHaveText(username);
  await page.getByTestId("logout").click();
  await expect(page.getByTestId("confirm-dialog")).toBeVisible();
  await page.getByTestId("confirm-ok").click();
  await expect(page.getByTestId("login-window")).toBeVisible({ timeout: 20_000 });
}

async function openThread(page: Page): Promise<void> {
  await page.getByTestId("thread-row-t1").locator(".thread-row-main").click();
  if (isMobile()) await expect(page.getByTestId("mobile-session-bar")).toBeVisible();
  else await expect(page.getByTestId("thread-title")).toHaveText("Ship the release");
}

async function openTeamFlows(page: Page): Promise<void> {
  if (isMobile()) {
    await page.getByTestId("mobile-team-open").click();
    await expect(page.getByTestId("mobile-team-sheet")).toBeVisible();
  } else {
    await page.getByTestId("thread-team-toggle").click();
  }
  await expect(page.getByTestId("team-flows")).toBeVisible();
  await expect(page.getByTestId("team-flow-card")).toHaveCount(1);
}

async function openFlowEditor(page: Page): Promise<void> {
  await page.getByTestId("team-flow-edit").click();
  await expect(page.getByTestId("team-flow-editor-host")).toBeVisible();
  await expect(page.getByTestId("team-flow-editor-host-name")).toHaveText("Release flow");
  await expect(page.getByTestId("team-flow-editor-card").first()).toBeVisible();
}

function planCard(page: Page) {
  return page.locator('[data-test="team-flow-editor-card"][data-task-id="plan"]');
}

async function editPlanTitle(page: Page, title: string): Promise<void> {
  if (!(await page.getByTestId("team-flow-editor-title-input").isVisible().catch(() => false))) {
    await planCard(page).click();
  }
  await page.getByTestId("team-flow-editor-title-input").fill(title);
  await page.getByTestId("team-flow-editor-title-save").click();
  await expect(page.getByTestId("team-flow-editor-dirty")).toBeVisible();
  await expect(planCard(page)).toContainText(title);
}

function draftStorageKey(account: string, scope: string): string {
  return `xacpx.teamFlowDraft.v1.${encodeURIComponent(account)}.${encodeURIComponent(scope)}.f1`;
}

async function storedDraftTitle(page: Page, key: string): Promise<string | null> {
  return page.evaluate((storageKey) => {
    const raw = window.localStorage.getItem(storageKey);
    if (!raw) return null;
    try {
      const parsed = JSON.parse(raw) as { draft?: { tasks?: Array<{ id: string; title: string }> } };
      return parsed.draft?.tasks?.find((task) => task.id === "plan")?.title ?? null;
    } catch {
      return null;
    }
  }, key);
}

/** Let the browser deliver and apply a released fetch response before asserting
 *  that nothing in the new scope changed. */
async function flushResponse(page: Page, responsePromise: Promise<Response | null>): Promise<void> {
  const response = await responsePromise;
  expect(response).not.toBeNull();
  await response!.finished();
  await page.evaluate(() => new Promise<void>((resolve) => {
    requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
  }));
  await page.waitForTimeout(100);
}

function rpcRequest(page: Page, name: string) {
  return page.waitForRequest((request) => {
    if (!isRpcPath(new URL(request.url()).pathname)) return false;
    return (request.postData() ?? "").includes(`"name":"${name}"`);
  });
}

test("keeps same-browser same-scope flow drafts hidden across accounts and restores them on return", async ({ page, hub }) => {
  const flowHub = installFlowHub(hub);
  await installRelayAccounts(page, hub, { "alice-token": "alice", "bob-token": "bob" });
  if (isMobile()) await page.setViewportSize({ width: 390, height: 844 });
  else await page.setViewportSize({ width: 1024, height: 768 });

  const aliceKey = draftStorageKey("relay:alice", "local:t1");
  const bobKey = draftStorageKey("relay:bob", "local:t1");

  await signInAs(page, "alice-token");
  await openThread(page);
  await openTeamFlows(page);
  await openFlowEditor(page);
  await expect(page.getByTestId("team-flow-editor-dirty")).toHaveCount(0);
  await editPlanTitle(page, "Alice private draft");
  expect(await storedDraftTitle(page, aliceKey)).toBe("Alice private draft");
  expect(await storedDraftTitle(page, bobKey)).toBeNull();
  expect(flowHub.flow().version).toBe(1);

  // Same browser, same thread scope, same flow identity: only the account changes.
  await signOutAs(page, "alice");
  await loginWithToken(page, "bob-token");
  await openThread(page);
  await openTeamFlows(page);
  await openFlowEditor(page);
  await expect(page.getByTestId("team-flow-editor-draft-restored")).toHaveCount(0);
  await expect(page.getByTestId("team-flow-editor-dirty")).toHaveCount(0);
  await expect(planCard(page)).toContainText("Plan");
  await expect(planCard(page)).not.toContainText("Alice private draft");
  await expect(page.getByTestId("team-flow-editor-title-input")).toHaveCount(0);

  // Bob's own draft stays in Bob's namespace.
  await editPlanTitle(page, "Bob private draft");
  expect(await storedDraftTitle(page, bobKey)).toBe("Bob private draft");
  expect(await storedDraftTitle(page, aliceKey)).toBe("Alice private draft");

  await signOutAs(page, "bob");
  await loginWithToken(page, "alice-token");
  await openThread(page);
  await openTeamFlows(page);
  await openFlowEditor(page);
  await expect(page.getByTestId("team-flow-editor-draft-restored")).toBeVisible();
  await expect(page.getByTestId("team-flow-editor-dirty")).toBeVisible();
  await expect(planCard(page)).toContainText("Alice private draft");
  await expect(planCard(page)).not.toContainText("Bob private draft");
});

test("ignores a late save response from the previous account in the new account scope", async ({ page, hub }) => {
  const flowHub = installFlowHub(hub);
  await installRelayAccounts(page, hub, { "alice-token": "alice", "bob-token": "bob" });
  if (isMobile()) await page.setViewportSize({ width: 390, height: 844 });
  else await page.setViewportSize({ width: 1024, height: 768 });

  const aliceKey = draftStorageKey("relay:alice", "local:t1");
  const bobKey = draftStorageKey("relay:bob", "local:t1");

  await signInAs(page, "alice-token");
  await openThread(page);
  await openTeamFlows(page);
  await openFlowEditor(page);
  await editPlanTitle(page, "Alice late save");
  flowHub.holdNextSaveResponse();
  const saveRequest = rpcRequest(page, "plugin.team.flow.save");
  await page.getByTestId("team-flow-editor-save").click();
  const saveCall = await saveRequest;
  await flowHub.waitForSaveRequest();
  await expect(page.getByTestId("team-flow-editor-save")).toBeDisabled();

  // Switch accounts while Alice's save response is still in flight.
  await signOutAs(page, "alice");
  await loginWithToken(page, "bob-token");
  await openThread(page);
  await openTeamFlows(page);
  await openFlowEditor(page);
  await expect(page.getByTestId("team-flow-editor-dirty")).toHaveCount(0);
  await editPlanTitle(page, "Bob new-scope draft");
  expect(await storedDraftTitle(page, bobKey)).toBe("Bob new-scope draft");

  await flowHub.releaseSaveResponse();
  await flushResponse(page, saveCall.response());
  expect(flowHub.flow().version).toBe(2);
  expect(flowHub.flow().tasks.find((task) => task.id === "plan")?.title).toBe("Alice late save");

  // The late success belongs to Alice's session; Bob's editor and draft stay untouched.
  await expect(planCard(page)).toContainText("Bob new-scope draft");
  await expect(planCard(page)).not.toContainText("Alice late save");
  await expect(page.getByTestId("team-flow-editor-dirty")).toBeVisible();
  await expect(page.getByTestId("team-flow-success")).toHaveCount(0);
  await expect(page.getByTestId("team-flow-editor-draft-restored")).toHaveCount(0);
  expect(await storedDraftTitle(page, bobKey)).toBe("Bob new-scope draft");
  expect(await storedDraftTitle(page, aliceKey)).toBe("Alice late save");
});

test("ignores a late reload response from the previous account in the new account scope", async ({ page, hub }) => {
  const flowHub = installFlowHub(hub);
  await installRelayAccounts(page, hub, { "alice-token": "alice", "bob-token": "bob" });
  const armConflict = await installNextFlowSaveConflict(page);
  if (isMobile()) await page.setViewportSize({ width: 390, height: 844 });
  else await page.setViewportSize({ width: 1024, height: 768 });

  const bobKey = draftStorageKey("relay:bob", "local:t1");

  await signInAs(page, "alice-token");
  await openThread(page);
  await openTeamFlows(page);
  await openFlowEditor(page);
  await editPlanTitle(page, "Alice conflict draft");
  flowHub.advanceServerFlow("Server v2", 2);
  armConflict();
  await page.getByTestId("team-flow-editor-save").click();
  await expect(page.getByTestId("team-flow-editor-conflict")).toBeVisible();
  await expect(page.getByTestId("team-flow-editor-reload")).toBeVisible();

  // Hold Alice's explicit reload fetch, then switch accounts before it returns.
  const heldReload = flowHub.holdNextGetResponse();
  const reloadRequest = rpcRequest(page, "plugin.team.flow.get");
  await page.getByTestId("team-flow-editor-reload").click();
  const reloadCall = await reloadRequest;
  const reloadSnapshot = await heldReload;
  expect(reloadSnapshot.version).toBe(2);

  await signOutAs(page, "alice");
  await loginWithToken(page, "bob-token");
  await openThread(page);
  await openTeamFlows(page);
  await openFlowEditor(page);
  await expect(page.getByTestId("team-flow-editor-dirty")).toHaveCount(0);
  await editPlanTitle(page, "Bob reload-scope draft");
  expect(await storedDraftTitle(page, bobKey)).toBe("Bob reload-scope draft");

  flowHub.releaseGetResponse();
  await flushResponse(page, reloadCall.response());

  // Alice's late saved-flow snapshot must not replace Bob's newer local draft.
  await expect(planCard(page)).toContainText("Bob reload-scope draft");
  await expect(planCard(page)).not.toContainText("Server v2");
  await expect(page.getByTestId("team-flow-editor-dirty")).toBeVisible();
  await expect(page.getByTestId("team-flow-editor-reload-error")).toHaveCount(0);
  await expect(page.getByTestId("team-flow-success")).toHaveCount(0);
  expect(await storedDraftTitle(page, bobKey)).toBe("Bob reload-scope draft");
});
