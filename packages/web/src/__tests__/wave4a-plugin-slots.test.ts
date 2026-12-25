import { describe, expect, it } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import FilesPanel from "../components/FilesPanel.vue";
import FileViewer from "../components/FileViewer.vue";
import PluginSlot from "../thread/PluginSlot.vue";
import { PluginUIHost, PLUGIN_UI_HOST_KEY, type WebPluginManifest } from "../thread/plugin-ui";
import { createThreadEngine } from "../thread/store";
import {
  fakeClient,
  makeWorkspace,
  officialPluginManifests,
} from "./thread/helpers";

const scope = { instanceId: "i1", threadId: "t1" };

function setup() {
  const fake = fakeClient({
    "plugins.list": () => ({ plugins: officialPluginManifests() }),
    "workspaces.list": () => ({ workspaces: [makeWorkspace("w1")] }),
    "plugin.files.tree": () => ({
      workspaceId: "repo", root: "/repo", path: "", depth: 1,
      entries: [{ name: "README.md", relativePath: "README.md", isDir: false, size: 3, mtime: "" }],
      skipped: [], truncated: false,
    }),
    "files.read": () => ({ path: "/repo/README.md", content: "hi\n", revision: 1 }),
    "plugin.git.status": () => ({
      workspaceId: "repo", branch: "main", detached: false, ahead: 0, behind: 0,
      staged: [], unstaged: [], untracked: [], conflicted: [], files: [], truncated: false,
    }),
    "plugin.git.branches": () => ({ current: "main", branches: ["main"] }),
  });
  return { fake, store: createThreadEngine(fake.client) };
}

async function hostWithSlots(store: ReturnType<typeof createThreadEngine>) {
  const host = new PluginUIHost({
    store,
    safeMode: false,
    getState: () => ({ safeMode: false, activeScope: scope, activeView: null, locale: "en", theme: "dark" }),
    loadModule: async () => ({
      activate(ui) {
        ui.slot("files.toolbar", (el) => {
          const button = document.createElement("button");
          button.dataset.test = "plugin-files-toolbar";
          button.textContent = "Custom file action";
          el.append(button);
        });
        ui.slot("git.toolbar", (el) => {
          const button = document.createElement("button");
          button.dataset.test = "plugin-files-toolbar";
          button.textContent = "Custom git action";
          el.append(button);
        });
        ui.slot("editor.toolbar", (el) => {
          const button = document.createElement("button");
          button.dataset.test = "plugin-editor-toolbar";
          button.textContent = "Custom editor action";
          el.append(button);
        });
        ui.override("editor.preview", (el) => {
          const preview = document.createElement("div");
          preview.dataset.test = "plugin-editor-preview";
          preview.textContent = "Custom preview";
          el.append(preview);
        });
        ui.override("center.tabs", (el) => {
          const tabs = document.createElement("div");
          tabs.dataset.test = "plugin-center-tabs";
          tabs.textContent = "Custom tabs";
          el.append(tabs);
        });
      },
    }),
  });
  const manifest: WebPluginManifest = {
    id: "wave4a-fixture",
    name: "Wave 4A fixture",
    version: "1.0.0",
    enabled: true,
    revision: 1,
    webRevision: 1,
    webAssetUrl: "/plugin.js",
    rpcs: [],
  };
  await host.sync([manifest]);
  await flushPromises();
  return host;
}

describe("Wave 4A plugin extension points", () => {
  it("appends files.toolbar and git.toolbar actions", async () => {
    const { store } = setup();
    const host = await hostWithSlots(store);
    await store.loadWorkspaces(scope);
    const wrapper = mount(FilesPanel, {
      props: { store, scope },
      global: { provide: { [PLUGIN_UI_HOST_KEY]: host } },
    });
    await flushPromises();
    await flushPromises();
    expect(wrapper.find('[data-test="plugin-files-toolbar"]').exists()).toBe(true);

    await wrapper.get('[data-test="changes-tab"]').trigger("click");
    await flushPromises();
    expect(wrapper.find('[data-test="plugin-files-toolbar"]').exists()).toBe(true);
  });

  it("appends editor.toolbar controls and lets editor.preview replace the editor", async () => {
    const { store } = setup();
    const host = await hostWithSlots(store);
    await store.loadWorkspaces(scope);
    const wrapper = mount(FileViewer, {
      props: { store, scope, path: "README.md", tabId: "file:README.md" },
      global: { provide: { [PLUGIN_UI_HOST_KEY]: host } },
    });
    await flushPromises();
    await flushPromises();
    expect(wrapper.find('[data-test="plugin-editor-toolbar"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="plugin-editor-preview"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="code-editor"]').exists()).toBe(false);
  });

  it("lets a center.tabs override hide the native tab strip", async () => {
    const { store } = setup();
    const host = await hostWithSlots(store);
    const wrapper = mount(PluginSlot, {
      props: { name: "center.tabs", replace: true },
      slots: { default: '<div data-test="native-center-tabs">native</div>' },
      global: { provide: { [PLUGIN_UI_HOST_KEY]: host } },
    });
    await flushPromises();
    expect(wrapper.find('[data-test="plugin-center-tabs"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="native-center-tabs"]').exists()).toBe(false);
  });
});
