import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import type { Thread } from "@ganglion/xacpx-relay-protocol";
import FilesPanel from "../../components/FilesPanel.vue";
import FileViewer from "../../components/FileViewer.vue";
import CodeEditor from "../../components/CodeEditor.vue";
import { createThreadEngine } from "../../thread/store";
import { clearAllCenterTabs } from "../../lib/center-tabs";
import { resetFilesPanelState } from "../../lib/files-panel-state";
import { deferred, fakeClient, makeThread, makeWorkspace } from "./helpers";

const scope = { instanceId: "i1", threadId: "t1" };
const secondScope = { instanceId: "i1", threadId: "t2" };
const root = "/repo";

const tree = {
  workspaceId: "repo",
  root,
  path: "",
  depth: 1,
  entries: [
    { name: "src", relativePath: "src", isDir: true, size: 0, mtime: "2026-01-01T00:00:00.000Z" },
    { name: "README.md", relativePath: "README.md", isDir: false, size: 12, mtime: "2026-01-01T00:00:00.000Z" },
  ],
  skipped: [],
  truncated: false,
};

function manifest() {
  return {
    id: "plugin-files-explorer",
    name: "Files",
    version: "1.0.0",
    enabled: true,
    revision: 1,
    rpcs: [],
  };
}

function panelStore(options: {
  thread?: Partial<Thread>;
  workspaces?: ReturnType<typeof makeWorkspace>[];
  tree?: (input: unknown) => unknown;
  search?: (input: unknown) => unknown;
} = {}) {
  const fake = fakeClient({
    "plugins.list": () => ({ plugins: [manifest()] }),
    "workspaces.list": () => ({ workspaces: options.workspaces ?? [makeWorkspace("w1")] }),
    "plugin.files.tree": options.tree ?? (() => tree),
    "plugin.files.search": options.search ?? (() => ({
      workspaceId: "repo",
      query: "needle",
      mode: "filename",
      matches: ["src/a.ts"],
      hits: [],
      truncated: false,
    })),
  });
  const store = createThreadEngine(fake.client);
  store.ensurePane(scope).thread = makeThread({
    id: "t1",
    workspaceId: "w1",
    ...options.thread,
  });
  return { fake, store };
}

async function mountPanel(options: Parameters<typeof panelStore>[0] = {}, props: Record<string, unknown> = {}) {
  const { fake, store } = panelStore(options);
  const wrapper = mount(FilesPanel, { props: { store, scope, ...props } });
  await flushPromises();
  await flushPromises();
  return { fake, store, wrapper };
}

const clipboardDescriptor = Object.getOwnPropertyDescriptor(navigator, "clipboard");
const execCommandDescriptor = Object.getOwnPropertyDescriptor(document, "execCommand");

beforeEach(() => {
  resetFilesPanelState();
});

afterEach(() => {
  clearAllCenterTabs();
  vi.restoreAllMocks();
  if (clipboardDescriptor) Object.defineProperty(navigator, "clipboard", clipboardDescriptor);
  else Reflect.deleteProperty(navigator, "clipboard");
  if (execCommandDescriptor) Object.defineProperty(document, "execCommand", execCommandDescriptor);
  else Reflect.deleteProperty(document, "execCommand");
});

async function viewerStore(options: {
  read?: (input: unknown) => unknown;
  write?: (input: unknown) => unknown;
  diff?: string;
} = {}) {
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
        isBinary: false,
      }],
      skipped: [],
      truncated: false,
    }),
    "files.read": options.read ?? ((input) => ({
      path: (input as { path: string }).path,
      content: "const a = 1;\n",
      revision: 5,
    })),
    "files.write": options.write ?? (() => ({ path: `${root}/src/a.ts`, revision: 6 })),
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
  return { fake, store };
}

async function mountViewer(
  options: Parameters<typeof viewerStore>[0] = {},
  props: Record<string, unknown> = {},
) {
  const { fake, store } = await viewerStore(options);
  const wrapper = mount(FileViewer, {
    props: {
      store,
      scope,
      path: "src/a.ts",
      tabId: "file:src/a.ts",
      ...props,
    },
  });
  await flushPromises();
  await flushPromises();
  return { fake, store, wrapper };
}

describe("FilesPanel workspace and search polish", () => {
  it("shows a compact private workspace badge from Bot settings, localized in place", async () => {
    const privateSetup = await mountPanel({
      thread: { settings: { botWorkspace: { managed: true, workspaceId: "w1", path: "/repo", name: "repo" } } },
    });
    const badge = privateSetup.wrapper.get('[data-test="files-private-workspace"]');
    expect(badge.text()).toContain("Private workspace");
    expect(badge.attributes("title")).toContain("Only this Bot");

    await privateSetup.wrapper.setProps({ locale: "zh-CN" });
    expect(privateSetup.wrapper.get('[data-test="files-private-workspace"]').text()).toContain("专属工作区");
    expect(privateSetup.wrapper.get('[data-test="files-private-workspace"]').attributes("title")).toContain("仅这个 Bot");

    const publicSetup = await mountPanel();
    expect(publicSetup.wrapper.find('[data-test="files-private-workspace"]').exists()).toBe(false);

    const nestedSetup = await mountPanel({ thread: { settings: { botDedicatedWorkspace: { managed: true } } } });
    expect(nestedSetup.wrapper.find('[data-test="files-private-workspace"]').exists()).toBe(true);
  });

  it("clears search with one click or Escape, but never while an IME is composing", async () => {
    const { wrapper } = await mountPanel();
    const input = wrapper.get('[data-test="files-search"]');
    await input.setValue("needle");
    expect(wrapper.find('[data-test="files-search-clear"]').exists()).toBe(true);

    await input.trigger("compositionstart");
    await input.trigger("keydown", { key: "Escape" });
    expect((input.element as HTMLInputElement).value).toBe("needle");

    await input.trigger("compositionend");
    await input.trigger("keydown", { key: "Escape" });
    expect((input.element as HTMLInputElement).value).toBe("");
    expect(wrapper.find('[data-test="files-search-clear"]').exists()).toBe(false);
  });

  it("shows an actionable empty state when a search has no matches and resets it in place", async () => {
    const { wrapper } = await mountPanel({
      search: () => ({
        workspaceId: "repo",
        query: "missing",
        mode: "filename",
        matches: [],
        hits: [],
        truncated: false,
      }),
    });
    const input = wrapper.get('[data-test="files-search"]');
    await input.setValue("missing");
    await new Promise((resolve) => setTimeout(resolve, 300));
    await flushPromises();

    const empty = wrapper.get('[data-test="files-search-empty"]');
    expect(empty.text()).toContain("No matching files");
    await empty.get('[data-test="files-search-reset"]').trigger("click");
    await flushPromises();

    expect((input.element as HTMLInputElement).value).toBe("");
    expect(wrapper.find('[data-test="files-search-empty"]').exists()).toBe(false);

    await wrapper.get('[data-test="files-search-mode"]').trigger("click");
    await input.setValue("missing");
    await new Promise((resolve) => setTimeout(resolve, 300));
    await flushPromises();
    expect(wrapper.get('[data-test="files-search-empty"]').text()).toContain("No matches in files");
    await wrapper.get('[data-test="files-search-reset"]').trigger("click");
    await flushPromises();
    expect(wrapper.find('[data-test="files-search-empty"]').exists()).toBe(false);
  });

  it("keeps a failed tree load in place with a retry that reloads the folder", async () => {
    let failing = true;
    const { fake, wrapper } = await mountPanel({
      tree: () => {
        if (failing) throw Object.assign(new Error("files are offline"), { code: "files-unavailable" });
        return tree;
      },
    });

    expect(wrapper.get('[data-test="files-error"]').text()).toContain("files are offline");
    expect(wrapper.get('[data-test="files-retry"]').text()).toBe("Retry");
    failing = false;
    const calls = fake.calls.filter((call) => call.name === "plugin.files.tree").length;
    await wrapper.get('[data-test="files-retry"]').trigger("click");
    await flushPromises();
    await flushPromises();

    expect(wrapper.find('[data-test="files-error"]').exists()).toBe(false);
    expect(wrapper.get('[data-test="files-tree"]').text()).toContain("README.md");
    expect(fake.calls.filter((call) => call.name === "plugin.files.tree").length).toBeGreaterThan(calls);
  });

  it("drops a late tree response after the session switches workspace", async () => {
    const oldTree = deferred<unknown>();
    const workspaces = [makeWorkspace("w1"), makeWorkspace("w2", { name: "other", cwd: "/other" })];
    const { fake, store, wrapper } = await mountPanel({
      workspaces,
      tree: (input) => {
        if ((input as { workspaceId?: string }).workspaceId === "repo") return oldTree.promise;
        return {
          ...tree,
          workspaceId: "other",
          root: "/other",
          entries: [{ name: "new.ts", relativePath: "new.ts", isDir: false, size: 1, mtime: "" }],
        };
      },
    });
    expect(fake.calls.some((call) => call.name === "plugin.files.tree"
      && (call.input as { workspaceId?: string }).workspaceId === "repo")).toBe(true);

    store.ensurePane(secondScope).thread = makeThread({ id: "t2", workspaceId: "w2" });
    await wrapper.setProps({ scope: secondScope });
    await flushPromises();
    await flushPromises();
    expect(wrapper.get('[data-test="files-tree"]').text()).toContain("new.ts");

    oldTree.resolve({
      ...tree,
      entries: [{ name: "old.ts", relativePath: "old.ts", isDir: false, size: 1, mtime: "" }],
    });
    await flushPromises();
    expect(wrapper.text()).not.toContain("old.ts");
    expect(wrapper.get('[data-test="files-tree"]').text()).toContain("new.ts");
  });
});

describe("FileViewer path, copy, save, and load polish", () => {
  it("renders a readable breadcrumb and copies the absolute path", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });
    const exec = vi.fn(() => true);
    Object.defineProperty(document, "execCommand", { configurable: true, value: exec });

    const { wrapper } = await mountViewer({}, { path: "src/features/a-very-long-folder-name/a.ts" });
    const parts = wrapper.findAll('[data-test="file-viewer-path"] .file-viewer-path-segment');
    expect(parts.map((part) => part.text())).toEqual(["src", "features", "a-very-long-folder-name", "a.ts"]);
    expect(parts.at(-1)?.classes()).toContain("name");
    expect(wrapper.get('[data-test="file-viewer-path"]').attributes("title")).toBe("src/features/a-very-long-folder-name/a.ts");

    await wrapper.get('[data-test="file-viewer-copy-path"]').trigger("click");
    await flushPromises();
    expect(writeText).toHaveBeenCalledWith("/repo/src/features/a-very-long-folder-name/a.ts");
    expect(wrapper.get('[data-test="file-viewer-copied"]').text()).toBe("Copied");
    expect(exec).not.toHaveBeenCalled();
  });

  it("falls back to a temporary textarea when the clipboard API is unavailable", async () => {
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: vi.fn().mockRejectedValue(new Error("denied")) },
    });
    const exec = vi.fn(() => true);
    Object.defineProperty(document, "execCommand", { configurable: true, value: exec });

    const { wrapper } = await mountViewer();
    await wrapper.get('[data-test="file-viewer-copy-path"]').trigger("click");
    await flushPromises();
    expect(exec).toHaveBeenCalledWith("copy");
    expect(document.querySelector('[data-copy-fallback]')).toBeNull();
    expect(wrapper.get('[data-test="file-viewer-copied"]').text()).toBe("Copied");
  });

  it("clears the copied timer when the viewer unmounts", async () => {
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: vi.fn().mockResolvedValue(undefined) },
    });
    const { wrapper } = await mountViewer();
    const timerIds: number[] = [];
    const nativeSetTimeout = globalThis.setTimeout;
    vi.spyOn(globalThis, "setTimeout").mockImplementation(((callback: TimerHandler, delay?: number, ...args: unknown[]) => {
      const id = nativeSetTimeout(callback, delay, ...args) as unknown as number;
      if (delay === 1600) timerIds.push(id);
      return id;
    }) as typeof setTimeout);
    const clear = vi.spyOn(globalThis, "clearTimeout");

    await wrapper.get('[data-test="file-viewer-copy-path"]').trigger("click");
    await flushPromises();
    expect(timerIds).toHaveLength(1);
    wrapper.unmount();
    expect(clear).toHaveBeenCalledWith(timerIds[0]);
  });

  it("shows saving status, disables duplicate saves, and clears dirty only after success", async () => {
    const write = deferred<unknown>();
    const { fake, wrapper } = await mountViewer({ write: () => write.promise });
    await wrapper.get('[data-test="file-viewer-edit"]').trigger("click");
    await wrapper.findComponent(CodeEditor).vm.$emit("update:modelValue", "const a = 2;\n");
    await wrapper.get('[data-test="file-viewer-save"]').trigger("click");
    await flushPromises();

    const saveButton = wrapper.get('[data-test="file-viewer-save"]');
    expect((saveButton.element as HTMLButtonElement).disabled).toBe(true);
    expect(wrapper.get('[data-test="file-viewer-saving"]').text()).toContain("Saving");
    await saveButton.trigger("click");
    await flushPromises();
    expect(fake.calls.filter((call) => call.name === "files.write")).toHaveLength(1);

    write.resolve({ path: `${root}/src/a.ts`, revision: 6 });
    await flushPromises();
    expect(wrapper.find('[data-test="file-viewer-saving"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="file-viewer-dirty"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="file-viewer-save"]').exists()).toBe(false);
  });

  it("keeps the unsaved edit in place when a save fails", async () => {
    const { wrapper } = await mountViewer({
      write: () => { throw Object.assign(new Error("writes are disabled"), { code: "files-write-disabled" }); },
    });
    await wrapper.get('[data-test="file-viewer-edit"]').trigger("click");
    await wrapper.findComponent(CodeEditor).vm.$emit("update:modelValue", "const kept = true;\n");
    await wrapper.get('[data-test="file-viewer-save"]').trigger("click");
    await flushPromises();

    expect(wrapper.get('[data-test="file-viewer-error"]').text()).toContain("Editing is disabled");
    expect(wrapper.find('[data-test="file-viewer-dirty"]').exists()).toBe(true);
    expect(wrapper.get('[data-test="file-viewer-unsaved"]').text()).toContain("Unsaved");
    expect(wrapper.findComponent(CodeEditor).props("modelValue")).toBe("const kept = true;\n");
    expect(wrapper.findComponent(CodeEditor).props("editable")).toBe(true);
    expect((wrapper.get('[data-test="file-viewer-save"]').element as HTMLButtonElement).disabled).toBe(false);
  });

  it("ignores a read response that arrives after switching files", async () => {
    const oldRead = deferred<unknown>();
    const { wrapper } = await mountViewer({
      read: (input) => {
        const path = (input as { path: string }).path;
        if (path.endsWith("/a.ts")) return oldRead.promise;
        return { path, content: "const b = 2;\n", revision: 8 };
      },
    });
    await wrapper.setProps({ path: "src/b.ts", tabId: "file:src/b.ts" });
    await flushPromises();
    await flushPromises();
    expect(wrapper.findComponent(CodeEditor).props("modelValue")).toBe("const b = 2;\n");

    oldRead.resolve({ path: `${root}/src/a.ts`, content: "const a = 1;\n", revision: 5 });
    await flushPromises();
    await flushPromises();
    expect(wrapper.findComponent(CodeEditor).props("modelValue")).toBe("const b = 2;\n");
  });
});
