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
import {
  fakeClient,
  makeRuntimeStatus,
  makeThread,
  makeWorkspace,
  officialPluginManifests,
} from "./helpers";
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

  // A still-pending status read for the previous instance must not
  // block the new instance's first read: the shared in-flight flag is
  // per-scope state, and the old read finishing must not clear the new
  // scope's in-flight marking either.
  it("reads the new instance immediately while the old instance's status is still pending", async () => {
    let resolveA!: (value: unknown) => void;
    const aStatus = new Promise<unknown>((resolve) => { resolveA = resolve; });
    const statusCalls: string[] = [];
    const fake = fakeClient({
      "plugin.remote_ctrl.lease.status": (input) => {
        const { instanceId } = input as { instanceId?: string };
        statusCalls.push(instanceId ?? "");
        if (instanceId === "i2") return { active: true, lease: { leaseId: "lease-B", holderName: "Ben", transport: "rfb" } };
        return aStatus;
      },
      "plugin.remote_ctrl.lease.release": () => ({ ok: true, stopReason: "user-stop" }),
    });
    const store = createThreadEngine(fake.client);
    const wrapper = mount(RemoteControlNotice, { props: { store, instanceId: "i1" } });
    await flushPromises();
    expect(wrapper.find('[data-test="remote-control-notice"]').exists()).toBe(false);

    await wrapper.setProps({ instanceId: "i2" });
    await flushPromises();
    // B issued its own status read right away and shows its own lease,
    // without waiting for A's pending read or the next poll tick.
    expect(statusCalls).toEqual(["i1", "i2"]);
    expect(wrapper.get('[data-test="remote-control-notice-holder"]').text()).toContain("Ben");

    // A's late completion is inert for B: still Ben, no clobber.
    resolveA({ active: true, lease: { leaseId: "lease-A", holderName: "Ada", transport: "webrtc" } });
    await flushPromises();
    expect(wrapper.get('[data-test="remote-control-notice-holder"]').text()).toContain("Ben");
    wrapper.unmount();
  });

  // Returning to a previously shown instance starts a NEW scope for it:
  // a status/disconnect still in flight from the earlier visit to the
  // same instance id must not be mistaken for the current visit's
  // result (comparing instanceId alone cannot tell them apart).
  it("ignores a stale status from an earlier visit to the same instance", async () => {
    const pending: Array<(value: unknown) => void> = [];
    const fake = fakeClient({
      "plugin.remote_ctrl.lease.status": (input) => {
        const { instanceId } = input as { instanceId?: string };
        if (instanceId === "i2") return { active: true, lease: { leaseId: "lease-B", holderName: "Ben", transport: "rfb" } };
        return new Promise<unknown>((resolve) => { pending.push(resolve); });
      },
      "plugin.remote_ctrl.lease.release": () => ({ ok: true, stopReason: "user-stop" }),
    });
    const store = createThreadEngine(fake.client);
    const wrapper = mount(RemoteControlNotice, { props: { store, instanceId: "i1" } });
    await flushPromises();
    await wrapper.setProps({ instanceId: "i2" });
    await flushPromises();
    expect(wrapper.get('[data-test="remote-control-notice-holder"]').text()).toContain("Ben");

    await wrapper.setProps({ instanceId: "i1" });
    await flushPromises();
    // New visit to i1 issued its own read; the first visit's pending
    // read is still open (second i1 request). Resolving the FIRST (stale)
    // one with an old lease must not surface as the current visit's state.
    expect(pending).toHaveLength(2);
    pending[0]({ active: true, lease: { leaseId: "lease-OLD", holderName: "OldAda", transport: "webrtc" } });
    await flushPromises();
    expect(wrapper.find('[data-test="remote-control-notice"]').exists()).toBe(false);

    pending[1]({ active: true, lease: { leaseId: "lease-NEW", holderName: "NewAda", transport: "webrtc" } });
    await flushPromises();
    expect(wrapper.get('[data-test="remote-control-notice-holder"]').text()).toContain("NewAda");
    wrapper.unmount();
  });

  it("does not let a stale Disconnect from an earlier visit clear the new visit's busy or lease", async () => {
    const releases: Array<(value: unknown) => void> = [];
    const fake = fakeClient({
      "plugin.remote_ctrl.lease.status": (input) => {
        const { instanceId } = input as { instanceId?: string };
        return instanceId === "i2"
          ? { active: true, lease: { leaseId: "lease-B", holderName: "Ben", transport: "rfb" } }
          : { active: true, lease: { leaseId: "lease-A", holderName: "Ada", transport: "webrtc" } };
      },
      "plugin.remote_ctrl.lease.release": (input) => {
        const { instanceId } = input as { instanceId?: string };
        if (instanceId !== "i1") return { ok: true, stopReason: "user-stop" };
        return new Promise<unknown>((resolve) => { releases.push(resolve); });
      },
    });
    const store = createThreadEngine(fake.client);
    const wrapper = mount(RemoteControlNotice, { props: { store, instanceId: "i1" } });
    await flushPromises();
    // First visit: Disconnect in flight, then leave for i2 and come back.
    await wrapper.get('[data-test="remote-control-notice-disconnect"]').trigger("click").catch(() => undefined);
    await flushPromises();
    expect(releases).toHaveLength(1);
    expect((wrapper.get('[data-test="remote-control-notice-disconnect"]').element as HTMLButtonElement).disabled).toBe(true);
    await wrapper.setProps({ instanceId: "i2" });
    await flushPromises();
    await wrapper.setProps({ instanceId: "i1" });
    await flushPromises();
    expect(wrapper.get('[data-test="remote-control-notice-holder"]').text()).toContain("Ada");
    // New visit's own Disconnect goes in flight (busy, second release);
    // the stale first-visit release then succeeds late — it must neither
    // clear the new visit's lease nor release its busy state.
    await wrapper.get('[data-test="remote-control-notice-disconnect"]').trigger("click").catch(() => undefined);
    await flushPromises();
    expect(releases).toHaveLength(2);
    expect((wrapper.get('[data-test="remote-control-notice-disconnect"]').element as HTMLButtonElement).disabled).toBe(true);
    releases[0]({ ok: true, stopReason: "user-stop" });
    await flushPromises();
    await flushPromises();
    expect(wrapper.find('[data-test="remote-control-notice"]').exists()).toBe(true);
    expect(wrapper.get('[data-test="remote-control-notice-holder"]').text()).toContain("Ada");
    expect((wrapper.get('[data-test="remote-control-notice-disconnect"]').element as HTMLButtonElement).disabled).toBe(true);
    releases[1]({ ok: true, stopReason: "user-stop" });
    await flushPromises();
    expect(wrapper.find('[data-test="remote-control-notice"]').exists()).toBe(false);
    wrapper.unmount();
  });

  // pollMs is only a test seam here (no production caller passes it),
  // but its input behaviour predates the scope work: changing it on
  // the SAME instance merely retimes the poll. It must not flash the
  // banner, drop an in-flight Disconnect result, or re-enable the
  // button while that release is still running.
  it("keeps the same instance's notice and in-flight release when only pollMs changes", async () => {
    let resolveRelease!: (value: unknown) => void;
    const release = new Promise<unknown>((resolve) => { resolveRelease = resolve; });
    const fake = fakeClient({
      "plugin.remote_ctrl.lease.status": () => ({ active: true, lease: { leaseId: "lease-A", holderName: "Ada", transport: "webrtc" } }),
      "plugin.remote_ctrl.lease.release": () => release,
    });
    const store = createThreadEngine(fake.client);
    const wrapper = mount(RemoteControlNotice, { props: { store, instanceId: "i1", pollMs: 60_000 } });
    await flushPromises();
    expect(wrapper.get('[data-test="remote-control-notice-holder"]').text()).toContain("Ada");
    await wrapper.get('[data-test="remote-control-notice-disconnect"]').trigger("click").catch(() => undefined);
    await flushPromises();
    expect((wrapper.get('[data-test="remote-control-notice-disconnect"]').element as HTMLButtonElement).disabled).toBe(true);

    await wrapper.setProps({ pollMs: 120_000 });
    await flushPromises();
    // No flash: same banner visible, still busy on the same release.
    expect(wrapper.find('[data-test="remote-control-notice"]').exists()).toBe(true);
    expect(wrapper.get('[data-test="remote-control-notice-holder"]').text()).toContain("Ada");
    expect((wrapper.get('[data-test="remote-control-notice-disconnect"]').element as HTMLButtonElement).disabled).toBe(true);

    // The in-flight release's own result still lands on this instance.
    resolveRelease({ ok: true, stopReason: "user-stop" });
    await flushPromises();
    await flushPromises();
    expect(wrapper.find('[data-test="remote-control-notice"]').exists()).toBe(false);
    wrapper.unmount();
  });

  // Clearing the instance (no active scope) must stop the poll timer
  // right away — the previous interval must not keep firing refresh
  // (against no instance / a stale scope) until unmount or reselection.
  it("stops polling immediately when the instance is cleared", async () => {
    vi.useFakeTimers();
    try {
      const statusIds: Array<string | undefined> = [];
      const fake = fakeClient({
        "plugin.remote_ctrl.lease.status": (input) => {
          statusIds.push((input as { instanceId?: string }).instanceId);
          return { active: true, lease: { leaseId: "lease-A", holderName: "Ada", transport: "webrtc" } };
        },
        "plugin.remote_ctrl.lease.release": () => ({ ok: true, stopReason: "user-stop" }),
      });
      const store = createThreadEngine(fake.client);
      const wrapper = mount(RemoteControlNotice, { props: { store, instanceId: "i1", pollMs: 1_000 } });
      await flushPromises();
      expect(wrapper.get('[data-test="remote-control-notice-holder"]').text()).toContain("Ada");
      const afterMount = statusIds.length;
      expect(vi.getTimerCount()).toBeGreaterThan(0);

      await wrapper.setProps({ instanceId: undefined });
      // The interval itself is gone — not merely neutered by refresh's guard.
      expect(vi.getTimerCount()).toBe(0);
      await vi.advanceTimersByTimeAsync(5_000);
      await flushPromises();
      expect(statusIds.length).toBe(afterMount);
      expect(wrapper.find('[data-test="remote-control-notice"]').exists()).toBe(false);

      // Reselecting an instance resumes with an immediate read.
      await wrapper.setProps({ instanceId: "i1" });
      await flushPromises();
      expect(statusIds.length).toBeGreaterThan(afterMount);
      expect(wrapper.get('[data-test="remote-control-notice-holder"]').text()).toContain("Ada");
      wrapper.unmount();
    } finally {
      vi.useRealTimers();
    }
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
      "plugins.list": () => ({ plugins: officialPluginManifests() }),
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
