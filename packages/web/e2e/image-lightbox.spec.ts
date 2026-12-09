import { readFile } from "node:fs/promises";
import type { Page } from "@playwright/test";
import { expect, openMobileActions, test, type MockHub } from "./fixtures";

function isMobile(): boolean {
  return test.info().project.name.includes("mobile");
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

async function openThread(page: Page): Promise<void> {
  await showSidebar(page);
  await page.getByTestId("thread-row-t1").locator(".thread-row-main").click();
  await expect(page.getByTestId("thread-title")).toHaveText("Ship the release");
}

async function routeImage(page: Page, name: string): Promise<void> {
  // A 4:3 intrinsic image exercises actual contain-fit scaling rather than only a tiny no-op image.
  const svg =
    '<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="900"><rect width="1200" height="900" fill="#646cff"/><circle cx="600" cy="450" r="240" fill="#fff"/></svg>';
  await page.route(`**/${name}.png`, (route) =>
    route.fulfill({
      contentType: "image/svg+xml",
      body: svg,
      headers: { "Access-Control-Allow-Origin": "*" },
    }),
  );
}

async function openTwoImageLightbox(page: Page, hub: MockHub): Promise<void> {
  await boot(page);
  await openThread(page);
  await routeImage(page, "first");
  await routeImage(page, "second");
  hub.emitThread("t1", "message", {
    role: "assistant",
    text:
      "![First photo](http://example.test/first.png)\n\n![Second photo](http://example.test/second.png)",
  });
  const thumbnail = page.locator('[data-test="thread-timeline"] img[alt="First photo"]').first();
  await expect(thumbnail).toBeVisible();
  await thumbnail.click();
  await expect(page.getByTestId("image-lightbox")).toBeVisible();
  await expect(page.getByTestId("lightbox-image")).toBeVisible();
  await expect(page.getByTestId("lightbox-loading")).toBeHidden();
  await expect(page.getByTestId("lightbox-image")).not.toHaveClass(/is-loading/);
}

async function percentValue(page: Page): Promise<number> {
  const text = (await page.getByTestId("lightbox-zoom-value").textContent()) ?? "";
  return Number.parseInt(text, 10) || 0;
}

async function inlineScale(page: Page): Promise<number> {
  const transform = await page.getByTestId("lightbox-image").evaluate((image) => (image as HTMLElement).style.transform);
  const match = transform.match(/scale\(([-\d.]+)\)/);
  return match ? Number(match[1]) : 1;
}

test("desktop lightbox: original view, zoom gestures, pan, navigation, download, blank/dismissal and reduced motion", async ({
  page,
  hub,
}) => {
  test.skip(isMobile(), "desktop interaction coverage");
  await page.emulateMedia({ reducedMotion: "reduce" });
  await openTwoImageLightbox(page, hub);

  const lightbox = page.getByTestId("image-lightbox");
  const image = page.getByTestId("lightbox-image");
  expect(await image.evaluate((node) => getComputedStyle(node).transitionDuration)).toBe("0s");
  await expect(lightbox).toContainText("First photo");
  await expect(page.getByTestId("lightbox-counter")).toHaveText("1 / 2");
  await expect(image).toHaveAttribute("src", "http://example.test/first.png");
  const source = await image.evaluate((node) => (node as HTMLImageElement).currentSrc || (node as HTMLImageElement).src);
  expect(source).toBe("http://example.test/first.png"); // original source, not a thumbnail or rewritten asset

  await page.keyboard.press("+");
  expect(await percentValue(page)).toBeGreaterThan(100);
  await page.keyboard.press("0");
  expect(await percentValue(page)).toBe(100);

  await image.dblclick();
  await expect.poll(() => percentValue(page)).toBe(200);
  await image.dblclick();
  await expect.poll(() => percentValue(page)).toBe(100);

  const beforeWheel = await percentValue(page);
  await image.hover();
  await page.mouse.wheel(0, -120);
  await expect.poll(() => percentValue(page)).toBeGreaterThan(beforeWheel);
  await page.keyboard.press("0");

  // Buttons use the same viewport transform as keyboard/wheel gestures.
  await page.getByTestId("lightbox-zoom-in").click();
  expect(await percentValue(page)).toBeGreaterThan(100);
  await page.getByTestId("lightbox-zoom-out").click();
  expect(await percentValue(page)).toBe(100);
  await page.keyboard.press("0");

  // Fit ↔ original size; actual scale depends on the rendered intrinsic-size ratio.
  await page.getByTestId("lightbox-fit").click();
  await expect.poll(() => percentValue(page)).toBeGreaterThan(100);
  await page.getByTestId("lightbox-fit").click();
  expect(await percentValue(page)).toBe(100);

  // Once enlarged, dragging pans rather than dismissing or changing images.
  await image.dblclick();
  const panBefore = await image.evaluate((node) => (node as HTMLElement).style.transform);
  const box = await image.boundingBox();
  expect(box).not.toBeNull();
  const centerX = box!.x + box!.width / 2;
  const centerY = box!.y + box!.height / 2;
  await page.mouse.move(centerX, centerY);
  await page.mouse.down();
  await page.mouse.move(centerX + 55, centerY + 35, { steps: 5 });
  await page.mouse.up();
  expect(await image.evaluate((node) => (node as HTMLElement).style.transform)).not.toBe(panBefore);
  expect(await image.getAttribute("src")).toBe("http://example.test/first.png");
  await page.keyboard.press("0");

  await page.keyboard.press("ArrowRight");
  await expect(page.getByTestId("lightbox-counter")).toHaveText("2 / 2");
  await expect(image).toHaveAttribute("src", "http://example.test/second.png");
  await page.keyboard.press("ArrowLeft");
  await expect(page.getByTestId("lightbox-counter")).toHaveText("1 / 2");
  await page.getByTestId("lightbox-next").click();
  await expect(image).toHaveAttribute("src", "http://example.test/second.png");
  await page.getByTestId("lightbox-prev").click();

  const downloadEvent = page.waitForEvent("download");
  await page.getByTestId("lightbox-download").click();
  const download = await downloadEvent;
  expect(download.suggestedFilename()).toBe("first.png");

  await page.keyboard.press("Escape");
  await expect(lightbox).toBeHidden();

  // Reopen and dismiss by clicking blank backdrop, retaining useModalA11y's stack/focus restoration.
  await page.locator('[data-test="thread-timeline"] img[alt="First photo"]').first().click();
  await expect(lightbox).toBeVisible();
  const rootBox = await lightbox.boundingBox();
  await page.mouse.click(4, Math.max(4, (rootBox?.height ?? 900) - 4));
  await expect(lightbox).toBeHidden();
});

test("mobile lightbox: fullscreen chrome toggle, double tap, pinch, swipe at fit, counter, save and reduced motion", async ({
  page,
  hub,
}) => {
  test.skip(!isMobile(), "mobile interaction coverage");
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.setViewportSize({ width: 320, height: 568 });
  await openTwoImageLightbox(page, hub);

  const lightbox = page.getByTestId("image-lightbox");
  const image = page.getByTestId("lightbox-image");
  const viewport = page.viewportSize()!;
  const rootBox = await lightbox.boundingBox();
  expect(rootBox).not.toBeNull();
  expect(rootBox!.width).toBe(viewport.width);
  expect(rootBox!.height).toBe(viewport.height);
  expect(await image.evaluate((node) => getComputedStyle(node).transitionDuration)).toBe("0s");
  await expect(lightbox).toContainText("First photo");
  await expect(page.getByTestId("lightbox-counter")).toHaveText("1 / 2");

  // One slow tap toggles both chrome and count, retaining no zoom buttons at fit/loading.
  await image.tap();
  await expect(page.getByTestId("lightbox-header")).toBeHidden();
  await expect(page.getByTestId("lightbox-counter")).toBeHidden();
  await page.waitForTimeout(320);
  await image.tap();
  await expect(page.getByTestId("lightbox-header")).toBeVisible();
  await expect(page.getByTestId("lightbox-counter")).toBeVisible();

  // Double tap on an empty/fit image switches to 2.5x; again returns to fit.
  await page.waitForTimeout(320);
  await image.tap();
  await page.waitForTimeout(30);
  await image.tap();
  await expect.poll(() => inlineScale(page)).toBe(2.5);
  await page.waitForTimeout(320);
  await image.tap();
  await page.waitForTimeout(30);
  await image.tap();
  await expect.poll(() => inlineScale(page)).toBe(1);

  // Real two-contact pinch, dispatched through Chromium's input pipeline.
  const session = await page.context().newCDPSession(page);
  const bounds = await image.boundingBox();
  const cx = (bounds?.x ?? viewport.width / 2) + (bounds?.width ?? viewport.width) / 2;
  const cy = (bounds?.y ?? viewport.height / 2) + (bounds?.height ?? viewport.height) / 2;
  await session.send("Input.dispatchTouchEvent", {
    type: "touchStart",
    touchPoints: [
      { id: 1, x: cx - 30, y: cy },
      { id: 2, x: cx + 30, y: cy },
    ],
  });
  await session.send("Input.dispatchTouchEvent", {
    type: "touchMove",
    touchPoints: [
      { id: 1, x: cx - 65, y: cy },
      { id: 2, x: cx + 65, y: cy },
    ],
  });
  await session.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await expect.poll(() => inlineScale(page)).toBeGreaterThan(1);
  await page.getByTestId("image-lightbox").press("0"); // no-op if a control has focus; reset through keyboard contract
  await expect.poll(() => inlineScale(page)).toBe(1);

  // Horizontal swipe changes images only at fit.
  await session.send("Input.dispatchTouchEvent", {
    type: "touchStart",
    touchPoints: [{ id: 1, x: cx + 75, y: cy }],
  });
  await session.send("Input.dispatchTouchEvent", {
    type: "touchMove",
    touchPoints: [{ id: 1, x: cx - 75, y: cy }],
  });
  await session.send("Input.dispatchTouchEvent", {
    type: "touchEnd",
    touchPoints: [{ id: 1, x: cx - 75, y: cy }],
  });
  await expect(page.getByTestId("lightbox-counter")).toHaveText("2 / 2");
  await expect(image).toHaveAttribute("src", "http://example.test/second.png");
  await expect(page.getByTestId("lightbox-download")).toBeVisible();

  const downloadEvent = page.waitForEvent("download");
  await page.getByTestId("lightbox-download").click();
  expect((await downloadEvent).suggestedFilename()).toBe("second.png");
});

test("mobile loading and error states do not expose unresponsive zoom/save controls; retry recovers", async ({
  page,
  hub,
}) => {
  test.skip(!isMobile(), "mobile loading coverage");
  await boot(page);
  await openThread(page);

  let fail = true;
  await page.route("**/slow.png", async (route) => {
    if (fail) {
      await route.abort();
      return;
    }
    const png = await readFile(new URL("../public/pwa-512x512.png", import.meta.url));
    await route.fulfill({ contentType: "image/png", body: png });
  });
  hub.emitThread("t1", "message", { role: "assistant", text: "![Slow image](http://example.test/slow.png)" });
  await page.locator('img[alt="Slow image"]').click();
  await expect(page.getByTestId("lightbox-error")).toBeVisible();
  await expect(page.getByTestId("lightbox-download")).toBeHidden();
  await expect(page.getByTestId("lightbox-retry")).toBeVisible();

  fail = false;
  await page.getByTestId("lightbox-retry").click();
  await expect(page.getByTestId("lightbox-image")).toBeVisible();
  await expect(page.getByTestId("lightbox-loading")).toBeHidden();
  await expect(page.getByTestId("lightbox-error")).toBeHidden();
  await expect(page.getByTestId("lightbox-download")).toBeVisible();
});
