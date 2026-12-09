import { flushPromises, mount } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import ImageLightbox from "../components/ImageLightbox.vue";
import { closeLightbox, openLightbox, stepLightbox, useImageLightbox } from "../lib/use-image-lightbox";

const mocks = vi.hoisted(() => ({ navigateBack: vi.fn() }));
vi.mock("../lib/mobile-back", () => ({
  navigateBack: mocks.navigateBack,
  pushModal: () => () => {},
  lockBodyScroll: () => {},
  unlockBodyScroll: () => {},
}));

const images = [
  { src: "https://example.com/one.png", alt: "First photo" },
  { src: "https://example.com/two.png", alt: "Second photo" },
];

function renderLightbox(initialImages = images) {
  closeLightbox();
  const wrapper = mount(ImageLightbox, { attachTo: document.body });
  openLightbox(initialImages, 0);
  return wrapper;
}

function testId(id: string): HTMLElement | null {
  return document.body.querySelector(`[data-test="${id}"]`);
}

async function settle(): Promise<void> {
  await flushPromises();
  await new Promise((resolve) => setTimeout(resolve, 0));
}

function setMobile(value: boolean): void {
  Object.defineProperty(window, "innerWidth", { value: value ? 390 : 1200, configurable: true });
  window.dispatchEvent(new Event("resize"));
}

beforeEach(() => {
  setMobile(false);
  mocks.navigateBack.mockReset();
  closeLightbox();
  document.body.innerHTML = "";
});

afterEach(() => {
  closeLightbox();
  vi.useRealTimers();
});

describe("ImageLightbox", () => {
  it("preserves the public API, original source, title, counter, stepping, reset and dismissal contracts", async () => {
    renderLightbox();
    await settle();
    testId("lightbox-image")!.dispatchEvent(new Event("load"));
    await settle();

    expect(testId("image-lightbox")).not.toBeNull();
    expect(testId("lightbox-image")?.getAttribute("src")).toBe(images[0]!.src);
    expect(testId("image-lightbox")?.textContent).toContain("First photo");
    expect(testId("lightbox-counter")?.textContent).toBe("1 / 2");
    expect(testId("lightbox-download")?.getAttribute("href")).toBe(images[0]!.src);
    expect(testId("lightbox-download")?.getAttribute("download")).toBe("one.png");

    (testId("lightbox-next") as HTMLButtonElement).click();
    await settle();
    expect(testId("lightbox-image")?.getAttribute("src")).toBe(images[1]!.src);
    testId("lightbox-image")!.dispatchEvent(new Event("load"));
    await flushPromises();
    expect(testId("image-lightbox")?.textContent).toContain("Second photo");
    expect(testId("lightbox-counter")?.textContent).toBe("2 / 2");
    expect((testId("lightbox-next") as HTMLButtonElement).disabled).toBe(true);

    stepLightbox(-1);
    await settle();
    expect(testId("lightbox-image")?.getAttribute("src")).toBe(images[0]!.src);
    expect(useImageLightbox().current.value?.src).toBe(images[0]!.src);

    closeLightbox();
    await settle();
    expect(testId("lightbox-image")).toBeNull();
    expect(useImageLightbox().state.value).toBeNull();
  });

  it("supports keyboard zoom, fit / original, reset, arrows, dismissal and reduced-motion-neutral state changes", async () => {
    renderLightbox();
    await settle();
    const image = testId("lightbox-image")!;
    image.dispatchEvent(new Event("load"));
    await flushPromises();
    const dialog = testId("image-lightbox")!;
    async function key(keyName: string): Promise<void> {
      dialog.dispatchEvent(new KeyboardEvent("keydown", { key: keyName, bubbles: true, cancelable: true }));
      await flushPromises();
    }

    await key("+");
    expect(image.style.transform).toContain("scale(1.2)");
    expect(testId("lightbox-zoom-value")?.textContent).toContain("120%");
    expect((testId("lightbox-zoom-out") as HTMLButtonElement).disabled).toBe(false);
    await key("-");
    expect(testId("lightbox-zoom-value")?.textContent).toContain("100%");
    await key("+");
    await key("0");
    expect(testId("lightbox-zoom-value")?.textContent).toContain("100%");
    expect(image.style.transform).toContain("scale(1)");

    // Model a 1000px original displayed at 500px; original scale is 2x.
    Object.defineProperty(image, "naturalWidth", { value: 1000, configurable: true });
    Object.defineProperty(image, "clientWidth", { value: 500, configurable: true });
    image.dispatchEvent(new Event("load"));
    await flushPromises();
    (testId("lightbox-fit") as HTMLButtonElement).click();
    await flushPromises();
    expect(testId("lightbox-zoom-value")?.textContent).toContain("200%");
    expect(testId("lightbox-fit")?.getAttribute("aria-label")).toBe("Fit to window");
    (testId("lightbox-fit") as HTMLButtonElement).click();
    await flushPromises();
    expect(testId("lightbox-zoom-value")?.textContent).toContain("100%");

    await key("ArrowRight");
    expect(testId("lightbox-image")?.getAttribute("src")).toBe(images[1]!.src);
    await key("ArrowLeft");
    expect(testId("lightbox-image")?.getAttribute("src")).toBe(images[0]!.src);

    (testId("lightbox-close") as HTMLButtonElement).click();
    expect(mocks.navigateBack).toHaveBeenCalledTimes(1);
  });

  it("shows a recoverable failure and remounts the original for retry; failed actions are not exposed", async () => {
    renderLightbox();
    await settle();
    const image = testId("lightbox-image")!;
    image.dispatchEvent(new Event("error"));
    await flushPromises();

    expect(testId("lightbox-image")).toBeNull();
    expect(testId("lightbox-error")?.textContent).toContain("Image could not be loaded");
    expect(testId("lightbox-download")).toBeNull();
    expect(testId("lightbox-zoom-in")).toBeNull();

    (testId("lightbox-retry") as HTMLButtonElement).click();
    await flushPromises();
    expect(testId("lightbox-error")).toBeNull();
    expect(testId("lightbox-loading")).not.toBeNull();
    expect(testId("lightbox-image")?.getAttribute("src")).toBe(images[0]!.src);
    testId("lightbox-image")!.dispatchEvent(new Event("load"));
    await flushPromises();
    expect(testId("lightbox-loading")).toBeNull();
  });

  it("consumes Ctrl/Cmd +/-/0 and Ctrl+wheel across image and chrome instead of leaking browser zoom", async () => {
    renderLightbox();
    await settle();
    const image = testId("lightbox-image")!;
    image.dispatchEvent(new Event("load"));
    await flushPromises();
    const dialog = testId("image-lightbox")!;

    const ctrlPlus = new KeyboardEvent("keydown", { key: "+", ctrlKey: true, bubbles: true, cancelable: true });
    dialog.dispatchEvent(ctrlPlus);
    await flushPromises();
    expect(ctrlPlus.defaultPrevented).toBe(true);
    expect(testId("lightbox-zoom-value")?.textContent).toContain("120%");

    const metaMinus = new KeyboardEvent("keydown", { key: "-", metaKey: true, bubbles: true, cancelable: true });
    dialog.dispatchEvent(metaMinus);
    await flushPromises();
    expect(metaMinus.defaultPrevented).toBe(true);
    expect(testId("lightbox-zoom-value")?.textContent).toContain("100%");

    const ctrlWheelOnHeader = new WheelEvent("wheel", {
      deltaY: -40,
      ctrlKey: true,
      clientX: 400,
      clientY: 300,
      bubbles: true,
      cancelable: true,
    });
    testId("lightbox-header")!.dispatchEvent(ctrlWheelOnHeader);
    await flushPromises();
    expect(ctrlWheelOnHeader.defaultPrevented).toBe(true);
    expect(image.style.transform).not.toContain("scale(1)");

    const ctrlZero = new KeyboardEvent("keydown", { key: "0", ctrlKey: true, bubbles: true, cancelable: true });
    dialog.dispatchEvent(ctrlZero);
    await flushPromises();
    expect(ctrlZero.defaultPrevented).toBe(true);
    expect(testId("lightbox-zoom-value")?.textContent).toContain("100%");

    const ctrlArrow = new KeyboardEvent("keydown", { key: "ArrowRight", ctrlKey: true, bubbles: true, cancelable: true });
    dialog.dispatchEvent(ctrlArrow);
    await flushPromises();
    expect(ctrlArrow.defaultPrevented).toBe(false);
    expect(testId("lightbox-image")?.getAttribute("src")).toBe(images[0]!.src);
  });

  it("clears loading state immediately when a cached image is already complete", async () => {
    const completeDesc = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, "complete");
    const naturalWidthDesc = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, "naturalWidth");
    Object.defineProperty(HTMLImageElement.prototype, "complete", { get: () => true, configurable: true });
    Object.defineProperty(HTMLImageElement.prototype, "naturalWidth", { get: () => 800, configurable: true });
    try {
      renderLightbox();
      await settle();
      expect(testId("lightbox-loading")).toBeNull();
      stepLightbox(1);
      await settle();
      expect(testId("lightbox-loading")).toBeNull();
    } finally {
      if (completeDesc) Object.defineProperty(HTMLImageElement.prototype, "complete", completeDesc);
      if (naturalWidthDesc) Object.defineProperty(HTMLImageElement.prototype, "naturalWidth", naturalWidthDesc);
    }
  });
});

describe("ImageLightbox mobile gestures", () => {
  beforeEach(() => {
    setMobile(true);
    vi.useFakeTimers();
  });

  it("single tap toggles chrome", async () => {
    renderLightbox();
    await flushPromises();
    const image = testId("lightbox-image")!;
    expect(testId("image-lightbox")?.classList.contains("is-mobile")).toBe(true);
    expect(testId("lightbox-header")).not.toBeNull();
    await vi.advanceTimersByTimeAsync(1);
    await tap(image, 1, 100, 100);
    await vi.advanceTimersByTimeAsync(320);
    expect(testId("lightbox-header")).toBeNull();
  });

  it("double tap switches fit / 2.5x", async () => {
    renderLightbox();
    await flushPromises();
    const image = testId("lightbox-image")!;
    await vi.advanceTimersByTimeAsync(1);
    await tap(image, 1, 100, 100);
    await vi.advanceTimersByTimeAsync(30);
    await tap(image, 2, 100, 100);
    expect(testId("lightbox-image")?.style.transform).toContain("scale(2.5)");
    await vi.advanceTimersByTimeAsync(320);
    await tap(image, 3, 100, 100);
    await vi.advanceTimersByTimeAsync(30);
    await tap(image, 4, 100, 100);
    expect(testId("lightbox-image")?.style.transform).toContain("scale(1)");
  });

  it("horizontal swipe changes images only at fit; panning replaces paging above fit", async () => {
    renderLightbox();
    await flushPromises();
    await drag(testId("lightbox-image")!, 1, 150, 100, 60, 105);
    expect(testId("lightbox-image")?.getAttribute("src")).toBe(images[1]!.src);
    await drag(testId("lightbox-image")!, 2, 150, 100, 60, 105); // no next, no harm
    expect(testId("lightbox-image")?.getAttribute("src")).toBe(images[1]!.src);

    testId("image-lightbox")!.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true }));
    await flushPromises();
    testId("image-lightbox")!.dispatchEvent(new KeyboardEvent("keydown", { key: "+", bubbles: true }));
    await flushPromises();
    const before = testId("lightbox-image")?.getAttribute("src");
    const beforeTransform = testId("lightbox-image")?.style.transform;
    await drag(testId("lightbox-image")!, 3, 150, 100, 60, 105);
    expect(testId("lightbox-image")?.getAttribute("src")).toBe(before);
    expect(testId("lightbox-image")?.style.transform).not.toBe(beforeTransform);
  });

  it("pinch zoom uses two contacts, clamps, resets pan on return to fit, and remains interruptible", async () => {
    renderLightbox();
    await flushPromises();
    const image = testId("lightbox-image")!;
    await pointer(image, "pointerdown", 1, 140, 100);
    await pointer(image, "pointerdown", 2, 180, 100);
    await pointer(image, "pointermove", 1, 110, 100);
    await pointer(image, "pointermove", 2, 210, 100); // distance 40 -> 100, target 2.5x
    expect(testId("lightbox-image")?.style.transform).toContain("scale(2.5)");
    await pointer(image, "pointerup", 1, 110, 100);
    await pointer(image, "pointerup", 2, 210, 100);

    testId("image-lightbox")!.dispatchEvent(new KeyboardEvent("keydown", { key: "0", bubbles: true }));
    await flushPromises();
    expect(testId("lightbox-image")?.style.transform).toContain("scale(1)");
  });
});

const SINGLE_TAP_DELAY_MS = 300;

async function tap(image: HTMLElement, pointerId: number, x: number, y: number): Promise<void> {
  await pointer(image, "pointerdown", pointerId, x, y);
  await pointer(image, "pointerup", pointerId, x, y);
}

async function drag(image: HTMLElement, pointerId: number, fromX: number, fromY: number, toX: number, toY: number) {
  await pointer(image, "pointerdown", pointerId, fromX, fromY);
  await pointer(image, "pointermove", pointerId, toX, toY);
  await pointer(image, "pointerup", pointerId, toX, toY);
}

async function pointer(
  image: HTMLElement,
  type: string,
  pointerId: number,
  clientX: number,
  clientY: number,
): Promise<void> {
  const event = new MouseEvent(type, { clientX, clientY, bubbles: true, cancelable: true });
  Object.defineProperty(event, "pointerId", { value: pointerId });
  Object.defineProperty(event, "pointerType", { value: "touch" });
  image.dispatchEvent(event);
  await flushPromises();
}
