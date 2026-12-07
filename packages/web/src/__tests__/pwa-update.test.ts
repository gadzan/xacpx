import { describe, expect, it, vi } from "vitest";
import { pwaOptions } from "../pwa-options";
import {
  PWA_UPDATE_READY_EVENT,
  applyPwaUpdate,
  pwaUpdateReady,
  registerPwa,
  type PwaSwRegisterOptions,
} from "../lib/pwa-update";

describe("PWA update policy", () => {
  it("uses prompt mode without silent worker takeover", () => {
    expect(pwaOptions.registerType).toBe("prompt");
    expect(pwaOptions.workbox?.skipWaiting).not.toBe(true);
    expect(pwaOptions.workbox?.clientsClaim).not.toBe(true);
  });

  it("records update readiness without reloading the current page", async () => {
    let captured: PwaSwRegisterOptions | undefined;
    const reload = vi.fn();
    const dispatchEvent = vi.fn((_event: Event) => true);
    const target = {
      document: { documentElement: { dataset: {} as Record<string, string | undefined> } },
      location: { reload },
      dispatchEvent,
    };
    const schedule = vi.fn(() => () => {});
    const registration = { update: vi.fn() };
    const updateSW = vi.fn(async (_reloadPage?: boolean) => {});

    registerPwa((options) => {
      captured = options;
      return updateSW;
    }, { target, schedule });

    expect(captured?.immediate).toBe(true);
    expect(pwaUpdateReady.value).toBe(false);
    captured?.onNeedRefresh();
    expect(pwaUpdateReady.value).toBe(true);
    expect(target.document.documentElement.dataset.pwaUpdateReady).toBe("true");
    expect(dispatchEvent.mock.calls[0]?.[0].type).toBe(PWA_UPDATE_READY_EVENT);
    expect(updateSW).not.toHaveBeenCalled();

    captured?.onNeedReload();
    expect(reload).not.toHaveBeenCalled();
    expect(updateSW).not.toHaveBeenCalled();

    await applyPwaUpdate();
    expect(updateSW).toHaveBeenCalledTimes(1);
    expect(updateSW).toHaveBeenCalledWith(true);
    expect(reload).not.toHaveBeenCalled();

    // The generated registrar reports the worker taking control through this
    // callback; only this post-click path is allowed to reload the document.
    captured?.onNeedReload();
    expect(reload).toHaveBeenCalledTimes(1);

    captured?.onRegisteredSW("/sw.js", registration);
    expect(schedule).toHaveBeenCalledWith(registration);
  });
});
