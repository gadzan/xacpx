import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { mount, flushPromises } from "@vue/test-utils";
import { createPinia, setActivePinia } from "pinia";
import { nextTick } from "vue";
import OverflowChipStrip from "../components/OverflowChipStrip.vue";

/** jsdom has no layout engine: scrollWidth/clientWidth are always 0, so overflow
 *  is simulated by redefining the metrics on the element the component measures. */
function setTrackMetrics(
  wrapper: ReturnType<typeof mount>,
  metrics: { scrollWidth: number; clientWidth: number; scrollLeft?: number },
): HTMLElement {
  const track = wrapper.find('[data-test="overflow-track"]').element as HTMLElement;
  Object.defineProperty(track, "scrollWidth", { configurable: true, get: () => metrics.scrollWidth });
  Object.defineProperty(track, "clientWidth", { configurable: true, get: () => metrics.clientWidth });
  let scrollLeft = metrics.scrollLeft ?? 0;
  Object.defineProperty(track, "scrollLeft", {
    configurable: true,
    get: () => scrollLeft,
    set: (v: number) => { scrollLeft = v; },
  });
  return track;
}

/** The popover is teleported to <body>, so it is queried on the document. */
const popover = (): HTMLElement | null => document.querySelector('[data-test="overflow-popover"]');

const CHIPS = ["alpha", "beta", "gamma", "delta", "epsilon"];

function mountStrip() {
  return mount(OverflowChipStrip, {
    attrs: { "data-test": "strip" },
    slots: {
      default: CHIPS.map((c) => `<span data-chip="${c}">${c}</span>`).join(""),
      popover: '<div data-test="popover-body">full details</div>',
    },
  });
}

beforeEach(() => {
  setActivePinia(createPinia());
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("OverflowChipStrip", () => {
  it("renders one fixed-height row that never wraps", () => {
    const wrapper = mountStrip();
    const track = wrapper.find('[data-test="overflow-track"]');
    expect(track.exists()).toBe(true);
    // `flex-nowrap` on the track is what keeps the row at 32px: a wrapping chip
    // strip would push every column to its own height. The extra row height and
    // padding give the chips breathing room without moving the message surface.
    expect(track.classes()).toContain("flex-nowrap");
    const row = wrapper.get('[data-test="strip"]');
    expect(row.classes()).toEqual(expect.arrayContaining(["h-8", "px-3", "gap-2"]));
    for (const chip of CHIPS) expect(wrapper.text()).toContain(chip);
    // No backdrop-filter anywhere in the row: it would become the containing
    // block for the TopicSwitcher / dispatched menu panels inside it.
    expect(wrapper.html()).not.toContain("backdrop-blur");
  });

  it("fades neither side when nothing overflows", async () => {
    const wrapper = mountStrip();
    const track = setTrackMetrics(wrapper, { scrollWidth: 300, clientWidth: 300 });
    await wrapper.find('[data-test="overflow-track"]').trigger("scroll");
    await nextTick();
    expect(wrapper.find('[data-test="overflow-trigger"]').exists()).toBe(false);
    expect(track.style.maskImage).toBe("");
  });

  it("fades only the side that still has content", async () => {
    const wrapper = mountStrip();
    const track = setTrackMetrics(wrapper, { scrollWidth: 600, clientWidth: 200, scrollLeft: 0 });
    await wrapper.find('[data-test="overflow-track"]').trigger("scroll");
    await nextTick();
    // At the start: content hidden on the right only, so only that side fades.
    expect(track.style.maskImage).toContain("linear-gradient");
    expect(track.style.maskImage).toContain("#000 0");
    expect(track.style.maskImage).toContain("calc(100% - 16px)");
    expect(wrapper.find('[data-test="overflow-trigger"]').exists()).toBe(true);

    track.scrollLeft = 200;
    await wrapper.find('[data-test="overflow-track"]').trigger("scroll");
    await nextTick();
    // Mid-track: both sides fade.
    expect(track.style.maskImage).toContain("#000 16px");
    expect(track.style.maskImage).toContain("calc(100% - 16px)");
  });

  it("turns a vertical wheel into horizontal scroll, and yields at the end", async () => {
    const wrapper = mountStrip();
    const track = setTrackMetrics(wrapper, { scrollWidth: 600, clientWidth: 200, scrollLeft: 0 });
    await wrapper.find('[data-test="overflow-track"]').trigger("scroll");
    await nextTick();

    await wrapper.find('[data-test="overflow-track"]').trigger("wheel", { deltaY: 120, deltaX: 0 });
    expect(track.scrollLeft).toBe(120);
    // A trackpad swipe carries its own horizontal delta and is left alone.
    await wrapper.find('[data-test="overflow-track"]').trigger("wheel", { deltaY: 40, deltaX: 200 });
    expect(track.scrollLeft).toBe(120);

    // At the far end the wheel is no longer ours: the page must be able to scroll.
    track.scrollLeft = 400;
    const event = new WheelEvent("wheel", { deltaY: 200, bubbles: true, cancelable: true });
    wrapper.find('[data-test="overflow-track"]').element.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(false);
    expect(track.scrollLeft).toBe(400);
  });

  it("does not pop a full view for a strip that hides nothing", async () => {
    const wrapper = mountStrip();
    setTrackMetrics(wrapper, { scrollWidth: 300, clientWidth: 300 });
    const track = wrapper.find('[data-test="overflow-track"]');
    await track.trigger("scroll");
    await nextTick();
    await track.trigger("mouseenter");
    await vi.advanceTimersByTimeAsync(400);
    await flushPromises();
    expect(popover()).toBeNull();
  });

  it("opens the full-details popover after a hover delay and keeps it open inside", async () => {
    const wrapper = mountStrip();
    setTrackMetrics(wrapper, { scrollWidth: 600, clientWidth: 200 });
    const track = wrapper.find('[data-test="overflow-track"]');
    await track.trigger("scroll");
    await nextTick();

    await track.trigger("mouseenter");
    // Not yet: a pointer crossing the strip must not flash a popover.
    expect(popover()).toBeNull();
    await vi.advanceTimersByTimeAsync(200);
    await flushPromises();
    expect(popover()).not.toBeNull();
    expect(document.querySelector('[data-test="popover-body"]')?.textContent).toBe("full details");

    // Moving into the popover keeps it; leaving both closes after the grace period.
    await track.trigger("mouseleave");
    await vi.advanceTimersByTimeAsync(100);
    expect(popover()).not.toBeNull();
    await vi.advanceTimersByTimeAsync(60);
    expect(popover()).toBeNull();
  });

  it("opens the popover from the overflow trigger and Escape closes it", async () => {
    const wrapper = mountStrip();
    setTrackMetrics(wrapper, { scrollWidth: 600, clientWidth: 200 });
    await wrapper.find('[data-test="overflow-track"]').trigger("scroll");
    await nextTick();
    await wrapper.find('[data-test="overflow-trigger"]').trigger("click");
    await flushPromises();
    expect(popover()).not.toBeNull();
    await wrapper.find('[data-test="overflow-trigger"]').trigger("click");
    await flushPromises();
    expect(popover()).toBeNull();

    await wrapper.find('[data-test="overflow-trigger"]').trigger("click");
    await flushPromises();
    expect(popover()).not.toBeNull();
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await flushPromises();
    expect(popover()).toBeNull();
  });

  it("keeps the popover's own buttons clickable and still mounted after a click", async () => {
    const wrapper = mount(OverflowChipStrip, {
      slots: {
        default: '<span>alpha</span>',
        popover: '<button data-test="popover-action">open files</button>',
      },
    });
    setTrackMetrics(wrapper, { scrollWidth: 600, clientWidth: 200 });
    await wrapper.find('[data-test="overflow-track"]').trigger("scroll");
    await nextTick();
    await wrapper.find('[data-test="overflow-trigger"]').trigger("click");
    await flushPromises();
    const button = document.querySelector('[data-test="popover-action"]') as HTMLElement | null;
    expect(button).not.toBeNull();
    button!.click();
    await flushPromises();
    // The click inside the panel is the panel's own business: it must not dismiss it.
    expect(popover()).not.toBeNull();
  });
});
