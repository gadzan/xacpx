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

import RemoteControlNotice from "../../components/RemoteControlNotice.vue";
import WorkbenchShell from "../../thread/WorkbenchShell.vue";
import { createThreadEngine } from "../../thread/store";
import { fakeClient, makeRuntimeStatus, makeThread, makeWorkspace } from "./helpers";

function leaseHandlers(status: () => unknown, release?: (input: unknown) => unknown) {
  return {
    "plugin.remote_ctrl.lease.status": status,
    "plugin.remote_ctrl.lease.release": release ?? (() => ({ ok: true, stopReason: "user-stop" })),
  };
}

describe("host being-controlled notice", () => {
  it("names who holds the lease and releases only that lease", async () => {
    const released: unknown[] = [];
    const status = () => ({
      active: true,
      lease: { leaseId: "lease-7", holderName: "Web workbench", transport: "webrtc" },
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

    // Exactly one release, for this lease only; never plugin enable/disable.
    expect(released).toEqual([{ instanceId: "i1", leaseId: "lease-7", reason: "user-stop" }]);
    expect(fake.calls.filter((entry) => entry.name === "plugin.remote_ctrl.lease.release")).toHaveLength(1);
    expect(fake.calls.some((entry) => entry.name.startsWith("plugins."))).toBe(false);
    expect(wrapper.find('[data-test="remote-control-notice"]').exists()).toBe(false);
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
