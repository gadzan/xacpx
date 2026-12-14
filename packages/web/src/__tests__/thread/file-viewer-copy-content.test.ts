import { afterEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import FileViewer from "../../components/FileViewer.vue";
import CodeEditor from "../../components/CodeEditor.vue";
import { createThreadEngine } from "../../thread/store";
import { clearAllCenterTabs } from "../../lib/center-tabs";
import { deferred, fakeClient, makeWorkspace } from "./helpers";

const scope = { instanceId: "i1", threadId: "t1" };
const root = "/repo";
const BODY = "const a = 1;\nconst b = 2;\n";
const DIFF = "@@ -1,2 +1,2 @@\n-const a = 1;\n+const a = 9;\n const keep = true;\n";

const clipboardDescriptor = Object.getOwnPropertyDescriptor(navigator, "clipboard");
const execCommandDescriptor = Object.getOwnPropertyDescriptor(document, "execCommand");

afterEach(() => {
  clearAllCenterTabs();
  vi.restoreAllMocks();
  if (clipboardDescriptor) Object.defineProperty(navigator, "clipboard", clipboardDescriptor);
  else Reflect.deleteProperty(navigator, "clipboard");
  if (execCommandDescriptor) Object.defineProperty(document, "execCommand", execCommandDescriptor);
  else Reflect.deleteProperty(document, "execCommand");
});

function stubClipboard(writeText: (text: string) => Promise<void>) {
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: vi.fn(writeText) } });
  return vi.mocked((navigator as Navigator).clipboard.writeText);
}

async function mountViewer(options: {
  content?: string;
  read?: (input: unknown) => unknown;
  diff?: string;
  binaryMeta?: boolean;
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
    "files.read": options.read ?? ((input) => ({
      path: (input as { path: string }).path,
      content: options.content ?? BODY,
      revision: 5,
    })),
    "files.write": () => ({ path: `${root}/src/a.ts`, revision: 6 }),
    "plugin.files.download": () => ({ path: "src/a.ts", base64: "YQ==", size: 1, mimeType: "text/plain" }),
    "plugin.git.diff": () => ({
      diff: options.diff ?? DIFF,
      path: "src/a.ts",
      staged: false,
      truncated: false,
    }),
  });
  const store = createThreadEngine(fake.client);
  await store.loadWorkspaces(scope);
  const wrapper = mount(FileViewer, {
    props: { store, scope, path: "src/a.ts", tabId: "file:src/a.ts", ...props },
  });
  await flushPromises();
  await flushPromises();
  return { fake, store, wrapper };
}

describe("FileViewer one-click copy content", () => {
  it("copies the full loaded file body and switches to the copied state", async () => {
    const writeText = stubClipboard(async () => undefined);
    const { wrapper } = await mountViewer();
    const button = wrapper.get('[data-test="file-viewer-copy-content"]');
    expect(button.attributes("aria-label")).toBe("Copy content");
    await button.trigger("click");
    await flushPromises();
    expect(writeText).toHaveBeenCalledWith(BODY);
    expect(wrapper.get('[data-test="file-viewer-content-copied"]').text()).toBe("Copied");
    expect(wrapper.find('[data-test="file-viewer-copied"]').exists()).toBe(false);
  });

  it("copies the unsaved draft while editing, not the saved body", async () => {
    const writeText = stubClipboard(async () => undefined);
    const { wrapper } = await mountViewer();
    await wrapper.get('[data-test="file-viewer-edit"]').trigger("click");
    await flushPromises();
    await wrapper.findComponent(CodeEditor).vm.$emit("update:modelValue", "const draft = true;\n");
    await flushPromises();
    await wrapper.get('[data-test="file-viewer-copy-content"]').trigger("click");
    await flushPromises();
    expect(writeText).toHaveBeenCalledWith("const draft = true;\n");
    expect(wrapper.find('[data-test="file-viewer-content-copied"]').exists()).toBe(true);
  });

  it("copies the full unified diff in diff mode", async () => {
    const writeText = stubClipboard(async () => undefined);
    const { wrapper } = await mountViewer({}, { path: undefined, diffPath: "src/a.ts" });
    const button = wrapper.get('[data-test="file-viewer-copy-content"]');
    expect(button.attributes("aria-label")).toBe("Copy diff");
    await button.trigger("click");
    await flushPromises();
    expect(writeText).toHaveBeenCalledWith(DIFF);
  });

  it("hides the button for binary and empty files", async () => {
    const binary = await mountViewer({ content: "bin\u0000ary", binaryMeta: true });
    expect(binary.wrapper.find('[data-test="file-viewer-copy-content"]').exists()).toBe(false);
    binary.wrapper.unmount();
    const empty = await mountViewer({ content: "" });
    expect(empty.wrapper.find('[data-test="file-viewer-copy-content"]').exists()).toBe(false);
  });

  it("hides the button while the initial load is in flight", async () => {
    const gate = deferred<unknown>();
    const { wrapper } = await mountViewer({
      read: async () => { await gate.promise; return { path: "src/a.ts", content: BODY, revision: 5 }; },
    });
    expect(wrapper.find('[data-test="file-viewer-copy-content"]').exists()).toBe(false);
    gate.resolve(undefined);
    await flushPromises();
    await flushPromises();
    expect(wrapper.find('[data-test="file-viewer-copy-content"]').exists()).toBe(true);
  });

  it("falls back to execCommand and cleans the textarea when the Clipboard API rejects", async () => {
    stubClipboard(async () => { throw new Error("denied"); });
    const exec = vi.fn(() => true);
    Object.defineProperty(document, "execCommand", { configurable: true, value: exec });
    const { wrapper } = await mountViewer();
    document.body.appendChild(wrapper.element as HTMLElement);
    const button = wrapper.get('[data-test="file-viewer-copy-content"]');
    (button.element as HTMLElement).focus();
    expect(document.activeElement).toBe(button.element);
    await button.trigger("click");
    await flushPromises();
    expect(exec).toHaveBeenCalledWith("copy");
    expect(document.querySelector('[data-copy-fallback]')).toBeNull();
    expect(document.activeElement).toBe(button.element);
    expect(wrapper.find('[data-test="file-viewer-content-copied"]').exists()).toBe(true);
  });

  it("shows an honest error and no copied state when both paths fail", async () => {
    stubClipboard(async () => { throw new Error("denied"); });
    Object.defineProperty(document, "execCommand", { configurable: true, value: vi.fn(() => false) });
    const { wrapper } = await mountViewer();
    await wrapper.get('[data-test="file-viewer-copy-content"]').trigger("click");
    await flushPromises();
    expect(wrapper.find('[data-test="file-viewer-content-copied"]').exists()).toBe(false);
    expect(wrapper.get('[data-test="file-viewer-error"]').text()).toContain("Couldn't copy the file contents.");
  });

  it("does not let a late clipboard settle pollute the next file", async () => {
    const gate = deferred<void>();
    stubClipboard(async () => { await gate.promise; });
    const { wrapper } = await mountViewer();
    const click = wrapper.get('[data-test="file-viewer-copy-content"]').trigger("click");
    await wrapper.setProps({ path: "src/b.ts", tabId: "file:src/b.ts" });
    await flushPromises();
    await flushPromises();
    gate.resolve(undefined);
    await click;
    await flushPromises();
    expect(wrapper.find('[data-test="file-viewer-content-copied"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="file-viewer-error"]').exists()).toBe(false);
  });
});
