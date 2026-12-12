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
import {
  REMOTE_CONTROL_NOTICE_HEIGHT_VAR,
  remoteNoticeDockTopPx,
} from "../../lib/remote-notice-height";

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

  // Scope ownership across an instance switch: the component stays
  // mounted while Shell passes the new active instance. The previous
  // instance's lease must never render (or stay clickable) as the new
  // instance's state — neither the stale row left by the switch nor a
  // late Disconnect completion for the old instance may clear, rewrite
  // or error over the new instance's own notice.
  it("does not show the old instance's lease as the new instance's while its status is in flight", async () => {
    let resolveB!: (value: unknown) => void;
    const bStatus = new Promise<unknown>((resolve) => { resolveB = resolve; });
    const fake = fakeClient({
      "plugin.remote_ctrl.lease.status": (input) => {
        const { instanceId } = input as { instanceId?: string };
        if (instanceId === "i2") return bStatus;
        return { active: true, lease: { leaseId: "lease-A", holderName: "Ada", transport: "webrtc" } };
      },
      "plugin.remote_ctrl.lease.release": () => ({ ok: true, stopReason: "user-stop" }),
    });
    const store = createThreadEngine(fake.client);
    const wrapper = mount(RemoteControlNotice, { props: { store, instanceId: "i1" } });
    await flushPromises();
    expect(wrapper.get('[data-test="remote-control-notice-holder"]').text()).toContain("Ada");

    await wrapper.setProps({ instanceId: "i2" });
    await flushPromises();
    // B's status is still in flight: A's banner (and its Disconnect) must
    // already be gone — it belongs to the previous instance.
    expect(wrapper.find('[data-test="remote-control-notice"]').exists()).toBe(false);

    resolveB({ active: true, lease: { leaseId: "lease-B", holderName: "Ben", transport: "rfb" } });
    await flushPromises();
    expect(wrapper.get('[data-test="remote-control-notice-holder"]').text()).toContain("Ben");
    wrapper.unmount();
  });

  it("ignores a late Disconnect outcome for the old instance after switching to a leased new one", async () => {
    let rejectARelease!: (error: Error) => void;
    const aRelease = new Promise<unknown>((_resolve, reject) => { rejectARelease = reject; });
    const fake = fakeClient({
      "plugin.remote_ctrl.lease.status": (input) => {
        const { instanceId } = input as { instanceId?: string };
        return instanceId === "i2"
          ? { active: true, lease: { leaseId: "lease-B", holderName: "Ben", transport: "rfb" } }
          : { active: true, lease: { leaseId: "lease-A", holderName: "Ada", transport: "webrtc" } };
      },
      "plugin.remote_ctrl.lease.release": (input) => {
        const { instanceId } = input as { instanceId?: string };
        return instanceId === "i1" ? aRelease : { ok: true, stopReason: "user-stop" };
      },
    });
    const store = createThreadEngine(fake.client);
    const wrapper = mount(RemoteControlNotice, { props: { store, instanceId: "i1" } });
    await flushPromises();
    expect(wrapper.get('[data-test="remote-control-notice-holder"]').text()).toContain("Ada");

    // Disconnect A (still in flight), then switch to leased B; B's status
    // resolves first and shows B's own notice.
    const click = wrapper.get('[data-test="remote-control-notice-disconnect"]').trigger("click").catch(() => undefined);
    await flushPromises();
    await wrapper.setProps({ instanceId: "i2" });
    await flushPromises();
    expect(wrapper.get('[data-test="remote-control-notice-holder"]').text()).toContain("Ben");

    // A's release now fails late: it must not error over or clear B's notice.
    rejectARelease(new Error("lease release failed late"));
    await flushPromises();
    await click;
    await flushPromises();
    expect(wrapper.find('[data-test="remote-control-notice-error"]').exists()).toBe(false);
    expect(wrapper.get('[data-test="remote-control-notice-holder"]').text()).toContain("Ben");
    const button = wrapper.get('[data-test="remote-control-notice-disconnect"]');
    expect((button.element as HTMLButtonElement).disabled).toBe(false);
    wrapper.unmount();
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

  it("docks the side panels below the notice when a lease is active at 1280px", async () => {
    // jsdom reports 0 heights; give the notice its real row height (41px).
    const rectSpy = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({
      x: 0, y: 0, width: 800, height: 41, top: 0, right: 800, bottom: 41, left: 0,
      toJSON: () => ({}),
    } as DOMRect);
    try {
      const noLease = await mountShell(leaseHandlers(() => ({ active: false, inputOwner: false })));
      const noLeaseShell = noLease.wrapper.get('[data-test="workbench-shell"]').element as HTMLElement;
      const noLeaseHeight = Number.parseFloat(noLeaseShell.style.getPropertyValue(REMOTE_CONTROL_NOTICE_HEIGHT_VAR) || "0");
      const noLeaseDock = remoteNoticeDockTopPx(noLeaseHeight);
      noLease.wrapper.unmount();

      const held = await mountShell(leaseHandlers(() => ({
        active: true,
        lease: { leaseId: "lease-11", holderName: "Web workbench", transport: "webrtc" },
        inputOwner: false,
      })));
      const heldShell = held.wrapper.get('[data-test="workbench-shell"]').element as HTMLElement;
      const heldHeight = Number.parseFloat(heldShell.style.getPropertyValue(REMOTE_CONTROL_NOTICE_HEIGHT_VAR) || "0");
      const heldDock = remoteNoticeDockTopPx(heldHeight);
      // The dock the narrow side panels start at must clear the no-lease dock.
      expect(heldHeight).toBe(41);
      expect(noLeaseHeight).toBe(0);
      expect(heldDock).toBeGreaterThan(noLeaseDock);
      expect(heldDock).toBe(52 + 41);
      held.wrapper.unmount();
    } finally {
      rectSpy.mockRestore();
    }
  });
});
