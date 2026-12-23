import { test, expect, openMobileActions } from "./fixtures";
import type { Page } from "@playwright/test";

async function boot(page: Page): Promise<void> {
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await expect(page.getByTestId("workbench-shell")).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId("thread-row-t1")).toBeAttached();
}

async function openThread(page: Page): Promise<void> {
  if (test.info().project.name.includes("mobile")) {
    const sidebar = page.getByTestId("workbench-sidebar-host");
    if (!(await sidebar.getAttribute("class"))?.includes("is-open")) {
      await openMobileActions(page);
      await page.getByTestId("workbench-sidebar-toggle").click();
    }
  }
  await page.getByTestId("thread-row-t1").locator(".thread-row-main").click();
  await expect(page.getByTestId("thread-title")).toHaveText("Ship the release");
}

test("renders structured trace cards and follows new messages only at the bottom", async ({ page, hub }) => {
  await boot(page);
  await openThread(page);

  hub.emitThread("t1", "trace", { stream: { type: "prompt.thought", text: "Inspecting the release" } });
  hub.emitThread("t1", "trace", { stream: { type: "prompt.tool_event", event: { toolCallId: "tool-1", title: "Read CHANGELOG.md", kind: "read", status: "success", rawInput: { path: "CHANGELOG.md" }, rawOutput: { content: "1.0.0" } } } });
  hub.emitThread("t1", "trace", { stream: { type: "prompt.plan", entries: [{ content: "Stage release", status: "completed" }, { content: "Ship it", status: "in_progress" }] } });

  // Work process starts folded: open it explicitly before inspecting the cards.
  const divider = page.getByTestId("timeline-work-divider").first();
  await expect(divider).toBeVisible();
  await divider.click();
  await expect(divider).toHaveAttribute("aria-expanded", "true");

  await expect(page.getByTestId("reasoning-toggle")).toBeVisible();
  await expect(page.getByTestId("tool-call-panel")).toBeVisible();
  await expect(page.getByTestId("plan-panel")).toBeVisible();
  await expect(page.getByTestId("thread-timeline")).not.toContainText("\"prompt.tool_event\"");
  await expect(page.getByTestId("thread-composer-text")).toBeVisible();

  for (let index = 0; index < 30; index += 1) {
    hub.emitThread("t1", "message", { text: `History line ${index}`, role: "assistant" });
  }
  await expect(page.getByTestId("thread-timeline")).toContainText("History line 29");

  const timeline = page.getByTestId("thread-timeline");
  await expect.poll(() => timeline.evaluate((element) => element.scrollHeight > element.clientHeight + 100)).toBe(true);
  await page.waitForTimeout(150);
  const scrollTo = async (top: number): Promise<void> => {
    await timeline.evaluate((element, value) => {
      element.scrollTop = value;
      element.dispatchEvent(new Event("scroll"));
    }, top);
  };

  // Settle at the live bottom once the bulk history arrives, clearing any unread.
  await scrollTo(999999);
  await expect(page.getByTestId("jump-latest")).toHaveCount(0);

  // Reading upward must not raise the disc; a trace frame must not invent unread.
  await scrollTo(0);
  await expect(page.getByTestId("jump-latest")).toHaveCount(0);
  // Reading away from the bottom retires the disc but keeps the bottom scrim.
  await expect(page.locator(".jump-scrim")).toBeVisible();
  hub.emitThread("t1", "trace", { stream: { type: "prompt.thought", text: "A trace must not count as a new message" } });
  await page.waitForTimeout(150);
  await expect(page.getByTestId("jump-latest")).toHaveCount(0);
  expect(await timeline.evaluate((element) => element.scrollTop)).toBe(0);

  // New messages away from the bottom expose the unread corner badge; jump clears it.
  hub.emitThread("t1", "message", { text: "One unread message", role: "assistant" });
  await expect(page.getByTestId("jump-latest-count")).toContainText("1");
  await expect(page.getByTestId("jump-latest")).toHaveAttribute("title", "1 new message · Back to bottom");
  await expect(page.getByTestId("jump-latest")).toHaveAttribute("aria-label", "1 new message · Back to bottom");
  await page.getByTestId("jump-latest").click();
  await expect(page.getByTestId("jump-latest")).toBeHidden();
  await expect.poll(() => timeline.evaluate((element) => element.scrollHeight - element.clientHeight - element.scrollTop)).toBeLessThan(5);

  // Up again, then a real downward delta (> 1px) reveals the pure icon disc.
  await scrollTo(0);
  await expect(page.getByTestId("jump-latest")).toHaveCount(0);
  await scrollTo(160);
  const disc = page.getByTestId("jump-latest");
  await expect(disc).toBeVisible();
  await expect(page.locator(".jump-scrim")).toBeVisible();
  await expect(disc).toHaveText("");
  await expect(disc.locator("svg")).toHaveCount(1);
  await expect(disc).toHaveAttribute("title", "Back to bottom");
  await expect(disc).toHaveAttribute("aria-label", "Back to bottom");
  await expect(disc.locator('[data-test="jump-latest-label"]')).toHaveCount(0);
});

test("a real mouse wheel down reveals the jump disc and scrim after reading up", async ({ page, hub }) => {
  await boot(page);
  await openThread(page);
  for (let index = 0; index < 30; index += 1) {
    hub.emitThread("t1", "message", { text: `Wheel history line ${index}`, role: "assistant" });
  }
  await expect(page.getByTestId("thread-timeline")).toContainText("Wheel history line 29");

  const timeline = page.getByTestId("thread-timeline");
  await expect.poll(() => timeline.evaluate((element) => element.scrollHeight > element.clientHeight + 300)).toBe(true);
  // Start pinned at the live bottom so the wheel has room to read upward.
  await timeline.evaluate((element) => {
    element.scrollTop = element.scrollHeight;
    element.dispatchEvent(new Event("scroll"));
  });
  await expect(page.getByTestId("jump-latest")).toHaveCount(0);

  const box = await timeline.boundingBox();
  if (!box) throw new Error("timeline has no box");
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.wheel(0, -400);
  await expect.poll(() => timeline.evaluate((element) => element.scrollHeight - element.clientHeight - element.scrollTop)).toBeGreaterThan(100);
  await expect(page.getByTestId("jump-latest")).toHaveCount(0);
  await expect(page.locator(".jump-scrim")).toBeVisible();

  // +90 real Chromium wheel delta: the passive armAutoLoad callback runs after
  // scrollTop already advanced, so it must not re-base lastScrollTop.
  await page.mouse.wheel(0, 90);
  await expect(page.getByTestId("jump-latest")).toBeVisible();
  await expect(page.locator(".jump-scrim")).toBeVisible();
  const disc = page.getByTestId("jump-latest");
  await expect(disc).toHaveText("");
  await expect(disc.locator("svg")).toHaveCount(1);
  await expect(disc).toHaveAttribute("title", "Back to bottom");
  await expect(disc).toHaveAttribute("aria-label", "Back to bottom");
});
