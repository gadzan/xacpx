import { test, expect, openMobileActions, type MockHub } from "./fixtures";

function parseRgb(value: string): [number, number, number] {
  const parts = value.match(/\d+/g)?.slice(0, 3).map(Number) ?? [0, 0, 0];
  return [parts[0]!, parts[1]!, parts[2]!];
}

function luminance([r, g, b]: [number, number, number]): number {
  const lin = (c: number) => {
    const s = c / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

function contrastRatio(a: string, b: string): number {
  const [x, y] = [luminance(parseRgb(a)), luminance(parseRgb(b))];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}
import type { Page } from "@playwright/test";

/**
 * UI-029 dual-project E2E (UI-027/UI-028 polish): sidebar header zero
 * overlap with a mark-only 16px logo, single-layer soft 1px text-input
 * focus in both themes, symmetric ended worked pill (no dead dot slot),
 * dark solid-button text tokens, and the lightened mobile FAB shadow.
 * Colour/geometry are pinned computed; the rainbow beam is source-pinned
 * in the unit test and never restyled here.
 */
function isMobile(): boolean {
  return test.info().project.name.includes("mobile");
}

async function trackErrors(page: Page): Promise<string[]> {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  return errors;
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
  await expect(page.getByTestId("thread-composer-text")).toBeAttached();
}

async function expectNoOverflow(page: Page): Promise<void> {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(1);
}

function boxOf(b: { x: number; y: number; width: number; height: number }) {
  return { left: b.x, top: b.y, right: b.x + b.width, bottom: b.y + b.height };
}

test.describe("UI-029 P0-1: sidebar header", () => {
  test("mark-only 16px logo, no env pill, header children never overlap", async ({ page }) => {
    test.skip(isMobile(), "desktop sidebar header");
    const errors = await trackErrors(page);
    await boot(page);
    const markText = await page.locator(".thread-sidebar-brand-mark").innerText();
    expect(markText.trim()).toBe("");
    expect(markText).not.toContain("XACPX");
    await expect(page.locator(".thread-sidebar-env-pill")).toHaveCount(0);
    await expect(page.getByTestId("thread-sidebar-env")).toHaveCount(0);
    const logo = await page.getByTestId("brand-x").boundingBox();
    expect(logo).not.toBeNull();
    expect(Math.round(logo!.width)).toBe(16);
    const boxes = await page.evaluate(() => {
      const q = (sel: string) => document.querySelector(sel)?.getBoundingClientRect();
      const mark = q(".thread-sidebar-brand-mark");
      const title = q(".thread-sidebar-title");
      const actions = q(".thread-sidebar-header-actions");
      const band = (r?: DOMRect) => (r ? { left: r.left, right: r.right, top: r.top, bottom: r.bottom } : null);
      return { mark: band(mark), title: band(title), actions: band(actions) };
    });
    expect(boxes.mark).not.toBeNull();
    expect(boxes.title).not.toBeNull();
    expect(boxes.actions).not.toBeNull();
    expect(boxes.mark!.right).toBeLessThanOrEqual(boxes.title!.left + 0.5);
    expect(boxes.title!.right).toBeLessThanOrEqual(boxes.actions!.left + 0.5);
    const overlap = (a: typeof boxes.mark, b: typeof boxes.mark) =>
      a!.left < b!.right && b!.left < a!.right && a!.top < b!.bottom && b!.top < a!.bottom;
    expect(overlap(boxes.mark, boxes.title)).toBe(false);
    expect(overlap(boxes.title, boxes.actions)).toBe(false);
    expect(overlap(boxes.mark, boxes.actions)).toBe(false);
    // Footer keeps the instance name (moved off the header, not lost).
    await expect(page.getByTestId("sidebar-footer")).toBeVisible();
    await expectNoOverflow(page);
    expect(errors).toEqual([]);
  });
});

test.describe("UI-029 P0-2: soft single-layer focus", () => {
  test("search: light focused border is rgba(24,24,27,0.28) 1px, no outline, no shadow", async ({ page }) => {
    test.skip(isMobile(), "desktop search focus");
    const errors = await trackErrors(page);
    await page.emulateMedia({ colorScheme: "light" });
    await boot(page);
    const search = page.locator(".thread-sidebar-search");
    const resting = await search.evaluate((el) => getComputedStyle(el).borderTopColor);
    await page.getByTestId("thread-sidebar-search").focus();
    await page.waitForTimeout(250);
    const focused = await search.evaluate((el) => {
      const s = getComputedStyle(el);
      return { borderColor: s.borderTopColor, borderWidth: s.borderTopWidth, outlineStyle: s.outlineStyle, boxShadow: s.boxShadow, background: s.backgroundColor };
    });
    expect(focused.borderColor).toBe("rgba(24, 24, 27, 0.28)");
    expect(focused.borderWidth).toBe("1px");
    expect(focused.outlineStyle).toBe("none");
    expect(focused.boxShadow).toBe("none");
    expect(focused.borderColor).not.toBe(resting);
    expect(focused.background).toBe("rgb(255, 255, 255)");
    await expectNoOverflow(page);
    expect(errors).toEqual([]);
  });

  test("search + composer: dark focused borders are soft white 1px, no ring", async ({ page }) => {
    test.skip(isMobile(), "desktop dark focus");
    const errors = await trackErrors(page);
    await page.addInitScript(() => localStorage.setItem("relay-theme", "dark"));
    await page.emulateMedia({ colorScheme: "dark" });
    await boot(page);
    await expect.poll(() => page.evaluate(() => document.documentElement.classList.contains("dark"))).toBe(true);
    const search = page.locator(".thread-sidebar-search");
    await page.getByTestId("thread-sidebar-search").focus();
    await page.waitForTimeout(250);
    const searchFocused = await search.evaluate((el) => {
      const s = getComputedStyle(el);
      return { borderColor: s.borderTopColor, borderWidth: s.borderTopWidth, outlineStyle: s.outlineStyle, boxShadow: s.boxShadow, background: s.backgroundColor };
    });
    expect(searchFocused.borderColor).toBe("rgba(255, 255, 255, 0.26)");
    expect(searchFocused.borderWidth).toBe("1px");
    expect(searchFocused.outlineStyle).toBe("none");
    expect(searchFocused.boxShadow).toBe("none");
    expect(searchFocused.background).toBe("rgb(23, 24, 27)");
    await openThread(page);
    await page.getByTestId("thread-composer-text").focus();
    await page.waitForTimeout(300);
    const composerFocused = await page.getByTestId("composer-surface").evaluate((el) => {
      const s = getComputedStyle(el);
      return { borderColor: s.borderTopColor, borderWidth: s.borderTopWidth, outlineStyle: s.outlineStyle, boxShadow: s.boxShadow };
    });
    expect(composerFocused.borderColor).toBe("rgba(255, 255, 255, 0.26)");
    expect(composerFocused.borderWidth).toBe("1px");
    expect(composerFocused.outlineStyle).toBe("none");
    expect(composerFocused.boxShadow).toBe("none");
    await expectNoOverflow(page);
    expect(errors).toEqual([]);
  });

  test("composer: light focused border is rgba(24,24,27,0.28) 1px, no ring", async ({ page }) => {
    test.skip(isMobile(), "desktop composer focus");
    const errors = await trackErrors(page);
    await page.emulateMedia({ colorScheme: "light" });
    await boot(page);
    await openThread(page);
    await page.getByTestId("thread-composer-text").focus();
    await page.waitForTimeout(300);
    const focused = await page.getByTestId("composer-surface").evaluate((el) => {
      const s = getComputedStyle(el);
      return { borderColor: s.borderTopColor, borderWidth: s.borderTopWidth, outlineStyle: s.outlineStyle, boxShadow: s.boxShadow };
    });
    expect(focused.borderColor).toBe("rgba(24, 24, 27, 0.28)");
    expect(focused.borderWidth).toBe("1px");
    expect(focused.outlineStyle).toBe("none");
    expect(focused.boxShadow).toBe("none");
    await expectNoOverflow(page);
    expect(errors).toEqual([]);
  });
});

test.describe("UI-029 P0-3: ended worked pill", () => {
  test("ended pill renders no status dot and text sits 8px from the left edge", async ({ page, hub }) => {
    const errors = await trackErrors(page);
    await boot(page);
    await openThread(page);
    // Drive a real settled turn through the mock hub (wave2a pattern): after
    // settle the divider is in its ended state.
    hub.emitThread("t1", "trace", { stream: { type: "prompt.thought", text: "Polishing" } });
    hub.emitThread("t1", "message", { text: "Done polishing.", role: "assistant" });
    hub.emitThread("t1", "lifecycle", { action: "turn.settled" });
    const divider = page.getByTestId("timeline-work-divider").first();
    await expect(divider).toBeVisible({ timeout: 15_000 });
    await expect(divider).toHaveAttribute("data-state", "completed");
    await expect(divider.getByTestId("timeline-work-status-dot")).toHaveCount(0);
    const metrics = await divider.evaluate((el) => {
      const label = el.querySelector('[data-test="timeline-worked-label"]') as HTMLElement;
      const rect = el.getBoundingClientRect();
      const labelRect = label.getBoundingClientRect();
      return { leftGap: labelRect.left - rect.left, padLeft: getComputedStyle(el).paddingLeft, padRight: getComputedStyle(el).paddingRight };
    });
    expect(Math.abs(metrics.leftGap - 8)).toBeLessThanOrEqual(2);
    expect(metrics.padLeft).toBe("8px");
    expect(metrics.padRight).toBe("8px");
    await expectNoOverflow(page);
    expect(errors).toEqual([]);
  });
});

test.describe("UI-029 R2: dark solid-button text (UI-032 blocker)", () => {
  test("dark permission allow + question submit ride --on-accent at >=4.5:1", async ({ page, hub }) => {
    const errors = await trackErrors(page);
    await page.addInitScript(() => localStorage.setItem("relay-theme", "dark"));
    await page.emulateMedia({ colorScheme: "dark" });
    // Seed BEFORE boot so interactions.list serves both cards (auto-review pattern).
    (hub as MockHub).setInteraction("t1", "permission", "Allow the release command?");
    await boot(page);
    await expect.poll(() => page.evaluate(() => document.documentElement.classList.contains("dark"))).toBe(true);
    await openThread(page);
    await expect(page.getByTestId("thread-permission")).toBeVisible({ timeout: 20_000 });
    const allow = page.getByTestId("thread-permission-allow_once");
    await expect(allow).toBeVisible();
    const allowStyle = await allow.evaluate((el) => {
      const s = getComputedStyle(el);
      return { color: s.color, background: s.backgroundColor };
    });
    expect(allowStyle.background).toBe("rgb(244, 244, 245)");
    expect(allowStyle.color).toBe("rgb(24, 24, 27)");
    expect(contrastRatio(allowStyle.color, allowStyle.background)).toBeGreaterThanOrEqual(4.5);
  });

  test("dark question submit rides --on-accent at >=4.5:1", async ({ page, hub }) => {
    const errors = await trackErrors(page);
    await page.addInitScript(() => localStorage.setItem("relay-theme", "dark"));
    await page.emulateMedia({ colorScheme: "dark" });
    (hub as MockHub).setInteraction("t1", "question", "Which branch?");
    await boot(page);
    await expect.poll(() => page.evaluate(() => document.documentElement.classList.contains("dark"))).toBe(true);
    await openThread(page);
    await expect(page.getByTestId("thread-question")).toBeVisible({ timeout: 20_000 });
    // Question submit shares the same .thread-interaction-primary rule.
    const submit = page.getByTestId("thread-question-submit");
    await expect(submit).toBeVisible();
    await page.getByTestId("thread-question-answer").fill("main");
    const submitStyle = await submit.evaluate((el) => {
      const s = getComputedStyle(el);
      return { color: s.color, background: s.backgroundColor };
    });
    expect(submitStyle.background).toBe("rgb(244, 244, 245)");
    expect(submitStyle.color).toBe("rgb(24, 24, 27)");
    expect(contrastRatio(submitStyle.color, submitStyle.background)).toBeGreaterThanOrEqual(4.5);
    await expectNoOverflow(page);
    expect(errors).toEqual([]);
  });
});

test.describe("UI-029 P1-1: lightened FAB", () => {
  test("mobile FAB shadow is the light 0 2px 8px token, not the pop float", async ({ page }) => {
    test.skip(!isMobile(), "mobile FAB only");
    const errors = await trackErrors(page);
    await boot(page);
    const fab = page.getByTestId("workbench-new");
    await expect(fab).toBeVisible();
    const shadow = await fab.evaluate((el) => getComputedStyle(el).boxShadow);
    expect(shadow).toContain("8px");
    expect(shadow).not.toContain("32px");
    await expectNoOverflow(page);
    expect(errors).toEqual([]);
  });
});
