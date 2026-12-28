import { test, expect, openMobileActions } from "./fixtures";
import type { Page } from "@playwright/test";

/**
 * UI-019 PR-A dual-project E2E (UI-017 §2/§5, UI-018 A-01..A-14): warm
 * paper-stone / obsidian-ink tokens, 12px inset canvas at zero shadow,
 * 256px sidebar, search card + ⌘K, matte selected capsule, L-shaped
 * branch guides (source-pinned in the unit test; the mock hub has no
 * nested rows), footer health line with no healthy green dot and the
 * unique sidebar-settings entry, zero-displacement row actions.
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

async function expectNoOverflow(page: Page): Promise<void> {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(1);
}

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

async function selectRow(page: Page): Promise<void> {
  await page.getByTestId("thread-row-t1").locator(".thread-row-main").click();
  await expect(page.getByTestId("thread-row-t1")).toHaveClass(/active/);
}

test.describe("UI-019 A1/A2: tokens and inset canvas", () => {
  test("light: paper-stone shell, white 12px canvas at zero shadow, ink tokens", async ({ page }) => {
    test.skip(isMobile(), "desktop inset canvas");
    const errors = await trackErrors(page);
    await page.emulateMedia({ colorScheme: "light" });
    await boot(page);
    await selectRow(page);
    await page.waitForTimeout(300); // let the 120ms row transition settle to its exact colour
    const probe = await page.evaluate(() => {
      const styleOf = (selector: string) => {
        const el = document.querySelector(selector) as HTMLElement;
        const style = getComputedStyle(el);
        return {
          background: style.backgroundColor,
          boxShadow: style.boxShadow,
          borderColor: style.borderTopColor,
          radius: style.borderTopLeftRadius,
          color: style.color,
          width: el.getBoundingClientRect().width,
        };
      };
      const root = getComputedStyle(document.documentElement);
      return {
        shell: styleOf('[data-test="workbench-shell"]'),
        sidebar: styleOf(".workbench-sidebar"),
        main: styleOf(".workbench-main"),
        activeRow: styleOf(".thread-row.active"),
        tokens: {
          bg: root.getPropertyValue("--c-bg").trim(),
          accent: root.getPropertyValue("--c-accent").trim(),
          focus: root.getPropertyValue("--c-focus").trim(),
          edge: root.getPropertyValue("--c-edge").trim(),
          shadowCard: root.getPropertyValue("--shadow-card").trim(),
        },
      };
    });
    expect(probe.shell.background).toBe("rgb(247, 246, 243)");
    expect(probe.sidebar.background).toBe("rgb(247, 246, 243)");
    expect(Math.abs(probe.sidebar.width - 256)).toBeLessThanOrEqual(1);
    expect(probe.main.background).toBe("rgb(255, 255, 255)");
    expect(probe.main.radius).toBe("12px");
    expect(probe.main.boxShadow).toBe("none");
    expect(probe.main.borderColor).toBe("rgb(230, 228, 223)");
    expect(probe.activeRow.background).toBe("rgb(236, 234, 228)");
    expect(probe.activeRow.boxShadow).toBe("none");
    expect(probe.activeRow.radius).toBe("8px");
    expect(contrastRatio(probe.activeRow.color, probe.activeRow.background)).toBeGreaterThanOrEqual(7);
    expect(probe.tokens.bg).toBe("247 246 243");
    expect(probe.tokens.accent).toBe("24 24 27");
    expect(probe.tokens.focus).toBe("24 24 27");
    expect(probe.tokens.edge).toBe("142 136 123");
    expect(probe.tokens.shadowCard).toBe("none");
    await expectNoOverflow(page);
    expect(errors).toEqual([]);
  });

  test("dark: obsidian shell, graphite canvas and soft-white ink tokens", async ({ page }) => {
    test.skip(isMobile(), "desktop inset canvas");
    const errors = await trackErrors(page);
    await page.addInitScript(() => localStorage.setItem("relay-theme", "dark"));
    await page.emulateMedia({ colorScheme: "dark" });
    await boot(page);
    await expect.poll(() => page.evaluate(() => document.documentElement.classList.contains("dark"))).toBe(true);
    await selectRow(page);
    await page.waitForTimeout(300); // let the 120ms row transition settle to its exact colour
    const probe = await page.evaluate(() => {
      const styleOf = (selector: string) => {
        const el = document.querySelector(selector) as HTMLElement;
        const style = getComputedStyle(el);
        return { background: style.backgroundColor, boxShadow: style.boxShadow, radius: style.borderTopLeftRadius, color: style.color };
      };
      const root = getComputedStyle(document.documentElement);
      return {
        shell: styleOf('[data-test="workbench-shell"]'),
        sidebar: styleOf(".workbench-sidebar"),
        main: styleOf(".workbench-main"),
        activeRow: styleOf(".thread-row.active"),
        tokens: {
          bg: root.getPropertyValue("--c-bg").trim(),
          accent: root.getPropertyValue("--c-accent").trim(),
          focus: root.getPropertyValue("--c-focus").trim(),
        },
      };
    });
    expect(probe.shell.background).toBe("rgb(17, 18, 20)");
    expect(probe.sidebar.background).toBe("rgb(17, 18, 20)");
    expect(probe.main.background).toBe("rgb(23, 24, 27)");
    expect(probe.main.radius).toBe("12px");
    expect(probe.main.boxShadow).toBe("none");
    expect(probe.activeRow.background).toBe("rgb(34, 36, 40)");
    expect(probe.activeRow.boxShadow).toBe("none");
    expect(contrastRatio(probe.activeRow.color, probe.activeRow.background)).toBeGreaterThanOrEqual(7);
    expect(probe.tokens.bg).toBe("17 18 20");
    expect(probe.tokens.accent).toBe("244 244 245");
    expect(probe.tokens.focus).toBe("244 244 245");
    // UI-029 P0-2 (dark, supersedes R2 2px ink ring): focus is a single soft
    // 1px neutral border, no outline/shadow ring, card drops to surface.
    await page.getByTestId("thread-sidebar-search").focus();
    await page.waitForTimeout(250); // let the 120ms border-color transition settle
    const focused = await page.locator(".thread-sidebar-search").evaluate((el) => {
      const style = getComputedStyle(el);
      return {
        borderColor: style.borderTopColor,
        borderWidth: style.borderTopWidth,
        outlineStyle: style.outlineStyle,
        outlineWidth: style.outlineWidth,
        boxShadow: style.boxShadow,
        background: style.backgroundColor,
      };
    });
    expect(focused.borderColor).toBe("rgba(255, 255, 255, 0.26)");
    expect(focused.borderWidth).toBe("1px");
    expect(focused.outlineStyle).toBe("none");
    expect(focused.boxShadow).toBe("none");
    expect(focused.background).toBe("rgb(23, 24, 27)");
    expect(errors).toEqual([]);
  });

  test("collapse: sidebar folds to 0 and returns to 256 without height jumps", async ({ page }) => {
    test.skip(isMobile(), "desktop collapse");
    await boot(page);
    const main = page.locator(".workbench-main");
    const heightBefore = (await main.boundingBox())!.height;
    await page.getByTestId("workbench-sidebar-toggle").first().click();
    await expect.poll(async () => Math.round((await page.locator(".workbench-sidebar").boundingBox())?.width ?? -1)).toBe(0);
    const collapsed = await main.evaluate((el) => ({ marginLeft: getComputedStyle(el).marginLeft, height: el.getBoundingClientRect().height }));
    expect(collapsed.marginLeft).toBe("8px");
    expect(Math.abs(collapsed.height - heightBefore)).toBeLessThan(0.5);
    await page.getByTestId("workbench-sidebar-toggle").first().click();
    await expect.poll(async () => Math.round((await page.locator(".workbench-sidebar").boundingBox())?.width ?? -1)).toBe(256);
    await expectNoOverflow(page);
  });

  test("1024 narrow desktop: inset canvas and 256px sidebar both hold", async ({ page }) => {
    test.skip(isMobile(), "desktop canvas");
    await boot(page);
    await page.setViewportSize({ width: 1024, height: 800 });
    await expect.poll(async () => Math.round((await page.locator(".workbench-sidebar").boundingBox())?.width ?? -1)).toBe(256);
    const main = await page.locator(".workbench-main").evaluate((el) => getComputedStyle(el).borderTopLeftRadius);
    expect(main).toBe("12px");
    await expectNoOverflow(page);
  });
});

test.describe("UI-019 A3: sidebar reshaping", () => {
  test("search card is a 10px bordered card with a visible ⌘K hint on fine pointers", async ({ page }) => {
    test.skip(isMobile(), "fine-pointer kbd hint");
    await boot(page);
    const search = page.locator(".thread-sidebar-search");
    const radius = await search.evaluate((el) => getComputedStyle(el).borderTopLeftRadius);
    expect(radius).toBe("10px");
    const kbd = page.locator(".thread-sidebar-search-kbd");
    await expect(kbd).toBeVisible();
    await expect(kbd).toHaveText("⌘K");
    const border = await search.evaluate((el) => getComputedStyle(el).borderTopColor);
    expect(border).toBe("rgb(230, 228, 223)");
    // UI-029 P0-2: keyboard focus is a single soft 1px neutral border on the white card.
    await page.getByTestId("thread-sidebar-search").focus();
    await page.waitForTimeout(250); // let the 120ms border-color transition settle
    const focused = await search.evaluate((el) => {
      const style = getComputedStyle(el);
      return {
        borderColor: style.borderTopColor,
        borderWidth: style.borderTopWidth,
        outlineWidth: style.outlineWidth,
        outlineStyle: style.outlineStyle,
        boxShadow: style.boxShadow,
        background: style.backgroundColor,
      };
    });
    expect(focused.borderColor).toBe("rgba(24, 24, 27, 0.28)");
    expect(focused.borderWidth).toBe("1px");
    expect(focused.outlineStyle).toBe("none");
    expect(focused.boxShadow).toBe("none");
    expect(focused.background).toBe("rgb(255, 255, 255)");
  });

  test("footer: healthy stays quiet (no dot, no green), settings entry is unique and navigates", async ({ page }) => {
    test.skip(isMobile(), "desktop footer");
    const errors = await trackErrors(page);
    await boot(page);
    await expect(page.getByTestId("sidebar-footer")).toBeVisible();
    await expect(page.getByTestId("sidebar-footer-dot")).toHaveCount(0);
    await expect(page.getByTestId("connection-badge")).toHaveCount(0);
    const greenInFooter = await page.getByTestId("sidebar-footer").evaluate((root) => {
      const greens: string[] = [];
      for (const el of Array.from(root.querySelectorAll("*"))) {
        const rect = el.getBoundingClientRect();
        if (!rect.width || rect.width > 14 || rect.height > 14) continue;
        const style = getComputedStyle(el);
        if (parseFloat(style.borderTopLeftRadius) < Math.min(rect.width, rect.height) / 2 - 0.5) continue;
        const match = style.backgroundColor.match(/rgba?\(([^)]+)\)/);
        if (!match) continue;
        const [r, g, b] = match[1]!.split(",").map((v) => parseFloat(v));
        const max = Math.max(r!, g!, b!);
        if (max > 0 && g === max && (max - Math.min(r!, g!, b!)) / max >= 0.25 && r! <= g! * 0.85) greens.push(style.backgroundColor);
      }
      return greens;
    });
    expect(greenInFooter).toEqual([]);
    const settings = page.getByTestId("sidebar-settings");
    await expect(settings).toHaveCount(1);
    await expect(settings).toHaveAttribute("href", "/settings");
    await expect(settings).toBeVisible();
    // The desktop more-menu entry stays, so settings is reachable collapsed too.
    await page.getByTestId("workbench-sidebar-toggle").first().click();
    await expect.poll(async () => Math.round((await page.locator(".workbench-sidebar").boundingBox())?.width ?? -1)).toBe(0);
    await page.getByTestId("workbench-more-toggle").click();
    await expect(page.getByTestId("workbench-settings")).toBeVisible();
    await page.keyboard.press("Escape");
    await page.getByTestId("workbench-sidebar-toggle").first().click();
    await expect.poll(async () => Math.round((await page.locator(".workbench-sidebar").boundingBox())?.width ?? -1)).toBe(256);
    await settings.focus();
    await expect.poll(() => page.evaluate(() => document.activeElement?.getAttribute("data-test"))).toBe("sidebar-settings");
    await settings.click();
    await page.waitForURL(/\/settings$/, { timeout: 15_000 });
    expect(errors).toEqual([]);
  });

  test("row actions fade in place: hover changes opacity only, zero row displacement", async ({ page }) => {
    test.skip(isMobile(), "fine-pointer hover reveal");
    await boot(page);
    const row = page.getByTestId("thread-row-t1");
    const actions = row.locator(".thread-row-actions");
    const title = row.locator(".thread-row-title");
    const before = (await row.boundingBox())!;
    const titleBefore = (await title.boundingBox())!;
    expect(await actions.evaluate((el) => getComputedStyle(el).opacity)).toBe("0");
    await row.hover();
    await expect.poll(() => actions.evaluate((el) => getComputedStyle(el).opacity)).toBe("1");
    const after = (await row.boundingBox())!;
    const titleAfter = (await title.boundingBox())!;
    expect(Math.abs(after.width - before.width)).toBe(0);
    expect(Math.abs(after.height - before.height)).toBe(0);
    expect(Math.abs(titleAfter.x - titleBefore.x)).toBe(0);
    expect(Math.abs(titleAfter.width - titleBefore.width)).toBe(0);
    const numeric = await row.locator(".thread-row-badges").evaluate((el) => getComputedStyle(el).fontVariantNumeric);
    expect(numeric).toContain("tabular-nums");
  });

  test("reduced motion flattens the sidebar and row-action transitions", async ({ page }) => {
    test.skip(isMobile(), "desktop motion");
    const errors = await trackErrors(page);
    await page.emulateMedia({ reducedMotion: "reduce" });
    await boot(page);
    const sidebarDuration = await page.locator(".workbench-sidebar").evaluate((el) => getComputedStyle(el).transitionDuration);
    expect(sidebarDuration).toBe("0s");
    const actionDuration = await page.getByTestId("thread-row-t1").locator(".thread-row-actions").evaluate((el) => getComputedStyle(el).transitionDuration);
    expect(actionDuration).toBe("0s");
    expect(errors).toEqual([]);
  });
});

test.describe("UI-019 mobile invariants", () => {
  test("mobile home: full-bleed canvas, no footer, no overflow at 390 and 320", async ({ page }) => {
    test.skip(!isMobile(), "mobile project only");
    const errors = await trackErrors(page);
    await boot(page);
    await expect(page.getByTestId("sidebar-footer")).toHaveCount(0);
    const probe = await page.locator(".workbench-main").evaluate((el) => {
      const style = getComputedStyle(el);
      return { margin: style.marginLeft, radius: style.borderTopLeftRadius, shadow: style.boxShadow };
    });
    expect(probe.margin).toBe("0px");
    expect(probe.radius).toBe("0px");
    expect(probe.shadow).toBe("none");
    const rowHeight = (await page.getByTestId("thread-row-t1").boundingBox())!.height;
    expect(rowHeight).toBeGreaterThanOrEqual(52);
    await expectNoOverflow(page);
    await page.setViewportSize({ width: 320, height: 700 });
    await page.waitForTimeout(200);
    await expectNoOverflow(page);
    expect(errors).toEqual([]);
  });

  test("R2 B-2: session drawer (!home) shows the footer with a >=44px settings gear inside the viewport", async ({ page }) => {
    test.skip(!isMobile(), "mobile project only");
    const errors = await trackErrors(page);
    await boot(page);
    await page.getByTestId("thread-row-t1").locator(".thread-row-main").click();
    await expect(page.getByTestId("thread-title")).toBeVisible();
    await openMobileActions(page);
    await page.getByTestId("workbench-sidebar-toggle").click();
    await expect(page.getByTestId("workbench-sidebar-host")).toHaveClass(/is-open/);
    const footer = page.getByTestId("sidebar-footer");
    await expect(footer).toBeVisible();
    // Poll past the 260ms drawer slide so the measured box is the settled
    // 44px target, not a mid-transition frame (UI-022 R2 P2).
    await expect.poll(async () => {
      const box = await page.getByTestId("sidebar-settings").boundingBox();
      return box ? Math.min(box.width, box.height) : 0;
    }, { timeout: 5_000 }).toBeGreaterThanOrEqual(44);
    const footerBox = (await footer.boundingBox())!;
    const viewportHeight = await page.evaluate(() => window.innerHeight);
    expect(footerBox.y + footerBox.height).toBeLessThanOrEqual(viewportHeight + 1);
    const gearSettled = (await page.getByTestId("sidebar-settings").boundingBox())!;
    expect(gearSettled.y + gearSettled.height).toBeLessThanOrEqual(viewportHeight + 1);
    await expectNoOverflow(page);
    expect(errors).toEqual([]);
  });
});
