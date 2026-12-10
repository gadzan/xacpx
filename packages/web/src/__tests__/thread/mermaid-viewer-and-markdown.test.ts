import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPinia, setActivePinia } from "pinia";
import { flushPromises, mount } from "@vue/test-utils";
import { nextTick } from "vue";
import MermaidViewer from "../../components/MermaidViewer.vue";
import StreamMarkdown from "../../components/StreamMarkdown.vue";
import {
  downloadBlob,
  pngFileName,
  resolveExportBackground,
  serializeMermaidSvg,
  svgFileName,
  svgToPngBlob,
} from "../../lib/mermaid-export";
import { modalLayers, pushModal } from "../../lib/mobile-back";
import { i18n } from "../../i18n";

const SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 120" width="200" height="120"><rect width="200" height="120" fill="none"/><text x="10" y="20">Alpha</text></svg>';
const SOURCE = "graph TD;\nA-->B;\n";

function svgElement(markup = SVG): SVGSVGElement {
  const host = document.createElement("div");
  host.innerHTML = markup;
  return host.querySelector("svg")!;
}

function mountViewer(overrides: Record<string, unknown> = {}) {
  return mount(MermaidViewer, {
    props: { svg: SVG, source: SOURCE, ...overrides },
    global: { stubs: { teleport: true } },
    attachTo: document.body,
  });
}

function stubSuccessfulRaster(): { width: () => number; height: () => number } {
  let canvasWidth = 0;
  let canvasHeight = 0;
  vi.stubGlobal("Image", class {
    onload: (() => void) | null = null;
    onerror: (() => void) | null = null;
    set src(_value: string) {
      queueMicrotask(() => this.onload?.());
    }
  });
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function (this: HTMLCanvasElement) {
    canvasWidth = this.width;
    canvasHeight = this.height;
    return {
      fillStyle: "",
      fillRect: vi.fn(),
      drawImage: vi.fn(),
    } as unknown as CanvasRenderingContext2D;
  });
  vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation((callback) => {
    callback(new Blob(["png"], { type: "image/png" }));
  });
  return { width: () => canvasWidth, height: () => canvasHeight };
}

function stubClipboardImage(write: () => Promise<void>): void {
  vi.stubGlobal("ClipboardItem", class {
    constructor(public readonly items: Record<string, Blob>) {}
  });
  Object.defineProperty(navigator, "clipboard", {
    value: { write },
    configurable: true,
  });
}

beforeEach(() => {
  setActivePinia(createPinia());
});

afterEach(() => {
  i18n.global.locale.value = "en";
  document.documentElement.style.removeProperty("--c-bg");
  modalLayers.value = [];
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  document.body.innerHTML = "";
});

describe("mermaid export helpers", () => {
  it("serializes a clone with a namespace, explicit size, and an optional theme backdrop", () => {
    const source = svgElement();
    const markup = serializeMermaidSvg(source, { background: "rgb(247, 248, 250)" });
    const serialized = new DOMParser().parseFromString(markup, "image/svg+xml").documentElement;

    expect(serialized.namespaceURI).toBe("http://www.w3.org/2000/svg");
    expect(serialized.getAttribute("xmlns")).toBe("http://www.w3.org/2000/svg");
    expect(serialized.getAttribute("width")).toBe("200");
    expect(serialized.getAttribute("height")).toBe("120");
    expect(serialized.querySelector("rect")?.getAttribute("fill")).toBe("rgb(247, 248, 250)");
    expect(source.querySelector("rect")?.getAttribute("fill")).toBe("none");
  });

  it("skips the backdrop rect when no background is supplied", () => {
    const markup = serializeMermaidSvg(svgElement());
    const serialized = new DOMParser().parseFromString(markup, "image/svg+xml");
    expect(serialized.querySelectorAll("rect")).toHaveLength(1);
    expect(serialized.querySelector("rect")?.getAttribute("fill")).toBe("none");
  });

  it("composites a translucent surface over the current theme canvas", () => {
    document.documentElement.style.setProperty("--c-bg", "10 20 30");
    const surface = document.createElement("div");
    surface.style.backgroundColor = "rgba(255, 255, 255, 0.5)";
    document.body.appendChild(surface);
    expect(resolveExportBackground(surface)).toBe("rgb(133, 138, 143)");
  });

  it("rasterizes a 2x PNG and rejects when the SVG image cannot load", async () => {
    const raster = stubSuccessfulRaster();
    await expect(svgToPngBlob(svgElement(), { background: "rgb(1, 2, 3)" })).resolves.toBeInstanceOf(Blob);
    expect(raster.width()).toBe(400);
    expect(raster.height()).toBe(240);

    vi.unstubAllGlobals();
    vi.stubGlobal("Image", class {
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      set src(_value: string) {
        queueMicrotask(() => this.onerror?.());
      }
    });
    await expect(svgToPngBlob(svgElement(), { background: "rgb(1, 2, 3)" })).rejects.toThrow("svg image load failed");
  });

  it("rejects an empty canvas result and a throwing tainted encoder", async () => {
    stubSuccessfulRaster();
    vi.mocked(HTMLCanvasElement.prototype.toBlob).mockImplementation((callback) => callback(null));
    await expect(svgToPngBlob(svgElement())).rejects.toThrow("png encode failed");

    vi.mocked(HTMLCanvasElement.prototype.toBlob).mockImplementation(() => {
      throw new Error("tainted canvas");
    });
    await expect(svgToPngBlob(svgElement())).rejects.toThrow("tainted canvas");
  });

  it("rejects when the SVG image never settles", async () => {
    vi.useFakeTimers();
    try {
      vi.stubGlobal("Image", class {
        onload: (() => void) | null = null;
        onerror: (() => void) | null = null;
        set src(_value: string) {}
      });
      const pending = svgToPngBlob(svgElement(), { background: "rgb(1, 2, 3)" });
      const rejection: Promise<Error> = pending.then(
        () => { throw new Error("expected the SVG load to time out"); },
        (error: unknown) => error instanceof Error ? error : new Error(String(error)),
      );
      await vi.advanceTimersByTimeAsync(15_000);
      const error = await rejection;
      expect(error).toBeInstanceOf(Error);
      expect(error.message).toBe("svg image load timed out");
    } finally {
      vi.useRealTimers();
    }
  });

  it("always revokes the object URL and removes the temporary anchor", () => {
    const createObjectURL = vi.fn(() => "blob:temporary");
    const revokeObjectURL = vi.fn();
    vi.stubGlobal("URL", { createObjectURL, revokeObjectURL });
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});

    const blob = new Blob(["svg"], { type: "image/svg+xml" });
    downloadBlob(blob, "diagram.svg");

    expect(createObjectURL).toHaveBeenCalledWith(blob);
    expect(revokeObjectURL).toHaveBeenCalledWith("blob:temporary");
    expect(document.body.querySelector("a[download]")).toBeNull();

    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {
      throw new Error("download blocked");
    });
    expect(() => downloadBlob(blob, "diagram.svg")).toThrow("download blocked");
    expect(revokeObjectURL).toHaveBeenCalledTimes(2);
    expect(document.body.querySelector("a[download]")).toBeNull();
  });

  it("derives stable png and svg filenames", () => {
    expect(pngFileName(SOURCE)).toBe("diagram-graph-td.png");
    expect(svgFileName(SOURCE)).toBe("diagram-graph-td.svg");
    expect(pngFileName("图示")).toBe("diagram.png");
  });
});

describe("MermaidViewer zoom shortcuts", () => {
  it("zooms with +/=, zooms out with -/_, and resets with 0 in diagram mode", async () => {
    const wrapper = mountViewer();
    await flushPromises();
    const level = () => wrapper.get('[data-test="mermaid-viewer-zoom-level"]').text();

    const plus = new KeyboardEvent("keydown", { key: "+", bubbles: true, cancelable: true });
    document.dispatchEvent(plus);
    await nextTick();
    expect(plus.defaultPrevented).toBe(true);
    expect(level()).toBe("125%");

    document.dispatchEvent(new KeyboardEvent("keydown", { key: "-", bubbles: true, cancelable: true }));
    await nextTick();
    expect(level()).toBe("100%");

    document.dispatchEvent(new KeyboardEvent("keydown", { key: "_", bubbles: true, cancelable: true }));
    await nextTick();
    expect(level()).toBe("80%");

    document.dispatchEvent(new KeyboardEvent("keydown", { key: "0", bubbles: true, cancelable: true }));
    await nextTick();
    expect(level()).toBe("100%");
  });

  it("does not steal zoom keys in source mode, during IME, with modifiers, or below a higher modal", async () => {
    const wrapper = mountViewer();
    await flushPromises();
    const scale = () => {
      const style = wrapper.get('[data-test="mermaid-viewer-diagram"]').attributes("style") ?? "";
      return Number(/scale\(([\d.]+)\)/.exec(style)?.[1] ?? 1);
    };

    await wrapper.get('[data-test="mermaid-viewer-mode-source"]').trigger("click");
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "+", bubbles: true, cancelable: true }));
    await nextTick();
    expect(scale()).toBe(1);
    await wrapper.get('[data-test="mermaid-viewer-mode-diagram"]').trigger("click");

    const composing = new KeyboardEvent("keydown", {
      key: "+",
      isComposing: true,
      bubbles: true,
      cancelable: true,
    });
    document.dispatchEvent(composing);
    await nextTick();
    expect(composing.defaultPrevented).toBe(false);
    expect(scale()).toBe(1);

    const modified = new KeyboardEvent("keydown", {
      key: "+",
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    });
    document.dispatchEvent(modified);
    await nextTick();
    expect(modified.defaultPrevented).toBe(false);
    expect(scale()).toBe(1);

    const remove = pushModal({ id: "higher-modal", close: () => {} });
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "+", bubbles: true, cancelable: true }));
    await nextTick();
    expect(scale()).toBe(1);
    remove();
  });
});

describe("MermaidViewer export actions", () => {
  it("localizes the export controls and feedback through the locale prop", async () => {
    const wrapper = mount(MermaidViewer, {
      props: { svg: SVG, source: SOURCE, locale: "zh-CN" },
      global: { stubs: { teleport: true } },
      attachTo: document.body,
    });
    await flushPromises();
    expect(wrapper.get('[data-test="mermaid-viewer-copy-image"]').attributes("aria-label")).toBe("复制图片（PNG）");
    expect(wrapper.get('[data-test="mermaid-viewer-download-svg"]').attributes("aria-label")).toBe("下载 SVG");
    expect(wrapper.get('[data-test="mermaid-viewer-export"]').attributes("aria-label")).toBe("导出图示");
  });

  it("copies a PNG through the clipboard and reports success", async () => {
    stubSuccessfulRaster();
    const write = vi.fn().mockResolvedValue(undefined);
    stubClipboardImage(write);
    const wrapper = mountViewer();
    await flushPromises();

    expect(wrapper.find('[data-test="mermaid-viewer-export"]').exists()).toBe(true);
    await wrapper.get('[data-test="mermaid-viewer-copy-image"]').trigger("click");
    await flushPromises();

    expect(write).toHaveBeenCalledTimes(1);
    const written = write.mock.calls[0]![0] as unknown as Array<{ items: Record<string, Blob> }>;
    expect(Object.keys(written[0]!.items)).toEqual(["image/png"]);
    expect(written[0]!.items["image/png"]).toBeInstanceOf(Blob);
    expect(wrapper.get('[data-test="mermaid-viewer-copy-state"]').text()).toBe("Image copied");
  });

  it("reports copy-image failure instead of faking success", async () => {
    stubSuccessfulRaster();
    stubClipboardImage(async () => {
      throw new Error("denied");
    });
    const wrapper = mountViewer();
    await flushPromises();

    await wrapper.get('[data-test="mermaid-viewer-copy-image"]').trigger("click");
    await flushPromises();
    expect(wrapper.get('[data-test="mermaid-viewer-copy-state"]').text()).toBe("Copy image failed");
    expect(wrapper.get('[data-test="mermaid-viewer-copy-state"]').classes()).toContain("is-error");
  });

  it("reports failure when ClipboardItem is unavailable and disables exports while busy", async () => {
    stubSuccessfulRaster();
    let resolveWrite: () => void = () => {};
    const write = vi.fn(() => new Promise<void>((resolve) => {
      resolveWrite = resolve;
    }));
    stubClipboardImage(write);
    const wrapper = mountViewer();
    await flushPromises();

    await wrapper.get('[data-test="mermaid-viewer-copy-image"]').trigger("click");
    await flushPromises();
    expect((wrapper.get('[data-test="mermaid-viewer-copy-image"]').element as HTMLButtonElement).disabled).toBe(true);
    expect(wrapper.get('[data-test="mermaid-viewer-download-svg"]').attributes("disabled")).toBeDefined();

    resolveWrite();
    await flushPromises();
    expect((wrapper.get('[data-test="mermaid-viewer-copy-image"]').element as HTMLButtonElement).disabled).toBe(false);

    vi.stubGlobal("ClipboardItem", undefined);
    await wrapper.get('[data-test="mermaid-viewer-copy-image"]').trigger("click");
    await flushPromises();
    expect(wrapper.get('[data-test="mermaid-viewer-copy-state"]').text()).toBe("Copy image failed");
  });

  it("reports a failed download without leaving the toolbar stuck busy", async () => {
    vi.stubGlobal("URL", {
      createObjectURL: () => {
        throw new Error("downloads blocked");
      },
      revokeObjectURL: vi.fn(),
    });
    const wrapper = mountViewer();
    await flushPromises();

    await wrapper.get('[data-test="mermaid-viewer-download-svg"]').trigger("click");
    await flushPromises();
    expect(wrapper.get('[data-test="mermaid-viewer-copy-state"]').text()).toBe("Export failed");
    expect(wrapper.get('[data-test="mermaid-viewer-copy-state"]').classes()).toContain("is-error");
    expect((wrapper.get('[data-test="mermaid-viewer-download-svg"]').element as HTMLButtonElement).disabled).toBe(false);
  });

  it("downloads SVG and PNG with the matching filename and hides exports when rendering fails", async () => {
    const blobs: Blob[] = [];
    const downloads: Array<{ name: string; type: string }> = [];
    const createObjectURL = vi.fn((blob: Blob) => {
      blobs.push(blob);
      return "blob:download";
    });
    vi.stubGlobal("URL", { createObjectURL, revokeObjectURL: vi.fn() });
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
      downloads.push({ name: this.download, type: blobs[blobs.length - 1]?.type ?? "" });
    });
    stubSuccessfulRaster();
    const wrapper = mountViewer();
    await flushPromises();

    await wrapper.get('[data-test="mermaid-viewer-download-svg"]').trigger("click");
    await wrapper.get('[data-test="mermaid-viewer-download-png"]').trigger("click");
    await flushPromises();
    expect(createObjectURL).toHaveBeenCalledTimes(2);
    expect(downloads).toEqual([
      { name: "diagram-graph-td.svg", type: "image/svg+xml" },
      { name: "diagram-graph-td.png", type: "image/png" },
    ]);

    await wrapper.setProps({ svg: "", source: SOURCE });
    await flushPromises();
    expect(wrapper.find('[data-test="mermaid-viewer-export"]').exists()).toBe(false);
  });
  it("removes its keyboard listener when the viewer unmounts", async () => {
    const wrapper = mountViewer();
    await flushPromises();
    wrapper.unmount();

    const event = new KeyboardEvent("keydown", { key: "0", bubbles: true, cancelable: true });
    document.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(false);
  });
});

describe("MermaidViewer clipboard fallback", () => {
  it("removes the temporary textarea when execCommand throws and reports failure", async () => {
    const originalExec = document.execCommand;
    document.execCommand = vi.fn(() => {
      throw new Error("blocked");
    }) as typeof document.execCommand;
    Object.defineProperty(navigator, "clipboard", { value: undefined, configurable: true });
    try {
      const wrapper = mountViewer();
      await flushPromises();
      await wrapper.get('[data-test="mermaid-viewer-copy"]').trigger("click");
      await flushPromises();

      expect(document.body.querySelector("textarea")).toBeNull();
      expect(wrapper.get('[data-test="mermaid-viewer-copy-state"]').text()).toBe("Copy failed");
    } finally {
      document.execCommand = originalExec;
    }
  });
});

describe("StreamMarkdown wrap toggle", () => {
  it("injects one wrap button left of Copy and toggles the block class and pressed state", async () => {
    const wrapper = mount(StreamMarkdown, { props: { text: "```ts\nconst a = 1;\n```" } });
    await nextTick();

    const head = wrapper.get(".md-code-head");
    const wrap = head.get("button[data-md-wrap]");
    const copy = head.get("button[data-md-copy]");
    expect(wrap.element.nextElementSibling).toBe(copy.element);
    expect(wrap.text()).toBe("Wrap");
    expect(wrap.attributes("aria-pressed")).toBe("false");

    const pre = wrapper.get(".md-code-block pre").element as HTMLElement;
    pre.scrollLeft = 40;
    await wrap.trigger("click");
    expect(pre.scrollLeft).toBe(0);
    expect(wrapper.get(".md-code-block").classes()).toContain("is-wrapped");
    expect(wrapper.get("button[data-md-wrap]").text()).toBe("No wrap");
    expect(wrapper.get("button[data-md-wrap]").attributes("aria-pressed")).toBe("true");

    await wrapper.get("button[data-md-wrap]").trigger("click");
    expect(wrapper.get(".md-code-block").classes()).not.toContain("is-wrapped");
    expect(wrapper.get("button[data-md-wrap]").text()).toBe("Wrap");
    expect(wrapper.get("button[data-md-wrap]").attributes("aria-pressed")).toBe("false");
  });

  it("relabels the host controls when the app locale changes and keeps them after a re-render", async () => {
    const wrapper = mount(StreamMarkdown, { props: { text: "```ts\nfirst\n```" } });
    await nextTick();
    expect(wrapper.get("button[data-md-wrap]").text()).toBe("Wrap");

    i18n.global.locale.value = "zh-CN";
    await nextTick();
    expect(wrapper.get("button[data-md-wrap]").text()).toBe("换行");

    await wrapper.setProps({ text: "```ts\nsecond\n```" });
    await nextTick();
    expect(wrapper.get("button[data-md-wrap]").text()).toBe("换行");
  });

  it("removes the temporary textarea when the execCommand fallback throws", async () => {
    const originalExec = document.execCommand;
    const exec = vi.fn(() => {
      throw new Error("blocked");
    });
    document.execCommand = exec as typeof document.execCommand;
    Object.defineProperty(navigator, "clipboard", { value: undefined, configurable: true });
    try {
      const wrapper = mount(StreamMarkdown, { props: { text: "```ts\ncode\n```" }, attachTo: document.body });
      await nextTick();
      await wrapper.get("button[data-md-copy]").trigger("click");
      await flushPromises();

      expect(exec).toHaveBeenCalledWith("copy");
      expect(document.body.querySelector("textarea")).toBeNull();
      expect(wrapper.get("button[data-md-copy]").attributes("data-md-copied")).toBeUndefined();
    } finally {
      document.execCommand = originalExec;
    }
  });
});
