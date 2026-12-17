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

async function openThread(page: Page): Promise<void> {
  if (isMobile()) {
    const sidebar = page.getByTestId("workbench-sidebar-host");
    if (!(await sidebar.getAttribute("class"))?.includes("is-open")) {
      await openMobileActions(page);
      await page.getByTestId("workbench-sidebar-toggle").click();
    }
  }
  await page.getByTestId("thread-row-t1").locator(".thread-row-main").click();
  await expect(page.getByTestId("thread-title")).toHaveText("Ship the release");
}

function emitUsage(hub: MockHub, withBreakdown = true, withCost = false): void {
  hub.emitThread("t1", "trace", {
    stream: {
      type: "prompt.usage",
      used: 58_000,
      size: 128_000,
      ...(withBreakdown
        ? { breakdown: { inputTokens: 32_000, outputTokens: 26_000, totalTokens: 58_000 } }
        : {}),
      ...(withCost ? { cost: { amount: 0.25, currency: "USD" } } : {}),
    },
  });
}

function emitOverUsage(hub: MockHub): void {
  hub.emitThread("t1", "trace", {
    stream: {
      type: "prompt.usage",
      used: 105_000,
      size: 100_000,
      breakdown: { inputTokens: 100_000, outputTokens: 5_000, totalTokens: 105_000 },
    },
  });
}

function usageHost(page: Page) {
  return page.locator(isMobile() ? '[data-test="usage-sheet"]' : ".usage-popover");
}

async function revealUsageTrigger(page: Page): Promise<void> {
  if (!isMobile()) return;
  await page.getByTestId("thread-composer-text").click();
  await expect(page.getByTestId("thread-usage")).toBeVisible();
}

async function openUsage(page: Page): Promise<void> {
  await revealUsageTrigger(page);
  await page.getByTestId("thread-usage").click();
  await expect(usageHost(page)).toBeVisible();
  await expect(page.getByTestId("usage-popover")).toBeVisible();
}

async function closeUsage(page: Page): Promise<void> {
  if (isMobile()) {
    await page.getByTestId("sheet-close").click();
    await expect(usageHost(page)).toHaveCount(0);
  } else {
    await page.keyboard.press("Escape");
    await expect(usageHost(page)).toHaveCount(0);
  }
}

test("shows real context totals, the honest action boundary and keeps the composer draft", async ({ page, hub }) => {
  await boot(page);
  await openThread(page);
  emitUsage(hub);

  const composer = page.getByTestId("thread-composer-text");
  await composer.fill("Leave this draft alone");
  await expect(page.getByTestId("thread-usage")).toBeVisible();
  await openUsage(page);

  await expect(page.getByTestId("usage-percent")).toHaveText("45.3%");
  await expect(page.getByTestId("usage-status")).toHaveText("Healthy");
  await expect(page.getByTestId("usage-status-detail")).toContainText("plenty of room");
  await expect(page.getByTestId("usage-used")).toHaveText("58,000");
  await expect(page.getByTestId("usage-total")).toHaveText("128,000");
  await expect(page.getByTestId("usage-remaining")).toHaveText("70,000");
  await expect(page.getByTestId("usage-inputTokens")).toHaveText("32,000");
  await expect(page.getByTestId("usage-outputTokens")).toHaveText("26,000");
  await expect(page.getByTestId("usage-totalTokens")).toHaveText("58,000");
  await expect(page.getByTestId("usage-source-trace")).toBeVisible();

  await expect(page.getByTestId("usage-actions").locator("button")).toHaveCount(0);
  await expect(page.getByTestId("usage-actions").locator("[disabled]")).toHaveCount(0);
  await expect(page.getByTestId("usage-compact-unavailable")).toContainText("compaction");
  await expect(page.getByTestId("usage-window-unavailable")).toContainText("context-window");

  // Opening the popover never submits the draft or sends a slash command as a prompt.
  expect(hub.calls.some((call) => call.name === "turns.send")).toBe(false);
  expect(hub.calls.some((call) => call.name === "plugin.commands.exec")).toBe(false);

  await closeUsage(page);
  await expect(composer).toHaveValue("Leave this draft alone");
  expect(hub.calls.some((call) => call.name === "turns.send")).toBe(false);
});

test("expresses a real over-limit usage event consistently without unclamping the meter", async ({ page, hub }) => {
  await boot(page);
  await openThread(page);
  emitOverUsage(hub);

  await expect(page.getByTestId("thread-usage-percent")).toHaveText("105%");
  await revealUsageTrigger(page);
  await openUsage(page);

  await expect(page.getByTestId("usage-percent")).toHaveText("105%");
  await expect(page.getByTestId("usage-status")).toHaveText("Over limit");
  await expect(page.getByTestId("usage-status-detail")).toContainText("exceeded the context window limit");
  await expect(page.getByTestId("usage-remaining-label")).toHaveText("Over");
  await expect(page.getByTestId("usage-remaining")).toHaveText("5,000");
  await expect(page.getByTestId("usage-remaining")).toHaveAttribute("data-over", "true");
  const meter = page.getByTestId("usage-meter");
  await expect(meter).toHaveAttribute("aria-valuenow", "100");
  await expect(meter).toHaveAttribute("aria-valuetext", "105% · Over limit");
  await expect(page.locator(".usage-popover-meter-fill")).toHaveAttribute("style", /scaleX\(1\)/);

  await closeUsage(page);
});

test("fits its stats and explicit missing-breakdown note at narrow widths", async ({ page, hub }) => {
  const widths = isMobile() ? [390, 320] : [1024];
  for (const width of widths) {
    await page.setViewportSize({ width, height: 760 });
    await boot(page);
    await openThread(page);
    emitUsage(hub, false);
    await revealUsageTrigger(page);
    await openUsage(page);

    await expect(page.getByTestId("usage-breakdown-note")).toContainText("No token breakdown was reported");
    await expect(page.getByTestId("usage-inputTokens")).toHaveCount(0);

    const host = usageHost(page);
    await page.waitForTimeout(320);
    const metrics = await host.evaluate((element) => {
      const rect = element.getBoundingClientRect();
      return {
        left: rect.left,
        right: rect.right,
        top: rect.top,
        bottom: rect.bottom,
        clientWidth: element.clientWidth,
        scrollWidth: element.scrollWidth,
      };
    });
    expect(metrics.left).toBeGreaterThanOrEqual(-1);
    expect(metrics.right).toBeLessThanOrEqual(width + 1);
    expect(metrics.top).toBeGreaterThanOrEqual(-1);
    expect(metrics.bottom).toBeLessThanOrEqual(760 + 1);
    expect(metrics.scrollWidth).toBeLessThanOrEqual(metrics.clientWidth + 1);

    const body = page.getByTestId("usage-popover");
    const bodyMetrics = await body.evaluate((element) => ({
      clientWidth: element.clientWidth,
      scrollWidth: element.scrollWidth,
    }));
    expect(bodyMetrics.scrollWidth).toBeLessThanOrEqual(bodyMetrics.clientWidth + 1);

    const actions = await page.getByTestId("usage-actions").evaluate((element) => ({
      clientWidth: element.clientWidth,
      scrollWidth: element.scrollWidth,
    }));
    expect(actions.scrollWidth).toBeLessThanOrEqual(actions.clientWidth + 1);

    await closeUsage(page);
  }
});

test("adapts to light and dark surfaces", async ({ page, hub }) => {
  test.skip(isMobile(), "desktop popover themes");
  for (const scheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    await boot(page);
    await openThread(page);
    emitUsage(hub);
    await openUsage(page);

    await expect.poll(() => page.evaluate(() => document.documentElement.classList.contains("dark")))
      .toBe(scheme === "dark");
    const colors = await page.locator(".usage-popover").evaluate((element) => {
      const style = getComputedStyle(element);
      const summary = element.querySelector<HTMLElement>(".usage-summary")!;
      const summaryStyle = getComputedStyle(summary);
      return {
        background: style.backgroundColor,
        color: style.color,
        summaryBackground: summaryStyle.backgroundColor,
      };
    });
    if (scheme === "light") {
      expect(colors.background).toBe("rgb(255, 255, 255)");
      expect(colors.color).toBe("rgb(29, 29, 31)");
    } else {
      expect(colors.background).toBe("rgb(31, 33, 38)");
      expect(colors.color).toBe("rgb(245, 245, 247)");
    }
    await closeUsage(page);
    await page.emulateMedia({ colorScheme: "light" });
  }
});

test("dismisses on Escape or outside press, returns focus to the trigger and honors reduced motion", async ({ page, hub }) => {
  test.skip(isMobile(), "desktop focus and reduced-motion path");
  await boot(page);
  await openThread(page);
  emitUsage(hub);
  const trigger = page.getByTestId("thread-usage");
  await expect(trigger).toBeVisible();

  await trigger.click();
  await expect(page.locator(".usage-popover")).toBeVisible();
  await expect.poll(() => page.evaluate(() => document.activeElement?.getAttribute("role")))
    .toBe("dialog");
  await page.keyboard.press("Escape");
  await expect(page.locator(".usage-popover")).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => document.activeElement?.getAttribute("data-test")))
    .toBe("thread-usage");

  await trigger.click();
  await expect(page.locator(".usage-popover")).toBeVisible();
  await page.getByTestId("thread-timeline").click({ position: { x: 24, y: 24 } });
  await expect(page.locator(".usage-popover")).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => document.activeElement?.getAttribute("data-test")))
    .toBe("thread-usage");

  await page.emulateMedia({ reducedMotion: "reduce" });
  await trigger.click();
  const popover = page.locator(".usage-popover");
  await expect(popover).toBeVisible();
  expect(await popover.evaluate((element) => getComputedStyle(element).animationName)).toBe("none");
  expect(await page.locator(".usage-popover-meter-fill").evaluate((element) => getComputedStyle(element).transitionDuration))
    .toBe("0s");
  await page.keyboard.press("Escape");
  await expect(popover).toHaveCount(0);
});

test("closes the desktop non-modal popover when Tab moves focus out", async ({ page, hub }) => {
  test.skip(isMobile(), "desktop non-modal keyboard path");
  await boot(page);
  await openThread(page);
  emitUsage(hub);
  await openUsage(page);
  const popover = page.locator(".usage-popover");
  await expect.poll(() => page.evaluate(() => document.activeElement?.getAttribute("role")))
    .toBe("dialog");
  await page.keyboard.press("Tab");
  await expect(popover).toHaveCount(0);
  expect(await page.evaluate(() => document.activeElement?.closest(".usage-popover") === null)).toBe(true);
});

test("at 320x568 keyboard can enter the sheet, scroll to the bottom and Escape returns focus", async ({ page, hub }) => {
  test.skip(!isMobile(), "mobile keyboard sheet");
  await page.setViewportSize({ width: 320, height: 568 });
  await boot(page);
  await openThread(page);
  emitUsage(hub, true, true);
  const trigger = page.getByTestId("thread-usage");
  await page.getByTestId("thread-composer-text").click();
  await trigger.focus();
  await page.keyboard.press("Enter");

  const sheet = page.getByTestId("usage-sheet");
  await expect(sheet).toBeVisible();
  await expect.poll(() => page.evaluate(() =>
    document.activeElement?.hasAttribute("data-sheet-initial-focus") === true)).toBe(true);
  const body = sheet.locator(".mobile-sheet-body");
  await expect.poll(() => body.evaluate((element) => element.scrollHeight > element.clientHeight)).toBe(true);

  await page.keyboard.press("End");
  await expect.poll(() => body.evaluate((element) =>
    element.scrollTop + element.clientHeight >= element.scrollHeight - 1)).toBe(true);
  await expect(page.getByTestId("usage-window-unavailable")).toBeInViewport();

  await page.keyboard.press("Escape");
  await expect(sheet).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => document.activeElement?.getAttribute("data-test")))
    .toBe("thread-usage");
});

test("mobile sheet returns focus to the composer usage trigger after closing", async ({ page, hub }) => {
  test.skip(!isMobile(), "mobile sheet focus");
  await page.setViewportSize({ width: 390, height: 844 });
  await boot(page);
  await openThread(page);
  emitUsage(hub);
  const trigger = page.getByTestId("thread-usage");
  await revealUsageTrigger(page);
  await trigger.click();
  await expect(page.getByTestId("usage-sheet")).toBeVisible();
  await page.getByTestId("sheet-close").click();
  await expect(page.getByTestId("usage-sheet")).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => document.activeElement?.getAttribute("data-test")))
    .toBe("thread-usage");
});
