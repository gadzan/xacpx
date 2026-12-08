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
  await timeline.evaluate((element) => {
    element.scrollTop = 0;
    element.dispatchEvent(new Event("scroll"));
  });
  await expect(page.getByTestId("jump-latest")).toBeVisible();

  // Settle the reading state at zero unread, then scroll up again.
  await page.getByTestId("jump-latest").click();
  await expect(page.getByTestId("jump-latest")).toBeHidden();
  await timeline.evaluate((element) => {
    element.scrollTop = 0;
    element.dispatchEvent(new Event("scroll"));
  });
  await expect(page.getByTestId("jump-latest-label")).toContainText(/Latest|Bottom|底部/i);

  hub.emitThread("t1", "trace", { stream: { type: "prompt.thought", text: "A trace must not count as a new message" } });
  await page.waitForTimeout(150);
  await expect(page.getByTestId("jump-latest-label")).toBeVisible();
  expect(await timeline.evaluate((element) => element.scrollTop)).toBe(0);

  hub.emitThread("t1", "message", { text: "One unread message", role: "assistant" });
  await expect(page.getByTestId("jump-latest-count")).toContainText("1");

  await page.getByTestId("jump-latest").click();
  await expect(page.getByTestId("jump-latest")).toBeHidden();
  await expect.poll(() => timeline.evaluate((element) => element.scrollHeight - element.clientHeight - element.scrollTop)).toBeLessThan(5);
});
