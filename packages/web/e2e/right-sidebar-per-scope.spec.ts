import { test, expect, type MockHub } from "./fixtures";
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
  await expect(page.getByTestId("thread-title")).toHaveText(id === "t1" ? "Ship the release" : "Review the diff");
}

function calls(hub: MockHub, name: string): MockHub["calls"] {
  return hub.calls.filter((call) => call.name === name);
}


/** Real fixture attaches the viewer plugin, so a release is either core close or plugin detach. */
function releases(hub: MockHub): MockHub["calls"] {
  return hub.calls.filter((call) => call.name === "terminal.close" || call.name === "plugin.terminal.detach");
}

test("keeps each conversation's sidebar tabs and live terminal isolated across switches", async ({ page, hub }) => {
  test.skip(isMobile(), "desktop right sidebar");
  await boot(page);
  await openThread(page, "t1");
  await expect(page.getByTestId("right-sidebar")).toHaveCount(0);

  // A: open Files and a terminal of its own.
  await page.getByTestId("workbench-files-toggle").click();
  await expect(page.getByTestId("right-sidebar")).toBeVisible();
  await expect(page.getByTestId("files-panel")).toBeVisible();
  await page.getByTestId("workbench-tool-terminal").click();
  await expect(page.getByTestId("workbench-tool-panel-terminal")).toBeVisible();
  await expect(page.getByTestId("thread-terminal")).toBeVisible();
  await expect(page.getByTestId("thread-terminal-status")).toHaveCount(0, { timeout: 20_000 });
  await expect.poll(() => calls(hub, "terminal.open").length).toBe(1);
  await expect(page.getByTestId("right-sidebar-tab")).toHaveCount(2);
  expect(await page.getByTestId("right-sidebar-tab").evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-kind"))))
    .toEqual(["file-browser", "terminal"]);
  await expect(page.locator('[data-test="right-sidebar-tab"][data-kind="terminal"]')).toHaveAttribute("aria-selected", "true");

  const terminal = page.getByTestId("thread-terminal");
  const terminalHandle = await terminal.elementHandle();
  expect(terminalHandle).not.toBeNull();
  const firstBox = await terminal.boundingBox();
  expect(firstBox?.width ?? 0).toBeGreaterThan(100);
  expect(firstBox?.height ?? 0).toBeGreaterThan(100);

  // B: never opened, so it stays collapsed with no tabs and no terminal starts.
  await openThread(page, "t2");
  await expect(page.getByTestId("right-sidebar")).toBeHidden();
  await expect(page.getByTestId("right-sidebar-tab")).toHaveCount(0);
  expect(calls(hub, "terminal.open")).toHaveLength(1);
  expect(calls(hub, "terminal.open").filter((call) => call.input.threadId === "t2")).toHaveLength(0);
  expect(releases(hub)).toHaveLength(0);
  await expect(page.getByTestId("thread-terminal")).toBeHidden();
  // The A terminal node was neither unmounted nor moved while B was showing.
  expect(await terminalHandle!.evaluate((el) => el.isConnected && el === document.querySelector('[data-test="thread-terminal"]'))).toBe(true);

  // Back to A: the same open panel, tabs, selected terminal and DOM node return.
  await openThread(page, "t1");
  await expect(page.getByTestId("right-sidebar")).toBeVisible();
  await expect(page.getByTestId("thread-terminal")).toBeVisible();
  await expect(page.getByTestId("right-sidebar-tab")).toHaveCount(2);
  expect(await page.getByTestId("right-sidebar-tab").evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-kind"))))
    .toEqual(["file-browser", "terminal"]);
  await expect(page.locator('[data-test="right-sidebar-tab"][data-kind="terminal"]')).toHaveAttribute("aria-selected", "true");
  expect(await terminalHandle!.evaluate((el) => el.isConnected && el === document.querySelector('[data-test="thread-terminal"]'))).toBe(true);
  expect(calls(hub, "terminal.open")).toHaveLength(1);
  expect(releases(hub)).toHaveLength(0);

  // The terminal re-syncs to the visible sidebar body rather than staying distorted.
  const geometry = await page.evaluate(() => {
    const rect = (selector: string) => {
      const element = document.querySelector(selector) as HTMLElement | null;
      if (!element) return null;
      const box = element.getBoundingClientRect();
      return { width: box.width, height: box.height };
    };
    return {
      body: rect('[data-test="right-sidebar"] .rsb-body'),
      panel: rect('[data-test="workbench-tool-panel-terminal"]'),
      host: rect('[data-test="thread-terminal"]'),
    };
  });
  expect(geometry.body).not.toBeNull();
  expect(geometry.body!.width).toBeGreaterThan(200);
  expect(geometry.body!.height).toBeGreaterThan(100);
  expect(Math.abs(geometry.panel!.width - geometry.body!.width)).toBeLessThanOrEqual(1);
  expect(Math.abs(geometry.panel!.height - geometry.body!.height)).toBeLessThanOrEqual(1);
  expect(Math.abs(geometry.host!.width - geometry.body!.width)).toBeLessThanOrEqual(1);
  expect(Math.abs(geometry.host!.height - geometry.body!.height)).toBeLessThanOrEqual(1);

  // Closing the terminal tab explicitly releases only that terminal.
  await page.locator('[data-test="right-sidebar-tab"][data-kind="terminal"] [data-test="right-sidebar-tab-close"]').click();
  await expect.poll(() => releases(hub).length).toBe(1);
  const release = releases(hub)[0]!;
  expect(release.input).toMatchObject({ instanceId: "local" });
  expect(release.name === "terminal.close" ? release.input.terminalId : release.input.sessionId).toBe("term-1");
  await expect(page.getByTestId("thread-terminal")).toHaveCount(0);
  await expect(page.locator('[data-test="right-sidebar-tab"][data-kind="terminal"]')).toHaveCount(0);
  await expect(page.getByTestId("right-sidebar-tab")).toHaveCount(1);
  await expect(page.locator('[data-test="right-sidebar-tab"][data-kind="file-browser"]')).toHaveAttribute("aria-selected", "true");
  await expect(page.getByTestId("files-panel")).toBeVisible();
});

test("restores sidebar tabs per conversation and lazily reopens only the active terminal after reload", async ({ page, hub }) => {
  test.skip(isMobile(), "desktop right sidebar");
  await boot(page);
  await openThread(page, "t1");
  await page.getByTestId("workbench-files-toggle").click();
  await expect(page.getByTestId("right-sidebar")).toBeVisible();
  await page.getByTestId("workbench-tool-terminal").click();
  await expect(page.getByTestId("thread-terminal")).toBeVisible();
  await expect(page.getByTestId("thread-terminal-status")).toHaveCount(0, { timeout: 20_000 });
  await expect.poll(() => calls(hub, "terminal.open").length).toBe(1);

  // Leaving B untouched persists it as collapsed; reloading must not mount its terminal.
  await openThread(page, "t2");
  await expect(page.getByTestId("right-sidebar")).toBeHidden();
  expect(calls(hub, "terminal.open")).toHaveLength(1);
  const releasesBeforeReload = releases(hub).length;

  await page.reload({ waitUntil: "domcontentloaded" });
  await expect(page.getByTestId("workbench-shell")).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId("thread-row-t1")).toBeAttached();
  const opensAfterReload = calls(hub, "terminal.open").length;
  const releasesAfterReload = releases(hub).length;
  expect(releasesBeforeReload).toBe(0);

  await openThread(page, "t2");
  await expect(page.getByTestId("right-sidebar")).toBeHidden();
  expect(calls(hub, "terminal.open")).toHaveLength(opensAfterReload);

  // Restoring A mounts only A's persisted terminal, once.
  await openThread(page, "t1");
  await expect(page.getByTestId("right-sidebar")).toBeVisible();
  await expect(page.getByTestId("thread-terminal")).toBeVisible();
  await expect(page.getByTestId("thread-terminal-status")).toHaveCount(0, { timeout: 20_000 });
  await expect(page.getByTestId("right-sidebar-tab")).toHaveCount(2);
  expect(await page.getByTestId("right-sidebar-tab").evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-kind"))))
    .toEqual(["file-browser", "terminal"]);
  await expect(page.locator('[data-test="right-sidebar-tab"][data-kind="terminal"]')).toHaveAttribute("aria-selected", "true");
  await expect.poll(() => calls(hub, "terminal.open").length).toBe(opensAfterReload + 1);

  // Switching away and back again reuses the restored live terminal without reconnecting.
  const opensAfterT1 = calls(hub, "terminal.open").length;
  await openThread(page, "t2");
  await expect(page.getByTestId("right-sidebar")).toBeHidden();
  expect(calls(hub, "terminal.open")).toHaveLength(opensAfterT1);
  await openThread(page, "t1");
  await expect(page.getByTestId("thread-terminal")).toBeVisible();
  expect(calls(hub, "terminal.open")).toHaveLength(opensAfterT1);
  expect(releases(hub)).toHaveLength(releasesAfterReload);

  const releasesBeforeClose = releases(hub).length;
  await page.locator('[data-test="right-sidebar-tab"][data-kind="terminal"] [data-test="right-sidebar-tab-close"]').click();
  await expect.poll(() => releases(hub).length).toBe(releasesBeforeClose + 1);
  await expect(page.getByTestId("thread-terminal")).toHaveCount(0);
});

test("persists each conversation's file-browser tab state across switches and a full reload", async ({ page, hub }) => {
  test.skip(isMobile(), "desktop right sidebar");
  await boot(page);
  await openThread(page, "t1");
  await page.getByTestId("workbench-files-toggle").click();
  await expect(page.getByTestId("right-sidebar")).toBeVisible();
  await expect(page.getByTestId("files-panel")).toBeVisible();

  // A: expand a folder, then switch the file panel to its Changes subpage.
  await page.getByTestId("tree-node-src").getByTestId("tree-row").click();
  await expect(page.getByTestId("tree-node-src/index.ts")).toBeVisible();
  const treeCallsBeforeLeave = calls(hub, "plugin.files.tree").length;
  await page.getByTestId("changes-tab").click();
  await expect(page.getByTestId("changes-tab")).toHaveAttribute("aria-selected", "true");

  // B never opened the sidebar: it stays collapsed with no tabs.
  await openThread(page, "t2");
  await expect(page.getByTestId("right-sidebar")).toBeHidden();
  await expect(page.getByTestId("right-sidebar-tab")).toHaveCount(0);

  // Back to A: the Changes subpage and expanded folder return from memory with zero refetches.
  await openThread(page, "t1");
  await expect(page.getByTestId("right-sidebar")).toBeVisible();
  await expect(page.getByTestId("changes-tab")).toHaveAttribute("aria-selected", "true");
  expect(calls(hub, "plugin.files.tree").length).toBe(treeCallsBeforeLeave);
  await page.getByTestId("files-tab").click();
  await expect(page.getByTestId("tree-node-src/index.ts")).toBeVisible();
  await page.getByTestId("changes-tab").click();
  await expect(page.getByTestId("changes-tab")).toHaveAttribute("aria-selected", "true");

  const storedState = await page.evaluate(() => {
    const entry = Object.entries(localStorage).find(([key]) => key.startsWith("xacpx.rightSidebar.v1.v2."));
    if (!entry) return null;
    const parsed = JSON.parse(entry[1]) as {
      sessions?: Record<string, { tabs?: Array<{ kind?: string; state?: Record<string, unknown> }> }>;
    };
    const tab = Object.values(parsed.sessions ?? {})
      .flatMap((session) => session.tabs ?? [])
      .find((candidate) => candidate.kind === "file-browser");
    return tab?.state ?? null;
  });
  expect(storedState).toMatchObject({ subTab: "changes", expanded: ["src"] });

  // Full page reload clears memory; A rebuilds the Changes subpage and expanded folder from persisted state.
  const treeCallsBeforeReload = calls(hub, "plugin.files.tree").length;
  await page.reload({ waitUntil: "domcontentloaded" });
  await expect(page.getByTestId("workbench-shell")).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId("thread-row-t1")).toBeAttached();
  await openThread(page, "t1");
  await expect(page.getByTestId("right-sidebar")).toBeVisible();
  await expect(page.getByTestId("files-panel")).toBeVisible();
  await expect(page.getByTestId("changes-tab")).toHaveAttribute("aria-selected", "true");
  await page.getByTestId("files-tab").click();
  await expect(page.getByTestId("tree-node-src/index.ts")).toBeVisible();
  expect(calls(hub, "plugin.files.tree").length).toBeGreaterThan(treeCallsBeforeReload);

  // B still stays collapsed with no tabs after the reload.
  await openThread(page, "t2");
  await expect(page.getByTestId("right-sidebar")).toBeHidden();
  await expect(page.getByTestId("right-sidebar-tab")).toHaveCount(0);
});
