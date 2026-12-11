import { test, expect } from "./fixtures";
import type { Page } from "@playwright/test";

function isMobile(): boolean {
  return test.info().project.name.includes("mobile");
}

async function boot(page: Page): Promise<void> {
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await expect(page.getByTestId("workbench-shell")).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId("thread-row-t1")).toBeAttached();
}

async function openThread(page: Page, id: string): Promise<void> {
  await page.getByTestId(`thread-row-${id}`).locator(".thread-row-main").click();
  await expect(page.getByTestId("thread-title")).toHaveText("Ship the release");
}

/** Geometry of the panels and the toolbar's New button. */
function geometry(page: Page) {
  return page.evaluate(() => {
    const shell = document.querySelector('[data-test="workbench-shell"]') as HTMLElement;
    const notice = document.querySelector('[data-test="remote-control-notice"]') as HTMLElement | null;
    const box = (test: string) => {
      const el = document.querySelector(`[data-test="${test}"]`) as HTMLElement | null;
      return el ? el.getBoundingClientRect() : null;
    };
    const files = box("workbench-files");
    const plugins = box("workbench-plugins");
    const newBtn = box("workbench-new");
    return {
      heightVar: shell.style.getPropertyValue("--remote-control-notice-height"),
      notice: notice ? notice.getBoundingClientRect().height : 0,
      filesTop: files?.y ?? -1,
      pluginsTop: plugins?.y ?? -1,
      newBottom: newBtn?.bottom ?? -1,
    };
  });
}

test("docks the side panels below the notice while a lease is held at 1280px", async ({ page }) => {
  test.skip(isMobile(), "desktop topbar");
  await page.setViewportSize({ width: 1280, height: 900 });
  await boot(page);
  await openThread(page, "t1");
  await page.getByTestId("workbench-files-toggle").click();
  await expect(page.getByTestId("workbench-files")).toBeVisible();
  await page.getByTestId("workbench-more-toggle").click();
  await page.getByTestId("workbench-plugins-toggle").click();
  await expect(page.getByTestId("workbench-plugins")).toBeVisible();
  await page.waitForTimeout(300);

  const idle = await geometry(page);
  expect(idle.filesTop).toBeGreaterThanOrEqual(idle.newBottom - 1);
  expect(idle.pluginsTop).toBeGreaterThanOrEqual(idle.newBottom - 1);

  const acquired = await page.evaluate(async () => {
    const response = await fetch("/api/rpc", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "plugin.remote_ctrl.lease.acquire", input: { instanceId: "local", holderId: "web-e2e" } }),
    });
    return response.json();
  });
  expect(acquired.ok).toBe(true);

  await expect(page.getByTestId("remote-control-notice")).toBeVisible();
  await page.waitForTimeout(700);

  const held = await geometry(page);
  expect(held.heightVar).not.toBe("");
  expect(held.filesTop).toBeGreaterThanOrEqual(held.newBottom - 1);
  expect(held.pluginsTop).toBeGreaterThanOrEqual(held.newBottom - 1);
  expect(held.filesTop - idle.filesTop).toBeCloseTo(Math.round(held.notice), 0);

  await page.getByTestId("remote-control-notice-disconnect").click();
  await page.waitForTimeout(500);
  const released = await geometry(page);
  expect(released.heightVar).toBe("");
  expect(released.filesTop).toBeCloseTo(idle.filesTop, 0);
});
