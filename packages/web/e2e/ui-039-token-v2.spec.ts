import { test, expect, openMobileActions } from "./fixtures";
import type { Page } from "@playwright/test";

/**
 * UI-039 dual-project E2E (UI-038 baseline K1–K14): Token v2 overlays,
 * asymmetric open/close, zero-shadow capsule, faint kbd, recessed stage
 * wells in both themes (K9 dark close-up saved to a PNG), typography and the
 * reduced-motion floor. Source-level contracts live in
 * src/__tests__/thread/ui-039-token-v2.test.ts.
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

async function bootDark(page: Page): Promise<void> {
  await page.addInitScript(() => localStorage.setItem("relay-theme", "dark"));
  await page.emulateMedia({ colorScheme: "dark" });
  await boot(page);
  await expect.poll(() => page.evaluate(() => document.documentElement.classList.contains("dark"))).toBe(true);
}

async function openThread(page: Page): Promise<void> {
  await page.getByTestId("thread-row-t1").locator(".thread-row-main").click();
  await expect(page.getByTestId("thread-composer-text")).toBeAttached();
}

async function openFileTab(page: Page): Promise<void> {
  await page.getByTestId("workbench-files-toggle").click();
  await expect(page.getByTestId("files-panel")).toBeVisible();
  await page.getByTestId("tree-row").filter({ hasText: "README.md" }).click();
  await expect(page.getByTestId("center-tab-file")).toHaveClass(/active/);
  await expect(page.locator(".center-tab-scroller")).toBeVisible();
}

/** Injects the global .stream-md recipe into the real page for computed proof. */
async function injectMarkdownProbe(page: Page): Promise<void> {
  await page.evaluate(() => {
    const host = document.createElement("div");
    host.className = "stream-md";
    host.setAttribute("data-test", "ui039-markdown-probe");
    host.style.cssText = "position:fixed;left:16px;top:16px;width:420px;z-index:9999;background:rgb(var(--c-bg));padding:12px;";
    host.innerHTML = [
      '<pre data-test="ui039-pre"><code>const answer = 42;</code></pre>',
      '<p data-test="ui039-prose">inline <code data-test="ui039-inline">token</code> prose</p>',
      '<h2 data-test="ui039-h2">Balanced heading</h2>',
    ].join("");
    document.body.appendChild(host);
  });
}

type PopRecord = { cls: string; duration: string; transform: string };

/** Watches class flips on .select-panel and records the computed transition at each flip. */
async function watchPopClasses(page: Page): Promise<void> {
  await page.evaluate(() => {
    const store = { records: [] as PopRecord[] };
    (window as unknown as { __ui039Pop: typeof store }).__ui039Pop = store;
    const observer = new MutationObserver((records) => {
      for (const record of records) {
        const el = record.target as HTMLElement;
        if (!el.classList?.contains("select-panel")) continue;
        const style = getComputedStyle(el);
        store.records.push({
          cls: el.className,
          duration: style.transitionDuration,
          transform: style.transform,
        });
      }
    });
    observer.observe(document.body, { subtree: true, attributes: true, attributeFilter: ["class"] });
  });
}

async function popRecords(page: Page): Promise<PopRecord[]> {
  return page.evaluate(() => (window as unknown as { __ui039Pop: { records: PopRecord[] } }).__ui039Pop.records);
}

async function openNewThreadDialog(page: Page): Promise<void> {
  await page.getByTestId("workbench-new").click();
  await expect(page.getByTestId("thread-dialog")).toBeVisible();
}

/** Opens the workspace SelectMenu inside the new-thread dialog. */
async function openWorkspaceMenu(page: Page): Promise<void> {
  await page.getByTestId("thread-dialog-workspace").click();
  await expect(page.locator(".select-panel")).toBeVisible();
}

async function closeWorkspaceMenu(page: Page): Promise<void> {
  await page.locator('[data-test="workspace-option"]').first().dispatchEvent("mousedown");
  await expect(page.locator(".select-panel")).toHaveCount(0);
}

/**
 * Waits for the 250ms enter transition to actually settle before closing.
 * Without this, a slow runner closes mid-enter and the leave starts from the
 * interrupted .97 instead of scale(1).
 */
async function waitMenuEnterSettled(page: Page): Promise<void> {
  await expect.poll(() => page.evaluate(() => {
    const panel = document.querySelector(".select-panel") as HTMLElement | null;
    if (!panel) return false;
    if (panel.classList.contains("ui-pop-enter-active")) return false;
    const transform = getComputedStyle(panel).transform;
    if (transform === "none") return true;
    const scale = Number(/matrix\(([^,]+),/.exec(transform)?.[1] ?? "0");
    return scale >= 0.999;
  }), { timeout: 5_000 }).toBe(true);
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

async function expectNoOverflow(page: Page): Promise<void> {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(1);
}

test.describe("UI-039 light theme pilots", () => {
  test("K5/K6/K8/K11: pop shadow, zero-shadow capsule, faint kbd, text wrap", async ({ page }) => {
    test.skip(isMobile(), "desktop workbench surfaces");
    const errors = await trackErrors(page);
    await boot(page);

    // K8 — kbd scrolls to the faint step; its border stays hairline-strong.
    const kbd = await page.locator(".thread-sidebar-search-kbd").evaluate((el) => {
      const style = getComputedStyle(el);
      return { color: style.color, border: style.borderTopColor };
    });
    expect(kbd.color).toBe("rgb(142, 136, 123)");
    expect(kbd.border).toBe("rgba(60, 56, 48, 0.16)");

    // K6 — the center capsule still paints zero shadow on the seg track.
    await openThread(page);
    await openFileTab(page);
    const strip = await page.evaluate(() => {
      const read = (selector: string) => {
        const el = document.querySelector(selector) as HTMLElement | null;
        if (!el) return null;
        const style = getComputedStyle(el);
        return { background: style.backgroundColor, boxShadow: style.boxShadow };
      };
      return { scroller: read(".center-tab-scroller"), active: read(".center-tab.active") };
    });
    expect(strip.scroller?.background).toBe("rgb(236, 234, 228)");
    expect(strip.active?.background).toBe("rgb(255, 255, 255)");
    expect(strip.active?.boxShadow).toBe("none");

    // K4/K5/K10 — dialog shadow stays 32px, enters on the v2 open band, and the
    // SelectMenu pop matches --shadow-pop exactly.
    await openNewThreadDialog(page);
    const dialog = await page.locator(".thread-dialog").evaluate((el) => {
      const style = getComputedStyle(el);
      return { shadow: style.boxShadow, name: style.animationName, duration: style.animationDuration };
    });
    expect(dialog.shadow).toContain("32px");
    expect(dialog.shadow).not.toContain("80px");
    expect(dialog.shadow).not.toContain("inset");
    expect(dialog.name).toContain("thread-dialog-panel-in");
    expect(dialog.duration).toBe("0.25s");

    await watchPopClasses(page);
    await openWorkspaceMenu(page);
    const menu = await page.evaluate(() => {
      const panel = document.querySelector(".select-panel") as HTMLElement;
      const probe = document.createElement("div");
      probe.style.boxShadow = "var(--shadow-pop)";
      document.body.appendChild(probe);
      const result = {
        computed: getComputedStyle(panel).boxShadow,
        token: getComputedStyle(probe).boxShadow,
        background: getComputedStyle(panel).backgroundColor,
      };
      probe.remove();
      return result;
    });
    expect(menu.computed).toBe(menu.token);
    expect(menu.computed).toContain("0px 8px 32px");
    expect(menu.computed).toContain("0.14");
    expect(menu.computed).not.toContain("inset");
    // Let the 250ms enter finish before closing, so the leave starts from 1.
    await waitMenuEnterSettled(page);
    await closeWorkspaceMenu(page);
    await page.waitForTimeout(200);

    // K10 — open runs 250ms from scale(.97), close runs 150ms to scale(.99).
    const records = await popRecords(page);
    const enterActive = records.find((record) => record.cls.includes("ui-pop-enter-active"));
    const enterFrom = records.find((record) => record.cls.includes("ui-pop-enter-from"));
    const leaveActive = records.find((record) => record.cls.includes("ui-pop-leave-active"));
    const leaveTo = records.find((record) => record.cls.includes("ui-pop-leave-to"));
    expect(enterActive?.duration, JSON.stringify(records)).toContain("0.25s");
    expect(enterFrom?.transform).toBe("matrix(0.97, 0, 0, 0.97, 0, 0)");
    expect(leaveActive?.duration, JSON.stringify(records)).toContain("0.15s");
    expect(leaveTo, JSON.stringify(records)).toBeDefined();
    const leaveScale = Number(/matrix\(([^,]+),/.exec(leaveTo?.transform ?? "")?.[1] ?? "0");
    expect(leaveScale, JSON.stringify(records)).toBeGreaterThanOrEqual(0.985);
    expect(leaveScale).toBeLessThanOrEqual(1);

    // K11 — global typography rules resolve on real elements.
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("thread-dialog")).toHaveCount(0);
    const wraps = await page.evaluate(() => {
      const h2 = document.createElement("h2");
      const p = document.createElement("p");
      h2.textContent = "Heading";
      p.textContent = "Body copy";
      document.body.append(h2, p);
      const read = (el: HTMLElement) => getComputedStyle(el).getPropertyValue("text-wrap");
      const result = { heading: read(h2), prose: read(p) };
      h2.remove();
      p.remove();
      return result;
    });
    expect(wraps.heading).toBe("balance");
    expect(wraps.prose).toBe("pretty");

    await expectNoOverflow(page);
    expect(errors).toEqual([]);
  });

  test("K9 light: recessed code well reads stage + stage-border", async ({ page }) => {
    test.skip(isMobile(), "desktop markdown probe");
    await boot(page);
    await injectMarkdownProbe(page);
    const probe = await page.evaluate(() => {
      const pre = document.querySelector('[data-test="ui039-pre"]') as HTMLElement;
      const inline = document.querySelector('[data-test="ui039-inline"]') as HTMLElement;
      const preStyle = getComputedStyle(pre);
      const chip = document.createElement("span");
      chip.style.background = "var(--code-chip-bg)";
      document.body.appendChild(chip);
      const chipBackground = getComputedStyle(chip).backgroundColor;
      chip.remove();
      return {
        background: preStyle.backgroundColor,
        border: preStyle.borderTopColor,
        borderWidth: preStyle.borderTopWidth,
        inlineBackground: getComputedStyle(inline).backgroundColor,
        chipBackground,
      };
    });
    expect(probe.background).toBe("rgb(245, 244, 240)");
    expect(probe.border).toBe("rgba(60, 56, 48, 0.16)");
    expect(probe.borderWidth).toBe("1px");
    expect(probe.inlineBackground).toBe(probe.chipBackground);
    expect(probe.inlineBackground).toMatch(/^rgba\(24, 24, 27, 0\.04/);
    await expectNoOverflow(page);
  });

  test("K10 reduced motion: v2 durations collapse and animations stop", async ({ page }) => {
    test.skip(isMobile(), "desktop reduced-motion pass");
    await page.emulateMedia({ reducedMotion: "reduce" });
    await boot(page);
    await openNewThreadDialog(page);
    const dialogAnim = await page.locator(".thread-dialog").evaluate((el) => getComputedStyle(el).animationName);
    expect(dialogAnim).toBe("none");
    // The v2 duration tokens collapse to 0 inside the trailing reduce block.
    const tokens = await page.evaluate(() => {
      const root = getComputedStyle(document.documentElement);
      return ["--dur-stagger", "--dur-quick", "--dur-resize", "--dur-open", "--dur-close"].map((name) => root.getPropertyValue(name).trim());
    });
    expect(tokens).toEqual(["0ms", "0ms", "0ms", "0ms", "0ms"]);
    await watchPopClasses(page);
    await openWorkspaceMenu(page);
    await closeWorkspaceMenu(page);
    await page.waitForTimeout(200);
    const records = await popRecords(page);
    const active = records.filter((record) => record.cls.includes("ui-pop-enter-active") || record.cls.includes("ui-pop-leave-active"));
    expect(active.length).toBeGreaterThan(0);
    for (const record of active) {
      // Only the shared 100ms fade survives; no scale/slide/offset does.
      expect(record.duration, JSON.stringify(records)).toContain("0.1s");
      expect(record.transform).toBe("none");
    }
  });
});

test.describe("UI-039 dark theme pilots", () => {
  test("K3/K5/K8/K9: highlight prefix on overlays, dark kbd and stage direction", async ({ page }, testInfo) => {
    test.skip(isMobile(), "desktop dark surfaces");
    const errors = await trackErrors(page);
    await bootDark(page);

    const kbdColor = await page.locator(".thread-sidebar-search-kbd").evaluate((el) => getComputedStyle(el).color);
    expect(kbdColor).toBe("rgb(110, 112, 118)");

    await openNewThreadDialog(page);
    const dialogShadow = await page.locator(".thread-dialog").evaluate((el) => getComputedStyle(el).boxShadow);
    expect(dialogShadow).toContain("inset");
    expect(dialogShadow).toContain("32px");
    expect(dialogShadow).toContain("0.45");

    await openWorkspaceMenu(page);
    const menu = await page.evaluate(() => {
      const panel = document.querySelector(".select-panel") as HTMLElement;
      const probe = document.createElement("div");
      probe.style.boxShadow = "var(--shadow-pop)";
      document.body.appendChild(probe);
      const result = { computed: getComputedStyle(panel).boxShadow, token: getComputedStyle(probe).boxShadow };
      probe.remove();
      return result;
    });
    expect(menu.computed).toBe(menu.token);
    expect(menu.computed).toContain("inset");
    expect(menu.computed).toContain("0.45");
    await closeWorkspaceMenu(page);
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("thread-dialog")).toHaveCount(0);

    // K9 — dark stage is one step darker than bg, carried by stage-border.
    await injectMarkdownProbe(page);
    const probe = await page.evaluate(() => {
      const pre = document.querySelector('[data-test="ui039-pre"]') as HTMLElement;
      const inline = document.querySelector('[data-test="ui039-inline"]') as HTMLElement;
      const preStyle = getComputedStyle(pre);
      const chip = document.createElement("span");
      chip.style.background = "var(--code-chip-bg)";
      document.body.appendChild(chip);
      const chipBackground = getComputedStyle(chip).backgroundColor;
      chip.remove();
      return {
        background: preStyle.backgroundColor,
        border: preStyle.borderTopColor,
        inlineBackground: getComputedStyle(inline).backgroundColor,
        chipBackground,
      };
    });
    expect(probe.background).toBe("rgb(13, 14, 16)");
    expect(probe.border).toBe("rgba(255, 255, 255, 0.12)");
    expect(probe.inlineBackground).toBe(probe.chipBackground);
    // K9 dark direction: the well is strictly darker than the real pane ground.
    const ground = await page.evaluate(() => {
      const el = document.createElement("div");
      el.style.background = "rgb(var(--c-bg))";
      document.body.appendChild(el);
      const value = getComputedStyle(el).backgroundColor;
      el.remove();
      return value;
    });
    expect(ground).toBe("rgb(17, 18, 20)");
    expect(luminance(parseRgb(probe.background))).toBeLessThan(luminance(parseRgb(ground)));

    // K12 dark: fg-subtle stays AA on the capsule face (surface-2 == raised 34 36 40).
    const darkContrast = await page.evaluate(() => {
      const host = document.createElement("div");
      const subtle = document.createElement("span");
      const face = document.createElement("span");
      subtle.style.color = "rgb(var(--c-fg-subtle))";
      face.style.background = "rgb(var(--c-surface-2))";
      host.append(subtle, face);
      document.body.appendChild(host);
      const result = {
        subtle: getComputedStyle(subtle).color,
        surface2: getComputedStyle(face).backgroundColor,
      };
      host.remove();
      return result;
    });
    expect(darkContrast.surface2).toBe("rgb(34, 36, 40)");
    expect(contrastRatio(darkContrast.subtle, darkContrast.surface2)).toBeGreaterThanOrEqual(4.5);

    // K9 visual sign-off capture: the dark code block close-up (inside the run's
    // output dir, so it also works on hosts without /private/tmp).
    const shot = testInfo.outputPath("ui039-k9-dark-codeblock.png");
    await page.locator('[data-test="ui039-markdown-probe"]').screenshot({ path: shot });

    await expectNoOverflow(page);
    expect(errors).toEqual([]);
  });
});

test.describe("UI-039 cross-project typography rail", () => {
  test("K11/K13: no horizontal overflow and text-wrap resolves on this viewport", async ({ page }) => {
    await boot(page);
    if (isMobile()) {
      // Coarse pointer keeps the ⌘K glyph out of the way (K8 regression rail).
      const kbdDisplay = await page.locator(".thread-sidebar-search-kbd").evaluate((el) => getComputedStyle(el).display);
      expect(kbdDisplay).toBe("none");
      await openMobileActions(page);
    }
    const wraps = await page.evaluate(() => {
      const h2 = document.createElement("h2");
      const p = document.createElement("p");
      h2.textContent = "Heading";
      p.textContent = "Body copy";
      document.body.append(h2, p);
      const read = (el: HTMLElement) => getComputedStyle(el).getPropertyValue("text-wrap");
      const result = { heading: read(h2), prose: read(p) };
      h2.remove();
      p.remove();
      return result;
    });
    expect(wraps.heading).toBe("balance");
    expect(wraps.prose).toBe("pretty");
    await expectNoOverflow(page);
  });
});
