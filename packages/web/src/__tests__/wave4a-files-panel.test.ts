import { beforeEach, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { flushPromises, mount } from "@vue/test-utils";
import FilesPanel from "../components/FilesPanel.vue";
import { createThreadEngine } from "../thread/store";
import { resetFilesPanelState } from "../lib/files-panel-state";
import { fakeClient, makeWorkspace } from "./thread/helpers";

const scope = { instanceId: "i1", threadId: "t1" };

beforeEach(() => { resetFilesPanelState(); });

function manifest(enabled = true) {
  return {
    id: "plugin-files",
    name: "Files",
    version: "1.0.0",
    enabled,
    revision: 1,
    rpcs: [],
  };
}

function setup(options: { enabled?: boolean; tree?: unknown; search?: unknown } = {}) {
  const tree = options.tree ?? {
    workspaceId: "repo",
    root: "/repo",
    path: "",
    depth: 1,
    entries: [
      { name: "src", relativePath: "src", isDir: true, size: 0, mtime: "2026-01-01T00:00:00.000Z" },
      { name: "README.md", relativePath: "README.md", isDir: false, size: 12, mtime: "2026-01-01T00:00:00.000Z" },
    ],
    skipped: [],
    truncated: false,
  };
  const fake = fakeClient({
    "plugins.list": () => ({ plugins: [manifest(options.enabled ?? true)] }),
    "plugins.set": () => ({ plugin: manifest(true) }),
    "workspaces.list": () => ({ workspaces: [makeWorkspace("w1")] }),
    "plugin.files.tree": (input) => {
      const path = (input as { path?: string }).path ?? "";
      if (path === "src") {
        return { ...tree, path: "src", entries: [{ name: "a.ts", relativePath: "src/a.ts", isDir: false, size: 3, mtime: "" }] };
      }
      return tree;
    },
    "plugin.files.search": () => options.search ?? ({
      workspaceId: "repo",
      query: "a",
      mode: "filename",
      matches: ["src/a.ts"],
      hits: [],
      truncated: false,
    }),
    "plugin.files.rename": () => ({ path: "src/b.ts" }),
    "plugin.files.mkdir": () => ({ path: "docs", created: true, ok: true }),
    "plugin.files.create": () => ({ path: "NOTES.md" }),
    "files.write": () => ({ path: "/repo/NOTES.md", revision: 1 }),
    "plugin.files.download": () => ({ path: "README.md", base64: "aGk=", size: 2, mimeType: "text/plain" }),
  });
  return { fake, store: createThreadEngine(fake.client) };
}

async function mountPanel(options: { enabled?: boolean; tree?: unknown; search?: unknown } = {}) {
  const { fake, store } = setup(options);
  const wrapper = mount(FilesPanel, { props: { store, scope } });
  await flushPromises();
  await flushPromises();
  return { fake, store, wrapper };
}

describe("FilesPanel", () => {
  it("stretches the files panel to fill its file-browser flex container", () => {
    const source = readFileSync(`${process.cwd()}/src/components/FilesPanel.vue`, "utf8");
    const rule = source.match(/\n\.files-panel\s*\{([^}]*)\}/)?.[1] ?? "";
    expect(rule).toContain("flex: 1;");
    expect(rule).toContain("width: 100%;");
    expect(rule).toContain("min-width: 0;");
  });

  it("loads the session workspace root and expands a directory lazily", async () => {
    const { fake, wrapper } = await mountPanel();
    expect(fake.calls.some((call) => call.name === "plugin.files.tree")).toBe(true);
    expect(wrapper.get('[data-test="files-panel"]').text()).toContain("README.md");

    await wrapper.get('[data-test="tree-node-src"] [data-test="tree-row"]').trigger("click");
    await flushPromises();
    expect(wrapper.text()).toContain("a.ts");
    expect(fake.calls.some((call) => call.name === "plugin.files.tree"
      && (call.input as { path?: string }).path === "src")).toBe(true);
  });

  it("opens a file and preserves the line target sent by content search", async () => {
    const { wrapper } = await mountPanel({
      search: {
        workspaceId: "repo",
        query: "needle",
        mode: "content",
        matches: [],
        hits: [{ path: "src/a.ts", line: 7, text: "const needle = 1" }],
        truncated: false,
      },
    });
    await wrapper.get('[data-test="files-search-mode"]').trigger("click");
    await wrapper.get('[data-test="files-search"]').setValue("needle");
    await new Promise((resolve) => setTimeout(resolve, 280));
    await flushPromises();
    await wrapper.get('[data-test="files-hit"]').trigger("click");
    expect(wrapper.emitted("open-file")?.[0]).toEqual([{ path: "src/a.ts", line: 7 }]);
  });

  it("shows a calm disabled state and lets the user enable the plugin", async () => {
    const { fake, wrapper } = await mountPanel({ enabled: false });
    expect(wrapper.find('[data-test="files-disabled"]').exists()).toBe(true);
    await wrapper.get('[data-test="files-enable"]').trigger("click");
    await flushPromises();
    expect(fake.calls.some((call) => call.name === "plugins.set")).toBe(true);
  });

  it("domain off: no gated files RPC fires, and enabling targets the domain id (DEV-022 B)", async () => {
    // Production sequence: the workbench lands the plugin directory
    // (plugins.list) before any pane asks the gate; only then does the
    // strict missing/disabled reading apply. Land it before mounting.
    const { fake, store } = setup({ enabled: false });
    await store.listPlugins();
    await flushPromises();
    const wrapper = mount(FilesPanel, { props: { store, scope } });
    await flushPromises();
    await flushPromises();
    expect(wrapper.find('[data-test="files-disabled"]').exists()).toBe(true);
    const gated = fake.calls.filter((call) => call.name.startsWith("plugin.files.") || call.name.startsWith("plugin.git."));
    expect(gated).toEqual([]);
    await wrapper.get('[data-test="files-enable"]').trigger("click");
    await flushPromises();
    const set = fake.calls.find((call) => call.name === "plugins.set");
    expect(set).toBeTruthy();
    // The dead fragment ids could never re-enable anything in the real
    // 11-domain catalogue; the write must name the domain.
    expect((set!.input as { pluginId: string }).pluginId).toBe("plugin-files");
  });

  it("creates a folder at the workspace root", async () => {
    const { fake, wrapper } = await mountPanel();
    await wrapper.get('[data-test="files-root-new"]').trigger("click");
    await wrapper.get('[data-test="files-root-new-folder"]').trigger("click");
    await wrapper.get('[data-test="files-root-name"]').setValue("docs");
    await wrapper.get('[data-test="files-root-name"]').trigger("keydown", { key: "Enter" });
    await flushPromises();
    expect(fake.calls.find((call) => call.name === "plugin.files.mkdir")?.input).toMatchObject({ path: "docs" });

    await wrapper.get('[data-test="files-root-new"]').trigger("click");
    await wrapper.get('[data-test="files-root-new-file"]').trigger("click");
    await wrapper.get('[data-test="files-root-name"]').setValue("NOTES.md");
    await wrapper.get('[data-test="files-root-name"]').trigger("keydown", { key: "Enter" });
    await flushPromises();
    expect(fake.calls.find((call) => call.name === "plugin.files.create")?.input).toMatchObject({
      workspaceId: "repo",
      path: "NOTES.md",
      content: "",
    });
    expect(fake.calls.some((call) => call.name === "files.write")).toBe(false);
  });

  it("refreshes the parent directory and reports a rename for open tabs", async () => {
    const { fake, wrapper } = await mountPanel();
    await wrapper.get('[data-test="tree-more-README.md"]').trigger("click");
    const rename = wrapper.findAll('[data-test="tree-menu"] button').find((button) => button.text().includes("Rename"));
    expect(rename).toBeTruthy();
    await rename!.trigger("click");
    await wrapper.get('[data-test="inline-name"]').setValue("GUIDE.md");
    await wrapper.get('[data-test="inline-name"]').trigger("keydown", { key: "Enter" });
    await flushPromises();

    expect(fake.calls.some((call) => call.name === "plugin.files.rename")).toBe(true);
    expect(wrapper.emitted("renamed-path")?.[0]).toEqual([{ from: "README.md", to: "src/b.ts" }]);
  });

  it("switches to the Git tab and asks the dialog-free panel to open a diff", async () => {
    const fake = fakeClient({
      "plugins.list": () => ({ plugins: [manifest(true), { id: "plugin-files", name: "Git", version: "1.0.0", enabled: true, revision: 1, rpcs: [] }] }),
      "workspaces.list": () => ({ workspaces: [makeWorkspace("w1")] }),
      "plugin.files.tree": () => ({ workspaceId: "repo", root: "/repo", path: "", depth: 1, entries: [], skipped: [], truncated: false }),
      "plugin.git.status": () => ({
        workspaceId: "repo", branch: "main", detached: false, ahead: 0, behind: 0,
        staged: [], unstaged: ["src/a.ts"], untracked: [], conflicted: [],
        files: [{ path: "src/a.ts", index: " ", worktree: "M", conflicted: false }], truncated: false,
      }),
      "plugin.git.branches": () => ({ current: "main", branches: ["main"] }),
    });
    const store = createThreadEngine(fake.client);
    const wrapper = mount(FilesPanel, { props: { store, scope } });
    await flushPromises();
    await flushPromises();
    await wrapper.get('[data-test="changes-tab"]').trigger("click");
    await flushPromises();
    await wrapper.get('[data-test="git-file"]').trigger("click");
    expect(wrapper.emitted("open-diff")?.[0]).toEqual([{ path: "src/a.ts" }]);
  });
});
