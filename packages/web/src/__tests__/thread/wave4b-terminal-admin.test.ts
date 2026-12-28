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
import { PluginUIHost, PLUGIN_UI_HOST_KEY } from "../../thread/plugin-ui";
import { ThreadRpcError } from "../../thread/client";
import { closeUnwatchedThreadTerminals, releaseTerminalHandle } from "../../lib/terminal-admin-api";
import type { PluginRpcCaller } from "../../lib/bot-group-api";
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

function uiManifest(revision: number) {
  return {
    id: "ui-fixture",
    name: "UI fixture",
    version: "1.0.0",
    enabled: true,
    revision,
    webRevision: revision,
    webAssetUrl: "/ui.js",
    rpcs: [],
  };
}

async function overrideHost(store: ReturnType<typeof createThreadEngine>, slot: string): Promise<PluginUIHost> {
  const host = new PluginUIHost({
    store,
    safeMode: false,
    getState: () => ({ safeMode: false, activeScope: scope, activeView: null, locale: "en", theme: "dark" }),
    loadModule: async () => ({
      activate(ui) {
        ui.override(slot, (el) => { el.textContent = `plugin:${slot}`; });
      },
    }),
  });
  await host.sync([uiManifest(1)]);
  return host;
}

function hostProvide(host: PluginUIHost) {
  return { [PLUGIN_UI_HOST_KEY]: host };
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

  it("renders the seq-0 first output exactly once after an empty-buffer attach (deferred attach, normal drawer entry)", async () => {
    const pendingAttach = deferred<Record<string, unknown>>();
    const fake = fakeWith({
      "plugin.terminal.sessions": () => ({ sessions: [{ id: "term-1", sessionId: "term-1", terminalId: "term-1", cwd: "/repo", alive: true, viewerCount: 1, bufferBytes: 0 }] }),
      "plugin.terminal.attach": () => pendingAttach.promise,
      "plugin.terminal.detach": () => ({ detached: true }),
      "terminal.close": () => ({ ok: true }),
    });
    const store = createThreadEngine(fake.client);
    terminalAdapter.write.mockClear();
    const wrapper = mount(ThreadTerminal, { props: { store, scope } });
    await flushPromises();
    // The terminal is subscribed but unpublished until attach lands: the
    // live first frame generated during the RPC is queued, not rendered
    // against a stale id.
    fake.emit({
      type: "terminal.output",
      instanceId: "i1",
      terminalId: "term-1",
      generation: "g1",
      epoch: 0,
      sequence: 0,
      dataBase64: btoa("first"),
    });
    await flushPromises();
    expect(terminalAdapter.write).not.toHaveBeenCalled();

    pendingAttach.resolve({
      sessionId: "term-1",
      terminalId: "term-1",
      buffer: "",
      replay: "",
      lastSeq: -1,
      truncated: false,
      viewerId: "me",
      viewers: ["me"],
      viewerCount: 1,
      canWrite: true,
    });
    await flushPromises();
    await flushPromises();
    const writes = terminalAdapter.write.mock.calls.map((call) => new TextDecoder().decode((call as unknown[])[0] as Uint8Array));
    expect(writes).toEqual(["first"]);
    expect(wrapper.get('[data-test="terminal-role"]').text()).toBe("Controller");
    wrapper.unmount();
  });

  it("ignores an attach response after the account changes", async () => {
    const pending = deferred<Record<string, unknown>>();
    const fake = fakeWith({
      "plugin.terminal.sessions": () => ({ sessions: [{ id: "term-1", sessionId: "term-1", terminalId: "term-1", cwd: "/repo", alive: true, viewerCount: 1, bufferBytes: 0 }] }),
      "plugin.terminal.attach": () => pending.promise,
      "plugin.terminal.detach": () => ({ detached: true }),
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
    const detach = fake.calls.find((entry) => entry.name === "plugin.terminal.detach");
    expect(detach?.input).toMatchObject({ instanceId: "i1", sessionId: "term-1" });
  });

  it("closes an orphaned core PTY when the open reply arrives after an account switch", async () => {
    const opened = deferred<{ terminalId: string; generation: string; cols: number; rows: number }>();
    const fake = fakeWith({
      "plugin.terminal.sessions": unavailable,
      "terminal.open": () => opened.promise,
      "terminal.close": () => ({ ok: true }),
    });
    const store = createThreadEngine(fake.client);
    const wrapper = mount(ThreadTerminal, { props: { store, scope } });
    await flushPromises();
    expect(fake.calls.some((entry) => entry.name === "terminal.open")).toBe(true);

    store.setRecentNamespace("other-account");
    opened.resolve({ terminalId: "term-orphan", generation: "g1", cols: 80, rows: 24 });
    await flushPromises();

    expect(fake.calls.find((entry) => entry.name === "terminal.close")?.input).toMatchObject({
      instanceId: "i1",
      terminalId: "term-orphan",
    });
    expect(wrapper.get('[data-test="thread-terminal-status"]').attributes("data-status")).not.toBe("open");
  });

  it("closes a slow core PTY against the instance that opened it after a scope switch", async () => {
    const first = deferred<{ terminalId: string; generation: string; cols: number; rows: number }>();
    const second = deferred<{ terminalId: string; generation: string; cols: number; rows: number }>();
    let opens = 0;
    const fake = fakeWith({
      "plugin.terminal.sessions": unavailable,
      "terminal.open": () => (++opens === 1 ? first.promise : second.promise),
      "terminal.close": () => ({ ok: true }),
    });
    const store = createThreadEngine(fake.client);
    const wrapper = mount(ThreadTerminal, { props: { store, scope } });
    await flushPromises();
    expect(opens).toBe(1);

    await wrapper.setProps({ scope: { instanceId: "i2", threadId: "t1" } });
    await flushPromises();
    expect(opens).toBe(2);

    first.resolve({ terminalId: "term-i1", generation: "g1", cols: 80, rows: 24 });
    await flushPromises();
    expect(fake.calls.find((entry) => entry.name === "terminal.close")?.input).toMatchObject({
      instanceId: "i1",
      terminalId: "term-i1",
    });

    second.resolve({ terminalId: "term-i2", generation: "g2", cols: 80, rows: 24 });
    await flushPromises();
    expect(wrapper.find('[data-test="thread-terminal-status"]').exists()).toBe(false);
    const closes = fake.calls.filter((entry) => entry.name === "terminal.close");
    expect(closes).toHaveLength(1);
    expect(closes[0]?.input).toMatchObject({ instanceId: "i1" });
  });

  it("does not detach or close a persistent PTY a newer open already took over", async () => {
    const slowAttach = deferred<Record<string, unknown>>();
    let attaches = 0;
    const attachViewerIds: string[] = [];
    let firstViewerId = "me";
    const fake = fakeWith({
      "plugin.terminal.sessions": () => ({ sessions: [{ id: "term-1", sessionId: "term-1", terminalId: "term-1", cwd: "/repo", alive: true, viewerCount: 1, bufferBytes: 0 }] }),
      "plugin.terminal.attach": (input) => {
        const viewerId = String((input as { viewerId?: string }).viewerId ?? "me");
        attachViewerIds.push(viewerId);
        attaches++;
        if (attaches === 1) {
          firstViewerId = viewerId;
          return slowAttach.promise;
        }
        return {
          sessionId: "term-1",
          terminalId: "term-1",
          buffer: "",
          replay: "",
          lastSeq: 0,
          viewerId,
          viewers: [viewerId],
          viewerCount: 1,
          canWrite: true,
        };
      },
      "plugin.terminal.detach": () => ({ detached: true }),
      "terminal.close": () => ({ ok: true }),
    });
    const store = createThreadEngine(fake.client);
    const wrapper = mount(ThreadTerminal, { props: { store, scope } });
    await flushPromises();
    expect(attaches).toBe(1);

    // A fast re-open takes over the same persistent session before the first
    // attach resolves.
    await wrapper.setProps({ scope: { instanceId: "i1", threadId: "t2" } });
    await flushPromises();
    expect(attaches).toBe(2);

    slowAttach.resolve({
      sessionId: "term-1",
      terminalId: "term-1",
      buffer: "stale",
      replay: "stale",
      lastSeq: 0,
      viewerId: firstViewerId,
      viewers: [firstViewerId],
      viewerCount: 1,
      canWrite: true,
    });
    await flushPromises();

    const newViewerId = attachViewerIds[1]!;
    expect(newViewerId).not.toBe(firstViewerId);
    const detaches = fake.calls.filter((entry) => entry.name === "plugin.terminal.detach");
    expect(detaches).toHaveLength(1);
    expect(detaches[0]?.input).toMatchObject({ instanceId: "i1", sessionId: "term-1", viewerId: firstViewerId });
    expect(detaches.some((entry) => (entry.input as { viewerId?: string }).viewerId === newViewerId)).toBe(false);
    expect(fake.calls.some((entry) => entry.name === "terminal.close")).toBe(false);
    expect(fake.calls.some((entry) => entry.name === "plugin.terminal.closeIfUnwatched")).toBe(false);
    expect(wrapper.get('[data-test="terminal-role"]').text()).toBe("Controller");
  });

  it("detaches the viewer when a terminal.view override takes over and reconnects when it is removed", async () => {
    const fake = fakeWith({
      "plugin.terminal.sessions": () => ({ sessions: [{ id: "term-1", sessionId: "term-1", terminalId: "term-1", cwd: "/repo", alive: true, viewerCount: 1, bufferBytes: 0 }] }),
      "plugin.terminal.attach": () => ({
        sessionId: "term-1",
        terminalId: "term-1",
        buffer: "",
        replay: "",
        lastSeq: 0,
        viewerId: "me",
        viewers: ["me"],
        viewerCount: 1,
        canWrite: true,
      }),
      "plugin.terminal.detach": () => ({ detached: true }),
      "terminal.close": () => ({ ok: true }),
    });
    const store = createThreadEngine(fake.client);
    const host = await overrideHost(store, "terminal.view");
    const mounted = mount(ThreadTerminal, { props: { store, scope }, global: { provide: hostProvide(host) } });
    await flushPromises();
    expect(mounted.find('[data-test="thread-terminal-host"]').exists()).toBe(false);

    await host.sync([]);
    await flushPromises();
    expect(mounted.find('[data-test="thread-terminal-host"]').exists()).toBe(true);
    expect(fake.calls.filter((entry) => entry.name === "plugin.terminal.attach")).toHaveLength(1);

    await host.sync([uiManifest(2)]);
    await flushPromises();
    expect(mounted.find('[data-test="thread-terminal-host"]').exists()).toBe(false);
    expect(fake.calls.some((entry) => entry.name === "plugin.terminal.detach")).toBe(true);
    expect(fake.calls.some((entry) => entry.name === "terminal.close")).toBe(false);

    await host.sync([]);
    await flushPromises();
    expect(mounted.find('[data-test="thread-terminal-host"]').exists()).toBe(true);
    const attaches = fake.calls.filter((entry) => entry.name === "plugin.terminal.attach").length;
    expect(attaches).toBe(2);
    mounted.unmount();
    host.dispose();
  });

  it("connects when a terminal.view override is removed and releases when it returns", async () => {
    const fake = fakeWith({
      "plugin.terminal.sessions": unavailable,
      "terminal.open": () => ({ terminalId: "term-core", generation: "g1", cols: 80, rows: 24 }),
      "terminal.resize": () => ({ ok: true }),
      "terminal.close": () => ({ ok: true }),
    });
    const store = createThreadEngine(fake.client);
    const host = await overrideHost(store, "terminal.view");
    const wrapper = mount(ThreadTerminal, { props: { store, scope }, global: { provide: hostProvide(host) } });
    await flushPromises();
    expect(wrapper.find('[data-test="thread-terminal-host"]').exists()).toBe(false);
    expect(fake.calls.some((entry) => entry.name === "terminal.open")).toBe(false);

    await host.sync([]);
    await flushPromises();
    expect(wrapper.find('[data-test="thread-terminal-host"]').exists()).toBe(true);
    expect(fake.calls.filter((entry) => entry.name === "terminal.open")).toHaveLength(1);

    await host.sync([uiManifest(2)]);
    await flushPromises();
    expect(wrapper.find('[data-test="thread-terminal-host"]').exists()).toBe(false);
    expect(fake.calls.find((entry) => entry.name === "terminal.close")?.input).toMatchObject({
      instanceId: "i1",
      terminalId: "term-core",
    });

    await host.sync([]);
    await flushPromises();
    expect(fake.calls.filter((entry) => entry.name === "terminal.open")).toHaveLength(2);
    wrapper.unmount();
    host.dispose();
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

  it("terminates a plugin viewer through the server conditional-close RPC without raw terminal.close", async () => {
    const conditional: Array<Record<string, unknown>> = [];
    let attachedViewerId = "";
    const fake = fakeWith({
      "plugin.terminal.sessions": () => ({
        sessions: [{ id: "term-1", sessionId: "term-1", terminalId: "term-1", cwd: "/repo", alive: true, viewerCount: 1, bufferBytes: 0 }],
      }),
      "plugin.terminal.attach": (input) => {
        attachedViewerId = (input as { viewerId: string }).viewerId;
        return {
          sessionId: "term-1", terminalId: "term-1", buffer: "", replay: "", lastSeq: 0,
          truncated: false, viewerId: attachedViewerId, viewers: [attachedViewerId],
          viewerCount: 1, canWrite: true,
        };
      },
      "plugin.terminal.closeIfUnwatched": (input) => {
        conditional.push(input as Record<string, unknown>);
        return {
          sessionId: "term-1", viewerId: attachedViewerId, detached: true,
          viewers: [], viewerCount: 0, closed: true, outcome: "closed",
        };
      },
      "plugin.terminal.detach": () => { throw new Error("terminate must not use two-step detach"); },
      "terminal.close": () => { throw new Error("terminate must not raw-close a shared PTY"); },
    });
    const store = createThreadEngine(fake.client);
    const wrapper = mount(ThreadTerminal, { props: { store, scope } });
    await flushPromises();
    const result = await (wrapper.vm as unknown as {
      terminate: () => Promise<Record<string, unknown>>;
    }).terminate();
    await flushPromises();
    expect(result).toMatchObject({ ok: true, outcome: "closed", closed: true });
    expect(conditional).toEqual([{ instanceId: "i1", sessionId: "term-1", viewerId: attachedViewerId }]);
    expect(fake.calls.some((entry) => entry.name === "plugin.terminal.detach")).toBe(false);
    expect(fake.calls.some((entry) => entry.name === "terminal.close")).toBe(false);
    wrapper.unmount();
    await flushPromises();
    expect(conditional).toHaveLength(1);
  });

  it("returns a retryable handle when conditional close fails and retries with the same viewer", async () => {
    let attempts = 0;
    let attachedViewerId = "";
    const fake = fakeWith({
      "plugin.terminal.sessions": () => ({
        sessions: [{ id: "term-1", sessionId: "term-1", terminalId: "term-1", cwd: "/repo", alive: true, viewerCount: 1, bufferBytes: 0 }],
      }),
      "plugin.terminal.attach": (input) => {
        attachedViewerId = (input as { viewerId: string }).viewerId;
        return {
          sessionId: "term-1", terminalId: "term-1", buffer: "", replay: "", lastSeq: 0,
          truncated: false, viewerId: attachedViewerId, viewers: [attachedViewerId],
          viewerCount: 1, canWrite: true,
        };
      },
      "plugin.terminal.closeIfUnwatched": () => {
        attempts += 1;
        if (attempts === 1) {
          return {
            sessionId: "term-1", viewerId: attachedViewerId, detached: true,
            viewers: [], viewerCount: 0, closed: false, outcome: "close-failed", error: "kill failed",
          };
        }
        return {
          sessionId: "term-1", viewerId: attachedViewerId, detached: false,
          viewers: [], viewerCount: 0, closed: true, outcome: "closed",
        };
      },
    });
    const store = createThreadEngine(fake.client);
    const wrapper = mount(ThreadTerminal, { props: { store, scope } });
    await flushPromises();
    const vm = wrapper.vm as unknown as { terminate: () => Promise<Record<string, unknown>> };
    const first = await vm.terminate();
    await flushPromises();
    expect(first).toMatchObject({
      ok: false,
      outcome: "close-failed",
      error: "kill failed",
      retryable: true,
      handle: { kind: "plugin", instanceId: "i1", terminalId: "term-1", viewerId: attachedViewerId },
    });
    const second = await vm.terminate();
    await flushPromises();
    expect(second).toMatchObject({ ok: true, outcome: "closed", closed: true });
    expect(attempts).toBe(2);
    expect(fake.calls.some((entry) => entry.name === "terminal.close")).toBe(false);
    wrapper.unmount();
    await flushPromises();
  });

  it("terminates a plugin viewer without closing the PTY while another viewer remains", async () => {
    let attachedViewerId = "";
    const fake = fakeWith({
      "plugin.terminal.sessions": () => ({
        sessions: [{ id: "term-1", sessionId: "term-1", terminalId: "term-1", cwd: "/repo", alive: true, viewerCount: 2, bufferBytes: 0 }],
      }),
      "plugin.terminal.attach": (input) => {
        attachedViewerId = (input as { viewerId: string }).viewerId;
        return {
          sessionId: "term-1", terminalId: "term-1", buffer: "", replay: "", lastSeq: 0,
          truncated: false, viewerId: attachedViewerId, viewers: [attachedViewerId, "other"],
          viewerCount: 2, canWrite: true,
        };
      },
      "plugin.terminal.closeIfUnwatched": () => ({
        sessionId: "term-1", viewerId: attachedViewerId, detached: true,
        viewers: ["other"], viewerCount: 1, controllerId: "other", closed: false, outcome: "still-watched",
      }),
      "terminal.close": () => { throw new Error("other viewers must survive"); },
    });
    const store = createThreadEngine(fake.client);
    const wrapper = mount(ThreadTerminal, { props: { store, scope } });
    await flushPromises();
    const result = await (wrapper.vm as unknown as {
      terminate: () => Promise<Record<string, unknown>>;
    }).terminate();
    await flushPromises();
    expect(result).toMatchObject({
      ok: true, outcome: "still-watched", closed: false, viewerCount: 1, viewers: ["other"], controllerId: "other",
    });
    expect(fake.calls.filter((entry) => entry.name === "plugin.terminal.closeIfUnwatched")).toHaveLength(1);
    expect(fake.calls.some((entry) => entry.name === "terminal.close")).toBe(false);
    expect(fake.calls.some((entry) => entry.name === "plugin.terminal.detach")).toBe(false);
    wrapper.unmount();
    await flushPromises();
  });

  it("closes a private core fallback, reports a retryable handle on failure, and retries it", async () => {
    let closeAttempts = 0;
    const fake = fakeWith({
      "plugin.terminal.sessions": unavailable,
      "terminal.open": () => ({ terminalId: "term-core", generation: "g1", cols: 80, rows: 24 }),
      "terminal.resize": () => ({ ok: true }),
      "terminal.close": () => {
        closeAttempts += 1;
        if (closeAttempts === 1) throw new Error("close failed");
        return { ok: true };
      },
    });
    const store = createThreadEngine(fake.client);
    const wrapper = mount(ThreadTerminal, { props: { store, scope } });
    await flushPromises();
    const vm = wrapper.vm as unknown as { terminate: () => Promise<Record<string, unknown>> };
    const first = await vm.terminate();
    await flushPromises();
    expect(first).toMatchObject({
      ok: false,
      outcome: "failed",
      error: "close failed",
      retryable: true,
      handle: { kind: "core", instanceId: "i1", terminalId: "term-core" },
    });
    const second = await vm.terminate();
    await flushPromises();
    expect(second).toMatchObject({ ok: true, outcome: "closed", closed: true });
    expect(closeAttempts).toBe(2);
    wrapper.unmount();
    await flushPromises();
    expect(closeAttempts).toBe(2);
  });

  it("closes a newly opened core PTY attached through the plugin using conditional close only", async () => {
    let attachedViewerId = "";
    const fake = fakeWith({
      "plugin.terminal.sessions": () => ({ sessions: [] }),
      "terminal.open": () => ({ terminalId: "term-new", generation: "g1", cols: 80, rows: 24 }),
      "plugin.terminal.attach": (input) => {
        attachedViewerId = (input as { viewerId: string }).viewerId;
        return {
          sessionId: "term-new", terminalId: "term-new", buffer: "", replay: "", lastSeq: 0,
          truncated: false, viewerId: attachedViewerId, viewers: [attachedViewerId],
          viewerCount: 1, canWrite: true,
        };
      },
      "plugin.terminal.closeIfUnwatched": () => ({
        sessionId: "term-new", viewerId: attachedViewerId, detached: true,
        viewers: [], viewerCount: 0, closed: true, outcome: "closed",
      }),
      "terminal.close": () => { throw new Error("must not use raw close once plugin owns the viewer"); },
    });
    const store = createThreadEngine(fake.client);
    const wrapper = mount(ThreadTerminal, { props: { store, scope } });
    await flushPromises();
    const result = await (wrapper.vm as unknown as {
      terminate: () => Promise<Record<string, unknown>>;
    }).terminate();
    await flushPromises();
    expect(result).toMatchObject({ ok: true, outcome: "closed", closed: true });
    expect(fake.calls.find((entry) => entry.name === "plugin.terminal.closeIfUnwatched")?.input).toEqual({
      instanceId: "i1", sessionId: "term-new", viewerId: attachedViewerId,
    });
    expect(fake.calls.some((entry) => entry.name === "terminal.close")).toBe(false);
    wrapper.unmount();
    await flushPromises();
  });

  it("terminates a plugin session through conditional close exactly once across repeated calls and unmount", async () => {
    let attachedViewerId = "";
    const fake = fakeWith({
      "plugin.terminal.sessions": () => ({
        sessions: [{ id: "term-1", sessionId: "term-1", terminalId: "term-1", cwd: "/repo", alive: true, viewerCount: 1, bufferBytes: 0 }],
      }),
      "plugin.terminal.attach": (input) => {
        attachedViewerId = (input as { viewerId: string }).viewerId;
        return {
          sessionId: "term-1", terminalId: "term-1", buffer: "", replay: "", lastSeq: 0,
          truncated: false, viewerId: attachedViewerId, viewers: [attachedViewerId],
          viewerCount: 1, canWrite: true,
        };
      },
      "plugin.terminal.closeIfUnwatched": () => ({
        sessionId: "term-1", viewerId: attachedViewerId, detached: true,
        viewers: [], viewerCount: 0, closed: true, outcome: "closed",
      }),
      "plugin.terminal.detach": () => { throw new Error("mutually exclusive lifecycle"); },
      "terminal.close": () => { throw new Error("no raw close after conditional close"); },
    });
    const store = createThreadEngine(fake.client);
    const wrapper = mount(ThreadTerminal, { props: { store, scope } });
    await flushPromises();
    const vm = wrapper.vm as unknown as { terminate: () => Promise<Record<string, unknown>> };
    expect(await vm.terminate()).toMatchObject({ ok: true, outcome: "closed", closed: true });
    await flushPromises();
    expect(await vm.terminate()).toMatchObject({ ok: true, outcome: "nothing", closed: false });
    await flushPromises();

    expect(fake.calls.filter((entry) => entry.name === "plugin.terminal.closeIfUnwatched")).toHaveLength(1);
    expect(fake.calls.some((entry) => entry.name === "plugin.terminal.detach")).toBe(false);
    expect(fake.calls.some((entry) => entry.name === "terminal.close")).toBe(false);

    wrapper.unmount();
    await flushPromises();
    expect(fake.calls.filter((entry) => entry.name === "plugin.terminal.closeIfUnwatched")).toHaveLength(1);
  });

  it("terminates an owned core terminal once and leaves the subsequent unmount as a no-op", async () => {
    const fake = fakeWith({
      "plugin.terminal.sessions": unavailable,
      "terminal.open": () => ({ terminalId: "term-core", generation: "g1", cols: 80, rows: 24 }),
      "terminal.resize": () => ({ ok: true }),
      "terminal.close": () => ({ ok: true }),
    });
    const store = createThreadEngine(fake.client);
    const wrapper = mount(ThreadTerminal, { props: { store, scope } });
    await flushPromises();
    const vm = wrapper.vm as unknown as { terminate: () => Promise<void> };
    await vm.terminate();
    await flushPromises();
    await vm.terminate();
    await flushPromises();
    expect(fake.calls.filter((entry) => entry.name === "terminal.close")).toHaveLength(1);
    expect(fake.calls.find((entry) => entry.name === "terminal.close")?.input).toMatchObject({
      instanceId: "i1",
      terminalId: "term-core",
    });

    wrapper.unmount();
    await flushPromises();
    expect(fake.calls.filter((entry) => entry.name === "terminal.close")).toHaveLength(1);
  });

  it("requests an explicitly exclusive fallback PTY when plugin sessions are unavailable", async () => {
    const openInputs: Array<Record<string, unknown>> = [];
    const fake = fakeWith({
      "plugin.terminal.sessions": unavailable,
      "terminal.open": (input) => {
        openInputs.push(input as Record<string, unknown>);
        return { terminalId: "term-private", generation: "g1", cols: 80, rows: 24 };
      },
      "terminal.input": () => ({ ok: true }),
      "terminal.resize": () => ({ ok: true }),
      "terminal.close": () => ({ ok: true }),
    });
    const store = createThreadEngine(fake.client);
    const wrapper = mount(ThreadTerminal, { props: { store, scope } });
    await flushPromises();
    expect(openInputs).toHaveLength(1);
    expect(openInputs[0]).toMatchObject({ instanceId: "i1", threadId: "t1", exclusive: true });

    await wrapper.get('[data-test="key-esc"]').trigger("click");
    await flushPromises();
    expect(fake.calls.find((entry) => entry.name === "terminal.input")?.input).toMatchObject({
      terminalId: "term-private",
    });

    const result = await (wrapper.vm as unknown as {
      terminate: () => Promise<Record<string, unknown>>;
    }).terminate();
    await flushPromises();
    expect(result).toMatchObject({ ok: true, outcome: "closed", closed: true });
    expect(fake.calls.find((entry) => entry.name === "terminal.close")?.input).toEqual({
      instanceId: "i1", terminalId: "term-private",
    });
    wrapper.unmount();
    await flushPromises();
  });

  it("creates an exclusive fallback instead of using a shared listed session when attach is unavailable", async () => {
    const openInputs: Array<Record<string, unknown>> = [];
    const fake = fakeWith({
      "plugin.terminal.sessions": () => ({
        sessions: [{ id: "term-shared", sessionId: "term-shared", terminalId: "term-shared", threadId: "t1", cwd: "/repo", alive: true, viewerCount: 0, bufferBytes: 0 }],
      }),
      "plugin.terminal.attach": unavailable,
      "terminal.open": (input) => {
        openInputs.push(input as Record<string, unknown>);
        return { terminalId: "term-private", generation: "g1", cols: 80, rows: 24 };
      },
      "terminal.input": () => ({ ok: true }),
      "terminal.resize": () => ({ ok: true }),
      "terminal.close": () => ({ ok: true }),
    });
    const store = createThreadEngine(fake.client);
    const wrapper = mount(ThreadTerminal, { props: { store, scope } });
    await flushPromises();
    expect(openInputs).toEqual([expect.objectContaining({
      instanceId: "i1", threadId: "t1", exclusive: true,
    })]);
    await wrapper.get('[data-test="key-esc"]').trigger("click");
    await flushPromises();
    expect(fake.calls.find((entry) => entry.name === "terminal.input")?.input).toMatchObject({
      terminalId: "term-private",
    });
    expect(fake.calls.some((entry) => entry.name === "terminal.close")).toBe(false);

    const result = await (wrapper.vm as unknown as {
      terminate: () => Promise<Record<string, unknown>>;
    }).terminate();
    await flushPromises();
    expect(result).toMatchObject({ ok: true, outcome: "closed" });
    expect(fake.calls.filter((entry) => entry.name === "terminal.close").map((entry) => entry.input)).toEqual([
      { instanceId: "i1", terminalId: "term-private" },
    ]);
    wrapper.unmount();
    await flushPromises();
  });

  it("abandons a newly created shared PTY safely and opens a private fallback when viewer attach fails", async () => {
    const openInputs: Array<Record<string, unknown>> = [];
    const conditional: Array<Record<string, unknown>> = [];
    const fake = fakeWith({
      "plugin.terminal.sessions": () => ({ sessions: [] }),
      "plugin.terminal.attach": () => {
        throw new Error("temporary attach failure");
      },
      "terminal.open": (input) => {
        openInputs.push(input as Record<string, unknown>);
        return {
          terminalId: openInputs.length === 1 ? "term-shared" : "term-private",
          generation: `g${openInputs.length}`,
          cols: 80,
          rows: 24,
        };
      },
      "plugin.terminal.closeIfUnwatched": (input) => {
        conditional.push(input as Record<string, unknown>);
        return {
          sessionId: "term-shared", detached: false, viewers: [], viewerCount: 0,
          closed: true, outcome: "closed",
        };
      },
      "terminal.input": () => ({ ok: true }),
      "terminal.resize": () => ({ ok: true }),
      "terminal.close": () => ({ ok: true }),
    });
    const store = createThreadEngine(fake.client);
    const wrapper = mount(ThreadTerminal, { props: { store, scope } });
    await flushPromises();
    expect(openInputs).toHaveLength(2);
    expect(openInputs[0]?.exclusive).toBeUndefined();
    expect(openInputs[1]).toMatchObject({ instanceId: "i1", threadId: "t1", exclusive: true });
    expect(conditional).toHaveLength(1);
    expect(conditional[0]).toMatchObject({ instanceId: "i1", sessionId: "term-shared" });
    expect(typeof conditional[0]?.viewerId).toBe("string");
    expect(fake.calls.some((entry) => entry.name === "terminal.close")).toBe(false);

    await wrapper.get('[data-test="key-esc"]').trigger("click");
    await flushPromises();
    expect(fake.calls.find((entry) => entry.name === "terminal.input")?.input).toMatchObject({
      terminalId: "term-private",
    });

    const result = await (wrapper.vm as unknown as {
      terminate: () => Promise<Record<string, unknown>>;
    }).terminate();
    await flushPromises();
    expect(result).toMatchObject({ ok: true, outcome: "closed" });
    expect(fake.calls.filter((entry) => entry.name === "terminal.close").map((entry) => entry.input)).toEqual([
      { instanceId: "i1", terminalId: "term-private" },
    ]);
    wrapper.unmount();
    await flushPromises();
  });

  it("does not let a failed pending release mask a new PTY opened by Retry", async () => {
    const openInputs: Array<Record<string, unknown>> = [];
    const closeInputs: string[] = [];
    const fake = fakeWith({
      "plugin.terminal.sessions": unavailable,
      "terminal.open": (input) => {
        openInputs.push(input as Record<string, unknown>);
        return {
          terminalId: openInputs.length === 1 ? "term-old" : "term-new",
          generation: `g${openInputs.length}`,
          cols: 80,
          rows: 24,
        };
      },
      "terminal.input": () => ({ ok: true }),
      "terminal.resize": () => ({ ok: true }),
      "terminal.close": (input) => {
        closeInputs.push((input as { terminalId: string }).terminalId);
        if (closeInputs.length === 1) throw new Error("close failed");
        return { ok: true };
      },
    });
    const store = createThreadEngine(fake.client);
    const wrapper = mount(ThreadTerminal, { props: { store, scope } });
    await flushPromises();
    const vm = wrapper.vm as unknown as { terminate: () => Promise<Record<string, unknown>> };

    const failed = await vm.terminate();
    await flushPromises();
    expect(failed).toMatchObject({
      ok: false,
      retryable: true,
      handle: { kind: "core", terminalId: "term-old" },
    });

    await wrapper.setProps({ active: false });
    await flushPromises();
    await wrapper.setProps({ active: true });
    await flushPromises();
    expect(openInputs).toHaveLength(2);
    expect(openInputs[1]).toMatchObject({ exclusive: true });

    const closed = await vm.terminate();
    await flushPromises();
    expect(closed).toMatchObject({ ok: true, outcome: "closed", closed: true });
    expect(closeInputs).toEqual(["term-old", "term-new"]);
    wrapper.unmount();
    await flushPromises();
  });
});

describe("Wave 4B unwatched terminal cleanup", () => {
  it("conditionally closes each alive session in the thread through the server and counts outcomes", async () => {
    const calls: Array<{ name: string; input: unknown; routing?: unknown }> = [];
    const outcomes: Record<string, Record<string, unknown>> = {
      "term-a": { outcome: "closed", closed: true },
      "term-busy": { outcome: "still-watched", closed: false, viewerCount: 1 },
      "term-b": { outcome: "closed", closed: true },
      "term-gone": { outcome: "absent", closed: false },
      "term-fail": { outcome: "close-failed", closed: false, error: "pty kill failed" },
    };
    const caller: PluginRpcCaller = {
      async rpc<T>(name: string, input: unknown, routing?: { instanceId?: string }): Promise<T> {
        calls.push({ name, input, routing });
        if (name === "plugin.terminal.sessions") {
          return {
            sessions: [
              { terminalId: "term-a", threadId: "th1", alive: true, viewerCount: 0 },
              { terminalId: "term-busy", threadId: "th1", alive: true, viewerCount: 2 },
              { terminalId: "term-dead", threadId: "th1", alive: false, viewerCount: 0 },
              { terminalId: "term-other", threadId: "th2", alive: true, viewerCount: 0 },
              { terminalId: "term-b", threadId: "th1", alive: true, viewerCount: 0 },
              { terminalId: "term-gone", threadId: "th1", alive: true, viewerCount: 0 },
              { terminalId: "term-fail", threadId: "th1", alive: true, viewerCount: 0 },
            ],
          } as T;
        }
        if (name === "plugin.terminal.closeIfUnwatched") {
          const id = (input as { sessionId: string }).sessionId;
          return {
            sessionId: id,
            viewerId: undefined,
            detached: false,
            viewers: [],
            viewerCount: 0,
            ...outcomes[id],
          } as T;
        }
        throw new Error(`unexpected RPC ${name}`);
      },
    };

    const summary = await closeUnwatchedThreadTerminals(caller, { instanceId: "i1", threadId: "th1" });

    expect(summary).toMatchObject({
      closed: 2,
      stillWatched: 1,
      absent: 1,
    });
    expect(summary.lookupUnavailable).toBeUndefined();
    expect(summary.failures).toEqual([{
      handle: { kind: "plugin", instanceId: "i1", terminalId: "term-fail" },
      outcome: "close-failed",
      error: "pty kill failed",
    }]);
    expect(calls[0]).toMatchObject({
      name: "plugin.terminal.sessions",
      input: { instanceId: "i1", threadId: "th1" },
      routing: { instanceId: "i1" },
    });
    expect(calls.slice(1)).toEqual(["term-a", "term-busy", "term-b", "term-gone", "term-fail"].map((id) => ({
      name: "plugin.terminal.closeIfUnwatched",
      input: { instanceId: "i1", sessionId: id },
      routing: { instanceId: "i1" },
    })));
    expect(calls.some((call) => call.name === "terminal.close")).toBe(false);
  });

  it("reports unavailable session enumeration instead of core-closing", async () => {
    const calls: string[] = [];
    const caller: PluginRpcCaller = {
      async rpc<T>(name: string): Promise<T> {
        calls.push(name);
        throw new ThreadRpcError("unknown-rpc", 404);
      },
    };
    const summary = await closeUnwatchedThreadTerminals(caller, { instanceId: "i1", threadId: "th1" });
    expect(summary).toMatchObject({
      closed: 0,
      stillWatched: 0,
      absent: 0,
      failures: [],
      lookupUnavailable: true,
    });
    expect(summary.lookupError).toBeTruthy();
    expect(calls).toEqual(["plugin.terminal.sessions"]);
  });

  it("records unavailable and failed conditional closes with retry handles and never raw-closes core", async () => {
    const calls: string[] = [];
    let retryClosed = false;
    const caller: PluginRpcCaller = {
      async rpc<T>(name: string, input: unknown): Promise<T> {
        calls.push(name);
        if (name === "plugin.terminal.sessions") {
          return {
            sessions: [
              { terminalId: "term-1", threadId: "th1", alive: true, viewerCount: 0 },
              { terminalId: "term-2", threadId: "th1", alive: true, viewerCount: 0 },
            ],
          } as T;
        }
        if (name === "terminal.close") throw new Error("must never raw close");
        if (name === "plugin.terminal.closeIfUnwatched") {
          const id = (input as { sessionId: string }).sessionId;
          if (id === "term-1") throw new ThreadRpcError("unknown-rpc", 404);
          return { sessionId: id, detached: false, viewers: [], viewerCount: 0, closed: false, outcome: "close-failed", error: "busy" } as T;
        }
        throw new Error(`unexpected RPC ${name}`);
      },
    };
    const summary = await closeUnwatchedThreadTerminals(caller, { instanceId: "i1", threadId: "th1" });
    expect(summary.failures).toEqual([
      { handle: { kind: "plugin", instanceId: "i1", terminalId: "term-1" }, outcome: "unavailable", error: "unknown-rpc" },
      { handle: { kind: "plugin", instanceId: "i1", terminalId: "term-2" }, outcome: "close-failed", error: "busy" },
    ]);
    expect(calls.filter((name) => name === "plugin.terminal.closeIfUnwatched")).toHaveLength(2);
    expect(calls).not.toContain("terminal.close");

    const retryCaller: PluginRpcCaller = {
      async rpc<T>(name: string): Promise<T> {
        if (name !== "plugin.terminal.closeIfUnwatched") throw new Error(`unexpected retry RPC ${name}`);
        retryClosed = true;
        return { sessionId: "term-1", detached: false, viewers: [], viewerCount: 0, closed: true, outcome: "closed" } as T;
      },
    };
    const retried = await releaseTerminalHandle(retryCaller, summary.failures[0].handle);
    expect(retried).toMatchObject({ ok: true, outcome: "closed", closed: true });
    expect(retryClosed).toBe(true);
  });

  it("continues past a failed close while preserving successful closes and a retry handle", async () => {
    const attempted: string[] = [];
    const caller: PluginRpcCaller = {
      async rpc<T>(name: string, input: unknown): Promise<T> {
        if (name === "plugin.terminal.sessions") {
          return {
            sessions: [
              { terminalId: "term-1", threadId: "th1", alive: true, viewerCount: 0 },
              { terminalId: "term-2", threadId: "th1", alive: true, viewerCount: 0 },
              { terminalId: "term-3", threadId: "th1", alive: true, viewerCount: 0 },
            ],
          } as T;
        }
        const id = (input as { sessionId: string }).sessionId;
        attempted.push(id);
        if (id === "term-2") {
          return { sessionId: id, detached: false, viewers: [], viewerCount: 0, closed: false, outcome: "close-failed", error: "busy" } as T;
        }
        return { sessionId: id, detached: false, viewers: [], viewerCount: 0, closed: true, outcome: "closed" } as T;
      },
    };
    const summary = await closeUnwatchedThreadTerminals(caller, { instanceId: "i1", threadId: "th1" });
    expect(summary.closed).toBe(2);
    expect(summary.failures).toHaveLength(1);
    expect(summary.failures[0].handle).toEqual({ kind: "plugin", instanceId: "i1", terminalId: "term-2" });
    expect(attempted).toEqual(["term-1", "term-2", "term-3"]);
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
    await wrapper.get('[data-test="desktop-stream-legacy"]').trigger("click");
    await flushPromises();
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

  it("disconnects when a desktop.view override takes over and reconnects when it is removed", async () => {
    const fake = fakeWith({
      "desktop.open": () => ({
        streamId: "stream-1",
        wsPath: "/desktop/stream-1",
        expiresAt: Date.now() + 60_000,
        security: "none",
      }),
      "desktop.close": () => ({ ok: true }),
    });
    const store = createThreadEngine(fake.client);
    // Born with the override already enabled (overrideHost syncs at
    // construction): the native surface starts hidden behind it.
    const host = await overrideHost(store, "desktop.view");
    const wrapper = mount(ThreadDesktop, { props: { store, scope }, global: { provide: hostProvide(host) } });
    await flushPromises();
    expect(wrapper.find('[data-test="thread-desktop-host"]').exists()).toBe(false);
    expect(fake.calls.some((entry) => entry.name === "desktop.open")).toBe(false);

    // Unload the override: the native default (encoded stream) returns.
    await host.sync([]);
    await flushPromises();
    expect(wrapper.find('[data-test="desktop-stream"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="thread-desktop-host"]').exists()).toBe(false);
    expect(fake.calls.filter((entry) => entry.name === "desktop.open")).toHaveLength(0);
    expect(desktop.connect).not.toHaveBeenCalled();

    // Enter the explicit RFB surface and confirm the tunnel is open.
    await wrapper.get('[data-test="desktop-stream-legacy"]').trigger("click");
    await flushPromises();
    await flushPromises();
    expect(wrapper.find('[data-test="thread-desktop-host"]').exists()).toBe(true);
    expect(fake.calls.filter((entry) => entry.name === "desktop.open")).toHaveLength(1);
    expect(desktop.connect).toHaveBeenCalledTimes(1);

    // Override takes over again: the open RFB connection must be
    // closed against its owning instance and disposed.
    await host.sync([uiManifest(2)]);
    await flushPromises();
    expect(wrapper.find('[data-test="thread-desktop-host"]').exists()).toBe(false);
    expect(fake.calls.find((entry) => entry.name === "desktop.close")?.input).toMatchObject({
      instanceId: "i1",
      streamId: "stream-1",
    });
    expect(desktop.connection.dispose).toHaveBeenCalled();

    // Override removed again: RFB reconnects exactly once more.
    await host.sync([]);
    await flushPromises();
    await flushPromises();
    expect(wrapper.find('[data-test="thread-desktop-host"]').exists()).toBe(true);
    expect(fake.calls.filter((entry) => entry.name === "desktop.open")).toHaveLength(2);
    expect(desktop.connect).toHaveBeenCalledTimes(2);
    wrapper.unmount();
    host.dispose();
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
    // UI-007: templates default-collapsed — expand via the summary toggle first.
    await wrapper.get('[data-test="agents-templates-toggle"]').trigger("click");
    await flushPromises();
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

  it("sends an explicit empty env object when every environment row is cleared", async () => {
    const fake = fakeWith({
      "plugin.admin.agents.list": () => ({
        agents: [{ name: "reviewer", driver: "claude", env: { TOKEN: "abc" } }],
        templates: [],
        catalog: [],
      }),
      "plugin.admin.agents.upsert": (input) => ({ agent: { name: (input as { name: string }).name, driver: "claude" } }),
    });
    const store = createThreadEngine(fake.client);
    const wrapper = mount(AgentsManager, { props: { store, instanceId: "i1" } });
    await flushPromises();

    await wrapper.get('[data-test="agents-edit-reviewer"]').trigger("click");
    expect((wrapper.get('[data-test="agents-env"]').element as HTMLTextAreaElement).value).toBe("TOKEN=abc");
    await wrapper.get('[data-test="agents-env"]').setValue("");
    await wrapper.get('[data-test="agents-form"]').trigger("submit");
    await flushPromises();

    expect(fake.calls.find((entry) => entry.name === "plugin.admin.agents.upsert")?.input).toMatchObject({ env: {} });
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
