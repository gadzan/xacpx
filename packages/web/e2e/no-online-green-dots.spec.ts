import { test, expect, openMobileActions, type MockHub } from "./fixtures";
import type { Page } from "@playwright/test";

/** The product rule this file protects: a healthy connection is silent. Green round
 *  dots used to say "you are online"; they are gone everywhere, and only trouble
 *  (offline, reconnecting, failure, running) is allowed to draw attention. */

function isMobile(): boolean {
  return test.info().project.name.includes("mobile");
}

async function boot(page: Page): Promise<void> {
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await expect(page.getByTestId("workbench-shell")).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId("thread-row-t1")).toBeAttached();
}

/** Finds visible round elements painted in a green hue: the old "online" dot shape.
 *  Tool checks, diff bars and run text are neither round nor tiny, so they stay out. */
async function greenDots(page: Page) {
  return page.evaluate(() => {
    const greens: Array<{ className: string; testId: string | null; background: string; size: number[] }> = [];
    for (const element of Array.from(document.querySelectorAll("*"))) {
      const rect = element.getBoundingClientRect();
      if (!rect.width || !rect.height) continue;
      if (rect.width > 14 || rect.height > 14) continue;
      // The conversation list keeps its per-row instance marker on a separate branch
      // (ThreadSidebarRow.vue); this file guards every other surface.
      if (element.classList.contains("thread-instance-dot")) continue;
      const style = getComputedStyle(element);
      const radius = parseFloat(style.borderTopLeftRadius) || 0;
      if (radius < Math.min(rect.width, rect.height) / 2 - 0.5) continue;
      const match = style.backgroundColor.match(/rgba?\(([^)]+)\)/);
      if (!match) continue;
      const parts = match[1]!.split(",").map((value) => parseFloat(value));
      const [r, g, b] = [parts[0]!, parts[1]!, parts[2]!];
      const alpha = parts[3] ?? 1;
      if (alpha === 0) continue;
      const max = Math.max(r, g, b);
      const min = Math.min(r, g, b);
      if (max === 0 || (max - min) / max < 0.25) continue;
      if (g !== max || r > g * 0.85) continue;
      greens.push({
        className: typeof element.className === "string" ? element.className : "",
        testId: element.getAttribute("data-test"),
        background: style.backgroundColor,
        size: [Math.round(rect.width), Math.round(rect.height)],
      });
    }
    return greens;
  });
}

/** Opens the machine dialog from wherever this width keeps its entry point: the more
 *  menu on desktop, the sheet behind the mobile bar at phone widths. */
async function openManageDialog(page: Page): Promise<void> {
  const more = page.getByTestId("workbench-more-toggle");
  if (isMobile()) {
    await openMobileActions(page);
  } else if (await more.isVisible().catch(() => false)) {
    await more.click();
    await expect(page.getByTestId("workbench-more-menu")).toBeVisible();
  } else {
    await page.getByTestId("mobile-more").click();
  }
  await page.getByTestId("workbench-manage-instance").click();
  await expect(page.getByTestId("manage-instance-dialog")).toBeVisible();
}

function trackErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on("console", (message) => {
    if (message.type() !== "error") return;
    // The mock host serves no favicon or web manifest; those 404s are not page errors.
    if (message.text().includes("Failed to load resource")) return;
    errors.push(message.text());
  });
  page.on("pageerror", (error) => errors.push(error.message));
  return errors;
}

function hasCall(hub: MockHub, name: string): boolean {
  return hub.calls.some((call) => call.name === name);
}

test("a healthy connection stays silent and never paints a green online dot", async ({ page, hub }) => {
  const errors = trackErrors(page);
  await boot(page);

  // Top bar: the badge is reserved for trouble. Mobile home keeps the same rule.
  await expect(page.getByTestId("connection-badge")).toHaveCount(0);
  await expect(page.getByTestId("mobile-connection-strip")).toHaveCount(0);
  await expect(page.locator(".connection-dot")).toHaveCount(0);
  if (isMobile()) {
    await expect(page.getByTestId("mobile-home-brand")).toBeVisible();
    await expect(page.getByTestId("mobile-home-brand").locator(".connection-badge")).toHaveCount(0);
  }

  expect(await greenDots(page)).toEqual([]);

  // The machine dialog used to lead with a green "Online" pill.
  await openManageDialog(page);
  expect(hasCall(hub, "remote.instances.list")).toBe(true);
  await expect(page.getByTestId("manage-instance-status")).toHaveCount(0);
  await expect(page.locator(".manage-status-dot")).toHaveCount(0);
  expect(await greenDots(page)).toEqual([]);
  await page.getByTestId("manage-instance-close").click();
  await expect(page.getByTestId("manage-instance-dialog")).toHaveCount(0);

  expect(errors).toEqual([]);
});

test("speaks up the moment the connection breaks, and goes quiet again", async ({ page, context }) => {
  await boot(page);
  await context.setOffline(true);

  await expect(page.getByTestId("connection-badge")).toBeVisible();
  await expect(page.getByTestId("connection-badge")).toContainText("Offline");
  await expect(page.getByTestId("connection-badge")).not.toHaveClass(/is-online/);

  await context.setOffline(false);
  await expect(page.getByTestId("connection-badge")).toHaveCount(0);
  await expect(page.getByTestId("mobile-connection-strip")).toHaveCount(0);
  expect(await greenDots(page)).toEqual([]);
});

test("holds at 320px with reduced motion: no green dot, no overflow", async ({ page }) => {
  const errors = trackErrors(page);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.setViewportSize({ width: 320, height: 844 });
  await boot(page);

  await expect(page.getByTestId("connection-badge")).toHaveCount(0);
  await expect(page.getByTestId("mobile-connection-strip")).toHaveCount(0);
  expect(await greenDots(page)).toEqual([]);

  const overflow = await page.evaluate(() => ({
    document: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    body: document.body.scrollWidth - document.body.clientWidth,
  }));
  expect(overflow.document).toBeLessThanOrEqual(0);
  expect(overflow.body).toBeLessThanOrEqual(0);

  // The sheet that lists machines keeps the same silence at 320px.
  await openManageDialog(page);
  await expect(page.getByTestId("manage-instance-status")).toHaveCount(0);
  expect(await greenDots(page)).toEqual([]);
  const sheetOverflow = await page.evaluate(() => {
    const panel = document.querySelector<HTMLElement>('[data-test="manage-instance-dialog"]');
    return panel ? panel.scrollWidth - panel.clientWidth : 0;
  });
  expect(sheetOverflow).toBeLessThanOrEqual(1);
  expect(errors).toEqual([]);
});