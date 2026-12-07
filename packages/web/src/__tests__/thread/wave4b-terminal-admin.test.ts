import { beforeEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import type { RealtimeEvent } from "@ganglion/xacpx-relay-protocol";
import ThreadTerminal from "../../thread/ThreadTerminal.vue";
import ThreadDesktop from "../../thread/ThreadDesktop.vue";
import DirectoryPicker from "../../components/DirectoryPicker.vue";
import AgentsManager from "../../components/AgentsManager.vue";
import InstanceFeaturesPanel from "../../components/InstanceFeaturesPanel.vue";
import ManageInstanceDialog from "../../components/ManageInstanceDialog.vue";
import WorkspacesManager from "../../components/WorkspacesManager.vue";
import { createThreadEngine } from "../../thread/store";
import { ThreadRpcError } from "../../thread/client";
import { deferred, fakeClient } from "./helpers";

const terminalAdapter = vi.hoisted(() => ({
  ready: vi.fn(async () => {}),
  write: vi.fn(async () => {}),
  resize: vi.fn(),
  resetAndReplay: vi.fn(async () => {}),
  dispose: vi.fn(),
  focus: vi.fn(),
  getSelection: vi.fn(() => ""),
  setTheme: vi.fn(),
  scrollLines: vi.fn(),
  fit: vi.fn(() => ({ cols: 80, rows: 24 })),
  localGeometry: vi.fn(() => null),
  cols: vi.fn(() => 80),
  rows: vi.fn(() => 24),
}));

vi.mock("../../lib/terminal-adapter", () => ({
  createTerminalAdapter: () => terminalAdapter,
}));

const desktop = vi.hoisted(() => ({
  connection: {
    sendCredentials: vi.fn(),
    setScaleViewport: vi.fn(),
    setSmoothFirst: vi.fn(),
    dispose: vi.fn(),
  },
  connect: vi.fn(),
}));

vi.mock("../../lib/desktop-client", () => ({
  connectDesktopRfb: (...args: unknown[]) => {
    desktop.connect(...args);
    return desktop.connection;
  },
}));

const scope = { instanceId: "i1", threadId: "t1" };

function fakeWith(handlers: Record<string, (input: unknown) => unknown>) {
  return fakeClient(handlers);
}

function unavailable(): never {
  throw new ThreadRpcError("unknown-rpc", 404);
}

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
});

describe("Wave 4B terminal viewer", () => {
  it("attaches to the persisted session, replays output, takes control, and detaches without closing the PTY", async () => {
    const fake = fakeWith({
      "plugin.terminal.sessions": () => ({
        sessions: [{
          id: "term-1",
          sessionId: "term-1",
          terminalId: "term-1",
          cwd: "/repo",
          alive: true,
          viewerCount: 2,
          controllerId: "other",
          bufferBytes: 3,
          createdAt: "2026-12-04T00:00:00.000Z",
        }],
      }),
      "plugin.terminal.attach": () => ({
        sessionId: "term-1",
        terminalId: "term-1",
        buffer: "old",
        replay: "old",
        lastSeq: 2,
        truncated: false,
        viewerId: "me",
        viewers: ["me", "other"],
        viewerCount: 2,
        controllerId: "other",
        canWrite: false,
      }),
      "plugin.terminal.takeover": () => ({
        sessionId: "term-1",
        controllerId: "me",
        previousControllerId: "other",
        viewers: ["me", "other"],
        viewerCount: 2,
        canWrite: true,
      }),
      "plugin.terminal.detach": () => ({ detached: true }),
    });
    const store = createThreadEngine(fake.client);
    const wrapper = mount(ThreadTerminal, { props: { store, scope } });
    await flushPromises();

    expect(fake.calls.some((entry) => entry.name === "terminal.open")).toBe(false);
    expect(fake.calls.find((entry) => entry.name === "plugin.terminal.attach")?.input).toMatchObject({
      instanceId: "i1",
      sessionId: "term-1",
    });
    expect(Array.from((terminalAdapter.write.mock.calls[0] as unknown as [Uint8Array])[0])).toEqual([111, 108, 100]);
    expect(wrapper.get('[data-test="terminal-role"]').text()).toBe("Spectator");
    expect(wrapper.get('[data-test="terminal-viewers"]').text()).toContain("2 viewers");

    await wrapper.get('[data-test="terminal-take-over"]').trigger("click");
    await flushPromises();
    expect(fake.calls.some((entry) => entry.name === "plugin.terminal.takeover")).toBe(true);
    expect(wrapper.get('[data-test="terminal-role"]').text()).toBe("Controller");
    expect(wrapper.find('[data-test="terminal-spectator-banner"]').exists()).toBe(false);

    wrapper.unmount();
    await flushPromises();
    expect(fake.calls.some((entry) => entry.name === "plugin.terminal.detach")).toBe(true);
    expect(fake.calls.some((entry) => entry.name === "terminal.close")).toBe(false);
  });

  it("demotes a viewer to spectator when another viewer took control", async () => {
    let attaches = 0;
    const fake = fakeWith({
      "plugin.terminal.sessions": () => ({
        sessions: [{ id: "term-1", sessionId: "term-1", terminalId: "term-1", cwd: "/repo", alive: true, viewerCount: 1, bufferBytes: 0 }],
      }),
      "plugin.terminal.attach": () => {
        attaches++;
        const canWrite = attaches === 1;
        return {
          sessionId: "term-1",
          terminalId: "term-1",
          buffer: "",
          replay: "",
          lastSeq: 0,
          viewerId: "me",
          viewers: ["me", "other"],
          viewerCount: 2,
          controllerId: canWrite ? "me" : "other",
          canWrite,
        };
      },
      "plugin.terminal.write": () => {
        throw new Error("not-controller");
      },
    });
    const store = createThreadEngine(fake.client);
    const wrapper = mount(ThreadTerminal, { props: { store, scope } });
    await flushPromises();
    expect(wrapper.get('[data-test="terminal-role"]').text()).toBe("Controller");

    await wrapper.get('[data-test="key-ctrl-c"]').trigger("click");
    await flushPromises();
    expect(fake.calls.filter((entry) => entry.name === "plugin.terminal.attach")).toHaveLength(2);
    expect(wrapper.get('[data-test="terminal-role"]').text()).toBe("Spectator");
    expect(wrapper.find('[data-test="terminal-spectator-banner"]').exists()).toBe(true);
  });

  it("falls back to core terminal RPCs and exposes a working touch keybar", async () => {
    const fake = fakeWith({
      "terminal.open": () => ({ terminalId: "term-core", generation: "g1", cols: 80, rows: 24 }),
      "terminal.input": () => ({ ok: true }),
      "terminal.resize": () => ({ ok: true }),
      "terminal.close": () => ({ ok: true }),
    });
    const store = createThreadEngine(fake.client);
    const wrapper = mount(ThreadTerminal, { props: { store, scope } });
    await flushPromises();

    expect(wrapper.find('[data-test="keybar"]').exists()).toBe(true);
    expect(wrapper.find('[data-plugin-slot="terminal.toolbar"]').exists()).toBe(true);
    await wrapper.get('[data-test="key-esc"]').trigger("click");
    await flushPromises();
    expect(fake.calls.find((entry) => entry.name === "terminal.input")?.input).toMatchObject({
      instanceId: "i1",
      terminalId: "term-core",
      dataBase64: btoa("\u001b"),
    });

    await wrapper.get('[data-test="key-ctrl-c"]').trigger("click");
    await flushPromises();
    expect(fake.calls.filter((entry) => entry.name === "terminal.input").at(-1)?.input).toMatchObject({
      dataBase64: btoa("\u0003"),
    });
  });

  it("ignores an attach response after the account changes", async () => {
    const pending = deferred<Record<string, unknown>>();
    const fake = fakeWith({
      "plugin.terminal.sessions": () => ({ sessions: [{ id: "term-1", sessionId: "term-1", terminalId: "term-1", cwd: "/repo", alive: true, viewerCount: 1, bufferBytes: 0 }] }),
      "plugin.terminal.attach": () => pending.promise,
    });
    const store = createThreadEngine(fake.client);
    const wrapper = mount(ThreadTerminal, { props: { store, scope } });
    await flushPromises();
    expect(fake.calls.some((entry) => entry.name === "plugin.terminal.attach")).toBe(true);
    store.setRecentNamespace("other-account");
    pending.resolve({
      sessionId: "term-1",
      terminalId: "term-1",
      buffer: "stale",
      replay: "stale",
      lastSeq: 0,
      viewerId: "me",
      viewers: ["me"],
      viewerCount: 1,
      canWrite: true,
    });
    await flushPromises();
    expect(wrapper.find('[data-test="terminal-role"]').exists()).toBe(false);
    expect(terminalAdapter.write).not.toHaveBeenCalled();
  });

  it("renders a plugin toolbar slot and keeps the fallback core terminal persistent flag separate", async () => {
    const fake = fakeWith({
      "terminal.open": () => ({ terminalId: "term-core", generation: "g1", cols: 80, rows: 24 }),
      "terminal.input": () => ({ ok: true }),
      "terminal.resize": () => ({ ok: true }),
      "terminal.close": () => ({ ok: true }),
    });
    const store = createThreadEngine(fake.client);
    const wrapper = mount(ThreadTerminal, { props: { store, scope } });
    await flushPromises();
    expect(wrapper.find('[data-plugin-slot="terminal.toolbar"]').exists()).toBe(true);
    wrapper.unmount();
    await flushPromises();
    expect(fake.calls.some((entry) => entry.name === "terminal.close")).toBe(true);
  });
});

describe("Wave 4B desktop", () => {
  it("supports smooth mode and macOS account credentials", async () => {
    const fake = fakeWith({
      "desktop.open": () => ({
        streamId: "stream-1",
        wsPath: "/desktop/stream-1",
        expiresAt: Date.now() + 60_000,
        security: "token",
      }),
      "desktop.close": () => ({ ok: true }),
    });
    const store = createThreadEngine(fake.client);
    const wrapper = mount(ThreadDesktop, { props: { store, scope } });
    await flushPromises();

    expect(wrapper.find('[data-plugin-slot="desktop.toolbar"]').exists()).toBe(true);
    const input = desktop.connect.mock.calls.at(-1)![0] as {
      smooth: boolean;
      hooks: { onCredentialsRequired: () => void };
    };
    expect(input.smooth).toBe(false);
    await wrapper.get('[data-test="thread-desktop-smooth"]').trigger("click");
    expect(desktop.connection.setSmoothFirst).toHaveBeenCalledWith(true);

    input.hooks.onCredentialsRequired();
    await flushPromises();
    await wrapper.get('[data-test="thread-desktop-username"]').setValue("me");
    await wrapper.get('[data-test="thread-desktop-password"]').setValue("secret");
    await wrapper.get('[data-test="thread-desktop-auth"]').trigger("submit");
    expect(desktop.connection.sendCredentials).toHaveBeenCalledWith("secret", "me");
  });
});

describe("Wave 4B directory picker", () => {
  it("browses target directories and confirms the current path", async () => {
    const fake = fakeWith({
      "plugin.admin.browseDir": (input) => {
        const path = (input as { path?: string }).path ?? "/root";
        if (path === "/root/sub") {
          return {
            currentPath: "/root/sub",
            parentPath: "/root",
            home: "/root",
            roots: ["/"],
            entries: [],
            truncated: false,
          };
        }
        return {
          currentPath: "/root",
          home: "/root",
          roots: ["/"],
          entries: [
            { name: "sub", path: "/root/sub", isDir: true, readable: true },
            { name: "file.txt", path: "/root/file.txt", isDir: false, readable: true },
          ],
          truncated: false,
        };
      },
    });
    const store = createThreadEngine(fake.client);
    const wrapper = mount(DirectoryPicker, { props: { store, instanceId: "i1", initialPath: "/root" }, global: { stubs: { teleport: true } } });
    await flushPromises();

    expect(wrapper.find('[data-test="dp-dir-file.txt"]').exists()).toBe(false);
    await wrapper.get('[data-test="dp-dir-sub"]').trigger("click");
    await flushPromises();
    expect(wrapper.get('[data-test="dp-path"]').element).toHaveProperty("value", "/root/sub");
    await wrapper.get('[data-test="dp-confirm"]').trigger("click");
    expect(wrapper.emitted("confirm")?.[0]).toEqual(["/root/sub"]);
  });

  it("falls back to a typed absolute path when the admin plugin is unavailable", async () => {
    const fake = fakeWith({ "plugin.admin.browseDir": unavailable });
    const store = createThreadEngine(fake.client);
    const wrapper = mount(DirectoryPicker, { props: { store, instanceId: "i1" }, global: { stubs: { teleport: true } } });
    await flushPromises();
    expect(wrapper.find('[data-test="dp-fallback"]').exists()).toBe(true);
    await wrapper.get('[data-test="dp-path"]').setValue("D:/work/project");
    await wrapper.get('[data-test="dp-confirm"]').trigger("click");
    expect(wrapper.emitted("confirm")?.[0]).toEqual(["D:/work/project"]);
  });
});

describe("Wave 4B agents manager", () => {
  it("lists templates and custom agents, upserts fields, and confirms removal", async () => {
    const fake = fakeWith({
      "plugin.admin.agents.list": () => ({
        agents: [{ name: "reviewer", driver: "claude", model: "claude-sonnet" }],
        templates: [{ name: "codex", driver: "codex" }],
        catalog: [],
      }),
      "plugin.admin.agents.upsert": (input) => ({
        agent: {
          name: (input as { name: string }).name,
          driver: (input as { driver?: string }).driver ?? "codex",
        },
      }),
      "plugin.admin.agents.remove": () => ({ name: "reviewer", removed: true, ok: true }),
    });
    const store = createThreadEngine(fake.client);
    const wrapper = mount(AgentsManager, { props: { store, instanceId: "i1" } });
    await flushPromises();

    expect(wrapper.find('[data-plugin-slot="admin.agents"]').exists()).toBe(true);
    await wrapper.get('[data-test="agents-template-codex"]').trigger("click");
    await flushPromises();
    expect(fake.calls.find((entry) => entry.name === "plugin.admin.agents.upsert")?.input).toMatchObject({
      instanceId: "i1",
      name: "codex",
      template: "codex",
    });

    await wrapper.get('[data-test="agents-add-toggle"]').trigger("click");
    await wrapper.get('[data-test="agents-name"]').setValue("builder");
    await wrapper.get('[data-test="agents-driver"]').setValue("codex");
    await wrapper.get('[data-test="agents-model"]').setValue("gpt-6");
    await wrapper.get('[data-test="agents-env"]').setValue("TOKEN=abc\nEMPTY=");
    await wrapper.get('[data-test="agents-form"]').trigger("submit");
    await flushPromises();

    expect(fake.calls.filter((entry) => entry.name === "plugin.admin.agents.upsert").at(-1)?.input).toMatchObject({
      instanceId: "i1",
      name: "builder",
      driver: "codex",
      model: "gpt-6",
      env: { TOKEN: "abc", EMPTY: "" },
    });

    await wrapper.get('[data-test="agents-remove-reviewer"]').trigger("click");
    await wrapper.get('[data-test="agents-remove-reviewer"]').trigger("click");
    await flushPromises();
    expect(fake.calls.some((entry) => entry.name === "plugin.admin.agents.remove")).toBe(true);
  });

  it("shows a read-only list when the admin plugin is unavailable", async () => {
    const fake = fakeWith({ "plugin.admin.agents.list": unavailable });
    const store = createThreadEngine(fake.client);
    const wrapper = mount(AgentsManager, { props: { store, instanceId: "i1" } });
    await flushPromises();
    expect(wrapper.find('[data-test="agents-readonly"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="agents-add-toggle"]').exists()).toBe(false);
  });
});

describe("Wave 4B instance features", () => {
  it("renders diagnostics and saves switches with a restart banner", async () => {
    const result = {
      features: {
        permissionMode: "approve-all",
        remote: { enabled: false, allowedAgents: [] },
        desktop: { enabled: true, available: false },
        terminal: { enabled: true, idleTimeoutSeconds: 900 },
        files: { writeEnabled: true },
      },
      diagnostics: {
        autoCollab: { available: false, configured: false, config: "unavailable", probe: "unavailable", status: "unavailable", detail: "not configured" },
        jev: { available: true, configured: false, config: "configured", probe: "ok", status: "idle", detail: "probe ready" },
      },
    };
    const fake = fakeWith({
      "plugin.admin.features.get": () => result,
      "plugin.admin.features.update": () => ({ ...result, restartRequired: true, updated: true }),
    });
    const store = createThreadEngine(fake.client);
    const wrapper = mount(InstanceFeaturesPanel, { props: { store, instanceId: "i1" } });
    await flushPromises();

    expect(wrapper.find('[data-plugin-slot="admin.features"]').exists()).toBe(true);
    expect(wrapper.get('[data-test="features-diag-autoCollab"]').text()).toContain("not configured");
    await wrapper.get('[data-test="features-permission-mode"]').setValue("approve-reads");
    await wrapper.get('[data-test="features-remote-enabled"]').setValue(true);
    await wrapper.get('[data-test="features-allowed-agents"]').setValue("codex, claude");
    await wrapper.get('[data-test="features-save"]').trigger("click");
    await flushPromises();

    expect(fake.calls.find((entry) => entry.name === "plugin.admin.features.update")?.input).toMatchObject({
      instanceId: "i1",
      features: {
        permissionMode: "approve-reads",
        remote: { enabled: true, allowedAgents: ["codex", "claude"] },
      },
    });
    expect(wrapper.find('[data-test="features-restart"]').exists()).toBe(true);
  });

  it("degrades to a clear unavailable notice without inventing controls", async () => {
    const fake = fakeWith({ "plugin.admin.features.get": unavailable });
    const store = createThreadEngine(fake.client);
    const wrapper = mount(InstanceFeaturesPanel, { props: { store, instanceId: "i1" } });
    await flushPromises();
    expect(wrapper.find('[data-test="features-unavailable"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="features-permission-mode"]').exists()).toBe(false);
  });
});

describe("Wave 4B workspace picker integration", () => {
  it("opens the directory picker from the new workspace form and fills the chosen path", async () => {
    const fake = fakeWith({
      "workspaces.list": () => ({ workspaces: [] }),
      "plugin.admin.browseDir": () => ({
        currentPath: "/repo",
        home: "/home/me",
        roots: ["/"],
        entries: [{ name: "app", path: "/repo/app", isDir: true, readable: true }],
        truncated: false,
      }),
    });
    const store = createThreadEngine(fake.client);
    const wrapper = mount(WorkspacesManager, {
      props: { store, instanceId: "i1" },
      global: { stubs: { teleport: true } },
    });
    await flushPromises();
    await wrapper.get('[data-test="workspace-add-toggle"]').trigger("click");
    await wrapper.get('[data-test="workspace-browse-cwd"]').trigger("click");
    await flushPromises();
    expect(wrapper.find('[data-test="dp-dialog"]').exists()).toBe(true);
    await wrapper.get('[data-test="dp-confirm"]').trigger("click");
    await flushPromises();
    expect(wrapper.get('[data-test="workspace-create-cwd"]').element).toHaveProperty("value", "/repo");
  });
});

describe("Wave 4B manage instance tabs", () => {
  it("mounts Agents and Features panels from their tabs", async () => {
    const fake = fakeWith({
      "workspaces.list": () => ({ workspaces: [] }),
      "plugin.admin.agents.list": () => ({ agents: [], templates: [], catalog: [] }),
      "plugin.admin.features.get": () => ({
        features: {
          permissionMode: "approve-all",
          remote: { enabled: false, allowedAgents: [] },
          desktop: { enabled: false, available: false },
          terminal: { enabled: false, idleTimeoutSeconds: 900 },
          files: { writeEnabled: false },
        },
        diagnostics: {
          autoCollab: { available: false, configured: false, config: "unavailable", probe: "unavailable", status: "unavailable", detail: "" },
          jev: { available: false, configured: false, config: "unavailable", probe: "unavailable", status: "unavailable", detail: "" },
        },
      }),
    });
    const store = createThreadEngine(fake.client);
    const wrapper = mount(ManageInstanceDialog, {
      props: { store, instanceId: "i1", relayManaged: false, initialTab: "workspaces" },
    });
    await flushPromises();
    await wrapper.get('[data-test="manage-tab-agents"]').trigger("click");
    await flushPromises();
    expect(wrapper.find('[data-test="agents-manager"]').exists()).toBe(true);
    await wrapper.get('[data-test="manage-tab-features"]').trigger("click");
    await flushPromises();
    expect(wrapper.find('[data-test="instance-features-panel"]').exists()).toBe(true);
  });
});

// Keep the imported RealtimeEvent type exercised by this file's fake terminal
// event helpers without adding runtime coupling to the component test.
export type Wave4bRealtimeEvent = RealtimeEvent;
