import { test, expect, openMobileActions } from "./fixtures";
import type { Page } from "@playwright/test";

/**
 * TOPIC-008 dual-project E2E: in-place topic switching inside the Bot tab,
 * lightweight inline create + untitled placeholder live replacement, row
 * inline management (rename/archive/unarchive/new-tab), archive-current
 * fallback to the parent, and parent Bot avatar inheritance.
 * All topic state flows through the dynamic MockHub helpers
 * (seedTopics / emitTopicUpdated) — no per-spec route interception.
 */
async function boot(page: Page): Promise<void> {
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await expect(page.getByTestId("workbench-shell")).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId("thread-row-t1")).toBeAttached();
}
async function openBot(page: Page, id: string, title: RegExp): Promise<void> {
  await page.getByTestId(`thread-row-${id}`).locator(".thread-row-main").click();
  await expect(page.getByTestId("thread-title")).toHaveText(title);
}
async function openTopics(page: Page): Promise<void> {
  if (test.info().project.name.includes("mobile")) await openMobileActions(page);
  await page.getByTestId("topic-switcher-trigger").click();
}
async function tabCount(page: Page): Promise<number> {
  return page.getByTestId("workbench-window-tab").count();
}

test.describe("in-place switching", () => {
  test("clicking a topic row switches inside the Bot tab without growing the tab strip", async ({ page, hub }) => {
    test.skip(test.info().project.name.includes("mobile"), "desktop tab strip");
    hub.seedTopics("t2", [
      { threadId: "topic-a", title: "Parser cleanup" },
      { threadId: "topic-b", title: "Release notes" },
    ]);
    await boot(page);
    await openBot(page, "t2", /Review the diff/);
    const before = await tabCount(page);
    await openTopics(page);
    await expect(page.getByTestId("topic-item-topic-a")).toContainText("Parser cleanup");
    await page.getByTestId("topic-item-topic-a").locator(".topic-row-title").click();
    await expect(page.getByTestId("thread-title")).toHaveText("Parser cleanup");
    expect(await tabCount(page)).toBe(before);
    const active = page.locator('[data-test="workbench-window-tab"][data-active="true"]');
    await expect(active).toContainText("Review the diff");
    await expect(active).toContainText("Parser cleanup");
  });

  test("return-to-parent and switch-back keep one tab per Bot", async ({ page, hub }) => {
    test.skip(test.info().project.name.includes("mobile"), "desktop tab strip");
    hub.seedTopics("t2", [{ threadId: "topic-a", title: "Parser cleanup" }]);
    await boot(page);
    await openBot(page, "t2", /Review the diff/);
    await openTopics(page);
    await page.getByTestId("topic-item-topic-a").locator(".topic-row-title").click();
    await expect(page.getByTestId("thread-title")).toHaveText("Parser cleanup");
    await openTopics(page);
    await page.getByTestId("topic-return-parent").click();
    await expect(page.getByTestId("thread-title")).toHaveText("Review the diff");
    expect(await tabCount(page)).toBe(1);
  });
});

test.describe("lightweight create + placeholder", () => {
  test("named inline create switches in place; blank create shows placeholder then live-renames", async ({ page, hub }) => {
    test.skip(test.info().project.name.includes("mobile"), "desktop tab strip");
    hub.seedTopics("t2", []);
    await boot(page);
    await openBot(page, "t2", /Review the diff/);
    const before = await tabCount(page);

    // Named create: click expands inline row only (no RPC yet), fill + Enter.
    await openTopics(page);
    await page.getByTestId("topic-new").click();
    await expect(page.getByTestId("topic-new-input")).toBeVisible();
    await expect(page.getByTestId("topic-new-input")).toHaveAttribute("placeholder", /auto-name/);
    await page.getByTestId("topic-new-input").fill("Release checklist");
    await page.getByTestId("topic-new-input").press("Enter");
    await expect(page.getByTestId("thread-title")).toHaveText("Release checklist");
    expect(await tabCount(page)).toBe(before);
    const created = hub.calls.filter((c) => c.name === "plugin.topic.create").at(-1);
    expect(created?.input).toMatchObject({ parentThreadId: "t2", title: "Release checklist" });

    // Blank create -> untitled placeholder, composer focused.
    await openTopics(page);
    await page.getByTestId("topic-new").click();
    await page.getByTestId("topic-new-input").press("Enter");
    await expect(page.getByTestId("thread-title")).toHaveText(/新话题|New topic/);
    const untitledCreate = hub.calls.filter((c) => c.name === "plugin.topic.create").at(-1);
    expect(untitledCreate?.input).toEqual({ parentThreadId: "t2" });
    await expect(page.getByTestId("thread-composer-text")).toBeFocused();

    // Auto-title lands via thread.updated: header + tab subtitle replace in place.
    const untitledId = String((untitledCreate?.input as { threadId?: string } | undefined)?.threadId ?? "");
    void untitledId;
    const topicIds = hub.calls.filter((c) => c.name === "plugin.topics.list");
    expect(topicIds.length).toBeGreaterThan(0);
    // The created untitled topic id is the newest topic-* thread; ask the hub
    // by renaming every pending topic the list exposes is overkill — instead
    // read it from the tab subtitle flow: emit for the thread the shell opened
    // by peeking at recent storage is brittle, so drive the known id pattern:
    const pending = (await page.evaluate(() => {
      const raw = localStorage.getItem("xacpx.windowTabs.v1.local");
      return raw ? (JSON.parse(raw) as { tabs: Array<{ activeTopicId?: string }> }).tabs : [];
    }));
    const activeTopicId = pending.find((tab) => tab.activeTopicId)?.activeTopicId;
    expect(activeTopicId).toBeTruthy();
    hub.emitTopicUpdated(activeTopicId!, "Auto named topic");
    await expect(page.getByTestId("thread-title")).toHaveText("Auto named topic", { timeout: 5_000 });
  });

  test("Escape in the inline row cancels with zero create calls", async ({ page, hub }) => {
    hub.seedTopics("t2", []);
    await boot(page);
    await openBot(page, "t2", /Review the diff/);
    await openTopics(page);
    await page.getByTestId("topic-new").click();
    await page.getByTestId("topic-new-input").fill("draft");
    await page.getByTestId("topic-new-input").press("Escape");
    await expect(page.getByTestId("topic-new-input")).toBeHidden();
    expect(hub.calls.filter((c) => c.name === "plugin.topic.create")).toHaveLength(0);
  });
});

test.describe("row inline management", () => {
  test("rename via pencil submits threads.update in place", async ({ page, hub }) => {
    hub.seedTopics("t2", [{ threadId: "topic-a", title: "Parser cleanup", revision: 3 }]);
    await boot(page);
    await openBot(page, "t2", /Review the diff/);
    await openTopics(page);
    await page.getByTestId("topic-item-topic-a").hover();
    await page.waitForTimeout(300);
    await page.getByTestId("topic-rename-topic-a").click();
    const input = page.getByTestId("topic-rename-input-topic-a");
    await expect(input).toBeVisible();
    await input.fill("Parser v2");
    await input.press("Enter");
    await expect(page.getByTestId("topic-item-topic-a")).toContainText("Parser v2");
    const call = hub.calls.find((c) => c.name === "threads.update");
    expect(call?.input).toMatchObject({ threadId: "topic-a", title: "Parser v2", expectedRevision: 3 });
  });

  test("archiving the current topic falls back to the parent Bot main conversation", async ({ page, hub }) => {
    test.skip(test.info().project.name.includes("mobile"), "desktop tab strip");
    hub.seedTopics("t2", [{ threadId: "topic-a", title: "Parser cleanup", revision: 2 }]);
    await boot(page);
    await openBot(page, "t2", /Review the diff/);
    await openTopics(page);
    await page.getByTestId("topic-item-topic-a").locator(".topic-row-title").click();
    await expect(page.getByTestId("thread-title")).toHaveText("Parser cleanup");
    await openTopics(page);
    await page.getByTestId("topic-item-topic-a").hover();
    await page.waitForTimeout(300);
    await page.getByTestId("topic-archive-topic-a").click();
    await expect(page.getByTestId("thread-title")).toHaveText("Review the diff", { timeout: 8_000 });
    expect(await tabCount(page)).toBe(1);
    const call = hub.calls.find((c) => c.name === "threads.archive");
    expect(call?.input).toMatchObject({ threadId: "topic-a", archived: true });
  });

  test("open-in-new-tab is the only path that grows the tab strip", async ({ page, hub }) => {
    test.skip(test.info().project.name.includes("mobile"), "desktop tab strip");
    hub.seedTopics("t2", [{ threadId: "topic-a", title: "Parser cleanup" }]);
    await boot(page);
    await openBot(page, "t2", /Review the diff/);
    const before = await tabCount(page);
    await openTopics(page);
    await page.getByTestId("topic-item-topic-a").hover();
    await page.waitForTimeout(300);
    await page.getByTestId("topic-newtab-topic-a").click();
    await expect(page.getByTestId("thread-title")).toHaveText("Parser cleanup");
    expect(await tabCount(page)).toBe(before + 1);
  });
});

test.describe("topic tab identity", () => {
  test("topic tab keeps the Bot identity and never draws the Hash glyph", async ({ page, hub }) => {
    test.skip(test.info().project.name.includes("mobile"), "desktop tab strip");
    hub.seedTopics("t2", [{ threadId: "topic-a", title: "Parser cleanup" }]);
    await boot(page);
    await openBot(page, "t2", /Review the diff/);
    await openTopics(page);
    await page.getByTestId("topic-item-topic-a").locator(".topic-row-title").click();
    await expect(page.getByTestId("thread-title")).toHaveText("Parser cleanup");
    // Group topic: header keeps the group stack; the window tab carries the
    // Bot name as its title with the topic as a subtitle (TOPIC-001 1.1).
    const active = page.locator('[data-test="workbench-window-tab"][data-active="true"]');
    await expect(active).toContainText("Review the diff");
    await expect(active).toContainText("Parser cleanup");
    const hashCount = await page.locator('[data-test="workbench-window-tab"] svg.lucide-hash').count();
    expect(hashCount).toBe(0);
  });
});
