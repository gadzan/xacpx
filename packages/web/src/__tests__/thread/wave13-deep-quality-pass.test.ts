import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import { h, nextTick } from "vue";
import { createPinia, setActivePinia } from "pinia";
import CodeEditor from "../../components/CodeEditor.vue";
import MermaidViewer from "../../components/MermaidViewer.vue";
import ToolStepDetail from "../../components/ToolStepDetail.vue";
import TranscriptRow from "../../components/TranscriptRow.vue";
import { i18n } from "../../i18n";
import type { ToolStepView } from "../../lib/turn-parts";
import { renderMarkdown } from "../../lib/render-markdown";
import { __setMermaidLoaderForTest, type MermaidLike } from "../../lib/render-mermaid";
import stepSource from "../../components/ToolStepDetail.vue?raw";

const clipboardDescriptor = Object.getOwnPropertyDescriptor(navigator, "clipboard");
const execCommandDescriptor = Object.getOwnPropertyDescriptor(document, "execCommand");

const SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 120"><text>Alpha</text></svg>';

beforeEach(() => {
  setActivePinia(createPinia());
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  __setMermaidLoaderForTest(null);
  document.body.innerHTML = "";
  if (clipboardDescriptor) Object.defineProperty(navigator, "clipboard", clipboardDescriptor);
  else Reflect.deleteProperty(navigator, "clipboard");
  if (execCommandDescriptor) Object.defineProperty(document, "execCommand", execCommandDescriptor);
  else Reflect.deleteProperty(document, "execCommand");
  i18n.global.locale.value = "en";
});

function stubClipboard(writeText = vi.fn().mockResolvedValue(undefined)) {
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
  return writeText;
}

describe("CodeEditor save shortcut during an IME composition", () => {
  it("never lets Cmd/Ctrl+S reach the window save shortcut while composing", async () => {
    const wrapper = mount(CodeEditor, {
      props: { modelValue: "const a = 1;\n", filename: "a.ts", editable: true },
      attachTo: document.body,
    });
    // The file viewer saves from a window-level keydown; anything that reaches it here
    // would save half-committed IME text.
    const savedAtWindow: string[] = [];
    const onWindowSave = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") savedAtWindow.push("save");
    };
    window.addEventListener("keydown", onWindowSave);
    try {
      const content = wrapper.get(".cm-content").element;
      content.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
      await nextTick();

      const composing = new KeyboardEvent("keydown", { key: "s", ctrlKey: true, bubbles: true, cancelable: true });
      const reachedTarget = content.dispatchEvent(composing);
      expect(composing.defaultPrevented).toBe(true);
      expect(reachedTarget).toBe(false);
      await flushPromises();
      expect(savedAtWindow).toEqual([]);
      expect(wrapper.emitted("save")).toBeUndefined();

      content.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true }));
      await nextTick();
      // CodeMirror deliberately swallows the first key event after a composition ends,
      // so absorb one throwaway press before the real save shortcut.
      content.dispatchEvent(new KeyboardEvent("keydown", { key: "Process", bubbles: true, cancelable: true }));
      const afterComposition = new KeyboardEvent("keydown", { key: "s", ctrlKey: true, bubbles: true, cancelable: true });
      content.dispatchEvent(afterComposition);
      await flushPromises();
      expect(savedAtWindow).toEqual(["save"]);
      expect(wrapper.emitted("save")).toHaveLength(1);
    } finally {
      window.removeEventListener("keydown", onWindowSave);
      wrapper.unmount();
    }
  });

  it("drops the composing guard when the editor unmounts", async () => {
    const wrapper = mount(CodeEditor, {
      props: { modelValue: "a\n", filename: "a.ts", editable: true },
      attachTo: document.body,
    });
    wrapper.unmount();
    const event = new KeyboardEvent("keydown", { key: "s", ctrlKey: true, bubbles: true, cancelable: true });
    window.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(false);
  });
});

/** A mermaid module whose renders stay pending until the test resolves them. */
function stagedMermaid() {
  const pending: Array<() => void> = [];
  const loader = async (): Promise<MermaidLike> => ({
    initialize: () => {},
    render: () => new Promise((resolve) => {
      pending.push(() => resolve({ svg: `<svg xmlns="http://www.w3.org/2000/svg"><text>rendered</text></svg>` }));
    }),
  });
  return { loader, pending };
}

function mountViewer(props: Record<string, unknown> = {}) {
  return mount(MermaidViewer, {
    props: { svg: SVG, source: "graph TD;\nA-->B;\n", ...props },
    global: { stubs: { teleport: true } },
    attachTo: document.body,
  });
}

describe("MermaidViewer render probe", () => {
  it("hides the hand-built probe inline and always removes it", async () => {
    const staged = stagedMermaid();
    __setMermaidLoaderForTest(staged.loader);
    const wrapper = mountViewer({ svg: "", source: "graph TD;\nA-->B;\n" });
    await flushPromises();

    const probe = document.querySelector<HTMLElement>(".mv-probe");
    expect(probe).not.toBeNull();
    // A createElement node carries no Vue scope id, so scoped CSS cannot hide it: the
    // hiding styles have to be inline or the render flashes over the overlay.
    expect(probe!.style.position).toBe("fixed");
    expect(probe!.style.visibility).toBe("hidden");
    expect(probe!.style.left).toBe("-10000px");
    expect(probe!.style.pointerEvents).toBe("none");

    staged.pending.forEach((resolve) => resolve());
    await flushPromises();
    expect(document.querySelector(".mv-probe")).toBeNull();
    expect(wrapper.find('[data-test="mermaid-viewer-rendering"]').exists()).toBe(false);
    wrapper.unmount();
  });

  it("leaves no orphan copy timer when the clipboard resolves after unmount", async () => {
    vi.useFakeTimers();
    let settle: ((value: void) => void) | undefined;
    stubClipboard(vi.fn(() => new Promise<void>((resolve) => { settle = resolve; })));
    const wrapper = mountViewer();
    await vi.advanceTimersByTimeAsync(0);

    void wrapper.get('[data-test="mermaid-viewer-copy"]').trigger("click");
    wrapper.unmount();
    settle?.();
    await vi.advanceTimersByTimeAsync(0);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("MermaidViewer source recovery after a theme re-render", () => {
  const source = "graph TD;\nA-->B;\n";

  function blockWith(markup: string, text = source): HTMLElement {
    const host = document.createElement("div");
    host.innerHTML = renderMarkdown(`\`\`\`mermaid\n${text}\`\`\``);
    document.body.appendChild(host);
    const block = host.querySelector<HTMLElement>("pre.mermaid-block")!;
    block.innerHTML = markup;
    return block;
  }

  it("recovers the source when only the theme colours differ", async () => {
    // The block was re-rendered for a theme switch: same box, same label text, different
    // paint — so the exact markup no longer matches while the diagram obviously does.
    const reRendered = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 120"><text style="fill:#fff">Alpha</text></svg>';
    blockWith(reRendered);
    const wrapper = mountViewer({ svg: SVG, source: undefined });
    await flushPromises();

    expect(wrapper.get('[data-test="mermaid-viewer-source"]').text()).toContain("graph TD;");
    expect(wrapper.get('[data-test="mermaid-viewer-copy"]').attributes("disabled")).toBeUndefined();
    wrapper.unmount();
  });

  it("does not borrow the source of a different diagram", async () => {
    const other = '<svg xmlns="http://www.w3.org/2000/svg" aria-roledescription="flowchart-v2" viewBox="0 0 200 120"><text>Beta</text></svg>';
    blockWith(other, "graph TD;\nC-->D;\n");
    const wrapper = mountViewer({ svg: SVG, source: undefined });
    await flushPromises();

    expect(wrapper.get('[data-test="mermaid-viewer-source"]').text()).not.toContain("C-->D;");
    wrapper.unmount();
  });

  it("still prefers the explicit source prop", async () => {
    blockWith('<svg xmlns="http://www.w3.org/2000/svg"><text>Alpha</text></svg>');
    const wrapper = mountViewer({ svg: SVG, source: "graph LR;\nOne-->Two;\n" });
    await flushPromises();
    expect(wrapper.get('[data-test="mermaid-viewer-source"]').text()).toContain("graph LR;");
    wrapper.unmount();
  });
});

function toolStep(overrides: Partial<ToolStepView> = {}): ToolStepView {
  return {
    toolCallId: "tool-1",
    title: "Read",
    kind: "read",
    status: "success",
    durationMs: 1_250,
    rawInput: { path: "src/app.ts" },
    rawOutput: { content: "ok" },
    ...overrides,
  } as ToolStepView;
}

function mountStep(step: ToolStepView) {
  return mount(ToolStepDetail, { props: { step, locale: "en" }, global: { stubs: { StreamMarkdown: true } } });
}

describe("ToolStepDetail output folding", () => {
  it("folds a step whose huge payload is the input, not the output", () => {
    const wrapper = mountStep(toolStep({ rawInput: { content: "exported line ".repeat(200) }, rawOutput: "ok" }));
    expect(wrapper.get(".tool-step-content").classes()).toContain("is-output-collapsible");
    expect(wrapper.find('[data-test="tool-output-toggle"]').exists()).toBe(true);
  });

  it("keeps a small step unfolded with no toggle", () => {
    const wrapper = mountStep(toolStep());
    expect(wrapper.find('[data-test="tool-output-toggle"]').exists()).toBe(false);
    expect(wrapper.get(".tool-step-content").classes()).not.toContain("is-output-collapsible");
  });

  it("expands without a hard height cap and resets when the step changes", async () => {
    const wrapper = mountStep(toolStep({ rawOutput: { content: "line ".repeat(900) } }));
    const toggle = () => wrapper.get('[data-test="tool-output-toggle"]');
    await toggle().trigger("click");
    expect(toggle().attributes("aria-expanded")).toBe("true");
    expect(wrapper.get(".tool-step-content").classes()).toContain("is-output-expanded");

    await wrapper.setProps({ step: toolStep({ toolCallId: "tool-2", rawOutput: { content: "line ".repeat(900) } }) });
    expect(toggle().attributes("aria-expanded")).toBe("false");
    expect(wrapper.get(".tool-step-content").classes()).not.toContain("is-output-expanded");
  });

  it("paints the failure banner with a token that resolves in this theme", () => {
    const wrapper = mountStep(toolStep({ status: "error", error: "Command exited with code 1" }));
    const banner = wrapper.get('[data-test="tool-step-error"]');
    expect(banner.text()).toContain("Command exited with code 1");
    // `--danger-text` is not defined by this theme, so an error banner written against it
    // would fall back to inherited text and read as ordinary prose.
    expect(stepSource).toContain("color: rgb(var(--c-danger-text))");
    expect(stepSource).not.toContain("var(--danger-text)");
  });

  it("keeps the expanded block uncapped", () => {
    expect(stepSource).toContain("max-height: none");
    expect(stepSource).not.toContain("max-height: 56rem");
  });
});

function mountRow(bubbleHtml: string, props: Record<string, unknown> = {}) {
  return mount(TranscriptRow, {
    props,
    slots: {
      default: () => h("div", { class: "stream-md", innerHTML: bubbleHtml }),
      meta: () => h("button", { "data-test": "timeline-copy" }, "Copy"),
    },
  });
}

describe("TranscriptRow markdown-to-text copy", () => {
  it("keeps table cells tab-separated, one line per row", async () => {
    const writeText = stubClipboard();
    const wrapper = mountRow('<table><tr><th>Name</th><th>State</th></tr><tr><td>alpha</td><td>ready</td></tr></table>');
    await wrapper.get('[data-test="timeline-copy"]').trigger("click");
    await flushPromises();

    const copied = String(writeText.mock.calls[0]?.[0] ?? "");
    expect(copied).toBe("Name\tState\nalpha\tready");
    expect(wrapper.get('[data-test="transcript-copy-feedback"]').text()).toBe("Copied");
  });

  it("keeps the numbers of an ordered list", async () => {
    const writeText = stubClipboard();
    const wrapper = mountRow('<ol start="3"><li>first</li><li>second</li></ol>');
    await wrapper.get('[data-test="timeline-copy"]').trigger("click");
    await flushPromises();

    expect(String(writeText.mock.calls[0]?.[0] ?? "")).toBe("3. first\n4. second");
  });

  it("copies an image-only reply instead of reporting a failure", async () => {
    const writeText = stubClipboard();
    const wrapper = mountRow('<p><img alt="Diagram of the flow" src="https://example.test/flow.png"></p>');
    await wrapper.get('[data-test="timeline-copy"]').trigger("click");
    await flushPromises();

    expect(String(writeText.mock.calls[0]?.[0] ?? "")).toBe("![Diagram of the flow](https://example.test/flow.png)");
    expect(wrapper.get('[data-test="transcript-copy-feedback"]').text()).toBe("Copied");
  });

  it("stays silent when a row really has nothing to copy", async () => {
    const writeText = stubClipboard();
    const wrapper = mountRow('<img src="data:image/png;base64,AAAA">');
    await wrapper.get('[data-test="timeline-copy"]').trigger("click");
    await flushPromises();

    expect(writeText).not.toHaveBeenCalled();
    expect(wrapper.find('[data-test="transcript-copy-feedback"]').exists()).toBe(false);
  });
});
