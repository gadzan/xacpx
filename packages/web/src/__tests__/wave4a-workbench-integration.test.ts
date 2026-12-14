import { describe, expect, it, afterEach } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import WorkbenchShell from "../thread/WorkbenchShell.vue";
import { createThreadEngine } from "../thread/store";
import { fakeClient, makeRuntimeStatus, makeThread, makeWorkspace } from "./thread/helpers";
import { clearAllCenterTabs } from "../lib/center-tabs";
import { resetRightSidebarStore } from "../thread/right-sidebar";

afterEach(() => {
  clearAllCenterTabs();
  for (const key of Object.keys(localStorage)) {
    if (key === "xacpx.rightSidebar.v1" || key.startsWith("xacpx.rightSidebar.v1.")) localStorage.removeItem(key);
  }
  resetRightSidebarStore();
});

function manifest(id: string, name: string) {
  return { id, name, version: "1.0.0", enabled: true, revision: 1, rpcs: [] };
}

function setup() {
  const fake = fakeClient({
    "remote.instances.list": () => ({ instances: [makeRuntimeStatus("i1")] }),
    "threads.list": () => ({ items: [makeThread({ id: "t1", title: "Ship", workspaceId: "w1", executionInstanceId: "i1" })] }),
    "workspaces.list": () => ({ workspaces: [makeWorkspace("w1")] }),
    "plugins.list": () => ({ plugins: [manifest("plugin-files-explorer", "Files"), manifest("plugin-git", "Git")] }),
    "plugin.files.tree": () => ({
      workspaceId: "repo",
      root: "/repo",
      path: "",
      depth: 1,
      entries: [{ name: "README.md", relativePath: "README.md", isDir: false, size: 12, mtime: "2026-01-01T00:00:00.000Z" }],
      skipped: [],
      truncated: false,
    }),
    "files.read": () => ({ path: "/repo/README.md", content: "# Hello\n", revision: 5 }),
    "files.write": () => ({ path: "/repo/README.md", revision: 6 }),
    "plugin.files.download": () => ({ path: "README.md", base64: "aGk=", size: 2, mimeType: "text/plain" }),
    "plugin.git.status": () => ({
      workspaceId: "repo", branch: "main", detached: false, ahead: 0, behind: 0,
      staged: [], unstaged: [], untracked: [], conflicted: [], files: [], truncated: false,
    }),
    "plugin.git.branches": () => ({ current: "main", branches: ["main"] }),
  });
  return { fake, store: createThreadEngine(fake.client) };
}

async function mountShell() {
  clearAllCenterTabs();
  const { fake, store } = setup();
  const wrapper = mount(WorkbenchShell, {
    props: {
      store,
      initialPanes: [{ instanceId: "i1", threadId: "t1" }],
      autoLoad: false,
    },
  });
  await flushPromises();
  await flushPromises();
  return { fake, store, wrapper };
}

describe("WorkbenchShell Wave 4A integration", () => {
  it("opens the files rail, opens a file in a center tab, and returns to chat", async () => {
    const { fake, wrapper } = await mountShell();
    await wrapper.get('[data-test="workbench-files-toggle"]').trigger("click");
    await flushPromises();
    await flushPromises();
    expect(wrapper.find('[data-test="files-panel"]').exists()).toBe(true);
    expect(fake.calls.some((call) => call.name === "plugin.files.tree")).toBe(true);

    await wrapper.get('[data-test="tree-row"][data-path="README.md"]').trigger("click");
    await flushPromises();
    await flushPromises();
    expect(wrapper.find('[data-test="file-viewer"]').exists()).toBe(true);
    expect(wrapper.get('[data-test="center-tab-file"]').classes()).toContain("active");
    expect(wrapper.find('[data-test="workbench-pane-0"]').exists()).toBe(false);

    await wrapper.get('[data-test="center-tab-chat"] .center-tab-main').trigger("click");
    await flushPromises();
    expect(wrapper.find('[data-test="file-viewer"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="workbench-pane-0"]').exists()).toBe(true);
  });

  it("closes the files rail from its own close button", async () => {
    const { wrapper } = await mountShell();
    await wrapper.get('[data-test="workbench-files-toggle"]').trigger("click");
    await flushPromises();
    expect(wrapper.find('[data-test="files-panel"]').exists()).toBe(true);
    await wrapper.get('[data-test="files-close"]').trigger("click");
    await flushPromises();
    expect(wrapper.find('[data-test="workbench-files"]').exists()).toBe(false);
  });

  it("keeps the file tab open when the viewer is hidden and reopens it without a new tab", async () => {
    const { wrapper } = await mountShell();
    await wrapper.get('[data-test="workbench-files-toggle"]').trigger("click");
    await flushPromises();
    await flushPromises();
    await wrapper.get('[data-test="tree-row"][data-path="README.md"]').trigger("click");
    await flushPromises();
    expect(wrapper.findAll('[data-test="center-tab-file"]')).toHaveLength(1);

    await wrapper.get('[data-test="center-tab-chat"] .center-tab-main').trigger("click");
    await wrapper.get('[data-test="center-tab-file"] .center-tab-main').trigger("click");
    await flushPromises();
    expect(wrapper.find('[data-test="file-viewer"]').exists()).toBe(true);
    expect(wrapper.findAll('[data-test="center-tab-file"]')).toHaveLength(1);
  });
});
