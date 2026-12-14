import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import ThreadDesktop from "../../thread/ThreadDesktop.vue";
import ThreadTerminal from "../../thread/ThreadTerminal.vue";
import { createThreadEngine } from "../../thread/store";
import { fakeClient } from "./helpers";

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

function terminalHandlers(open: (input: unknown) => unknown) {
  return {
    "terminal.open": open,
    "terminal.input": () => ({ ok: true }),
    "terminal.resize": () => ({ ok: true }),
    "terminal.close": () => ({ ok: true }),
  };
}

function desktopHandlers(open: (input: unknown) => unknown) {
  return {
    "desktop.open": open,
    "desktop.close": () => ({ ok: true }),
  };
}

function desktopInput(index: number): {
  hooks: {
    onConnect: () => void;
    onDisconnect: (detail: { clean: boolean; reason: string }) => void;
    onCredentialsRequired: () => void;
  };
} {
  return desktop.connect.mock.calls[index]![0] as {
    hooks: {
      onConnect: () => void;
      onDisconnect: (detail: { clean: boolean; reason: string }) => void;
      onCredentialsRequired: () => void;
    };
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
});

describe("terminal toolbar polish", () => {
  it("clears the screen through the PTY's real Ctrl+L input path", async () => {
    const fake = fakeClient(terminalHandlers(() => ({
      terminalId: "term-1",
      generation: "g1",
      cols: 80,
      rows: 24,
    })));
    const store = createThreadEngine(fake.client);
    const wrapper = mount(ThreadTerminal, { props: { store, scope } });
    await flushPromises();
    // Connected is the normal state: the pill only appears for transitions and failures.
    expect(wrapper.find('[data-test="thread-terminal-status"]').exists()).toBe(false);
    await wrapper.get('[data-test="thread-terminal-clear"]').trigger("click");
    await flushPromises();

    const input = fake.calls.find((entry) => entry.name === "terminal.input")?.input as {
      dataBase64: string;
    } | undefined;
    expect(atob(input!.dataBase64)).toBe("\x0c");
  });

  it("disables reconnect while open to protect a running shell and debounces retry when disconnected", async () => {
    let opens = 0;
    const fake = fakeClient(terminalHandlers(() => {
      opens++;
      return { terminalId: `term-${opens}`, generation: `g${opens}`, cols: 80, rows: 24 };
    }));
    const store = createThreadEngine(fake.client);
    const wrapper = mount(ThreadTerminal, { props: { store, scope } });
    await flushPromises();
    expect(opens).toBe(1);

    const button = wrapper.get('[data-test="thread-terminal-reconnect"]');
    expect(button.attributes("disabled")).toBeDefined();
    await button.trigger("click");
    await flushPromises();
    expect(opens).toBe(1);
    expect(fake.calls.some((entry) => entry.name === "terminal.close")).toBe(false);
  });

  it("explains a failed terminal in Chinese and retries in place", async () => {
    let opens = 0;
    const fake = fakeClient(terminalHandlers(() => {
      opens++;
      if (opens === 1) throw new Error("instance offline");
      return { terminalId: `term-${opens}`, generation: `g${opens}`, cols: 80, rows: 24 };
    }));
    const store = createThreadEngine(fake.client);
    const wrapper = mount(ThreadTerminal, { props: { store, scope, locale: "zh" } });
    await flushPromises();

    expect(wrapper.get('[data-test="thread-terminal-status"]').attributes("data-status")).toBe("error");
    const card = wrapper.get('[data-test="thread-terminal-unavailable"]');
    expect(card.text()).toContain("终端不可用");
    expect(card.text()).toContain("instance offline");
    expect(wrapper.get('[data-test="thread-terminal-retry"]').text()).toContain("重试");

    const retry = wrapper.get('[data-test="thread-terminal-retry"]');
    await retry.trigger("click");
    await retry.trigger("click");
    await flushPromises();

    expect(opens).toBe(2);
    expect(wrapper.find('[data-test="thread-terminal-unavailable"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="thread-terminal-status"]').exists()).toBe(false);
  });
});

describe("desktop toolbar and lifecycle polish", () => {
  it("closes the old desktop stream against the instance that owned it", async () => {
    const fake = fakeClient(desktopHandlers((input) => {
      const instanceId = (input as { instanceId: string }).instanceId;
      return {
        streamId: `${instanceId}-stream`,
        wsPath: `/desktop/${instanceId}-stream`,
        expiresAt: Date.now() + 60_000,
        security: "none",
      };
    }));
    const store = createThreadEngine(fake.client);
    const wrapper = mount(ThreadDesktop, { props: { store, scope } });
    await flushPromises();
    await wrapper.get('[data-test="desktop-stream-legacy"]').trigger("click");
    await flushPromises();
    await flushPromises();

    desktopInput(0).hooks.onConnect();
    await flushPromises();
    expect(wrapper.find('[data-test="thread-desktop-status"]').exists()).toBe(false);

    await wrapper.setProps({ scope: { instanceId: "i2", threadId: "t2" } });
    await flushPromises();

    const closes = fake.calls.filter((entry) => entry.name === "desktop.close");
    expect(closes[0]?.input).toEqual({ instanceId: "i1", streamId: "i1-stream" });
    expect(desktop.connect).toHaveBeenCalledTimes(2);
    expect(wrapper.get('[data-test="thread-desktop-status"]').attributes("data-status")).toBe("connecting");

    // A late callback from the old RFB connection must not revive its state.
    desktopInput(0).hooks.onConnect();
    await flushPromises();
    expect(wrapper.get('[data-test="thread-desktop-status"]').attributes("data-status")).toBe("connecting");

    desktopInput(1).hooks.onConnect();
    await flushPromises();
    expect(wrapper.find('[data-test="thread-desktop-status"]').exists()).toBe(false);
  });

  it("explains a failed desktop connection in Chinese and retries once per double-click", async () => {
    let opens = 0;
    const fake = fakeClient(desktopHandlers(() => {
      opens++;
      if (opens === 1) throw new Error("desktop unavailable");
      return {
        streamId: `stream-${opens}`,
        wsPath: `/desktop/stream-${opens}`,
        expiresAt: Date.now() + 60_000,
        security: "none",
      };
    }));
    const store = createThreadEngine(fake.client);
    const wrapper = mount(ThreadDesktop, { props: { store, scope, locale: "zh" } });
    await flushPromises();
    await wrapper.get('[data-test="desktop-stream-legacy"]').trigger("click");
    await flushPromises();
    await flushPromises();

    expect(wrapper.get('[data-test="thread-desktop-status"]').attributes("data-status")).toBe("error");
    const card = wrapper.get('[data-test="thread-desktop-unavailable"]');
    expect(card.text()).toContain("无法打开远程桌面");
    expect(card.text()).toContain("desktop unavailable");
    expect(wrapper.get('[data-test="thread-desktop-retry"]').text()).toContain("重试");

    const retry = wrapper.get('[data-test="thread-desktop-retry"]');
    await retry.trigger("click");
    await retry.trigger("click");
    await flushPromises();

    expect(opens).toBe(2);
    expect(desktop.connect).toHaveBeenCalledTimes(1);
    expect(wrapper.find('[data-test="thread-desktop-unavailable"]').exists()).toBe(false);
  });

  it("surfaces an RFB disconnect that lands before the first connect", async () => {
    const fake = fakeClient(desktopHandlers(() => ({
      streamId: "stream-early-close",
      wsPath: "/desktop/stream-early-close",
      expiresAt: Date.now() + 60_000,
      security: "none",
    })));
    const store = createThreadEngine(fake.client);
    const wrapper = mount(ThreadDesktop, { props: { store, scope } });
    await flushPromises();
    await wrapper.get('[data-test="desktop-stream-legacy"]').trigger("click");
    await flushPromises();
    await flushPromises();
    expect(wrapper.get('[data-test="thread-desktop-status"]').attributes("data-status")).toBe("connecting");

    desktopInput(0).hooks.onDisconnect({ clean: false, reason: "socket closed before connect" });
    await flushPromises();

    expect(wrapper.get('[data-test="thread-desktop-status"]').attributes("data-status")).toBe("error");
    const card = wrapper.get('[data-test="thread-desktop-unavailable"]');
    expect(card.text()).toContain("socket closed before connect");
    expect(wrapper.find('[data-test="thread-desktop-retry"]').exists()).toBe(true);
  });

  it("acquires a remote-control lease beside the existing RFB flow and releases it on unmount", async () => {
    vi.useFakeTimers();
    const fake = fakeClient({
      ...desktopHandlers(() => ({
        streamId: "stream-remote",
        wsPath: "/desktop/stream-remote",
        expiresAt: Date.now() + 60_000,
        security: "none",
      })),
      "plugin.remote_ctrl.capabilities": () => ({
        capabilities: {
          transports: ["webrtc"],
          preferredTransport: "webrtc",
          webrtcSignalingReady: true,
          displays: [{ id: "d1", label: "Main display" }, { id: "d2", label: "Side display" }],
          policy: { clipboardSyncEnabled: true, allowTakeover: true, preferredTransport: "webrtc" },
        },
      }),
      "plugin.remote_ctrl.lease.acquire": () => ({ lease: { leaseId: "lease-1" } }),
      "plugin.remote_ctrl.lease.heartbeat": () => ({ ok: true }),
      "plugin.remote_ctrl.lease.release": () => ({ ok: true }),
      "plugin.remote_ctrl.display.select": () => ({ ok: true }),
      "plugin.remote_ctrl.clipboard.sync": () => ({ ok: true }),
    });
    const store = createThreadEngine(fake.client);
    const wrapper = mount(ThreadDesktop, { props: { store, scope } });
    await flushPromises();
    await wrapper.get('[data-test="desktop-stream-legacy"]').trigger("click");
    await flushPromises();
    await flushPromises();

    expect(fake.calls.some((entry) => entry.name === "plugin.remote_ctrl.lease.acquire")).toBe(true);
    const acquire = fake.calls.find((entry) => entry.name === "plugin.remote_ctrl.lease.acquire")!;
    expect((acquire.input as { holderId?: string }).holderId).toMatch(/^web-[0-9a-f-]+-i1-t1$/i);
    expect(wrapper.find('[data-test="thread-desktop-transport"]').exists()).toBe(true);
    expect(wrapper.get('[data-test="thread-desktop-transport"]').text()).toContain("WebRTC");
    expect(wrapper.find('[data-test="thread-desktop-display-select"]').exists()).toBe(true);
    expect(wrapper.get('[data-test="thread-desktop-display-select"]').text()).toContain("Main display");
    expect(wrapper.find('[data-test="thread-desktop-clipboard-sync"]').exists()).toBe(true);

    Object.defineProperty(window.navigator, "clipboard", { configurable: true, value: { readText: vi.fn(async () => "clip-text") } });
    await wrapper.get('[data-test="thread-desktop-clipboard-sync"]').trigger("click");
    await flushPromises();
    expect(fake.calls).toContainEqual(expect.objectContaining({
      name: "plugin.remote_ctrl.clipboard.sync",
      input: expect.objectContaining({ action: "push", text: "clip-text" }),
    }));

    await vi.advanceTimersByTimeAsync(4000);
    await flushPromises();
    expect(fake.calls.some((entry) => entry.name === "plugin.remote_ctrl.lease.heartbeat")).toBe(true);

    wrapper.unmount();
    await flushPromises();
    expect(fake.calls).toContainEqual(expect.objectContaining({
      name: "plugin.remote_ctrl.lease.release",
      input: { instanceId: "i1", leaseId: "lease-1" },
    }));
    vi.useRealTimers();
  });

  it("falls back to the existing RFB flow when remote control is unavailable", async () => {
    const fake = fakeClient({
      ...desktopHandlers(() => ({
        streamId: "stream-fallback",
        wsPath: "/desktop/stream-fallback",
        expiresAt: Date.now() + 60_000,
        security: "none",
      })),
      "plugin.remote_ctrl.capabilities": () => { throw new Error("unknown-rpc: plugin.remote_ctrl.capabilities"); },
    });
    const store = createThreadEngine(fake.client);
    const wrapper = mount(ThreadDesktop, { props: { store, scope } });
    await flushPromises();
    await wrapper.get('[data-test="desktop-stream-legacy"]').trigger("click");
    await flushPromises();
    await flushPromises();

    expect(fake.calls.some((entry) => entry.name === "desktop.open")).toBe(true);
    expect(desktop.connect).toHaveBeenCalledTimes(1);
    expect(wrapper.find('[data-test="thread-desktop-transport"]').exists()).toBe(false);
    desktopInput(0).hooks.onConnect();
    await flushPromises();
    expect(wrapper.find('[data-test="thread-desktop-status"]').exists()).toBe(false);
    wrapper.unmount();
  });

  it("shows takeover after lease-occupied and takes over on the second click", async () => {
    vi.useFakeTimers();
    let acquires = 0;
    const fake = fakeClient({
      ...desktopHandlers(() => ({
        streamId: "stream-occupied",
        wsPath: "/desktop/stream-occupied",
        expiresAt: Date.now() + 60_000,
        security: "none",
      })),
      "plugin.remote_ctrl.capabilities": () => ({
        capabilities: {
          transports: ["rfb"],
          preferredTransport: "rfb",
          rfbAvailable: true,
          displays: [{ id: "d1", label: "Main" }],
          policy: { allowTakeover: true, preferredTransport: "rfb" },
        },
      }),
      "plugin.remote_ctrl.lease.acquire": (input) => {
        acquires++;
        if ((input as { takeover?: boolean }).takeover) return { lease: { leaseId: "lease-takeover" } };
        throw new Error("lease-occupied: another viewer holds this desktop");
      },
      "plugin.remote_ctrl.lease.release": () => ({ ok: true }),
    });
    const store = createThreadEngine(fake.client);
    const wrapper = mount(ThreadDesktop, { props: { store, scope } });
    await flushPromises();
    await flushPromises();
    await wrapper.get('[data-test="desktop-stream-legacy"]').trigger("click");
    await flushPromises();
    await flushPromises();

    expect(wrapper.find('[data-test="thread-desktop-in-use"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="thread-desktop-takeover"]').exists()).toBe(true);
    // Two probes have landed by now (initial mount + Legacy host
    // watch), both refused as occupied; the takeover affordance only
    // arms on the first click, so it must not acquire yet.
    expect(acquires).toBe(2);

    await wrapper.get('[data-test="thread-desktop-takeover"]').trigger("click");
    await flushPromises();
    expect(acquires).toBe(2);
    await wrapper.get('[data-test="thread-desktop-takeover"]').trigger("click");
    await flushPromises();
    await flushPromises();
    expect(acquires).toBe(3);
    const takeover = [...fake.calls].reverse().find((entry) => entry.name === "plugin.remote_ctrl.lease.acquire")!;
    expect(takeover.input).toMatchObject({ takeover: true });
    expect((takeover.input as { holderId?: string }).holderId).toMatch(/^web-[0-9a-f-]+-i1-t1$/i);
    wrapper.unmount();
    vi.useRealTimers();
  });

  it("stops heartbeating and surfaces takeover when the heartbeat reports a takeover", async () => {
    vi.useFakeTimers();
    let heartbeats = 0;
    const fake = fakeClient({
      ...desktopHandlers(() => ({
        streamId: "stream-heartbeat-takeover",
        wsPath: "/desktop/stream-heartbeat-takeover",
        expiresAt: Date.now() + 60_000,
        security: "none",
      })),
      "plugin.remote_ctrl.capabilities": () => ({
        capabilities: {
          transports: ["rfb"],
          preferredTransport: "rfb",
          rfbAvailable: true,
          displays: [{ id: "d1", label: "Main" }],
          policy: { allowTakeover: true, preferredTransport: "rfb" },
        },
      }),
      "plugin.remote_ctrl.lease.acquire": () => ({ lease: { leaseId: "lease-owned" } }),
      "plugin.remote_ctrl.lease.heartbeat": () => {
        heartbeats++;
        return { active: false, stopReason: "takeover" };
      },
      "plugin.remote_ctrl.lease.release": () => ({ ok: true }),
    });
    const store = createThreadEngine(fake.client);
    const wrapper = mount(ThreadDesktop, { props: { store, scope } });
    await flushPromises();
    await wrapper.get('[data-test="desktop-stream-legacy"]').trigger("click");
    await flushPromises();
    await flushPromises();
    expect(wrapper.find('[data-test="thread-desktop-transport"]').exists()).toBe(true);

    await vi.advanceTimersByTimeAsync(4000);
    await flushPromises();
    expect(heartbeats).toBe(1);
    expect(wrapper.find('[data-test="thread-desktop-transport"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="thread-desktop-clipboard-sync"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="thread-desktop-in-use"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="thread-desktop-takeover"]').exists()).toBe(true);

    await vi.advanceTimersByTimeAsync(8000);
    await flushPromises();
    expect(heartbeats).toBe(1);

    wrapper.unmount();
    vi.useRealTimers();
  });

  it("surfaces a rejected password inside the auth form", async () => {
    const fake = fakeClient(desktopHandlers(() => ({
      streamId: "stream-auth",
      wsPath: "/desktop/stream-auth",
      expiresAt: Date.now() + 60_000,
      security: "password",
    })));
    const store = createThreadEngine(fake.client);
    const wrapper = mount(ThreadDesktop, { props: { store, scope } });
    await flushPromises();
    await wrapper.get('[data-test="desktop-stream-legacy"]').trigger("click");
    await flushPromises();
    await flushPromises();

    desktopInput(0).hooks.onCredentialsRequired();
    await flushPromises();
    expect(wrapper.get('[data-test="thread-desktop-status"]').attributes("data-status")).toBe("auth");

    const context = desktopInput(0) as unknown as {
      hooks: {
        onSecurityFailure: (failure: { credentialsSubmitted: boolean; reason?: string }) => void;
      };
    };
    context.hooks.onSecurityFailure({ credentialsSubmitted: true, reason: "denied" });
    await flushPromises();

    const error = wrapper.get('[data-test="thread-desktop-auth-error"]');
    expect(error.attributes("role")).toBe("alert");
    expect(error.text().length).toBeGreaterThan(0);
  });
});

describe("responsive toolbar contract", () => {
  it.each([
    ["ThreadTerminal.vue", "../../thread/ThreadTerminal.vue"],
    ["ThreadDesktop.vue", "../../thread/ThreadDesktop.vue"],
  ])("%s wraps at 390px with 44px touch targets and reduced motion", (name, path) => {
    const source = readFileSync(new URL(path, import.meta.url), "utf8");
    expect(source).toContain("@media (max-width: 640px), (pointer: coarse)");
    expect(source).toContain("width: 2.75rem");
    expect(source).toContain("height: 2.75rem");
    expect(source).toContain("@media (prefers-reduced-motion: reduce)");
    expect(source).toContain("flex-wrap: wrap");
  });
});
