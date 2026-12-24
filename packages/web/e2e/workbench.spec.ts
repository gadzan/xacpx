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

/** The bots section head carries a small `+` that opens the create menu when the
 *  workbench talks to one machine; with several machines each instance header
 *  owns that same `+`, so accept whichever one this host renders. */
async function openCreateMenu(page: Page): Promise<void> {
  const sectionTrigger = page.getByTestId("sidebar-bots-create-trigger");
  const trigger = (await sectionTrigger.count())
    ? sectionTrigger.first()
    : page.locator('[data-test^="sidebar-bots-create-trigger-"]').first();
  await trigger.click();
  await expect(page.getByTestId("sidebar-bots-menu-panel")).toBeVisible();
}

async function revealThread(page: Page, id: string): Promise<void> {
  await showSidebar(page);
  const row = page.getByTestId(`thread-row-${id}`);
  await expect(row).toBeVisible();
}

async function openThread(page: Page, id: string): Promise<void> {
  await revealThread(page, id);
  await page.getByTestId(`thread-row-${id}`).locator(".thread-row-main").click();
  await expect(page.getByTestId("thread-title")).toHaveText(id === "t1" ? "Ship the release" : "Review the diff");
}

function hasCall(hub: MockHub, name: string): boolean {
  return hub.calls.some((call) => call.name === name);
}

test("boots the unified workbench and streams an assistant reply", async ({ page, hub }) => {
  await boot(page);
  await openThread(page, "t1");
  await expect(page.getByTestId("thread-timeline")).toContainText("Release is staged.");

  await page.getByTestId("thread-composer-text").fill("ship it");
  await page.getByTestId("thread-composer-send").click();
  await expect.poll(() => hasCall(hub, "turns.send")).toBe(true);
  expect(hub.calls.find((call) => call.name === "turns.send")?.input).toMatchObject({
    instanceId: "local",
    threadId: "t1",
    text: "ship it",
  });

  hub.emitThread("t1", "message", { text: "Shipped to production.", role: "assistant" });
  await expect(page.getByTestId("thread-timeline")).toContainText("Shipped to production.");
});

test("runs slash commands without sending them to the agent and falls back for paths", async ({ page, hub }) => {
  await boot(page);
  await openThread(page, "t1");
  const composer = page.getByTestId("thread-composer-text");

  await composer.fill("/help");
  await expect(page.getByTestId("thread-command-menu")).toBeVisible();
  await composer.press("Enter");

  await expect.poll(() => hub.calls.some((call) => call.name === "plugin.commands.exec")).toBe(true);
  expect(hub.calls.filter((call) => call.name === "turns.send")).toHaveLength(0);
  await expect(page.getByTestId("thread-command-reply")).toContainText("Available commands: /help, /status");

  await composer.fill("/etc/hosts");
  await composer.press("Enter");
  await expect.poll(() => hub.calls.some((call) => call.name === "turns.send" && call.input.text === "/etc/hosts")).toBe(true);
  expect(hub.calls.filter((call) => call.name === "plugin.commands.exec").at(-1)?.input).toMatchObject({
    instanceId: "local",
    threadId: "t1",
    text: "/etc/hosts",
  });
});

test("creates a session from the unified dialog", async ({ page, hub }) => {
  await boot(page);
  await page.getByTestId("workbench-new").click();
  await expect(page.getByTestId("thread-dialog")).toBeVisible();

  await page.getByTestId("thread-dialog-title").fill("Fresh session");
  const workspace = page.getByTestId("thread-dialog-workspace");
  await workspace.click();
  await page.locator('[data-test="workspace-option"][data-value="w1"]').click();
  await expect(workspace).toHaveAttribute("data-selected", "w1");
  await page.getByTestId("thread-dialog-agent").fill("codex");
  await expect(page.getByTestId("thread-dialog-submit")).toBeEnabled();
  await page.getByTestId("thread-dialog-submit").click();

  await expect.poll(() => hasCall(hub, "threads.create")).toBe(true);
  expect(hub.calls.find((call) => call.name === "threads.create")?.input).toMatchObject({
    instanceId: "local",
    kind: "session",
    title: "Fresh session",
    workspace: "w1",
    agent: "codex",
  });
  await expect(page.getByTestId("thread-row-t-new-3")).toBeAttached();
});

test("creates a Bot with its own dedicated workspace instead of picking one", async ({ page, hub }) => {
  await boot(page);
  await showSidebar(page);
  await openCreateMenu(page);
  await page.getByTestId("thread-create-direct").filter({ hasText: "New Bot", hasNotText: "·" }).first().click();
  await expect(page.getByTestId("thread-dialog")).toBeVisible();

  // A new Bot brings its own workspace; there is nothing to choose.
  await expect(page.getByTestId("thread-dialog-workspace")).toHaveCount(0);
  const note = page.getByTestId("thread-dialog-dedicated-workspace");
  await expect(note).toBeVisible();
  await expect(note).toContainText(/automatically|自动/);

  await page.getByTestId("thread-dialog-title").fill("Release notes bot");
  await expect(page.getByTestId("thread-dialog-submit")).toBeEnabled();
  await page.getByTestId("thread-dialog-submit").click();

  await expect.poll(() => hasCall(hub, "plugin.bots.allocateWorkspace")).toBe(true);
  const created = hub.calls.find((call) => call.name === "threads.create")?.input;
  expect(created).toMatchObject({ instanceId: "local", kind: "direct", title: "Release notes bot" });
  expect(created).not.toHaveProperty("workspace");
  expect(hub.calls.find((call) => call.name === "plugin.bots.allocateWorkspace")?.input).toMatchObject({
    instanceId: "local",
  });
  await expect(page.getByTestId("thread-dialog")).toBeHidden();
});

test("creates a Group from the visual Bot picker with the recommended defaults", async ({ page, hub }) => {
  await boot(page);
  hub.handle("threads.create", { kind: "direct", title: "Docs Bot", profileId: "bot-docs", agent: "codex" });
  await page.reload({ waitUntil: "domcontentloaded" });
  await expect(page.getByTestId("thread-row-t1")).toBeAttached();

  await showSidebar(page);
  await openCreateMenu(page);
  await page.getByTestId("thread-create-group").filter({ hasText: "New Group", hasNotText: "·" }).first().click();
  await expect(page.getByTestId("thread-dialog")).toBeVisible();

  await page.getByTestId("thread-dialog-title").fill("Release crew");
  await page.getByTestId("thread-dialog-member-bot-docs").click();
  await expect(page.getByTestId("thread-dialog-members-count")).toHaveText(/1 selected|已选 1 个/);
  await expect(page.getByTestId("thread-dialog-routing")).toContainText(/Lead \(Recommended\)|主理人（推荐）/);
  await page.getByTestId("thread-dialog-submit").click();

  await expect.poll(() => hasCall(hub, "participants.mutate")).toBe(true);
  expect(hub.calls.find((call) => call.name === "participants.mutate")?.input).toMatchObject({ botId: "bot-docs" });
  await expect.poll(() => hub.calls.find((call) => call.name === "policies.update")?.input).toMatchObject({
    routing: "lead",
    collaboration: "dispatch",
    memory: "on",
    isolation: "shared",
  });
});

test("switches machine, agent and model without disturbing the open member tab", async ({ page, hub }) => {
  test.skip(isMobile(), "the member tab is a desktop interaction");
  await boot(page);
  await openThread(page, "t1");
  await revealThread(page, "t3");
  const secondRow = page.getByTestId("thread-row-t3");
  await secondRow.hover();
  await secondRow.getByTestId("thread-row-menu").click();
  await secondRow.getByTestId("thread-row-menu-panel").getByTestId("thread-split").click();
  // Desktop "open beside" attaches the conversation as a real transparent-team member tab.
  const splitTab = page.getByTestId("right-sidebar-team-member");
  await expect(splitTab).toBeVisible();
  await expect(splitTab).toContainText("Review the diff");

  await page.getByTestId("workbench-pane-0").getByTestId("thread-switch-trigger").click();
  await expect(page.getByTestId("thread-switch-panel")).toBeVisible();
  await page.getByTestId("thread-switch-machine").selectOption("remote-1");
  await expect(page.getByTestId("thread-switch-agent")).toHaveValue("claude");
  await page.getByTestId("thread-switch-model").fill("fast");
  await page.locator('[data-test="model-option"][data-model-id="fast"]').click();
  await page.getByTestId("thread-switch-effort").click();
  await expect.poll(async () => page.locator('[data-test="effort-option"]').evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-value"))))
    .toEqual(["low", "medium", "high", "xhigh", "max", "ultra"]);
  await page.locator('[data-test="effort-option"][data-value="high"]').click();
  await page.getByTestId("thread-switch-apply").click();

  await expect.poll(() => hasCall(hub, "threads.switch.set")).toBe(true);
  expect(hub.calls.find((call) => call.name === "threads.switch.set")?.input).toMatchObject({
    instanceId: "local",
    threadId: "t1",
    target: { agent: "claude", model: "fast", effort: "high", executionInstanceId: "remote-1" },
  });
  await expect(splitTab).toContainText("Review the diff");
  await expect(splitTab.getByTestId("team-member-name")).toContainText("Review the diff");
});

test("answers a permission with the canonical ACP decision", async ({ page, hub }) => {
  hub.setInteraction("t1", "permission", "Allow the release command?");
  await boot(page);
  await openThread(page, "t1");

  await expect.poll(() => hasCall(hub, "interactions.list")).toBe(true);
  await expect(page.getByTestId("thread-permission")).toBeVisible();
  await page.getByTestId("thread-permission-allow_once").click();
  await expect.poll(() => hasCall(hub, "interactions.respond")).toBe(true);
  expect(hub.calls.find((call) => call.name === "interactions.respond")?.input).toMatchObject({
    instanceId: "local",
    interactionId: "ask-seed-1",
    answer: "allow_once",
  });
});

test("opens the real terminal surface", async ({ page, hub }) => {
  await boot(page);
  await openThread(page, "t1");
  await openMobileActions(page);
  await page.getByTestId("workbench-tool-terminal").click();
  await expect(page.getByTestId("workbench-tool-panel-terminal")).toBeVisible();
  await expect.poll(() => hasCall(hub, "terminal.open")).toBe(true);
  // A connected shell is the normal case: the status pill only appears for transitions and failures.
  await expect(page.getByTestId("thread-terminal-status")).toHaveCount(0, { timeout: 20_000 });
});

test("opens the encoded desktop stream instead of the raw RFB tunnel", async ({ page, hub }) => {
  await boot(page);
  await openThread(page, "t1");
  await openMobileActions(page);
  await openMore(page);
  await page.getByTestId("workbench-tool-desktop").click();
  await expect(page.getByTestId("workbench-tool-panel-desktop")).toBeVisible();
  await expect(page.getByTestId("desktop-stream")).toBeVisible();
  await expect(page.getByTestId("desktop-stream-frame")).toBeVisible({ timeout: 20_000 });
  await expect.poll(() => hasCall(hub, "plugin.desktop_stream.frame")).toBe(true);
  // The legacy tunnel is not the default picture any more.
  expect(hasCall(hub, "desktop.open")).toBe(false);
});

test("toggles a plugin from the workbench drawer", async ({ page, hub }) => {
  await boot(page);
  await openMobileActions(page);
  await openMore(page);
  await page.getByTestId("workbench-plugins-toggle").click();
  await expect(page.getByTestId("plugin-card-echo")).toBeVisible();
  await page.getByTestId("plugin-toggle-echo").click();
  await expect.poll(() => hasCall(hub, "plugins.set")).toBe(true);
  expect(hub.calls.find((call) => call.name === "plugins.set")?.input).toMatchObject({
    pluginId: "echo",
    enabled: true,
  });
});

test("hot-loads, reloads, and uninstalls a Web UI plugin without residue", async ({ page, hub }) => {
  await boot(page);
  hub.enablePlugin("web");
  hub.emitPluginChanged("web");
  await expect(page.getByTestId("plugin-topbar")).toHaveText("Plugin v1");
  await expect(page.locator('link[data-xacpx-plugin="web"]')).toHaveCount(1);
  await openThread(page, "t2");
  await expect(page.getByTestId("plugin-empty")).toHaveText("Plugin empty state");

  if (isMobile()) {
    await page.getByTestId("mobile-back").click();
    await expect(page.getByTestId("mobile-session-bar")).toHaveClass(/is-home/);
  }
  await openMobileActions(page);
  await openMore(page);
  await page.getByTestId("workbench-plugins-toggle").click();
  await page.getByTestId("plugin-reload-web").click();
  await expect(page.getByTestId("plugin-topbar")).toHaveText("Plugin v2");
  await page.getByTestId("plugin-uninstall-web").click();
  await expect(page.getByTestId("plugin-topbar")).toHaveCount(0);
  await expect(page.locator('link[data-xacpx-plugin="web"]')).toHaveCount(0);
});

test("isolates a broken plugin and safe mode skips every frontend asset", async ({ page, hub }) => {
  await boot(page);
  hub.enablePlugin("bad");
  hub.emitPluginChanged("bad");
  await expect(page.getByTestId("plugin-slot-error")).toContainText("bad plugin boom");
  await expect(page.getByTestId("workbench-shell")).toBeVisible();
  await page.getByTestId("plugin-error-disable").click();
  await expect(page.getByTestId("plugin-slot-error")).toHaveCount(0);

  // Leave the old page FIRST, on the same Playwright page (and therefore
  // the same fixture route): its last directory refresh, triggered by
  // disabling the bad plugin, can land after a baseline was recorded and
  // load the just-enabled web plugin on the dying page. Once the old
  // document is gone it cannot ask for anything; enable web with no page
  // alive, then take the baseline before the safe-mode navigation starts
  // so the zero-request assertion covers the whole safe-mode boot.
  await page.goto("about:blank");
  hub.enablePlugin("web");
  const requests = hub.assetRequests.length;
  await page.goto("/?safe=1", { waitUntil: "domcontentloaded" });
  await expect(page.getByTestId("workbench-safe-mode")).toBeVisible();
  await expect(page.getByTestId("plugin-topbar")).toHaveCount(0);
  expect(hub.assetRequests).toHaveLength(requests);
});

test("enters safe mode from an in-page query change and survives query cleanup", async ({ page }) => {
  await boot(page);
  await expect(page.getByTestId("workbench-shell")).toBeVisible();

  await page.evaluate(() => {
    window.history.pushState({}, "", "/?safe=1");
    window.dispatchEvent(new PopStateEvent("popstate"));
  });
  await expect(page.getByTestId("workbench-safe-mode")).toBeVisible();

  await page.evaluate(() => {
    window.history.replaceState({ xacpx: null }, "", "/");
    window.dispatchEvent(new PopStateEvent("popstate"));
  });
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByTestId("workbench-safe-mode")).toBeVisible();
});

test("installs marketplace and local plugins and starts the Agent-guided flow", async ({ page, hub }) => {
  await boot(page);
  await openMobileActions(page);
  await openMore(page);
  await page.getByTestId("workbench-plugins-toggle").click();
  await page.getByTestId("plugins-tab-market").click();
  await page.getByTestId("market-install-official").click();
  await expect.poll(() => hub.calls.some((call) => call.name === "plugin.market.install" && call.input.kind === "npm")).toBe(true);
  await expect(page.getByTestId("plugin-topbar")).toBeVisible();

  await page.getByTestId("plugins-tab-local").click();
  await page.getByTestId("local-plugin-path").fill("D:/plugins/private");
  await page.getByTestId("local-plugin-install").click();
  await expect.poll(() => hub.calls.some((call) => call.name === "plugin.market.install" && call.input.kind === "local")).toBe(true);

  await page.getByTestId("plugin-create-with-agent").click();
  await expect.poll(() => hub.calls.some((call) => call.name === "threads.create" && call.input.kind === "direct")).toBe(true);
  await expect.poll(() => hub.calls.some((call) => call.name === "turns.send" && String(call.input.text).includes("plugin_sdk_docs"))).toBe(true);
  const prompt = hub.calls.find((call) => call.name === "turns.send")?.input.text;
  expect(String(prompt)).toContain("plugin_sdk_docs");
  expect(String(prompt)).toContain("plugin_scaffold");
  expect(String(prompt)).toContain("plugin_install_local");
});

test("opens the phone home as the full conversation list under one glass bar", async ({ page }) => {
  test.skip(!isMobile(), "phone-specific layout");
  await boot(page);
  const shell = page.getByTestId("workbench-shell");
  const host = page.getByTestId("workbench-sidebar-host");

  // Home is the list, not an empty landing behind a drawer.
  await expect(shell).toHaveClass(/is-mobile-home/);
  await expect(host).toHaveClass(/is-home/);
  await expect(host).toHaveClass(/is-open/);
  await expect(page.getByTestId("thread-row-t1")).toBeVisible();
  await expect(page.getByTestId("empty-session-state")).toHaveCount(0);
  await expect(page.getByTestId("mobile-home-brand")).toBeVisible();
  await expect(page.getByTestId("mobile-session-bar")).toHaveCount(1);
  await expect(page.getByTestId("workbench-sidebar-backdrop")).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(1);

  // The row is a real 52px target and opening it gives the one floating glass bar.
  const rowBox = await page.getByTestId("thread-row-t1").boundingBox();
  expect(rowBox?.height ?? 0).toBeGreaterThanOrEqual(52);
  await page.getByTestId("thread-row-t1").locator(".thread-row-main").click();
  await expect(page.getByTestId("thread-title")).toHaveText("Ship the release");
  await expect(shell).not.toHaveClass(/is-mobile-home/);
  await expect(page.getByTestId("mobile-back")).toBeVisible();
  await expect(page.getByTestId("mobile-session-title")).toContainText("Ship the release");
  await expect(page.getByTestId("mobile-session-title").getByTestId("agent-icon")).toHaveAttribute("data-driver", "codex");

  await page.getByTestId("mobile-back").click();
  await expect(page.getByTestId("thread-row-t1")).toBeVisible();
  await expect(shell).toHaveClass(/is-mobile-home/);
  await expect(page.getByTestId("mobile-home-brand")).toBeVisible();
});

test("mobile bar floats with thumb-sized conversation chrome and rows", async ({ page, hub }) => {
  test.skip(!isMobile(), "phone-specific layout");
  await boot(page);
  await page.getByTestId("thread-row-t1").locator(".thread-row-main").click();
  await expect(page.getByTestId("thread-title")).toHaveText("Ship the release");

  const bar = page.getByTestId("mobile-session-bar");
  const barBox = await bar.boundingBox();
  expect(barBox).not.toBeNull();
  expect(await bar.evaluate((element) => getComputedStyle(element).position)).toBe("fixed");
  expect(barBox!.y).toBe(0);
  expect(barBox!.x).toBe(0);
  expect(barBox!.width).toBe(page.viewportSize()!.width);
  expect(await bar.locator("button").count()).toBe(4);
  expect(await bar.getByTestId("mobile-team-open").count()).toBe(1);
  expect(await bar.getByTestId("workbench-command-open").count()).toBe(0);
  expect(await bar.getByTestId("workbench-inbox-open").count()).toBe(0);
  expect(await bar.getByTestId("workbench-sidebar-toggle").count()).toBe(0);

  const backBox = await page.getByTestId("mobile-back").boundingBox();
  const titleBox = await page.getByTestId("mobile-session-title").boundingBox();
  const teamBox = await page.getByTestId("mobile-team-open").boundingBox();
  const moreBox = await page.getByTestId("mobile-more").boundingBox();
  expect(backBox!.width).toBeGreaterThanOrEqual(44);
  expect(backBox!.height).toBeGreaterThanOrEqual(44);
  expect(teamBox!.width).toBeGreaterThanOrEqual(44);
  expect(teamBox!.height).toBeGreaterThanOrEqual(44);
  expect(moreBox!.width).toBeGreaterThanOrEqual(44);
  expect(moreBox!.height).toBeGreaterThanOrEqual(44);
  // Four thumb-sized controls: back, title, team, more. None overlaps and
  // the title keeps the room left between the two trailing actions.
  expect(backBox!.x + backBox!.width).toBeLessThanOrEqual(titleBox!.x);
  expect(titleBox!.x + titleBox!.width).toBeLessThanOrEqual(teamBox!.x);
  expect(teamBox!.x + teamBox!.width).toBeLessThanOrEqual(moreBox!.x);
  expect(moreBox!.x + moreBox!.width).toBeLessThanOrEqual(barBox!.x + barBox!.width);
  expect(titleBox!.width).toBeGreaterThanOrEqual(120);

  const mainInset = await page.locator(".workbench-main").evaluate((element) => parseFloat(getComputedStyle(element).paddingTop));
  expect(mainInset).toBe(0);
  await expect(page.getByTestId("thread-header")).toHaveCSS("height", "0px");
  await expect(page.getByTestId("thread-header")).toHaveCSS("padding-top", "0px");
  const timeline = page.getByTestId("thread-timeline");
  const firstMessage = timeline.getByText("Release is staged.", { exact: true });
  const barBottom = barBox!.y + barBox!.height;
  expect((await timeline.boundingBox())!.y).toBe(0);
  await expect(firstMessage).toBeVisible();
  expect((await firstMessage.boundingBox())!.y).toBeGreaterThanOrEqual(barBottom);

  for (let index = 1; index <= 30; index++) {
    hub.emitThread("t1", "message", { text: `Scroll sample ${index}`, role: "assistant" });
  }
  await expect(timeline.getByText("Scroll sample 30", { exact: true })).toBeAttached();
  await timeline.evaluate((el) => { el.scrollTop = 0; });
  await expect.poll(async () => (await firstMessage.boundingBox())!.y).toBeGreaterThanOrEqual(barBottom);
  // 96px, not 32: the fixture day (2026-12-04) is not "today", so a day
  // divider capsule precedes the first message and 32px no longer
  // carries it under the floating bar. The assertion below still proves
  // the first message can scroll up beneath the bar.
  await timeline.evaluate((el) => { el.scrollTop = 96; });
  await expect.poll(() => timeline.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
  await expect.poll(async () => (await firstMessage.boundingBox())!.y).toBeLessThan(barBottom);

  // The unified details sheet exposes the conversation's search and inbox affordances.
  await openMobileActions(page);
  const details = page.getByTestId("mobile-session-details-sheet");
  await expect(details.getByTestId("workbench-command-open")).toBeVisible();
  await expect(details.getByTestId("workbench-inbox-open")).toBeVisible();
  await page.keyboard.press("Escape");

  await page.getByTestId("mobile-back").click();
  const menu = page.getByTestId("thread-row-menu").first();
  await expect(menu).toBeVisible();
  const menuBox = await menu.boundingBox();
  expect(menuBox!.width).toBeGreaterThanOrEqual(44);
  expect(menuBox!.height).toBeGreaterThanOrEqual(44);
});
test("scrolls the phone home under the floating glass bar", async ({ page }) => {
  test.skip(!isMobile(), "phone-specific layout");
  await boot(page);
  const bar = page.getByTestId("mobile-session-bar");
  const sidebar = page.getByTestId("thread-sidebar");
  const barBox = await bar.boundingBox();
  expect(await sidebar.evaluate((element) => getComputedStyle(element).overflowY)).toBe("auto");
  expect((await sidebar.boundingBox())!.y).toBe(0);

  // A short fixture list cannot scroll; clone rows so the real scrollport
  // proves content can pass behind the fixed glass row.
  await sidebar.evaluate((element) => {
    const row = element.querySelector('[data-test="thread-row-t1"]');
    if (!row?.parentElement) throw new Error("missing row");
    for (let index = 0; index < 30; index += 1) {
      const clone = row.cloneNode(true) as HTMLElement;
      clone.removeAttribute("data-test");
      row.parentElement.insertBefore(clone, row.nextSibling);
    }
  });
  const rowOffset = await sidebar.evaluate((element) => {
    const row = element.querySelector('[data-test="thread-row-t1"]')!;
    return row.getBoundingClientRect().top - element.getBoundingClientRect().top + element.scrollTop;
  });
  await sidebar.evaluate((element, offset) => { element.scrollTop = offset - 20; }, rowOffset);
  await expect.poll(() => sidebar.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
  const rowBox = await page.getByTestId("thread-row-t1").boundingBox();
  expect(rowBox!.y).toBeGreaterThan(0);
  expect(rowBox!.y).toBeLessThan(barBox!.y + barBox!.height);
});

test("opens a split conversation as a full-screen mobile member layer", async ({ page }) => {
  test.skip(!isMobile(), "phone-specific layout");
  await boot(page);
  await page.getByTestId("thread-row-t1").locator(".thread-row-main").click();
  await expect(page.getByTestId("thread-title")).toHaveText("Ship the release");

  await showSidebar(page);
  await revealThread(page, "t3");
  const secondRow = page.getByTestId("thread-row-t3");
  await secondRow.getByTestId("thread-row-menu").click();
  await secondRow.getByTestId("thread-row-menu-panel").getByTestId("thread-split").click();
  const layer = page.getByTestId("mobile-team-layer");
  await expect(layer).toBeVisible();
  await expect(layer.getByTestId("mobile-team-title")).toContainText("Review the diff");
  await expect(layer.getByTestId("mobile-team-more")).toBeVisible();
  const overflow = await layer.evaluate((element) => element.scrollWidth - element.clientWidth);
  expect(overflow).toBeLessThanOrEqual(1);
});

test("creates a worker, dispatches a Lead mention, and confirms stopping a running member before detach", async ({ page, hub }) => {
  await boot(page);
  await openThread(page, "t1");

  if (isMobile()) {
    await page.getByTestId(isMobile() ? "mobile-team-open" : "workbench-team-toggle").click();
    await expect(page.getByTestId("mobile-team-layer")).toBeVisible();
    await page.getByTestId("mobile-team-create-worker").click();
    await expect(page.getByTestId("new-worker-panel")).toBeVisible();
    await page.getByTestId("new-worker-template-chip-free").click();
    await page.getByTestId("new-worker-create").click();
    await expect.poll(() => hasCall(hub, "team.members.create")).toBe(true);
    await expect(page.getByTestId("mobile-team-title")).toContainText("Worker");
    await page.getByTestId("mobile-team-back").click();
    await expect(page.getByTestId("mobile-team-layer")).toHaveCount(0);
  } else {
    await page.getByTestId(isMobile() ? "mobile-team-open" : "workbench-team-toggle").click();
    await expect(page.getByTestId("right-sidebar-empty-create-worker")).toBeVisible();
    await page.getByTestId("right-sidebar-empty-create-worker").click();
    await expect(page.getByTestId("new-worker-panel")).toBeVisible();
    await page.getByTestId("new-worker-template-chip-free").click();
    await page.getByTestId("new-worker-create").click();
    await expect.poll(() => hasCall(hub, "team.members.create")).toBe(true);
    await expect(page.getByTestId("right-sidebar-team-member")).toContainText("Worker");
  }

  const leadPane = page.getByTestId("workbench-pane-0");
  const composer = leadPane.getByTestId("thread-composer-text");
  await composer.fill("@Worker inspect the diff");
  await page.keyboard.press("Escape");
  await leadPane.getByTestId("thread-composer-send").click();
  await expect.poll(() => hasCall(hub, "team.members.dispatch")).toBe(true);
  const leadTimeline = leadPane.getByTestId("thread-timeline");
  await expect(leadTimeline.getByTestId("team-dispatch-receipt")).toContainText("Worker");
  await expect(leadTimeline.getByTestId("team-dispatch-receipt")).toContainText("inspect the diff");

  if (isMobile()) {
    await page.getByTestId(isMobile() ? "mobile-team-open" : "workbench-team-toggle").click();
    await expect(page.getByTestId("mobile-team-layer")).toBeVisible();
    await page.getByTestId("mobile-team-more").click();
    await page.getByTestId("mobile-team-detach").click();
    const dialog = page.getByTestId("team-member-detach-dialog");
    await expect(dialog).toBeVisible();
    await page.getByTestId("team-member-detach-stop").click();
    await expect.poll(() => hasCall(hub, "team.members.detach")).toBe(true);
    expect(hub.calls.find((call) => call.name === "team.members.detach")?.input).toMatchObject({
      stopActiveTurn: true,
    });
    await expect(dialog).toHaveCount(0);
  }
});

test.describe("wide touch screens", () => {
  test.use({ viewport: { width: 1280, height: 800 }, hasTouch: true });

  test("keeps the row menu visible without hover", async ({ page }) => {
    await boot(page);
    const actions = page.getByTestId("thread-row-t1").locator(".thread-row-actions");
    await expect(actions).toHaveCSS("display", "flex");
    await expect(page.getByTestId("thread-row-t1").getByTestId("thread-row-menu")).toBeVisible();
  });
});

test("keeps the shell usable on a phone: drawer, create, theme and language", async ({ page }) => {
  test.skip(!isMobile(), "phone-specific layout");
  await boot(page);
  // Home already shows the list, so its quick actions carry no drawer entry.
  await openMobileActions(page);
  await expect(page.getByTestId("workbench-sidebar-toggle")).toHaveCount(0);
  await expect(page.getByTestId("workbench-sidebar-host")).toHaveClass(/is-open/);
  await page.keyboard.press("Escape");
  await revealThread(page, "t2");
  await page.getByTestId("thread-row-t2").locator(".thread-row-main").click();
  await expect(page.getByTestId("thread-title")).toHaveText("Review the diff");
  await openMobileActions(page);
  await page.getByTestId("workbench-sidebar-toggle").click();
  const sidebar = page.getByTestId("workbench-sidebar-host");
  await expect(sidebar).toHaveClass(/is-open/);
  await page.keyboard.press("Escape");
  await expect(sidebar).not.toHaveClass(/is-open/);
  await openMobileActions(page);
  await page.getByTestId("mobile-session-details-sheet").getByTestId("workbench-new").click();
  await expect(page.getByTestId("thread-dialog")).toBeVisible();
  await expect(page.getByTestId("mobile-session-details-sheet")).toHaveCount(0);
  await page.getByTestId("thread-dialog-close").click();
  await expect(page.getByTestId("thread-dialog")).toBeHidden();
  await page.getByTestId("mobile-back").click();
  await expect(page.getByTestId("mobile-session-bar")).toHaveClass(/is-home/);

  await page.getByTestId("workbench-new").click();
  await expect(page.getByTestId("thread-dialog")).toBeVisible();
  await page.getByTestId("thread-dialog-close").click();
  await expect(page.getByTestId("thread-dialog")).toBeHidden();
  await openMobileActions(page);
  const html = page.locator("html");
  const wasDark = await html.evaluate((element) => element.classList.contains("dark"));
  await page.getByTestId("workbench-theme-toggle").click();
  await expect(html).toHaveCSS("color-scheme", wasDark ? "light" : "dark");
  await page.getByTestId("workbench-language-toggle").click();
  await expect(html).toHaveAttribute("lang", "zh");
  await expect(page.getByTestId("mobile-actions")).toHaveAccessibleName("快捷操作");
});

test("keeps the topbar reachable with both side panels open at narrow desktop widths", async ({ page }) => {
  test.skip(isMobile(), "desktop topbar");
  const insideBar = (box: { x: number; right: number } | null, bar: { x: number; right: number }) =>
    box !== null && box.x >= bar.x - 1 && box.right <= bar.right + 1;

  for (const width of [1440, 1280, 1024]) {
    await page.setViewportSize({ width, height: 900 });
    await boot(page);
    await openThread(page, "t1");
    await page.getByTestId("workbench-files-toggle").click();
    await expect(page.getByTestId("workbench-files")).toBeVisible();
    await openMore(page);
    await page.getByTestId("workbench-plugins-toggle").click();
    await expect(page.getByTestId("workbench-plugins")).toBeVisible();
    await page.waitForTimeout(400);

    const geometry = await page.locator(".workbench-toolbar").evaluate((el) => {
      const box = (sel: string) => {
        const n = el.querySelector(sel);
        if (!n) return null;
        const b = n.getBoundingClientRect();
        return { x: b.x, right: b.right, y: b.y, bottom: b.bottom };
      };
      const tb = el.getBoundingClientRect();
      return {
        bar: { x: tb.x, right: tb.right },
        scrollW: el.scrollWidth,
        clientW: el.clientWidth,
        files: box('[data-test="workbench-files-toggle"]'),
        more: box('[data-test="workbench-more-toggle"]'),
        newBtn: box('[data-test="workbench-new"]'),
        filesPanel: document.querySelector('[data-test="workbench-files"]')?.getBoundingClientRect().toJSON(),
        pluginsPanel: document.querySelector('[data-test="workbench-plugins"]')?.getBoundingClientRect().toJSON(),
      };
    });
    console.log(width, JSON.stringify(geometry));
    // Docking above the topbar is the narrow-width treatment; at 1440 the panels
    // are in flow by design. What must always hold: the bar never clips and the
    // page never gains a horizontal scrollbar.
    expect(geometry.scrollW).toBeLessThanOrEqual(geometry.clientW + 1);
    expect(insideBar(geometry.files, geometry.bar)).toBe(true);
    expect(insideBar(geometry.more, geometry.bar)).toBe(true);
    expect(insideBar(geometry.newBtn, geometry.bar)).toBe(true);
    if (width < 1440) {
      expect(geometry.filesPanel.y).toBeGreaterThanOrEqual(geometry.files!.bottom - 1);
      expect(geometry.pluginsPanel.y).toBeGreaterThanOrEqual(geometry.newBtn!.bottom - 1);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(1);

    await page.getByTestId("workbench-files-toggle").click();
    await page.keyboard.press("Escape");
    await page.waitForTimeout(250);
  }
});

test("opens the cheat sheet with Ctrl+/ while the menu is open and returns focus to the toggle", async ({ page }) => {
  test.skip(isMobile(), "desktop topbar");
  await page.setViewportSize({ width: 1440, height: 900 });
  await boot(page);
  await openThread(page, "t1");
  await openMore(page);
  await page.keyboard.press("Control+Slash");
  await expect(page.getByTestId("workbench-more-menu")).toHaveCount(0);
  await expect(page.getByTestId("shortcut-cheatsheet-dialog")).toBeVisible();
  await expect(page.getByTestId("shortcut-cheatsheet-close")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("shortcut-cheatsheet-dialog")).toHaveCount(0);
  await expect(page.getByTestId("workbench-more-toggle")).toBeFocused();
});
