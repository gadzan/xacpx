import { describe, expect, it, vi } from "vitest";
import { pwaOptions } from "../pwa-options";
import {
  PWA_UPDATE_READY_EVENT,
  registerPwa,
  type PwaSwRegisterOptions,
} from "../lib/pwa-update";

describe("PWA update policy", () => {
  it("uses prompt mode without silent worker takeover", () => {
    expect(pwaOptions.registerType).toBe("prompt");
    expect(pwaOptions.workbox?.skipWaiting).not.toBe(true);
    expect(pwaOptions.workbox?.clientsClaim).not.toBe(true);
  });

  it("records update readiness without reloading the current page", () => {
    let captured: PwaSwRegisterOptions | undefined;
    const reload = vi.fn();
    const dispatchEvent = vi.fn((_event: Event) => true);
    const target = {
      document: { documentElement: { dataset: {} as Record<string, string | undefined> } },
      dispatchEvent,
      reload,
    };
    const schedule = vi.fn(() => () => {});
    const registration = { update: vi.fn() };

    registerPwa((options) => {
      captured = options;
    }, { target, schedule });

    expect(captured?.immediate).toBe(true);
    captured?.onNeedRefresh();
    expect(target.document.documentElement.dataset.pwaUpdateReady).toBe("true");
    expect(dispatchEvent.mock.calls[0]?.[0].type).toBe(PWA_UPDATE_READY_EVENT);

    captured?.onNeedReload();
    expect(reload).not.toHaveBeenCalled();

    captured?.onRegisteredSW("/sw.js", registration);
    expect(schedule).toHaveBeenCalledWith(registration);
    expect(reload).not.toHaveBeenCalled();
  });
});
