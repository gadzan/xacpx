import { afterEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import { EditorView } from "@codemirror/view";
import { openSearchPanel } from "@codemirror/search";

vi.mock("@codemirror/search", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@codemirror/search")>();
  const { vi: vitest } = await import("vitest");
  return { ...actual, openSearchPanel: vitest.fn(actual.openSearchPanel) };
});
import FileViewer from "../../components/FileViewer.vue";
import CodeEditor from "../../components/CodeEditor.vue";
import { createThreadEngine } from "../../thread/store";
import { clearAllCenterTabs } from "../../lib/center-tabs";
import { fakeClient, makeWorkspace } from "./helpers";

const scope = { instanceId: "i1", threadId: "t1" };
const root = "/repo";
const KEY = "xacpx.files.wordWrap";
const wrappers: Array<{ unmount: () => void }> = [];

afterEach(() => {
  for (const wrapper of wrappers.splice(0)) wrapper.unmount();
  clearAllCenterTabs();
  localStorage.removeItem(KEY);
  vi.restoreAllMocks();
});

async function mountViewer(options: {
  content?: string;
  diff?: string;
  binaryMeta?: boolean;
  attachToBody?: boolean;
} = {}, props: Record<string, unknown> = {}) {
  const fake = fakeClient({
    "workspaces.list": () => ({ workspaces: [makeWorkspace("w1")] }),
    "plugin.files.tree": () => ({
      workspaceId: "repo",
      root,
      path: "src",
      depth: 1,
      entries: [{
        name: "a.ts",
        relativePath: "src/a.ts",
        isDir: false,
        size: 12,
        mtime: "2026-01-01T00:00:00.000Z",
        isBinary: options.binaryMeta === true,
      }],
      skipped: [],
      truncated: false,
    }),
    "files.read": (input) => ({
      path: (input as { path: string }).path,
      content: options.content ?? "const a = 1;\n",
      revision: 5,
    }),
    "files.write": () => ({ path: `${root}/src/a.ts`, revision: 6 }),
    "plugin.files.download": () => ({ path: "src/a.ts", base64: "YQ==", size: 1, mimeType: "text/plain" }),
    "plugin.git.diff": () => ({
      diff: options.diff ?? "@@ -1 +1,2 @@\n-const a = 1;\n+const a = 2;\n+const b = 3;\n",
      path: "src/a.ts",
      staged: false,
      truncated: false,
    }),
  });
  const store = createThreadEngine(fake.client);
  await store.loadWorkspaces(scope);
  const wrapper = mount(FileViewer, {
    props: { store, scope, path: "src/a.ts", tabId: "file:src/a.ts", ...props },
    ...(options.attachToBody ? { attachTo: document.body } : {}),
  });
  wrappers.push(wrapper);
  await flushPromises();
  await flushPromises();
  return { fake, store, wrapper };
}

async function pressAltZ(wrapper: { get: (s: string) => { element: Element } }, init: KeyboardEventInit & { keyCode?: number } = {}) {
  const event = new KeyboardEvent("keydown", { key: "z", altKey: true, bubbles: true, cancelable: true, ...init });
  if (init.keyCode !== undefined) Object.defineProperty(event, "keyCode", { value: init.keyCode });
  wrapper.get('[data-test="file-viewer"]').element.dispatchEvent(event);
  await flushPromises();
}

describe("FileViewer word wrap toggle", () => {
  it("defaults off, toggles on click, persists, and a fresh mount reads the stored preference", async () => {
    const { wrapper } = await mountViewer();
    const button = wrapper.get('[data-test="file-viewer-wrap"]');
    expect(button.attributes("aria-pressed")).toBe("false");
    expect(wrapper.findComponent(CodeEditor).props("wrap")).toBe(false);
    expect(wrapper.get('[data-test="code-editor-shell"]').attributes("data-wrap")).toBe("false");

    await button.trigger("click");
    await flushPromises();
    expect(button.attributes("aria-pressed")).toBe("true");
    expect(localStorage.getItem(KEY)).toBe("1");
    expect(wrapper.findComponent(CodeEditor).props("wrap")).toBe(true);
    expect(wrapper.get('[data-test="code-editor-shell"]').attributes("data-wrap")).toBe("true");

    const second = await mountViewer();
    expect(second.wrapper.get('[data-test="file-viewer-wrap"]').attributes("aria-pressed")).toBe("true");
    expect(second.wrapper.findComponent(CodeEditor).props("wrap")).toBe(true);
  });

  it("applies and removes cm-lineWrapping without losing the editing draft or the editor instance", async () => {
    const { wrapper } = await mountViewer();
    await wrapper.get('[data-test="file-viewer-edit"]').trigger("click");
    const editor = wrapper.findComponent(CodeEditor);
    await editor.vm.$emit("update:modelValue", "const draft = true;\n");
    await flushPromises();
    const view = (editor.vm as unknown as { view: { dom: HTMLElement; state: { doc: { toString: () => string }; facet: (f: unknown) => boolean } } }).view;
    expect(view.state.doc.toString()).toBe("const draft = true;\n");
    expect(view.state.facet(EditorView.lineWrapping)).toBeFalsy();

    await wrapper.get('[data-test="file-viewer-wrap"]').trigger("click");
    await flushPromises();
    const after = wrapper.findComponent(CodeEditor);
    const viewAfter = (after.vm as unknown as { view: typeof view }).view;
    expect(viewAfter).toBe(view);
    expect((view.state.facet(EditorView.lineWrapping) as unknown as { class?: string } | undefined)?.class).toBe("cm-lineWrapping");
    expect(view.state.doc.toString()).toBe("const draft = true;\n");

    await wrapper.get('[data-test="file-viewer-wrap"]').trigger("click");
    await flushPromises();
    expect(view.state.facet(EditorView.lineWrapping)).toBeFalsy();
    expect(view.state.doc.toString()).toBe("const draft = true;\n");
  });

  it("toggles the diff surface wrapping classes in diff mode", async () => {
    const { wrapper } = await mountViewer({}, { path: undefined, diffPath: "src/a.ts" });
    const diff = wrapper.get('[data-test="file-viewer-diff"]');
    expect(diff.attributes("data-wrap")).toBe("false");
    expect(diff.classes()).not.toContain("is-wrapped");

    await wrapper.get('[data-test="file-viewer-wrap"]').trigger("click");
    await flushPromises();
    expect(diff.attributes("data-wrap")).toBe("true");
    expect(diff.classes()).toContain("is-wrapped");
    expect(localStorage.getItem(KEY)).toBe("1");
  });

  it("hides the toggle for binary files and Alt+Z never touches the stored preference there", async () => {
    const { wrapper } = await mountViewer({ content: "bin\u0000ary", binaryMeta: true });
    expect(wrapper.find('[data-test="file-viewer-wrap"]').exists()).toBe(false);
    await pressAltZ(wrapper);
    await flushPromises();
    expect(localStorage.getItem(KEY)).toBeNull();

    localStorage.setItem(KEY, "1");
    const second = await mountViewer({ content: "bin\u0000ary", binaryMeta: true });
    await pressAltZ(second.wrapper);
    await flushPromises();
    expect(localStorage.getItem(KEY)).toBe("1");
  });

  it("Alt+Z and macOS Option+Z both toggle; modifiers and IME composition do not", async () => {
    const { wrapper } = await mountViewer();
    const pressed = () => wrapper.get('[data-test="file-viewer-wrap"]').attributes("aria-pressed");
    expect(pressed()).toBe("false");

    await pressAltZ(wrapper);
    expect(pressed()).toBe("true");

    await pressAltZ(wrapper, { key: "Ω", code: "KeyZ", altKey: true });
    expect(pressed()).toBe("false");

    await pressAltZ(wrapper, { ctrlKey: true });
    expect(pressed()).toBe("false");
    await pressAltZ(wrapper, { metaKey: true });
    expect(pressed()).toBe("false");
    await pressAltZ(wrapper, { shiftKey: true });
    expect(pressed()).toBe("false");
    await pressAltZ(wrapper, { isComposing: true });
    expect(pressed()).toBe("false");
    await pressAltZ(wrapper, { keyCode: 229 });
    expect(pressed()).toBe("false");
  });

  it("Alt+Z dispatched outside FileViewer does not toggle wrap or write localStorage", async () => {
    const { wrapper } = await mountViewer({ attachToBody: true });
    const pressed = () => wrapper.get('[data-test="file-viewer-wrap"]').attributes("aria-pressed");
    expect(pressed()).toBe("false");

    const outside = document.createElement("div");
    document.body.appendChild(outside);
    try {
      outside.dispatchEvent(new KeyboardEvent("keydown", { key: "z", altKey: true, bubbles: true, cancelable: true }));
      await flushPromises();
      expect(pressed()).toBe("false");
      expect(wrapper.findComponent(CodeEditor).props("wrap")).toBe(false);
      expect(localStorage.getItem(KEY)).toBeNull();

      window.dispatchEvent(new KeyboardEvent("keydown", { key: "z", altKey: true, bubbles: true, cancelable: true }));
      await flushPromises();
      expect(pressed()).toBe("false");
      expect(wrapper.findComponent(CodeEditor).props("wrap")).toBe(false);
      expect(localStorage.getItem(KEY)).toBeNull();
    } finally {
      outside.remove();
    }
  });

  it("Ctrl+F inside FileViewer opens search exactly once (no section+window double trigger)", async () => {
    const { wrapper } = await mountViewer({ attachToBody: true });
    const openSearchSpy = vi.mocked(openSearchPanel);
    openSearchSpy.mockClear();
    wrapper.get('[data-test="file-viewer"]').element.dispatchEvent(
      new KeyboardEvent("keydown", { key: "f", ctrlKey: true, bubbles: true, cancelable: true }),
    );
    await flushPromises();
    // CodeEditor.openSearch() delegates to openSearchPanel; exactly one call
    // proves the window handler did not fire a second time via bubbling.
    expect(openSearchSpy).toHaveBeenCalledTimes(1);
  });
});
