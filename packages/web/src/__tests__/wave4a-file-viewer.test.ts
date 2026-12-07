import { beforeEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import FileViewer from "../components/FileViewer.vue";
import CodeEditor from "../components/CodeEditor.vue";
import { createThreadEngine } from "../thread/store";
import { fakeClient, makeWorkspace } from "./thread/helpers";
import { clearAllCenterTabs, centerSessionKey, openCenterFile } from "../lib/center-tabs";

const scope = { instanceId: "i1", threadId: "t1" };
const root = "/repo";

vi.mock("../lib/use-confirm", () => ({
  confirm: vi.fn().mockResolvedValue(true),
}));

beforeEach(() => {
  clearAllCenterTabs();
});

function setup(options: {
  content?: string;
  binary?: boolean;
  write?: (input: unknown) => unknown;
  diff?: string;
} = {}) {
  const fake = fakeClient({
    "workspaces.list": () => ({ workspaces: [makeWorkspace("w1")] }),
    "files.read": () => ({ path: `${root}/src/a.ts`, content: options.content ?? "const a = 1;\n", revision: 5 }),
    "files.write": options.write ?? (() => ({ path: `${root}/src/a.ts`, revision: 6 })),
    "plugin.files.tree": () => ({
      workspaceId: "repo",
      root,
      path: "src",
      depth: 1,
      entries: [{
        name: "a.ts",
        relativePath: "src/a.ts",
        isDir: false,
        size: (options.content ?? "const a = 1;\n").length,
        mtime: "2026-01-01T00:00:00.000Z",
        mtimeMs: 5,
        isBinary: options.binary === true,
      }],
      skipped: [],
      truncated: false,
    }),
    "plugin.files.download": () => ({ path: "src/a.ts", base64: "YQ==", size: 1, mimeType: "text/plain" }),
    "plugin.git.diff": () => ({
      diff: options.diff ?? "@@ -1 +1,2 @@\n-const a = 1;\n+const a = 2;\n+const b = 3;\n",
      path: "src/a.ts",
      staged: false,
      truncated: false,
    }),
  });
  return { fake, store: createThreadEngine(fake.client) };
}

async function mountViewer(options: Parameters<typeof setup>[0] = {}, props: Record<string, unknown> = {}) {
  const { fake, store } = setup(options);
  await store.loadWorkspaces(scope);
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

describe("FileViewer", () => {
  it("loads a text file with the Core RPC and enters edit mode", async () => {
    const { fake, wrapper } = await mountViewer();
    expect(fake.calls.some((call) => call.name === "files.read")).toBe(true);
    expect(wrapper.findComponent(CodeEditor).props("modelValue")).toContain("const a = 1;");
    expect(wrapper.find('[data-test="file-viewer-edit"]').exists()).toBe(true);

    await wrapper.get('[data-test="file-viewer-edit"]').trigger("click");
    await wrapper.findComponent(CodeEditor).vm.$emit("update:modelValue", "const a = 2;\n");
    await flushPromises();
    expect(wrapper.find('[data-test="file-viewer-dirty"]').exists()).toBe(true);
    expect(wrapper.emitted("dirty")?.some((entry) => entry[0] === true)).toBe(true);
  });

  it("saves with the read revision and reports a fresh revision", async () => {
    const { fake, wrapper } = await mountViewer();
    await wrapper.get('[data-test="file-viewer-edit"]').trigger("click");
    await wrapper.findComponent(CodeEditor).vm.$emit("update:modelValue", "const a = 2;\n");
    await wrapper.get('[data-test="file-viewer-save"]').trigger("click");
    await flushPromises();

    const write = fake.calls.find((call) => call.name === "files.write");
    expect(write?.input).toMatchObject({
      instanceId: "i1",
      path: "/repo/src/a.ts",
      content: "const a = 2;\n",
      expectedRevision: 5,
    });
    expect(wrapper.find('[data-test="file-viewer-dirty"]').exists()).toBe(false);
    expect(wrapper.emitted("saved")?.[0]).toEqual(["src/a.ts"]);
  });

  it("offers reload and overwrite when the file changed on disk", async () => {
    let writes = 0;
    const { fake, wrapper } = await mountViewer({
      write: () => {
        writes += 1;
        if (writes === 1) throw { code: "stale-write", message: "stale-write" };
        return { path: `${root}/src/a.ts`, revision: 8 };
      },
    });
    await wrapper.get('[data-test="file-viewer-edit"]').trigger("click");
    await wrapper.findComponent(CodeEditor).vm.$emit("update:modelValue", "mine\n");
    await wrapper.get('[data-test="file-viewer-save"]').trigger("click");
    await flushPromises();
    expect(wrapper.find('[data-test="file-viewer-error"]').text()).toContain("changed on disk");
    expect(wrapper.find('[data-test="file-viewer-overwrite"]').exists()).toBe(true);

    await wrapper.get('[data-test="file-viewer-overwrite"]').trigger("click");
    await flushPromises();
    const lastWrite = fake.calls.filter((call) => call.name === "files.write").at(-1);
    expect(lastWrite?.input).not.toHaveProperty("expectedRevision");
  });

  it("preserves an unsaved draft while its tab stays open", async () => {
    openCenterFile(centerSessionKey("i1", "t1"), "src/a.ts");
    const first = await mountViewer();
    await first.wrapper.get('[data-test="file-viewer-edit"]').trigger("click");
    await first.wrapper.findComponent(CodeEditor).vm.$emit("update:modelValue", "draft text\n");
    await flushPromises();
    first.wrapper.unmount();

    const second = await mountViewer();
    await flushPromises();
    expect(second.wrapper.find('[data-test="file-viewer-dirty"]').exists()).toBe(true);
    expect(second.wrapper.findComponent(CodeEditor).props("modelValue")).toBe("draft text\n");
  });

  it("shows binary files as a download instead of an editor", async () => {
    const { wrapper } = await mountViewer({ binary: true });
    expect(wrapper.find('[data-test="file-viewer-binary"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="code-editor"]').exists()).toBe(false);
  });

  it("renders a unified Git diff with add and delete rows", async () => {
    const { wrapper } = await mountViewer({}, { path: undefined, diffPath: "src/a.ts", tabId: "diff:src/a.ts" });
    expect(wrapper.find('[data-test="file-viewer-diff"]').exists()).toBe(true);
    expect(wrapper.text()).toContain("const a = 1;");
    expect(wrapper.text()).toContain("const b = 3;");
    expect(wrapper.findAll(".diff-row.add").length).toBe(2);
    expect(wrapper.findAll(".diff-row.del").length).toBe(1);
  });
});
