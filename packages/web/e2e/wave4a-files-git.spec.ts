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

async function openThread(page: Page): Promise<void> {
  if (isMobile()) {
    const sidebar = page.getByTestId("workbench-sidebar-host");
    if (!((await sidebar.getAttribute("class")) ?? "").includes("is-open")) {
      await openMobileActions(page);
      await page.getByTestId("workbench-sidebar-toggle").click();
    }
  }
  await page.getByTestId("thread-row-t1").locator(".thread-row-main").click();
}

test("browses the workspace, edits a file, and reads Git changes", async ({ page, hub }) => {
  test.skip(isMobile(), "the desktop rail stays open beside the file viewer");
  await boot(page);
  await openThread(page);
  await openMobileActions(page);
  await page.getByTestId("workbench-files-toggle").click();
  await expect(page.getByTestId("files-panel")).toBeVisible();
  await expect(page.getByTestId("tree-row").filter({ hasText: "README.md" })).toBeVisible();
  expect(hub.calls.some((call) => call.name === "plugin.files.tree")).toBe(true);

  await page.getByTestId("tree-node-src").getByTestId("tree-row").click();
  await expect(page.getByTestId("tree-node-src/index.ts")).toBeVisible();

  await page.getByTestId("tree-row").filter({ hasText: "README.md" }).click();
  await expect(page.getByTestId("file-viewer")).toBeVisible();
  await expect(page.getByTestId("center-tab-file")).toHaveClass(/active/);
  await expect(page.getByTestId("code-editor").locator(".cm-content")).toContainText("Local-first workbench.");

  await page.getByTestId("file-viewer-edit").click();
  await page.getByTestId("code-editor").locator(".cm-content").click();
  await page.keyboard.press(process.platform === "darwin" ? "Meta+ArrowDown" : "Control+End");
  await page.keyboard.type(" Edited.");
  await expect(page.getByTestId("file-viewer-dirty")).toBeVisible();
  await page.getByTestId("file-viewer-save").click();
  await expect(page.getByTestId("file-viewer-dirty")).toBeHidden();
  expect(hub.calls.find((call) => call.name === "files.write")?.input).toMatchObject({
    path: "/repo/xacpx/README.md",
    expectedRevision: 2,
  });

  await page.getByTestId("changes-tab").click();
  await expect(page.getByTestId("git-changes-panel")).toBeVisible();
  await expect(page.getByTestId("git-branch")).toHaveValue("main");
  await expect(page.getByTestId("git-file").filter({ hasText: "README.md" })).toBeVisible();
  await page.getByTestId("git-file").filter({ hasText: "README.md" }).click();
  await expect(page.getByTestId("file-viewer-diff")).toBeVisible();
  await expect(page.getByTestId("center-tab-diff")).toHaveClass(/active/);
  await expect(page.getByTestId("file-viewer-diff")).toContainText("Local-first workbench.");

  await page.getByTestId("center-tab-chat").locator(".center-tab-main").click();
  await expect(page.getByTestId("workbench-pane-0")).toBeVisible();
  await expect(page.locator('[data-test="center-tab-file"]')).toHaveCount(1);
  await expect(page.locator('[data-test="center-tab-diff"]')).toHaveCount(1);
});
