import { test, expect, type MockHub } from "./fixtures";
import type { Page } from "@playwright/test";

/**
 * PRED-008 dual-project E2E (PRED-003 §3-§4): composer ghost suggestions
 * on desktop (inline overlay + [Tab] badge + empty-box Enter/ink-button
 * direct send) and mobile (44px bar above the cabin, tap fills only).
 * The 12th official domain + `plugin.prompt_prediction.*` RPCs are
 * injected per-spec via `hub.enablePromptPrediction()` (PRED-003 §4.4 #6);
 * the shared `OFFICIAL_PLUGIN_IDS_FOR_TESTS` default stays untouched.
 * Screenshots, when needed, go to `testInfo.outputPath()` only.
 */
const PREDICTION = "Reply with the release checklist";

function isMobileProject(): boolean {
  return test.info().project.name.includes("mobile");
}

function callsNamed(hub: MockHub, name: string) {
  return hub.calls.filter((call) => call.name === name);
}

async function expectNoOverflow(page: Page): Promise<void> {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);
}

async function openThread(page: Page, hub: MockHub): Promise<void> {
  hub.enablePromptPrediction({ prediction: PREDICTION });
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await expect(page.getByTestId("workbench-shell")).toBeVisible({ timeout: 20_000 });
  await page.getByTestId("thread-row-t1").locator(".thread-row-main").click();
  await expect(page.getByTestId("thread-title")).toHaveText("Ship the release");
}

test.describe("PRED-008 desktop ghost suggestions", () => {
  test.skip(({ isMobile }) => isMobile, "desktop project only");

  test("mount cacheOnly shows ghost + [Tab] badge and arms the ink send button", async ({ page, hub }) => {
    await openThread(page, hub);
    await expect(page.getByTestId("composer-ghost")).toBeVisible();
    await expect(page.getByTestId("composer-ghost")).toContainText(PREDICTION);
    const badge = page.getByTestId("composer-ghost-tab");
    await expect(badge).toBeVisible();
    expect(await badge.getAttribute("aria-label")).toContain(PREDICTION);
    await expect(page.getByTestId("composer-ghost")).toHaveAttribute("aria-hidden", "true");
    // D1: the native placeholder must not print through the ghost layer.
    expect(await page.getByTestId("thread-composer-text").getAttribute("placeholder")).toBe("");
    const send = page.getByTestId("thread-composer-send");
    await expect(send).toBeEnabled();
    await expect(send).toHaveCSS("opacity", "1");
    expect(callsNamed(hub, "plugin.prompt_prediction.get").some((c) => c.input.cacheOnly === true)).toBe(true);
  });

  test("Tab fills the draft for editing without sending", async ({ page, hub }) => {
    await openThread(page, hub);
    const box = page.getByTestId("thread-composer-text");
    await box.click();
    await expect(page.getByTestId("composer-ghost")).toBeVisible();
    await page.keyboard.press("Tab");
    await expect(box).toHaveValue(PREDICTION);
    await expect(page.getByTestId("composer-ghost")).toHaveCount(0);
    expect(callsNamed(hub, "turns.send")).toHaveLength(0);
    const focused = await page.evaluate(() => document.activeElement?.getAttribute("data-test"));
    expect(focused).toBe("thread-composer-text");
  });

  test("Enter on the empty box sends the suggestion exactly once", async ({ page, hub }) => {
    await openThread(page, hub);
    const box = page.getByTestId("thread-composer-text");
    await box.click();
    await expect(page.getByTestId("composer-ghost")).toBeVisible();
    await page.keyboard.press("Enter");
    await expect.poll(() => callsNamed(hub, "turns.send").length).toBe(1);
    expect(callsNamed(hub, "turns.send")[0]!.input.text).toBe(PREDICTION);
    await expect(box).toHaveValue("");
    await expect(page.getByTestId("composer-ghost")).toHaveCount(0);
  });

  test("clicking the ink send button also sends the suggestion directly", async ({ page, hub }) => {
    await openThread(page, hub);
    await expect(page.getByTestId("composer-ghost")).toBeVisible();
    await page.getByTestId("thread-composer-send").click();
    await expect.poll(() => callsNamed(hub, "turns.send").length).toBe(1);
    expect(callsNamed(hub, "turns.send")[0]!.input.text).toBe(PREDICTION);
  });

  test("Escape dismisses through the RPC and the empty send button falls back to disabled", async ({ page, hub }) => {
    await openThread(page, hub);
    const box = page.getByTestId("thread-composer-text");
    await box.click();
    await expect(page.getByTestId("composer-ghost")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("composer-ghost")).toHaveCount(0);
    await expect.poll(() => callsNamed(hub, "plugin.prompt_prediction.dismiss").length).toBe(1);
    const send = page.getByTestId("thread-composer-send");
    await expect(send).toBeDisabled();
    await expect(send).toHaveCSS("opacity", "0.4");
    expect(callsNamed(hub, "turns.send")).toHaveLength(0);
  });

  test("IME composition Enter never adopts or sends the suggestion", async ({ page, hub }) => {
    await openThread(page, hub);
    const box = page.getByTestId("thread-composer-text");
    await box.click();
    await expect(page.getByTestId("composer-ghost")).toBeVisible();
    await page.evaluate(() => {
      const el = document.querySelector('[data-test="thread-composer-text"]') as HTMLTextAreaElement;
      const event = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true, isComposing: true });
      el.dispatchEvent(event);
    });
    await page.waitForTimeout(300);
    expect(callsNamed(hub, "turns.send")).toHaveLength(0);
    await expect(box).toHaveValue("");
  });

  test("a completed turn re-suggests after the 500ms settle with a live get", async ({ page, hub }) => {
    await openThread(page, hub);
    const box = page.getByTestId("thread-composer-text");
    await box.click();
    await expect(page.getByTestId("composer-ghost")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("composer-ghost")).toHaveCount(0);
    await box.fill("Ship it");
    await page.keyboard.press("Enter");
    await expect.poll(() => callsNamed(hub, "turns.send").length).toBe(1);
    hub.completeTurn("t1");
    await expect(page.getByTestId("composer-ghost")).toBeVisible({ timeout: 10_000 });
    expect(callsNamed(hub, "plugin.prompt_prediction.get").some((c) => c.input.cacheOnly !== true)).toBe(true);
  });

  test("hot-disabling the plugin removes the ghost with no residue", async ({ page, hub }) => {
    await openThread(page, hub);
    await expect(page.getByTestId("composer-ghost")).toBeVisible();
    hub.setPluginEnabled("plugin-prompt-prediction", false);
    await expect(page.getByTestId("composer-ghost")).toHaveCount(0);
    await expect(page.getByTestId("composer-ghost-tab")).toHaveCount(0);
  });
});

test.describe("PRED-008 mobile suggestion bar", () => {
  test.skip(({ isMobile }) => !isMobile, "mobile project only");

  test("tap fills the draft without sending; close dismisses; 320px has no overflow", async ({ page, hub }) => {
    await openThread(page, hub);
    await page.setViewportSize({ width: 320, height: 640 });
    const bar = page.getByTestId("composer-ghost-bar");
    await expect(bar).toBeVisible();
    const box = await bar.boundingBox();
    expect(box).not.toBeNull();
    expect(box!.height).toBeGreaterThanOrEqual(44);
    await expectNoOverflow(page);
    await page.getByTestId("composer-ghost-bar-accept").click();
    await expect(page.getByTestId("thread-composer-text")).toHaveValue(PREDICTION);
    expect(callsNamed(hub, "turns.send")).toHaveLength(0);
    await expect(bar).toHaveCount(0);
  });

  test("the close button dismisses through the RPC", async ({ page, hub }) => {
    await openThread(page, hub);
    await expect(page.getByTestId("composer-ghost-bar")).toBeVisible();
    await page.getByTestId("composer-ghost-bar-close").click();
    await expect(page.getByTestId("composer-ghost-bar")).toHaveCount(0);
    await expect.poll(() => callsNamed(hub, "plugin.prompt_prediction.dismiss").length).toBe(1);
    expect(callsNamed(hub, "turns.send")).toHaveLength(0);
  });
});

test.describe("PRED-008 settings card", () => {
  test("independent source + probe renders the backend outcome inline", async ({ page, hub }, testInfo) => {
    hub.enablePromptPrediction({ probeOutcome: "ok" });
    await page.goto("/settings", { waitUntil: "domcontentloaded" });
    // Engines group holds the auto-review card; the prediction card follows it.
    await page.getByTestId("settings-nav-engines").click().catch(() => undefined);
    const card = page.getByTestId("prompt-prediction-settings");
    await expect(card).toBeVisible({ timeout: 20_000 });
    await card.getByTestId("prompt-prediction-source-direct").click();
    await card.getByTestId("prompt-prediction-model").fill("gpt-4o-mini");
    await card.getByTestId("prompt-prediction-api-key").fill("sk-test");
    await card.getByTestId("prompt-prediction-test-connection").click();
    await expect(card.getByTestId("prompt-prediction-probe-result")).toBeVisible();
    await card.getByTestId("prompt-prediction-save").click();
    await expect(card.getByTestId("prompt-prediction-saved")).toBeVisible();
    if (isMobileProject()) await page.screenshot({ path: testInfo.outputPath("prompt-prediction-settings.png"), fullPage: true });
  });
});
