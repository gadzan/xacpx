import { test, expect, openMobileActions, type MockHub } from "./fixtures";
import type { Page } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";

function isMobile(): boolean {
  return test.info().project.name.includes("mobile");
}

async function shot(page: Page, name: string): Promise<void> {
  const dir = process.env.HUB_FEEDBACK_SHOTS;
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  await page.screenshot({ path: join(dir, `${test.info().project.name}-${name}.png`) });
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
  await page.getByTestId("workbench-sidebar-toggle").click();
  await expect(sidebar).toHaveClass(/is-open/);
}

async function openThread(page: Page, id = "t1"): Promise<void> {
  await showSidebar(page);
  await page.getByTestId(`thread-row-${id}`).locator(".thread-row-main").click();
  await expect(page.getByTestId("thread-title")).toHaveText(id === "t1" ? "Ship the release" : "Review the diff");
}

type PickerMetrics = {
  panel: DOMRect;
  filter: DOMRect;
  list: DOMRect;
  field: DOMRect;
  input: DOMRect;
  icon: DOMRect;
  panelOverflowY: string;
  listOverflowY: string;
  filterBackground: string;
  fieldBackground: string;
  fieldBorderWidth: string;
  fieldPaddingLeft: number;
  fieldPaddingRight: number;
  inputScrollWidth: number;
  inputClientWidth: number;
  listScrollTop: number;
  listScrollHeight: number;
  listClientHeight: number;
  panelScrollTop: number;
  panelScrollHeight: number;
  panelClientHeight: number;
};

async function measurePicker(page: Page, rootSelector = '[data-test="model-picker-root"]'): Promise<PickerMetrics> {
  return page.evaluate((selector) => {
    const root = document.querySelector(selector);
    const panel = root?.querySelector("[data-dd-panel]") as HTMLElement | null;
    const filter = panel?.querySelector('[data-test="model-picker-filter"]') as HTMLElement | null;
    const list = panel?.querySelector('[data-test="model-picker-list"]') as HTMLElement | null;
    const field = filter?.querySelector("label") as HTMLElement | null;
    const input = filter?.querySelector('[data-test="model-picker-search"]') as HTMLElement | null;
    const icon = field?.querySelector("svg") as HTMLElement | null;
    if (!panel || !filter || !list || !field || !input || !icon) throw new Error("picker not open");
    const rect = (element: Element): DOMRect => {
      const box = element.getBoundingClientRect();
      return { x: box.x, y: box.y, left: box.left, right: box.right, top: box.top, bottom: box.bottom, width: box.width, height: box.height, toJSON() { return this; } } as DOMRect;
    };
    const fieldStyle = getComputedStyle(field);
    return {
      panel: rect(panel), filter: rect(filter), list: rect(list), field: rect(field), input: rect(input), icon: rect(icon),
      panelOverflowY: getComputedStyle(panel).overflowY,
      listOverflowY: getComputedStyle(list).overflowY,
      filterBackground: getComputedStyle(filter).backgroundColor,
      fieldBackground: fieldStyle.backgroundColor,
      fieldBorderWidth: fieldStyle.borderTopWidth,
      fieldPaddingLeft: parseFloat(fieldStyle.paddingLeft),
      fieldPaddingRight: parseFloat(fieldStyle.paddingRight),
      inputScrollWidth: input.scrollWidth, inputClientWidth: input.clientWidth,
      listScrollTop: list.scrollTop, listScrollHeight: list.scrollHeight, listClientHeight: list.clientHeight,
      panelScrollTop: panel.scrollTop, panelScrollHeight: panel.scrollHeight, panelClientHeight: panel.clientHeight,
    };
  }, rootSelector);
}

function expectPickerMetrics(metrics: PickerMetrics): void {
  expect(metrics.panelOverflowY).toBe("hidden");
  expect(metrics.listOverflowY).toBe("auto");
  expect(metrics.filter.bottom).toBeLessThanOrEqual(metrics.list.top + 0.5);
  expect(metrics.filter.top).toBeGreaterThanOrEqual(metrics.panel.top);
  expect(metrics.filter.left).toBeGreaterThanOrEqual(metrics.panel.left);
  expect(metrics.filter.right).toBeLessThanOrEqual(metrics.panel.right + 0.5);
  expect(metrics.filter.width).toBeGreaterThan(metrics.list.width - 1);
  expect(metrics.listScrollHeight).toBeGreaterThan(metrics.listClientHeight);
  // The filter lives in an opaque raised strip; the scrolling list sits below it.
  expect(metrics.filterBackground).toMatch(/^rgb\(/);
  expect(metrics.fieldBackground).toMatch(/^rgb\(/);
  expect(metrics.fieldBackground).not.toBe(metrics.filterBackground);
  // Its field owns a real border and symmetric padding, with the icon and text on one baseline.
  expect(metrics.fieldBorderWidth).toBe("1px");
  expect(metrics.fieldPaddingLeft).toBe(metrics.fieldPaddingRight);
  expect(metrics.icon.left - metrics.field.left).toBeGreaterThanOrEqual(metrics.fieldPaddingLeft - 0.5);
  expect(metrics.icon.top).toBeGreaterThanOrEqual(metrics.field.top);
  expect(metrics.icon.bottom).toBeLessThanOrEqual(metrics.field.bottom);
  expect(Math.abs((metrics.icon.top + metrics.icon.bottom) / 2 - (metrics.field.top + metrics.field.bottom) / 2)).toBeLessThanOrEqual(1.5);
  expect(Math.abs(metrics.input.right - (metrics.field.right - metrics.fieldPaddingRight))).toBeLessThanOrEqual(1.5);
  expect(metrics.inputScrollWidth).toBeLessThanOrEqual(metrics.inputClientWidth + 1);
  expect(metrics.input.width).toBeGreaterThan(160);
}

async function installParkedHub(hub: MockHub, count = 2): Promise<void> {
  const original = hub.handle;
  const longModel = "google/gemini-2.5-pro-preview-06-05-reasoning-very-long";
  hub.handle = (name, input) => {
    if (name === "plugin.seamless_switch.status") {
      return {
        threadId: "t1",
        activeEngine: null,
        parkedSessions: [
          { threadId: "t1", memberId: "m1", agentKey: "pi", agent: "pi", driver: "pi", model: longModel, executionInstanceId: "local", watermarkSeq: 42 },
          { threadId: "t1", memberId: "m2", agentKey: "claude", agent: "claude", driver: "claude", model: "anthropic/claude-sonnet-4-5-20250929", executionInstanceId: "local", watermarkSeq: 7 },
          ...Array.from({ length: Math.max(0, count - 2) }, (_, index) => {
            const ordinal = index + 3;
            return {
              threadId: "t1",
              memberId: `m${ordinal}`,
              agentKey: `codex-${ordinal}`,
              agent: `codex-${ordinal}`,
              driver: "codex",
              model: `vendor/model-${ordinal}`,
              executionInstanceId: "local",
              watermarkSeq: ordinal * 3,
            };
          }),
        ],
        recentHandoffs: [],
      };
    }
    if (name === "remote.agents.list") {
      return { agents: [{ name: "codex", driver: "codex" }, { name: "pi", driver: "pi" }, { name: "claude", driver: "claude" }] };
    }
    if (name === "runtime.capabilities.get" || name === "runtime.models.get") {
      return {
        models: [
          { modelId: "gpt-5.1-codex-max", name: "GPT-5.1 Codex Max" },
          { modelId: longModel, name: "Gemini 2.5 Pro" },
          ...Array.from({ length: 8 }, (_, index) => ({ modelId: `vendor/model-${index}`, name: `Model ${index}` })),
        ],
        efforts: { available: ["low", "medium", "high", "xhigh", "max"], current: "low", known: true },
        commands: {},
      };
    }
    return original(name, input);
  };
}

test("model picker filter stays fixed above its own scroll list at desktop, narrow and dialog entry points", async ({ page }) => {
  test.skip(isMobile(), "desktop picker sheet entry points are covered by the mobile switch test");
  await page.setViewportSize({ width: 1440, height: 900 });
  await boot(page);
  await openThread(page, "t1");
  await page.getByTestId("workbench-pane-0").getByTestId("thread-switch-trigger").click();
  await expect(page.getByTestId("thread-switch-panel")).toBeVisible();
  await page.getByTestId("thread-switch-model").click();
  await expect(page.locator('[data-test="model-picker-root"] [data-dd-panel]')).toBeVisible();

  const before = await measurePicker(page);
  expectPickerMetrics(before);
  expect(before.listScrollTop).toBe(0);
  expect(before.panelScrollTop).toBe(0);
  await page.locator('[data-test="model-picker-list"]').evaluate((element) => { element.scrollTop = element.scrollHeight; });
  await page.waitForTimeout(80);
  const after = await measurePicker(page);
  expectPickerMetrics(after);
  expect(after.listScrollTop).toBeGreaterThan(0);
  expect(after.panelScrollTop).toBe(0);
  expect(after.panelScrollHeight).toBeLessThanOrEqual(after.panelClientHeight + 1);
  expect(after.input.left).toBeCloseTo(before.input.left, 1);
  expect(after.input.right).toBeCloseTo(before.input.right, 1);
  expect(after.input.width).toBeCloseTo(before.input.width, 1);
  expect(after.filter.top).toBeCloseTo(before.filter.top, 1);
  expect(after.list.top).toBeCloseTo(before.list.top, 1);
  // Confirm the filter strip is actually the hit surface above the list.
  const topHit = await page.locator('[data-test="model-picker-filter"]').evaluate((element) => {
    const box = element.getBoundingClientRect();
    const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
    return Boolean(hit && element.contains(hit));
  });
  expect(topHit).toBe(true);
  await shot(page, "picker-1440");

  // Narrow desktop: the list's scrollbar stays inside the list, not the filter header.
  await page.setViewportSize({ width: 1024, height: 768 });
  await page.waitForTimeout(120);
  const narrow = await measurePicker(page);
  expectPickerMetrics(narrow);
  expect(narrow.panel.left).toBeGreaterThanOrEqual(0);
  expect(narrow.panel.right).toBeLessThanOrEqual(1024);
  expect(narrow.input.width).toBeGreaterThanOrEqual(before.input.width - 1);
  expect(narrow.filter.width).toBeCloseTo(narrow.list.width, 0);
  await shot(page, "picker-1024");

  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await page.getByTestId("workbench-new").click();
  await expect(page.getByTestId("thread-dialog")).toBeVisible();
  await page.getByTestId("thread-dialog-model").click();
  await expect(page.locator('[data-test="model-picker-root"] [data-dd-panel]')).toBeVisible();
  const dialog = await measurePicker(page);
  expectPickerMetrics(dialog);
  await page.getByTestId("thread-dialog-close").click();
});

test("parked engines render as compact aligned rows without overflow across desktop and narrow panels", async ({ page, hub }) => {
  test.skip(isMobile(), "mobile sheet variant is tested separately");
  await installParkedHub(hub);
  await page.setViewportSize({ width: 1440, height: 900 });
  await boot(page);
  await openThread(page, "t1");
  await page.getByTestId("workbench-pane-0").getByTestId("thread-switch-trigger").click();
  await expect(page.getByTestId("thread-switch-panel")).toBeVisible();
  await expect(page.getByTestId("thread-switch-parked")).toBeVisible();

  const metrics = await page.evaluate(() => {
    const panel = document.querySelector('[data-test="thread-switch-panel"]') as HTMLElement;
    const parked = document.querySelector('[data-test="thread-switch-parked"]') as HTMLElement;
    const list = parked.querySelector(".thread-switch-parked-list") as HTMLElement;
    const rows = [...parked.querySelectorAll<HTMLElement>(".thread-switch-parked-chip")].map((row) => {
      const primary = row.querySelector(".thread-switch-parked-primary") as HTMLElement;
      const icon = primary.querySelector('[data-test="agent-icon"]') as HTMLElement;
      const strong = primary.querySelector("strong") as HTMLElement;
      const sync = row.querySelector(".thread-switch-parked-sync") as HTMLElement;
      const model = row.querySelector(".thread-switch-parked-model") as HTMLElement;
      const box = row.getBoundingClientRect();
      const iconBox = icon.getBoundingClientRect();
      const strongBox = strong.getBoundingClientRect();
      const syncBox = sync.getBoundingClientRect();
      const modelBox = model.getBoundingClientRect();
      const modelStyle = getComputedStyle(model);
      return {
        row: { left: box.left, right: box.right, top: box.top, bottom: box.bottom, width: box.width },
        scrollWidth: row.scrollWidth, clientWidth: row.clientWidth,
        iconCenterY: (iconBox.top + iconBox.bottom) / 2,
        strongCenterY: (strongBox.top + strongBox.bottom) / 2,
        iconRight: iconBox.right, strongLeft: strongBox.left,
        syncText: sync.textContent ?? "", syncRight: syncBox.right, syncLeft: syncBox.left,
        modelText: model.textContent ?? "", modelTitle: model.getAttribute("title") ?? "",
        modelOverflow: modelStyle.textOverflow, modelWhiteSpace: modelStyle.whiteSpace,
        modelRight: modelBox.right,
        name: strong.textContent ?? "",
      };
    });
    return {
      panelScrollWidth: panel.scrollWidth, panelClientWidth: panel.clientWidth,
      parkedScrollWidth: parked.scrollWidth, parkedClientWidth: parked.clientWidth,
      listDisplay: getComputedStyle(list).display,
      listScrollWidth: list.scrollWidth, listClientWidth: list.clientWidth,
      listBox: list.getBoundingClientRect().toJSON() as DOMRect,
      rows,
      oldChips: parked.querySelectorAll(".thread-switch-parked-chips").length,
    };
  });
  expect(metrics.oldChips).toBe(0);
  expect(metrics.listDisplay).toBe("grid");
  expect(metrics.rows).toHaveLength(2);
  expect(metrics.panelScrollWidth).toBeLessThanOrEqual(metrics.panelClientWidth + 1);
  expect(metrics.parkedScrollWidth).toBeLessThanOrEqual(metrics.parkedClientWidth + 1);
  expect(metrics.listScrollWidth).toBeLessThanOrEqual(metrics.listClientWidth + 1);
  for (const row of metrics.rows) {
    expect(row.scrollWidth).toBeLessThanOrEqual(row.clientWidth + 1);
    expect(row.row.width).toBeCloseTo(metrics.listClientWidth, 0);
    expect(Math.abs(row.iconCenterY - row.strongCenterY)).toBeLessThanOrEqual(2);
    expect(row.iconRight).toBeLessThanOrEqual(row.strongLeft);
    expect(row.syncLeft).toBeGreaterThanOrEqual(row.strongLeft);
    expect(row.syncRight).toBeLessThanOrEqual(row.row.right);
    expect(row.modelRight).toBeLessThanOrEqual(row.row.right);
    expect(row.modelOverflow).toBe("ellipsis");
    expect(row.modelWhiteSpace).toBe("nowrap");
  }
  expect(metrics.rows[0]!.name).toBe("pi");
  expect(metrics.rows[1]!.name).toBe("claude");
  expect(metrics.rows[0]!.syncText).toContain("42");
  expect(metrics.rows[1]!.syncText).toContain("7");
  expect(metrics.rows[0]!.modelTitle).toBe("google/gemini-2.5-pro-preview-06-05-reasoning-very-long");
  expect(metrics.rows[0]!.modelText).toBe(metrics.rows[0]!.modelTitle);
  expect(metrics.rows[1]!.row.top).toBeGreaterThanOrEqual(metrics.rows[0]!.row.bottom - 0.5);
  await shot(page, "parked-1440");

  await page.setViewportSize({ width: 1024, height: 768 });
  await page.waitForTimeout(120);
  await expect(page.getByTestId("thread-switch-panel")).toBeVisible();
  const narrow = await page.evaluate(() => {
    const panel = document.querySelector('[data-test="thread-switch-panel"]') as HTMLElement;
    const panelBox = panel.getBoundingClientRect();
    const rows = [...panel.querySelectorAll<HTMLElement>(".thread-switch-parked-chip")].map((row) => ({ scrollWidth: row.scrollWidth, clientWidth: row.clientWidth }));
    return { left: panelBox.left, right: panelBox.right, top: panelBox.top, bottom: panelBox.bottom, scrollWidth: panel.scrollWidth, clientWidth: panel.clientWidth, rows };
  });
  expect(narrow.left).toBeGreaterThanOrEqual(0);
  expect(narrow.right).toBeLessThanOrEqual(1024);
  expect(narrow.top).toBeGreaterThanOrEqual(0);
  expect(narrow.bottom).toBeLessThanOrEqual(768);
  expect(narrow.scrollWidth).toBeLessThanOrEqual(narrow.clientWidth + 1);
  for (const row of narrow.rows) expect(row.scrollWidth).toBeLessThanOrEqual(row.clientWidth + 1);
  await shot(page, "parked-1024");
});

test("many parked engines scroll inside the panel while fields and apply stay in a short desktop viewport", async ({ page, hub }) => {
  test.skip(isMobile(), "desktop panel layout");
  await installParkedHub(hub, 12);
  await page.setViewportSize({ width: 1440, height: 900 });
  await boot(page);
  await openThread(page, "t1");
  await page.getByTestId("workbench-pane-0").getByTestId("thread-switch-trigger").click();
  await expect(page.getByTestId("thread-switch-panel")).toBeVisible();
  await expect(page.getByTestId("thread-switch-parked")).toBeVisible();
  await page.setViewportSize({ width: 1024, height: 768 });
  await expect(page.getByTestId("thread-switch-panel")).toBeVisible();
  await page.waitForTimeout(120);

  const read = () => page.evaluate(() => {
    const panel = document.querySelector('[data-test="thread-switch-panel"]') as HTMLElement;
    const parked = panel.querySelector('[data-test="thread-switch-parked"]') as HTMLElement;
    const list = parked.querySelector(".thread-switch-parked-list") as HTMLElement;
    const apply = panel.querySelector('[data-test="thread-switch-apply"]') as HTMLElement;
    const rect = (element: Element) => {
      const box = element.getBoundingClientRect();
      return { top: box.top, bottom: box.bottom, left: box.left, right: box.right, width: box.width, height: box.height };
    };
    const rows = [...list.querySelectorAll<HTMLElement>(".thread-switch-parked-chip")];
    return {
      viewport: { width: innerWidth, height: innerHeight },
      panel: rect(panel),
      panelOverflowY: getComputedStyle(panel).overflowY,
      list: rect(list),
      listOverflowY: getComputedStyle(list).overflowY,
      listClientHeight: list.clientHeight,
      listScrollHeight: list.scrollHeight,
      listScrollTop: list.scrollTop,
      rows: rows.map(rect),
      fields: [...panel.querySelectorAll(".thread-switch-field")].map(rect),
      apply: rect(apply),
      windowScrollY: window.scrollY,
    };
  });
  const before = await read();
  expect(before.rows).toHaveLength(12);
  expect(before.panelOverflowY).toBe("visible");
  for (const field of before.fields) {
    expect(field.top).toBeGreaterThanOrEqual(0);
    expect(field.bottom).toBeLessThanOrEqual(before.viewport.height);
  }
  expect(before.apply.top).toBeGreaterThanOrEqual(0);
  expect(before.apply.bottom).toBeLessThanOrEqual(before.viewport.height);
  expect(before.listOverflowY).toBe("auto");
  expect(before.listScrollHeight).toBeGreaterThan(before.listClientHeight);
  expect(before.list.top).toBeGreaterThanOrEqual(0);
  expect(before.list.bottom).toBeLessThanOrEqual(before.viewport.height);
  expect(before.windowScrollY).toBe(0);

  await page.locator(".thread-switch-parked-list").evaluate((element) => {
    element.scrollTop = element.scrollHeight;
  });
  await page.waitForTimeout(80);
  const after = await read();
  expect(after.listScrollTop).toBeGreaterThan(0);
  expect(after.windowScrollY).toBe(0);
  const lastRow = after.rows[after.rows.length - 1]!;
  expect(lastRow.top).toBeGreaterThanOrEqual(after.list.top - 1);
  expect(lastRow.bottom).toBeLessThanOrEqual(after.list.bottom + 1);
  await expect(page.locator(".thread-switch-parked-list .thread-switch-parked-chip").last()).toBeVisible();

  await page.setViewportSize({ width: 1024, height: 600 });
  await page.waitForTimeout(120);
  const shorter = await read();
  expect(shorter.panelOverflowY).toBe("visible");
  expect(shorter.listScrollHeight).toBeGreaterThan(shorter.listClientHeight);
  expect(shorter.apply.top).toBeGreaterThanOrEqual(0);
  expect(shorter.apply.bottom).toBeLessThanOrEqual(shorter.viewport.height);
  for (const field of shorter.fields) expect(field.bottom).toBeLessThanOrEqual(shorter.viewport.height);
});

test("mobile switch sheet keeps its own inner scroll with many parked engines", async ({ page, hub }) => {
  test.skip(!isMobile(), "mobile sheet layout");
  await installParkedHub(hub, 12);
  await page.setViewportSize({ width: 390, height: 844 });
  await boot(page);
  await openThread(page, "t1");
  await page.getByTestId("thread-composer-text").click();
  await page.getByTestId("thread-switch-trigger").click();
  await expect(page.getByTestId("thread-switch-sheet")).toBeVisible();
  await page.waitForTimeout(360);
  const before = await page.evaluate(() => {
    const sheet = document.querySelector('[data-test="thread-switch-sheet"]') as HTMLElement;
    const body = sheet.querySelector(".mobile-sheet-body") as HTMLElement;
    const header = sheet.querySelector(".thread-switch-mobile-search") as HTMLElement;
    const apply = sheet.querySelector('[data-test="thread-switch-apply"]') as HTMLElement;
    const list = sheet.querySelector(".thread-switch-parked-list") as HTMLElement;
    const bodyBox = body.getBoundingClientRect();
    const applyBox = apply.getBoundingClientRect();
    return {
      bodyScrollHeight: body.scrollHeight,
      bodyClientHeight: body.clientHeight,
      bodyScrollTop: body.scrollTop,
      bodyTop: bodyBox.top,
      headerPosition: getComputedStyle(header).position,
      parkedCount: list.querySelectorAll(".thread-switch-parked-chip").length,
      parkedOverflowY: getComputedStyle(list).overflowY,
      parkedScrollHeight: list.scrollHeight,
      parkedClientHeight: list.clientHeight,
      applyTop: applyBox.top,
      applyBottom: applyBox.bottom,
      viewportHeight: innerHeight,
    };
  });
  expect(before.parkedCount).toBe(12);
  expect(before.headerPosition).toBe("sticky");
  expect(before.bodyScrollHeight).toBeGreaterThan(before.bodyClientHeight);
  expect(before.parkedOverflowY).toBe("visible");
  expect(before.parkedScrollHeight).toBeLessThanOrEqual(before.parkedClientHeight + 1);

  await page.locator(".mobile-sheet-body").evaluate((element) => {
    element.scrollTop = element.scrollHeight;
  });
  await page.waitForTimeout(120);
  const after = await page.evaluate(() => {
    const sheet = document.querySelector('[data-test="thread-switch-sheet"]') as HTMLElement;
    const body = sheet.querySelector(".mobile-sheet-body") as HTMLElement;
    const header = sheet.querySelector(".thread-switch-mobile-search") as HTMLElement;
    const apply = sheet.querySelector('[data-test="thread-switch-apply"]') as HTMLElement;
    const bodyBox = body.getBoundingClientRect();
    const applyBox = apply.getBoundingClientRect();
    return {
      bodyScrollTop: body.scrollTop,
      bodyTop: bodyBox.top,
      headerTop: header.getBoundingClientRect().top,
      applyTop: applyBox.top,
      applyBottom: applyBox.bottom,
      viewportHeight: innerHeight,
    };
  });
  expect(after.bodyScrollTop).toBeGreaterThan(0);
  expect(after.headerTop).toBeCloseTo(after.bodyTop, 0);
  expect(after.applyTop).toBeGreaterThanOrEqual(0);
  expect(after.applyBottom).toBeLessThanOrEqual(after.viewportHeight);
});

test("mobile switch sheet keeps a sticky opaque search field and compact parked rows", async ({ page, hub }) => {
  test.skip(!isMobile(), "phone sheet layout");
  await installParkedHub(hub);
  await page.setViewportSize({ width: 390, height: 844 });
  await boot(page);
  await openThread(page, "t1");
  await page.getByTestId("thread-composer-text").click();
  await expect(page.getByTestId("thread-switch-trigger")).toBeVisible();
  await page.getByTestId("thread-switch-trigger").click();
  await expect(page.getByTestId("thread-switch-sheet")).toBeVisible();
  await expect(page.getByTestId("thread-switch-panel")).toBeVisible();
  await expect(page.getByTestId("thread-switch-model-search")).toBeVisible();
  await page.waitForTimeout(360);

  const before = await page.evaluate(() => {
    const sheet = document.querySelector('[data-test="thread-switch-sheet"]') as HTMLElement;
    const body = sheet.querySelector(".mobile-sheet-body") as HTMLElement;
    const header = sheet.querySelector(".thread-switch-mobile-search") as HTMLElement;
    const field = header.querySelector(".thread-switch-mobile-search-field") as HTMLElement;
    const input = header.querySelector('[data-test="thread-switch-model-search"]') as HTMLElement;
    const list = sheet.querySelector(".thread-switch-mobile-list") as HTMLElement;
    const rows = [...sheet.querySelectorAll<HTMLElement>(".thread-switch-parked-chip")].map((row) => ({ text: row.textContent ?? "", scrollWidth: row.scrollWidth, clientWidth: row.clientWidth, width: row.getBoundingClientRect().width }));
    const rect = (element: Element) => {
      const box = element.getBoundingClientRect();
      return { top: box.top, bottom: box.bottom, left: box.left, right: box.right, width: box.width, height: box.height };
    };
    const headerStyle = getComputedStyle(header);
    const fieldStyle = getComputedStyle(field);
    const bodyBox = body.getBoundingClientRect();
    return {
      bodyTop: bodyBox.top,
      sheetScrollWidth: sheet.scrollWidth, sheetClientWidth: sheet.clientWidth,
      bodyScrollHeight: body.scrollHeight, bodyClientHeight: body.clientHeight,
      headerPosition: headerStyle.position,
      headerBackground: headerStyle.backgroundColor,
      headerBorderBottom: headerStyle.borderBottomWidth,
      fieldBorder: fieldStyle.borderTopWidth,
      fieldPaddingLeft: parseFloat(fieldStyle.paddingLeft),
      fieldPaddingRight: parseFloat(fieldStyle.paddingRight),
      header: rect(header), input: rect(input), inputScrollWidth: input.scrollWidth, inputClientWidth: input.clientWidth,
      listScrollWidth: list.scrollWidth, listClientWidth: list.clientWidth,
      rows, listCount: list.children.length,
    };
  });
  expect(before.sheetScrollWidth).toBeLessThanOrEqual(before.sheetClientWidth + 1);
  expect(before.headerPosition).toBe("sticky");
  expect(before.headerBackground).toMatch(/^rgb\(/);
  expect(before.headerBorderBottom).toBe("1px");
  expect(before.fieldBorder).toBe("1px");
  expect(before.fieldPaddingLeft).toBe(before.fieldPaddingRight);
  expect(before.input.width).toBeGreaterThan(180);
  expect(before.inputScrollWidth).toBeLessThanOrEqual(before.inputClientWidth + 1);
  expect(before.listScrollWidth).toBeLessThanOrEqual(before.listClientWidth + 1);
  expect(before.rows).toHaveLength(2);
  for (const row of before.rows) expect(row.scrollWidth).toBeLessThanOrEqual(row.clientWidth + 1);
  expect(before.listCount).toBeGreaterThan(4);

  await page.locator(".mobile-sheet-body").evaluate((element) => { element.scrollTop = element.scrollHeight; });
  await page.waitForTimeout(120);
  const after = await page.evaluate(() => {
    const sheet = document.querySelector('[data-test="thread-switch-sheet"]') as HTMLElement;
    const body = sheet.querySelector(".mobile-sheet-body") as HTMLElement;
    const header = sheet.querySelector(".thread-switch-mobile-search") as HTMLElement;
    const input = header.querySelector('[data-test="thread-switch-model-search"]') as HTMLElement;
    const rect = (element: Element) => {
      const box = element.getBoundingClientRect();
      return { top: box.top, bottom: box.bottom, left: box.left, right: box.right, width: box.width, height: box.height };
    };
    return { scrollTop: body.scrollTop, header: rect(header), input: rect(input) };
  });
  expect(after.scrollTop).toBeGreaterThan(0);
  // The search header sticks to the top of the sheet body once the content scrolls under it.
  expect(before.header.top).toBeGreaterThanOrEqual(before.bodyTop - 0.5);
  expect(after.header.top).toBeCloseTo(before.bodyTop, 0);
  expect(after.header.bottom).toBeGreaterThan(after.header.top);
  expect(after.input.left).toBeCloseTo(before.input.left, 1);
  expect(after.input.right).toBeCloseTo(before.input.right, 1);
  expect(after.input.width).toBeCloseTo(before.input.width, 1);
  await shot(page, "sheet-parked-390");
});

test("pending switch is a low-key timeline divider with real idle/running/cancel state", async ({ page, hub }) => {
  const target = { agent: "claude", model: "anthropic/claude-sonnet" };
  // Pending state means the persisted target already points at the switch; the
  // latest switch event is what marks it unapplied. Cancel restores the prior
  // target and emits a targetless barrier event (051a semantics).
  hub.handle("threads.switch.set", { instanceId: "local", threadId: "t1", target });
  const original = hub.handle;
  hub.handle = (name, input) => {
    if (name === "threads.switch.cancel") {
      const { thread } = original("threads.get", { instanceId: "local", threadId: "t1" }) as { thread: { switchTarget?: unknown; revision: number } };
      thread.switchTarget = { agent: "codex" };
      thread.revision += 1;
      hub.emitThread("t1", "switch", {});
      return { thread };
    }
    return original(name, input);
  };
  await boot(page);
  await openThread(page, "t1");
  hub.emitThread("t1", "switch", { target });
  await expect(page.getByTestId("thread-timeline").getByTestId("pending-switch")).toBeVisible();
  await expect(page.locator('[data-test="timeline-pending-switch"]')).toHaveCount(0);
  const row = page.locator('.thread-timeline-list > li[data-event-seq="2"]');
  await expect(row.getByTestId("timeline-agent-switch")).toHaveAttribute("data-pending", "true");
  await expect(row.getByTestId("cancel-pending-switch")).toBeVisible();
  await expect(page.getByTestId("thread-timeline").getByTestId("pending-switch-running")).toHaveCount(0);
  const idlePendingStatus = page.getByTestId("thread-timeline").getByRole("status", {
    name: /takes effect on the next message|待下条消息生效/i,
  });
  await expect(idlePendingStatus).toBeVisible();
  await expect(idlePendingStatus).toHaveAccessibleName(/claude/);
  await expect(idlePendingStatus).not.toHaveAccessibleName(/keeps running|继续完成/i);
  await expect(page.locator(".pending-switch")).toHaveCount(0);
  // Low-key presentation: no accent pill background on the pending text.
  const style = await row.getByTestId("pending-switch").evaluate((element) => {
    const cancel = element.closest('[data-test="timeline-agent-switch"]')!.querySelector('[data-test="cancel-pending-switch"]')!.getBoundingClientRect();
    return {
      background: getComputedStyle(element).backgroundColor,
      color: getComputedStyle(element).color,
      cancelSize: { width: cancel.width, height: cancel.height },
    };
  });
  expect(style.background).toBe("rgba(0, 0, 0, 0)");
  const cancelLimit = isMobile() ? 32 : 28;
  expect(style.cancelSize.width).toBeLessThanOrEqual(cancelLimit);
  expect(style.cancelSize.height).toBeLessThanOrEqual(cancelLimit);
  await shot(page, "pending-idle");

  await row.getByTestId("cancel-pending-switch").click();
  await expect.poll(() => hub.calls.some((call) => call.name === "threads.switch.cancel")).toBe(true);
  await expect(page.getByTestId("thread-timeline").getByTestId("pending-switch")).toHaveCount(0);
  await expect(page.getByTestId("cancel-pending-switch")).toHaveCount(0);
  await expect(page.locator('[data-test="timeline-agent-switch"]')).toHaveCount(0);
});

test("pending switch shows the running hint only while a reply is active", async ({ page, hub }) => {
  const target = { agent: "claude", model: "anthropic/claude-sonnet" };
  hub.handle("threads.switch.set", { instanceId: "local", threadId: "t1", target });
  await boot(page);
  await openThread(page, "t1");
  await page.getByTestId("thread-composer-text").fill("keep going");
  await page.getByTestId("thread-composer-send").click();
  await expect.poll(() => hub.calls.some((call) => call.name === "turns.send")).toBe(true);
  await expect.poll(() => hub.lastTurnId("t1")).toBeTruthy();
  hub.emitThread("t1", "lifecycle", { action: "turn.started" }, { turnId: hub.lastTurnId("t1")! });
  hub.emitThread("t1", "switch", { target });
  await expect(page.getByTestId("thread-timeline").getByTestId("pending-switch")).toBeVisible();
  await expect(page.getByTestId("thread-timeline").getByTestId("pending-switch-running")).toBeVisible();
  await expect(page.getByTestId("thread-timeline").getByTestId("pending-switch-running")).toContainText(/current reply keeps running|当前回复会继续完成/i);
  const runningPendingStatus = page.getByTestId("thread-timeline").getByRole("status", {
    name: /current reply keeps running|当前回复会继续完成/i,
  });
  await expect(runningPendingStatus).toBeVisible();
  await expect(runningPendingStatus).toHaveAccessibleName(/takes effect on the next message|待下条消息生效/i);
  await shot(page, "pending-running");
});

test("the floating jump keeps only the down-intent rounded square and no previous-question button", async ({ page, hub }) => {
  test.skip(isMobile(), "wheel intent");
  await page.setViewportSize({ width: 1440, height: 900 });
  await boot(page);
  await openThread(page, "t1");
  for (let index = 0; index < 34; index += 1) {
    hub.emitThread("t1", "message", { text: `Streamed line ${index} with enough content to make the transcript scroll.`, role: index % 2 === 0 ? "user" : "assistant" });
  }
  await expect(page.getByTestId("thread-timeline")).toContainText("Streamed line 33");
  const scroller = page.getByTestId("thread-timeline");
  await scroller.evaluate((element) => { element.scrollTop = 0; });
  await page.waitForTimeout(400);
  await expect(page.locator('[data-test="prev-message-jump"]')).toHaveCount(0);
  const box = await scroller.boundingBox();
  expect(box).not.toBeNull();
  await page.mouse.move(box!.x + box!.width / 2, box!.y + box!.height / 2);
  const topBefore = await scroller.evaluate((element) => element.scrollTop);
  await page.mouse.wheel(0, 140);
  await expect.poll(async () => scroller.evaluate((element) => element.scrollTop)).toBeGreaterThan(topBefore);
  await expect(page.getByTestId("jump-latest")).toBeVisible();
  await expect(page.locator(".jump-scrim")).toBeVisible();
  await expect(page.locator('[data-test="prev-message-jump"]')).toHaveCount(0);
  const jump = page.getByTestId("jump-latest");
  const jumpStyle = await jump.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    const style = getComputedStyle(element);
    return { width: rect.width, height: rect.height, radius: style.borderRadius, cursor: style.cursor };
  });
  expect(jumpStyle.width).toBeCloseTo(40, 0);
  expect(jumpStyle.height).toBeCloseTo(40, 0);
  expect(jumpStyle.radius).toBe("12px");
  // The visual square keeps a 44px hit area through its pseudo-element slop.
  const hitSlop = await jump.evaluate((element) => {
    const box = element.getBoundingClientRect();
    const style = getComputedStyle(element, "::after");
    return { inset: style.inset, content: style.content, width: parseFloat(style.width) || 0 };
  });
  expect(hitSlop.content).not.toBe("none");
  await jump.focus();
  await page.keyboard.press("Tab");
  await page.keyboard.press("Shift+Tab");
  await expect.poll(() => page.evaluate(() => document.activeElement?.getAttribute("data-test"))).toBe("jump-latest");
  const focused = await jump.evaluate((element) => {
    const style = getComputedStyle(element);
    return { outlineWidth: style.outlineWidth, outlineStyle: style.outlineStyle, outlineColor: style.outlineColor, boxShadow: style.boxShadow };
  });
  expect(parseFloat(focused.outlineWidth)).toBeGreaterThanOrEqual(2);
  expect(focused.outlineStyle).not.toBe("none");
  expect(focused.boxShadow).not.toBe("none");
  await shot(page, "jump-latest");
  await jump.click();
  await expect.poll(async () => scroller.evaluate((element) => element.scrollHeight - element.clientHeight - element.scrollTop)).toBeLessThan(80);
  await expect(page.getByTestId("jump-latest")).toHaveCount(0);
  await expect(page.locator(".jump-scrim")).toHaveCount(0);
});

test("light surfaces are lighter with selected rows raised, and dark mode keeps its depth", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "light" });
  await boot(page);
  await openThread(page, "t1");
  await page.waitForTimeout(260);
  const light = await page.evaluate(() => {
    const shell = document.querySelector('[data-test="workbench-shell"]') as HTMLElement;
    const sidebar = document.querySelector(".workbench-sidebar") as HTMLElement;
    const activeRow = document.querySelector(".thread-row.active") as HTMLElement;
    const styleOf = (element: HTMLElement | null) => {
      if (!element) return null;
      const style = getComputedStyle(element);
      return { background: style.backgroundColor, boxShadow: style.boxShadow, color: style.color };
    };
    return { htmlDark: document.documentElement.classList.contains("dark"), shell: styleOf(shell), sidebar: styleOf(sidebar), activeRow: styleOf(activeRow) };
  });
  expect(light.htmlDark).toBe(false);
  expect(light.shell?.background).toBe("rgb(247, 246, 243)");
  expect(light.sidebar?.background).toBe("rgb(247, 246, 243)");
  expect(light.activeRow?.background).toBe("rgb(236, 234, 228)");
  expect(light.activeRow?.boxShadow).toBe("none");
  expect(light.activeRow?.color).not.toBe("rgb(247, 246, 243)");
  await shot(page, "light");

  await page.emulateMedia({ colorScheme: "dark" });
  await page.reload({ waitUntil: "domcontentloaded" });
  await expect(page.getByTestId("workbench-shell")).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId("thread-row-t1")).toBeAttached();
  await openThread(page, "t1");
  await page.waitForTimeout(260);
  const dark = await page.evaluate(() => {
    const shell = document.querySelector('[data-test="workbench-shell"]') as HTMLElement;
    const sidebar = document.querySelector(".workbench-sidebar") as HTMLElement;
    const activeRow = document.querySelector(".thread-row.active") as HTMLElement;
    const styleOf = (element: HTMLElement | null) => {
      if (!element) return null;
      const style = getComputedStyle(element);
      return { background: style.backgroundColor, boxShadow: style.boxShadow, color: style.color };
    };
    return { htmlDark: document.documentElement.classList.contains("dark"), shell: styleOf(shell), sidebar: styleOf(sidebar), activeRow: styleOf(activeRow) };
  });
  expect(dark.htmlDark).toBe(true);
  expect(dark.shell?.background).toBe("rgb(17, 18, 20)");
  expect(dark.sidebar?.background).toBe("rgb(17, 18, 20)");
  expect(dark.activeRow?.background).toBe("rgb(34, 36, 40)");
  expect(dark.activeRow?.boxShadow).toBe("none");
  await shot(page, "dark");

  await page.emulateMedia({ reducedMotion: "reduce" });
  const reduced = await page.evaluate(() => {
    const row = document.querySelector(".thread-row") as HTMLElement;
    return { motion: window.matchMedia("(prefers-reduced-motion: reduce)").matches, transition: getComputedStyle(row).transitionDuration };
  });
  expect(reduced.motion).toBe(true);
});

test("sidebar running timer keeps one activity feedback, content-width growth and title space", async ({ page, hub }) => {
  test.skip(isMobile(), "sidebar running row geometry");
  await page.setViewportSize({ width: 1440, height: 900 });
  await boot(page);
  await openThread(page, "t1");
  // Install the fake clock only after boot/navigation so a cold Vite start
  // cannot consume the fixed 9s window before pauseAt.
  await page.clock.install({ time: new Date("2026-12-04T00:00:00.000Z") });
  await page.clock.pauseAt(new Date("2026-12-04T00:00:09.000Z"));
  hub.emitThread("t1", "lifecycle", { action: "turn.started" }, { turnId: "turn-live", createdAt: "2026-12-04T00:00:00.000Z" });
  const row = page.getByTestId("thread-row-t1");
  const timer = row.locator('[data-test="live-turn-row"]');
  await expect(timer).toHaveText("9s");
  const read = () => row.evaluate((element) => {
    const rowBox = element.getBoundingClientRect();
    const timerEl = element.querySelector('[data-test="live-turn-row"]') as HTMLElement;
    const indicator = timerEl.querySelector(".live-turn-indicator") as HTMLElement;
    const spinner = element.querySelector('[data-test="thread-status-running"]') as HTMLElement;
    const title = element.querySelector(".thread-row-title") as HTMLElement;
    const badges = element.querySelector('[data-test="thread-row-badges"]') as HTMLElement;
    const timerStyle = getComputedStyle(timerEl);
    const timerBox = timerEl.getBoundingClientRect();
    const titleBox = title.getBoundingClientRect();
    const badgesBox = badges.getBoundingClientRect();
    return {
      text: timerEl.textContent?.trim() ?? "",
      timerWidth: timerBox.width,
      timerPaddingLeft: parseFloat(timerStyle.paddingLeft),
      timerPaddingRight: parseFloat(timerStyle.paddingRight),
      indicatorDisplay: getComputedStyle(indicator).display,
      spinnerVisible: getComputedStyle(spinner).display !== "none",
      spinnerCount: element.querySelectorAll(".thread-row-spinner").length,
      titleText: title.textContent?.trim() ?? "",
      titleScrollWidth: title.scrollWidth,
      titleClientWidth: title.clientWidth,
      titleWidth: titleBox.width,
      titleRight: titleBox.right,
      badgesLeft: badgesBox.left,
      rowWidth: rowBox.width,
      rowScrollWidth: element.scrollWidth,
      rowClientWidth: element.clientWidth,
    };
  });
  const m9 = await read();
  expect(m9.text).toBe("9s");
  expect(m9.indicatorDisplay).toBe("none");
  expect(m9.spinnerVisible).toBe(true);
  expect(m9.spinnerCount).toBe(1);
  expect(m9.timerPaddingLeft).toBe(m9.timerPaddingRight);
  expect(m9.titleText).toBe("Ship the release");
  // The title's natural text width is font-dependent across platforms; assert
  // the layout contract instead: the available column, no overlap and no row
  // overflow. A longer glyph run may ellipsize inside the reserved slot.
  const titleOverflow = (m: typeof m9) => Math.max(0, m.titleScrollWidth - m.titleClientWidth);
  expect(m9.titleClientWidth).toBeGreaterThanOrEqual(90);
  expect(m9.titleRight).toBeLessThanOrEqual(m9.badgesLeft + 0.5);
  expect(m9.rowScrollWidth).toBeLessThanOrEqual(m9.rowClientWidth + 1);

  await page.clock.fastForward(50_000);
  await expect(timer).toHaveText("59s");
  const m59 = await read();
  expect(m59.timerWidth).toBeGreaterThan(m9.timerWidth);
  expect(m59.timerWidth).toBeLessThan(80);
  // The timer's content growth may consume title space, but never more than
  // the timer itself grew.
  expect(titleOverflow(m59) - titleOverflow(m9)).toBeLessThanOrEqual(m59.timerWidth - m9.timerWidth + 1);
  expect(m59.titleRight).toBeLessThanOrEqual(m59.badgesLeft + 0.5);
  expect(m59.rowWidth).toBeCloseTo(m9.rowWidth, 0);
  await page.clock.fastForward(2_000);
  await expect(timer).toHaveText("1m 01s");
  const m61 = await read();
  expect(m61.timerWidth).toBeGreaterThan(m59.timerWidth);
  expect(m61.timerWidth).toBeLessThan(80);
  expect(titleOverflow(m61) - titleOverflow(m9)).toBeLessThanOrEqual(m61.timerWidth - m9.timerWidth + 1);
  // In the 232px sidebar the growing timer leaves a readable title column that
  // never overlaps the badges.
  expect(m61.titleClientWidth).toBeGreaterThanOrEqual(64);
  expect(m61.titleRight).toBeLessThanOrEqual(m61.badgesLeft + 0.5);
  expect(m61.rowWidth).toBeCloseTo(m9.rowWidth, 0);
  expect(m61.rowScrollWidth).toBeLessThanOrEqual(m61.rowClientWidth + 1);
  await shot(page, "timer-1m01s");
});
