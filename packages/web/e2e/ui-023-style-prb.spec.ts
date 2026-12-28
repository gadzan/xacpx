import { test, expect, openMobileActions } from "./fixtures";
import type { Page } from "@playwright/test";

/**
 * UI-023 PR-B dual-project E2E (UI-017 §3 B1–B5 / T11–T16, UI-018 B-01..B-12):
 * tab strips on the shallow track, desktop composer at 12px with ink ring and
 * ink send vs the untouched mobile 30px pill, warm-stone settings nav, flat
 * ink primitives, and the manage-dialog shadow ceiling. Colour/geometry are
 * pinned computed; the mobile resting pill is pinned exactly as full-ui does.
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

async function openFileTab(page: Page): Promise<void> {
  // The center strip only renders once a second tab exists (wave4a path).
  await page.getByTestId("workbench-files-toggle").click();
  await expect(page.getByTestId("files-panel")).toBeVisible();
  await page.getByTestId("tree-row").filter({ hasText: "README.md" }).click();
  await expect(page.getByTestId("center-tab-file")).toHaveClass(/active/);
  await expect(page.locator(".center-tab-scroller")).toBeVisible();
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

test.describe("UI-023 B1: center tab strip", () => {
  test("active capsule is raised white on the surface-2 track at zero shadow (light)", async ({ page }) => {
    test.skip(isMobile(), "desktop center strip");
    const errors = await trackErrors(page);
    await page.emulateMedia({ colorScheme: "light" });
    await boot(page);
    await openThread(page);
    await openFileTab(page);
    const probe = await page.evaluate(() => {
      const scroller = document.querySelector(".center-tab-scroller") as HTMLElement;
      const active = document.querySelector(".center-tab.active") as HTMLElement | null;
      const inactive = document.querySelector(".center-tab:not(.active)") as HTMLElement | null;
      const styleOf = (el: HTMLElement | null) => el ? {
        background: getComputedStyle(el).backgroundColor,
        boxShadow: getComputedStyle(el).boxShadow,
        borderColor: getComputedStyle(el).borderTopColor,
        color: getComputedStyle(el).color,
      } : null;
      return { scroller: styleOf(scroller), active: styleOf(active), inactive: styleOf(inactive) };
    });
    expect(probe.scroller?.background).toBe("rgb(236, 234, 228)");
    expect(probe.active?.background).toBe("rgb(255, 255, 255)");
    expect(probe.active?.boxShadow).toBe("none");
    expect(probe.active?.borderColor).toBe("rgb(230, 228, 223)");
    expect(probe.active?.color).toBe("rgb(24, 24, 27)");
    await expectNoOverflow(page);
    expect(errors).toEqual([]);
  });

  test("dark: active capsule drops to graphite on the track", async ({ page }) => {
    test.skip(isMobile(), "desktop center strip");
    await page.addInitScript(() => localStorage.setItem("relay-theme", "dark"));
    await page.emulateMedia({ colorScheme: "dark" });
    await boot(page);
    await expect.poll(() => page.evaluate(() => document.documentElement.classList.contains("dark"))).toBe(true);
    await openThread(page);
    await openFileTab(page);
    await page.waitForTimeout(300);
    const settled = await page.locator(".center-tab.active").first().evaluate((el) => ({
      background: getComputedStyle(el).backgroundColor,
      boxShadow: getComputedStyle(el).boxShadow,
      color: getComputedStyle(el).color,
    }));
    expect(settled.background).toBe("rgb(34, 36, 40)");
    expect(settled.boxShadow).toBe("none");
    expect(settled.color).toBe("rgb(244, 244, 245)");
  });
});

test.describe("UI-023 B2: composer", () => {
  test("desktop: 12px warm border, ink focus ring, ink send button with 0.4/1 opacity contract", async ({ page }) => {
    test.skip(isMobile(), "desktop composer");
    const errors = await trackErrors(page);
    await page.emulateMedia({ colorScheme: "light" });
    await boot(page);
    await openThread(page);
    const surface = page.getByTestId("composer-surface");
    const resting = await surface.evaluate((el) => ({
      radius: getComputedStyle(el).borderTopLeftRadius,
      borderColor: getComputedStyle(el).borderTopColor,
      boxShadow: getComputedStyle(el).boxShadow,
    }));
    expect(resting.radius).toBe("12px");
    expect(resting.borderColor).toBe("rgb(230, 228, 223)");
    expect(resting.boxShadow).toBe("none");
    const send = page.getByTestId("thread-composer-send");
    const idle = await send.evaluate((el) => ({
      opacity: getComputedStyle(el).opacity,
      background: getComputedStyle(el).backgroundColor,
    }));
    expect(idle.opacity).toBe("0.4");
    expect(idle.background).toBe("rgb(236, 234, 228)");
    await page.getByTestId("thread-composer-text").fill("Ship it");
    await expect(send).toHaveCSS("opacity", "1");
    const ready = await send.evaluate((el) => ({
      opacity: getComputedStyle(el).opacity,
      background: getComputedStyle(el).backgroundColor,
      color: getComputedStyle(el).color,
    }));
    expect(ready.opacity).toBe("1");
    expect(ready.background).toBe("rgb(24, 24, 27)");
    expect(ready.color).toBe("rgb(255, 255, 255)");
    // UI-029 P0-2: desktop focus is a single soft 1px neutral border, no ring.
    await page.getByTestId("thread-composer-text").focus();
    await page.waitForTimeout(300);
    const focused = await surface.evaluate((el) => ({
      borderColor: getComputedStyle(el).borderTopColor,
      borderWidth: getComputedStyle(el).borderTopWidth,
      outlineStyle: getComputedStyle(el).outlineStyle,
      boxShadow: getComputedStyle(el).boxShadow,
    }));
    expect(focused.borderColor).toBe("rgba(24, 24, 27, 0.28)");
    expect(focused.borderWidth).toBe("1px");
    expect(focused.outlineStyle).toBe("none");
    expect(focused.boxShadow).toBe("none");
    await expectNoOverflow(page);
    expect(errors).toEqual([]);
  });

  test("mobile C-3: resting pill keeps 30px radius and 52-56px height", async ({ page }) => {
    test.skip(!isMobile(), "mobile project only");
    const errors = await trackErrors(page);
    await boot(page);
    await openThread(page);
    const metrics = await page.getByTestId("composer-surface").evaluate((element) => ({
      height: element.getBoundingClientRect().height,
      radius: getComputedStyle(element).borderTopLeftRadius,
    }));
    expect(metrics.radius).toBe("30px");
    expect(metrics.height).toBeGreaterThanOrEqual(52);
    expect(metrics.height).toBeLessThanOrEqual(56);
    const fontSize = await page.getByTestId("thread-composer-text").evaluate((el) => getComputedStyle(el).fontSize);
    expect(fontSize).toBe("16px");
    await expectNoOverflow(page);
    expect(errors).toEqual([]);
  });
});

test.describe("UI-023 B3/B4: settings, primitives, dialogs", () => {
  test("settings nav active capsule is warm stone with ink text; badge uses on-accent", async ({ page }) => {
    const errors = await trackErrors(page);
    await page.goto("/settings", { waitUntil: "domcontentloaded" });
    await expect(page.getByTestId("settings-nav")).toBeVisible({ timeout: 20_000 });
    const general = page.getByTestId("settings-nav-general");
    await expect(general).toHaveClass(/is-active/);
    const probe = await general.evaluate((el) => ({
      background: getComputedStyle(el).backgroundColor,
      color: getComputedStyle(el).color,
    }));
    if (!isMobile()) {
      expect(probe.background).toBe("rgb(236, 234, 228)");
      expect(probe.color).toBe("rgb(24, 24, 27)");
    }
    const badge = page.locator(".settings-nav-badge").first();
    if (await badge.count() > 0) {
      const badgeStyle = await badge.evaluate((el) => ({
        background: getComputedStyle(el).backgroundColor,
        color: getComputedStyle(el).color,
      }));
      expect(badgeStyle.background).toBe("rgb(24, 24, 27)");
      expect(badgeStyle.color).toBe("rgb(255, 255, 255)");
    }
    const card = page.locator(".settings-card").first();
    if (await card.count() > 0) {
      const cardStyle = await card.evaluate((el) => ({
        borderColor: getComputedStyle(el).borderTopColor,
        boxShadow: getComputedStyle(el).boxShadow,
      }));
      expect(cardStyle.boxShadow).toBe("none");
      expect(cardStyle.borderColor).toBe("rgb(230, 228, 223)");
    }
    await expectNoOverflow(page);
    expect(errors).toEqual([]);
  });

  test("manage dialog keeps the 0 8px 32px / 14% panel shadow ceiling", async ({ page }) => {
    test.skip(isMobile(), "desktop manage entry");
    await boot(page);
    await page.getByTestId("workbench-more-toggle").click();
    await page.getByTestId("workbench-manage-instance").click();
    await expect(page.getByTestId("manage-instance-dialog")).toBeVisible();
    const shadow = await page.locator(".manage-panel").evaluate((el) => getComputedStyle(el).boxShadow);
    expect(shadow).toContain("32px");
    expect(shadow).not.toContain("80px");
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("manage-instance-dialog")).toHaveCount(0);
  });

  test("reduced motion flattens tab and composer transitions", async ({ page }) => {
    test.skip(isMobile(), "desktop motion");
    await page.emulateMedia({ reducedMotion: "reduce" });
    await boot(page);
    await openThread(page);
    await openFileTab(page);
    const tabDuration = await page.locator(".center-tab").first().evaluate((el) => getComputedStyle(el).transitionDuration);
    expect(tabDuration).toBe("0s");
    // Back on the chat tab the composer surface is mounted again.
    await page.getByTestId("center-tab-chat").locator(".center-tab-main").click();
    const composerDuration = await page.getByTestId("composer-surface").evaluate((el) => getComputedStyle(el).transitionDuration);
    expect(composerDuration).toBe("0s");
  });
});
