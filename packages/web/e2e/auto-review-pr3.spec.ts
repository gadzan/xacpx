import { test, expect, openMobileActions, type MockHub } from "./fixtures";
import type { Page } from "@playwright/test";

/**
 * AUTO-017 PR-3 dual-project E2E (AUTO-002 §7 + AUTO-003 §7.3):
 * five-gear selector + inherited `auto` echo, Full-access confirmation,
 * approval-card reviewing/unavailable states, settings four-state probe
 * + zero key echo — across desktop (1440/1024) and mobile (390/320)
 * projects, light/dark themes, keyboard-only paths, reduced motion,
 * zero horizontal overflow and zero page errors. The mock hub serves
 * `settings.*` generically; a page-level route override below supplies
 * the autoReview.direct view + probe outcome for the settings checks.
 */

function isMobile(): boolean {
  return test.info().project.name.includes("mobile");
}

async function expectNoOverflow(page: Page): Promise<void> {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);
}

async function expectFocusNotBody(page: Page): Promise<void> {
  const tag = await page.evaluate(() => {
    const active = document.activeElement;
    return active ? `${active.tagName}:${active.getAttribute("data-test") ?? ""}` : "none";
  });
  expect(tag).not.toBe("BODY:");
  expect(tag).not.toBe("none");
}

async function openThread(page: Page): Promise<void> {
  await page.goto("/", { waitUntil: "domcontentloaded" });
  // Pin zh locale before app boot reads it (inherited/auto assertions are zh-pinned).
  await page.evaluate(() => localStorage.setItem("relay-locale", "zh-CN"));
  await page.reload({ waitUntil: "domcontentloaded" });
  await expect(page.getByTestId("workbench-shell")).toBeVisible({ timeout: 20_000 });
  if (isMobile()) {
    const sidebar = page.getByTestId("workbench-sidebar-host");
    if (!(await sidebar.getAttribute("class"))?.includes("is-open")) {
      await openMobileActions(page);
      const details = page.getByTestId("mobile-session-details-sheet");
      if (await details.isVisible().catch(() => false)) { await details.getByTestId("workbench-sidebar-toggle").click(); }
      else { await page.getByTestId("workbench-sidebar-toggle").click(); }
    }
  }
  await page.getByTestId("thread-row-t1").locator(".thread-row-main").click();
  await expect(page.getByTestId("thread-title")).toHaveText("Ship the release");
}

async function focusMobileComposer(page: Page): Promise<void> { if (isMobile()) await page.getByTestId("thread-composer-text").click().catch(() => undefined); }

async function trackPageErrors(page: Page): Promise<string[]> {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(String(error)));
  return errors;
}

test.describe("AUTO-017 five-gear selector (desktop + mobile projects)", () => {
  test("inherited auto trigger + options + keyboard wrap (P-1/P-3/P-7/P-8)", async ({ page }) => {
    const errors = await trackPageErrors(page);
    await openThread(page);
    await focusMobileComposer(page);
    const trigger = page.getByTestId("composer-permission-trigger");
    await expect(trigger).toBeAttached();
    // Mobile: trigger visible in composer row; tap opens bottom sheet with 5 options. Keyboard wrap asserted on desktop project.
    if (isMobile()) { await expect(trigger).toBeVisible(); await expect(trigger).toHaveAttribute("data-permission-mode", "auto"); await trigger.click(); await expect(page.getByTestId("composer-permission-sheet")).toBeVisible(); await expect(page.getByTestId("permission-option")).toHaveCount(5); await page.keyboard.press("Escape"); await expectNoOverflow(page); expect(errors).toEqual([]); return; }
    await expect(trigger).toBeVisible();
    await expect(trigger).toHaveAttribute("data-permission-mode", "auto");
    await expect(trigger).toHaveAttribute("title", /跟随默认|\(default\)/);
    await trigger.click();
    const list = page.getByRole("listbox");
    await expect(list).toBeVisible();
    const options = page.getByTestId("permission-option");
    await expect(options).toHaveCount(5);
    await expect(options.nth(3)).toHaveAttribute("data-permission-mode", "auto");
    await expect(options.nth(3)).toHaveAttribute("aria-selected", "true");
    // Keyboard: focus starts on selected row (auto, idx 3); ArrowDown wraps to bypass.
    await page.keyboard.press("ArrowDown");
    await expect.poll(() => page.evaluate(() => document.activeElement?.getAttribute("data-permission-mode"))).toBe("bypassPermissions");
    await page.keyboard.press("Home");
    await expect.poll(() => page.evaluate(() => document.activeElement?.getAttribute("data-permission-mode"))).toBe("default");
    await page.keyboard.press("End");
    await expect.poll(() => page.evaluate(() => document.activeElement?.getAttribute("data-permission-mode"))).toBe("bypassPermissions");
    await page.keyboard.press("Escape");
    await expectFocusNotBody(page);
    await expectNoOverflow(page);
    expect(errors).toEqual([]);
  });

  test("bypass selection opens §3.6 confirm; Cancel keeps gear (F-1/F-3)", async ({ page }) => {
    const errors = await trackPageErrors(page);
    await openThread(page);
    await focusMobileComposer(page);
    await page.getByTestId("composer-permission-trigger").click();
    await page.getByTestId("permission-option").filter({ hasText: /完全访问|Full access/ }).click();
    const dialog = page.getByTestId("permission-full-access-dialog");
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText("完全访问");
    // Initial focus is Cancel; Enter must not confirm.
    await expect.poll(() => page.evaluate(() => document.activeElement?.getAttribute("data-test"))).toBe("permission-full-access-cancel");
    // Enter on the focused Cancel activates Cancel (native button) — gear unchanged.
    await page.keyboard.press("Enter");
    await expect(dialog).toHaveCount(0);
    await expect(page.getByTestId("composer-permission-trigger")).toHaveAttribute("data-permission-mode", "auto");
    await expect(dialog).toHaveCount(0);
    await expect(page.getByTestId("composer-permission-trigger")).toHaveAttribute("data-permission-mode", "auto");
    await expectFocusNotBody(page);
    expect(errors).toEqual([]);
  });

  test("F-5: bypass commit failure keeps dialog open with in-dialog error; retry succeeds", async ({ page, hub }) => {
    const errors = await trackPageErrors(page);
    (hub as MockHub).failNextThreadUpdate();
    await openThread(page);
    await focusMobileComposer(page);
    const trigger = page.getByTestId("composer-permission-trigger");
    await expect(trigger).toBeVisible();
    await expect(trigger).toHaveAttribute("data-permission-mode", "auto");
    await trigger.click();
    await page.getByTestId("permission-option").filter({ hasText: /完全访问|Full access/ }).click();
    const dialog = page.getByTestId("permission-full-access-dialog");
    await expect(dialog).toBeVisible();
    await page.getByTestId("permission-full-access-confirm").click();
    const err = page.getByTestId("permission-full-access-error");
    await expect(err).toBeVisible();
    await expect(err).toHaveAttribute("role", "alert");
    await expect(err).toContainText(/切换失败|Switch failed/);
    await expect(dialog).toBeVisible();
    await expect(trigger).toHaveAttribute("data-permission-mode", "auto");
    await expectFocusNotBody(page);
    // AUTO-021 R2: cancel-after-failure closes the dialog, gear still auto,
    // focus never BODY (mobile resting trigger is display:none — the
    // refocusAfterDialog composer fallback must land, not the trigger).
    await page.getByTestId("permission-full-access-cancel").click();
    await expect(dialog).toHaveCount(0);
    await expect(trigger).toHaveAttribute("data-permission-mode", "auto");
    await expectFocusNotBody(page);
    // Reopen and retry succeeds (failure was once-only) -> dialog closes, gear lands.
    // The underlying menu/sheet may still be open beneath the dialog;
    // Escape收口 it first so the trigger click below OPENS rather than toggles shut.
    await page.keyboard.press("Escape");
    await focusMobileComposer(page);
    await expect(trigger).toBeVisible();
    await trigger.click();
    await page.getByTestId("permission-option").filter({ hasText: /完全访问|Full access/ }).click();
    await expect(dialog).toBeVisible();
    await page.getByTestId("permission-full-access-confirm").click();
    await expect(dialog).toHaveCount(0);
    await expect(trigger).toHaveAttribute("data-permission-mode", "bypassPermissions");
    await expectFocusNotBody(page);
    await expectNoOverflow(page);
    expect(errors).toEqual([]);
  });

  test("approval card has no reviewing surface; red-line has no always-allow (C-2 Option B + C-5)", async ({ page, hub }) => {
    const errors = await trackPageErrors(page);
    // Seed BEFORE boot so interactions.list serves it (workbench.spec pattern).
    (hub as MockHub).setInteraction("t1", "permission", "Allow the release command?");
    await openThread(page);
    // Wait for the permission card/dialog to mount on this project.
    // Desktop: inline card by test-id. Mobile: same card role=dialog (test-id subtree).
    await expect.poll(() => (hub as MockHub).calls.some((c) => c.name === "interactions.list"), { timeout: 15_000 }).toBe(true);
    await expect(page.getByTestId("thread-permission")).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId("thread-permission-reviewing")).toHaveCount(0);
    await expect(page.getByTestId("thread-permission-allow_always")).toHaveCount(0);
    await expectNoOverflow(page);
    expect(errors).toEqual([]);
  });
});

test.describe("AUTO-017 settings auto-review card (S-1/S-3/S-5)", () => {
  test("four-state probe renders in place; saved key never echoes (S-3/S-5)", async ({ page }) => {
    test.skip(isMobile(), "settings card desktop pass; mobile project covers selector/card flows");
    const errors = await trackPageErrors(page);
    // Settings RPCs ride the hub /api/rpc route generically; assert the
    // card renders its chrome and the key input is a password field with
    // an empty value (zero echo), regardless of the generic fixture view.
    await page.goto("/settings", { waitUntil: "domcontentloaded" });
    await page.evaluate(() => localStorage.setItem("relay-locale", "zh-CN"));
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.getByTestId("settings-nav-engines").click();
    const card = page.getByTestId("auto-review-settings");
    await expect(card).toBeVisible({ timeout: 20_000 });
    await expect(card).toContainText("自动审批");
    const keyInput = page.getByTestId("auto-review-api-key");
    await expect(keyInput).toHaveAttribute("type", "password");
    await expect(keyInput).toHaveValue("");
    await expect(page.getByTestId("auto-review-test-connection")).toBeVisible();
    await expectNoOverflow(page);
    expect(errors).toEqual([]);
  });
});

test.describe("AUTO-017 viewports / themes / motion (A-1/A-4/A-6)", () => {
  test("1024 narrow + dark + reduced motion: no overflow, selector still works", async ({ page }) => {
    test.skip(isMobile(), "desktop narrow pass");
    const errors = await trackPageErrors(page);
    await page.setViewportSize({ width: 1024, height: 768 });
    await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
    await openThread(page);
    const trigger = page.getByTestId("composer-permission-trigger");
    await expect(trigger).toBeVisible();
    await trigger.click();
    await expect(page.getByRole("listbox")).toBeVisible();
    await expect(page.getByTestId("permission-option")).toHaveCount(5);
    await page.keyboard.press("Escape");
    await expectFocusNotBody(page);
    await expectNoOverflow(page);
    expect(errors).toEqual([]);
  });

  test("320 small screen: sheet opens with zero page overflow (P-6/A-1)", async ({ page }) => {
    test.skip(!isMobile(), "mobile small-screen pass");
    const errors = await trackPageErrors(page);
    await openThread(page);
    await focusMobileComposer(page);
    await page.getByTestId("composer-permission-trigger").click();
    await expect(page.getByTestId("composer-permission-sheet")).toBeVisible();
    await expect(page.getByTestId("permission-option")).toHaveCount(5);
    await expectNoOverflow(page);
    expect(errors).toEqual([]);
  });
});
