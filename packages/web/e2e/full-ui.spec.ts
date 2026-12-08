import { test, expect, openMobileActions } from "./fixtures";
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
  await openMobileActions(page);
  await page.getByTestId("workbench-sidebar-toggle").click();
  await expect(sidebar).toHaveClass(/is-open/);
}

async function revealThread(page: Page, threadId: string): Promise<void> {
  await showSidebar(page);
  const row = page.getByTestId(`thread-row-${threadId}`);
  if (!(await row.isVisible().catch(() => false))) {
    await page.getByTestId("sidebar-tab-bots").click();
  }
  await expect(row).toBeVisible();
}

async function openThread(page: Page, threadId = "t1", title = "Ship the release"): Promise<void> {
  await revealThread(page, threadId);
  await page.getByTestId(`thread-row-${threadId}`).locator(".thread-row-main").click();
  await expect(page.getByTestId("thread-title")).toHaveText(title);
}

test("keeps focus off the accent halo for search and composer fields", async ({ page }) => {
  await boot(page);
  await openThread(page);

  await page.getByTestId("workbench-command-open").click();
  const palette = page.getByTestId("command-palette-input");
  await expect(palette).toBeVisible();
  await palette.focus();
  expect(await palette.getAttribute("data-ring")).toBe("container");
  expect(await palette.evaluate((element) => {
    const style = getComputedStyle(element);
    return { boxShadow: style.boxShadow, outlineStyle: style.outlineStyle };
  })).toEqual({ boxShadow: "none", outlineStyle: "none" });
  await page.keyboard.press("Escape");

  const composer = page.getByTestId("thread-composer-text");
  await composer.focus();
  expect(await composer.getAttribute("data-ring")).toBe("container");
  expect(await composer.evaluate((element) => {
    const style = getComputedStyle(element);
    return { boxShadow: style.boxShadow, outlineStyle: style.outlineStyle };
  })).toEqual({ boxShadow: "none", outlineStyle: "none" });
});

test("keeps the dense mobile composer and picker inside 390 and 320 px", async ({ page, hub }) => {
  test.skip(!isMobile(), "mobile layout");
  hub.enablePlugin("full-ui");

  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 844 });
    await boot(page);
    await openThread(page, "t2", "Review the diff");

    const restingMetrics = await page.getByTestId("composer-surface").evaluate((element) => {
      const style = getComputedStyle(element);
      return {
        height: element.getBoundingClientRect().height,
        radius: style.borderTopLeftRadius,
        clientWidth: element.clientWidth,
        scrollWidth: element.scrollWidth,
      };
    });
    expect(restingMetrics.height).toBeGreaterThanOrEqual(52);
    expect(restingMetrics.height).toBeLessThanOrEqual(56);
    expect(restingMetrics.radius).toBe("30px");
    expect(restingMetrics.scrollWidth).toBeLessThanOrEqual(restingMetrics.clientWidth + 1);

    hub.emitThread("t2", "message", {
      text: "Earlier image",
      role: "assistant",
      attachments: [{ id: "att-e2e", filename: "photo.png", mimeType: "image/png", size: 5, kind: "image" }],
    });
    hub.emitThread("t2", "trace", { stream: { type: "prompt.usage", contextTokens: 58_000, contextWindow: 128_000 } });

    await page.getByTestId("thread-composer-text").fill("Stress the tool row");
    await expect(page.getByTestId("thread-composer-attachments")).toBeVisible();
    await expect(page.getByTestId("thread-usage")).toBeVisible();
    await expect(page.getByTestId("plugin-composer-tool")).toBeVisible();
    await expect(page.getByTestId("thread-switch-trigger")).toBeVisible();

    await page.getByTestId("thread-composer-send").click();
    await expect(page.getByTestId("thread-composer-stop")).toBeVisible();
    await expect(page.getByTestId("thread-composer-stop-all")).toBeVisible();

    const surface = page.getByTestId("composer-surface");
    const surfaceBox = await surface.boundingBox();
    expect(surfaceBox).not.toBeNull();
    expect(surfaceBox!.width).toBeLessThanOrEqual(width);
    const metrics = await surface.evaluate((element) => ({
      clientWidth: element.clientWidth,
      scrollWidth: element.scrollWidth,
      left: element.getBoundingClientRect().left,
      right: element.getBoundingClientRect().right,
      bottom: element.getBoundingClientRect().bottom,
    }));
    expect(metrics.scrollWidth).toBeLessThanOrEqual(metrics.clientWidth + 1);

    const controls = [
      "thread-composer-send",
      "thread-composer-stop",
      "thread-composer-stop-all",
      "thread-composer-attachments",
      "thread-usage",
      "thread-switch-trigger",
      "plugin-composer-tool",
    ];
    for (const testId of controls) {
      const box = await page.getByTestId(testId).boundingBox();
      expect(box, testId).not.toBeNull();
      expect(box!.x, testId).toBeGreaterThanOrEqual(metrics.left - 1);
      expect(box!.x + box!.width, testId).toBeLessThanOrEqual(metrics.right + 1);
      expect(box!.y + box!.height, testId).toBeLessThanOrEqual(metrics.bottom + 1);
    }

    await page.getByTestId("thread-switch-trigger").click();
    await expect(page.getByTestId("thread-switch-sheet")).toBeVisible();
    await expect(surface).not.toHaveClass(/is-mobile-resting/);
    expect(await page.locator(".thread-switch-mobile-search").evaluate((element) => getComputedStyle(element).position)).toBe("sticky");
    expect(await page.locator(".thread-switch-mobile-footer").evaluate((element) => getComputedStyle(element).position)).toBe("sticky");

    const sheetMetrics = await page.getByTestId("thread-switch-sheet").evaluate((element) => ({
      clientWidth: element.clientWidth,
      scrollWidth: element.scrollWidth,
    }));
    expect(sheetMetrics.scrollWidth).toBeLessThanOrEqual(sheetMetrics.clientWidth + 1);

    const body = page.locator(".mobile-sheet-body");
    await body.evaluate((element) => element.scrollTo(0, element.scrollHeight));
    await page.waitForTimeout(50);
    const bodyBox = await body.boundingBox();
    const searchBox = await page.locator(".thread-switch-mobile-search").boundingBox();
    const applyBox = await page.getByTestId("thread-switch-apply").boundingBox();
    expect(bodyBox).not.toBeNull();
    expect(searchBox).not.toBeNull();
    expect(applyBox).not.toBeNull();
    expect(searchBox!.y).toBeGreaterThanOrEqual(bodyBox!.y - 4);
    expect(searchBox!.y).toBeLessThanOrEqual(bodyBox!.y + 80);
    expect(applyBox!.y + applyBox!.height).toBeLessThanOrEqual(bodyBox!.y + bodyBox!.height + 1);

    await page.keyboard.press("Escape");
    await expect(page.getByTestId("thread-switch-sheet")).toHaveCount(0);
    await expect(page.getByTestId("thread-switch-trigger")).toBeFocused();
    await expect(surface).not.toHaveClass(/is-mobile-resting/);
  }
});

test("runs a plugin command and replaces/restores the inbox surface", async ({ page, hub }) => {
  hub.enablePlugin("full-ui");
  await boot(page);
  await openThread(page);

  await page.getByTestId("workbench-command-open").click();
  await expect(page.getByTestId("command-palette")).toBeVisible();
  await page.getByTestId("command-palette-input").fill("deploy");
  const command = page.locator('[data-plugin-command="full-ui:ship"]');
  await expect(command).toBeVisible();
  await expect(command).toContainText("Ctrl+Enter");
  await command.click();
  await expect(page.getByText("Plugin command ran")).toBeVisible();
  await expect(page.getByTestId("command-palette")).toHaveCount(0);

  await page.getByTestId("workbench-inbox-open").click();
  await expect(page.getByTestId("plugin-inbox")).toBeVisible();
  await expect(page.getByTestId("needs-you-inbox")).toHaveCount(0);

  hub.handle("plugins.set", { pluginId: "full-ui", enabled: false });
  hub.emitPluginChanged("full-ui");
  await expect(page.getByTestId("plugin-inbox")).toHaveCount(0);
  await expect(page.getByTestId("needs-you-inbox")).toBeVisible();
});

test("keeps the native command palette when no plugin command is registered", async ({ page, hub }) => {
  await boot(page);
  await page.getByTestId("workbench-command-open").click();
  await expect(page.getByTestId("command-palette-input")).toBeVisible();
  await expect(page.locator("[data-plugin-command]")).toHaveCount(0);
  expect(hub.calls.some((call) => call.name === "threads.list")).toBe(true);
});
