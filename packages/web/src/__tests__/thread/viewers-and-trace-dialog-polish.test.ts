import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPinia, setActivePinia } from "pinia";
import { flushPromises, mount } from "@vue/test-utils";
import { nextTick } from "vue";
import CodeEditor from "../../components/CodeEditor.vue";
import MermaidViewer from "../../components/MermaidViewer.vue";
import SubagentTraceDialog from "../../components/SubagentTraceDialog.vue";
import { renderMarkdown } from "../../lib/render-markdown";
import { decodeMermaidSource } from "../../lib/mermaid-source";
import { __setMermaidLoaderForTest, type MermaidLike } from "../../lib/render-mermaid";
import { pushModal } from "../../lib/mobile-back";
import { createThreadEngine } from "../../thread/store";
import { deferred, fakeClient, makeThread } from "./helpers";

const scope = { instanceId: "i1", threadId: "t1" };
const SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 120"><text>Alpha</text></svg>';

beforeEach(() => {
  setActivePinia(createPinia());
});

afterEach(() => {
  __setMermaidLoaderForTest(null);
  vi.restoreAllMocks();
});

function mountViewer(props: Record<string, unknown> = {}) {
  return mount(MermaidViewer, {
    props: { svg: SVG, source: "graph TD;\nA-->B;\n", ...props },
    global: { stubs: { teleport: true } },
  });
}

function stubClipboard(writeText: (value: string) => Promise<void>): void {
  Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
}

/** A mermaid module whose renders never settle on their own: each call records a resolver
 *  so a test can decide which render lands first. */
function stagedMermaid(): { loader: () => Promise<MermaidLike>; pending: Array<{ text: string; resolve(): void }> } {
  const pending: Array<{ text: string; resolve(): void }> = [];
  const loader = async (): Promise<MermaidLike> => ({
    initialize: () => {},
    render: (_id: string, text: string) => new Promise((res) => {
      pending.push({ text, resolve: () => res({ svg: `<svg xmlns="http://www.w3.org/2000/svg"><text>${text}</text></svg>` }) });
    }),
  });
  return { loader, pending };
}

describe("MermaidViewer toolbar", () => {
  it("zooms by steps, reports the true percentage, and resets to 100%", async () => {
    const wrapper = mountViewer();
    await flushPromises();
    expect(wrapper.get('[data-test="mermaid-viewer-zoom-level"]').text()).toBe("100%");

    await wrapper.get('[data-test="mermaid-viewer-zoom-out"]').trigger("click");
    expect(wrapper.get('[data-test="mermaid-viewer-zoom-level"]').text()).toBe("80%");

    await wrapper.get('[data-test="mermaid-viewer-zoom-in"]').trigger("click");
    await wrapper.get('[data-test="mermaid-viewer-zoom-in"]').trigger("click");
    expect(wrapper.get('[data-test="mermaid-viewer-zoom-level"]').text()).toBe("125%");

    await wrapper.get('[data-test="mermaid-viewer-reset"]').trigger("click");
    expect(wrapper.get('[data-test="mermaid-viewer-zoom-level"]').text()).toBe("100%");
  });

  it("switches to the source listing and marks the pressed mode", async () => {
    const wrapper = mountViewer();
    await flushPromises();

    expect(wrapper.get('[data-test="mermaid-viewer-mode-diagram"]').attributes("aria-pressed")).toBe("true");
    expect(wrapper.get('[data-test="mermaid-viewer-source"]').text()).toContain("graph TD;");

    await wrapper.get('[data-test="mermaid-viewer-mode-source"]').trigger("click");
    expect(wrapper.get('[data-test="mermaid-viewer-mode-source"]').attributes("aria-pressed")).toBe("true");
    expect(wrapper.get('[data-test="mermaid-viewer-mode-diagram"]').attributes("aria-pressed")).toBe("false");
  });

  it("recovers the source from the message block the viewer was opened from", async () => {
    const host = document.createElement("div");
    host.innerHTML = renderMarkdown("```mermaid\ngraph TD;\nA-->B;\n```");
    document.body.appendChild(host);
    const block = host.querySelector<HTMLElement>("pre.mermaid-block")!;
    block.innerHTML = SVG; // pretend the block already hydrated

    const wrapper = mount(MermaidViewer, {
      props: { svg: block.querySelector("svg")!.outerHTML },
      global: { stubs: { teleport: true } },
    });
    await flushPromises();

    expect(wrapper.get('[data-test="mermaid-viewer-source"]').text().trim()).toBe(decodeMermaidSource(block.getAttribute("data-mermaid")!).trim());
    expect(wrapper.get('[data-test="mermaid-viewer-copy"]').attributes("disabled")).toBeUndefined();

    host.remove();
  });

  it("reports copied and copy-failed feedback instead of faking success", async () => {
    stubClipboard(async () => {});
    const wrapper = mountViewer();
    await flushPromises();
    await wrapper.get('[data-test="mermaid-viewer-copy"]').trigger("click");
    await flushPromises();
    expect(wrapper.get('[data-test="mermaid-viewer-copy-state"]').text()).toBe("Copied");

    stubClipboard(async () => { throw new Error("denied"); });
    Object.defineProperty(document, "execCommand", { value: undefined, configurable: true });
    await wrapper.get('[data-test="mermaid-viewer-copy"]').trigger("click");
    await flushPromises();
    expect(wrapper.get('[data-test="mermaid-viewer-copy-state"]').text()).toBe("Copy failed");
    expect(wrapper.get('[data-test="mermaid-viewer-copy-state"]').classes()).toContain("is-error");
  });
});

describe("MermaidViewer render failure", () => {
  it("shows a localized error card and keeps the source readable", async () => {
    __setMermaidLoaderForTest(async () => ({
      initialize: () => {},
      render: async () => { throw new Error("Parse error"); },
    }));
    const wrapper = mountViewer({ svg: "", source: "graph TD;\nA-->B;\n", locale: "zh" });
    await flushPromises();

    expect(wrapper.get('[data-test="mermaid-viewer-error"]').text()).toContain("图示渲染失败");
    expect(wrapper.find('[data-test="mermaid-viewer-retry"]').exists()).toBe(true);

    await wrapper.get('[data-test="mermaid-viewer-error-source"]').trigger("click");
    expect(wrapper.get('[data-test="mermaid-viewer-source"]').text()).toContain("graph TD;");

    // Back on the diagram, the card (and its retry) is still there: a failed render never
    // collapses into a blank screen, and retrying re-runs the render in place.
    await wrapper.get('[data-test="mermaid-viewer-mode-diagram"]').trigger("click");
    await wrapper.get('[data-test="mermaid-viewer-retry"]').trigger("click");
    await flushPromises();
    expect(wrapper.find('[data-test="mermaid-viewer-error"]').exists()).toBe(true);
  });

  it("drops a stale render that lands after the source changed", async () => {
    const staged = stagedMermaid();
    __setMermaidLoaderForTest(staged.loader);
    const wrapper = mountViewer({ svg: "", source: "SRC-A" });
    await flushPromises();
    expect(staged.pending.map((entry) => entry.text)).toEqual(["SRC-A"]);

    await wrapper.setProps({ source: "SRC-B" });
    await flushPromises();
    expect(staged.pending.map((entry) => entry.text)).toEqual(["SRC-A", "SRC-B"]);

    staged.pending[0]!.resolve(); // the first render finally lands — it must not win
    await flushPromises();
    expect(wrapper.get('[data-test="mermaid-viewer-diagram"]').html()).not.toContain("SRC-A");

    staged.pending[1]!.resolve();
    await flushPromises();
    expect(wrapper.get('[data-test="mermaid-viewer-diagram"]').html()).toContain("SRC-B");
    expect(wrapper.find('[data-test="mermaid-viewer-error"]').exists()).toBe(false);
  });
});

describe("CodeEditor status and save shortcut", () => {
  it("labels read-only and editable documents with language and cursor position", async () => {
    const readOnly = mount(CodeEditor, { props: { modelValue: "const a = 1;\n", filename: "a.ts", editable: false } });
    await flushPromises();
    expect(readOnly.get('[data-test="code-editor-mode"]').attributes("data-mode")).toBe("read");
    expect(readOnly.get('[data-test="code-editor-mode"]').text()).toBe("Read-only");
    expect(readOnly.get('[data-test="code-editor-language"]').text()).toBe("TypeScript");
    expect(readOnly.get('[data-test="code-editor-position"]').text()).toBe("1:1");

    const editable = mount(CodeEditor, { props: { modelValue: "const a = 1;\n", filename: "a.ts", editable: true } });
    await flushPromises();
    expect(editable.get('[data-test="code-editor-mode"]').attributes("data-mode")).toBe("edit");
    expect(editable.get('[data-test="code-editor-mode"]').text()).toBe("Editing");

    const view = (editable.vm as unknown as { view: { dispatch(transaction: unknown): void; state: { doc: { line(n: number): { from: number } } } } }).view;
    view.dispatch({ selection: { anchor: view.state.doc.line(1).from + 6 } });
    await flushPromises();
    expect(editable.get('[data-test="code-editor-position"]').text()).toBe("1:7");

    const plain = mount(CodeEditor, { props: { modelValue: "hello\n" } });
    await flushPromises();
    expect(plain.get('[data-test="code-editor-language"]').text()).toBe("Plain text");
    expect(plain.emitted("update:modelValue")).toBeUndefined();
  });

  it("keeps Cmd/Ctrl+S out of an IME composition and never moves focus", async () => {
    const wrapper = mount(CodeEditor, { props: { modelValue: "const a = 1;\n", filename: "a.ts", editable: true } });
    await flushPromises();
    const view = (wrapper.vm as unknown as { view: { contentDOM: HTMLElement; focus(): void; state: { doc: { toString(): string } } } }).view;
    view.focus();

    view.contentDOM.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
    const docBefore = view.state.doc.toString();
    view.contentDOM.dispatchEvent(new KeyboardEvent("keydown", { key: "s", ctrlKey: true, isComposing: true, bubbles: true, cancelable: true }));
    await flushPromises();
    expect(wrapper.emitted("save")).toBeUndefined();
    expect(view.state.doc.toString()).toBe(docBefore);

    const legacyKeydown = new KeyboardEvent("keydown", { key: "Unidentified", bubbles: true, cancelable: true });
    Object.defineProperty(legacyKeydown, "keyCode", { value: 229 });
    view.contentDOM.dispatchEvent(legacyKeydown);
    await flushPromises();
    expect(wrapper.emitted("save")).toBeUndefined();

    view.contentDOM.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true }));
    // CodeMirror deliberately swallows the first key event after a composition ends (it may be
    // the Enter that committed the IME candidate), so absorb it before testing the real press.
    view.contentDOM.dispatchEvent(new KeyboardEvent("keydown", { key: "Process", bubbles: true, cancelable: true }));
    view.contentDOM.dispatchEvent(new KeyboardEvent("keydown", { key: "s", ctrlKey: true, bubbles: true, cancelable: true }));
    await flushPromises();
    expect(wrapper.emitted("save")).toHaveLength(1);
    // Cmd/Ctrl+S must not have replaced the editor DOM or closed it.
    expect(wrapper.find('[data-test="code-editor"]').exists()).toBe(true);
  });
});

function mountDialog(
  handlers: Parameters<typeof fakeClient>[0],
  turnId: string | null = "turn-1",
  options: { attachTo?: HTMLElement } = {},
) {
  const fake = fakeClient(handlers);
  const store = createThreadEngine(fake.client);
  store.setRecentNamespace("relay:alice");
  const wrapper = mount(SubagentTraceDialog, {
    props: { open: true, store, scope, thread: makeThread({ id: "t1", kind: "group" }), turnId, locale: "en" },
    ...(options.attachTo ? { attachTo: options.attachTo } : {}),
  });
  return { fake, wrapper };
}

function subagent(overrides: Record<string, unknown> = {}) {
  return {
    toolCallId: "sub-1",
    title: "Scout",
    status: "running",
    depth: 1,
    durationMs: 2_500,
    steps: [{ toolCallId: "step-1", isSubagent: false, toolName: "Read file", kind: "read", status: "completed", summary: "a.ts" }],
    ...overrides,
  };
}

describe("SubagentTraceDialog hierarchy", () => {
  it("shows an overall status pill, a count summary, and only the filters in use", async () => {
    const { wrapper } = mountDialog({
      "plugin.trace.subagents": () => ({ subagents: [subagent(), subagent({ toolCallId: "sub-2", title: "Writer", status: "failed", depth: 2, steps: [] })], sessions: [] }),
    });
    await flushPromises();

    expect(wrapper.get('[data-test="subagent-trace-status"]').attributes("data-status")).toBe("running");
    expect(wrapper.get('[data-test="subagent-trace-status"]').text()).toBe("Running");
    expect(wrapper.get('[data-test="subagent-trace-summary"]').text()).toContain("2 subagents · 1 step");
    expect(wrapper.find('[data-test="subagent-trace-filter-running"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="subagent-trace-filter-failed"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="subagent-trace-filter-done"]').exists()).toBe(false);

    await wrapper.get('[data-test="subagent-trace-filter-failed"]').trigger("click");
    const cards = wrapper.findAll('[data-test="subagent-step-card"]');
    expect(cards).toHaveLength(1);
    expect(cards[0]!.text()).toContain("Writer");
  });

  it("expands and collapses every step detail in one click", async () => {
    const { wrapper } = mountDialog({
      "plugin.trace.subagents": () => ({ subagents: [subagent()], sessions: [] }),
    });
    await flushPromises();

    const details = () => Array.from(wrapper.get('[data-test="subagent-tree"]').element.querySelectorAll("details"));
    await wrapper.get('[data-test="subagent-trace-expand"]').trigger("click");
    expect(details().every((entry) => entry.open)).toBe(true);

    await wrapper.get('[data-test="subagent-trace-collapse"]').trigger("click");
    expect(details().every((entry) => !entry.open)).toBe(true);
  });
});

describe("SubagentTraceDialog modal behavior", () => {
  it("closes on Escape only while it owns the top layer", async () => {
    const { wrapper } = mountDialog({
      "plugin.trace.subagents": () => ({ subagents: [], sessions: [] }),
    });
    await flushPromises();

    const removeNested = pushModal({ id: "nested", close: () => {} });
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    await flushPromises();
    expect(wrapper.emitted("close")).toBeUndefined();

    removeNested();
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    await flushPromises();
    expect(wrapper.emitted("close")).toHaveLength(1);
  });

  it("closes on a backdrop click", async () => {
    const { wrapper } = mountDialog({
      "plugin.trace.subagents": () => ({ subagents: [], sessions: [] }),
    });
    await flushPromises();

    await wrapper.get('[data-test="subagent-trace-dialog"]').trigger("click");
    expect(wrapper.emitted("close")).toHaveLength(1);
  });

  it("moves focus into the dialog on open and restores it on close", async () => {
    const opener = document.createElement("button");
    opener.setAttribute("data-test", "opener");
    document.body.appendChild(opener);
    opener.focus();

    const { wrapper } = mountDialog({
      "plugin.trace.subagents": () => ({ subagents: [], sessions: [] }),
    }, "turn-1", { attachTo: document.body });
    await flushPromises();
    expect(document.activeElement?.getAttribute("data-test")).toBe("subagent-trace-close");

    await wrapper.setProps({ open: false });
    await nextTick();
    expect(document.activeElement).toBe(opener);
    opener.remove();
  });
});

describe("SubagentTraceDialog load states", () => {
  it("shows a retryable error and recovers on retry", async () => {
    let fail = true;
    const { wrapper } = mountDialog({
      "plugin.trace.subagents": () => {
        if (fail) throw new Error("trace unavailable");
        return { subagents: [subagent({ status: "done" })], sessions: [] };
      },
    });
    await flushPromises();
    expect(wrapper.get('[data-test="subagent-error"]').text()).toContain("trace unavailable");
    expect(wrapper.find('[data-test="subagent-tree"]').exists()).toBe(false);

    fail = false;
    await wrapper.get('[data-test="subagent-trace-retry"]').trigger("click");
    await flushPromises();
    expect(wrapper.find('[data-test="subagent-error"]').exists()).toBe(false);
    expect(wrapper.get('[data-test="subagent-step-card"]').text()).toContain("Scout");
  });

  it("drops a trace response that lands after the dialog closed", async () => {
    const pending = deferred<{ subagents: unknown[]; sessions: unknown[] }>();
    const { wrapper } = mountDialog({ "plugin.trace.subagents": () => pending.promise });
    await flushPromises();

    await wrapper.setProps({ open: false });
    pending.resolve({ subagents: [subagent({ toolCallId: "late", title: "Late" })], sessions: [] });
    await flushPromises();

    expect(wrapper.find('[data-test="subagent-step-card"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="subagent-error"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="subagent-loading"]').exists()).toBe(false);
  });
});
