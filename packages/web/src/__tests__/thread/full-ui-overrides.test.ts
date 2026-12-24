import { describe, expect, it } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import CommandPalette from "../../components/CommandPalette.vue";
import NeedsYouInbox from "../../components/NeedsYouInbox.vue";
import ScheduledTasksPanel from "../../components/ScheduledTasksPanel.vue";
import ManageInstanceDialog from "../../components/ManageInstanceDialog.vue";
import WorkspacesManager from "../../components/WorkspacesManager.vue";
import ThreadDialog from "../../thread/ThreadDialog.vue";
import ThreadHeader from "../../thread/ThreadHeader.vue";
import ThreadComposer from "../../components/ThreadComposer.vue";
import FilesPanel from "../../components/FilesPanel.vue";
import GitChangesPanel from "../../components/GitChangesPanel.vue";
import ThreadTerminal from "../../thread/ThreadTerminal.vue";
import ThreadDesktop from "../../thread/ThreadDesktop.vue";
import BotEmptyState from "../../components/BotEmptyState.vue";
import GroupMemberPanel from "../../components/GroupMemberPanel.vue";
import RoundStrip from "../../components/RoundStrip.vue";
import { PluginUIHost, PLUGIN_UI_HOST_KEY, type PluginRenderContext, type WebPluginManifest } from "../../thread/plugin-ui";
import { createThreadEngine, type ThreadEngine } from "../../thread/store";
import { KIND_ADAPTERS } from "../../thread/kind-adapters";
import { ThreadRpcError } from "../../thread/client";
import {
  fakeClient,
  makeThread,
  makeWorkspace,
  officialPluginManifests,
} from "./helpers";

const scope = { instanceId: "i1", threadId: "t1" };
const renderedContexts = new Map<string, PluginRenderContext>();
const provide = (host: PluginUIHost) => ({ [PLUGIN_UI_HOST_KEY]: host });

function manifest(): WebPluginManifest {
  return {
    id: "full-ui-fixture",
    name: "Full UI fixture",
    version: "1.0.0",
    enabled: true,
    revision: 1,
    webRevision: 1,
    webAssetUrl: "/plugin.js",
    rpcs: [],
  };
}

async function engine(): Promise<ThreadEngine> {
  const fake = fakeClient({
    "remote.instances.list": () => ({ instances: [{ instanceId: "i1", online: true, capabilities: [], name: "Local" }] }),
    "threads.list": () => ({ items: [makeThread({ id: "t1", title: "Thread", workspaceId: "w1" })] }),
    "remote.agents.list": () => ({ agents: [{ name: "codex", driver: "codex" }] }),
    "workspaces.list": () => ({ workspaces: [makeWorkspace("w1")] }),
    "plugins.list": () => ({ plugins: officialPluginManifests() }),
    "runtime.models.get": () => ({ models: [], efforts: {}, commands: {} }),
    "runtime.capabilities.get": () => ({ models: [], efforts: {}, commands: {} }),
    "participants.list": () => ({ members: [] }),
    "plugin.groups.roundState": () => ({ roundtable: true, rounds: 1, state: "running", members: [] }),
    "plugin.files.tree": () => ({ workspaceId: "repo", root: "/repo", path: "", depth: 1, entries: [], skipped: [], truncated: false }),
    "plugin.git.status": () => ({
      workspaceId: "repo",
      branch: "main",
      detached: false,
      ahead: 0,
      behind: 0,
      staged: [],
      unstaged: [],
      untracked: [],
      conflicted: [],
      files: [],
      truncated: false,
    }),
    "plugin.git.branches": () => ({ current: "main", branches: ["main"] }),
    "plugin.scheduler.list": () => ({ jobs: [] }),
  });
  const store = createThreadEngine(fake.client);
  store.ensurePane(scope);
  store.pane(scope)!.thread = makeThread({ id: "t1", title: "Thread", workspaceId: "w1" });
  await store.loadWorkspaces(scope);
  return store;
}

async function hostFor(store: ThreadEngine, name: string): Promise<PluginUIHost> {
  renderedContexts.clear();
  const host = new PluginUIHost({
    store,
    safeMode: false,
    getState: () => ({ safeMode: false, activeScope: scope, activeView: null, locale: "en", theme: "dark" }),
    loadModule: async () => ({
      activate(ui) {
        ui.override(name, (el, ctx) => {
          renderedContexts.set(name, ctx);
          const box = document.createElement("div");
          box.dataset.test = "plugin-override";
          box.dataset.slotName = name;
          box.textContent = `override:${name}`;
          el.append(box);
        });
        ui.slot(name, (el) => {
          const box = document.createElement("div");
          box.dataset.test = "plugin-append";
          box.dataset.slotName = name;
          box.textContent = `append:${name}`;
          el.append(box);
        });
      },
    }),
  });
  await host.sync([manifest()]);
  await flushPromises();
  return host;
}

interface OverrideCase {
  name: string;
  nativeTestId: string;
  actions: string[];
  mount: (store: ThreadEngine, host: PluginUIHost) => ReturnType<typeof mount>;
}

const cases: OverrideCase[] = [
  {
    name: "command-palette",
    nativeTestId: "command-palette",
    actions: ["close", "openScope", "refresh", "run"],
    mount: (store, host) => mount(CommandPalette, { props: { store }, global: { provide: provide(host) } }),
  },
  {
    name: "inbox",
    nativeTestId: "needs-you-inbox",
    actions: ["close", "openScope", "answer"],
    mount: (_store, host) => mount(NeedsYouInbox, {
      props: { entries: [], loading: false, error: "", respond: async () => {} },
      global: { provide: provide(host) },
    }),
  },
  {
    name: "tasks",
    nativeTestId: "scheduled-tasks-panel",
    actions: ["close", "refresh", "remove", "create", "setInstance"],
    mount: (store, host) => mount(ScheduledTasksPanel, { props: { store }, global: { provide: provide(host) } }),
  },
  {
    name: "manage-instance",
    nativeTestId: "manage-instance-dialog",
    actions: ["close", "refresh", "rename", "remove", "setTab"],
    mount: (store, host) => mount(ManageInstanceDialog, {
      props: { store, instanceId: "i1", relayManaged: false, initialTab: "workspaces" },
      global: { provide: provide(host) },
    }),
  },
  {
    name: "workspaces.manager",
    nativeTestId: "workspaces-manager",
    actions: ["closePicker", "refresh", "create", "rename", "remove", "showPicker", "choosePath"],
    mount: (store, host) => mount(WorkspacesManager, { props: { store, instanceId: "i1" }, global: { provide: provide(host) } }),
  },
  {
    name: "thread-dialog",
    nativeTestId: "thread-dialog",
    actions: ["close", "refresh", "submit", "setMode", "setDraft"],
    mount: (store, host) => mount(ThreadDialog, {
      props: { store, open: true, kind: "session" },
      global: { provide: provide(host) },
    }),
  },
  {
    name: "thread.header",
    nativeTestId: "thread-header",
    actions: ["switchTarget", "cancelSwitch", "setArchived", "fork", "clear", "remove", "openScope", "openMembers", "openPolicy", "openTrace"],
    mount: (store, host) => mount(ThreadHeader, {
      props: { store, scope, thread: makeThread({ id: "t1", title: "Thread" }), adapter: KIND_ADAPTERS.session },
      global: { provide: provide(host) },
    }),
  },
  {
    name: "composer",
    nativeTestId: "thread-composer",
    actions: ["setText", "insertText", "focus", "send", "stop", "stopAll", "openAttachments"],
    mount: (store, host) => mount(ThreadComposer, {
      props: { store, scope, thread: makeThread({ id: "t1", title: "Thread" }), adapter: KIND_ADAPTERS.session },
      global: { provide: provide(host) },
    }),
  },
  {
    name: "files.panel",
    nativeTestId: "files-panel",
    actions: ["close", "refresh", "openFile", "openDiff", "setTab", "createFile", "mkdir"],
    mount: (store, host) => mount(FilesPanel, { props: { store, scope }, global: { provide: provide(host) } }),
  },
  {
    name: "git.panel",
    nativeTestId: "git-changes-panel",
    actions: ["refresh", "stage", "unstage", "discard", "checkout", "createBranch", "openDiff"],
    mount: (store, host) => mount(GitChangesPanel, { props: { store, scope }, global: { provide: provide(host) } }),
  },
  {
    name: "terminal.view",
    nativeTestId: "thread-terminal",
    actions: ["open", "close", "takeControl", "sendKey", "sendText", "toggleKeybar"],
    mount: (store, host) => mount(ThreadTerminal, { props: { store, scope, active: false }, global: { provide: provide(host) } }),
  },
  {
    name: "desktop.view",
    // The native default surface is the encoded-stream panel; the
    // RFB `thread-desktop` section only renders after an explicit
    // legacy switch, so the restore check expects the stream id.
    nativeTestId: "desktop-stream",
    actions: ["open", "close", "submitCredentials", "toggleSmooth", "toggleFit", "fullscreen"],
    mount: (store, host) => mount(ThreadDesktop, { props: { store, scope, active: false }, global: { provide: provide(host) } }),
  },
  {
    name: "bot.empty",
    nativeTestId: "bot-empty-state",
    actions: ["start"],
    mount: (store, host) => mount(BotEmptyState, {
      props: { store, scope, thread: makeThread({ id: "t1", title: "Bot", kind: "direct" }) },
      global: { provide: provide(host) },
    }),
  },
  {
    name: "group.members",
    nativeTestId: "thread-members-panel",
    actions: ["close", "refresh", "add", "setRole", "setEnabled", "remove", "stop", "stopAll"],
    mount: (store, host) => mount(GroupMemberPanel, {
      props: { store, scope, thread: makeThread({ id: "t1", title: "Group", kind: "group" }) },
      global: { provide: provide(host) },
    }),
  },
  {
    name: "group.round-strip",
    nativeTestId: "round-strip",
    actions: ["refresh"],
    mount: (store, host) => mount(RoundStrip, {
      props: { store, scope, thread: makeThread({ id: "t1", title: "Group", kind: "group" }) },
      global: { provide: provide(host) },
    }),
  },
];

describe("scheduler plugin degradation", () => {
  it.each(["unknown-rpc", "METHOD_NOT_FOUND"])("shows the disabled notice for %s instead of a raw error", async (code) => {
    const fake = fakeClient({
      "remote.instances.list": () => ({ instances: [{ instanceId: "i1", online: true, capabilities: [], name: "Local" }] }),
      "threads.list": () => ({ items: [makeThread({ id: "t1", title: "Thread" })] }),
      "plugin.scheduler.list": () => { throw new ThreadRpcError(code, code === "METHOD_NOT_FOUND" ? 404 : 400); },
    });
    const store = createThreadEngine(fake.client);
    const wrapper = mount(ScheduledTasksPanel, { props: { store } });
    await flushPromises();
    await flushPromises();

    expect(wrapper.find('[data-test="scheduler-disabled"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="scheduled-error"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="scheduled-create-toggle"]').exists()).toBe(false);
    wrapper.unmount();
  });
});

describe("full workbench override surfaces", () => {
  it.each(cases)("$name replaces the native surface and restores it on unload", async ({ name, nativeTestId, actions, mount: mountCase }) => {
    const store = await engine();
    const host = await hostFor(store, name);
    const wrapper = mountCase(store, host);
    await flushPromises();
    await flushPromises();

    expect(wrapper.find('[data-test="plugin-override"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="plugin-append"]').exists()).toBe(true);
    expect(wrapper.find(`[data-test="${nativeTestId}"]`).exists()).toBe(false);
    const context = renderedContexts.get(name)!;
    const callbacks = (context.actions ?? context) as Record<string, unknown>;
    for (const action of actions) expect(typeof callbacks[action], `${name}.${action}`).toBe("function");

    await host.sync([]);
    await flushPromises();
    await flushPromises();

    expect(wrapper.find('[data-test="plugin-override"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="plugin-append"]').exists()).toBe(false);
    expect(wrapper.find(`[data-test="${nativeTestId}"]`).exists()).toBe(true);
    wrapper.unmount();
    host.dispose();
  });
});
