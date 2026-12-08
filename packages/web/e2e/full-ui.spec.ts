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

async function openThread(page: Page): Promise<void> {
  await showSidebar(page);
  await page.getByTestId("thread-row-t1").locator(".thread-row-main").click();
  await expect(page.getByTestId("thread-title")).toHaveText("Ship the release");
}

test("keeps focus off the accent halo for search and composer fields", async ({ page }) => {
  await boot(page);
  await openThread(page);

  await openMobileActions(page);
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

test("runs a plugin command and replaces/restores the inbox surface", async ({ page, hub }) => {
  hub.enablePlugin("full-ui");
  await boot(page);
  await openThread(page);

  await openMobileActions(page);
  await page.getByTestId("workbench-command-open").click();
  await expect(page.getByTestId("command-palette")).toBeVisible();
  await page.getByTestId("command-palette-input").fill("deploy");
  const command = page.locator('[data-plugin-command="full-ui:ship"]');
  await expect(command).toBeVisible();
  await expect(command).toContainText("Ctrl+Enter");
  await command.click();
  await expect(page.getByText("Plugin command ran")).toBeVisible();
  await expect(page.getByTestId("command-palette")).toHaveCount(0);

  await openMobileActions(page);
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
