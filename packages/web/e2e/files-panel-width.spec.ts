import { test, expect, openMobileActions } from "./fixtures";
import type { Page } from "@playwright/test";

const LONG_FILE = "supercalifragilisticexpialidocious-and-more-very-long-component-file-name-for-truncation-check.component.spec.ts";

function isMobile(): boolean {
  return test.info().project.name.includes("mobile");
}

async function boot(page: Page): Promise<void> {
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await expect(page.getByTestId("workbench-shell")).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId("thread-row-t1")).toBeAttached();
}

async function bootFresh(page: Page, width: number, height: number): Promise<void> {
  await page.setViewportSize({ width, height });
  // Leave the app document first so in-flight panel writes cannot repopulate
  // storage after the clear and before the next app boot.
  await page.goto("/api/config", { waitUntil: "domcontentloaded" });
  await page.evaluate(() => localStorage.clear());
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await expect(page.getByTestId("workbench-shell")).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId("thread-row-t1")).toBeAttached();
}

async function openDesktopThread(page: Page): Promise<void> {
  await page.getByTestId("thread-row-t1").locator(".thread-row-main").click();
  await expect(page.getByTestId("thread-title")).toHaveText("Ship the release");
}

async function openMobileThread(page: Page): Promise<void> {
  const sidebar = page.getByTestId("workbench-sidebar-host");
  if (!((await sidebar.getAttribute("class")) ?? "").includes("is-open")) {
    await openMobileActions(page);
    await page.getByTestId("workbench-sidebar-toggle").click();
  }
  await expect(sidebar).toHaveClass(/is-open/);
  await page.getByTestId("thread-row-t1").locator(".thread-row-main").click();
  await expect(page.getByTestId("thread-title")).toHaveText("Ship the release");
}

async function installLongTree(page: Page): Promise<void> {
  await page.route("**/api/rpc", async (route) => {
    const body = JSON.parse(route.request().postData() ?? "{}") as { name?: string; input?: { path?: string } };
    if (body.name === "plugin.files.tree" && !body.input?.path) {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          ok: true,
          data: {
            workspaceId: "xacpx",
            root: "/repo/xacpx",
            path: "",
            depth: 1,
            entries: [
              { name: "src", relativePath: "src", isDir: true, size: 0, mtime: "2026-12-04T00:00:00.000Z", mtimeMs: 1, isBinary: false },
              { name: "README.md", relativePath: "README.md", isDir: false, size: 12, mtime: "2026-12-04T00:00:00.000Z", mtimeMs: 2, isBinary: false },
              { name: LONG_FILE, relativePath: LONG_FILE, isDir: false, size: 123456789, mtime: "2026-12-04T00:00:00.000Z", mtimeMs: 3, isBinary: false },
            ],
            skipped: [],
            truncated: false,
          },
        }),
      });
      return;
    }
    await route.fallback();
  });
}

type Box = { left: number; right: number; width: number; top: number; bottom: number };
type PanelGeometry = {
  container: Box | null;
  panel: Box | null;
  pane: Box | null;
  panelScroll: { width: number; client: number } | null;
  documentOverflow: number;
};

function readPanel(page: Page): Promise<PanelGeometry> {
  return page.evaluate(() => {
    const container = document.querySelector('[data-test="workbench-files"]') as HTMLElement | null;
    const panel = container?.querySelector('[data-test="files-panel"]') as HTMLElement | null;
    const pane = container?.closest('[data-test="right-sidebar-pane"]') as HTMLElement | null;
    const box = (element: HTMLElement | null) => {
      if (!element) return null;
      const rect = element.getBoundingClientRect();
      return { left: rect.left, right: rect.right, width: rect.width, top: rect.top, bottom: rect.bottom };
    };
    return {
      container: box(container),
      panel: box(panel),
      pane: box(pane),
      panelScroll: panel ? { width: panel.scrollWidth, client: panel.clientWidth } : null,
      documentOverflow: document.documentElement.scrollWidth - window.innerWidth,
    };
  });
}

function expectFullWidth(geometry: PanelGeometry, label: string): void {
  expect(geometry.container, `${label}: container`).not.toBeNull();
  expect(geometry.panel, `${label}: files panel`).not.toBeNull();
  expect(Math.abs(geometry.panel!.left - geometry.container!.left), `${label}: left edge`).toBeLessThanOrEqual(1);
  expect(Math.abs(geometry.panel!.right - geometry.container!.right), `${label}: right edge`).toBeLessThanOrEqual(1);
  expect(Math.abs(geometry.panel!.width - geometry.container!.width), `${label}: width`).toBeLessThanOrEqual(1);
  expect(geometry.container!.width, `${label}: usable width`).toBeGreaterThan(200);
  if (geometry.pane) {
    expect(Math.abs(geometry.container!.width - geometry.pane.width), `${label}: pane width`).toBeLessThanOrEqual(1);
  }
  expect(geometry.panelScroll!.width, `${label}: horizontal overflow`).toBeLessThanOrEqual(geometry.panelScroll!.client + 1);
  expect(geometry.documentOverflow, `${label}: page overflow`).toBeLessThanOrEqual(1);
}

async function expectGitPanelFullWidth(page: Page, label: string): Promise<void> {
  const sizes = await page.evaluate(() => {
    const container = document.querySelector('[data-test="workbench-files"]') as HTMLElement | null;
    const files = container?.querySelector('[data-test="files-panel"]') as HTMLElement | null;
    const git = container?.querySelector('[data-test="git-changes-panel"]') as HTMLElement | null;
    const width = (element: HTMLElement | null) => element?.getBoundingClientRect().width ?? 0;
    return {
      container: width(container),
      files: width(files),
      git: width(git),
      gitScroll: git ? { width: git.scrollWidth, client: git.clientWidth } : null,
      gitRight: git?.getBoundingClientRect().right ?? 0,
      containerRight: container?.getBoundingClientRect().right ?? 0,
    };
  });
  expect(sizes.git, `${label}: git panel width`).toBeGreaterThan(200);
  expect(Math.abs(sizes.git - sizes.files), `${label}: git panel vs files panel`).toBeLessThanOrEqual(1);
  expect(Math.abs(sizes.git - sizes.container), `${label}: git panel vs container`).toBeLessThanOrEqual(1);
  expect(Math.abs(sizes.gitRight - sizes.containerRight), `${label}: git right edge`).toBeLessThanOrEqual(1);
  expect(sizes.gitScroll!.width, `${label}: git horizontal overflow`).toBeLessThanOrEqual(sizes.gitScroll!.client + 1);
}

test("files panel fills the right sidebar at default, resized, maximized and narrow desktop widths", async ({ page }) => {
  test.skip(isMobile(), "desktop right sidebar");
  await installLongTree(page);

  for (const width of [1440, 1280, 1024]) {
    await bootFresh(page, width, 900);
    await openDesktopThread(page);
    await page.getByTestId("workbench-files-toggle").click();
    await expect(page.getByTestId("files-panel")).toBeVisible();
    await expect(page.getByTestId("tree-row").filter({ hasText: LONG_FILE })).toBeVisible();
    await page.waitForTimeout(100);

    const initial = await readPanel(page);
    expectFullWidth(initial, `default ${width}`);

    const row = page.locator('[data-test="tree-row"]').filter({ hasText: LONG_FILE });
    const rowInfo = await row.evaluate((element) => {
      const label = element.querySelector(".files-tree-label") as HTMLElement;
      const size = element.querySelector(".files-tree-size") as HTMLElement;
      const rowBox = element.getBoundingClientRect();
      const sizeBox = size.getBoundingClientRect();
      return {
        textOverflow: getComputedStyle(label).textOverflow,
        labelClipped: label.scrollWidth > label.clientWidth,
        rowRight: rowBox.right,
        sizeRight: sizeBox.right,
        rowScrollWidth: element.scrollWidth,
        rowClientWidth: element.clientWidth,
      };
    });
    expect(rowInfo.textOverflow, `${width}: truncation`).toBe("ellipsis");
    expect(rowInfo.labelClipped, `${width}: long filename clipped`).toBe(true);
    expect(Math.abs(rowInfo.rowRight - rowInfo.sizeRight), `${width}: size right aligned`).toBeLessThanOrEqual(4);
    expect(rowInfo.rowScrollWidth, `${width}: row overflow`).toBeLessThanOrEqual(rowInfo.rowClientWidth + 1);

    if (width === 1440) {
      await page.getByTestId("right-sidebar-maximize").click();
      await expect(page.getByTestId("right-sidebar")).toHaveAttribute("data-maximized", "true");
      await page.waitForTimeout(100);
      const maximized = await readPanel(page);
      expectFullWidth(maximized, "maximized");
      expect(maximized.panel!.width).toBeGreaterThan(initial.panel!.width + 200);

      await page.getByTestId("right-sidebar-maximize").click();
      await expect(page.getByTestId("right-sidebar")).not.toHaveAttribute("data-maximized", "true");
      await page.waitForTimeout(80);

      const handle = page.getByTestId("right-sidebar-resize");
      const drag = async (deltaX: number): Promise<void> => {
        const box = await handle.boundingBox();
        if (!box) throw new Error("missing resize handle");
        const y = box.y + Math.min(box.height / 2, 160);
        await page.mouse.move(box.x + box.width / 2, y);
        await page.mouse.down();
        await page.mouse.move(box.x + box.width / 2 + deltaX, y, { steps: 6 });
        await page.mouse.up();
        await page.waitForTimeout(100);
      };

      const beforeWiden = (await readPanel(page)).panel!.width;
      await drag(-160);
      const widened = await readPanel(page);
      expect(widened.panel!.width).toBeGreaterThan(beforeWiden + 100);
      expectFullWidth(widened, "widened");

      await drag(110);
      const narrowed = await readPanel(page);
      expect(narrowed.panel!.width).toBeLessThan(widened.panel!.width - 60);
      expectFullWidth(narrowed, "narrowed");

      await page.getByTestId("changes-tab").click();
      await expect(page.getByTestId("git-changes-panel")).toBeVisible();
      await page.waitForTimeout(80);
      await expectGitPanelFullWidth(page, "changes tab");

      await page.getByTestId("files-tab").click();
      await expect(page.getByTestId("files-tree")).toBeVisible();
      await page.getByTestId("files-search").fill("index");
      await expect(page.getByTestId("files-results")).toBeVisible();
      await expect(page.getByTestId("files-result")).toBeVisible();
      await page.waitForTimeout(80);
      const searched = await readPanel(page);
      expectFullWidth(searched, "search state");
      const results = await page.evaluate(() => {
        const panel = document.querySelector('[data-test="files-panel"]') as HTMLElement;
        const list = panel.querySelector('[data-test="files-results"]') as HTMLElement;
        return {
          panel: panel.getBoundingClientRect().width,
          list: list.getBoundingClientRect().width,
          resultRight: panel.querySelector('[data-test="files-result"]')!.getBoundingClientRect().right,
          panelRight: panel.getBoundingClientRect().right,
        };
      });
      expect(Math.abs(results.list - results.panel), "search list width").toBeLessThanOrEqual(1);
      expect(results.resultRight, "search result right edge").toBeLessThanOrEqual(results.panelRight + 1);
    }
  }
});

test("files drawer fills the phone and tablet drawer at 390 and 768 widths", async ({ page }) => {
  test.skip(!isMobile(), "mobile drawer");
  await installLongTree(page);
  for (const width of [390, 768]) {
    await bootFresh(page, width, 844);
    await openMobileThread(page);
    await page.getByTestId("mobile-session-bar").getByTestId("mobile-more").click();
    await expect(page.getByTestId("mobile-session-details-sheet")).toBeVisible();
    await page.getByTestId("mobile-session-details-sheet").getByTestId("workbench-files-toggle").click();
    await expect(page.getByTestId("workbench-files")).toBeVisible();
    await expect(page.getByTestId("files-panel")).toBeVisible();
    await expect(page.getByTestId("tree-row").filter({ hasText: LONG_FILE })).toBeVisible();
    await page.waitForTimeout(100);

    const geometry = await readPanel(page);
    expectFullWidth(geometry, `mobile ${width}`);
    expect(Math.abs(geometry.container!.width - width), `mobile ${width}: viewport width`).toBeLessThanOrEqual(1);

    await page.getByTestId("changes-tab").click();
    await expect(page.getByTestId("git-changes-panel")).toBeVisible();
    await page.waitForTimeout(80);
    await expectGitPanelFullWidth(page, `mobile ${width} changes`);

    await page.getByTestId("files-tab").click();
    await page.getByTestId("files-search").fill("index");
    await expect(page.getByTestId("files-results")).toBeVisible();
    await expect(page.getByTestId("files-result")).toBeVisible();
    await page.waitForTimeout(80);
    expectFullWidth(await readPanel(page), `mobile ${width} search`);
  }
});
