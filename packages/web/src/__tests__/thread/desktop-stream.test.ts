import { describe, expect, it, vi } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";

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

import ThreadDesktop from "../../thread/ThreadDesktop.vue";
import WorkbenchShell from "../../thread/WorkbenchShell.vue";
import { createThreadEngine } from "../../thread/store";
import {
  DESKTOP_TRANSPORT_TIMEOUT_MS,
  desktopFrameIntervalMs,
  runDesktopLadder,
  type DesktopStreamProfile,
} from "../../lib/desktop-stream";
import { fakeClient, makeRuntimeStatus, makeThread, makeWorkspace } from "./helpers";

const scope = { instanceId: "i1", threadId: "t1" };

const profile: DesktopStreamProfile = {
  quality: "relay",
  maxBitrateKbps: 1_500,
  maxFps: 15,
  maxEdge: 1_280,
  jpegQuality: 7,
};

const status = {
  available: true,
  platform: "linux",
  capture: { supported: true, backend: "x11grab" },
  encoder: { present: true, version: "6.1.1" },
  codec: "image/jpeg",
  mode: "encoded",
  profile,
  frameBudgetBytes: 18_750,
  transports: ["direct", "relay", "screenshots"],
  leaseRequired: true,
  screenshotIntervalMs: 1_000,
};

const frameBytes = Buffer.from([0xff, 0xd8, 0x41, 0x42, 0xff, 0xd9]).toString("base64");

function streamHandlers(overrides: Record<string, unknown> = {}) {
  return {
    "plugin.desktop_stream.status": () => status,
    "plugin.desktop_stream.open": () => ({
      streamId: "ds_1",
      mode: "encoded",
      codec: "image/jpeg",
      profile,
      frameBudgetBytes: 18_750,
      transports: ["direct", "relay", "screenshots"],
      degraded: false,
    }),
    "plugin.desktop_stream.frame": () => ({
      seq: 1,
      contentType: "image/jpeg",
      dataBase64: frameBytes,
      bytes: 6,
      capturedAt: "2026-01-01T00:00:00.000Z",
      reused: false,
      dropped: 0,
    }),
    "plugin.desktop_stream.screenshot": () => ({
      contentType: "image/jpeg",
      dataBase64: frameBytes,
      bytes: 6,
      capturedAt: "2026-01-01T00:00:00.000Z",
      reused: false,
    }),
    "plugin.desktop_stream.close": () => ({ ok: true }),
    "plugin.remote_ctrl.capabilities": () => ({
      transports: ["rfb"],
      preferredTransport: "rfb",
      rfbAvailable: true,
      webrtcSignalingReady: false,
      displays: [{ id: "d1", label: "Main display" }],
      policy: { preferredTransport: "rfb" },
    }),
    "plugin.remote_ctrl.lease.acquire": () => ({ lease: { leaseId: "lease-1" } }),
    "plugin.remote_ctrl.lease.heartbeat": () => ({ active: true }),
    "plugin.remote_ctrl.lease.release": () => ({ ok: true }),
    ...overrides,
  };
}

describe("desktop stream transport ladder", () => {
  it("uses the direct path and never touches the relay when it works", async () => {
    const direct = vi.fn(async () => "ok");
    const relay = vi.fn(async () => "ok");
    const stills = vi.fn(async () => "ok");
    const outcome = await runDesktopLadder([
      { transport: "direct", run: direct },
      { transport: "relay", run: relay },
      { transport: "screenshots", run: stills },
    ]);
    expect(outcome).toEqual({ transport: "direct", degraded: false });
    expect(direct).toHaveBeenCalledTimes(1);
    expect(relay).not.toHaveBeenCalled();
    expect(stills).not.toHaveBeenCalled();
  });

  it("falls back to the relay only after the direct path fails", async () => {
    const stills = vi.fn(async () => "ok");
    const outcome = await runDesktopLadder([
      { transport: "direct", run: async () => { throw new Error("direct path refused"); } },
      { transport: "relay", run: async () => "ok" },
      { transport: "screenshots", run: stills },
    ]);
    expect(outcome.transport).toBe("relay");
    expect(outcome.degraded).toBe(false);
    expect(outcome.reason).toContain("direct path refused");
    expect(stills).not.toHaveBeenCalled();
  });

  it("drops to still frames only when direct and relay both fail, and marks the downgrade", async () => {
    const outcome = await runDesktopLadder([
      { transport: "direct", run: async () => { throw new Error("direct down"); } },
      { transport: "relay", run: async () => { throw new Error("relay down"); } },
      { transport: "screenshots", run: async () => "still" },
    ], DESKTOP_TRANSPORT_TIMEOUT_MS);
    expect(outcome.transport).toBe("screenshots");
    expect(outcome.degraded).toBe(true);
    expect(outcome.reason).toContain("direct down");
    expect(outcome.reason).toContain("relay down");
  });

  it("treats a hanging transport as failed and moves on", async () => {
    const outcome = await runDesktopLadder([
      { transport: "direct", run: () => new Promise(() => {}) },
      { transport: "relay", run: async () => "ok" },
    ], 20);
    expect(outcome.transport).toBe("relay");
    expect(outcome.reason).toContain("timed out");
  });

  it("polls no faster than the profile allows", () => {
    expect(desktopFrameIntervalMs(profile)).toBe(Math.round(1_000 / 15));
    expect(desktopFrameIntervalMs({ ...profile, maxFps: 1 })).toBe(1_000);
  });
});

describe("ThreadDesktop uses the encoded stream, not the RFB byte bridge", () => {
  async function mountDesktop(handlers = streamHandlers(), hostMode: "local" | "relay" = "local") {
    const fake = fakeClient({
      "desktop.open": () => {
        throw new Error("the RFB tunnel must not be opened for the default picture");
      },
      "desktop.close": () => ({ ok: true }),
      ...handlers,
    }, { config: async () => ({ hostMode }) });
    const store = createThreadEngine(fake.client);
    const wrapper = mount(ThreadDesktop, { props: { store, scope, active: true } });
    await flushPromises();
    await flushPromises();
    return { fake, wrapper };
  }

  it("opens the encoded stream and never dials the legacy tunnel", async () => {
    const { fake, wrapper } = await mountDesktop();
    expect(wrapper.find('[data-test="desktop-stream"]').exists()).toBe(true);
    expect(wrapper.get('[data-test="desktop-stream-transport"]').attributes("data-transport")).toBe("direct");
    expect(wrapper.get('[data-test="desktop-stream-frame"]').attributes("src")).toContain("data:image/jpeg;base64,");
    expect(desktop.connect).not.toHaveBeenCalled();
    expect(fake.calls.some((entry) => entry.name === "desktop.open")).toBe(false);
    wrapper.unmount();
  });

  it("reports the encoded caps the host sent", async () => {
    const { wrapper } = await mountDesktop();
    expect(wrapper.get('[data-test="desktop-stream-profile"]').text()).toBe("1280px · 15fps · 1500kbps");
    expect(wrapper.get('[data-test="desktop-stream-transport"]').text()).toContain("Direct");
    wrapper.unmount();
  });

  it("uses the relay transport when the workbench only has a hub path", async () => {
    const { wrapper } = await mountDesktop(streamHandlers(), "relay");
    expect(wrapper.get('[data-test="desktop-stream-transport"]').attributes("data-transport")).toBe("relay");
    wrapper.unmount();
  });

  it("marks a picture as degraded when both live transports fail", async () => {
    const { wrapper } = await mountDesktop(streamHandlers({
      "plugin.desktop_stream.frame": () => {
        throw Object.assign(new Error("stream-frame-unavailable"), { code: "stream-frame-unavailable" });
      },
    }));
    expect(wrapper.find('[data-test="desktop-stream-degraded"]').exists()).toBe(true);
    expect(wrapper.get('[data-test="desktop-stream-degraded"]').text()).toContain("one still frame per second");
    expect(wrapper.get('[data-test="desktop-stream-transport"]').attributes("data-transport")).toBe("screenshots");
    expect(wrapper.find('[data-test="desktop-stream-frame"]').exists()).toBe(true);
    wrapper.unmount();
  });

  it("says which platform cannot capture and leaves the legacy door open", async () => {
    const { wrapper } = await mountDesktop(streamHandlers({
      "plugin.desktop_stream.status": () => ({
        ...status,
        available: false,
        platform: "darwin",
        capture: { supported: false, reason: "macOS capture needs ScreenCaptureKit; the legacy RFB path stays available there" },
      }),
    }));
    // boot() falls back to the legacy tunnel instead of leaving a dead panel.
    expect(wrapper.find('[data-test="thread-desktop"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="desktop-stream"]').exists()).toBe(false);
    wrapper.unmount();
  });
});

describe("desktop entry gating", () => {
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
    // The desktop entry lives in the ··· menu while no desktop panel is open.
    await wrapper.get('[data-test="workbench-more-toggle"]').trigger("click");
    await flushPromises();
    return wrapper;
  }

  it("hides the desktop entry when the stream plugin is not enabled", async () => {
    const wrapper = await mountShell({
      "plugin.desktop_stream.status": () => {
        throw Object.assign(new Error("unknown-rpc: plugin.desktop_stream.status"), { code: "unknown-rpc" });
      },
    });
    expect(wrapper.find('[data-test="workbench-more-menu"] [data-test="workbench-tool-desktop"]').exists()).toBe(false);
    wrapper.unmount();
  });

  it("keeps the desktop entry when the instance can stream", async () => {
    const wrapper = await mountShell({ "plugin.desktop_stream.status": () => status });
    expect(wrapper.find('[data-test="workbench-more-menu"] [data-test="workbench-tool-desktop"]').exists()).toBe(true);
    wrapper.unmount();
  });
});
