import { test, expect, openMobileActions, type MockHub } from "./fixtures";
import type { Page } from "@playwright/test";

function isMobile(): boolean {
  return test.info().project.name.includes("mobile");
}

async function boot(page: Page): Promise<void> {
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await expect(page.getByTestId("workbench-shell")).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId("thread-row-t1")).toBeAttached();
}

async function openThread(page: Page, id = "t1"): Promise<void> {
  if (isMobile()) {
    const sidebar = page.getByTestId("workbench-sidebar-host");
    if (!(await sidebar.getAttribute("class"))?.includes("is-open")) {
      await openMobileActions(page);
      const details = page.getByTestId("mobile-session-details-sheet");
      if (await details.isVisible().catch(() => false)) {
        await details.getByTestId("workbench-sidebar-toggle").click();
      } else {
        await page.getByTestId("workbench-sidebar-toggle").click();
      }
    }
  }
  await page.getByTestId(`thread-row-${id}`).locator(".thread-row-main").click();
  await expect(page.getByTestId("thread-title")).toHaveText(id === "t1" ? "Ship the release" : "Review the diff");
}

function emitUsage(hub: MockHub, used = 90_000, size = 100_000): void {
  hub.emitThread("t1", "trace", {
    stream: {
      type: "prompt.usage",
      used,
      size,
      breakdown: { inputTokens: Math.round(used * 0.7), outputTokens: Math.round(used * 0.3), totalTokens: used },
    },
  });
}

function usageHost(page: Page) {
  return page.locator(isMobile() ? '[data-test="usage-sheet"]' : ".usage-popover");
}

async function openUsage(page: Page): Promise<void> {
  if (isMobile()) {
    await page.getByTestId("thread-composer-text").click();
    await expect(page.getByTestId("thread-usage")).toBeVisible();
  }
  await page.getByTestId("thread-usage").click();
  await expect(usageHost(page)).toBeVisible();
  await expect(page.getByTestId("usage-popover")).toBeVisible();
}

async function expectStableFocusInHost(page: Page): Promise<void> {
  await expect.poll(() => page.evaluate((mobile) => {
    const active = document.activeElement;
    if (!(active instanceof HTMLElement) || active === document.body) return false;
    const inStableHost = mobile
      ? active.hasAttribute("data-sheet-initial-focus")
        && active.getAttribute("tabindex") === "0"
      : active.classList.contains("usage-popover")
        && active.getAttribute("role") === "dialog"
        && active.getAttribute("tabindex") === "0";
    const style = getComputedStyle(active);
    return inStableHost
      && active.matches(":focus-visible")
      && style.outlineStyle === "solid"
      && style.outlineWidth === "2px";
  }, isMobile())).toBe(true);
}

async function closeUsage(page: Page): Promise<void> {
  if (isMobile()) {
    await page.getByTestId("sheet-close").click();
    await expect(usageHost(page)).toHaveCount(0);
  } else {
    await page.keyboard.press("Escape");
    await expect(usageHost(page)).toHaveCount(0);
  }
}

async function switchThread(page: Page, id: "t1" | "t2"): Promise<void> {
  if (isMobile()) {
    await openMobileActions(page);
    const details = page.getByTestId("mobile-session-details-sheet");
    if (await details.isVisible().catch(() => false)) {
      await details.getByTestId("workbench-sidebar-toggle").click();
    } else {
      await page.getByTestId("workbench-sidebar-toggle").click();
    }
  }
  await page.getByTestId(`thread-row-${id}`).locator(".thread-row-main").click();
  await expect(page.getByTestId("thread-title")).toHaveText(id === "t1" ? "Ship the release" : "Review the diff");
}

function callsNamed(hub: MockHub, name: string) {
  return hub.calls.filter((call) => call.name === name);
}

test("queries availability on open, compacts once with shared state and shows real trace usage", async ({ page, hub }) => {
  await boot(page);
  await openThread(page);
  emitUsage(hub);

  const base = hub.handle;
  let releaseStatus: (() => void) | null = null;
  let releaseCompact: (() => void) | null = null;
  let compactStarts = 0;
  hub.handle = (name, input) => {
    if (name === "turns.compact.status") {
      return new Promise((resolve) => {
        releaseStatus = () => resolve({ available: true });
      });
    }
    if (name === "turns.compact") {
      compactStarts += 1;
      return new Promise((resolve) => {
        releaseCompact = () => resolve({
          compacted: true,
          usage: { contextTokens: 30_000, contextWindow: 100_000, percent: 30 },
        });
      });
    }
    return base(name, input);
  };

  const composer = page.getByTestId("thread-composer-text");
  await composer.fill("Leave this draft alone");
  await openUsage(page);
  await expect(page.getByTestId("usage-compact-checking")).toBeVisible();
  await expect(page.getByTestId("usage-compact-button")).toHaveCount(0);
  await expect.poll(() => releaseStatus !== null).toBe(true);
  releaseStatus!();
  const button = page.getByTestId("usage-compact-button");
  await expect(button).toBeVisible();
  await expect(button).toContainText("Compact now");

  await button.click();
  await expect(button).toHaveAttribute("aria-disabled", "true");
  await expect(button).toHaveAttribute("aria-busy", "true");
  await expect(page.getByTestId("usage-compact-busy")).toContainText("Compacting");
  await expect.poll(() => compactStarts).toBe(1);
  await button.evaluate((element) => (element as HTMLButtonElement).click());
  await expect.poll(() => compactStarts).toBe(1);
  const compactCalls = callsNamed(hub, "turns.compact");
  expect(compactCalls).toHaveLength(1);
  expect(compactCalls[0]?.input).toEqual({ instanceId: "local", threadId: "t1" });
  expect(callsNamed(hub, "plugin.commands.exec")).toHaveLength(0);
  expect(callsNamed(hub, "turns.send")).toHaveLength(0);
  expect(await page.evaluate(() => document.activeElement?.getAttribute("data-test"))).not.toBe("thread-composer-text");

  await expect.poll(() => releaseCompact !== null).toBe(true);
  hub.emitThread("t1", "trace", {
    stream: {
      type: "prompt.usage",
      used: 30_000,
      size: 100_000,
      breakdown: { inputTokens: 20_000, outputTokens: 10_000, totalTokens: 30_000 },
    },
  });
  releaseCompact!();
  await expect(page.getByTestId("usage-compact-success")).toHaveText("Context compacted.");
  await expect(page.getByTestId("usage-percent")).toHaveText("30%");
  await expect(page.getByTestId("usage-used")).toHaveText("30,000");
  await expect(page.getByTestId("thread-usage-percent")).toHaveText("30%");
  await expect(button).toBeEnabled();
  expect(callsNamed(hub, "plugin.commands.exec")).toHaveLength(0);
  expect(callsNamed(hub, "turns.send")).toHaveLength(0);
  await expect(page.getByTestId("usage-compact-success")).toHaveCount(0, { timeout: 6_000 });

  await closeUsage(page);
  await expect(composer).toHaveValue("Leave this draft alone");
});

test("shows a minimal unavailable explanation for busy, cold, unsupported and unreadable status", async ({ page, hub }) => {
  await boot(page);
  await openThread(page);
  emitUsage(hub);

  const base = hub.handle;
  let status: (() => unknown) = () => ({ available: false, reason: "runtime-busy" });
  hub.handle = (name, input) => {
    if (name === "turns.compact.status") return status();
    return base(name, input);
  };

  await openUsage(page);
  await expect(page.getByTestId("usage-compact-unavailable")).toContainText("busy");
  await expect(page.getByTestId("usage-compact-button")).toHaveCount(0);
  await closeUsage(page);

  status = () => ({ available: false, reason: "no-warm-session" });
  await openUsage(page);
  await expect(page.getByTestId("usage-compact-unavailable")).toContainText("running session");
  await expect(page.getByTestId("usage-compact-button")).toHaveCount(0);
  await closeUsage(page);

  status = () => ({ available: false, reason: "compact-unsupported" });
  await openUsage(page);
  await expect(page.getByTestId("usage-compact-unavailable")).toContainText("does not support native compaction");
  await expect(page.getByTestId("usage-compact-button")).toHaveCount(0);
  await closeUsage(page);

  status = () => { throw new Error("invalid status"); };
  await openUsage(page);
  await expect(page.getByTestId("usage-compact-unavailable")).toContainText("no confirmed compaction action");
  await expect(page.getByTestId("usage-compact-button")).toHaveCount(0);
  await closeUsage(page);
  expect(callsNamed(hub, "turns.compact")).toHaveLength(0);
  expect(callsNamed(hub, "turns.send")).toHaveLength(0);
});

test("reports a rejected compaction without falling through to an ordinary message", async ({ page, hub }) => {
  await boot(page);
  await openThread(page);
  emitUsage(hub);

  const base = hub.handle;
  hub.handle = (name, input) => {
    if (name === "turns.compact.status") return { available: true };
    if (name === "turns.compact") throw new Error("native compact failed");
    return base(name, input);
  };

  await openUsage(page);
  const button = page.getByTestId("usage-compact-button");
  await expect(button).toBeVisible();
  await button.click();
  await expect(page.getByTestId("usage-compact-error")).toContainText("could not be compacted");
  await expect(page.getByTestId("usage-compact-success")).toHaveCount(0);
  await expect(button).toBeEnabled();
  await expect(usageHost(page)).toBeVisible();
  expect(callsNamed(hub, "turns.compact")).toHaveLength(1);
  expect(callsNamed(hub, "turns.send")).toHaveLength(0);
  expect(callsNamed(hub, "plugin.commands.exec")).toHaveLength(0);
  await closeUsage(page);
});

test("discards a late compaction result after switching sessions", async ({ page, hub }) => {
  await boot(page);
  await openThread(page);
  emitUsage(hub);

  const base = hub.handle;
  let releaseCompact: (() => void) | null = null;
  hub.handle = (name, input) => {
    if (name === "turns.compact.status") return { available: true };
    if (name === "turns.compact") {
      return new Promise((resolve) => {
        releaseCompact = () => resolve({ compacted: true, usage: { contextTokens: 12_000, contextWindow: 100_000, percent: 12 } });
      });
    }
    return base(name, input);
  };

  await openUsage(page);
  await page.getByTestId("usage-compact-button").click();
  await expect.poll(() => releaseCompact !== null).toBe(true);
  if (isMobile()) await closeUsage(page);
  await switchThread(page, "t2");
  await expect(page.getByTestId("thread-title")).toHaveText("Review the diff");

  releaseCompact!();
  await page.waitForTimeout(150);
  await expect(page.getByTestId("thread-compact-success")).toHaveCount(0);
  await expect(page.getByTestId("thread-compact-error")).toHaveCount(0);
  await expect(page.getByTestId("thread-compact-status")).toHaveCount(0);

  await switchThread(page, "t1");
  await expect(page.getByTestId("thread-title")).toHaveText("Ship the release");
  await expect(page.getByTestId("thread-compact-success")).toHaveCount(0);
  await expect(page.getByTestId("thread-compact-error")).toHaveCount(0);
  await expect(page.getByTestId("usage-percent")).toHaveCount(0);
});

test("keeps previous usage when none is returned and keeps its capability boundary across a resize", async ({ page, hub }) => {
  await boot(page);
  await openThread(page);
  emitUsage(hub, 58_000, 128_000);

  const base = hub.handle;
  hub.handle = (name, input) => {
    if (name === "turns.compact.status") return { available: true };
    if (name === "turns.compact") return { compacted: true };
    return base(name, input);
  };

  await openUsage(page);
  await expect(page.getByTestId("usage-percent")).toHaveText("45.3%");
  await expect(page.getByTestId("usage-used")).toHaveText("58,000");
  await expect(page.getByTestId("usage-total")).toHaveText("128,000");
  const target = isMobile() ? { width: 320, height: 568 } : { width: 1024, height: 700 };
  await page.setViewportSize(target);
  await page.waitForTimeout(350);
  await expect(page.getByTestId("usage-compact-button")).toBeVisible();
  await expect(page.getByTestId("usage-window-unavailable")).toBeVisible();
  const host = usageHost(page);
  const rect = await host.evaluate((element) => {
    const box = element.getBoundingClientRect();
    return { left: box.left, right: box.right, top: box.top, bottom: box.bottom, clientWidth: element.clientWidth, scrollWidth: element.scrollWidth };
  });
  expect(rect.left).toBeGreaterThanOrEqual(-1);
  expect(rect.right).toBeLessThanOrEqual(target.width + 1);
  expect(rect.top).toBeGreaterThanOrEqual(-1);
  expect(rect.bottom).toBeLessThanOrEqual(target.height + 1);
  expect(rect.scrollWidth).toBeLessThanOrEqual(rect.clientWidth + 1);

  await page.getByTestId("usage-compact-button").click();
  await expect(page.getByTestId("usage-compact-success")).toBeVisible();
  await expect(page.getByTestId("usage-percent")).toHaveText("45.3%");
  await expect(page.getByTestId("usage-used")).toHaveText("58,000");
  await expect(page.getByTestId("usage-total")).toHaveText("128,000");
  await expect(page.getByTestId("usage-remaining")).toHaveText("70,000");
  await closeUsage(page);
});

test("keeps keyboard focus on the busy compact action and traps mobile Tab inside the sheet", async ({ page, hub }) => {
  await boot(page);
  await openThread(page);
  emitUsage(hub);

  const base = hub.handle;
  let releaseCompact: (() => void) | null = null;
  hub.handle = (name, input) => {
    if (name === "turns.compact.status") return { available: true };
    if (name === "turns.compact") {
      return new Promise((resolve) => {
        releaseCompact = () => resolve({ compacted: true });
      });
    }
    return base(name, input);
  };

  await openUsage(page);
  const button = page.getByTestId("usage-compact-button");
  await button.focus();
  await page.keyboard.press("Enter");
  await expect(button).toHaveAttribute("aria-disabled", "true");
  await expect(button).toHaveAttribute("aria-busy", "true");
  expect(await button.getAttribute("disabled")).toBeNull();
  expect(await button.evaluate((element) => (element as HTMLButtonElement).disabled)).toBe(false);
  await expect(page.getByTestId("usage-compact-busy")).toBeVisible();
  expect(await page.evaluate(() => document.activeElement?.getAttribute("data-test"))).toBe("usage-compact-button");
  if (isMobile()) {
    await page.keyboard.press("Tab");
    await expect.poll(() => page.evaluate(() =>
      Boolean(document.activeElement?.closest('[data-test="usage-sheet"]')))).toBe(true);
    expect(await page.evaluate(() => document.activeElement === document.body)).toBe(false);
  }
  expect(callsNamed(hub, "turns.compact")).toHaveLength(1);
  await expect.poll(() => releaseCompact !== null).toBe(true);
  releaseCompact!();
  await expect(page.getByTestId("usage-compact-success")).toBeVisible();
  await closeUsage(page);
});

test("resolves a folded compact-unsupported rejection with the real status reason", async ({ page, hub }) => {
  await boot(page);
  await openThread(page);
  emitUsage(hub);

  const base = hub.handle;
  let status: { available: boolean; reason?: string } = { available: true };
  let statusCalls = 0;
  hub.handle = (name, input) => {
    if (name === "turns.compact.status") {
      statusCalls += 1;
      return status;
    }
    if (name === "turns.compact") {
      status = { available: false, reason: "pending-switch" };
      throw Object.assign(new Error("pending switch"), { code: "compact-unsupported" });
    }
    return base(name, input);
  };

  await openUsage(page);
  await page.getByTestId("usage-compact-button").click();
  await expect(page.getByTestId("usage-compact-error")).toContainText("pending target switch");
  await expect(page.getByTestId("usage-compact-error")).not.toContainText("does not support native compaction");
  await expect(page.getByTestId("usage-compact-unavailable")).toContainText("pending target switch");
  expect(statusCalls).toBeGreaterThanOrEqual(2);
  expect(callsNamed(hub, "turns.compact")).toHaveLength(1);
  expect(callsNamed(hub, "turns.send")).toHaveLength(0);
  await closeUsage(page);
});

test("updates busy availability point-in-time when the existing queue clears and clears stale busy feedback", async ({ page, hub }) => {
  let queued = true;
  let busy = true;
  let statusCalls = 0;
  const queuedItem = {
    id: "wi-q1",
    threadId: "t1",
    turnId: "turn-q1",
    kind: "member-turn",
    state: "queued",
    dependsOn: [],
    attempt: 0,
    revision: 1,
  };
  const base = hub.handle;
  hub.handle = (name, input) => {
    if (name === "turns.queue.list") return { items: queued ? [queuedItem] : [] };
    if (name === "turns.compact.status") {
      statusCalls += 1;
      return busy ? { available: false, reason: "runtime-busy" } : { available: true };
    }
    if (name === "turns.compact") {
      throw Object.assign(new Error("cannot compact while a turn is queued or running"), { code: "runtime-busy" });
    }
    return base(name, input);
  };

  await boot(page);
  await openThread(page);
  emitUsage(hub);

  const composer = page.getByTestId("thread-composer-text");
  await composer.click();
  await composer.fill("/compact");
  await page.getByTestId("thread-composer-send").click();
  await expect(page.getByTestId("thread-compact-error")).toContainText("busy");
  expect(statusCalls).toBe(0);

  await openUsage(page);
  await expect(page.getByTestId("usage-compact-unavailable")).toContainText("busy");
  await expect(page.getByTestId("usage-compact-error")).toContainText("busy");
  await expect(page.getByTestId("usage-compact-button")).toHaveCount(0);
  expect(statusCalls).toBe(1);

  queued = false;
  busy = false;
  hub.emitThread("t1", "lifecycle", { action: "queue.reordered" });
  await expect.poll(() => statusCalls).toBe(2);
  await expect(page.getByTestId("usage-compact-button")).toBeVisible();
  await expect(page.getByTestId("usage-compact-unavailable")).toHaveCount(0);
  await expect(page.getByTestId("usage-compact-error")).toHaveCount(0);
  await page.waitForTimeout(300);
  expect(statusCalls).toBe(2);
  await closeUsage(page);
});

test("refuses to save an exact /compact queue edit while preserving the queued item and draft", async ({ page, hub }) => {
  let queued = true;
  const queuedItem = {
    id: "wi-q1",
    threadId: "t1",
    turnId: "turn-q1",
    kind: "member-turn",
    state: "queued",
    dependsOn: [],
    attempt: 0,
    revision: 1,
  };
  const base = hub.handle;
  hub.handle = (name, input) => {
    if (name === "turns.queue.list") return { items: queued ? [queuedItem] : [] };
    return base(name, input);
  };

  await boot(page);
  await openThread(page);
  hub.emitThread("t1", "message", { text: "Original queued prompt", role: "user" }, { turnId: "turn-q1" });
  await expect(page.getByTestId("queue-item-wi-q1")).toBeVisible();
  await expect(page.getByTestId("queue-item-wi-q1")).toContainText("Original queued prompt");

  const composer = page.getByTestId("thread-composer-text");
  await composer.click();
  await composer.fill("Unsent draft");
  await page.getByTestId("queue-item-wi-q1").getByTestId("queue-edit").click();
  await expect(composer).toHaveValue("Original queued prompt");
  await composer.fill("/compact");
  await page.getByTestId("thread-composer-send").click();

  await expect(page.getByTestId("composer-queue-edit-banner")).toBeVisible();
  await expect(composer).toHaveValue("/compact");
  await expect(page.getByTestId("composer-queue-error")).toContainText("/compact");
  await expect(page.getByTestId("composer-queue-error")).toContainText("queued message");
  await expect(page.getByTestId("queue-item-wi-q1")).toContainText("Original queued prompt");
  expect(callsNamed(hub, "turns.queue.edit")).toHaveLength(0);
  expect(callsNamed(hub, "turns.compact")).toHaveLength(0);
  expect(callsNamed(hub, "turns.send")).toHaveLength(0);
  queued = true;
  await page.getByTestId("composer-queue-edit-cancel").click();
  await expect(composer).toHaveValue("Unsent draft");
  await expect(page.getByTestId("queue-item-wi-q1")).toBeVisible();
});

test("moves focus to the stable action region when a failed action removes the focused button", async ({ page, hub }) => {
  await boot(page);
  await openThread(page);
  emitUsage(hub);

  const base = hub.handle;
  let status: { available: boolean; reason?: string } = { available: true };
  hub.handle = (name, input) => {
    if (name === "turns.compact.status") return status;
    if (name === "turns.compact") {
      status = { available: false, reason: "runtime-busy" };
      throw Object.assign(new Error("another operation is running"), { code: "runtime-busy" });
    }
    return base(name, input);
  };

  await openUsage(page);
  const button = page.getByTestId("usage-compact-button");
  await button.focus();
  await page.keyboard.press("Enter");
  const error = page.getByTestId("usage-compact-error");
  await expect(error).toBeVisible();
  await expect(error).toContainText("operation");
  await expect(button).toHaveCount(0);
  await expectStableFocusInHost(page);
  expect(await page.evaluate(() => document.activeElement === document.body)).toBe(false);

  if (isMobile()) {
    await page.keyboard.press("Tab");
    await expect.poll(() => page.evaluate(() =>
      Boolean(document.activeElement?.closest('[data-test="usage-sheet"]')))).toBe(true);
    expect(await page.evaluate(() => document.activeElement === document.body)).toBe(false);
  } else {
    await page.keyboard.press("Tab");
    await expect(page.getByTestId("usage-compact-error")).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(usageHost(page)).toHaveCount(0);
    expect(await page.evaluate(() => document.activeElement?.closest(".usage-popover") === null)).toBe(true);
    expect(await page.evaluate(() => document.activeElement !== document.body)).toBe(true);
  }
});

test("clears stale cold and pending errors when status becomes available or changes reason", async ({ page, hub }) => {
  await boot(page);
  await openThread(page);
  emitUsage(hub);

  const base = hub.handle;
  let status: { available: boolean; reason?: string } = { available: true };
  hub.handle = (name, input) => {
    if (name === "turns.compact.status") return status;
    if (name === "turns.compact") {
      status = { available: false, reason: "no-warm-session" };
      throw Object.assign(new Error("folded cold reason"), { code: "compact-unsupported" });
    }
    return base(name, input);
  };

  await openUsage(page);
  await page.getByTestId("usage-compact-button").click();
  await expect(page.getByTestId("usage-compact-error")).toContainText("running session");

  status = { available: false, reason: "pending-switch" };
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(page.getByTestId("usage-compact-error")).toHaveCount(0);
  await expect(page.getByTestId("usage-compact-unavailable")).toContainText("pending target switch");

  status = { available: true };
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(page.getByTestId("usage-compact-error")).toHaveCount(0);
  await expect(page.getByTestId("usage-compact-unavailable")).toHaveCount(0);
  await expect(page.getByTestId("usage-compact-button")).toBeVisible();
  await closeUsage(page);
});

test("revalidates cross-client compaction busy state on snapshotOnly usage and window focus", async ({ page, hub }) => {
  let busy = true;
  let statusCalls = 0;
  const base = hub.handle;
  hub.handle = (name, input) => {
    if (name === "turns.compact.status") {
      statusCalls += 1;
      return busy ? { available: false, reason: "runtime-busy" } : { available: true };
    }
    return base(name, input);
  };

  await boot(page);
  await openThread(page);
  emitUsage(hub);
  await openUsage(page);
  await expect(page.getByTestId("usage-compact-unavailable")).toContainText("busy");
  await expect(page.getByTestId("usage-compact-unavailable")).toContainText("operation");
  expect(statusCalls).toBe(1);

  busy = false;
  hub.emitThread("t1", "trace", {
    snapshotOnly: true,
    stream: {
      type: "prompt.usage",
      used: 42_000,
      size: 100_000,
      breakdown: { inputTokens: 30_000, outputTokens: 12_000, totalTokens: 42_000 },
    },
  });
  await expect.poll(() => statusCalls).toBe(2);
  await expect(page.getByTestId("usage-compact-button")).toBeVisible();
  await expect(page.getByTestId("usage-compact-unavailable")).toHaveCount(0);
  await expect(page.getByTestId("usage-percent")).toHaveText("42%");

  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect.poll(() => statusCalls).toBe(3);
  await page.waitForTimeout(300);
  expect(statusCalls).toBe(3);
  await closeUsage(page);
});

test("keeps a focused button mounted through background status checks and moves it to the stable region when removed", async ({ page, hub }) => {
  let statusCalls = 0;
  let deferNext = false;
  let deferredResolve: ((value: unknown) => void) | null = null;
  const base = hub.handle;
  hub.handle = (name, input) => {
    if (name === "turns.compact.status") {
      statusCalls += 1;
      if (deferNext) {
        deferNext = false;
        return new Promise((resolve) => {
          deferredResolve = resolve;
        });
      }
      return { available: true };
    }
    return base(name, input);
  };

  await boot(page);
  await openThread(page);
  emitUsage(hub);
  await openUsage(page);
  const button = page.getByTestId("usage-compact-button");
  await page.keyboard.press("Tab");
  await expect(button).toBeFocused();

  deferNext = true;
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect.poll(() => statusCalls).toBe(2);
  await expect.poll(() => deferredResolve !== null).toBe(true);
  await expect(button).toBeVisible();
  expect(await page.evaluate(() => document.activeElement?.getAttribute("data-test"))).toBe("usage-compact-button");
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect.poll(() => statusCalls).toBe(2);
  deferredResolve!({ available: true });
  await expect.poll(() => page.evaluate(() => document.activeElement?.getAttribute("data-test"))).toBe("usage-compact-button");
  await expect(button).toBeVisible();

  deferNext = true;
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect.poll(() => statusCalls).toBe(3);
  await expect.poll(() => deferredResolve !== null).toBe(true);
  await expect(button).toBeVisible();
  expect(await page.evaluate(() => document.activeElement?.getAttribute("data-test"))).toBe("usage-compact-button");
  deferredResolve!({ available: false, reason: "runtime-busy" });
  await expect(button).toHaveCount(0);
  await expect(page.getByTestId("usage-compact-unavailable")).toContainText("busy");
  await expectStableFocusInHost(page);
  expect(await page.evaluate(() => document.activeElement === document.body)).toBe(false);

  if (isMobile()) {
    await page.keyboard.press("Tab");
    await expect.poll(() => page.evaluate(() =>
      Boolean(document.activeElement?.closest('[data-test="usage-sheet"]')))).toBe(true);
    expect(await page.evaluate(() => document.activeElement === document.body)).toBe(false);
    await closeUsage(page);
  } else {
    await page.keyboard.press("Tab");
    await expect(usageHost(page)).toHaveCount(0);
    expect(await page.evaluate(() => document.activeElement?.closest(".usage-popover") === null)).toBe(true);
    expect(await page.evaluate(() => document.activeElement !== document.body)).toBe(true);
  }
});

test("moves focus off a removed error alert to the stable action region", async ({ page, hub }) => {
  let status: { available: boolean; reason?: string } = { available: true };
  let mode: "no-code" | "busy" = "no-code";
  const base = hub.handle;
  hub.handle = (name, input) => {
    if (name === "turns.compact.status") return status;
    if (name === "turns.compact") {
      if (mode === "busy") {
        throw Object.assign(new Error("busy"), { code: "runtime-busy" });
      }
      throw new Error("legacy failure without a code");
    }
    return base(name, input);
  };

  await boot(page);
  await openThread(page);
  emitUsage(hub);
  await openUsage(page);
  const button = page.getByTestId("usage-compact-button");
  await button.focus();
  await page.keyboard.press("Enter");
  const error = page.getByTestId("usage-compact-error");
  await expect(error).toBeVisible();
  await expect(button).toBeVisible();
  await error.focus();
  await expect(error).toBeFocused();

  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(page.getByTestId("usage-compact-error")).toHaveCount(0);
  await expect(button).toBeVisible();
  await expectStableFocusInHost(page);
  await page.keyboard.press("Tab");
  await expect(button).toBeFocused();
  await expect(usageHost(page)).toBeVisible();

  mode = "busy";
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("usage-compact-error")).toBeVisible();
  await expect(button).toHaveCount(0);
  await expectStableFocusInHost(page);
  await page.getByTestId("usage-compact-error").focus();
  await expect(page.getByTestId("usage-compact-error")).toBeFocused();

  status = { available: false, reason: "pending-switch" };
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(page.getByTestId("usage-compact-error")).toHaveCount(0);
  await expect(page.getByTestId("usage-compact-unavailable")).toContainText("pending target switch");
  await expectStableFocusInHost(page);
  expect(await page.evaluate(() => document.activeElement === document.body)).toBe(false);

  if (isMobile()) {
    await page.keyboard.press("Tab");
    await expect.poll(() => page.evaluate(() =>
      Boolean(document.activeElement?.closest('[data-test="usage-sheet"]')))).toBe(true);
    expect(await page.evaluate(() => document.activeElement === document.body)).toBe(false);
    await closeUsage(page);
  } else {
    await page.keyboard.press("Tab");
    await expect(usageHost(page)).toHaveCount(0);
    expect(await page.evaluate(() => document.activeElement?.closest(".usage-popover") === null)).toBe(true);
    expect(await page.evaluate(() => document.activeElement !== document.body)).toBe(true);
  }
});

test("allows an attached queued message to be edited to exact /compact as an ordinary edit", async ({ page, hub }) => {
  const queuedItem = {
    id: "wi-q1",
    threadId: "t1",
    turnId: "turn-q1",
    kind: "member-turn",
    state: "queued",
    dependsOn: [],
    attempt: 0,
    revision: 1,
  };
  const base = hub.handle;
  hub.handle = (name, input) => {
    if (name === "turns.queue.list") return { items: [queuedItem] };
    if (name === "turns.queue.edit") {
      return {
        ok: true,
        turnId: "turn-q1",
        queueItemId: String((input as { queueItemId?: string }).queueItemId ?? ""),
        text: String((input as { text?: string }).text ?? ""),
        revision: 2,
      };
    }
    return base(name, input);
  };

  await boot(page);
  await openThread(page);
  hub.emitThread("t1", "message", {
    text: "Queued with an attachment",
    role: "user",
    metadata: {
      attachments: [{ id: "att-1", filename: "note.txt", mimeType: "text/plain", size: 4, kind: "file", filePath: "thread/att-1/note.txt" }],
    },
  }, { turnId: "turn-q1" });
  await expect(page.getByTestId("queue-item-wi-q1")).toBeVisible();

  const composer = page.getByTestId("thread-composer-text");
  await composer.click();
  await composer.fill("Unsent draft");
  await page.getByTestId("queue-item-wi-q1").getByTestId("queue-edit").click();
  await expect(composer).toHaveValue("Queued with an attachment");
  await composer.fill("/compact");
  await page.getByTestId("thread-composer-send").click();

  await expect(page.getByTestId("composer-queue-edit-banner")).toHaveCount(0);
  await expect(composer).toHaveValue("Unsent draft");
  const edits = callsNamed(hub, "turns.queue.edit");
  expect(edits).toHaveLength(1);
  expect(edits[0]?.input).toMatchObject({
    instanceId: "local",
    threadId: "t1",
    queueItemId: "wi-q1",
    text: "/compact",
  });
  expect(edits[0]?.input).not.toHaveProperty("hasAttachments");
  expect(callsNamed(hub, "turns.compact")).toHaveLength(0);
  expect(callsNamed(hub, "turns.send")).toHaveLength(0);
});

test("an exact attachment-less /compact in the composer uses turns.compact and never sends an ordinary prompt", async ({ page, hub }) => {
  await boot(page);
  await openThread(page);
  emitUsage(hub);

  const base = hub.handle;
  let releaseCompact: (() => void) | null = null;
  let compactStarts = 0;
  hub.handle = (name, input) => {
    if (name === "turns.compact") {
      compactStarts += 1;
      return new Promise((resolve) => {
        releaseCompact = () => resolve({ compacted: true });
      });
    }
    return base(name, input);
  };

  const composer = page.getByTestId("thread-composer-text");
  await composer.click();
  await composer.fill("/compact");
  await page.getByTestId("thread-composer-send").click();
  await expect.poll(() => compactStarts).toBe(1);
  await expect(page.getByTestId("thread-compact-status")).toContainText("Compacting");
  expect(callsNamed(hub, "turns.compact")[0]?.input).toEqual({ instanceId: "local", threadId: "t1" });
  expect(callsNamed(hub, "plugin.commands.exec")).toHaveLength(0);
  expect(callsNamed(hub, "turns.send")).toHaveLength(0);

  await expect.poll(() => releaseCompact !== null).toBe(true);
  releaseCompact!();
  await expect(page.getByTestId("thread-compact-success")).toHaveText("Context compacted.");
  expect(callsNamed(hub, "turns.compact")).toHaveLength(1);
  expect(callsNamed(hub, "turns.send")).toHaveLength(0);
  expect(callsNamed(hub, "plugin.commands.exec")).toHaveLength(0);
  await expect(page.getByTestId("thread-timeline").getByText("/compact", { exact: true })).toHaveCount(0);
});
