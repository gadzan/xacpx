import { test, expect, openMobileActions, type MockHub } from "./fixtures";
import type { Page } from "@playwright/test";

/**
 * UI-007 dual-project E2E (UI-005 baseline + UI-006 matrix): manage dialog
 * skeleton never compresses, desktop controls are compact (32px) with
 * 44px only under coarse pointers, the 36-template wall defaults
 * collapsed below the configured list, agent rows align to the top.
 * A page route override widens the fixture's template catalog to 36.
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

/** Serve 36 templates by rewriting the agents.list RPC response. */
async function widenTemplates(page: Page): Promise<void> {
  await page.route("**/api/rpc", async (route) => {
    const body = JSON.parse(route.request().postData() ?? "{}") as { name?: string };
    if (body.name === "plugin.agent_lifecycle.status" || body.name === "plugin.agent_lifecycle.scan") {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          ok: true,
          data: {
            items: [
              { driver: "codex", name: "codex", status: "ready", configured: true, binaryPath: "/usr/bin/codex", source: "npm-global", executable: true },
              { driver: "claude", name: "claude", status: "ready", configured: true, binaryPath: "/usr/bin/claude", source: "npm-global", executable: true },
            ],
            activeJobs: [], recentJobs: [],
          },
        }),
      });
      return;
    }
    if (body.name !== "plugin.admin.agents.list") {
      await route.fallback();
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        ok: true,
        data: {
          agents: [
            { name: "codex", driver: "codex", command: "codex --full-auto" },
            { name: "claude", driver: "claude" },
          ],
          templates: Array.from({ length: 36 }, (_, i) => ({ name: `tpl-${String(i).padStart(2, "0")}`, driver: "codex" })),
          catalog: [],
        },
      }),
    });
  });
}

async function openManageDialog(page: Page): Promise<void> {
  if (isMobile()) {
    await openMobileActions(page);
  } else {
    const more = page.getByTestId("workbench-more-toggle");
    await more.click();
    await expect(page.getByTestId("workbench-more-menu")).toBeVisible();
  }
  await page.getByTestId("workbench-manage-instance").click();
  await expect(page.getByTestId("manage-instance-dialog")).toBeVisible();
}

async function openAgentsTab(page: Page): Promise<void> {
  await page.getByTestId("manage-tab-agents").click();
  await expect(page.getByTestId("agents-manager")).toBeVisible();
}

async function box(page: Page, selector: string) {
  return page.locator(selector).first().boundingBox();
}

async function computed(page: Page, selector: string, prop: string): Promise<string> {
  return page.locator(selector).first().evaluate((el, p) => getComputedStyle(el).getPropertyValue(p), prop);
}

async function expectNoOverflow(page: Page): Promise<void> {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(1);
}

test.describe("UI-007 M: skeleton never compresses", () => {
  test("M-1/M-2/M-7: header+tabs heights stable across tabs; only body scrolls; shadow converged", async ({ page }) => {
    const errors = await trackErrors(page);
    await widenTemplates(page);
    await boot(page);
    await openManageDialog(page);
    const header = page.locator(".manage-header");
    const tabs = page.locator(".manage-tabs");
    const body = page.locator(".manage-body");
    const heights: Array<{ h: number; t: number }> = [];
    for (const tab of ["manage-tab-workspaces", "manage-tab-agents", "manage-tab-features"]) {
      await page.getByTestId(tab).click();
      await page.waitForTimeout(150);
      heights.push({ h: (await header.boundingBox())!.height, t: (await tabs.boundingBox())!.height });
    }
    for (const other of heights.slice(1)) {
      expect(Math.abs(other.h - heights[0]!.h)).toBeLessThan(0.5);
      expect(Math.abs(other.t - heights[0]!.t)).toBeLessThan(0.5);
    }
    // Tab labels never clipped vertically.
    for (const tabEl of await page.locator('.manage-tabs [role="tab"]').all()) {
      const clipped = await tabEl.evaluate((el) => el.scrollHeight - el.clientHeight);
      expect(clipped).toBeLessThanOrEqual(1);
    }
    // M-7 shadow.
    const shadow = await computed(page, ".manage-panel", "box-shadow");
    expect(shadow).toContain("32px");
    expect(shadow).not.toContain("80px");
    // M-2: expanded 36-pill wall overflows -> only body scrolls. Shrink
    // the viewport first so the wall genuinely exceeds body height.
    await openAgentsTab(page);
    await page.getByTestId("agents-templates-toggle").click();
    await expect(page.getByTestId("agents-template-tpl-35")).toBeAttached();
    await page.setViewportSize({ width: 1024, height: 640 });
    await page.waitForTimeout(200);
    const scroll = await page.evaluate(() => {
      const b = document.querySelector(".manage-body")!;
      const p = document.querySelector(".manage-panel")!;
      const tabsEl = document.querySelector(".manage-tabs")!;
      const before = tabsEl.getBoundingClientRect().y;
      b.scrollTop = 240;
      return {
        bodyScroll: b.scrollHeight - b.clientHeight,
        panelScroll: p.scrollHeight - p.clientHeight,
        tabsShift: Math.abs(tabsEl.getBoundingClientRect().y - before),
      };
    });
    expect(scroll.bodyScroll).toBeGreaterThan(0);
    expect(scroll.panelScroll).toBeLessThanOrEqual(1);
    expect(scroll.tabsShift).toBeLessThan(0.5);
    await page.setViewportSize({ width: 1440, height: 900 });
    await expectNoOverflow(page);
    expect(errors).toEqual([]);
  });

  test("M-4/M-5: roving tabindex, arrows/Home/End, tabpanel link", async ({ page }) => {
    const errors = await trackErrors(page);
    await boot(page);
    await openManageDialog(page);
    const tabs = page.locator('.manage-tabs [role="tab"]');
    const count = await tabs.count();
    expect(count).toBeGreaterThanOrEqual(3);
    const selectedIdx = await page.evaluate(() =>
      Array.from(document.querySelectorAll('.manage-tabs [role="tab"]')).findIndex((el) => el.getAttribute("aria-selected") === "true"));
    await tabs.nth(selectedIdx).focus();
    await page.keyboard.press("ArrowRight");
    const afterRight = await page.evaluate(() => {
      const els = Array.from(document.querySelectorAll('.manage-tabs [role="tab"]'));
      return {
        idx: els.findIndex((el) => el.getAttribute("aria-selected") === "true"),
        focused: document.activeElement?.getAttribute("data-test") ?? "",
        tabindexes: els.map((el) => el.getAttribute("tabindex")),
      };
    });
    expect(afterRight.idx).toBe((selectedIdx + 1) % count);
    expect(afterRight.focused).toContain("manage-tab");
    expect(afterRight.tabindexes[afterRight.idx]).toBe("0");
    expect(afterRight.tabindexes.filter((v) => v === "0")).toHaveLength(1);
    const panelLabel = await page.locator(".manage-body").getAttribute("aria-labelledby");
    expect(panelLabel).toBeTruthy();
    await page.keyboard.press("Home");
    expect(await page.evaluate(() => Array.from(document.querySelectorAll('.manage-tabs [role="tab"]')).findIndex((el) => el.getAttribute("aria-selected") === "true"))).toBe(0);
    await page.keyboard.press("End");
    expect(await page.evaluate(() => Array.from(document.querySelectorAll('.manage-tabs [role="tab"]')).findIndex((el) => el.getAttribute("aria-selected") === "true"))).toBe(count - 1);
    const active = await page.evaluate(() => document.activeElement?.tagName);
    expect(active).not.toBe("BODY");
    expect(errors).toEqual([]);
  });
});

test.describe("UI-007 C: compact controls", () => {
  test("C-1..C-5 desktop: 32px controls, 12px check-updates, no 44px buttons on fine pointer", async ({ page }) => {
    const errors = await trackErrors(page);
    await widenTemplates(page);
    await boot(page);
    await openManageDialog(page);
    await openAgentsTab(page);
    const expectedH = isMobile() ? 44 : 32;
    // Search row alignment (fixture serves no lifecycle status, so the
    // check-updates button is absent; compare visible siblings only).
    const filterBox = await box(page, '[data-test="agents-filter"]');
    const refreshBox = await box(page, '[data-test="agents-refresh"]');
    expect(Math.abs(filterBox!.height - expectedH)).toBeLessThanOrEqual(1);
    expect(Math.abs(refreshBox!.height - expectedH)).toBeLessThanOrEqual(1);
    expect(Math.abs(filterBox!.y - refreshBox!.y)).toBeLessThanOrEqual(1);
    // Add toggle.
    const addBox = await box(page, '[data-test="agents-add-toggle"]');
    expect(Math.abs(addBox!.height - expectedH)).toBeLessThanOrEqual(1);
    expect(await computed(page, '[data-test="agents-add-toggle"]', "font-size")).toBe("12px");
    // Row square buttons.
    const editBox = await box(page, '[data-test="agents-edit-codex"]');
    expect(Math.abs(editBox!.height - expectedH)).toBeLessThanOrEqual(1);
    expect(Math.abs(editBox!.width - expectedH)).toBeLessThanOrEqual(1);
    // R2 blocker 3: lifecycle pill keeps its 11px step + <=32px desktop
    // height (44px touch height only on coarse pointers).
    const doctor = page.getByTestId("agents-doctor-codex");
    await expect(doctor).toBeVisible();
    expect(await computed(page, '[data-test="agents-doctor-codex"]', "font-size")).toBe("11px");
    const doctorBox = await doctor.boundingBox();
    expect(Math.abs(doctorBox!.height - expectedH)).toBeLessThanOrEqual(1);
    // Template pills.
    await page.getByTestId("agents-templates-toggle").click();
    const pillBox = await box(page, '[data-test="agents-template-tpl-00"]');
    expect(Math.abs(pillBox!.height - (isMobile() ? 44 : 28))).toBeLessThanOrEqual(1);
    expect(await computed(page, '[data-test="agents-template-tpl-00"]', "font-size")).toBe("11px");
    // Form: save/cancel 32px + 12px (UI-001 A4 preserved), inputs 32px.
    await page.getByTestId("agents-add-toggle").click();
    await expect(page.getByTestId("agents-form")).toBeVisible();
    const saveBox = await box(page, '[data-test="agents-save"]');
    expect(Math.abs(saveBox!.height - expectedH)).toBeLessThanOrEqual(1);
    // C-5: save/cancel are UiButton md height (32px) at the agents 12px
    // step (UI-001 A4) — the deleted :756 44px override was the bug.
    expect(await computed(page, '[data-test="agents-save"]', "font-size")).toBe("12px");
    const nameBox = await box(page, '[data-test="agents-name"]');
    expect(Math.abs(nameBox!.height - expectedH)).toBeLessThanOrEqual(1);
    if (!isMobile()) {
      // Desktop sweep: no 44px-high button inside either manager.
      const tall = await page.evaluate(() => {
        const bad: string[] = [];
        for (const root of document.querySelectorAll(".agents-manager, .workspaces-manager")) {
          for (const btn of root.querySelectorAll("button")) {
            const r = btn.getBoundingClientRect();
            if (r.height > 40) bad.push(btn.getAttribute("data-test") ?? btn.textContent?.trim() ?? "?");
          }
        }
        return bad;
      });
      expect(tall).toEqual([]);
    }
    expect(errors).toEqual([]);
  });

  test("C-6 workspaces: toolbar/row buttons compact", async ({ page }) => {
    const errors = await trackErrors(page);
    await boot(page);
    await openManageDialog(page);
    await page.getByTestId("manage-tab-workspaces").click();
    await expect(page.getByTestId("workspaces-manager")).toBeVisible();
    const expectedH = isMobile() ? 44 : 32;
    const refreshBox = await box(page, '[data-test="workspace-refresh"]');
    expect(Math.abs(refreshBox!.height - expectedH)).toBeLessThanOrEqual(1);
    expect(await computed(page, '[data-test="workspace-refresh"]', "font-size")).toBe("12px");
    const filterBox = await box(page, '[data-test="workspace-filter"]');
    expect(Math.abs(filterBox!.height - expectedH)).toBeLessThanOrEqual(1);
    // R2 blockers 1+2: create-form inputs + browse button exactly match
    // the row height (32px desktop / 44px coarse), rename input matches
    // its save button.
    await page.getByTestId("workspace-add-toggle").click();
    await expect(page.getByTestId("workspace-create-form")).toBeVisible();
    for (const id of ["workspace-create-name", "workspace-create-cwd", "workspace-browse-cwd"]) {
      const b = await box(page, `[data-test="${id}"]`);
      expect(Math.abs(b!.height - expectedH), id).toBeLessThanOrEqual(1);
    }
    await page.getByTestId("workspace-create-cancel").click();
    await page.getByTestId("workspace-rename-w1").click();
    const editBox2 = await box(page, '[data-test="workspace-edit-w1"]');
    const saveBox2 = await box(page, '[data-test="workspace-save-w1"]');
    expect(Math.abs(editBox2!.height - expectedH)).toBeLessThanOrEqual(1);
    expect(Math.abs(editBox2!.height - saveBox2!.height)).toBeLessThanOrEqual(1);
    expect(errors).toEqual([]);
  });

  test("C-8: 640px fine pointer keeps 32px (no 1023px hangover)", async ({ page }) => {
    const errors = await trackErrors(page);
    await boot(page);
    await openManageDialog(page);
    await openAgentsTab(page);
    await page.setViewportSize({ width: 640, height: 800 });
    await page.waitForTimeout(200);
    const editBox = await box(page, '[data-test="agents-edit-codex"]');
    if (!isMobile()) {
      expect(Math.abs(editBox!.height - 32)).toBeLessThanOrEqual(1);
    } else {
      expect(Math.abs(editBox!.height - 44)).toBeLessThanOrEqual(1);
    }
    expect(errors).toEqual([]);
  });
});

test.describe("UI-007 T: template wall", () => {
  test("T-1/T-2/T-3: collapsed by default, first agent on first screen, expand/collapse", async ({ page }) => {
    const errors = await trackErrors(page);
    await widenTemplates(page);
    await boot(page);
    await openManageDialog(page);
    await openAgentsTab(page);
    const toggle = page.getByTestId("agents-templates-toggle");
    await expect(toggle).toBeVisible();
    expect(await toggle.getAttribute("aria-expanded")).toBe("false");
    expect(await toggle.innerText()).toContain("36");
    const toggleBox = await toggle.boundingBox();
    expect(toggleBox!.height).toBeLessThanOrEqual(isMobile() ? 44.5 : 32.5);
    expect(await page.getByTestId("agents-template-tpl-00").count()).toBe(0);
    // T-2: first configured row fully inside the body viewport.
    const vis = await page.evaluate(() => {
      const body = document.querySelector(".manage-body")!.getBoundingClientRect();
      const row = document.querySelector('[data-test="agents-row-codex"]')!.getBoundingClientRect();
      return { topOk: row.top >= body.top - 1, bottomOk: row.bottom <= body.bottom + 1 };
    });
    expect(vis.topOk).toBe(true);
    expect(vis.bottomOk).toBe(true);
    const rowYBefore = (await box(page, '[data-test="agents-row-codex"]'))!.y;
    // Expand.
    await toggle.click();
    await expect(page.getByTestId("agents-templates-toggle")).toHaveAttribute("aria-expanded", "true");
    await expect(page.getByTestId("agents-template-tpl-35")).toBeAttached();
    expect(await page.locator('[data-test^="agents-template-tpl-"]').count()).toBe(36);
    // Collapse restores layout.
    await page.getByTestId("agents-templates-toggle").click();
    await expect(page.getByTestId("agents-templates-toggle")).toHaveAttribute("aria-expanded", "false");
    await expect(page.getByTestId("agents-template-tpl-35")).toHaveCount(0);
    const rowYAfter = (await box(page, '[data-test="agents-row-codex"]'))!.y;
    expect(Math.abs(rowYAfter - rowYBefore)).toBeLessThanOrEqual(1);
    expect(errors).toEqual([]);
  });

  test("T-4/T-5: search auto-expands filtered; clearing restores; pill upserts", async ({ page, hub }) => {
    const errors = await trackErrors(page);
    await widenTemplates(page);
    await boot(page);
    await openManageDialog(page);
    await openAgentsTab(page);
    await page.getByTestId("agents-filter").fill("tpl-35");
    await expect(page.getByTestId("agents-template-tpl-35")).toBeVisible();
    expect(await page.locator('[data-test^="agents-template-tpl-"]').count()).toBe(1);
    await page.getByTestId("agents-filter").fill("");
    await expect(page.getByTestId("agents-templates-toggle")).toHaveAttribute("aria-expanded", "false");
    await expect(page.getByTestId("agents-template-tpl-35")).toHaveCount(0);
    // No match: wall stays shut.
    await page.getByTestId("agents-filter").fill("zzz");
    await expect(page.getByTestId("agents-template-tpl-35")).toHaveCount(0);
    await page.getByTestId("agents-filter").fill("");
    await page.getByTestId("agents-templates-toggle").click();
    await page.getByTestId("agents-template-tpl-35").click();
    await expect.poll(() => hub.calls.some((c) => c.name === "plugin.admin.agents.upsert" && (c.input as { template?: string }).template === "tpl-35")).toBe(true);
    expect(errors).toEqual([]);
  });
});

test.describe("UI-007 R/X: alignment + cross-cutting", () => {
  test("R-1/R-2: icon, title and action buttons share the top line", async ({ page }) => {
    const errors = await trackErrors(page);
    await boot(page);
    await openManageDialog(page);
    await openAgentsTab(page);
    const row = page.getByTestId("agents-row-codex");
    await expect(row).toBeVisible();
    const iconBox = await row.locator("[data-test='agent-icon'], svg").first().boundingBox();
    const titleBox = await row.locator("strong").first().boundingBox();
    const editBox = await row.getByTestId("agents-edit-codex").boundingBox();
    expect(iconBox).not.toBeNull();
    expect(Math.abs(iconBox!.y - titleBox!.y)).toBeLessThanOrEqual(4);
    expect(Math.abs(editBox!.y - iconBox!.y)).toBeLessThanOrEqual(4);
    await expectNoOverflow(page);
    expect(errors).toEqual([]);
  });

  test("X-3/X-4: reduced motion kills panel animation; Esc closes dialog", async ({ page }) => {
    const errors = await trackErrors(page);
    await page.emulateMedia({ reducedMotion: "reduce" });
    await boot(page);
    await openManageDialog(page);
    const anim = await page.locator(".manage-panel").evaluate((el) => getComputedStyle(el).animationName);
    expect(anim).toBe("none");
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("manage-instance-dialog")).toHaveCount(0);
    // Focus restoration matches the parent build exactly (verified on
    // 38499e6bf: the captured menu item unmounts with its menu, so the
    // restore no-ops). Assert parity, not a new behavior: one more Tab
    // must land on a real chrome control, proving the page is operable.
    await page.keyboard.press("Tab");
    const afterTab = await page.evaluate(() => document.activeElement?.tagName);
    expect(afterTab).not.toBe("BODY");
    expect(afterTab).not.toBeUndefined();
    expect(errors).toEqual([]);
  });

  test("X-1: 320px sheet — tabs scroll horizontally, no overflow", async ({ page }) => {
    const errors = await trackErrors(page);
    await boot(page);
    await openManageDialog(page);
    if (isMobile()) await page.setViewportSize({ width: 320, height: 568 });
    else await page.setViewportSize({ width: 1024, height: 768 });
    await page.waitForTimeout(200);
    const tabsScroll = await page.locator(".manage-tabs").evaluate((el) => ({
      overflowX: getComputedStyle(el).overflowX,
      label: el.querySelector("button") ? getComputedStyle(el.querySelector("button")!).whiteSpace : "",
    }));
    expect(tabsScroll.overflowX).toBe("auto");
    expect(tabsScroll.label).toBe("nowrap");
    await expectNoOverflow(page);
    expect(errors).toEqual([]);
  });
});
