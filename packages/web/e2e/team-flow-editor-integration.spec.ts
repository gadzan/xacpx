import fs from "node:fs";
import path from "node:path";
import { test, expect, type MockHub } from "./fixtures";
import type { Page } from "@playwright/test";

const SHOTS = path.join(process.env.TEMP || "C:/Users/gadzan/AppData/Local/Temp", "team-flow-editor-integration");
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

function installFlowHub(hub: MockHub): {
  flow: () => FlowDetail;
  runVersions: number[];
  gateSave: () => () => void;
} {
  let flow = makeFlow();
  let saveGate: Promise<void> | null = null;
  const runVersions: number[] = [];
  const base = hub.handle.bind(hub);
  hub.handle = async (name: string, input: Record<string, unknown>) => {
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
      return { flow };
    }
    if (name === "plugin.team.flow.save") {
      if (saveGate) await saveGate;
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
      return { flow };
    }
    if (name === "plugin.team.flow.run") {
      runVersions.push(flow.version);
      return { flowId: String(input.flowId), goalId: "g1", batchSeq: 1, started: true };
    }
    if (name === "plugin.team.goal.progress") {
      return { progress: { goalId: "g1", batches: [] } };
    }
    return base(name, input);
  };
  return {
    flow: () => flow,
    runVersions,
    gateSave: () => {
      let release!: () => void;
      saveGate = new Promise<void>((resolve) => { release = resolve; });
      return () => {
        saveGate = null;
        release();
      };
    },
  };
}

test.beforeAll(() => {
  fs.mkdirSync(SHOTS, { recursive: true });
});

function isMobile(): boolean {
  return test.info().project.name.includes("mobile");
}

async function boot(page: Page): Promise<void> {
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await expect(page.getByTestId("workbench-shell")).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId("thread-row-t1")).toBeAttached();
}

async function openThread(page: Page): Promise<void> {
  await page.getByTestId("thread-row-t1").locator(".thread-row-main").click();
  if (isMobile()) {
    await expect(page.getByTestId("mobile-session-bar")).toBeVisible();
  } else {
    await expect(page.getByTestId("thread-title")).toHaveText("Ship the release");
  }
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

async function editPlanTitle(page: Page, title: string): Promise<void> {
  await page.locator('[data-test="team-flow-editor-card"][data-task-id="plan"]').click();
  await page.getByTestId("team-flow-editor-title-input").fill(title);
  await page.getByTestId("team-flow-editor-title-save").click();
  await expect(page.getByTestId("team-flow-editor-dirty")).toBeVisible();
}

test("wires the saved flow editor through draft, run, save and mobile layout", async ({ page, hub }, testInfo) => {
  const state = installFlowHub(hub);
  if (isMobile()) await page.setViewportSize({ width: 390, height: 844 });
  else await page.setViewportSize({ width: 1024, height: 768 });
  await boot(page);
  await openThread(page);
  await openTeamFlows(page);

  await page.getByTestId("team-flow-edit").click();
  const editorHost = page.getByTestId("team-flow-editor-host");
  await expect(editorHost).toBeVisible();
  await expect(editorHost).toBeFocused();
  await expect(editorHost).toBeInViewport();
  await expect(page.getByTestId("team-flow-editor-host-name")).toHaveText("Release flow");
  await expect(page.getByTestId("team-flow-editor-dirty")).toHaveCount(0);

  await editPlanTitle(page, "Plan saved");
  await expect(page.getByTestId("team-flow-editor-run-note")).toBeVisible();
  await page.screenshot({ path: path.join(SHOTS, `${testInfo.project.name}-dirty.png`), fullPage: false });

  // Closing preserves the draft; reopening restores it from host storage.
  await page.getByTestId("team-flow-editor-close").click();
  await expect(page.getByTestId("team-flow-editor-host")).toHaveCount(0);
  await expect(page.getByTestId("team-flow-edit")).toBeFocused();
  await expect(page.getByTestId("team-flow-draft-badge")).toBeVisible();
  await page.getByTestId("team-flow-edit").click();
  await expect(page.getByTestId("team-flow-editor-draft-restored")).toBeVisible();
  await expect(page.locator('[data-test="team-flow-editor-card"][data-task-id="plan"]')).toContainText("Plan saved");

  // Run never carries the dirty draft, only the saved flow identity.
  await page.getByTestId("team-flow-run").click();
  await expect.poll(() => hub.calls.some((call) => call.name === "plugin.team.flow.run")).toBe(true);
  expect(state.flow().version).toBe(1);
  const runCall = hub.calls.find((call) => call.name === "plugin.team.flow.run")!;
  expect(runCall.input.flowId).toBe("f1");
  expect(runCall.input.tasks).toBeUndefined();
  expect(runCall.input.roles).toBeUndefined();
  await expect(page.getByTestId("team-flow-editor-dirty")).toBeVisible();

  // While the save is in flight the same flow's Run entry is disabled and guarded.
  const releaseSave = state.gateSave();
  await page.getByTestId("team-flow-editor-save").click();
  await expect(page.getByTestId("team-flow-editor-save")).toContainText("Saving");
  await expect(page.getByTestId("team-flow-editor-save")).toBeDisabled();
  await expect(page.getByTestId("team-flow-run")).toBeDisabled();
  await expect.poll(() => hub.calls.filter((call) => call.name === "plugin.team.flow.save").length).toBe(1);
  expect(hub.calls.filter((call) => call.name === "plugin.team.flow.run")).toHaveLength(1);
  const saveCall = hub.calls.find((call) => call.name === "plugin.team.flow.save")!;
  expect(saveCall.input).toMatchObject({ flowId: "f1", expectedVersion: 1 });
  expect((saveCall.input.tasks as Array<{ id: string; title: string }>).find((task) => task.id === "plan")?.title).toBe("Plan saved");

  // Save success clears the draft and unlocks Run on the newly saved version.
  releaseSave();
  await expect(page.getByTestId("team-flow-run")).toBeEnabled();
  await expect(page.getByTestId("team-flow-editor-dirty")).toHaveCount(0);
  await expect(page.getByTestId("team-flow-success")).toContainText("Release flow");
  await expect(page.locator('[data-test="team-flow-editor-card"][data-task-id="plan"]')).toContainText("Plan saved");
  await page.getByTestId("team-flow-run").click();
  await expect.poll(() => state.runVersions.length).toBe(2);
  expect(state.runVersions).toEqual([1, 2]);

  // The control fits the viewport on both desktop and the phone layout.
  const overflow = await page.evaluate(() => ({
    document: document.documentElement.scrollWidth - window.innerWidth,
    host: (() => {
      const element = document.querySelector<HTMLElement>('[data-test="team-flow-editor-host"]');
      if (!element) return null;
      return element.scrollWidth - element.clientWidth;
    })(),
  }));
  expect(overflow.document).toBeLessThanOrEqual(1);
  expect(overflow.host ?? 0).toBeLessThanOrEqual(1);
  await page.screenshot({ path: path.join(SHOTS, `${testInfo.project.name}-saved.png`), fullPage: false });
});

test("focuses the flow editor, protects discarding drafts, and explains draft deletion", async ({ page, hub }, testInfo) => {
  const state = installFlowHub(hub);
  if (isMobile()) await page.setViewportSize({ width: 390, height: 844 });
  else await page.setViewportSize({ width: 1024, height: 768 });
  await boot(page);
  await openThread(page);
  await openTeamFlows(page);

  const edit = page.getByTestId("team-flow-edit");
  await edit.scrollIntoViewIfNeeded();
  await edit.click();
  const host = page.getByTestId("team-flow-editor-host");
  await expect(host).toBeVisible();
  await expect(host).toBeFocused();
  await expect(host).toBeInViewport();
  await page.keyboard.press("Tab");
  await expect(page.getByTestId("team-flow-editor-close")).toBeFocused();

  await editPlanTitle(page, "Draft to protect");
  await page.getByTestId("team-flow-editor-close").click();
  await expect(host).toHaveCount(0);
  await expect(edit).toBeFocused();
  const card = page.locator('[data-test="team-flow-card"][data-flow-id="f1"]');
  await expect(card.getByTestId("team-flow-draft-badge")).toBeVisible();

  await card.getByTestId("team-flow-delete").click();
  await expect(card.getByTestId("team-flow-delete-confirm")).toContainText("unsaved draft");
  await card.getByTestId("team-flow-delete-cancel").click();

  await edit.click();
  await expect(page.getByTestId("team-flow-editor-draft-restored")).toBeVisible();
  const discard = page.getByTestId("team-flow-editor-discard");
  await discard.click();
  const confirmDialog = page.getByTestId("confirm-dialog");
  await expect(confirmDialog).toBeVisible();
  await expect(confirmDialog).toContainText("Discard unsaved flow edits");
  await page.getByTestId("confirm-cancel").click();
  await expect(confirmDialog).toHaveCount(0);
  await expect(page.getByTestId("team-flow-editor-dirty")).toBeVisible();
  await expect(page.locator('[data-test="team-flow-editor-card"][data-task-id="plan"]')).toContainText("Draft to protect");

  await discard.click();
  await expect(confirmDialog).toBeVisible();
  await page.getByTestId("confirm-ok").click();
  await expect(confirmDialog).toHaveCount(0);
  await expect(page.getByTestId("team-flow-editor-dirty")).toHaveCount(0);
  await page.getByTestId("team-flow-editor-close").click();
  await expect(card.getByTestId("team-flow-draft-badge")).toHaveCount(0);
  expect(state.flow().version).toBe(1);
  await page.screenshot({ path: path.join(SHOTS, `${testInfo.project.name}-focus-protect.png`), fullPage: false });
});
