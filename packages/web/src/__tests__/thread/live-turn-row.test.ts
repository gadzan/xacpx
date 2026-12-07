import { afterEach, describe, expect, it, vi } from "vitest";
import { mount, type VueWrapper } from "@vue/test-utils";
import { nextTick } from "vue";
import LiveTurnRow from "../../components/LiveTurnRow.vue";

const wrappers: VueWrapper[] = [];
afterEach(() => {
  for (const wrapper of wrappers.splice(0)) wrapper.unmount();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("LiveTurnRow", () => {
  it("shows only the status label when no real start time exists", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-04T00:02:05.000Z"));
    const interval = vi.spyOn(window, "setInterval");
    const wrapper = mount(LiveTurnRow, { props: { label: "Running" } });
    wrappers.push(wrapper);

    expect(wrapper.get('[data-test="live-turn-row"]').text()).toBe("Running");
    expect(interval).not.toHaveBeenCalled();
  });

  it("shows the label instead of resetting for a future start time", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-04T00:02:05.000Z"));
    const interval = vi.spyOn(window, "setInterval");
    const wrapper = mount(LiveTurnRow, {
      props: { label: "Running", startedAt: "2026-12-04T00:03:00.000Z" },
    });
    wrappers.push(wrapper);

    expect(wrapper.get('[data-test="live-turn-row"]').text()).toBe("Running");
    expect(interval).not.toHaveBeenCalled();
  });

  it("ticks real elapsed time and clears the timer on unmount", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-04T00:00:10.000Z"));
    const clear = vi.spyOn(window, "clearInterval");
    const wrapper = mount(LiveTurnRow, {
      props: { label: "Running", startedAt: "2026-12-04T00:00:05.000Z" },
    });
    wrappers.push(wrapper);
    expect(wrapper.get('[data-test="live-turn-row"]').text()).toBe("5s");

    vi.advanceTimersByTime(6_000);
    await nextTick();
    expect(wrapper.get('[data-test="live-turn-row"]').text()).toBe("11s");

    wrapper.unmount();
    wrappers.splice(wrappers.indexOf(wrapper), 1);
    expect(clear).toHaveBeenCalled();
  });
});
