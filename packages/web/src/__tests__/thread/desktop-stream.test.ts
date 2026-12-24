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
import DesktopStreamView from "../../thread/DesktopStreamView.vue";
import WorkbenchShell from "../../thread/WorkbenchShell.vue";
import { createThreadEngine } from "../../thread/store";
import {
  DESKTOP_TRANSPORT_TIMEOUT_MS,
  desktopFrameIntervalMs,
  runDesktopLadder,
  type DesktopStreamProfile,
} from "../../lib/desktop-stream";
import { desktopEntryDecision } from "../../lib/desktop-entry";
import { loadDesktopEntry, resetDesktopEntryCache } from "../../lib/desktop-stream-capability";
import {
  fakeClient,
  makeRuntimeStatus,
  makeThread,
  makeWorkspace,
  officialPluginManifests,
} from "./helpers";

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
  it("waits for the lease before opening, then opens exactly once", async () => {
    let resolveLease: ((ready: boolean) => void) | null = null;
    const leaseReady = vi.fn(
      () => new Promise<boolean>((resolve) => { resolveLease = resolve; }),
    );
    const { wrapper } = await mountStreamOnly(leaseReady);
    await flushPromises();
    // Nothing opened yet: the lease acquire is still in flight.
    expect(wrapper.find('[data-test="desktop-stream-frame"]').exists()).toBe(false);
    resolveLease!(true);
    await flushPromises();
    await flushPromises();
    expect(wrapper.find('[data-test="desktop-stream-frame"]').exists()).toBe(true);
    expect(wrapper.get('[data-test="desktop-stream-transport"]').attributes("data-transport")).toBe("direct");
    expect(leaseReady).toHaveBeenCalledTimes(1);
    wrapper.unmount();
  });

  it("retries exactly once when the lease was still acquiring at the first ask", async () => {
    let opens = 0;
    const fake = fakeClient({
      "desktop.open": () => { throw new Error("rfb must not open"); },
      "desktop.close": () => ({ ok: true }),
      ...streamHandlers({
        "plugin.desktop_stream.open": () => {
          opens += 1;
          if (opens === 1) throw Object.assign(new Error("open a remote-control lease first"), { code: "stream-lease-required" });
          return {
            streamId: "ds_1", mode: "encoded", codec: "image/jpeg", profile,
            frameBudgetBytes: 12_500, wireBudgetBytes: 12_500, wireBytesPerSecond: 187_500,
            transports: ["direct", "relay", "screenshots"], degraded: false,
          };
        },
      }),
    }, { config: async () => ({ hostMode: "local" as const }) });
    const store = createThreadEngine(fake.client);
    const wrapper = mount(DesktopStreamView, {
      props: { store, scope, active: true, leaseReady: async () => true },
    });
    await flushPromises();
    await flushPromises();
    expect(opens).toBe(2);
    expect(wrapper.find('[data-test="desktop-stream-frame"]').exists()).toBe(true);
    wrapper.unmount();
  });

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

async function mountStreamOnly(
  leaseReady: () => Promise<boolean> = async () => true,
  overrides: Record<string, unknown> = {},
  hostMode: "local" | "relay" = "local",
) {
  let opens = 0;
  const fake = fakeClient({
    "desktop.open": () => { throw new Error("rfb must not open"); },
    "desktop.close": () => ({ ok: true }),
    ...streamHandlers({
      "plugin.desktop_stream.open": () => {
        opens += 1;
        return {
          streamId: "ds_1",
          mode: "encoded",
          codec: "image/jpeg",
          profile,
          frameBudgetBytes: 12_500,
          wireBudgetBytes: 12_500,
          wireBytesPerSecond: 187_500,
          transports: ["direct", "relay", "screenshots"],
          degraded: false,
        };
      },
      ...overrides,
    }),
  }, { config: async () => ({ hostMode }) });
  const store = createThreadEngine(fake.client);
  // Mount the stream view directly so the injected leaseReady is the waiter.
  const wrapper = mount(DesktopStreamView, {
    props: { store, scope, active: true, leaseReady },
  });
  await flushPromises();
  await flushPromises();
  return { fake, wrapper, opens: () => opens };
}

describe("single-lease store: stream/RFB mode switches reuse our own lease", () => {
  // Faithful one-lease fake: a second acquire while a lease is held
  // (even by the same holder) throws lease-occupied, mirroring the
  // real RemoteControlStore. The default handlers above always
  // return lease-1 and hide this.
  function strictLeaseHandlers() {
    let held: { leaseId: string; holderId?: string } | null = null;
    let seq = 0;
    const stats = { acquires: 0, heartbeats: 0, releases: 0, occupiedThrows: 0 };
    const handlers = {
      "plugin.remote_ctrl.lease.acquire": (input: unknown) => {
        stats.acquires += 1;
        if (held) {
          stats.occupiedThrows += 1;
          throw Object.assign(new Error("lease-occupied"), { code: "lease-occupied" });
        }
        seq += 1;
        held = { leaseId: `lease-${seq}`, holderId: (input as { holderId?: string } | null)?.holderId };
        return { lease: held };
      },
      "plugin.remote_ctrl.lease.heartbeat": () => { stats.heartbeats += 1; return { active: true }; },
      "plugin.remote_ctrl.lease.release": (input: unknown) => {
        stats.releases += 1;
        if (held && (input as { leaseId?: string } | null)?.leaseId === held.leaseId) held = null;
        return { ok: true };
      },
    };
    return { handlers, stats, held: () => held };
  }

  it("stream -> RFB -> stream reuses the same lease, keeps heartbeat, releases once on close", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const { handlers, stats } = strictLeaseHandlers();
      const fake = fakeClient({
        "desktop.open": () => ({ streamId: "rfb-1", security: "none", wsPath: "/desktop/ws" }),
        "desktop.close": () => ({ ok: true }),
        ...streamHandlers(),
        ...handlers,
      });
      const store = createThreadEngine(fake.client);
      const wrapper = mount(ThreadDesktop, { props: { store, scope, active: true } });
      await flushPromises();
      await flushPromises();
      // Encoded stream holds our lease exactly once.
      expect(wrapper.find('[data-test="desktop-stream"]').exists()).toBe(true);
      expect(stats.acquires).toBe(1);
      // Explicit switch to legacy RFB must NOT re-acquire or report occupied.
      await wrapper.get('[data-test="desktop-stream-legacy"]').trigger("click");
      await flushPromises();
      await flushPromises();
      expect(wrapper.find('[data-test="thread-desktop"]').exists()).toBe(true);
      expect(stats.acquires).toBe(1);
      expect(stats.occupiedThrows).toBe(0);
      expect(wrapper.find('[data-test="thread-desktop-in-use"]').exists()).toBe(false);
      // Switch back to the encoded stream: still the same lease.
      await wrapper.get('[data-test="thread-desktop-use-stream"]').trigger("click");
      await flushPromises();
      await flushPromises();
      expect(wrapper.find('[data-test="desktop-stream"]').exists()).toBe(true);
      expect(stats.acquires).toBe(1);
      expect(stats.occupiedThrows).toBe(0);
      // Heartbeat continues on the same lease after the switches.
      const beatsBefore = stats.heartbeats;
      await vi.advanceTimersByTimeAsync(4_500);
      await flushPromises();
      expect(stats.heartbeats).toBeGreaterThan(beatsBefore);
      // Close/unmount releases exactly once.
      wrapper.unmount();
      await flushPromises();
      expect(stats.releases).toBe(1);
      expect(stats.acquires).toBe(1);
    } finally {
      vi.useRealTimers();
      // The hoisted connect spy is shared across this file; the RFB leg
      // legitimately dials it, so don't leak the count into later cases
      // (let any trailing timers settle first, then clear).
      await new Promise((r) => setTimeout(r, 0));
      desktop.connect.mockClear();
    }
  });

  it("a genuinely different holder still surfaces the in-use/conflict affordance", async () => {
    const { handlers, stats } = strictLeaseHandlers();
    // Pre-hold the single lease as another holder.
    (handlers["plugin.remote_ctrl.lease.acquire"] as (i: unknown) => unknown)({ holderId: "other-client" });
    const fake = fakeClient({
      "desktop.open": () => ({ streamId: "rfb-1", security: "none", wsPath: "/desktop/ws" }),
      "desktop.close": () => ({ ok: true }),
      ...streamHandlers(),
      ...handlers,
      "plugin.remote_ctrl.capabilities": () => ({
        transports: ["rfb"],
        preferredTransport: "rfb",
        rfbAvailable: true,
        webrtcSignalingReady: false,
        displays: [{ id: "d1", label: "Main display" }],
        policy: { preferredTransport: "rfb", allowTakeover: true },
      }),
    });
    const store = createThreadEngine(fake.client);
    const wrapper = mount(ThreadDesktop, { props: { store, scope, active: true } });
    await flushPromises();
    await flushPromises();
    expect(stats.occupiedThrows).toBeGreaterThan(0);
    // The in-use affordance lives on the RFB surface: switch there explicitly.
    await wrapper.get('[data-test="desktop-stream-legacy"]').trigger("click");
    await flushPromises();
    await flushPromises();
    expect(wrapper.find('[data-test="thread-desktop"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="thread-desktop-in-use"]').exists()).toBe(true);
    wrapper.unmount();
    await flushPromises();
    desktop.connect.mockClear();
  });

  it("one Legacy click opens the RFB tunnel exactly once; after eviction a mode switch acquires exactly once", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      let evicted = false;
      let desktopOpens = 0;
      const strict = strictLeaseHandlers();
      const handlers = {
        ...strict.handlers,
        "plugin.remote_ctrl.lease.heartbeat": () => {
          strict.stats.heartbeats += 1;
          return evicted ? { active: false, stopReason: "takeover" } : { active: true };
        },
      };
      const fake = fakeClient({
        "desktop.open": () => { desktopOpens += 1; return { streamId: "rfb-1", security: "none", wsPath: "/desktop/ws" }; },
        "desktop.close": () => ({ ok: true }),
        ...streamHandlers(),
        ...handlers,
      });
      const store = createThreadEngine(fake.client);
      const wrapper = mount(ThreadDesktop, { props: { store, scope, active: true } });
      await flushPromises();
      await flushPromises();
      expect(strict.stats.acquires).toBe(1);
      // One explicit Legacy click: exactly one RFB tunnel open.
      await wrapper.get('[data-test="desktop-stream-legacy"]').trigger("click");
      await flushPromises();
      await flushPromises();
      expect(wrapper.find('[data-test="thread-desktop"]').exists()).toBe(true);
      expect(desktopOpens).toBe(1);
      expect(strict.stats.acquires).toBe(1);
      // Eviction: next heartbeat reports takeover -> lease dropped, conflict raised.
      evicted = true;
      await vi.advanceTimersByTimeAsync(4_500);
      await flushPromises();
      expect(wrapper.find('[data-test="thread-desktop-in-use"]').exists()).toBe(true);
      // Mode switch after eviction: exactly one fresh acquire (not two).
      const acquiresBefore = strict.stats.acquires;
      await wrapper.get('[data-test="thread-desktop-use-stream"]').trigger("click");
      await flushPromises();
      await flushPromises();
      expect(strict.stats.acquires - acquiresBefore).toBe(1);
      expect(wrapper.find('[data-test="desktop-stream"]').exists()).toBe(true);
      wrapper.unmount();
      await flushPromises();
    } finally {
      vi.useRealTimers();
      await new Promise((r) => setTimeout(r, 0));
      desktop.connect.mockClear();
    }
  });

  it("A held -> scope switches to B in the same mount: releases on A, acquires+heartbeats on B, never cross-wired", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const seen = { acquires: [] as string[], heartbeats: [] as string[], releases: [] as string[] };
      const handlers = {
        "plugin.remote_ctrl.lease.acquire": (input: unknown) => {
          const instanceId = (input as { instanceId?: string })?.instanceId ?? "?";
          seen.acquires.push(instanceId);
          return { lease: { leaseId: `lease-for-${instanceId}` } };
        },
        "plugin.remote_ctrl.lease.heartbeat": (input: unknown) => {
          seen.heartbeats.push((input as { instanceId?: string })?.instanceId ?? "?");
          return { active: true };
        },
        "plugin.remote_ctrl.lease.release": (input: unknown) => {
          seen.releases.push((input as { instanceId?: string })?.instanceId ?? "?");
          return { ok: true };
        },
      };
      const fake = fakeClient({
        "desktop.open": () => ({ streamId: "rfb-1", security: "none", wsPath: "/desktop/ws" }),
        "desktop.close": () => ({ ok: true }),
        ...streamHandlers(),
        ...handlers,
      });
      const store = createThreadEngine(fake.client);
      const scopeA = { instanceId: "i-a", threadId: "t1" };
      const wrapper = mount(ThreadDesktop, { props: { store, scope: scopeA, active: true } });
      await flushPromises();
      await flushPromises();
      expect(seen.acquires).toEqual(["i-a"]);
      // Same mount, still active: the watch fires open() for the new scope.
      await wrapper.setProps({ scope: { instanceId: "i-b", threadId: "t1" } });
      await flushPromises();
      await flushPromises();
      expect(seen.acquires).toEqual(["i-a", "i-b"]);
      expect(seen.releases).toEqual(["i-a"]);
      // Heartbeat after the switch must target B, never A again.
      const beatsBefore = seen.heartbeats.length;
      await vi.advanceTimersByTimeAsync(4_500);
      await flushPromises();
      expect(seen.heartbeats.length).toBeGreaterThan(beatsBefore);
      expect(seen.heartbeats.slice(beatsBefore).every((id) => id === "i-b")).toBe(true);
      // Unmount releases the B lease on B, exactly once.
      wrapper.unmount();
      await flushPromises();
      expect(seen.releases).toEqual(["i-a", "i-b"]);
    } finally {
      vi.useRealTimers();
      await new Promise((r) => setTimeout(r, 0));
      desktop.connect.mockClear();
    }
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

  it("missing encoder: preflight names the controlled-machine fix; legacy tunnel stays an explicit choice", async () => {
    const { wrapper } = await mountDesktop(streamHandlers({
      "plugin.desktop_stream.status": () => ({
        ...status,
        available: false,
        encoder: { present: false, error: "spawn ffmpeg ENOENT" },
      }),
    }));
    // Stay on the stream panel (no silent switch). The legacy RFB tunnel
    // talks to a separate VNC service, so the header button still offers
    // it as the reader's explicit choice; the error state itself carries
    // no fallback button.
    expect(wrapper.find('[data-test="desktop-stream"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="thread-desktop"]').exists()).toBe(false);
    const error = wrapper.get('[data-test="desktop-stream-error"]');
    expect(error.text()).toContain("controlled machine");
    expect(error.text()).toContain("ffmpeg");
    expect(error.text()).toContain("separate VNC service");
    expect(wrapper.find('[data-test="desktop-stream-legacy-fallback"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="desktop-stream-legacy"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="desktop-stream-retry"]').exists()).toBe(true);
    wrapper.unmount();
  });

  it("Linux without a display session: X11 guidance, not an empty stream", async () => {
    const { wrapper } = await mountDesktop(streamHandlers({
      "plugin.desktop_stream.status": () => ({
        ...status,
        available: false,
        platform: "linux",
        capture: { supported: false, reason: "no X display to capture (DISPLAY is unset)" },
      }),
    }));
    expect(wrapper.find('[data-test="desktop-stream"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="thread-desktop"]').exists()).toBe(false);
    const error = wrapper.get('[data-test="desktop-stream-error"]');
    expect(error.text()).toContain("controlled machine");
    expect(error.text()).toContain("X11");
    expect(error.text()).toContain("display session");
    expect(wrapper.find('[data-test="desktop-stream-legacy-fallback"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="desktop-stream-retry"]').exists()).toBe(true);
    wrapper.unmount();
  });

  it("says which platform cannot capture and keeps the explicit legacy door in the header", async () => {
    const { wrapper } = await mountDesktop(streamHandlers({
      "plugin.desktop_stream.status": () => ({
        ...status,
        available: false,
        platform: "darwin",
        capture: { supported: false, reason: "macOS capture needs ScreenCaptureKit; the legacy RFB path stays available there" },
      }),
    }));
    // Preflight stays on the stream panel with the controlled-machine fix;
    // the legacy tunnel remains an explicit header choice. darwin capture
    // is unsupported here — the copy must not send the reader to X11.
    expect(wrapper.find('[data-test="desktop-stream"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="thread-desktop"]').exists()).toBe(false);
    const error = wrapper.get('[data-test="desktop-stream-error"]');
    expect(error.text()).toContain("controlled machine");
    expect(error.text()).toContain("separate VNC service");
    expect(error.text()).not.toContain("X11");
    expect(wrapper.find('[data-test="desktop-stream-legacy"]').exists()).toBe(true);
    // Explicit choice still reaches the legacy RFB surface.
    await wrapper.get('[data-test="desktop-stream-legacy"]').trigger("click");
    await flushPromises();
    expect(wrapper.find('[data-test="thread-desktop"]').exists()).toBe(true);
    wrapper.unmount();
  });
});

describe("shared desktop entry decision", () => {
  it("keeps the entry on a machine that cannot capture (legacy), hides it when the plugin is off", async () => {
    resetDesktopEntryCache();
    const cannotCapture = async () => ({
      ...status,
      available: false,
      capture: { supported: false, reason: "macOS capture needs ScreenCaptureKit" },
    });
    const legacy = await loadDesktopEntry(async () => cannotCapture(), "i-mac");
    expect(legacy.mode).toBe("legacy");
    expect(desktopEntryDecision({ available: false, encoderPresent: false, encoderError: "ffmpeg missing" }).mode).toBe("legacy");
    expect(desktopEntryDecision({ available: true }).mode).toBe("stream");

    resetDesktopEntryCache();
    const missing = await loadDesktopEntry(async () => {
      throw Object.assign(new Error("unknown-rpc: plugin.desktop_stream.status"), { code: "unknown-rpc" });
    }, "i-off");
    expect(missing.mode).toBe("none");
  });
});

describe("desktop entry gating", () => {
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

  it("keeps the desktop entry on a machine that cannot capture, straight to the legacy tunnel", async () => {
    const wrapper = await mountShell({
      "plugin.desktop_stream.status": () => ({
        ...status,
        available: false,
        platform: "darwin",
        capture: { supported: false, reason: "macOS capture needs ScreenCaptureKit; the legacy RFB path stays available there" },
      }),
    });
    expect(wrapper.find('[data-test="workbench-more-menu"] [data-test="workbench-tool-desktop"]').exists()).toBe(true);
    wrapper.unmount();
  });

  it("keeps the desktop entry when the instance can stream", async () => {
    const wrapper = await mountShell({ "plugin.desktop_stream.status": () => status });
    expect(wrapper.find('[data-test="workbench-more-menu"] [data-test="workbench-tool-desktop"]').exists()).toBe(true);
    wrapper.unmount();
  });
});

describe("peer-to-peer desktop video", () => {
  const videoCapability = { available: true, codec: "video/H264" };

  function fakePeer() {
    type TrackListener = (track: { kind: string; attach(element: HTMLVideoElement): void }) => void;
    type IceListener = (candidate: { candidate: string; sdpMid?: string | null; sdpMLineIndex?: number | null } | null) => void;
    const record = {
      transceivers: [] as string[],
      local: null as unknown,
      remote: [] as unknown[],
      candidates: [] as unknown[],
      attached: [] as HTMLVideoElement[],
      closed: false,
    };
    let onTrack: TrackListener | null = null;
    let onIce: IceListener | null = null;
    const peer = {
      addTransceiver(kind: string, options: { direction: string }) { record.transceivers.push(`${kind}:${options.direction}`); },
      async createOffer() { return { type: "offer" as const, sdp: "v=0\r\nviewer-offer" }; },
      async setLocalDescription(description: unknown) {
        record.local = description;
        onIce?.({ candidate: "viewer-candidate", sdpMid: "0", sdpMLineIndex: 0 });
      },
      async setRemoteDescription(description: unknown) {
        record.remote.push(description);
        onTrack?.({ kind: "video", attach: (element: HTMLVideoElement) => { record.attached.push(element); } });
      },
      async addIceCandidate(candidate: unknown) { record.candidates.push(candidate); },
      onTrack(listener: TrackListener) { onTrack = listener; },
      onIceCandidate(listener: IceListener) { onIce = listener; },
      connectionState() { return "connected"; },
      close() { record.closed = true; },
    };
    return { peer, record };
  }

  function mountWithPeer(peer: ReturnType<typeof fakePeer>, overrides: Record<string, unknown> = {}) {
    const signals: unknown[] = [];
    const fake = fakeClient({
      ...streamHandlers({
        "plugin.desktop_stream.open": () => ({
          streamId: "ds_1",
          mode: "encoded",
          codec: "image/jpeg",
          profile,
          frameBudgetBytes: 12_500,
          transports: ["webrtc", "direct", "relay", "screenshots"],
          video: videoCapability,
          degraded: false,
        }),
        "plugin.desktop_stream.signal": (input: unknown) => {
          signals.push(input);
          const kind = (input as { signal?: { kind?: string } }).signal?.kind;
          return kind === "offer"
            ? {
                ok: true,
                signals: [
                  { kind: "answer", payload: { type: "answer", sdp: "v=0\r\nhost-answer" } },
                  { kind: "candidate", payload: { candidate: "host-candidate", sdpMid: "0", sdpMLineIndex: 0 } },
                ],
              }
            : { ok: true, signals: [] };
        },
        ...overrides,
      }),
    }, { config: async () => ({ hostMode: "local" as const }) });
    const store = createThreadEngine(fake.client);
    const wrapper = mount(DesktopStreamView, {
      props: { store, scope, active: true, leaseReady: async () => true, createPeer: () => peer.peer },
    });
    return { fake, wrapper, signals };
  }

  it("negotiates offer, answer and candidates and paints the remote track", async () => {
    const peer = fakePeer();
    const { fake, wrapper, signals } = mountWithPeer(peer);
    await flushPromises();
    await flushPromises();

    expect(peer.record.transceivers).toEqual(["video:recvonly"]);
    expect(peer.record.local).toEqual({ type: "offer", sdp: "v=0\r\nviewer-offer" });
    expect(peer.record.remote).toEqual([{ type: "answer", sdp: "v=0\r\nhost-answer" }]);
    // The host candidate was applied, and the viewer's own candidate went out.
    expect(peer.record.candidates).toEqual([{ candidate: "host-candidate", sdpMid: "0", sdpMLineIndex: 0 }]);
    expect(signals).toHaveLength(2);
    expect(signals[0]).toMatchObject({ signal: { kind: "offer", payload: { type: "offer", sdp: "v=0\r\nviewer-offer" } } });
    expect(signals[1]).toMatchObject({ signal: { kind: "candidate", payload: { candidate: "viewer-candidate" } } });

    expect(wrapper.get('[data-test="desktop-stream-transport"]').attributes("data-transport")).toBe("webrtc");
    expect(peer.record.attached).toHaveLength(1);
    expect(wrapper.find('[data-test="desktop-stream-video"]').exists()).toBe(true);
    // The picture rides the peer connection: no JPEG frame is polled.
    expect(fake.calls.some((entry) => entry.name === "plugin.desktop_stream.frame")).toBe(false);
    // Signaling stayed small JSON.
    expect(JSON.stringify(signals).length).toBeLessThan(1_000);
    wrapper.unmount();
  });

  it("falls back to the JPEG picture when signaling fails", async () => {
    const peer = fakePeer();
    const { wrapper } = mountWithPeer(peer, {
      "plugin.desktop_stream.signal": () => { throw new Error("stream-peer-unavailable"); },
    });
    await flushPromises();
    await flushPromises();

    expect(peer.record.closed).toBe(true);
    expect(wrapper.get('[data-test="desktop-stream-transport"]').attributes("data-transport")).toBe("direct");
    expect(wrapper.find('[data-test="desktop-stream-frame"]').exists()).toBe(true);
    wrapper.unmount();
  });

  it("never dials the legacy tunnel when the video path fails", async () => {
    const peer = fakePeer();
    const { fake, wrapper } = mountWithPeer(peer, {
      "plugin.desktop_stream.signal": () => { throw new Error("stream-peer-unavailable"); },
    });
    await flushPromises();
    await flushPromises();
    expect(desktop.connect).not.toHaveBeenCalled();
    expect(fake.calls.some((entry) => entry.name === "desktop.open")).toBe(false);
    wrapper.unmount();
  });
});

describe("live peer termination: RPC up, only the media link drops", () => {
  // The controlled machine's peer disappears after the picture was live. The
  // RPC socket and the lease stay up; only the peer connection changes state.
  // A real Chromium peer reports connected -> disconnected (~6s) -> failed
  // (~16s) in that order, so `failed` is the terminal signal and `disconnected`
  // must not be treated as a permanent failure.
  const videoCapability = { available: true, codec: "video/H264" };

  type PeerState = "new" | "connecting" | "connected" | "disconnected" | "failed" | "closed";

  function peerFactory() {
    const created: Array<{
      state: PeerState;
      closedCount: number;
      attached: HTMLVideoElement[];
      listeners: Array<(state: string) => void>;
      setState(next: PeerState): void;
      peer: any;
    }> = [];
    const createPeer = () => {
      const record = {
        state: "new" as PeerState,
        closedCount: 0,
        attached: [] as HTMLVideoElement[],
        listeners: [] as Array<(state: string) => void>,
        setState(next: PeerState) {
          if (record.state === next) return;
          record.state = next;
          for (const listener of [...record.listeners]) listener(next);
        },
        peer: null as any,
      };
      let onTrack: ((track: { kind: string; attach(element: HTMLVideoElement): void }) => void) | null = null;
      let onIce: ((candidate: unknown) => void) | null = null;
      record.peer = {
        addTransceiver() {},
        async createOffer() { return { type: "offer", sdp: `v=0\r\noffer-${created.length + 1}` }; },
        async setLocalDescription() { onIce?.({ candidate: "viewer-candidate", sdpMid: "0", sdpMLineIndex: 0 }); },
        async setRemoteDescription() {
          record.state = "connected";
          onTrack?.({ kind: "video", attach: (element: HTMLVideoElement) => { record.attached.push(element); } });
        },
        async addIceCandidate() {},
        onTrack(listener: (track: { kind: string; attach(element: HTMLVideoElement): void }) => void) { onTrack = listener; },
        onIceCandidate(listener: (candidate: unknown) => void) { onIce = listener; },
        onConnectionState(listener: (state: string) => void) { record.listeners.push(listener); },
        connectionState() { return record.state; },
        // A strict fake: the close notification arrives synchronously, which is
        // never true of a browser peer and is exactly what must stay harmless.
        close() {
          record.closedCount += 1;
          record.state = "closed";
          for (const listener of [...record.listeners]) listener("closed");
        },
      };
      created.push(record);
      return record.peer;
    };
    return { created, createPeer };
  }

  function mountLivePeer(factory = peerFactory(), overrides: Record<string, unknown> = {}) {
    const leaseReady = vi.fn(async () => true);
    const fake = fakeClient({
      ...streamHandlers({
        "plugin.desktop_stream.open": () => ({
          streamId: "ds_1",
          mode: "encoded",
          codec: "image/jpeg",
          profile,
          frameBudgetBytes: 12_500,
          transports: ["webrtc", "direct", "relay", "screenshots"],
          video: videoCapability,
          degraded: false,
        }),
        "plugin.desktop_stream.signal": (input: unknown) => {
          const kind = (input as { signal?: { kind?: string } }).signal?.kind;
          return kind === "offer"
            ? { ok: true, signals: [{ kind: "answer", payload: { type: "answer", sdp: "v=0\r\nhost-answer" } }] }
            : { ok: true, signals: [] };
        },
        ...overrides,
      }),
    }, { config: async () => ({ hostMode: "local" as const }) });
    const store = createThreadEngine(fake.client);
    const wrapper = mount(DesktopStreamView, {
      props: { store, scope, active: true, leaseReady, createPeer: factory.createPeer },
    });
    return { fake, wrapper, leaseReady, factory, store };
  }

  const opens = (fake: ReturnType<typeof fakeClient>) =>
    fake.calls.filter((entry) => entry.name === "plugin.desktop_stream.open");
  const closes = (fake: ReturnType<typeof fakeClient>) =>
    fake.calls.filter((entry) => entry.name === "plugin.desktop_stream.close");

  async function settle(times = 3) {
    for (let i = 0; i < times; i += 1) await flushPromises();
  }

  it("turns a failed live peer into the disconnected card and retries over the same transport", async () => {
    const { fake, wrapper, factory, leaseReady } = mountLivePeer();
    await settle();
    expect(wrapper.get('[data-test="desktop-stream-transport"]').attributes("data-transport")).toBe("webrtc");
    expect(factory.created).toHaveLength(1);
    expect(opens(fake)).toHaveLength(1);

    factory.created[0]!.setState("failed");
    await settle();

    // The picture state is explicit: alert card, named reason, retry entry.
    const card = wrapper.get('[data-test="desktop-stream-error"]');
    expect(card.attributes("role")).toBe("alert");
    expect(card.text()).toContain("live picture disconnected");
    expect(wrapper.find('[data-test="desktop-stream-retry"]').exists()).toBe(true);
    // The header must stop claiming a live transport and no stale counter stays.
    expect(wrapper.find('[data-test="desktop-stream-transport"]').exists()).toBe(false);
    // The dead stream is released once; nothing restarts on its own.
    expect(closes(fake)).toHaveLength(1);
    expect(closes(fake)[0]!.input).toEqual({ instanceId: "i1", streamId: "ds_1" });
    expect(opens(fake)).toHaveLength(1);
    expect(factory.created[0]!.closedCount).toBe(1);

    // Retry reuses the same transport preference and the lease already held.
    await wrapper.get('[data-test="desktop-stream-retry"]').trigger("click");
    await settle(4);
    expect(opens(fake)).toHaveLength(2);
    expect(factory.created).toHaveLength(2);
    expect(leaseReady).toHaveBeenCalledTimes(2);
    expect(wrapper.find('[data-test="desktop-stream-error"]').exists()).toBe(false);
    expect(wrapper.get('[data-test="desktop-stream-transport"]').attributes("data-transport")).toBe("webrtc");
    expect(factory.created[1]!.attached).toHaveLength(1);
    wrapper.unmount();
  });

  it("shows a gentle reconnecting note during a brief disconnected flap, then clears it on recovery", async () => {
    const { fake, wrapper, factory } = mountLivePeer();
    await settle();
    expect(wrapper.get('[data-test="desktop-stream-transport"]').text()).not.toMatch(/Reconnecting|重新连接/);

    // The peer link is interrupted but may recover on the same track: say
    // so softly on the existing transport chip — no error card, no retry,
    // no reopen, and the chip stops advertising the transport as live.
    factory.created[0]!.setState("disconnected");
    await settle(2);
    expect(wrapper.find('[data-test="desktop-stream-error"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="desktop-stream-retry"]').exists()).toBe(false);
    expect(wrapper.get('[data-test="desktop-stream-transport"]').text()).toMatch(/Reconnecting|重新连接/);
    expect(opens(fake)).toHaveLength(1);
    expect(closes(fake)).toHaveLength(0);

    factory.created[0]!.setState("connected");
    await settle(2);
    expect(wrapper.get('[data-test="desktop-stream-transport"]').text()).not.toMatch(/Reconnecting|重新连接/);
    expect(wrapper.get('[data-test="desktop-stream-transport"]').attributes("data-transport")).toBe("webrtc");
    expect(opens(fake)).toHaveLength(1);
    expect(closes(fake)).toHaveLength(0);
    wrapper.unmount();
  });

  it("ignores a brief disconnected->connected flap while the peer keeps the picture", async () => {
    const { fake, wrapper, factory } = mountLivePeer();
    await settle();

    factory.created[0]!.setState("disconnected");
    await settle(2);
    expect(wrapper.find('[data-test="desktop-stream-error"]').exists()).toBe(false);
    expect(wrapper.get('[data-test="desktop-stream-transport"]').attributes("data-transport")).toBe("webrtc");

    factory.created[0]!.setState("connected");
    await settle(2);
    expect(wrapper.find('[data-test="desktop-stream-error"]').exists()).toBe(false);
    expect(closes(fake)).toHaveLength(0);
    expect(opens(fake)).toHaveLength(1);
    wrapper.unmount();
  });

  it("an old peer's late failure never touches the recovered session or starts another stream", async () => {
    const { fake, wrapper, factory } = mountLivePeer();
    await settle();
    factory.created[0]!.setState("failed");
    await settle();
    await wrapper.get('[data-test="desktop-stream-retry"]').trigger("click");
    await settle(4);
    expect(opens(fake)).toHaveLength(2);

    factory.created[0]!.setState("failed");
    factory.created[0]!.setState("closed");
    await settle(3);
    expect(wrapper.find('[data-test="desktop-stream-error"]').exists()).toBe(false);
    expect(wrapper.get('[data-test="desktop-stream-transport"]').attributes("data-transport")).toBe("webrtc");
    expect(opens(fake)).toHaveLength(2);
    wrapper.unmount();
  });

  it("closing the panel closes the peer without painting a disconnection", async () => {
    const { fake, wrapper, factory } = mountLivePeer();
    await settle();

    await wrapper.setProps({ active: false });
    await settle(2);
    expect(factory.created[0]!.closedCount).toBe(1);
    expect(wrapper.find('[data-test="desktop-stream-error"]').exists()).toBe(false);

    await wrapper.setProps({ active: true });
    await settle(4);
    expect(wrapper.find('[data-test="desktop-stream-error"]').exists()).toBe(false);
    expect(opens(fake)).toHaveLength(2);
    wrapper.unmount();
  });

  it("announces the flap on the single existing transport chip live region", async () => {
    const { wrapper, factory } = mountLivePeer();
    await settle();
    // Exactly one polite live region in the panel: the transport chip the
    // reader already sees. No second row, no duplicate label.
    const regions = wrapper.findAll('[role="status"]');
    expect(regions).toHaveLength(1);
    expect(regions[0]!.attributes("data-test")).toBe("desktop-stream-transport");

    factory.created[0]!.setState("disconnected");
    await settle(2);
    expect(regions[0]!.text()).toMatch(/Reconnecting|重新连接/);
    factory.created[0]!.setState("connected");
    await settle(2);
    expect(regions[0]!.text()).not.toMatch(/Reconnecting|重新连接/);
    wrapper.unmount();
  });

  it("clears the reconnecting note when switching instance mid-flap", async () => {
    const { fake, wrapper, factory } = mountLivePeer();
    await settle();

    factory.created[0]!.setState("disconnected");
    await settle(2);
    expect(wrapper.get('[data-test="desktop-stream-transport"]').text()).toMatch(/Reconnecting|重新连接/);

    await wrapper.setProps({ scope: { instanceId: "i2", threadId: "t1" } });
    await settle(4);
    expect(opens(fake).map((entry) => (entry.input as { instanceId?: string }).instanceId)).toEqual(["i1", "i2"]);
    // B's picture is live and its transport must be announced as itself,
    // never as the old peer's leftover reconnecting note.
    expect(wrapper.find('[data-test="desktop-stream-error"]').exists()).toBe(false);
    expect(wrapper.get('[data-test="desktop-stream-transport"]').text()).not.toMatch(/Reconnecting|重新连接/);
    wrapper.unmount();
  });

  it("switching instance starts the new stream and ignores the old peer's termination", async () => {
    const { fake, wrapper, factory } = mountLivePeer();
    await settle();

    await wrapper.setProps({ scope: { instanceId: "i2", threadId: "t1" } });
    await settle(4);
    expect(opens(fake).map((entry) => (entry.input as { instanceId?: string }).instanceId)).toEqual(["i1", "i2"]);
    expect(factory.created[0]!.closedCount).toBe(1);
    expect(wrapper.find('[data-test="desktop-stream-error"]').exists()).toBe(false);

    factory.created[0]!.setState("failed");
    factory.created[0]!.setState("closed");
    await settle(2);
    expect(wrapper.find('[data-test="desktop-stream-error"]').exists()).toBe(false);
    expect(opens(fake)).toHaveLength(2);
    wrapper.unmount();
  });

  it("a peer that closes itself while we did not close it also surfaces the card", async () => {
    const { wrapper, factory } = mountLivePeer();
    await settle();
    // The browser reports `closed` on the peer only when that connection ended;
    // the panel is still live and we never called close, so the picture is gone.
    factory.created[0]!.setState("closed");
    await settle();
    expect(wrapper.find('[data-test="desktop-stream-error"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="desktop-stream-retry"]').exists()).toBe(true);
    wrapper.unmount();
  });
});
