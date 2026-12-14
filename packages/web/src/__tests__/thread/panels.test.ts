import { beforeEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import type { RealtimeEvent } from "@ganglion/xacpx-relay-protocol";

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

import ThreadTerminal from "../../thread/ThreadTerminal.vue";
import ThreadDesktop from "../../thread/ThreadDesktop.vue";
import { createThreadEngine } from "../../thread/store";
import { fakeClient } from "./helpers";

const scope = { instanceId: "i1", threadId: "t1" };

function fakeWith(handlers: Record<string, (input: unknown) => unknown>) {
  return fakeClient(handlers);
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("ThreadTerminal", () => {
  it("opens through terminal.open, forwards input, and renders terminal.output for its own terminal", async () => {
    const fake = fakeWith({
      "terminal.open": () => ({ terminalId: "term-1", generation: "g1", cols: 80, rows: 24 }),
      "terminal.input": () => ({ ok: true }),
      "terminal.resize": () => ({ ok: true }),
      "terminal.close": () => ({ ok: true }),
    });
    const store = createThreadEngine(fake.client);
    const wrapper = mount(ThreadTerminal, { props: { store, scope } });
    await flushPromises();

    expect(fake.calls.find((entry) => entry.name === "terminal.open")?.input).toMatchObject({
      instanceId: "i1",
      threadId: "t1",
      cols: 80,
      rows: 24,
    });

    const output: RealtimeEvent = {
      type: "terminal.output",
      instanceId: "i1",
      terminalId: "term-1",
      generation: "g1",
      epoch: 0,
      sequence: 1,
      dataBase64: btoa("hello"),
    };
    fake.emit(output);
    await flushPromises();
    expect(terminalAdapter.write).toHaveBeenCalledWith(new Uint8Array([104, 101, 108, 108, 111]));

    fake.emit({ ...output, sequence: 1, dataBase64: btoa("again") });
    await flushPromises();
    expect(terminalAdapter.write).toHaveBeenCalledTimes(1);

    terminalAdapter.fit.mockReturnValue({ cols: 100, rows: 30 });
    wrapper.unmount();
    await flushPromises();
    expect(fake.calls.some((entry) => entry.name === "terminal.close")).toBe(true);
  });

  it("closes the old terminal and opens a fresh one after reconnect", async () => {
    let opens = 0;
    const fake = fakeWith({
      "terminal.open": () => {
        opens++;
        return { terminalId: `term-${opens}`, generation: `g${opens}`, cols: 80, rows: 24 };
      },
      "terminal.close": () => ({ ok: true }),
      "terminal.input": () => ({ ok: true }),
      "terminal.resize": () => ({ ok: true }),
    });
    const store = createThreadEngine(fake.client);
    const wrapper = mount(ThreadTerminal, { props: { store, scope } });
    await flushPromises();
    expect(opens).toBe(1);

    fake.reconnect();
    await flushPromises();
    expect(opens).toBe(2);
    expect(fake.calls.find((entry) => entry.name === "terminal.close")?.input).toEqual({
      instanceId: "i1",
      terminalId: "term-1",
    });
    wrapper.unmount();
    await flushPromises();
    expect(fake.calls.some((entry) => entry.name === "terminal.close")).toBe(true);
  });
});

describe("ThreadDesktop", () => {
  it("opens desktop.open, connects the RFB socket, and closes its stream on unmount", async () => {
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
    const wrapper = mount(ThreadDesktop, { props: { store, scope } });
    await flushPromises();
    // Default picture is the encoded stream; the RFB tunnel is the
    // explicit Legacy choice now. Switch there first, then assert.
    await wrapper.get('[data-test="desktop-stream-legacy"]').trigger("click");
    await flushPromises();
    await flushPromises();

    expect(fake.calls.find((entry) => entry.name === "desktop.open")?.input).toEqual({ instanceId: "i1" });
    expect(desktop.connect).toHaveBeenCalledTimes(1);
    const input = desktop.connect.mock.calls[0]![0] as {
      url: string;
      security: string;
      hooks: { onConnect: () => void };
    };
    expect(input.url).toContain("/desktop/stream-1");
    expect(input.security).toBe("ard");
    input.hooks.onConnect();
    await flushPromises();
    // A healthy stream keeps the bar quiet; no green "Connected" dot.
    expect(wrapper.find('[data-test="thread-desktop-status"]').exists()).toBe(false);

    wrapper.unmount();
    await flushPromises();
    expect(desktop.connection.dispose).toHaveBeenCalled();
    expect(fake.calls.find((entry) => entry.name === "desktop.close")?.input).toEqual({
      instanceId: "i1",
      streamId: "stream-1",
    });
  });

  it("asks for a VNC password and sends it to the RFB connection", async () => {
    const fake = fakeWith({
      "desktop.open": () => ({
        streamId: "stream-2",
        wsPath: "/desktop/stream-2",
        expiresAt: Date.now() + 60_000,
        security: "password",
      }),
      "desktop.close": () => ({ ok: true }),
    });
    const store = createThreadEngine(fake.client);
    const wrapper = mount(ThreadDesktop, { props: { store, scope } });
    await flushPromises();
    await wrapper.get('[data-test="desktop-stream-legacy"]').trigger("click");
    await flushPromises();
    await flushPromises();
    const input = desktop.connect.mock.calls.at(-1)![0] as {
      security: string;
      hooks: { onCredentialsRequired: () => void };
    };
    expect(input.security).toBe("vnc-auth");
    input.hooks.onCredentialsRequired();
    await flushPromises();
    await wrapper.get('[data-test="thread-desktop-password"]').setValue("secret");
    await wrapper.get('[data-test="thread-desktop-auth"]').trigger("submit");
    expect(desktop.connection.sendCredentials).toHaveBeenCalledWith("secret");
  });
});
