import { describe, expect, it, vi } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import { nextTick } from "vue";

vi.mock("../../lib/terminal-adapter", () => ({
  createTerminalAdapter: () => ({
    ready: async () => {},
    write: async () => {},
    resize: () => {},
    resetAndReplay: async () => {},
    dispose: () => {},
    focus: () => {},
    getSelection: () => "",
    setTheme: () => {},
    scrollLines: () => {},
    fit: () => ({ cols: 80, rows: 24 }),
    localGeometry: () => null,
    cols: () => 80,
    rows: () => 24,
  }),
}));
vi.mock("../../lib/pwa-update", async () => {
  const { ref } = await import("vue");
  return { pwaUpdateReady: ref(false), applyPwaUpdate: vi.fn() };
});

import ThreadDesktop from "../../thread/ThreadDesktop.vue";
import RemoteControlNotice from "../../components/RemoteControlNotice.vue";
import WorkbenchShell from "../../thread/WorkbenchShell.vue";
import { createThreadEngine } from "../../thread/store";
import { fakeClient, makeRuntimeStatus, makeThread, makeWorkspace } from "./helpers";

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

function streamFor(name: string) {
  return { streamId: `${name}-stream`, wsPath: `/desktop/${name}-stream`, expiresAt: Date.now() + 60_000, security: "none" as const };
}

function desktopHandlers(open: (input: unknown) => unknown) {
  return {
    "desktop.open": open,
    "desktop.close": () => ({ ok: true }),
  };
}

const capabilities = {
  transports: ["rfb"],
  preferredTransport: "rfb",
  rfbAvailable: true,
  webrtcSignalingReady: false,
  displays: [{ id: "d1", label: "Main display" }],
  policy: { clipboardSyncEnabled: false, allowTakeover: false, preferredTransport: "rfb" },
};

function leaseHandlers(status: () => unknown, release?: (input: unknown) => unknown) {
  return {
    "plugin.remote_ctrl.lease.status": status,
    "plugin.remote_ctrl.lease.release": release ?? (() => ({ ok: true, stopReason: "user-stop" })),
  };
}

describe("desktop capability probing", () => {
  it("probes the same instance once and reuses what it already knows", async () => {
    let probes = 0;
    const fake = fakeClient({
      ...desktopHandlers(() => streamFor("s")),
      "plugin.remote_ctrl.capabilities": () => {
        probes += 1;
        return capabilities;
      },
      "plugin.remote_ctrl.lease.acquire": () => ({ lease: { leaseId: "lease-1" } }),
      "plugin.remote_ctrl.lease.heartbeat": () => ({ active: true }),
      "plugin.remote_ctrl.lease.release": () => ({ ok: true }),
    });
    const store = createThreadEngine(fake.client);
    const wrapper = mount(ThreadDesktop, { props: { store, scope, active: true } });
    await flushPromises();

    expect(probes).toBe(1);
    expect(wrapper.get('[data-test="thread-desktop-transport"]').text()).toContain("RFB");

    // Leaving the tab closes the lease; coming back must not re-probe.
    await wrapper.setProps({ active: false });
    await flushPromises();
    await wrapper.setProps({ active: true });
    await flushPromises();

    expect(probes).toBe(1);
    expect(fake.calls.filter((entry) => entry.name === "plugin.remote_ctrl.lease.acquire")).toHaveLength(2);
  });

  it("keeps the cached capabilities across a remount", async () => {
    let probes = 0;
    const fake = fakeClient({
      ...desktopHandlers(() => streamFor("s")),
      "plugin.remote_ctrl.capabilities": () => {
        probes += 1;
        return capabilities;
      },
      "plugin.remote_ctrl.lease.acquire": () => ({ lease: { leaseId: "lease-1" } }),
      "plugin.remote_ctrl.lease.heartbeat": () => ({ active: true }),
      "plugin.remote_ctrl.lease.release": () => ({ ok: true }),
    });
    const store = createThreadEngine(fake.client);
    const first = mount(ThreadDesktop, { props: { store, scope, active: true } });
    await flushPromises();
    expect(probes).toBe(1);
    first.unmount();

    const second = mount(ThreadDesktop, { props: { store, scope, active: true } });
    await flushPromises();
    expect(probes).toBe(1);
    expect(second.get('[data-test="thread-desktop-transport"]').text()).toContain("RFB");
  });

  it("offers a retry for a failure a retry could clear", async () => {
    let opens = 0;
    let breakOpen = true;
    const fake = fakeClient({
      ...desktopHandlers(() => {
        opens += 1;
        if (breakOpen) throw Object.assign(new Error("instance offline"), { code: "instance-offline" });
        return streamFor("s");
      }),
      "plugin.remote_ctrl.capabilities": () => {
        throw Object.assign(new Error("instance offline"), { code: "instance-offline" });
      },
    });
    const store = createThreadEngine(fake.client);
    const wrapper = mount(ThreadDesktop, { props: { store, scope, active: true, locale: "zh" } });
    await flushPromises();

    const card = wrapper.get('[data-test="thread-desktop-unavailable"]');
    expect(card.text()).toContain("instance offline");
    expect(wrapper.get('[data-test="thread-desktop-retry"]').text()).toContain("重试");

    breakOpen = false;
    await wrapper.get('[data-test="thread-desktop-retry"]').trigger("click");
    await flushPromises();

    expect(opens).toBe(2);
    expect(wrapper.find('[data-test="thread-desktop-unavailable"]').exists()).toBe(false);
  });

  it("explains an auth refusal instead of offering a retry that cannot help", async () => {
    const fake = fakeClient({
      ...desktopHandlers(() => {
        throw Object.assign(new Error("proprietary VNC auth is not supported in v1"), { code: "desktop-auth-unsupported" });
      }),
      "plugin.remote_ctrl.capabilities": () => capabilities,
      "plugin.remote_ctrl.lease.acquire": () => ({ lease: { leaseId: "lease-1" } }),
      "plugin.remote_ctrl.lease.heartbeat": () => ({ active: true }),
      "plugin.remote_ctrl.lease.release": () => ({ ok: true }),
    });
    const store = createThreadEngine(fake.client);
    const wrapper = mount(ThreadDesktop, { props: { store, scope, active: true, locale: "zh" } });
    await flushPromises();

    const card = wrapper.get('[data-test="thread-desktop-unavailable"]');
    expect(card.text()).toContain("认证方式");
    expect(wrapper.find('[data-test="thread-desktop-retry"]').exists()).toBe(false);
    expect(wrapper.get('[data-test="thread-desktop-reconnect"]').attributes("disabled")).toBeDefined();
  });

  it("explains that desktop sharing is off and keeps the retry out of sight", async () => {
    const fake = fakeClient({
      ...desktopHandlers(() => {
        throw new Error("desktop open failed");
      }),
      "plugin.remote_ctrl.capabilities": () => ({
        transports: [],
        preferredTransport: "rfb",
        rfbAvailable: false,
        webrtcSignalingReady: false,
        displays: [],
        policy: {},
      }),
    });
    const store = createThreadEngine(fake.client);
    const wrapper = mount(ThreadDesktop, { props: { store, scope, active: true, locale: "zh" } });
    await flushPromises();

    expect(wrapper.find('[data-test="thread-desktop-transport"]').exists()).toBe(false);
    const card = wrapper.get('[data-test="thread-desktop-unavailable"]');
    expect(card.text()).toContain("桌面共享");
    expect(wrapper.find('[data-test="thread-desktop-retry"]').exists()).toBe(false);
  });
});

describe("host being-controlled notice", () => {
  it("names who holds the lease and releases only that lease", async () => {
    const released: unknown[] = [];
    const status = () => ({
      active: true,
      lease: { leaseId: "lease-7", holderName: "Web workbench", transport: "rfb" },
      inputOwner: false,
    });
    const fake = fakeClient(leaseHandlers(status, (input) => {
      released.push(input);
      return { ok: true, stopReason: "user-stop" };
    }));
    const store = createThreadEngine(fake.client);
    const wrapper = mount(RemoteControlNotice, { props: { store, instanceId: "i1" } });
    await flushPromises();

    const notice = wrapper.get('[data-test="remote-control-notice"]');
    expect(notice.text()).toContain("being controlled remotely");
    expect(wrapper.get('[data-test="remote-control-notice-holder"]').text()).toContain("Web workbench");

    await wrapper.get('[data-test="remote-control-notice-disconnect"]').trigger("click");
    await flushPromises();

    expect(released).toEqual([{ instanceId: "i1", leaseId: "lease-7", reason: "user-stop" }]);
    expect(wrapper.find('[data-test="remote-control-notice"]').exists()).toBe(false);
    // Disconnecting one lease must never touch the plugin itself.
    expect(fake.calls.some((entry) => entry.name.startsWith("plugins."))).toBe(false);
  });

  it("renders nothing while no lease is held", async () => {
    const fake = fakeClient(leaseHandlers(() => ({ active: false, inputOwner: false })));
    const store = createThreadEngine(fake.client);
    const wrapper = mount(RemoteControlNotice, { props: { store, instanceId: "i1" } });
    await flushPromises();

    expect(wrapper.find('[data-test="remote-control-notice"]').exists()).toBe(false);
  });

  it("renders nothing when the remote-control plugin is missing", async () => {
    const fake = fakeClient({
      "plugin.remote_ctrl.lease.status": () => {
        throw Object.assign(new Error("unknown-rpc: plugin.remote_ctrl.lease.status"), { code: "unknown-rpc" });
      },
    });
    const store = createThreadEngine(fake.client);
    const wrapper = mount(RemoteControlNotice, { props: { store, instanceId: "i1" } });
    await flushPromises();

    expect(wrapper.find('[data-test="remote-control-notice"]').exists()).toBe(false);
  });
});

describe("workbench host notice placement", () => {
  async function mountShell(handlers: Record<string, unknown>) {
    const fake = fakeClient({
      "remote.instances.list": () => ({ instances: [makeRuntimeStatus("i1")] }),
      "threads.list": () => ({ items: [makeThread({ id: "t1", title: "Ship" })] }),
      "workspaces.list": () => ({ workspaces: [makeWorkspace("w1")] }),
      "plugins.list": () => ({ plugins: [] }),
      ...handlers,
    });
    const store = createThreadEngine(fake.client);
    const wrapper = mount(WorkbenchShell, {
      props: { store, initialPanes: [{ instanceId: "i1", threadId: "t1" }], autoLoad: false },
    });
    await flushPromises();
    await flushPromises();
    return { fake, wrapper };
  }

  it("shows the notice inside the workbench while a lease is held", async () => {
    const { wrapper } = await mountShell(leaseHandlers(() => ({
      active: true,
      lease: { leaseId: "lease-9", holderName: "Web workbench", transport: "webrtc" },
      inputOwner: false,
    })));
    const notice = wrapper.get('[data-test="workbench-shell"] [data-test="remote-control-notice"]');
    expect(notice.text()).toContain("WebRTC");
    wrapper.unmount();
  });

  it("keeps the workbench clean when nobody holds the lease", async () => {
    const { wrapper } = await mountShell(leaseHandlers(() => ({ active: false, inputOwner: false })));
    await nextTick();
    expect(wrapper.find('[data-test="workbench-shell"] [data-test="remote-control-notice"]').exists()).toBe(false);
    wrapper.unmount();
  });
});
