import { test, expect } from "./fixtures";
import type { Page } from "@playwright/test";

/**
 * UI-034 dual-project E2E (UI-033 V1–V10): the desktop toolbar trough sits
 * on --bg, the active window tab connects to the canvas colour with an
 * 8px square top, presses onto the toolbar bottom border (strip-level
 * -1px, never clipped by the scroller), and carries 10px reverse-radius
 * fillets that stay inside the scroller padding. Mobile renders no
 * toolbar at all.
 */
const LOCAL = "local";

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

async function openDesktopThread(page: Page, id: "t1" | "t2"): Promise<void> {
  await page.getByTestId(`thread-row-${id}`).locator(".thread-row-main").click();
  await expect(
    page.locator(`[data-test="workbench-window-tab"][data-scope-key="${LOCAL}:${id}"]`),
  ).toHaveAttribute("data-active", "true");
}

// R2 coarse-pointer probe runs in its own describe with a touch context.
test.describe("UI-034 R2 coarse pointer (touch desktop)", () => {
  test.use({ viewport: { width: 1280, height: 800 }, hasTouch: true });

  test("both tabs 40px with aligned tops, close button inside the active tab", async ({ page }) => {
    test.skip(isMobile(), "desktop strip under a touch viewport");
    const errors = await trackErrors(page);
    await boot(page);
    await openDesktopThread(page, "t1");
    await openDesktopThread(page, "t2");
    const probe = await page.evaluate(() => {
      const active = document.querySelector(".window-tab.is-active") as HTMLElement;
      const inactive = document.querySelector(".window-tab:not(.is-active)") as HTMLElement;
      const close = active.querySelector('[data-test="workbench-window-tab-close"]') as HTMLElement;
      const a = active.getBoundingClientRect();
      const i = inactive.getBoundingClientRect();
      const c = close.getBoundingClientRect();
      return {
        coarse: matchMedia("(pointer: coarse)").matches,
        activeH: a.height,
        inactiveH: i.height,
        topDelta: Math.abs(a.top - i.top),
        closeW: c.width,
        closeH: c.height,
        closeInside: c.left >= a.left && c.right <= a.right && c.top >= a.top && c.bottom <= a.bottom,
      };
    });
    expect(probe.coarse).toBe(true);
    expect(Math.round(probe.activeH)).toBe(40);
    expect(Math.round(probe.inactiveH)).toBe(40);
    expect(probe.topDelta).toBeLessThanOrEqual(1);
    expect(Math.round(probe.closeW)).toBe(36);
    expect(Math.round(probe.closeH)).toBe(36);
    expect(probe.closeInside).toBe(true);
    await expectNoOverflow(page);
    expect(errors).toEqual([]);
  });
});

async function expectNoOverflow(page: Page): Promise<void> {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(1);
}

test.describe("UI-034 connected active tab", () => {
  test("light: trough --bg, active tab equals canvas, pressed to the bottom line, fillets unclipped", async ({ page }) => {
    test.skip(isMobile(), "desktop connected tabs");
    const errors = await trackErrors(page);
    await page.emulateMedia({ colorScheme: "light" });
    await boot(page);
    await openDesktopThread(page, "t1");
    await openDesktopThread(page, "t2");
    const probe = await page.evaluate(() => {
      const toolbar = document.querySelector(".workbench-toolbar") as HTMLElement;
      const canvas = document.querySelector(".workbench-main") as HTMLElement;
      const pane = document.querySelector(".thread-pane") as HTMLElement | null;
      const active = document.querySelector('.window-tab.is-active') as HTMLElement;
      const inactive = document.querySelector('.window-tab:not(.is-active)') as HTMLElement | null;
      const scroller = document.querySelector(".window-tab-scroller") as HTMLElement;
      const t = getComputedStyle(active);
      const before = getComputedStyle(active, "::before");
      const after = getComputedStyle(active, "::after");
      const tb = toolbar.getBoundingClientRect();
      const ab = active.getBoundingClientRect();
      const sb = scroller.getBoundingClientRect();
      return {
        toolbarBg: getComputedStyle(toolbar).backgroundColor,
        toolbarH: tb.height,
        canvasBg: getComputedStyle(canvas).backgroundColor,
        paneBg: pane ? getComputedStyle(pane).backgroundColor : null,
        paneSurfaceBg: (() => {
          if (!pane) return null;
          const r = pane.getBoundingClientRect();
          const hit = document.elementFromPoint(r.left + Math.min(120, r.width / 2), r.top + 160);
          let el: Element | null = hit;
          while (el && el !== pane) el = (el as HTMLElement).parentElement;
          return el ? getComputedStyle(pane).backgroundColor : null;
        })(),
        bodyBg: (() => { const b = document.querySelector(".workbench-body") as HTMLElement | null; return b ? getComputedStyle(b).backgroundColor : null; })(),
        paintedLayer: (() => {
        // UI-045 R2: walk from the real pane surface upward to the first
        // opaque (alpha > 0) painted ancestor — that layer IS the visible
        // canvas colour. Any intermediate layer hijacking the colour (the
        // B-1 bug) fails here in both themes.
        const parseAlpha = (c: string) => {
          const m = c.match(/rgba?\(([^)]+)\)/);
          if (!m) return 0;
          const parts = m[1]!.split(",").map((p) => p.trim());
          return parts.length === 4 ? Number.parseFloat(parts[3]!) : 1;
        };
        let el: HTMLElement | null = pane;
        while (el) {
          const bg = getComputedStyle(el).backgroundColor;
          if (parseAlpha(bg) > 0) return { bg, cls: el.className.toString().slice(0, 60) };
          el = el.parentElement;
        }
        return { bg: null, cls: "none" };
      })(),
        activeBg: t.backgroundColor,
        activeShadow: t.boxShadow,
        radiusTL: t.borderTopLeftRadius,
        radiusBL: t.borderBottomLeftRadius,
        height: ab.height,
        bottomGap: tb.bottom - ab.bottom,
        beforeW: before.width,
        beforeH: before.height,
        beforeBg: before.backgroundImage,
        afterW: after.width,
        afterH: after.height,
        afterBg: after.backgroundImage,
        padL: getComputedStyle(scroller).paddingLeft,
        padR: getComputedStyle(scroller).paddingRight,
        activeLeftVsScroller: ab.left - sb.left,
        activeRightVsScrollerRight: sb.right - ab.right,
        inactiveH: inactive ? inactive.getBoundingClientRect().height : null,
        inactiveBottomGap: inactive ? tb.bottom - inactive.getBoundingClientRect().bottom : null,
      };
    });
    // V1 colour layers
    expect(probe.toolbarBg).toBe("rgb(247, 246, 243)");
    expect(probe.canvasBg).toBe("rgb(255, 255, 255)");
    // UI-045 A: the real pane surface is transparent on desktop, so the
    // visible pane colour IS the canvas colour the active tab joins.
    expect(probe.paneBg).toBe("rgba(0, 0, 0, 0)");
    expect(probe.bodyBg).toBe("rgba(0, 0, 0, 0)");
    expect(probe.paneSurfaceBg).toBe(probe.paneBg);
    // The first opaque ancestor above the transparent pane is the painted
    // canvas; in light it must equal the active tab and the main canvas.
    expect(probe.paintedLayer.bg).toBe(probe.canvasBg);
    expect(probe.activeBg).toBe(probe.paintedLayer.bg);
    expect(probe.activeBg).toBe("rgb(255, 255, 255)");
    // V2/V3 geometry + borders
    expect(Math.round(probe.toolbarH)).toBe(40);
    expect(Math.round(probe.height)).toBe(36);
    expect(probe.bottomGap).toBeGreaterThanOrEqual(-0.5);
    expect(probe.bottomGap).toBeLessThanOrEqual(1);
    expect(probe.radiusTL).toBe("8px");
    expect(probe.radiusBL).toBe("0px");
    expect(probe.activeShadow).toBe("none");
    // V2 fillets + container room
    expect(probe.beforeW).toBe("10px");
    expect(probe.beforeH).toBe("10px");
    expect(probe.beforeBg).toContain("radial-gradient");
    expect(probe.afterW).toBe("10px");
    expect(probe.afterH).toBe("10px");
    expect(probe.afterBg).toContain("radial-gradient");
    expect(Number.parseFloat(probe.padL)).toBeGreaterThanOrEqual(10);
    expect(Number.parseFloat(probe.padR)).toBeGreaterThanOrEqual(10);
    // Active tab is the LAST tab here: its right fillet must sit inside the scroller.
    expect(probe.activeRightVsScrollerRight).toBeGreaterThanOrEqual(10);
    // Inactive pill: 30px, floating 6px above the line (top aligned with active).
    expect(probe.inactiveH).not.toBeNull();
    expect(Math.round(probe.inactiveH!)).toBe(30);
    expect(Math.round(probe.inactiveBottomGap!)).toBe(6);
    await expectNoOverflow(page);
    expect(errors).toEqual([]);
  });

  test("dark: trough obsidian, active tab deepens to the #17181B canvas", async ({ page }) => {
    test.skip(isMobile(), "desktop connected tabs");
    const errors = await trackErrors(page);
    await page.addInitScript(() => localStorage.setItem("relay-theme", "dark"));
    await page.emulateMedia({ colorScheme: "dark" });
    await boot(page);
    await expect.poll(() => page.evaluate(() => document.documentElement.classList.contains("dark"))).toBe(true);
    await openDesktopThread(page, "t1");
    const probe = await page.evaluate(() => {
      const toolbar = document.querySelector(".workbench-toolbar") as HTMLElement;
      const canvas = document.querySelector(".workbench-main") as HTMLElement;
      const pane = document.querySelector(".thread-pane") as HTMLElement | null;
      const active = document.querySelector('.window-tab.is-active') as HTMLElement;
      const t = getComputedStyle(active);
      const tb = toolbar.getBoundingClientRect();
      const ab = active.getBoundingClientRect();
      return {
        toolbarBg: getComputedStyle(toolbar).backgroundColor,
        canvasBg: getComputedStyle(canvas).backgroundColor,
        paneBg: pane ? getComputedStyle(pane).backgroundColor : null,
        wrapperBg: (() => { const w = pane?.closest(".workbench-pane") as HTMLElement | null; return w ? getComputedStyle(w).backgroundColor : null; })(),
        paintedLayer: (() => {
        // UI-045 R2: walk from the real pane surface upward to the first
        // opaque (alpha > 0) painted ancestor — that layer IS the visible
        // canvas colour. Any intermediate layer hijacking the colour (the
        // B-1 bug) fails here in both themes.
        const parseAlpha = (c: string) => {
          const m = c.match(/rgba?\(([^)]+)\)/);
          if (!m) return 0;
          const parts = m[1]!.split(",").map((p) => p.trim());
          return parts.length === 4 ? Number.parseFloat(parts[3]!) : 1;
        };
        let el: HTMLElement | null = pane;
        while (el) {
          const bg = getComputedStyle(el).backgroundColor;
          if (parseAlpha(bg) > 0) return { bg, cls: el.className.toString().slice(0, 60) };
          el = el.parentElement;
        }
        return { bg: null, cls: "none" };
      })(),
        activeBg: t.backgroundColor,
        activeShadow: t.boxShadow,
        borderTop: t.borderTopColor,
        bottomGap: tb.bottom - ab.bottom,
        height: ab.height,
      };
    });
    expect(probe.toolbarBg).toBe("rgb(17, 18, 20)");
    expect(probe.canvasBg).toBe("rgb(23, 24, 27)");
    expect(probe.activeBg).toBe("rgb(23, 24, 27)");
    expect(probe.activeBg).toBe(probe.canvasBg);
    expect(probe.paneBg).toBe("rgba(0, 0, 0, 0)");
    // UI-045 R2 B-1: the opaque wrapper above the transparent pane is the
    // painted canvas — it must be the L1 surface, never the L2 raised step
    // and never the hairline split colour leaking through.
    expect(probe.wrapperBg).toBe("rgb(23, 24, 27)");
    expect(probe.paintedLayer.bg).toBe(probe.canvasBg);
    expect(probe.paintedLayer.bg).toBe(probe.activeBg);
    expect(probe.activeShadow).toBe("none");
    expect(probe.borderTop).toBe("rgba(255, 255, 255, 0.1)");
    // UI-045 A: hovering the active tab must not repaint it (--raised bug).
    const tabEl = page.locator('.window-tab.is-active');
    const box = await tabEl.boundingBox();
    expect(box).not.toBeNull();
    await page.mouse.move(box!.x + box!.width / 2, box!.y + box!.height / 2);
    await page.waitForTimeout(150);
    await expect.poll(() => page.evaluate(() => getComputedStyle(document.querySelector('.window-tab.is-active')!).backgroundColor)).toBe(probe.activeBg);
    expect(probe.bottomGap).toBeGreaterThanOrEqual(-0.5);
    expect(probe.bottomGap).toBeLessThanOrEqual(1);
    expect(Math.round(probe.height)).toBe(36);
    await expectNoOverflow(page);
    expect(errors).toEqual([]);
  });

  test("first-tab fillet + narrow 1024 + collapse: left fillet unclipped, trough holds, zero overflow", async ({ page }) => {
    test.skip(isMobile(), "desktop connected tabs");
    const errors = await trackErrors(page);
    await boot(page);
    await openDesktopThread(page, "t1");
    const first = await page.evaluate(() => {
      const scroller = document.querySelector(".window-tab-scroller") as HTMLElement;
      const active = document.querySelector('.window-tab.is-active') as HTMLElement;
      const sb = scroller.getBoundingClientRect();
      const ab = active.getBoundingClientRect();
      return { leftGap: ab.left - sb.left, padL: getComputedStyle(scroller).paddingLeft };
    });
    // Single/first active tab: the left 10px fillet lives in the padding band.
    expect(first.leftGap).toBeGreaterThanOrEqual(10);
    expect(Number.parseFloat(first.padL)).toBeGreaterThanOrEqual(10);
    await page.setViewportSize({ width: 1024, height: 768 });
    await expect.poll(async () => Math.round((await page.locator(".workbench-sidebar").boundingBox())?.width ?? -1)).toBe(256);
    const narrow = await page.evaluate(() => {
      const tb = document.querySelector(".workbench-toolbar")!.getBoundingClientRect();
      const ab = document.querySelector('.window-tab.is-active')!.getBoundingClientRect();
      return { toolbarH: tb.height, bottomGap: tb.bottom - ab.bottom };
    });
    expect(Math.round(narrow.toolbarH)).toBe(40);
    expect(narrow.bottomGap).toBeLessThanOrEqual(1);
    expect(narrow.bottomGap).toBeGreaterThanOrEqual(-0.5);
    await page.getByTestId("workbench-sidebar-toggle").first().click();
    await expect.poll(async () => Math.round((await page.locator(".workbench-sidebar").boundingBox())?.width ?? -1)).toBe(0);
    await expectNoOverflow(page);
    expect(errors).toEqual([]);
  });

  test("UI-060: switch settles colours in the same frame — no white pill, no grey body white ears", async ({ page }) => {
    test.skip(isMobile(), "desktop window strip");
    const errors = await trackErrors(page);
    await page.emulateMedia({ colorScheme: "light" });
    await boot(page);
    await openDesktopThread(page, "t1");
    await openDesktopThread(page, "t2");
    const t1Tab = page.locator(`[data-test="workbench-window-tab"][data-scope-key="${LOCAL}:t1"]`);
    const t2Tab = page.locator(`[data-test="workbench-window-tab"][data-scope-key="${LOCAL}:t2"]`);
    // Hover the inactive tab (its hover paint is real), then click and read
    // computed styles in the very next frame — no 140ms settle wait. A colour
    // transition would still be mid-flight here and fail these exact values.
    await t1Tab.hover();
    await t1Tab.click();
    const frame = await page.evaluate((scopePrefix) => {
      const departing = document.querySelector(`[data-test="workbench-window-tab"][data-scope-key="${scopePrefix}:t2"]`) as HTMLElement;
      const arriving = document.querySelector(`[data-test="workbench-window-tab"][data-scope-key="${scopePrefix}:t1"]`) as HTMLElement;
      const d = getComputedStyle(departing);
      const a = getComputedStyle(arriving);
      return {
        departingActive: departing.classList.contains("is-active"),
        departingBg: d.backgroundColor,
        departingBorderBottom: d.borderBottomColor,
        departingTransition: d.transitionProperty,
        arrivingActive: arriving.classList.contains("is-active"),
        arrivingBg: a.backgroundColor,
        arrivingBorderTop: a.borderTopColor,
        arrivingBorderLeft: a.borderLeftColor,
        arrivingBorderRight: a.borderRightColor,
        arrivingTransition: a.transitionProperty,
      };
    }, LOCAL);
    expect(frame.departingActive).toBe(false);
    expect(frame.departingBg).toBe("rgba(0, 0, 0, 0)");
    expect(frame.departingBorderBottom).toBe("rgba(0, 0, 0, 0)");
    expect(frame.departingTransition).not.toContain("background-color");
    expect(frame.departingTransition).not.toContain("border-color");
    expect(frame.arrivingActive).toBe(true);
    expect(frame.arrivingBg).toBe("rgb(255, 255, 255)");
    expect(frame.arrivingBorderTop).toBe("rgb(230, 228, 223)");
    expect(frame.arrivingBorderLeft).toBe("rgb(230, 228, 223)");
    expect(frame.arrivingBorderRight).toBe("rgb(230, 228, 223)");
    expect(frame.arrivingTransition).not.toContain("background-color");
    expect(frame.arrivingTransition).not.toContain("border-color");
    // Dark leg: same one-frame settle from the obsidian canvas side.
    await page.addInitScript(() => localStorage.setItem("relay-theme", "dark"));
    await page.reload({ waitUntil: "domcontentloaded" });
    await expect.poll(() => page.evaluate(() => document.documentElement.classList.contains("dark"))).toBe(true);
    const t1Dark = page.locator(`[data-test="workbench-window-tab"][data-scope-key="${LOCAL}:t1"]`);
    const t2Dark = page.locator(`[data-test="workbench-window-tab"][data-scope-key="${LOCAL}:t2"]`);
    await t2Dark.hover();
    await t2Dark.click();
    const darkFrame = await page.evaluate((scopePrefix) => {
      const departing = document.querySelector(`[data-test="workbench-window-tab"][data-scope-key="${scopePrefix}:t1"]`) as HTMLElement;
      const arriving = document.querySelector(`[data-test="workbench-window-tab"][data-scope-key="${scopePrefix}:t2"]`) as HTMLElement;
      const d = getComputedStyle(departing);
      const a = getComputedStyle(arriving);
      return {
        departingBg: d.backgroundColor,
        departingBorderBottom: d.borderBottomColor,
        arrivingBg: a.backgroundColor,
        arrivingBorderTop: a.borderTopColor,
      };
    }, LOCAL);
    expect(darkFrame.departingBg).toBe("rgba(0, 0, 0, 0)");
    expect(darkFrame.departingBorderBottom).toBe("rgba(0, 0, 0, 0)");
    expect(darkFrame.arrivingBg).toBe("rgb(23, 24, 27)");
    expect(darkFrame.arrivingBorderTop).toBe("rgba(255, 255, 255, 0.1)");
    await expectNoOverflow(page);
    expect(errors).toEqual([]);
  });

  test("keyboard: arrows move between window tabs and focus never lands on BODY", async ({ page }) => {
    test.skip(isMobile(), "desktop window strip");
    const errors = await trackErrors(page);
    await boot(page);
    await openDesktopThread(page, "t1");
    await openDesktopThread(page, "t2");
    const t1 = page.locator(`[data-test="workbench-window-tab"][data-scope-key="${LOCAL}:t1"] .window-tab-main`);
    const t2 = page.locator(`[data-test="workbench-window-tab"][data-scope-key="${LOCAL}:t2"] .window-tab-main`);
    await t2.focus();
    await page.keyboard.press("ArrowLeft");
    // Roving focus moves to the previous tab's main button (activation still
    // needs Enter/click, matching the window-tabs unit semantics).
    await expect.poll(async () => t1.evaluate((el) => el === document.activeElement)).toBe(true);
    const focusedKey = await page.evaluate(() => {
      const el = document.activeElement as HTMLElement | null;
      return el?.closest('[data-test="workbench-window-tab"]')?.getAttribute("data-scope-key") ?? "BODY";
    });
    expect(focusedKey).not.toBe("BODY");
    await page.keyboard.press("Enter");
    await expect(page.locator(`[data-test="workbench-window-tab"][data-scope-key="${LOCAL}:t1"]`)).toHaveAttribute("data-active", "true");
    await expectNoOverflow(page);
    expect(errors).toEqual([]);
  });

  test("mobile: toolbar never renders, zero regression", async ({ page }) => {
    test.skip(!isMobile(), "mobile project only");
    const errors = await trackErrors(page);
    await boot(page);
    await expect(page.locator(".workbench-toolbar")).toHaveCount(0);
    await expect(page.getByTestId("workbench-window-tab")).toHaveCount(0);
    await expectNoOverflow(page);
    expect(errors).toEqual([]);
  });
});
