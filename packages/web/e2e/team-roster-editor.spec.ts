import fs from "node:fs";
import path from "node:path";
import { test, expect, type MockHub } from "./fixtures";
import type { Page } from "@playwright/test";

const SHOTS = path.join(process.env.TEMP || "C:/Users/gadzan/AppData/Local/Temp", "team-roster-editor-after");
const TEAM_PLUGIN = {
  id: "plugin-team-mode",
  name: "Team",
  version: "1.0.0",
  enabled: true,
  revision: 1,
  rpcs: [],
};

test.beforeAll(() => {
  fs.mkdirSync(SHOTS, { recursive: true });
});

function isMobile(): boolean {
  return test.info().project.name.includes("mobile");
}

function installTeamHub(hub: MockHub): void {
  const base = hub.handle.bind(hub);
  hub.handle = (name: string, input: Record<string, unknown>) => {
    if (name === "plugins.list") {
      const result = base(name, input) as { plugins?: Array<Record<string, unknown>> };
      const plugins = Array.isArray(result?.plugins) ? [...result.plugins] : [];
      if (!plugins.some((plugin) => plugin.id === TEAM_PLUGIN.id)) plugins.push({ ...TEAM_PLUGIN });
      return { plugins };
    }
    if (name === "plugin.team.goal.list") return { goals: [] };
    if (name === "plugin.team.flow.list") return { flows: [] };
    if (name === "plugin.team.templates.list") return { templates: [], presets: [] };
    return base(name, input);
  };
}

function seedRoster(hub: MockHub, teamRoster: Array<Record<string, unknown>>): void {
  hub.handle("threads.update", {
    instanceId: "local",
    threadId: "t1",
    expectedRevision: 1,
    settings: { teamRoster },
  });
}

function updateCalls(hub: MockHub): MockHub["calls"] {
  return hub.calls.filter((call) => call.name === "threads.update" && call.input.threadId === "t1");
}

function taskMutationCalls(hub: MockHub): MockHub["calls"] {
  return hub.calls.filter((call) =>
    call.name === "turns.send"
    || call.name === "threads.switch.set"
    || call.name === "plugin.team.flow.run"
    || call.name === "plugin.team.task.cancel"
    || call.name === "plugin.team.task.retry");
}

async function boot(page: Page, theme: "light" | "dark" = "light"): Promise<void> {
  await page.addInitScript((mode) => {
    window.localStorage.setItem("relay-theme", mode);
  }, theme);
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

async function openTeam(page: Page): Promise<void> {
  if (isMobile()) {
    await page.getByTestId("mobile-team-open").click();
    await expect(page.getByTestId("team-roster")).toBeVisible();
  } else {
    await expect(page.getByTestId("thread-team-toggle")).toBeVisible();
    await page.getByTestId("thread-team-toggle").click();
    await expect(page.getByTestId("team-roster")).toBeVisible();
  }
}

async function closeTeamTab(page: Page): Promise<void> {
  if (isMobile()) {
    await page.getByTestId("mobile-team-sheet").getByTestId("sheet-close").click();
  } else {
    await page.locator('[data-test="right-sidebar-tab"][data-kind="team"] [data-test="right-sidebar-tab-close"]').click();
  }
  await expect(page.getByTestId("team-roster")).toHaveCount(0);
}

async function memberOrder(page: Page): Promise<string[]> {
  return page.getByTestId("team-roster-member").evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-entry-id") ?? ""));
}

async function shot(page: Page, name: string): Promise<void> {
  await page.screenshot({ path: path.join(SHOTS, `${test.info().project.name}-${name}.png`), fullPage: false });
}

async function expectMobileTargets(page: Page): Promise<void> {
  const boxes = await page.evaluate(() => {
    const root = document.querySelector('[data-test="team-roster"]') as HTMLElement | null;
    if (!root) return null;
    const pick = (selector: string) => {
      const element = root.querySelector(selector) as HTMLElement | null;
      if (!element) return null;
      const rect = element.getBoundingClientRect();
      return { width: rect.width, height: rect.height };
    };
    const rootRect = root.getBoundingClientRect();
    return {
      handle: pick('[data-test="team-roster-drag-handle"]'),
      remove: pick('[data-test="team-roster-remove-developer"]') ?? pick('[data-test*="team-roster-remove-"]'),
      moveUp: pick('[data-test="team-roster-move-up"]'),
      moveDown: pick('[data-test="team-roster-move-down"]'),
      addOpen: pick('[data-test="team-roster-add-open"]'),
      save: pick('[data-test="team-roster-save"]'),
      rootScrollWidth: root.scrollWidth,
      rootClientWidth: root.clientWidth,
      rootRight: rootRect.right,
      viewport: window.innerWidth,
    };
  });
  expect(boxes).not.toBeNull();
  for (const key of ["handle", "remove", "moveUp", "moveDown", "addOpen", "save"] as const) {
    const box = boxes![key];
    expect(box, key).not.toBeNull();
    expect(box!.width, `${key} width`).toBeGreaterThanOrEqual(43.5);
    expect(box!.height, `${key} height`).toBeGreaterThanOrEqual(43.5);
  }
  expect(boxes!.rootScrollWidth).toBeLessThanOrEqual(boxes!.rootClientWidth + 1);
  expect(boxes!.rootRight).toBeLessThanOrEqual(boxes!.viewport + 1);
}

test("previews templates without writing, applies once, undoes, and disables remote targets", async ({ page, hub }) => {
  installTeamHub(hub);
  seedRoster(hub, []);
  if (isMobile()) await page.setViewportSize({ width: 390, height: 844 });
  else await page.setViewportSize({ width: 1024, height: 768 });
  await boot(page);
  await openThread(page);
  await openTeam(page);

  await expect(page.getByTestId("team-roster-conversation")).toContainText("Ship the release");
  await expect(page.getByTestId("team-roster-conversation")).toContainText("Session");
  await expect(page.getByTestId("team-roster-lead")).toContainText("Lead");
  await expect(page.getByTestId("team-roster-device-current")).toBeVisible();
  const disabled = page.getByTestId("team-roster-device-disabled");
  await expect(disabled).toHaveCount(1);
  await expect(disabled).toContainText("Dispatch permission not verified");
  await expect(disabled).toContainText("Online does not grant dispatch permission");
  await expect(disabled.getByRole("button")).toBeDisabled();
  await expect(page.getByTestId("team-roster-empty")).toBeVisible();

  await page.getByTestId("team-roster-formation-fast-pair").click();
  await expect(page.getByTestId("team-roster-preview")).toContainText("Developer");
  await expect(page.getByTestId("team-roster-preview")).toContainText("Reviewer");
  await expect(page.getByTestId("team-roster-preview")).toContainText("Fast Pair");
  expect(updateCalls(hub)).toHaveLength(0);
  await shot(page, "preview");

  await page.getByTestId("team-roster-template-use").click();
  await expect(page.getByTestId("team-roster-member")).toHaveCount(2);
  await expect(page.getByTestId("team-roster-save")).toBeFocused();
  await expect(page.getByTestId("team-roster-save")).toBeInViewport();
  await expect(page.getByTestId("team-roster-success")).toContainText("Added 2 role");
  if (isMobile()) await expectMobileTargets(page);
  await expect(page.getByTestId("team-roster-pending")).toContainText("Add Developer");
  await expect(page.getByTestId("team-roster-pending")).toContainText("Add Reviewer");
  await expect(page.getByTestId("team-roster-save")).toHaveText("Apply 2 changes");
  expect(updateCalls(hub)).toHaveLength(0);

  await page.getByTestId("team-roster-save").click();
  await expect.poll(() => updateCalls(hub).length).toBe(1);
  const applied = updateCalls(hub)[0]!.input as { settings?: { teamRoster?: Array<{ id: string }> } };
  expect(applied.settings?.teamRoster?.map((entry) => entry.id)).toEqual(["developer", "reviewer"]);
  expect(taskMutationCalls(hub)).toEqual([]);
  await expect(page.getByTestId("team-roster-success")).toContainText("Team members saved");
  await expect(page.getByTestId("team-roster-undo-apply")).toBeVisible();
  await shot(page, "applied");

  await page.getByTestId("team-roster-undo-apply").click();
  await expect.poll(() => updateCalls(hub).length).toBe(2);
  const undone = updateCalls(hub)[1]!.input as { settings?: { teamRoster?: Array<{ id: string }> } };
  expect(undone.settings?.teamRoster).toEqual([]);
  await expect(page.getByTestId("team-roster-member")).toHaveCount(0);
  await expect(page.getByTestId("team-roster-success")).toContainText("restored to the previous configuration");
  await expect(page.getByTestId("team-roster-undo-apply")).toHaveCount(0);
  expect(taskMutationCalls(hub)).toEqual([]);
});

test("drags and keyboard-reorders within the device, keeps drafts local, and writes one apply", async ({ page, hub }) => {
  installTeamHub(hub);
  seedRoster(hub, [
    { id: "alpha", title: "Alpha", responsibility: "Own area A" },
    { id: "beta", title: "Beta", responsibility: "Own area B" },
    { id: "gamma", title: "Gamma", responsibility: "Own area C" },
  ]);
  if (isMobile()) await page.setViewportSize({ width: 390, height: 844 });
  else await page.setViewportSize({ width: 1280, height: 820 });
  await boot(page);
  await openThread(page);
  await openTeam(page);
  await expect.poll(() => memberOrder(page)).toEqual(["alpha", "beta", "gamma"]);

  const gammaHandle = page.locator('[data-test="team-roster-member"][data-entry-id="gamma"] [data-test="team-roster-drag-handle"]');
  await gammaHandle.focus();
  await gammaHandle.press("ArrowUp");
  await expect.poll(() => memberOrder(page)).toEqual(["alpha", "gamma", "beta"]);
  await expect(page.getByTestId("team-roster-live")).toContainText("moved to position 2 of 3");
  const gammaAfterUp = page.locator('[data-test="team-roster-member"][data-entry-id="gamma"] [data-test="team-roster-drag-handle"]');
  await gammaAfterUp.focus();
  await gammaAfterUp.press("ArrowDown");
  await expect.poll(() => memberOrder(page)).toEqual(["alpha", "beta", "gamma"]);
  expect(updateCalls(hub)).toHaveLength(0);

  await gammaHandle.scrollIntoViewIfNeeded();
  const handleBox = await gammaHandle.boundingBox();
  const firstBox = await page.locator('[data-test="team-roster-member"][data-entry-id="alpha"]').boundingBox();
  expect(handleBox).not.toBeNull();
  expect(firstBox).not.toBeNull();
  const start = { x: handleBox!.x + handleBox!.width / 2, y: handleBox!.y + handleBox!.height / 2 };
  const end = { x: firstBox!.x + 24, y: firstBox!.y + 4 };
  if (isMobile()) {
    const cdp = await page.context().newCDPSession(page);
    try {
      await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [start] });
      for (let step = 1; step <= 6; step += 1) {
        await cdp.send("Input.dispatchTouchEvent", {
          type: "touchMove",
          touchPoints: [{
            x: start.x + ((end.x - start.x) * step) / 6,
            y: start.y + ((end.y - start.y) * step) / 6,
          }],
        });
      }
      await expect(page.getByTestId("team-roster-live")).toContainText("will move before Alpha");
      await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    } finally {
      await cdp.detach().catch(() => undefined);
    }
  } else {
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    await page.mouse.move(end.x, end.y, { steps: 6 });
    await expect(page.getByTestId("team-roster-live")).toContainText("will move before Alpha");
    await page.mouse.up();
  }
  await expect.poll(() => memberOrder(page)).toEqual(["gamma", "alpha", "beta"]);
  await expect(page.getByTestId("team-roster-live")).toContainText("moved to position 1 of 3");
  await expect(page.getByTestId("team-roster-pending")).toContainText("Change order");
  expect(updateCalls(hub)).toHaveLength(0);
  await shot(page, "drag-pending");

  await page.getByTestId("team-roster-save").click();
  await expect.poll(() => updateCalls(hub).length).toBe(1);
  const applied = updateCalls(hub)[0]!.input as { settings?: { teamRoster?: Array<{ id: string }> } };
  expect(applied.settings?.teamRoster?.map((entry) => entry.id)).toEqual(["gamma", "alpha", "beta"]);
  expect(taskMutationCalls(hub)).toEqual([]);
  await expect(page.getByTestId("team-roster-success")).toBeVisible();
});

test("keeps the local draft across close and reload, then discards it without touching saved config", async ({ page, hub }) => {
  installTeamHub(hub);
  seedRoster(hub, [{ id: "developer", title: "Developer", responsibility: "Old duty" }]);
  if (isMobile()) await page.setViewportSize({ width: 390, height: 844 });
  else await page.setViewportSize({ width: 1024, height: 768 });
  await boot(page);
  await openThread(page);
  await openTeam(page);

  await page.getByTestId("team-roster-formation-fast-pair").click();
  await page.getByTestId("team-roster-template-use").click();
  await expect.poll(() => memberOrder(page)).toEqual(["developer", "reviewer"]);
  await page.getByTestId("team-roster-responsibility-reviewer").fill("Review the draft carefully");
  expect(updateCalls(hub)).toHaveLength(0);

  await closeTeamTab(page);
  await openTeam(page);
  await expect(page.getByTestId("team-roster-draft-restored")).toContainText("Unsaved team draft restored");
  await expect.poll(() => memberOrder(page)).toEqual(["developer", "reviewer"]);
  await expect(page.getByTestId("team-roster-responsibility-reviewer")).toHaveValue("Review the draft carefully");
  expect(updateCalls(hub)).toHaveLength(0);

  await page.reload({ waitUntil: "domcontentloaded" });
  await expect(page.getByTestId("workbench-shell")).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId("thread-row-t1")).toBeAttached();
  await openThread(page);
  await openTeam(page);
  await expect(page.getByTestId("team-roster-draft-restored")).toBeVisible();
  await expect.poll(() => memberOrder(page)).toEqual(["developer", "reviewer"]);
  await expect(page.getByTestId("team-roster-responsibility-reviewer")).toHaveValue("Review the draft carefully");
  expect(updateCalls(hub)).toHaveLength(0);
  expect(taskMutationCalls(hub)).toEqual([]);

  await page.getByTestId("team-roster-discard").click();
  await expect.poll(() => memberOrder(page)).toEqual(["developer"]);
  await expect(page.getByTestId("team-roster-draft-restored")).toHaveCount(0);
  expect(updateCalls(hub)).toHaveLength(0);
});

test("holds narrow dark layout with reduced motion", async ({ page, hub }) => {
  installTeamHub(hub);
  seedRoster(hub, [
    {
      id: "developer",
      title: "Developer",
      responsibility: "Implement the change, explain the edits, and run the verification checks.",
    },
    {
      id: "reviewer",
      title: "Reviewer",
      responsibility: "Review the change read-only, report risks and unverified edges.",
    },
  ]);
  if (isMobile()) await page.setViewportSize({ width: 320, height: 720 });
  else await page.setViewportSize({ width: 1024, height: 768 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await boot(page, "dark");
  await openThread(page);
  await openTeam(page);

  await expect(page.locator("html")).toHaveClass(/dark/);
  await expect(page.getByTestId("team-roster-member")).toHaveCount(2);
  if (isMobile()) await expectMobileTargets(page);
  const motion = await page.getByTestId("team-roster-drag-handle").first().evaluate((element) => {
    const style = getComputedStyle(element);
    return { transition: style.transitionDuration, animation: style.animationName };
  });
  expect(motion.transition.split(",").every((value) => Number.parseFloat(value) === 0)).toBe(true);
  expect(motion.animation).toBe("none");
  const panelMotion = await page.evaluate(() => {
    const element = document.querySelector<HTMLElement>('[data-test="team-panel"] .team-icon-button');
    if (!element) return null;
    const style = getComputedStyle(element);
    return { transition: style.transitionDuration, animation: style.animationName };
  });
  expect(panelMotion).not.toBeNull();
  expect(panelMotion!.transition.split(",").every((value) => Number.parseFloat(value) === 0)).toBe(true);
  expect(panelMotion!.animation).toBe("none");

  const geometry = await page.evaluate(() => {
    const root = document.querySelector('[data-test="team-roster"]') as HTMLElement | null;
    if (!root) return null;
    const box = root.getBoundingClientRect();
    const members = Array.from(root.querySelectorAll('[data-test="team-roster-member"]')).map((element) => element.getBoundingClientRect());
    return {
      viewport: window.innerWidth,
      rootLeft: box.left,
      rootRight: box.right,
      rootScrollWidth: root.scrollWidth,
      rootClientWidth: root.clientWidth,
      memberWithin: members.every((rect) => rect.left >= -1 && rect.right <= window.innerWidth + 1),
    };
  });
  expect(geometry).not.toBeNull();
  expect(geometry!.rootLeft).toBeGreaterThanOrEqual(-1);
  expect(geometry!.rootRight).toBeLessThanOrEqual(geometry!.viewport + 1);
  expect(geometry!.rootScrollWidth).toBeLessThanOrEqual(geometry!.rootClientWidth + 1);
  expect(geometry!.memberWithin).toBe(true);

  await page.getByTestId("team-roster-formation-dev-test").click();
  await expect(page.getByTestId("team-roster-preview")).toBeVisible();
  await shot(page, "narrow-dark-reduced-preview");
  await page.getByTestId("team-roster-template-use").click();
  await expect(page.getByTestId("team-roster-pending")).toBeVisible();
  await shot(page, "narrow-dark-reduced-pending");
});

test("keeps template feedback inline and separates dangerous actions on mobile", async ({ page, hub }) => {
  installTeamHub(hub);
  seedRoster(hub, []);
  if (isMobile()) await page.setViewportSize({ width: 390, height: 844 });
  else await page.setViewportSize({ width: 1024, height: 768 });
  await boot(page);
  await openThread(page);
  await openTeam(page);

  await page.getByTestId("team-roster-formation-fast-pair").click();
  await page.getByTestId("team-roster-template-use").click();
  await expect(page.getByTestId("team-roster-save")).toBeFocused();
  await expect(page.getByTestId("team-roster-save")).toBeInViewport();
  await expect(page.getByTestId("team-roster-success")).toContainText("Added 2 role");

  if (isMobile()) {
    const boxes = await page.evaluate(() => {
      const box = (test: string) => {
        const element = document.querySelector<HTMLElement>(`[data-test="${test}"]`);
        if (!element) return null;
        const rect = element.getBoundingClientRect();
        return { top: rect.top, bottom: rect.bottom, height: rect.height };
      };
      return { clear: box("team-roster-clear"), save: box("team-roster-save") };
    });
    expect(boxes.clear).not.toBeNull();
    expect(boxes.save).not.toBeNull();
    expect(boxes.save!.top).toBeGreaterThanOrEqual(boxes.clear!.bottom + 4);
  }

  await page.getByTestId("team-roster-formation-fast-pair").click();
  await page.getByTestId("team-roster-template-use").click();
  await expect(page.getByTestId("team-roster-preview")).toBeVisible();
  await expect(page.getByTestId("team-roster-template-feedback")).toContainText("already in your draft");
  await expect(page.getByTestId("team-roster-member")).toHaveCount(2);
  expect(updateCalls(hub)).toHaveLength(0);
});
