import { flushPromises } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import ImageLightbox from "../../components/ImageLightbox.vue";
import { i18n } from "../../i18n";
import { closeLightbox, openLightbox } from "../../lib/use-image-lightbox";
import { mount } from "@vue/test-utils";

vi.mock("../../lib/mobile-back", () => ({
  navigateBack: vi.fn(),
  pushModal: () => () => {},
  lockBodyScroll: () => {},
  unlockBodyScroll: () => {},
}));

const images = [
  { src: "https://example.com/one.png", alt: "First photo" },
  { src: "https://example.com/two.jpg", alt: "Second photo" },
];

class FakeClipboardItem {
  constructor(public data: Record<string, Blob>) {}
}

const writeMock = vi.fn(async (_items: unknown[]) => {});
let clipboardDescriptor: PropertyDescriptor | undefined;

function installClipboard() {
  (globalThis as Record<string, unknown>).ClipboardItem = FakeClipboardItem;
  clipboardDescriptor = Object.getOwnPropertyDescriptor(navigator, "clipboard");
  Object.defineProperty(navigator, "clipboard", {
    value: { write: writeMock },
    configurable: true,
  });
}

function testId(id: string): HTMLElement | null {
  return document.body.querySelector(`[data-test="${id}"]`);
}

async function settle(): Promise<void> {
  await flushPromises();
  await new Promise((resolve) => setTimeout(resolve, 0));
}

function renderLightbox() {
  closeLightbox();
  const wrapper = mount(ImageLightbox, { attachTo: document.body });
  openLightbox(images, 0);
  return wrapper;
}

async function loadedLightbox() {
  const wrapper = renderLightbox();
  await settle();
  testId("lightbox-image")!.dispatchEvent(new Event("load"));
  await settle();
  return wrapper;
}

function stubFetchPng() {
  return vi.fn(async () => ({
    ok: true,
    blob: async () => new Blob(["png-bytes"], { type: "image/png" }),
  }));
}

function stubCanvas(pngBlob: Blob) {
  const drawImage = vi.fn();
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
    drawImage,
  } as unknown as CanvasRenderingContext2D);
  vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation((callback) => {
    callback?.(pngBlob);
  });
  return { drawImage };
}

beforeEach(() => {
  writeMock.mockReset();
  writeMock.mockResolvedValue(undefined);
  installClipboard();
  closeLightbox();
  document.body.innerHTML = "";
  i18n.global.locale.value = "en";
});

afterEach(() => {
  closeLightbox();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  delete (globalThis as Record<string, unknown>).ClipboardItem;
  if (clipboardDescriptor) Object.defineProperty(navigator, "clipboard", clipboardDescriptor);
  else delete (navigator as unknown as Record<string, unknown>).clipboard;
  document.body.innerHTML = "";
  i18n.global.locale.value = "en";
});

describe("ImageLightbox copy image", () => {
  it("writes the fetched PNG via ClipboardItem and shows transient copied feedback", async () => {
    vi.stubGlobal("fetch", stubFetchPng());
    const wrapper = await loadedLightbox();
    const button = testId("lightbox-copy") as HTMLButtonElement;
    expect(button).not.toBeNull();
    expect(button.getAttribute("aria-label")).toBe("Copy image");
    button.click();
    await settle();
    expect(writeMock).toHaveBeenCalledTimes(1);
    const items = writeMock.mock.calls[0]![0] as FakeClipboardItem[];
    expect(items[0]).toBeInstanceOf(FakeClipboardItem);
    expect(items[0]!.data["image/png"]).toBeInstanceOf(Blob);
    expect(items[0]!.data["image/png"]!.type).toBe("image/png");
    const status = testId("lightbox-copy-status");
    expect(status?.textContent).toBe("Image copied");
    expect(status?.getAttribute("aria-live")).toBe("polite");
    expect(testId("lightbox-download")).not.toBeNull();
    wrapper.unmount();
  });

  it("clears the copied feedback after the transient window", async () => {
    vi.stubGlobal("fetch", stubFetchPng());
    const wrapper = await loadedLightbox();
    (testId("lightbox-copy") as HTMLButtonElement).click();
    await settle();
    expect(testId("lightbox-copy-status")?.textContent).toBe("Image copied");
    await new Promise((resolve) => setTimeout(resolve, 1900));
    await settle();
    expect(testId("lightbox-copy-status")).toBeNull();
    wrapper.unmount();
  });

  it("re-encodes a fetched JPEG to PNG through canvas before writing", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => ({
      ok: true,
      blob: async () => new Blob(["jpeg"], { type: "image/jpeg" }),
    })));
    const pngBlob = new Blob(["reencoded"], { type: "image/png" });
    const { drawImage } = stubCanvas(pngBlob);
    const wrapper = await loadedLightbox();
    const img = testId("lightbox-image")!;
    Object.defineProperties(img, {
      complete: { value: true, configurable: true },
      naturalWidth: { value: 8, configurable: true },
      naturalHeight: { value: 6, configurable: true },
    });
    (testId("lightbox-copy") as HTMLButtonElement).click();
    await settle();
    expect(drawImage).toHaveBeenCalled();
    const items = writeMock.mock.calls[0]![0] as FakeClipboardItem[];
    expect(items[0]!.data["image/png"]).toBe(pngBlob);
    expect(testId("lightbox-copy-status")?.textContent).toBe("Image copied");
    wrapper.unmount();
  });

  it("reports failure honestly when the clipboard write rejects", async () => {
    vi.stubGlobal("fetch", stubFetchPng());
    writeMock.mockRejectedValueOnce(new Error("denied"));
    const wrapper = await loadedLightbox();
    (testId("lightbox-copy") as HTMLButtonElement).click();
    await settle();
    const status = testId("lightbox-copy-status");
    expect(status?.textContent).toBe("Copy failed");
    expect(status?.className).toContain("is-error");
    wrapper.unmount();
  });

  it("reports failure honestly when the Clipboard API is unavailable", async () => {
    vi.stubGlobal("fetch", stubFetchPng());
    Object.defineProperty(navigator, "clipboard", { value: undefined, configurable: true });
    const wrapper = await loadedLightbox();
    (testId("lightbox-copy") as HTMLButtonElement).click();
    await settle();
    expect(writeMock).not.toHaveBeenCalled();
    expect(testId("lightbox-copy-status")?.textContent).toBe("Copy failed");
    wrapper.unmount();
  });

  it("is single-flight while a copy is in progress", async () => {
    let resolveFetch!: (value: { ok: boolean; blob: () => Promise<Blob> }) => void;
    vi.stubGlobal("fetch", vi.fn(() => new Promise((resolve) => { resolveFetch = resolve; })));
    const wrapper = await loadedLightbox();
    const button = testId("lightbox-copy") as HTMLButtonElement;
    button.click();
    await settle();
    expect((testId("lightbox-copy") as HTMLButtonElement).disabled).toBe(true);
    button.click();
    await settle();
    resolveFetch({ ok: true, blob: async () => new Blob(["p"], { type: "image/png" }) });
    await settle();
    expect(writeMock).toHaveBeenCalledTimes(1);
    wrapper.unmount();
  });

  it("never lets a late copy for the previous image write or mark the new image", async () => {
    let resolveFetch!: (value: { ok: boolean; blob: () => Promise<Blob> }) => void;
    const fetchMock = vi.fn(() => new Promise((resolve) => { resolveFetch = resolve; }));
    vi.stubGlobal("fetch", fetchMock);
    const wrapper = await loadedLightbox();
    (testId("lightbox-copy") as HTMLButtonElement).click();
    await settle();
    expect((testId("lightbox-copy") as HTMLButtonElement).disabled).toBe(true);

    // Switch image while the first fetch is still pending.
    openLightbox(images, 1);
    await settle();
    testId("lightbox-image")!.dispatchEvent(new Event("load"));
    await settle();
    resolveFetch({ ok: true, blob: async () => new Blob(["p"], { type: "image/png" }) });
    await settle();
    expect(writeMock).not.toHaveBeenCalled();
    expect(testId("lightbox-copy-status")).toBeNull();
    wrapper.unmount();
  });

  it("Cmd/Ctrl+C copies only when loaded, unselected, and not composing", async () => {
    const fetchMock = stubFetchPng();
    vi.stubGlobal("fetch", fetchMock);
    const wrapper = await loadedLightbox();
    const dialog = testId("image-lightbox")!;
    const key = (init: KeyboardEventInit) =>
      dialog.dispatchEvent(new KeyboardEvent("keydown", { key: "c", bubbles: true, cancelable: true, ...init }));

    key({ ctrlKey: true, isComposing: true });
    await settle();
    expect(writeMock).not.toHaveBeenCalled();

    vi.stubGlobal("getSelection", () => ({ toString: () => "selected text" }));
    const withSelection = new KeyboardEvent("keydown", { key: "c", ctrlKey: true, bubbles: true, cancelable: true });
    dialog.dispatchEvent(withSelection);
    await settle();
    expect(writeMock).not.toHaveBeenCalled();
    expect(withSelection.defaultPrevented).toBe(false);
    vi.unstubAllGlobals();
    vi.stubGlobal("fetch", fetchMock);

    const plain = new KeyboardEvent("keydown", { key: "c", ctrlKey: true, bubbles: true, cancelable: true });
    dialog.dispatchEvent(plain);
    await settle();
    expect(plain.defaultPrevented).toBe(true);
    expect(writeMock).toHaveBeenCalledTimes(1);
    wrapper.unmount();
  });

  it("does not copy via keyboard while the image is still loading", async () => {
    vi.stubGlobal("fetch", stubFetchPng());
    const wrapper = renderLightbox();
    await settle();
    expect(testId("lightbox-copy")).toBeNull();
    const event = new KeyboardEvent("keydown", { key: "c", metaKey: true, bubbles: true, cancelable: true });
    testId("image-lightbox")!.dispatchEvent(event);
    await settle();
    expect(event.defaultPrevented).toBe(false);
    expect(writeMock).not.toHaveBeenCalled();
    wrapper.unmount();
  });

  it("labels the copy button and status in Chinese", async () => {
    i18n.global.locale.value = "zh-CN";
    vi.stubGlobal("fetch", stubFetchPng());
    const wrapper = await loadedLightbox();
    expect(testId("lightbox-copy")?.getAttribute("aria-label")).toBe("复制图片");
    (testId("lightbox-copy") as HTMLButtonElement).click();
    await settle();
    expect(testId("lightbox-copy-status")?.textContent).toBe("图片已复制");
    wrapper.unmount();
  });
});
