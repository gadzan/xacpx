import { test, expect, openMobileActions } from "./fixtures";
import type { Page } from "@playwright/test";

const NOW = "2026-12-04T00:00:00.000Z";

function topicThread(id: string, title: string) {
  return {
    id,
    kind: "topic",
    parentThreadId: "t2",
    status: "active",
    title,
    workspaceId: "w1",
    executionInstanceId: "local",
    executionDriver: "claude",
    switchTarget: { agent: "claude" },
    clearEpoch: 0,
    nextSeq: 0,
    revision: 1,
    createdAt: NOW,
    updatedAt: NOW,
  };
}

/** Worktree payloads so the sheet can be opened and dragged like a real user. */
async function mockWave3(page: Page): Promise<void> {
  await page.route((url) => new URL(url).pathname === "/api/rpc", async (route) => {
    const body = JSON.parse(route.request().postData() ?? "{}") as { name?: string; input?: Record<string, unknown> };
    const name = body.name ?? "";
    const input = body.input ?? {};
    const reply = (data: unknown) => route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ok: true, data }),
    });

    if (name === "plugin.usage.get") {
      return reply({ usage: { contextTokens: 800, contextWindow: 2000, cost: { amount: 0.125, currency: "USD" } } });
    }
    if (name === "plugin.topics.list") {
      return reply({
        topics: [
          { threadId: "topic-a", title: "Parser cleanup", archived: false, workspaceId: "w1", activeTurnCount: 1, pendingApprovals: 0, lastActiveAt: NOW },
          { threadId: "topic-old", title: "Old notes", archived: true, workspaceId: "w1", activeTurnCount: 0, pendingApprovals: 0, lastActiveAt: NOW },
        ],
      });
    }
    if (name === "plugin.topic.create") {
      return reply({ thread: topicThread("topic-new", "New topic"), members: [] });
    }
    if (name === "plugin.topics.impact") {
      return reply({
        activeTurnCount: 0,
        eventCount: 12,
        messageCount: 6,
        childTopicCount: 0,
        attachmentCount: 2,
        worktree: { bound: true, path: "/repo/.worktrees/topic-a", exists: true, workspaceKind: "registered" },
      });
    }
    if (name === "plugin.worktree.status") {
      return reply({
        isGit: true,
        bound: true,
        path: "/repo/.worktrees/t2",
        branch: "feat/review",
        baseBranch: "main",
        dirtyFiles: ["src/a.ts"],
        conflicts: [],
        ahead: 2,
        behind: 1,
        merging: false,
      });
    }
    if (name === "plugin.worktree.mergePreview") {
      return reply({ clean: true, targetBranch: "main", changedFiles: ["src/a.ts"], conflicts: [] });
    }
    if (name === "turns.runs.list") {
      return reply({ items: [{ id: "run-1", threadId: String(input.threadId), state: "terminal", source: "prompt", routingGeneration: 0, createdAt: NOW, updatedAt: NOW }] });
    }
    if (name === "plugin.trace.runDetail") {
      return reply({
        detail: {
          turn: { id: "run-1", threadId: String(input.threadId), status: "running", createdAt: NOW, updatedAt: NOW, durationMs: 1200 },
          members: [{ workItemId: "w1", memberId: "m1", name: "Reviewer", role: "lead", round: 1, status: "running", attempts: [] }],
          toolSteps: [{ toolCallId: "tool-1", isSubagent: false, toolName: "Read file", kind: "read", status: "completed", summary: "src/a.ts" }],
          pendingInteractions: [],
        },
      });
    }
    if (name === "plugin.trace.subagents") {
      return reply({
        subagents: [{ toolCallId: "sub-1", title: "Scout", status: "running", depth: 1, steps: [] }],
        sessions: [{ threadId: "topic-a", title: "Parser cleanup", status: "active", updatedAt: NOW }],
      });
    }
    if (name === "threads.fork") {
      return reply({ thread: { ...topicThread("fork-1", "Ship the release (fork)"), parentThreadId: "t1" } });
    }
    if (name === "threads.get" && (input.threadId === "topic-a" || input.threadId === "topic-new")) {
      return reply({ thread: topicThread(String(input.threadId), input.threadId === "topic-new" ? "New topic" : "Parser cleanup") });
    }
    if (name === "threads.get" && input.threadId === "fork-1") {
      return reply({ thread: { ...topicThread("fork-1", "Ship the release fork"), parentThreadId: undefined } });
    }
    if (name === "threads.update" && input.threadId === "fork-1") {
      return reply({ thread: { ...topicThread("fork-1", String(input.title ?? "Ship the release fork")), parentThreadId: undefined } });
    }
    if (name === "threads.timeline.get" && (input.threadId === "topic-a" || input.threadId === "topic-new" || input.threadId === "fork-1")) {
      return reply({ events: [], hasMore: false, clearEpoch: 0, revision: 1 });
    }
    return route.fallback();
  });
}

function mobile(): boolean {
  return test.info().project.name.includes("mobile");
}

async function boot(page: Page): Promise<void> {
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await expect(page.getByTestId("workbench-shell")).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId("thread-row-t1")).toBeAttached();
}

async function conversationActions(page: Page) {
  if (!mobile()) return page.getByTestId("thread-header");
  await openMobileActions(page);
  return page.getByTestId("mobile-session-details-sheet");
}

async function openThread(page: Page, id: string): Promise<void> {
  if (mobile()) {
    const sidebar = page.getByTestId("workbench-sidebar-host");
    if (!(await sidebar.getAttribute("class"))?.includes("is-open")) {
      await (await conversationActions(page)).getByTestId("workbench-sidebar-toggle").click();
      await expect(sidebar).toHaveClass(/is-open/);
    }
  }
  const row = page.getByTestId(`thread-row-${id}`);
  await expect(row).toBeVisible();
  await row.locator(".thread-row-main").click();
  await expect(page.getByTestId("thread-title")).toHaveText(id === "t1" ? "Ship the release" : "Review the diff");
}

/** Desktop folds low-frequency actions into the `···` menu; the mobile sheet lists them directly. */
async function pickAction(page: Page, testId: string): Promise<void> {
  if (mobile()) {
    await (await conversationActions(page)).getByTestId(testId).click();
    return;
  }
  await page.getByTestId("thread-more-toggle").click();
  await expect(page.getByTestId("thread-more-menu")).toBeVisible();
  await page.getByTestId(testId).click();
}

test("switches to a topic, creates a new one, and shows the worktree status", async ({ page }) => {
  await mockWave3(page);
  await boot(page);
  await openThread(page, "t2");

  const actions = await conversationActions(page);
  await actions.getByTestId("topic-switcher-trigger").click();
  await expect(actions.getByTestId("topic-item-topic-a")).toContainText("Parser cleanup");
  const tabsBefore = await page.getByTestId("workbench-window-tab").count();
  await actions.getByTestId("topic-item-topic-a").click();
  await expect(page.getByTestId("thread-title")).toHaveText("Parser cleanup");
  // TOPIC-008: switching topics stays inside the Bot tab — no new window tab.
  await expect(page.getByTestId("workbench-window-tab")).toHaveCount(tabsBefore);

  const topicActions = await conversationActions(page);
  await topicActions.getByTestId("topic-switcher-trigger").click();
  await topicActions.getByTestId("topic-new").click();
  await topicActions.getByTestId("topic-new-input").press("Enter");
  await expect(page.getByTestId("thread-title")).toHaveText("New topic");
  await expect(page.getByTestId("workbench-window-tab")).toHaveCount(tabsBefore);

  await openThread(page, "t2");
  await pickAction(page, "thread-worktree");
  await expect(page.getByTestId("worktree-status")).toContainText("/repo/.worktrees/t2");
  await expect(page.getByTestId("worktree-dirty")).toContainText("src/a.ts");
});

test("drags the mobile worktree sheet by the grabber and springs back below the threshold", async ({ page }) => {
  test.skip(!mobile(), "touch sheet gesture");
  await mockWave3(page);
  await boot(page);
  await openThread(page, "t2");
  await pickAction(page, "thread-worktree");
  const panel = page.getByTestId("thread-worktree-panel");
  await expect(panel).toBeVisible();
  // Let the entrance finish so `before` is the resting top, not the flying sheet.
  await page.waitForTimeout(400);

  const grabber = page.getByTestId("thread-worktree-grabber");
  const box = await grabber.boundingBox();
  expect(box).not.toBeNull();
  const cx = box!.x + box!.width / 2;
  const cy = box!.y + box!.height / 2;

  // Dispatch the same pointer sequence a finger produces on the way down.
  /** Real rendered displacement of the panel top edge for a given drag depth. */
  const dragBy = async (dy: number): Promise<number> => {
    const before = (await panel.boundingBox())!.y;
    await grabber.evaluate((el, args) => {
      const { type, x, y } = args as { type: string; x: number; y: number };
      el.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 7, pointerType: "touch", isPrimary: true, clientX: x, clientY: y, button: 0 }));
    }, { type: "pointerdown", x: cx, y: cy });
    const steps = 6;
    for (let i = 1; i <= steps; i++) {
      await grabber.evaluate((el, args) => {
        const { x, y } = args as { x: number; y: number };
        el.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, cancelable: true, pointerId: 7, pointerType: "touch", isPrimary: true, clientX: x, clientY: y, button: 0 }));
      }, { x: cx, y: cy + (dy * i) / steps });
    }
    const mid = (await panel.boundingBox())!.y;
    await panel.evaluate((el) => {
      const value = getComputedStyle(el).getPropertyValue("--thread-worktree-drag-y").trim();
      (window as unknown as { __dragY?: string }).__dragY = value;
    });
    await grabber.evaluate((el, args) => {
      const { x, y } = args as { x: number; y: number };
      el.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, cancelable: true, pointerId: 7, pointerType: "touch", isPrimary: true, clientX: x, clientY: y, button: 0 }));
    }, { x: cx, y: cy + dy });
    return mid - before;
  };

  // A 40px finger drag moves the panel ~40px (a second summed channel would double it).
  const moved = await dragBy(40);
  expect(Math.abs(moved - 40)).toBeLessThanOrEqual(8);
  await expect(panel).toBeVisible();
  await page.waitForTimeout(400);
  await expect(panel).toBeVisible();
  expect(await page.evaluate(() => (window as unknown as { __dragY?: string }).__dragY)).toBe("40px");
  // Release must not replay the rise entrance: the sheet is back at its rest top.
  const restTop = (await panel.boundingBox())!.y;
  await page.waitForTimeout(300);
  expect(Math.abs((await panel.boundingBox())!.y - restTop)).toBeLessThanOrEqual(2);

  // Past the dismissal threshold the sheet goes away.
  await dragBy(160);
  await expect(panel).toBeHidden();
});

test("keeps one mobile conversation bar and fits usage and both action groups in the details sheet", async ({ page }) => {
  test.skip(!mobile(), "phone-specific layout");
  await mockWave3(page);
  await boot(page);
  await openThread(page, "t1");

  const bar = page.getByTestId("mobile-session-bar");
  await expect(bar).toHaveCount(1);
  await expect(bar).toBeVisible();
  await expect(page.getByTestId("thread-header")).toBeHidden();
  await expect(page.getByTestId("thread-title")).toHaveText("Ship the release");
  const timeline = page.getByTestId("thread-timeline");
  const firstMessage = timeline.getByText("Release is staged.", { exact: true });
  expect((await timeline.boundingBox())!.y).toBe(0);
  await expect(firstMessage).toBeVisible();
  const barBox = await bar.boundingBox();
  expect((await firstMessage.boundingBox())!.y).toBeGreaterThanOrEqual(barBox!.y + barBox!.height);

  const sheet = await conversationActions(page);
  await expect(page.getByTestId("mobile-actions")).toHaveCount(0);
  const usage = sheet.getByTestId("mobile-session-usage-card");
  await expect(usage).toContainText("Ship the release");
  await expect(usage).toContainText("Context window");
  await expect(usage.getByTestId("usage-percent")).toHaveText("40%");
  await expect(usage.getByTestId("usage-cost")).toBeVisible();
  await expect(usage.getByTestId("mobile-session-kind")).toContainText("Session");
  await expect(usage.getByTestId("mobile-session-workspace")).toHaveText("/repo/xacpx");
  await expect(sheet.getByTestId("mobile-session-open").getByRole("button")).toHaveCount(9);
  await expect(sheet.getByTestId("mobile-session-conversation").getByTestId("thread-delete")).toBeVisible();
  const overflow = await sheet.evaluate((el) => {
    const body = el.querySelector(".mobile-sheet-body")!;
    return body.scrollWidth - body.clientWidth;
  });
  expect(overflow).toBe(0);
});

test("forks at a timeline message and shows the source on the new topic", async ({ page }) => {
  await mockWave3(page);
  await boot(page);
  await openThread(page, "t1");
  await page.getByTestId("timeline-fork").first().click();
  await expect(page.getByTestId("fork-topic-dialog")).toBeVisible();
  await expect(page.getByTestId("fork-topic-title")).toHaveValue("Ship the release fork");
  await page.getByTestId("fork-topic-submit").click();
  await expect(page.getByTestId("thread-title")).toHaveText("Ship the release fork");
  await expect(page.getByTestId("thread-fork-origin")).toContainText("Ship the release");
});

test("opens run detail and the subagent tree, and previews delete impact", async ({ page }) => {
  await mockWave3(page);
  await boot(page);
  await openThread(page, "t1");

  await pickAction(page, "thread-delete");
  await expect(page.getByTestId("mobile-session-details-sheet")).toHaveCount(0);
  await expect(page.getByTestId("thread-impact-dialog")).toBeVisible();
  await expect(page.getByTestId("impact-unavailable")).toBeVisible();
  await page.getByTestId("impact-cancel").click();

  if (mobile()) await page.getByTestId("mobile-more").focus();
  await pickAction(page, "thread-trace-open");
  const trace = page.getByTestId("trace-overlay-drawer");
  await expect(trace).toBeVisible();
  if (mobile()) await expect(trace.getByTestId("sheet-close")).toBeFocused();
  await expect(page.getByTestId("conversation-run-detail")).toContainText("Read file");
  await page.getByTestId("trace-subagents-open").click();
  await expect(page.getByTestId("subagent-step-card")).toContainText("Scout");
  await page.getByTestId("subagent-trace-close").click();
  await expect(page.getByTestId("subagent-trace-dialog")).toBeHidden();
  if (mobile()) {
    await trace.getByTestId("sheet-close").click();
    await expect(trace).toBeHidden();
    await expect(page.getByTestId("mobile-more")).toBeFocused();
  }
});
