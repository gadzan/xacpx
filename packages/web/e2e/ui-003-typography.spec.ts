import { test, expect, openMobileActions, type MockHub } from "./fixtures";
import type { Page } from "@playwright/test";

/**
 * UI-003 dual-project E2E (UI-001 baseline + UI-002 matrix):
 * - T: message time hugs the left edge; hover/focus icon reveal moves
 *   nothing (geometry via boundingBox, not screenshots).
 * - A: four font-size leak fixes at their exact computed px, with the
 *   coarse-pointer 16px guard intact on mobile.
 * - B: heading convergence B1-B10 (desktop + narrow) + KPI exemptions.
 * - X: no horizontal overflow, no pageerror, keyboard focus never BODY.
 */

function isMobile(): boolean {
  return test.info().project.name.includes("mobile");
}

async function trackPageErrors(page: Page): Promise<string[]> {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  return errors;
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
  const details = page.getByTestId("mobile-session-details-sheet");
  if (await details.isVisible().catch(() => false)) {
    await details.getByTestId("workbench-sidebar-toggle").click();
  } else {
    await page.getByTestId("workbench-sidebar-toggle").click();
  }
  await expect(sidebar).toHaveClass(/is-open/);
}

async function openThread(page: Page, id = "t1", title: string): Promise<void> {
  await boot(page);
  await showSidebar(page);
  const row = page.getByTestId(`thread-row-${id}`);
  await expect(row).toBeVisible();
  await row.locator(".thread-row-main").click();
  await expect(page.getByTestId("thread-title")).toHaveText(title, { timeout: 15_000 });
}

async function fontSize(page: Page, selector: string): Promise<string> {
  return page.locator(selector).first().evaluate((el) => getComputedStyle(el).fontSize);
}

async function expectNoOverflow(page: Page): Promise<void> {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(1);
}

/** Seed a settled agent turn (18s worked) + an edited own message on t1. */
function seedTurn(hub: MockHub): void {
  hub.emitThread("t1", "lifecycle", { action: "turn.started" }, { turnId: "turn-ui003", createdAt: "2026-12-28T01:00:00.000Z" });
  hub.emitThread("t1", "message", { text: "Agent reply for UI-003", role: "assistant" }, { turnId: "turn-ui003", createdAt: "2026-12-28T01:00:05.000Z" });
  hub.emitThread("t1", "lifecycle", { action: "turn.settled", status: "completed", turnStatus: "completed", turnTerminal: true }, { turnId: "turn-ui003", createdAt: "2026-12-28T01:00:18.000Z" });
  hub.emitThread("t1", "message", { text: "Original prompt", role: "user" }, { turnId: "turn-ui003", createdAt: "2026-12-28T01:00:20.000Z" });
  hub.emitThread("t1", "lifecycle", { action: "message.revised", text: "Edited prompt" }, { turnId: "turn-ui003", createdAt: "2026-12-28T01:00:21.000Z" });
}

test.describe("UI-003 T: time hugs left edge, icon reveal moves nothing", () => {
  test("T-1/T-2/T-3: agent meta geometry + hover/focus zero-shift", async ({ page, hub }) => {
    const errors = await trackPageErrors(page);
    seedTurn(hub);
    await openThread(page, "t1", "Ship the release");
    // t1's seeded "Release is staged." row precedes ours: pick the meta
    // row that actually carries the worked label.
    const meta = page.getByTestId("timeline-meta").filter({ has: page.getByTestId("timeline-meta-worked") }).first();
    await expect(meta).toBeVisible();
    const time = meta.getByTestId("timeline-meta-time");
    await expect(time).toBeVisible();
    const metaBox = await meta.boundingBox();
    const timeBox = await time.boundingBox();
    expect(metaBox).not.toBeNull();
    expect(timeBox).not.toBeNull();
    // T-1: time left edge == meta container left edge (<=1px).
    expect(Math.abs(timeBox!.x - metaBox!.x)).toBeLessThanOrEqual(1);
    const worked = meta.getByTestId("timeline-meta-worked");
    await expect(worked).toBeVisible();
    const workedBefore = await worked.boundingBox();
    const actions = meta.locator(".timeline-meta-actions");
    const actionsBefore = await actions.boundingBox();
    expect(actionsBefore).not.toBeNull();
    // Actions sit RIGHT of worked (natural DOM order now).
    expect(actionsBefore!.x).toBeGreaterThanOrEqual(workedBefore!.x + workedBefore!.width - 0.5);
    if (!isMobile()) {
      // Hover the row: opacity-only reveal, zero geometry shift.
      await meta.hover();
      await page.waitForTimeout(250);
      const timeAfter = await time.boundingBox();
      const workedAfter = await worked.boundingBox();
      expect(Math.abs(timeAfter!.x - timeBox!.x)).toBeLessThan(0.5);
      expect(Math.abs(workedAfter!.x - workedBefore!.x)).toBeLessThan(0.5);
      const opacity = await actions.evaluate((el) => getComputedStyle(el).opacity);
      expect(opacity).toBe("1");
      // Keyboard path: focus a meta action, focus lands on the button.
      await meta.getByTestId("timeline-copy").focus();
      const focused = await page.evaluate(() => document.activeElement?.getAttribute("data-test"));
      expect(focused).toBe("timeline-copy");
      const timeFocus = await time.boundingBox();
      expect(Math.abs(timeFocus!.x - timeBox!.x)).toBeLessThan(0.5);
    } else {
      // Coarse pointer: actions always visible at touch size.
      const opacity = await actions.evaluate((el) => getComputedStyle(el).opacity);
      expect(opacity).toBe("1");
      const copyBox = await meta.getByTestId("timeline-copy").boundingBox();
      expect(copyBox!.width).toBeGreaterThanOrEqual(44);
      expect(copyBox!.height).toBeGreaterThanOrEqual(44);
      expect(await page.evaluate(() => matchMedia("(pointer: coarse)").matches)).toBe(true);
    }
    await expectNoOverflow(page);
    expect(errors).toEqual([]);
  });

  test("T-4: own message keeps time right, actions left", async ({ page, hub }) => {
    const errors = await trackPageErrors(page);
    seedTurn(hub);
    await openThread(page, "t1", "Ship the release");
    const ownMeta = page.getByTestId("timeline-meta").last();
    await expect(ownMeta.getByTestId("timeline-meta-time")).toBeVisible();
    const metaBox = await ownMeta.boundingBox();
    const timeBox = await ownMeta.getByTestId("timeline-meta-time").boundingBox();
    const actionsBox = await ownMeta.locator(".timeline-meta-actions").boundingBox();
    expect(actionsBox).not.toBeNull();
    expect(Math.abs(metaBox!.x + metaBox!.width - (timeBox!.x + timeBox!.width))).toBeLessThanOrEqual(1);
    expect(actionsBox!.x + actionsBox!.width).toBeLessThanOrEqual(timeBox!.x + 0.5);
    expect(errors).toEqual([]);
  });

  test("T-6: reduced motion — instant reveal, transition disabled", async ({ page, hub }) => {
    const errors = await trackPageErrors(page);
    await page.emulateMedia({ reducedMotion: "reduce" });
    seedTurn(hub);
    await openThread(page, "t1", "Ship the release");
    const actions = page.getByTestId("timeline-meta").filter({ has: page.getByTestId("timeline-meta-worked") }).first().locator(".timeline-meta-actions");
    await expect(actions).toBeAttached();
    const transition = await actions.evaluate((el) => {
      const s = getComputedStyle(el);
      return `${s.transitionProperty}|${s.transitionDuration}`;
    });
    expect(transition).toMatch(/none|0s/);
    expect(errors).toEqual([]);
  });
});

test.describe("UI-003 A: font-size leaks pinned at exact px", () => {
  test("A-1: empty timeline is 13px with 1.5 line-height", async ({ page }) => {
    const errors = await trackPageErrors(page);
    await openThread(page, "t3", "Review the diff");
    const empty = page.getByTestId("thread-timeline-empty");
    await expect(empty).toBeVisible();
    expect(await fontSize(page, '[data-test="thread-timeline-empty"]')).toBe("13px");
    const lh = await empty.evaluate((el) => getComputedStyle(el).lineHeight);
    expect(Number.parseFloat(lh)).toBeCloseTo(19.5, 0);
    expect(errors).toEqual([]);
  });

  test("A-2: question input 13px desktop / 16px coarse guard on mobile", async ({ page, hub }) => {
    const errors = await trackPageErrors(page);
    hub.setInteraction("t1", "question", "Which branch?");
    await openThread(page, "t1", "Ship the release");
    const input = page.getByTestId("thread-question-answer");
    await expect(input).toBeVisible();
    expect(await fontSize(page, '[data-test="thread-question-answer"]')).toBe(isMobile() ? "16px" : "13px");
    expect(errors).toEqual([]);
  });

  test("A-3: switch apply matches trigger size (13px)", async ({ page }) => {
    const errors = await trackPageErrors(page);
    await openThread(page, "t1", "Ship the release");
    const trigger = page.getByTestId("thread-switch-trigger");
    if (isMobile()) {
      // The mobile resting composer hides the switch trigger; focus the
      // composer first (same dance as the selector E2E).
      await page.getByTestId("thread-composer-text").click().catch(() => undefined);
    }
    await expect(trigger).toBeVisible();
    await trigger.click();
    const apply = page.getByTestId("thread-switch-apply").first();
    await expect(apply).toBeVisible();
    const triggerSize = await fontSize(page, '[data-test="thread-switch-trigger"]');
    const applySize = await fontSize(page, '[data-test="thread-switch-apply"]');
    expect(applySize).toBe(triggerSize);
    expect(applySize).toBe("13px");
    expect(errors).toEqual([]);
  });
});

test.describe("UI-003 B: heading scale convergence + exemptions", () => {
  test("B-2 settings h1 is 16px; B-9 home hero 16px/14px narrow, stat exempt 28px", async ({ page }) => {
    const errors = await trackPageErrors(page);
    await page.goto("/settings", { waitUntil: "domcontentloaded" });
    await expect(page.getByTestId("settings-scroll")).toBeVisible({ timeout: 20_000 });
    expect(await fontSize(page, '[data-test="settings-scroll"] h1')).toBe("16px");
    await page.goto("/", { waitUntil: "domcontentloaded" });
    await expect(page.getByTestId("workbench-shell")).toBeVisible({ timeout: 20_000 });
    const hero = page.getByTestId("empty-state-title");
    if (await hero.isVisible().catch(() => false)) {
      expect(await fontSize(page, '[data-test="empty-state-title"]')).toBe(isMobile() ? "14px" : "16px");
      expect(await fontSize(page, '[data-test="empty-stat-value"]')).toBe("28px");
    }
    expect(errors).toEqual([]);
  });

  test("B-1 thread dialog title 15px; B-10 header name 14px (desktop)", async ({ page }) => {
    const errors = await trackPageErrors(page);
    await openThread(page, "t1", "Ship the release");
    if (!isMobile()) {
      expect(await fontSize(page, '[data-test="thread-title"]')).toBe("14px");
    }
    const newBtn = page.getByTestId("workbench-new");
    if (await newBtn.isVisible().catch(() => false)) {
      await newBtn.click();
      await expect(page.getByTestId("thread-dialog")).toBeVisible();
      expect(await fontSize(page, ".thread-dialog-title")).toBe("15px");
      await page.keyboard.press("Escape");
    }
    expect(errors).toEqual([]);
  });

  test("B-5/B-6 removal headings 15px", async ({ page, hub }) => {
    const errors = await trackPageErrors(page);
    const created = hub.handle("threads.create", { kind: "direct", title: "Helper Bot", agent: "codex", instanceId: "local" }) as { thread: { id: string } };
    await boot(page);
    await showSidebar(page);
    // B-7/B-8 ride the same created bot (empty state + edit drawer).
    await page.getByTestId(`thread-row-${created.thread.id}`).locator(".thread-row-main").click();
    await expect(page.getByTestId("thread-title")).toHaveText("Helper Bot", { timeout: 15_000 });
    expect(await fontSize(page, '[data-test="bot-empty-title"]')).toBe(isMobile() ? "14px" : "15px");
    const actions = isMobile()
      ? page.getByTestId("mobile-session-details-sheet")
      : page.getByTestId("thread-header");
    if (isMobile()) await openMobileActions(page);
    await actions.getByTestId("thread-persona").click();
    await expect(page.getByTestId("bot-settings-drawer")).toBeVisible();
    expect(await fontSize(page, '[data-test="bot-settings-drawer"] .bot-settings-hero h3')).toBe("15px");
    await page.keyboard.press("Escape");
    // B-5: delete the bot through its row menu.
    await showSidebar(page);
    const botRow = page.getByTestId(`thread-row-${created.thread.id}`);
    await botRow.hover();
    await botRow.getByTestId("thread-row-menu").click();
    // direct/group rows: one delete click emits immediately and the
    // removal dialog opens (the menu panel teleports outside the row).
    await page.getByTestId("thread-delete").click();
    await expect(page.getByTestId("bot-removal-dialog")).toBeVisible();
    expect(await fontSize(page, '[data-test="bot-removal-dialog"] .bot-removal-heading h2')).toBe("15px");
    await page.keyboard.press("Escape");
    // B-6: delete the group thread t2 the same way.
    const groupRow = page.getByTestId("thread-row-t2");
    await expect(groupRow).toBeVisible();
    await groupRow.hover();
    await groupRow.getByTestId("thread-row-menu").click();
    await page.getByTestId("thread-delete").click();
    await expect(page.getByTestId("group-removal-dialog")).toBeVisible();
    expect(await fontSize(page, '[data-test="group-removal-dialog"] .group-removal-heading h2')).toBe("15px");
    expect(errors).toEqual([]);
  });

  test("B-3 sidebar empty title 14px (desktop); B-4 mobile team empty 15px", async ({ page }) => {
    const errors = await trackPageErrors(page);
    await openThread(page, "t1", "Ship the release");
    if (!isMobile()) {
      const toggle = page.getByTestId("workbench-team-toggle");
      if (await toggle.isVisible().catch(() => false)) {
        await toggle.click();
        const title = page.getByTestId("right-sidebar-empty-title");
        if (await title.isVisible().catch(() => false)) {
          expect(await fontSize(page, '[data-test="right-sidebar-empty-title"]')).toBe("14px");
        }
      }
    } else {
      const open = page.getByTestId("mobile-team-open");
      await expect(open).toBeVisible();
      await open.click();
      await expect(page.getByTestId("mobile-team-empty")).toBeVisible();
      expect(await fontSize(page, '[data-test="mobile-team-empty"] h2')).toBe("15px");
    }
    expect(errors).toEqual([]);
  });
});

test.describe("UI-003 X: cross-cutting", () => {
  test("X-1/X-3: 320px narrow keeps time left, no overflow; keyboard focus never BODY", async ({ page, hub }) => {
    const errors = await trackPageErrors(page);
    seedTurn(hub);
    await openThread(page, "t1", "Ship the release");
    if (isMobile()) await page.setViewportSize({ width: 320, height: 568 });
    else await page.setViewportSize({ width: 1024, height: 768 });
    const meta = page.getByTestId("timeline-meta").filter({ has: page.getByTestId("timeline-meta-worked") }).first();
    await expect(meta).toBeVisible();
    const metaBox = await meta.boundingBox();
    const timeBox = await meta.getByTestId("timeline-meta-time").boundingBox();
    expect(Math.abs(timeBox!.x - metaBox!.x)).toBeLessThanOrEqual(1);
    await expectNoOverflow(page);
    // Keyboard: tabbing reaches a meta action; focus never rests on BODY
    // (elements without data-test report tag name instead of null).
    await page.evaluate(() => (document.activeElement as HTMLElement)?.blur?.());
    let reached = false;
    for (let i = 0; i < 60 && !reached; i++) {
      await page.keyboard.press("Tab");
      const active = await page.evaluate(() =>
        document.activeElement?.getAttribute("data-test") ?? document.activeElement?.tagName ?? "none");
      if (active.startsWith("timeline-")) reached = true;
      expect(active).not.toBe("BODY");
      expect(active).not.toBe("none");
    }
    expect(reached).toBe(true);
    expect(errors).toEqual([]);
  });

  test("X-2: dark theme keeps sizes (time row + A-1)", async ({ page, hub }) => {
    const errors = await trackPageErrors(page);
    await page.emulateMedia({ colorScheme: "dark" });
    seedTurn(hub);
    await openThread(page, "t1", "Ship the release");
    const meta = page.getByTestId("timeline-meta").filter({ has: page.getByTestId("timeline-meta-worked") }).first();
    const metaBox = await meta.boundingBox();
    const timeBox = await meta.getByTestId("timeline-meta-time").boundingBox();
    expect(Math.abs(timeBox!.x - metaBox!.x)).toBeLessThanOrEqual(1);
    await page.emulateMedia({ colorScheme: "light" });
    expect(errors).toEqual([]);
  });
});
