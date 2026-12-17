import { mount } from "@vue/test-utils";
import { nextTick } from "vue";
import { afterEach, describe, expect, it, vi } from "vitest";
import UsagePopover from "../../components/UsagePopover.vue";
import UsageBody from "../../components/UsageBody.vue";
import AgentSwitchDivider from "../../components/AgentSwitchDivider.vue";
import SessionModelBanner from "../../components/SessionModelBanner.vue";
import { navigateBack, pushModal } from "../../lib/mobile-back";

const usage = { contextTokens: 90_000, contextWindow: 100_000, percent: 90 };
const pressEscape = () => window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", cancelable: true }));

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("Usage popover", () => {
  it("gives Escape to the topmost layer and leaves lower popovers open", () => {
    const lower = mount(UsagePopover, { props: { usage } });
    const upper = mount(UsagePopover, { props: { usage } });
    const releaseModal = pushModal({ id: "other-modal", close: vi.fn() });
    try {
      pressEscape();
      expect(upper.emitted("dismiss")).toBeUndefined();
      expect(lower.emitted("dismiss")).toBeUndefined();
      releaseModal();
      pressEscape();
      expect(upper.emitted("dismiss")).toHaveLength(1);
      expect(lower.emitted("dismiss")).toBeUndefined();
    } finally {
      releaseModal();
      upper.unmount();
      lower.unmount();
    }
  });

  it("dismisses on outside pointerdown and Escape/navigateBack when an earlier layer like Files is open", () => {
    vi.useFakeTimers();
    const closeFiles = vi.fn();
    const releaseFiles = pushModal({ id: "files-panel", close: closeFiles });
    const wrapper = mount(UsagePopover, { props: { usage } });
    let releaseNested: (() => void) | undefined;
    try {
      vi.advanceTimersByTime(1);
      // Outside pointerdown dismisses the popover above the Files panel.
      document.body.dispatchEvent(new Event("pointerdown", { bubbles: true }));
      expect(wrapper.emitted("dismiss")).toHaveLength(1);
      expect(closeFiles).not.toHaveBeenCalled();

      // Shell-level Escape (navigateBack) closes the popover, leaving Files open.
      navigateBack();
      expect(wrapper.emitted("dismiss")).toHaveLength(2);
      expect(closeFiles).not.toHaveBeenCalled();

      // Direct Escape also dismisses the topmost popover without touching Files.
      pressEscape();
      expect(wrapper.emitted("dismiss")).toHaveLength(3);
      expect(closeFiles).not.toHaveBeenCalled();

      // A modal opened above the popover still blocks outside click and Escape.
      const closeNested = vi.fn();
      releaseNested = pushModal({ id: "nested-dialog", close: closeNested });
      document.body.dispatchEvent(new Event("pointerdown", { bubbles: true }));
      pressEscape();
      expect(wrapper.emitted("dismiss")).toHaveLength(3);
      expect(closeFiles).not.toHaveBeenCalled();
    } finally {
      releaseNested?.();
      wrapper.unmount();
      releaseFiles();
    }
  });

  it("rereads the live trigger on scroll, clamps to the viewport and stops on unmount", async () => {
    vi.useFakeTimers({ toFake: ["requestAnimationFrame", "cancelAnimationFrame"] });
    const trigger = document.createElement("button");
    const scrollHost = document.createElement("div");
    scrollHost.append(trigger);
    document.body.append(scrollHost);
    let top = 500;
    const rect = vi.spyOn(trigger, "getBoundingClientRect").mockImplementation(
      () => new DOMRect(window.innerWidth - 30, top, 30, 30),
    );
    const wrapper = mount(UsagePopover, { props: { usage, trigger } });
    const card = document.querySelector<HTMLElement>(".usage-popover")!;
    Object.defineProperties(card, { offsetWidth: { value: 352 }, offsetHeight: { value: 160 } });
    try {
      await nextTick();
      vi.advanceTimersToNextFrame();
      await nextTick();
      expect(card.style.left).toBe(`${window.innerWidth - 352 - 12}px`);
      expect(card.style.top).toBe("536px");
      top = 100;
      scrollHost.dispatchEvent(new Event("scroll"));
      vi.advanceTimersToNextFrame();
      await nextTick();
      expect(card.style.top).toBe("136px");
      const count = rect.mock.calls.length;
      scrollHost.dispatchEvent(new Event("scroll"));
      wrapper.unmount();
      window.dispatchEvent(new Event("resize"));
      vi.advanceTimersToNextFrame();
      expect(rect).toHaveBeenCalledTimes(count);
    } finally {
      if (card.isConnected) wrapper.unmount();
      scrollHost.remove();
    }
  });

  it("delegates mobile Escape to the sheet once", async () => {
    const originalWidth = window.innerWidth;
    window.innerWidth = 390;
    const wrapper = mount(UsagePopover, { props: { usage }, attachTo: document.body });
    try {
      await nextTick();
      document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", cancelable: true, bubbles: true }));
      expect(wrapper.emitted("dismiss")).toHaveLength(1);
    } finally {
      wrapper.unmount();
      window.innerWidth = originalWidth;
    }
  });
});

describe("Usage and switch indicators", () => {
  it.each([
    [74, "normal", "74%"],
    [75, "warning", "75% · High usage"],
    [90, "danger", "90% · Near limit"],
    [105, "danger", "105% · Near limit"],
  ])("renders usage %i with its matching label and bounded meter", (percent, tone, label) => {
    const wrapper = mount(UsageBody, { props: { usage: { ...usage, percent } } });
    const meter = wrapper.get('[data-test="usage-meter"]');
    expect(meter.attributes("aria-valuenow")).toBe(String(Math.min(100, percent)));
    expect(meter.attributes("aria-valuetext")).toBe(label);
    expect(wrapper.get(".usage-summary").attributes("data-tone")).toBe(tone);
    expect(wrapper.get('[data-test="usage-context"]').text()).toBe("90,000 / 100,000");
    expect(wrapper.find('[data-plugin-slot="thread.usage"]').exists()).toBe(true);
    wrapper.unmount();
  });

  it("shows real usage totals, the honest action boundary and the reported breakdown", () => {
    const wrapper = mount(UsageBody, {
      props: {
        usage: {
          contextTokens: 58_000,
          contextWindow: 128_000,
          percent: 45.3,
          inputTokens: 32_000,
          outputTokens: 26_000,
          totalTokens: 58_000,
        },
      },
    });
    expect(wrapper.get('[data-test="usage-context-hint"]').text()).toContain("working memory");
    expect(wrapper.get('[data-test="usage-percent"]').text()).toBe("45.3%");
    expect(wrapper.get('[data-test="usage-status"]').text()).toBe("Healthy");
    expect(wrapper.get('[data-test="usage-status-detail"]').text()).toContain("plenty of room");
    expect(wrapper.get('[data-test="usage-used"]').text()).toBe("58,000");
    expect(wrapper.get('[data-test="usage-total"]').text()).toBe("128,000");
    expect(wrapper.get('[data-test="usage-remaining"]').text()).toBe("70,000");
    expect(wrapper.get('[data-test="usage-inputTokens"]').text()).toBe("32,000");
    expect(wrapper.get('[data-test="usage-outputTokens"]').text()).toBe("26,000");
    expect(wrapper.find('[data-test="usage-breakdown-note"]').exists()).toBe(false);

    expect(wrapper.findAll('[data-test="usage-actions"] button')).toHaveLength(0);
    expect(wrapper.findAll('[data-test="usage-actions"] [disabled]')).toHaveLength(0);
    expect(wrapper.get('[data-test="usage-compact-unavailable"]').text()).toContain("compaction");
    expect(wrapper.get('[data-test="usage-window-unavailable"]').text()).toContain("context-window");
    wrapper.unmount();
  });

  it("expresses an over-limit event consistently in the headline, status, readout and overage", () => {
    const wrapper = mount(UsageBody, {
      props: {
        usage: {
          contextTokens: 105_000,
          contextWindow: 100_000,
          percent: 100,
          inputTokens: 100_000,
          outputTokens: 5_000,
          totalTokens: 105_000,
        },
      },
    });
    expect(wrapper.get('[data-test="usage-percent"]').text()).toBe("105%");
    expect(wrapper.get('[data-test="usage-status"]').text()).toBe("Over limit");
    expect(wrapper.get('[data-test="usage-status-detail"]').text()).toContain("exceeded the context window limit");
    expect(wrapper.get('[data-test="usage-remaining-label"]').text()).toBe("Over");
    expect(wrapper.get('[data-test="usage-remaining"]').text()).toBe("5,000");
    expect(wrapper.get('[data-test="usage-remaining"]').attributes("data-over")).toBe("true");
    const meter = wrapper.get('[data-test="usage-meter"]');
    expect(meter.attributes("aria-valuenow")).toBe("100");
    expect(meter.attributes("aria-valuetext")).toBe("105% · Over limit");
    expect(wrapper.get(".usage-popover-meter-fill").attributes("style")).toContain("scaleX(1)");
    wrapper.unmount();
  });

  it("states when the breakdown is missing or only partially reported", () => {
    const missing = mount(UsageBody, {
      props: { usage: { contextTokens: 90_000, contextWindow: 100_000, percent: 90 } },
    });
    expect(missing.get('[data-test="usage-status"]').text()).toBe("Near limit");
    expect(missing.get('[data-test="usage-status-detail"]').text()).toContain("close to the context window limit");
    expect(missing.get('[data-test="usage-remaining"]').text()).toBe("10,000");
    expect(missing.get('[data-test="usage-breakdown-note"]').text()).toContain("No token breakdown");
    missing.unmount();

    const totalOnly = mount(UsageBody, {
      props: {
        usage: {
          contextTokens: 58_000,
          contextWindow: 128_000,
          percent: 45.3,
          totalTokens: 58_000,
        },
      },
    });
    expect(totalOnly.get('[data-test="usage-totalTokens"]').text()).toBe("58,000");
    expect(totalOnly.get('[data-test="usage-breakdown-note"]').text()).toContain("Only part");
    totalOnly.unmount();

    const partial = mount(UsageBody, {
      props: {
        usage: {
          contextTokens: 58_000,
          contextWindow: 128_000,
          percent: 45.3,
          inputTokens: 32_000,
          totalTokens: 58_000,
        },
      },
    });
    expect(partial.get('[data-test="usage-breakdown-note"]').text()).toContain("Only part");
    partial.unmount();
  });

  it("closes the desktop non-modal popover when Tab moves focus outside it", async () => {
    const trigger = document.createElement("button");
    const outside = document.createElement("button");
    document.body.append(trigger, outside);
    trigger.focus();
    const wrapper = mount(UsagePopover, { props: { usage, trigger }, attachTo: document.body });
    await nextTick();
    await nextTick();
    expect(document.activeElement).toBe(document.querySelector(".usage-popover"));
    outside.focus();
    await nextTick();
    expect(wrapper.emitted("dismiss")).toHaveLength(1);
    expect(document.activeElement).toBe(outside);
    wrapper.unmount();
    trigger.remove();
    outside.remove();
  });

  it("uses the sheet initial-focus hook so keyboard scrolling starts inside the mobile modal", async () => {
    const originalWidth = window.innerWidth;
    window.innerWidth = 390;
    const trigger = document.createElement("button");
    document.body.append(trigger);
    trigger.focus();
    const wrapper = mount(UsagePopover, { props: { usage, trigger }, attachTo: document.body });
    try {
      await nextTick();
      await nextTick();
      const initial = document.querySelector<HTMLElement>("[data-sheet-initial-focus]");
      expect(initial).not.toBeNull();
      expect(document.activeElement).toBe(initial);
    } finally {
      wrapper.unmount();
      window.innerWidth = originalWidth;
      trigger.remove();
      document.body.replaceChildren();
    }
  });

  it("returns focus to the trigger when dismissed from the card", async () => {
    const trigger = document.createElement("button");
    document.body.append(trigger);
    trigger.focus();
    const wrapper = mount(UsagePopover, { props: { usage, trigger }, attachTo: document.body });
    await nextTick();
    await nextTick();
    const card = document.querySelector<HTMLElement>(".usage-popover")!;
    expect(document.activeElement).toBe(card);
    await new Promise((resolve) => setTimeout(resolve, 0));
    document.body.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    expect(wrapper.emitted("dismiss")).toHaveLength(1);
    wrapper.unmount();
    expect(document.activeElement).toBe(trigger);
    trigger.remove();
  });

  it("suppresses repeat cancellation taps and re-enables retry, honoring the parent busy flag", async () => {
    vi.useFakeTimers();
    const target = { agent: "codex", model: "model-with-a-long-name".repeat(15), executionInstanceId: "remote" };
    const wrapper = mount(AgentSwitchDivider, {
      props: {
        to: target,
        ownerInstanceId: "local",
        instanceName: () => "Build machine",
        compact: true,
        pending: { revision: 123, running: false },
      },
    });
    try {
      expect(wrapper.get('[data-test="pending-switch"]').text()).toContain("Build machine");
      const button = wrapper.get<HTMLButtonElement>('[data-test="cancel-pending-switch"]');
      button.element.click();
      button.element.click();
      await nextTick();
      expect(button.element.disabled).toBe(true);
      expect(wrapper.emitted("cancel")).toEqual([[123]]);
      await wrapper.setProps({ pending: { revision: 123, busy: true, running: false } });
      vi.advanceTimersByTime(900);
      await nextTick();
      expect(button.element.disabled).toBe(true);
      await wrapper.setProps({ pending: { revision: 123, busy: false, running: false } });
      await button.trigger("click");
      expect(wrapper.emitted("cancel")).toEqual([[123], [123]]);
    } finally {
      wrapper.unmount();
    }
  });

  it("keeps complete model, driver and machine names available when labels truncate", () => {
    const model = "long-model".repeat(30);
    const driver = "long-driver".repeat(30);
    const machine = "long-machine".repeat(30);
    const wrapper = mount(SessionModelBanner, { props: { agent: "codex", driver, model, instanceName: machine } });
    for (const [key, value] of Object.entries({ model, driver, machine })) {
      const label = wrapper.get(`[data-test="session-model-${key}"]`);
      expect(label.attributes("title")).toBe(value);
      expect(label.text()).toBe(value);
    }
    wrapper.unmount();
  });
});
