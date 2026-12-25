import { test, expect, openMobileActions } from "./fixtures";
import type { Page } from "@playwright/test";

function isMobile(): boolean {
  return test.info().project.name.includes("mobile");
}

async function boot(page: Page): Promise<void> {
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await expect(page.getByTestId("workbench-shell")).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId("thread-row-t1")).toBeAttached();
}

/** On desktop the topbar keeps only what the reader needs right now; the rest is in ···. */
async function openMore(page: Page): Promise<void> {
  if (isMobile()) return;
  await page.getByTestId("workbench-more-toggle").click();
  await expect(page.getByTestId("workbench-more-menu")).toBeVisible();
}

async function showSidebar(page: Page): Promise<void> {
  if (!isMobile()) return;
  const sidebar = page.getByTestId("workbench-sidebar-host");
  if ((await sidebar.getAttribute("class"))?.includes("is-open")) return;
  await openMobileActions(page);
  await page.getByTestId("workbench-sidebar-toggle").click();
  await expect(sidebar).toHaveClass(/is-open/);
}

async function revealThread(page: Page, threadId: string): Promise<void> {
  await showSidebar(page);
  const row = page.getByTestId(`thread-row-${threadId}`);
  await expect(row).toBeVisible();
}

async function openThread(page: Page, threadId = "t1", title = "Ship the release"): Promise<void> {
  await revealThread(page, threadId);
  await page.getByTestId(`thread-row-${threadId}`).locator(".thread-row-main").click();
  await expect(page.getByTestId("thread-title")).toHaveText(title);
}

test("keeps focus off the accent halo for search and composer fields", async ({ page }) => {
  await boot(page);
  await openThread(page);

  await openMobileActions(page);
  await page.getByTestId("workbench-command-open").click();
  const palette = page.getByTestId("command-palette-input");
  await expect(palette).toBeVisible();
  await palette.focus();
  expect(await palette.getAttribute("data-ring")).toBe("container");
  expect(await palette.evaluate((element) => {
    const style = getComputedStyle(element);
    return { boxShadow: style.boxShadow, outlineStyle: style.outlineStyle };
  })).toEqual({ boxShadow: "none", outlineStyle: "none" });
  await page.keyboard.press("Escape");

  const composer = page.getByTestId("thread-composer-text");
  await composer.focus();
  expect(await composer.getAttribute("data-ring")).toBe("container");
  expect(await composer.evaluate((element) => {
    const style = getComputedStyle(element);
    return { boxShadow: style.boxShadow, outlineStyle: style.outlineStyle };
  })).toEqual({ boxShadow: "none", outlineStyle: "none" });
});

test("returns composer focus to the text field when the files domain unmounts the focused attach button (DEV-022 F1)", async ({ page, hub }) => {
  await boot(page);
  await openThread(page);
  const composer = page.getByTestId("thread-composer-text");
  await composer.fill("F1 draft keep");
  const attach = page.getByTestId("thread-composer-attach");
  await expect(attach).toBeVisible();
  await attach.focus();
  await expect.poll(() => page.evaluate(() => document.activeElement?.getAttribute("data-test"))).toBe("thread-composer-attach");

  hub.setPluginEnabled("plugin-files", false);
  await expect(attach).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => document.activeElement?.getAttribute("data-test"))).toBe("thread-composer-text");
  await expect(composer).toHaveValue("F1 draft keep");

  const filesProbes = () => hub.calls.filter((call) =>
    call.name.startsWith("plugin.files.") || call.name.startsWith("plugin.git.")
    || call.name.startsWith("plugin.attachments.") || call.name.startsWith("files.")).length;
  const settled = filesProbes();
  await page.waitForTimeout(600);
  expect(filesProbes()).toBe(settled);

  hub.setPluginEnabled("plugin-files", true);
  await expect(page.getByTestId("thread-composer-attach")).toBeVisible();
  await expect(composer).toHaveValue("F1 draft keep");

  const send = page.getByTestId("thread-composer-send");
  await send.focus();
  await expect.poll(() => page.evaluate(() => document.activeElement?.getAttribute("data-test"))).toBe("thread-composer-send");
  hub.setPluginEnabled("plugin-files", false);
  await expect(page.getByTestId("thread-composer-attach")).toHaveCount(0);
  expect(await page.evaluate(() => document.activeElement?.getAttribute("data-test"))).toBe("thread-composer-send");
  hub.setPluginEnabled("plugin-files", true);
  await expect(page.getByTestId("thread-composer-attach")).toBeVisible();
  expect(await page.evaluate(() => document.activeElement?.getAttribute("data-test"))).toBe("thread-composer-send");
});

test("carries the working glow only on Stop and honours reduced motion", async ({ page }) => {
  await boot(page);
  await openThread(page);
  const send = page.getByTestId("thread-composer-send");
  await expect(send).toHaveCSS("opacity", "0.4");

  await page.getByTestId("thread-composer-text").fill("Run the beam");
  await expect(send).toHaveCSS("opacity", "1");
  const sendBox = await send.boundingBox();
  expect(sendBox).not.toBeNull();
  await page.mouse.move(sendBox!.x + sendBox!.width / 2, sendBox!.y + sendBox!.height / 2);
  await page.mouse.down();
  expect(await send.evaluate((element) => getComputedStyle(element).transform)).not.toBe("none");
  await page.mouse.up();

  const stop = page.getByTestId("thread-composer-stop");
  await expect(stop).toBeVisible();
  await expect(stop).toHaveAttribute("data-working-glow", "true");
  await expect(send).toHaveCSS("opacity", "0.4");
  const beam = stop.locator(".thread-composer-stop-beam");
  await expect(beam).toHaveCount(1);
  await expect(beam).toHaveCSS("opacity", "1");
  const rim = stop.locator(".thread-composer-stop-beam-rim");
  expect(await rim.evaluate((element) => getComputedStyle(element).animationName)).toContain("thread-composer-stop-beam-spin");
  await expect(send.locator(".thread-composer-stop-beam")).toHaveCount(0);
  await expect(page.getByTestId("thread-composer-stop-all").locator(".thread-composer-stop-beam")).toHaveCount(0);

  await page.getByTestId("thread-composer-text").fill("Interrupt while working");
  await expect(send).toHaveCSS("opacity", "1");
  await expect(send).toBeEnabled();
  await expect(stop).toBeVisible();

  await page.emulateMedia({ reducedMotion: "reduce" });
  expect(await rim.evaluate((element) => getComputedStyle(element).animationName)).toBe("none");
  await expect(beam).toHaveCSS("opacity", "1");
  await expect(stop).toBeVisible();
});

test("leaves no width for empty composer plugin slots", async ({ page }) => {
  test.skip(!isMobile(), "mobile layout");
  await page.setViewportSize({ width: 390, height: 844 });
  await boot(page);
  await openThread(page);
  await page.getByTestId("thread-composer-text").fill("Draft");
  await expect(page.locator(".thread-composer-actions")).toBeVisible();

  for (const selector of [".thread-composer-plugin-tools", ".thread-composer-plugin-actions"]) {
    expect(await page.locator(selector).evaluate((element) => element.getBoundingClientRect().width)).toBe(0);
  }
});

test("keeps the dense mobile composer and picker inside 390 and 320 px", async ({ page, hub }) => {
  test.skip(!isMobile(), "mobile layout");
  hub.enablePlugin("full-ui");

  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 844 });
    await boot(page);
    await openThread(page, "t2", "Review the diff");

    const restingMetrics = await page.getByTestId("composer-surface").evaluate((element) => {
      const style = getComputedStyle(element);
      return {
        height: element.getBoundingClientRect().height,
        radius: style.borderTopLeftRadius,
        clientWidth: element.clientWidth,
        scrollWidth: element.scrollWidth,
      };
    });
    expect(restingMetrics.height).toBeGreaterThanOrEqual(52);
    expect(restingMetrics.height).toBeLessThanOrEqual(56);
    expect(restingMetrics.radius).toBe("30px");
    expect(restingMetrics.scrollWidth).toBeLessThanOrEqual(restingMetrics.clientWidth + 1);

    // Resting pill alignment: +, textarea text line, and send button share the exact vertical centerline
    // and both circular controls sit concentrically with balanced top/bottom/side insets.
    const restingAlignment = await page.getByTestId("composer-surface").evaluate((surface) => {
      const surfaceRect = surface.getBoundingClientRect();
      const borderTop = parseFloat(getComputedStyle(surface).borderTopWidth) || 0;
      const borderBottom = parseFloat(getComputedStyle(surface).borderBottomWidth) || 0;
      const borderLeft = parseFloat(getComputedStyle(surface).borderLeftWidth) || 0;
      const borderRight = parseFloat(getComputedStyle(surface).borderRightWidth) || 0;
      const innerTop = surfaceRect.top + borderTop;
      const innerBottom = surfaceRect.bottom - borderBottom;
      const innerLeft = surfaceRect.left + borderLeft;
      const innerRight = surfaceRect.right - borderRight;
      const innerCenterY = (innerTop + innerBottom) / 2;
      const attach = surface.querySelector<HTMLElement>('[data-test="thread-composer-attach"]')!.getBoundingClientRect();
      const send = surface.querySelector<HTMLElement>('[data-test="thread-composer-send"]')!.getBoundingClientRect();
      const text = surface.querySelector<HTMLElement>('[data-test="thread-composer-text"]')!;
      const textRect = text.getBoundingClientRect();
      const textStyle = getComputedStyle(text);
      const textCenterY = textRect.top + parseFloat(textStyle.paddingTop) + parseFloat(textStyle.lineHeight) / 2;
      return {
        attachCenterDelta: Math.abs((attach.top + attach.height / 2) - innerCenterY),
        sendCenterDelta: Math.abs((send.top + send.height / 2) - innerCenterY),
        textCenterDelta: Math.abs(textCenterY - innerCenterY),
        attachLeftInset: attach.left - innerLeft,
        attachTopInset: attach.top - innerTop,
        attachBottomInset: innerBottom - attach.bottom,
        sendRightInset: innerRight - send.right,
        sendTopInset: send.top - innerTop,
        sendBottomInset: innerBottom - send.bottom,
      };
    });
    expect(restingAlignment.attachCenterDelta).toBeLessThanOrEqual(1);
    expect(restingAlignment.sendCenterDelta).toBeLessThanOrEqual(1);
    expect(restingAlignment.textCenterDelta).toBeLessThanOrEqual(1);
    expect(Math.abs(restingAlignment.attachLeftInset - restingAlignment.attachTopInset)).toBeLessThanOrEqual(1);
    expect(Math.abs(restingAlignment.attachTopInset - restingAlignment.attachBottomInset)).toBeLessThanOrEqual(1);
    expect(Math.abs(restingAlignment.sendRightInset - restingAlignment.sendTopInset)).toBeLessThanOrEqual(1);
    expect(Math.abs(restingAlignment.sendTopInset - restingAlignment.sendBottomInset)).toBeLessThanOrEqual(1);
    expect(Math.abs(restingAlignment.attachLeftInset - restingAlignment.sendRightInset)).toBeLessThanOrEqual(1);

    hub.emitThread("t2", "message", {
      text: "Earlier image",
      role: "assistant",
      attachments: [{ id: "att-e2e", filename: "photo.png", mimeType: "image/png", size: 5, kind: "image" }],
    });
    hub.emitThread("t2", "trace", { stream: { type: "prompt.usage", contextTokens: 58_000, contextWindow: 128_000 } });

    await page.getByTestId("thread-composer-text").fill("Stress the tool row");
    await expect(page.getByTestId("thread-composer-attachments")).toBeVisible();
    await expect(page.getByTestId("thread-usage")).toBeAttached();
    await expect(page.getByTestId("plugin-composer-tool")).toBeAttached();
    await expect(page.getByTestId("plugin-composer-action")).toBeAttached();
    expect(await page.getByTestId("plugin-composer-action").evaluate((element) => Boolean(element.closest(".thread-composer-plugin-actions")))).toBe(true);
    expect(await page.getByTestId("plugin-composer-action").evaluate((element) => element.getBoundingClientRect().width)).toBe(44);
    expect(await page.getByTestId("thread-composer-send").evaluate((element) => Boolean(element.closest(".thread-composer-plugin-actions")))).toBe(false);
    expect(await page.locator(".thread-composer-plugin-actions").evaluate((element) => element.clientWidth)).toBeGreaterThan(0);
    await expect(page.getByTestId("thread-switch-trigger")).toBeVisible();

    await page.getByTestId("thread-composer-send").click();
    await expect(page.getByTestId("thread-composer-stop")).toBeVisible();
    await expect(page.getByTestId("thread-composer-stop-all")).toBeVisible();

    await page.getByTestId("thread-composer-file-input").setInputFiles({
      name: "slow.png",
      mimeType: "image/png",
      buffer: Buffer.from("image"),
    });
    await expect(page.getByTestId("thread-composer-attach")).toBeDisabled();
    await expect(page.getByTestId("thread-composer-attach-spinner")).toBeVisible();
    await expect(page.locator(".thread-composer-spinner")).toBeHidden();

    const surface = page.getByTestId("composer-surface");
    const surfaceBox = await surface.boundingBox();
    expect(surfaceBox).not.toBeNull();
    expect(surfaceBox!.width).toBeLessThanOrEqual(width);
    const metrics = await surface.evaluate((element) => ({
      clientWidth: element.clientWidth,
      scrollWidth: element.scrollWidth,
      left: element.getBoundingClientRect().left,
      right: element.getBoundingClientRect().right,
      bottom: element.getBoundingClientRect().bottom,
    }));
    expect(metrics.scrollWidth).toBeLessThanOrEqual(metrics.clientWidth + 1);

    const controls = [
      "thread-composer-attach",
      "thread-composer-attachments",
      "thread-switch-trigger",
      "thread-composer-stop-all",
      "thread-composer-stop",
      "thread-composer-send",
    ];
    const centers: number[] = [];
    for (const testId of controls) {
      const control = page.getByTestId(testId);
      const box = await control.boundingBox();
      expect(box, testId).not.toBeNull();
      expect(box!.x, testId).toBeGreaterThanOrEqual(metrics.left - 1);
      expect(box!.x + box!.width, testId).toBeLessThanOrEqual(metrics.right + 1);
      expect(box!.y + box!.height, testId).toBeLessThanOrEqual(metrics.bottom + 1);
      centers.push(box!.y + box!.height / 2);
      const clickable = await control.evaluate((element) => {
        const rect = element.getBoundingClientRect();
        const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
        return Boolean(hit && (hit === element || element.contains(hit)));
      });
      expect(clickable, testId).toBe(true);
    }
    expect(Math.max(...centers) - Math.min(...centers)).toBeLessThanOrEqual(1);
    const actionsBox = await page.locator(".thread-composer-actions").boundingBox();
    expect(actionsBox).not.toBeNull();
    expect(actionsBox!.height).toBeLessThanOrEqual(60);
    const nativeActionsBox = await page.locator(".thread-composer-trailing-tools").boundingBox();
    expect(nativeActionsBox).not.toBeNull();
    expect(nativeActionsBox!.height).toBeLessThanOrEqual(33);
    const sendRect = await page.getByTestId("thread-composer-send").boundingBox();
    expect(sendRect).not.toBeNull();
    expect(sendRect!.x + sendRect!.width).toBeLessThanOrEqual(metrics.right + 0.5);

    const middle = page.locator(".thread-composer-middle");
    const middleOverflow = await middle.evaluate((element) => element.scrollWidth - element.clientWidth);
    expect(middleOverflow).toBeGreaterThan(0);
    expect(await page.getByTestId("plugin-composer-tool").evaluate((element) => element.getBoundingClientRect().width)).toBeGreaterThanOrEqual(44);
    expect(await page.getByTestId("plugin-composer-action").evaluate((element) => element.getBoundingClientRect().width)).toBe(44);
    for (const testId of ["plugin-composer-tool", "plugin-composer-action"]) {
      const plugin = page.getByTestId(testId);
      expect(await plugin.evaluate((element) => Boolean(element.closest(".thread-composer-middle")))).toBe(true);
      await plugin.scrollIntoViewIfNeeded();
      const box = await plugin.boundingBox();
      expect(box, testId).not.toBeNull();
      expect(box!.x, testId).toBeGreaterThanOrEqual(metrics.left - 1);
      expect(box!.x + box!.width, testId).toBeLessThanOrEqual(metrics.right + 1);
      expect(await plugin.evaluate((element) => {
        const rect = element.getBoundingClientRect();
        const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
        return Boolean(hit && (hit === element || element.contains(hit)));
      }), testId).toBe(true);
    }
    await middle.evaluate((element) => { element.scrollLeft = 0; });
    for (const testId of ["thread-composer-stop", "thread-composer-send"]) {
      const control = page.getByTestId(testId);
      expect(await control.evaluate((element) => {
        const rect = element.getBoundingClientRect();
        const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
        return Boolean(hit && (hit === element || element.contains(hit)));
      }), testId).toBe(true);
    }

    hub.releaseUploads();
    await expect(page.getByTestId("thread-composer-attach")).toBeEnabled();
    await expect(page.getByTestId("thread-composer-attach-spinner")).toHaveCount(0);

    await page.getByTestId("thread-switch-trigger").click();
    await expect(page.getByTestId("thread-switch-sheet")).toBeVisible();
    await expect(surface).not.toHaveClass(/is-mobile-resting/);
    expect(await page.locator(".thread-switch-mobile-search").evaluate((element) => getComputedStyle(element).position)).toBe("sticky");
    expect(await page.locator(".thread-switch-mobile-footer").evaluate((element) => getComputedStyle(element).position)).toBe("sticky");

    const sheetMetrics = await page.getByTestId("thread-switch-sheet").evaluate((element) => ({
      clientWidth: element.clientWidth,
      scrollWidth: element.scrollWidth,
    }));
    expect(sheetMetrics.scrollWidth).toBeLessThanOrEqual(sheetMetrics.clientWidth + 1);

    const body = page.locator(".mobile-sheet-body");
    await body.evaluate((element) => element.scrollTo(0, element.scrollHeight));
    await page.waitForTimeout(50);
    const bodyBox = await body.boundingBox();
    const searchBox = await page.locator(".thread-switch-mobile-search").boundingBox();
    const applyBox = await page.getByTestId("thread-switch-apply").boundingBox();
    expect(bodyBox).not.toBeNull();
    expect(searchBox).not.toBeNull();
    expect(applyBox).not.toBeNull();
    expect(Math.abs(searchBox!.y - bodyBox!.y)).toBeLessThanOrEqual(16);
    expect(searchBox!.y).toBeLessThanOrEqual(bodyBox!.y + 80);
    expect(applyBox!.y + applyBox!.height).toBeLessThanOrEqual(bodyBox!.y + bodyBox!.height + 1);

    await page.keyboard.press("Escape");
    await expect(page.getByTestId("thread-switch-sheet")).toHaveCount(0);
    await expect(page.getByTestId("thread-switch-trigger")).toBeFocused();
    await expect(surface).not.toHaveClass(/is-mobile-resting/);
  }
});

test("opens the real attach picker from the resting pill without expanding", async ({ page }) => {
  test.skip(!isMobile(), "mobile layout");
  await page.setViewportSize({ width: 390, height: 844 });
  await boot(page);
  await openThread(page);

  const surface = page.getByTestId("composer-surface");
  await expect(surface).toHaveClass(/is-mobile-resting/);
  const chooser = page.waitForEvent("filechooser");
  await page.getByTestId("thread-composer-attach").click();
  expect(await chooser).toBeTruthy();
  await expect(surface).toHaveClass(/is-mobile-resting/);
});

test("keeps an empty composer open when Escape closes the model sheet", async ({ page }) => {
  test.skip(!isMobile(), "mobile layout");
  await page.setViewportSize({ width: 390, height: 844 });
  await boot(page);
  await openThread(page);

  const surface = page.getByTestId("composer-surface");
  await page.getByTestId("thread-composer-text").focus();
  await expect(surface).not.toHaveClass(/is-mobile-resting/);
  await page.getByTestId("thread-switch-trigger").click();
  await expect(page.getByTestId("thread-switch-sheet")).toBeVisible();
  await expect(surface).not.toHaveClass(/is-mobile-resting/);

  await page.keyboard.press("Escape");
  await expect(page.getByTestId("thread-switch-sheet")).toHaveCount(0);
  await expect(page.getByTestId("thread-switch-trigger")).toBeFocused();
  await expect(surface).not.toHaveClass(/is-mobile-resting/);
});

test("runs a plugin command and replaces/restores the inbox surface", async ({ page, hub }) => {
  hub.enablePlugin("full-ui");
  await boot(page);
  await openThread(page);

  await openMobileActions(page);
  await page.getByTestId("workbench-command-open").click();
  await expect(page.getByTestId("command-palette")).toBeVisible();
  await page.getByTestId("command-palette-input").fill("deploy");
  const command = page.locator('[data-plugin-command="full-ui:ship"]');
  await expect(command).toBeVisible();
  await expect(command).toContainText("Ctrl+Enter");
  await command.click();
  await expect(page.getByText("Plugin command ran")).toBeVisible();
  await expect(page.getByTestId("command-palette")).toHaveCount(0);

  await openMobileActions(page);
  await openMore(page);
  await page.getByTestId("workbench-inbox-open").click();
  await expect(page.getByTestId("plugin-inbox")).toBeVisible();
  await expect(page.getByTestId("needs-you-inbox")).toHaveCount(0);

  hub.handle("plugins.set", { pluginId: "full-ui", enabled: false });
  hub.emitPluginChanged("full-ui");
  await expect(page.getByTestId("plugin-inbox")).toHaveCount(0);
  await expect(page.getByTestId("needs-you-inbox")).toBeVisible();
});

test("keeps the native command palette when no plugin command is registered", async ({ page, hub }) => {
  await boot(page);
  await page.getByTestId("workbench-command-open").click();
  await expect(page.getByTestId("command-palette-input")).toBeVisible();
  await expect(page.locator("[data-plugin-command]")).toHaveCount(0);
  expect(hub.calls.some((call) => call.name === "threads.list")).toBe(true);
});
