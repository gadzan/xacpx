import { test, expect, openMobileActions, type MockHub } from "./fixtures";
import type { Page } from "@playwright/test";

function isMobile(): boolean {
  return test.info().project.name.includes("mobile");
}

async function boot(page: Page): Promise<void> {
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await expect(page.getByTestId("workbench-shell")).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId("thread-row-t1")).toBeAttached();
}

async function showSidebar(page: Page): Promise<void> {
  if (!isMobile()) return;
  const sidebar = page.getByTestId("workbench-sidebar-host");
  if ((await sidebar.getAttribute("class"))?.includes("is-open")) return;
  await (await conversationActions(page)).getByTestId("workbench-sidebar-toggle").click();
  await expect(sidebar).toHaveClass(/is-open/);
}

async function conversationActions(page: Page) {
  if (!isMobile()) return page.getByTestId("thread-header");
  await openMobileActions(page);
  return page.getByTestId("mobile-session-details-sheet");
}

async function revealThread(page: Page, id: string): Promise<void> {
  await showSidebar(page);
  const row = page.getByTestId(`thread-row-${id}`);
  if (!(await row.isVisible().catch(() => false))) {
    await page.getByTestId("sidebar-tab-bots").click();
  }
  await expect(row).toBeVisible();
}

async function openBot(page: Page, id: string): Promise<void> {
  await revealThread(page, id);
  await page.getByTestId(`thread-row-${id}`).locator(".thread-row-main").click();
  await expect(page.getByTestId("thread-title")).toHaveText("Helper Bot");
}

function hasCall(hub: MockHub, name: string): boolean {
  return hub.calls.some((call) => call.name === name);
}

test("shows the Group description, visual members, round progress and editable policy", async ({ page, hub }) => {
  hub.handle("threads.create", { kind: "direct", title: "Ada", profileId: "codex", agent: "codex", instanceId: "local" });
  hub.handle("threads.create", { kind: "direct", title: "Lin", profileId: "claude", agent: "claude", instanceId: "local" });
  await boot(page);
  await revealThread(page, "t2");
  await page.getByTestId("thread-row-t2").locator(".thread-row-main").click();
  await expect(page.getByTestId("thread-title")).toHaveText("Review the diff");
  await expect(page.getByTestId("round-strip")).toBeVisible();
  await expect(page.getByTestId("round-progress")).toHaveText("1/2");
  await expect(page.getByTestId("round-strip")).toContainText("Ada");

  const actions = await conversationActions(page);
  await expect(actions.getByTestId("thread-group-description")).toHaveText("Review the diff before it ships");
  if (isMobile()) {
    const summary = actions.getByTestId("mobile-session-usage-card");
    await expect(summary.getByTestId("mobile-session-kind")).toContainText("Group");
    await expect(summary.getByTestId("mobile-session-members")).toHaveText("Ada, Lin");
    await expect(summary).toContainText("2 members");
  }
  await actions.getByTestId("thread-members").click();
  const drawer = page.getByTestId("group-settings-drawer");
  await expect(drawer).toBeVisible();
  await expect(page.getByTestId("thread-members-panel")).toBeVisible();
  await expect(page.getByTestId("group-member-member-ada")).toContainText("Ada");
  await expect(page.getByTestId("group-member-member-lin")).toContainText("Lin");
  await page.waitForTimeout(250);
  const geometry = await drawer.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    return {
      left: rect.left,
      right: rect.right,
      bottom: rect.bottom,
      width: rect.width,
      viewportWidth: window.innerWidth,
      viewportHeight: window.innerHeight,
      overflow: element.scrollWidth > element.clientWidth,
    };
  });
  expect(geometry.overflow).toBe(false);
  expect(geometry.right).toBeLessThanOrEqual(geometry.viewportWidth + 1);
  if (geometry.viewportWidth >= 640) {
    expect(geometry.width).toBeLessThanOrEqual(Math.round(geometry.viewportWidth * 0.92) + 1);
    expect(geometry.left).toBeGreaterThanOrEqual(geometry.viewportWidth * 0.35);
    expect(geometry.bottom).toBeLessThanOrEqual(geometry.viewportHeight + 1);
    await expect(page.getByTestId("group-settings-drawer-grabber")).toBeHidden();
  } else {
    expect(geometry.bottom).toBeGreaterThanOrEqual(geometry.viewportHeight - 9);
    await expect(page.getByTestId("group-settings-drawer-grabber")).toBeVisible();
  }
  await page.getByTestId("group-member-close").click();
  await expect(drawer).toBeHidden();

  if (isMobile()) {
    for (let index = 1; index <= 30; index++) {
      hub.emitThread("t2", "message", { text: `Group scroll sample ${index}`, role: "assistant" });
    }
    const transcript = page.getByTestId("thread-timeline");
    await expect(transcript.getByText("Group scroll sample 30", { exact: true })).toBeAttached();
    await transcript.evaluate((el) => { el.scrollTop = el.scrollHeight; });
  }
  await (await conversationActions(page)).getByTestId("thread-policy").click();
  await expect(page.getByTestId("group-settings-drawer")).toBeVisible();
  const policy = page.getByTestId("thread-policy-panel");
  await expect(policy).toBeVisible();
  if (isMobile()) await expect(policy).toBeInViewport();
  await expect(page.getByTestId("group-policy-description")).toHaveValue("Review the diff before it ships");
  await expect(page.getByTestId("group-policy-roundtable-toggle")).toBeChecked();
  await expect(page.getByTestId("group-policy-rounds")).toHaveValue("2");
  await expect(page.getByTestId("group-settings-drawer")).toBeVisible();
  const policyOverflow = await page.getByTestId("group-settings-drawer").evaluate((element) => element.scrollWidth - element.clientWidth);
  expect(policyOverflow).toBe(0);
  await page.getByTestId("group-policy-close").click();
  await expect(page.getByTestId("group-settings-drawer")).toBeHidden();
});

test("starts from a Bot starter prompt and opens its edit panel", async ({ page, hub }) => {
  const created = hub.handle("threads.create", {
    kind: "direct",
    title: "Helper Bot",
    agent: "codex",
    instanceId: "local",
  }) as { thread: { id: string } };
  await boot(page);
  await openBot(page, created.thread.id);
  await expect(page.getByTestId("bot-empty-state")).toBeVisible();
  await expect(page.getByTestId("bot-starters")).toContainText("Introduce yourself");
  await expect(page.getByTestId("bot-starters")).toContainText("Plan a task");

  await page.locator('[data-test^="bot-starter-"]').first().click();
  await expect.poll(() => hasCall(hub, "turns.send")).toBe(true);

  await (await conversationActions(page)).getByTestId("thread-persona").click();
  await expect(page.getByTestId("bot-settings-drawer")).toBeVisible();
  await expect(page.getByTestId("thread-persona-panel")).toBeVisible();
  await expect.poll(async () => page.getByTestId("bot-settings-drawer").evaluate((el) => {
    const rect = el.getBoundingClientRect();
    return rect.right <= window.innerWidth + 1 && rect.bottom <= window.innerHeight + 1;
  })).toBe(true);
  const drawerMetrics = await page.getByTestId("bot-settings-drawer").evaluate((el) => {
    const rect = el.getBoundingClientRect();
    return {
      left: rect.left,
      right: rect.right,
      width: rect.width,
      bottom: rect.bottom,
      viewportWidth: window.innerWidth,
      viewportHeight: window.innerHeight,
      overflow: el.scrollWidth > el.clientWidth,
    };
  });
  expect(drawerMetrics.overflow).toBe(false);
  expect(drawerMetrics.right).toBeLessThanOrEqual(drawerMetrics.viewportWidth + 1);
  if (drawerMetrics.viewportWidth >= 640) {
    // Desktop: right-side slide-over drawer, leaving conversation visible on the left
    expect(drawerMetrics.left).toBeGreaterThan(drawerMetrics.viewportWidth * 0.35);
    await expect(page.getByTestId("bot-settings-drawer-grabber")).toBeHidden();
  } else {
    // Mobile: full-width bottom sheet with grabber
    expect(drawerMetrics.width).toBeGreaterThanOrEqual(drawerMetrics.viewportWidth - 2);
    expect(drawerMetrics.bottom).toBeGreaterThanOrEqual(drawerMetrics.viewportHeight - 2);
    await expect(page.getByTestId("bot-settings-drawer-grabber")).toBeVisible();
  }
  expect(await page.getByTestId("thread-persona-panel").evaluate((panel) => panel.scrollWidth <= panel.clientWidth)).toBe(true);
  await expect(page.getByTestId("bot-settings-home-avatar")).toBeVisible();
  await page.getByTestId("bot-settings-nav-profile").click();
  await expect(page.getByTestId("bot-edit-name")).toHaveValue("Helper Bot");
  const nameField = page.getByTestId("bot-edit-name");
  await nameField.fill("Helper Bot Two");
  await nameField.blur();
  await expect(page.getByTestId("bot-settings-save-status")).toContainText("Saved");
  await expect(page.getByTestId("bot-edit-save")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("bot-settings-drawer")).toBeHidden();
});
