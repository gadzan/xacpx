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

/** On desktop the topbar keeps only what the reader needs right now; the rest is in ···. */
async function openMore(page: Page): Promise<void> {
  if (isMobile()) return;
  await page.getByTestId("workbench-more-toggle").click();
  await expect(page.getByTestId("workbench-more-menu")).toBeVisible();
}

async function showSidebar(page: Page): Promise<void> {
  if (!isMobile()) return;
  const sidebar = page.getByTestId("workbench-sidebar-host");
  if ((await sidebar.getAttribute("class"))?.includes("is-open")) return;
  await openMobileActions(page);
  await page.getByTestId("workbench-sidebar-toggle").click();
  await expect(sidebar).toHaveClass(/is-open/);
}

async function openThread(page: Page, id: string): Promise<void> {
  await showSidebar(page);
  const row = page.getByTestId(`thread-row-${id}`);
  await page.getByTestId(`thread-row-${id}`).locator(".thread-row-main").click();
  await expect(page.getByTestId("thread-title")).toHaveText(id === "t1" ? "Ship the release" : "Review the diff");
}

function hasCall(hub: MockHub, name: string): boolean {
  return hub.calls.some((call) => call.name === name);
}

test("reattaches a persisted terminal session and replays its buffer", async ({ page, hub }) => {
  hub.setTerminalSessions([{
    id: "term-persisted",
    sessionId: "term-persisted",
    terminalId: "term-persisted",
    cwd: "/repo/xacpx",
    alive: true,
    viewerCount: 1,
    controllerId: "other-viewer",
    bufferBytes: 12,
    buffer: "hello world\r\n",
    createdAt: "2026-12-04T00:00:00.000Z",
  }]);
  await boot(page);
  await openThread(page, "t1");
  await openMobileActions(page);
  await page.getByTestId("workbench-tool-terminal").click();
  await expect(page.getByTestId("workbench-tool-panel-terminal")).toBeVisible();

  await expect.poll(() => hasCall(hub, "plugin.terminal.attach")).toBe(true);
  expect(hub.calls.find((call) => call.name === "plugin.terminal.attach")?.input).toMatchObject({
    instanceId: "local",
    sessionId: "term-persisted",
  });
  // The persisted PTY is attached, not replaced by a fresh core terminal.
  expect(hasCall(hub, "terminal.open")).toBe(false);
  await expect(page.getByTestId("thread-terminal").getByText("hello world")).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId("terminal-spectator-banner")).toBeVisible();

  await page.getByTestId("terminal-take-over").click();
  await expect.poll(() => hasCall(hub, "plugin.terminal.takeover")).toBe(true);
  await expect(page.getByTestId("terminal-spectator-banner")).toHaveCount(0);

  // Closing the panel releases only the viewer; the durable PTY survives.
  await page.getByTestId("workbench-tool-terminal").click();
  await expect.poll(() => hasCall(hub, "plugin.terminal.detach")).toBe(true);
  expect(hasCall(hub, "terminal.close")).toBe(false);
});

test("drives the terminal from the touch keybar", async ({ page, hub }) => {
  await boot(page);
  await openThread(page, "t1");
  await openMobileActions(page);
  await page.getByTestId("workbench-tool-terminal").click();
  // A connected shell is the normal case: the status pill only appears for transitions and failures.
  await expect(page.getByTestId("thread-terminal-status")).toHaveCount(0, { timeout: 20_000 });

  const keybar = page.getByTestId("keybar");
  if (!(await keybar.isVisible().catch(() => false))) {
    await page.getByTestId("toggle-keybar").click();
  }
  await expect(keybar).toBeVisible();
  expect(hub.calls.find((call) => call.name === "terminal.open")?.input).toMatchObject({
    instanceId: "local",
    threadId: "t1",
    exclusive: true,
  });
  await page.getByTestId("key-ctrl-c").click();
  await expect.poll(() => hub.calls.some((call) => call.name === "terminal.input" && call.input.dataBase64 === btoa("\u0003"))).toBe(true);
});

test("browses directories and administers agents and features for an instance", async ({ page, hub }) => {
  await boot(page);
  await openMobileActions(page);
  await openMore(page);
  await page.getByTestId("workbench-manage-instance").click();
  await expect(page.getByTestId("manage-instance-dialog")).toBeVisible();

  await page.getByTestId("manage-tab-workspaces").click();
  await page.getByTestId("workspace-add-toggle").click();
  await page.getByTestId("workspace-browse-cwd").click();
  await expect(page.getByTestId("dp-dialog")).toBeVisible();
  await expect(page.getByTestId("dp-dir-app")).toBeVisible();
  await expect(page.getByTestId("dp-dir-notes.md")).toHaveCount(0);
  await page.getByTestId("dp-dir-app").click();
  await expect(page.getByTestId("dp-path")).toHaveValue("/repo/app");
  await page.getByTestId("dp-confirm").click();
  await expect(page.getByTestId("workspace-create-cwd")).toHaveValue("/repo/app");

  await page.getByTestId("manage-tab-agents").click();
  await expect(page.getByTestId("agents-row-codex")).toBeVisible();
  await page.getByTestId("agents-add-toggle").click();
  await page.getByTestId("agents-name").fill("reviewer");
  await page.getByTestId("agents-driver").fill("claude");
  await page.getByTestId("agents-save").click();
  await expect.poll(() => hasCall(hub, "plugin.admin.agents.upsert")).toBe(true);
  expect(hub.calls.find((call) => call.name === "plugin.admin.agents.upsert")?.input).toMatchObject({
    instanceId: "local",
    name: "reviewer",
    driver: "claude",
  });
  await expect(page.getByTestId("agents-row-reviewer")).toBeVisible();

  await page.getByTestId("manage-tab-features").click();
  await expect(page.getByTestId("instance-features-panel")).toBeVisible();
  await expect(page.getByTestId("features-diag-autoCollab")).toContainText("not configured");
  await page.getByTestId("features-permission-mode").selectOption("approve-reads");
  await page.getByTestId("features-save").click();
  await expect.poll(() => hasCall(hub, "plugin.admin.features.update")).toBe(true);
  await expect(page.getByTestId("features-restart")).toBeVisible();
});

test("keeps the encoded desktop picture and the legacy tunnel fallback available", async ({ page, hub }) => {
  await boot(page);
  await openThread(page, "t1");
  await openMobileActions(page);
  await openMore(page);
  await page.getByTestId("workbench-tool-desktop").click();
  await expect(page.getByTestId("desktop-stream")).toBeVisible();
  await expect(page.getByTestId("desktop-stream-profile")).toContainText("1280px");
  await expect.poll(() => hasCall(hub, "plugin.desktop_stream.frame")).toBe(true);
  expect(hasCall(hub, "desktop.open")).toBe(false);

  // The old tunnel is still reachable, but only when the reader asks for it.
  await page.getByTestId("desktop-stream-legacy").click();
  await expect(page.getByTestId("thread-desktop")).toBeVisible();
  await expect.poll(() => hasCall(hub, "desktop.open")).toBe(true);

  const smooth = page.getByTestId("thread-desktop-smooth");
  await expect(smooth).toBeVisible();
  await smooth.click();
  await expect(smooth).toHaveAttribute("aria-pressed", "true");
});
