import { test, expect, openMobileActions, type MockHub } from "./fixtures";
import type { Page } from "@playwright/test";

const LOCAL = "local";

function isMobile(): boolean {
  return test.info().project.name.includes("mobile");
}

function calls(hub: MockHub, name: string): MockHub["calls"] {
  return hub.calls.filter((call) => call.name === name);
}

async function boot(page: Page): Promise<void> {
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await expect(page.getByTestId("workbench-shell")).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId("thread-row-t1")).toBeAttached();
}

async function openDesktopThread(page: Page, id: "t1" | "t2"): Promise<void> {
  await page.getByTestId(`thread-row-${id}`).locator(".thread-row-main").click();
  await expect(
    page.locator(`[data-test="workbench-window-tab"][data-scope-key="${LOCAL}:${id}"]`),
  ).toHaveAttribute("data-active", "true");
}

test("topbar window tabs replace the static title, open without tiling, and restore after reload", async ({ page }) => {
  test.skip(isMobile(), "desktop window strip");
  await boot(page);
  await expect(page.locator(".workbench-toolbar [data-test=\"workbench-window-tabs\"]")).toBeVisible();
  await expect(page.getByTestId("workbench-title")).toHaveCount(0);
  await expect(page.locator(".workbench-pane-tabs")).toHaveCount(0);

  await openDesktopThread(page, "t1");
  const tabs = page.getByTestId("workbench-window-tab");
  await expect(tabs).toHaveCount(1);
  await expect(tabs.nth(0)).toHaveAttribute("data-scope-key", `${LOCAL}:t1`);
  await expect(tabs.nth(0).locator(".window-tab-label")).toHaveAttribute("title", /local.*xacpx/);
  await expect(page.locator(".workbench-pane")).toHaveCount(1);

  await openDesktopThread(page, "t2");
  await expect(tabs).toHaveCount(2);
  await expect(tabs.nth(1)).toHaveAttribute("data-scope-key", `${LOCAL}:t2`);
  await expect(tabs.nth(1)).toHaveAttribute("data-active", "true");
  await expect(tabs.nth(1)).toContainText("Review the diff");
  await expect(page.locator(".workbench-pane")).toHaveCount(1);
  await expect(page.getByTestId("workbench-pane-0")).toContainText("Review the diff");
  const activePanel = page.locator(`[id="window-tab-panel-${encodeURIComponent(`${LOCAL}:t2`)}"]`);
  await expect(activePanel).toHaveAttribute("role", "tabpanel");
  await expect(activePanel).toHaveAttribute("aria-labelledby", `window-tab-button-${encodeURIComponent(`${LOCAL}:t2`)}`);
  await expect(tabs.nth(1).locator(".window-tab-main")).toHaveAttribute("aria-controls", `window-tab-panel-${encodeURIComponent(`${LOCAL}:t2`)}`);
  await expect(tabs.nth(0).locator(".window-tab-main")).not.toHaveAttribute("aria-controls", /.*/);

  await tabs.nth(0).locator(".window-tab-main").click();
  await expect(tabs.nth(0)).toHaveAttribute("data-active", "true");
  await expect(page.locator(".workbench-pane")).toHaveCount(1);
  await expect(page.getByTestId("workbench-pane-0")).toContainText("Ship the release");

  // Order and active tab survive a full reload.
  await tabs.nth(1).locator(".window-tab-main").click();
  await expect(tabs.nth(1)).toHaveAttribute("data-active", "true");
  await page.reload({ waitUntil: "domcontentloaded" });
  await expect(page.getByTestId("workbench-shell")).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId("thread-row-t1")).toBeAttached();
  const restored = page.getByTestId("workbench-window-tab");
  await expect(restored).toHaveCount(2);
  await expect(restored.nth(0)).toHaveAttribute("data-scope-key", `${LOCAL}:t1`);
  await expect(restored.nth(1)).toHaveAttribute("data-scope-key", `${LOCAL}:t2`);
  await expect(restored.nth(1)).toHaveAttribute("data-active", "true");
  await expect(page.getByTestId("workbench-pane-0")).toContainText("Review the diff");
  await expect(page.locator(".workbench-pane")).toHaveCount(1);
});


test("real middle-click closes a background tab without stealing composer draft or terminal focus", async ({ page, hub }) => {
  test.skip(isMobile(), "desktop window strip");
  hub.setTerminalSessions([{
    id: "term-mid",
    sessionId: "term-mid",
    terminalId: "term-mid",
    cwd: "/repo",
    alive: true,
    viewerCount: 0,
    bufferBytes: 0,
    threadId: "t1",
  }]);
  await boot(page);
  await openDesktopThread(page, "t1");
  await openDesktopThread(page, "t2");
  await page.locator(`[data-test="workbench-window-tab"][data-scope-key="${LOCAL}:t1"] .window-tab-main`).click();
  await expect(page.locator(`[data-test="workbench-window-tab"][data-scope-key="${LOCAL}:t1"]`)).toHaveAttribute("data-active", "true");

  const composer = page.getByTestId("thread-composer-text");
  await composer.fill("draft survives middle-click");
  await composer.focus();
  expect(await composer.evaluate((element) => element === document.activeElement)).toBe(true);

  const backgroundT2 = page.locator(`[data-test="workbench-window-tab"][data-scope-key="${LOCAL}:t2"] .window-tab-main`);
  const box = await backgroundT2.boundingBox();
  expect(box).not.toBeNull();
  await page.mouse.move(box!.x + box!.width / 2, box!.y + box!.height / 2);
  await page.mouse.down({ button: "middle" });
  await page.mouse.up({ button: "middle" });

  await expect(page.locator(`[data-test="workbench-window-tab"][data-scope-key="${LOCAL}:t2"]`)).toHaveCount(0);
  await expect(page.locator(`[data-test="workbench-window-tab"][data-scope-key="${LOCAL}:t1"]`)).toHaveAttribute("data-active", "true");
  expect(await composer.evaluate((element) => element === document.activeElement)).toBe(true);
  await expect(composer).toHaveValue("draft survives middle-click");

  await openDesktopThread(page, "t2");
  await page.locator(`[data-test="workbench-window-tab"][data-scope-key="${LOCAL}:t1"] .window-tab-main`).click();
  await page.getByTestId("workbench-tool-terminal").click();
  await expect(page.getByTestId("thread-terminal")).toBeVisible();
  await expect(page.getByTestId("thread-terminal-status")).toHaveCount(0, { timeout: 20_000 });
  const terminalInput = page.getByTestId("thread-terminal-host").locator(".xterm-helper-textarea");
  await expect(terminalInput).toBeAttached();
  await terminalInput.focus();
  expect(await terminalInput.evaluate((element) => element === document.activeElement)).toBe(true);

  const secondBackground = page.locator(`[data-test="workbench-window-tab"][data-scope-key="${LOCAL}:t2"] .window-tab-main`);
  const secondBox = await secondBackground.boundingBox();
  expect(secondBox).not.toBeNull();
  await page.mouse.move(secondBox!.x + secondBox!.width / 2, secondBox!.y + secondBox!.height / 2);
  await page.mouse.down({ button: "middle" });
  await page.mouse.up({ button: "middle" });

  await expect(page.locator(`[data-test="workbench-window-tab"][data-scope-key="${LOCAL}:t2"]`)).toHaveCount(0);
  await expect(page.locator(`[data-test="workbench-window-tab"][data-scope-key="${LOCAL}:t1"]`)).toHaveAttribute("data-active", "true");
  expect(await terminalInput.evaluate((element) => element === document.activeElement)).toBe(true);
  await expect(page.getByTestId("thread-terminal")).toBeVisible();
  await expect(page.getByTestId("thread-terminal-status")).toHaveCount(0);
  expect(calls(hub, "terminal.close")).toHaveLength(0);
});

test("dirty window close keeps focus on cancel and moves focus to the adjacent tab on confirm", async ({ page }) => {
  test.skip(isMobile(), "desktop dirty close flow");
  await boot(page);
  await openDesktopThread(page, "t1");
  await page.getByTestId("workbench-files-toggle").click();
  await expect(page.getByTestId("files-panel")).toBeVisible();
  await page.getByTestId("tree-row").filter({ hasText: "README.md" }).click();
  await expect(page.getByTestId("file-viewer")).toBeVisible();
  await page.getByTestId("file-viewer-edit").click();
  await page.getByTestId("code-editor").locator(".cm-content").click();
  await page.keyboard.press(process.platform === "darwin" ? "Meta+ArrowDown" : "Control+End");
  await page.keyboard.type(" Edited.");
  await expect(page.getByTestId("file-viewer-dirty")).toBeVisible();

  await openDesktopThread(page, "t2");
  await openDesktopThread(page, "t1");
  const t1Tab = page.locator(`[data-test="workbench-window-tab"][data-scope-key="${LOCAL}:t1"]`);
  const closeT1 = t1Tab.getByTestId("workbench-window-tab-close");
  const dirtyMark = t1Tab.locator(".window-tab-dirty");
  await expect(dirtyMark).toBeVisible();
  await expect(page.getByTestId("file-viewer-dirty")).toBeVisible();

  await closeT1.focus();
  await closeT1.click();
  await expect(page.getByTestId("confirm-dialog")).toBeVisible();
  await page.getByTestId("confirm-cancel").click();
  await expect(page.getByTestId("confirm-dialog")).toHaveCount(0);
  await expect(t1Tab).toHaveCount(1);
  await expect(dirtyMark).toBeVisible();
  expect(await closeT1.evaluate((element) => element === document.activeElement)).toBe(true);

  // Confirm discards the dirty file, removes the window, and focuses the new active tab.
  await closeT1.click();
  await expect(page.getByTestId("confirm-ok")).toBeVisible();
  await page.getByTestId("confirm-ok").click();
  await expect(t1Tab).toHaveCount(0);
  await expect(page.getByTestId("workbench-window-tab")).toHaveCount(1);
  const t2Tab = page.locator(`[data-test="workbench-window-tab"][data-scope-key="${LOCAL}:t2"]`);
  await expect(t2Tab).toHaveAttribute("data-active", "true");
  await expect.poll(() => page.evaluate(() => {
    const active = document.activeElement as HTMLElement | null;
    return active?.closest('[data-test="workbench-window-tab"]')?.getAttribute("data-scope-key") ?? null;
  })).toBe(`${LOCAL}:t2`);
  await expect(page.locator(".workbench-pane")).toHaveCount(1);
  await expect(page.getByTestId("workbench-pane-0")).toContainText("Review the diff");
});

test("switching windows preserves each conversation's transcript scroll position", async ({ page, hub }) => {
  test.skip(isMobile(), "desktop window switch");
  await boot(page);
  await openDesktopThread(page, "t1");
  for (let index = 1; index <= 30; index++) {
    hub.emitThread("t1", "message", { text: `Window scroll sample ${index}`, role: "assistant" });
  }
  const timeline = page.getByTestId("thread-timeline");
  await expect(timeline.getByText("Window scroll sample 30", { exact: true })).toBeAttached();
  await timeline.evaluate((element) => { element.scrollTop = 300; });
  await expect.poll(() => timeline.evaluate((element) => element.scrollTop)).toBeGreaterThan(100);
  const savedTop = await timeline.evaluate((element) => element.scrollTop);

  await openDesktopThread(page, "t2");
  await page.locator(`[data-test="workbench-window-tab"][data-scope-key="${LOCAL}:t1"] .window-tab-main`).click();
  await expect(page.locator(`[data-test="workbench-window-tab"][data-scope-key="${LOCAL}:t1"]`)).toHaveAttribute("data-active", "true");
  await expect.poll(() => page.getByTestId("thread-timeline").evaluate((element, target) => Math.abs(element.scrollTop - (target as number)), savedTop)).toBeLessThan(5);
});

test("failed terminal conditional close keeps the window, shows retry feedback, and releases on retry", async ({ page, hub }) => {
  test.skip(isMobile(), "desktop terminal close flow");
  hub.setTerminalSessions([{
    id: "term-1",
    sessionId: "term-1",
    terminalId: "term-1",
    cwd: "/repo",
    alive: true,
    viewerCount: 0,
    bufferBytes: 0,
    threadId: "t1",
  }]);
  await boot(page);
  await openDesktopThread(page, "t1");
  await page.getByTestId("workbench-tool-terminal").click();
  await expect(page.getByTestId("thread-terminal")).toBeVisible();
  await expect(page.getByTestId("thread-terminal-status")).toHaveCount(0, { timeout: 20_000 });
  expect(calls(hub, "plugin.terminal.attach").length).toBeGreaterThanOrEqual(1);

  hub.failNextTerminalClose("PTY busy");
  const t1Close = page.locator(`[data-test="workbench-window-tab"][data-scope-key="${LOCAL}:t1"] [data-test="workbench-window-tab-close"]`);
  await t1Close.focus();
  await t1Close.click();
  const toast = page.getByTestId("global-toast").first();
  await expect(toast).toBeVisible();
  await expect(toast).toContainText("PTY busy");
  await expect(page.locator(`[data-test="workbench-window-tab"][data-scope-key="${LOCAL}:t1"]`)).toHaveCount(1);
  expect(calls(hub, "terminal.close")).toHaveLength(0);
  const firstCloseCalls = calls(hub, "plugin.terminal.closeIfUnwatched").length;
  expect(firstCloseCalls).toBe(1);

  await toast.getByTestId("global-toast-action").click();
  await expect.poll(() => calls(hub, "plugin.terminal.closeIfUnwatched").length).toBe(firstCloseCalls + 1);
  expect(calls(hub, "terminal.close")).toHaveLength(0);

  // The failed window remained; a subsequent close succeeds now that the server released it.
  await t1Close.click();
  await expect(page.getByTestId("workbench-window-tab")).toHaveCount(0);
  await expect(page.locator(".workbench-pane")).toHaveCount(0);
});

test("mobile keeps MobileSessionBar and never mounts the desktop window strip", async ({ page }) => {
  test.skip(!isMobile(), "mobile surface");
  await boot(page);
  await expect(page.getByTestId("workbench-window-tabs")).toHaveCount(0);
  await expect(page.getByTestId("mobile-session-bar")).toBeVisible();
  const sidebar = page.getByTestId("workbench-sidebar-host");
  if (!((await sidebar.getAttribute("class")) ?? "").includes("is-open")) {
    await openMobileActions(page);
    await page.getByTestId("workbench-sidebar-toggle").click();
    await expect(sidebar).toHaveClass(/is-open/);
  }
  await page.getByTestId("thread-row-t1").locator(".thread-row-main").click();
  await expect(page.getByTestId("thread-title")).toHaveText("Ship the release");
  await expect(page.getByTestId("workbench-window-tabs")).toHaveCount(0);
  await expect(page.getByTestId("mobile-session-bar")).toBeVisible();
  await expect(page.getByTestId("mobile-session-title")).toContainText("Ship the release");
});

test("window strip stays within the toolbar at a narrow desktop width in dark and reduced-motion modes", async ({ page }) => {
  test.skip(isMobile(), "desktop narrow chrome");
  await page.setViewportSize({ width: 1024, height: 720 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await boot(page);
  await openDesktopThread(page, "t1");
  await openDesktopThread(page, "t2");
  await page.evaluate(() => document.documentElement.classList.add("dark"));
  const metrics = await page.evaluate(() => {
    const toolbar = document.querySelector(".workbench-toolbar") as HTMLElement | null;
    const strip = document.querySelector('[data-test="workbench-window-tabs"]') as HTMLElement | null;
    return {
      toolbarOverflow: toolbar ? toolbar.scrollWidth - toolbar.clientWidth : -1,
      stripHeight: strip?.getBoundingClientRect().height ?? 0,
      stripOverflow: strip ? strip.scrollWidth - strip.clientWidth : -1,
      documentOverflow: document.documentElement.scrollWidth - window.innerWidth,
      tabCount: document.querySelectorAll('[data-test="workbench-window-tab"]').length,
    };
  });
  expect(metrics.tabCount).toBe(2);
  expect(metrics.toolbarOverflow).toBeLessThanOrEqual(1);
  expect(metrics.documentOverflow).toBeLessThanOrEqual(1);
  expect(metrics.stripHeight).toBeLessThanOrEqual(45);
  expect(metrics.stripOverflow).toBeLessThanOrEqual(1);
});
